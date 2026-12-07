package communications

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"debug/pe"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const MaxArtifact = int64(512 * 1024 * 1024)

type Envelope struct {
	KeyID     string `json:"keyId"`
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}
type Artifact struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
	Format string `json:"format"`
}
type Release struct {
	Schema      int                 `json:"schema"`
	Channel     string              `json:"channel"`
	Version     string              `json:"version"`
	PublishedAt int64               `json:"publishedAt"`
	Notes       string              `json:"notes"`
	Artifacts   map[string]Artifact `json:"artifacts"`
}

func strictJSON(raw []byte, v any) error {
	if !utf8.Valid(raw) {
		return errors.New("invalid_update_manifest")
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil {
		return errors.New("invalid_update_manifest")
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("invalid_update_manifest")
	}
	return nil
}

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(?:-([A-Za-z0-9][A-Za-z0-9.-]*))?$`)

func CompareVersions(a, b string) (int, error) {
	x, y := versionPattern.FindStringSubmatch(a), versionPattern.FindStringSubmatch(b)
	if x == nil || y == nil {
		return 0, errors.New("invalid_update_manifest")
	}
	for j := 1; j <= 3; j++ {
		p, _ := strconv.Atoi(x[j])
		q, _ := strconv.Atoi(y[j])
		if p < q {
			return -1, nil
		}
		if p > q {
			return 1, nil
		}
	}
	if x[4] == y[4] {
		return 0, nil
	}
	if x[4] == "" {
		return 1, nil
	}
	if y[4] == "" {
		return -1, nil
	}
	xx, yy := strings.Split(x[4], "."), strings.Split(y[4], ".")
	for j := 0; j < len(xx) && j < len(yy); j++ {
		p, pe := strconv.Atoi(xx[j])
		q, qe := strconv.Atoi(yy[j])
		if pe == nil && qe == nil {
			if p < q {
				return -1, nil
			}
			if p > q {
				return 1, nil
			}
		} else if xx[j] != yy[j] {
			if pe == nil {
				return -1, nil
			}
			if qe == nil {
				return 1, nil
			}
			if xx[j] < yy[j] {
				return -1, nil
			}
			return 1, nil
		}
	}
	if len(xx) < len(yy) {
		return -1, nil
	}
	return 1, nil
}
func SafeDownloadURL(raw string) (string, error) {
	u, e := url.Parse(raw)
	if e != nil {
		return "", errors.New("invalid_update_url")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	bad := u.Scheme != "https" || u.User != nil || u.Fragment != "" || (u.Port() != "" && u.Port() != "443") || !strings.Contains(host, ".") || net.ParseIP(host) != nil
	for _, suffix := range []string{".localhost", ".local", ".internal", ".lan"} {
		bad = bad || strings.HasSuffix(host, suffix)
	}
	if bad {
		return "", errors.New("invalid_update_url")
	}
	return u.String(), nil
}
func VerifyRelease(envelope Envelope, keys map[string]string, now int64) (Release, error) {
	var r Release
	keyPEM, exists := keys[envelope.KeyID]
	if !exists || !regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`).MatchString(envelope.KeyID) {
		return r, errors.New("untrusted_update")
	}
	if len(envelope.Payload) > 24000 {
		return r, errors.New("invalid_update_manifest")
	}
	raw, e := base64.RawURLEncoding.DecodeString(envelope.Payload)
	if e != nil || len(raw) > 32768 || base64.RawURLEncoding.EncodeToString(raw) != envelope.Payload {
		return r, errors.New("invalid_update_manifest")
	}
	sig, e := base64.RawURLEncoding.DecodeString(envelope.Signature)
	if e != nil || len(sig) != 64 || base64.RawURLEncoding.EncodeToString(sig) != envelope.Signature {
		return r, errors.New("invalid_update_manifest")
	}
	block, _ := pem.Decode([]byte(keyPEM))
	if block == nil {
		return r, errors.New("untrusted_update")
	}
	pub, e := x509.ParsePKIXPublicKey(block.Bytes)
	key, ok := pub.(ed25519.PublicKey)
	if e != nil || !ok || !ed25519.Verify(key, raw, sig) {
		return r, errors.New("untrusted_update")
	}
	if strictJSON(raw, &r) != nil || r.Schema != 1 || r.Channel != "stable" || r.PublishedAt < 1 || r.PublishedAt > now+300 || len([]rune(r.Notes)) > 8000 || len(r.Artifacts) == 0 {
		return r, errors.New("invalid_update_manifest")
	}
	if v := versionPattern.FindStringSubmatch(r.Version); v == nil || v[4] != "" {
		return r, errors.New("invalid_update_manifest")
	}
	for target, a := range r.Artifacts {
		format := map[string]string{"darwin-universal": "zip", "win32-x64": "exe"}[target]
		if format == "" || a.Format != format || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(a.SHA256) || a.Size < 1 || a.Size > MaxArtifact {
			return r, errors.New("invalid_update_manifest")
		}
		if _, e = SafeDownloadURL(a.URL); e != nil {
			return r, e
		}
	}
	return r, nil
}

type UpdateOptions struct {
	CurrentVersion, ServiceURL        string
	Keys                              map[string]string
	Client                            *http.Client
	Executable, AppPath, ControlToken string
	ParentPID, HealthPort             int
	CacheDir                          string
	Now                               func() int64
}
type Updater struct {
	opts               UpdateOptions
	mu, operations     sync.Mutex
	view               map[string]any
	release            *Release
	envelope           Envelope
	file, work, target string
}

func NewUpdater(opts UpdateOptions) (*Updater, error) {
	if _, e := CompareVersions(opts.CurrentVersion, opts.CurrentVersion); e != nil {
		return nil, e
	}
	if opts.Now == nil {
		opts.Now = func() int64 { return time.Now().Unix() }
	}
	if opts.Client == nil {
		opts.Client = &http.Client{}
	}
	if opts.HealthPort == 0 {
		opts.HealthPort = 18922
	}
	if opts.HealthPort < 1 || opts.HealthPort > 65535 {
		return nil, errors.New("invalid_update_configuration")
	}
	target := ""
	if runtime.GOOS == "darwin" {
		target = "darwin-universal"
	} else if runtime.GOOS == "windows" && runtime.GOARCH == "amd64" {
		target = "win32-x64"
	}
	return &Updater{opts: opts, target: target, view: map[string]any{"state": "idle", "currentVersion": opts.CurrentVersion, "version": nil, "notes": "", "progress": 0, "error": nil, "reason": nil}}, nil
}
func (u *Updater) Status() map[string]any {
	u.mu.Lock()
	defer u.mu.Unlock()
	v := map[string]any{}
	for k, x := range u.view {
		v[k] = x
	}
	return v
}
func (u *Updater) set(values map[string]any) {
	u.mu.Lock()
	defer u.mu.Unlock()
	for k, v := range values {
		u.view[k] = v
	}
}
func (u *Updater) operation(state string, fn func() error) (map[string]any, error) {
	if !u.operations.TryLock() {
		return u.Status(), errors.New("update_busy")
	}
	defer u.operations.Unlock()
	if u.Status()["state"] == "installing" {
		return u.Status(), errors.New("update_busy")
	}
	u.set(map[string]any{"state": state, "error": nil})
	if err := fn(); err != nil {
		code := err.Error()
		if !strings.HasPrefix(code, "update_") && !strings.HasPrefix(code, "invalid_update") && code != "untrusted_update" && code != "unsafe_update_path" && code != "unsafe_update_archive" && code != "manual_update_required" && code != "unsupported_platform" {
			code = "update_network_error"
		}
		u.set(map[string]any{"state": "error", "error": code})
		return u.Status(), errors.New(code)
	}
	return u.Status(), nil
}
func (u *Updater) client(redirects bool) *http.Client {
	c := *u.opts.Client
	c.Timeout = 0
	c.Jar = nil
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if !redirects || len(via) > 5 {
			return http.ErrUseLastResponse
		}
		_, e := SafeDownloadURL(req.URL.String())
		req.Header.Del("Authorization")
		req.Header.Del("Cookie")
		return e
	}
	return &c
}
func (u *Updater) Check(ctx context.Context) (map[string]any, error) {
	return u.operation("checking", func() error {
		if u.target == "" {
			return errors.New("unsupported_platform")
		}
		rawURL, err := SafeDownloadURL(strings.TrimSuffix(u.opts.ServiceURL, "/") + "/v1/releases/latest")
		if err != nil {
			return err
		}
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", rawURL, nil)
		req.Header.Set("Accept", "application/json")
		res, err := u.client(false).Do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return errors.New("update_check_failed")
		}
		raw, err := io.ReadAll(io.LimitReader(res.Body, 65537))
		if err != nil {
			return err
		}
		if len(raw) > 65536 {
			return errors.New("invalid_update_manifest")
		}
		var wrapped struct {
			Release *Envelope `json:"release"`
		}
		if strictJSON(raw, &wrapped) != nil || !bytes.Contains(raw, []byte(`"release"`)) {
			return errors.New("invalid_update_manifest")
		}
		if wrapped.Release == nil {
			u.release = nil
			u.set(map[string]any{"state": "up-to-date", "version": nil, "notes": "", "progress": 0, "reason": "no_release"})
			return nil
		}
		r, err := VerifyRelease(*wrapped.Release, u.opts.Keys, u.opts.Now())
		if err != nil {
			return err
		}
		cmp, err := CompareVersions(r.Version, u.opts.CurrentVersion)
		if err != nil {
			return err
		}
		if cmp <= 0 {
			u.release = nil
			u.set(map[string]any{"state": "up-to-date", "version": nil, "notes": "", "progress": 0, "reason": "up_to_date"})
			return nil
		}
		artifact, ok := r.Artifacts[u.target]
		if !ok {
			return errors.New("unsupported_platform")
		}
		if u.release != nil && u.release.Version == r.Version && u.file != "" {
			if err := VerifyArtifact(u.file, artifact); err != nil {
				return err
			}
			u.release = &r
			u.envelope = *wrapped.Release
			u.set(map[string]any{"state": "ready"})
			return nil
		}
		u.release = &r
		u.envelope = *wrapped.Release
		u.file = ""
		u.set(map[string]any{"state": "available", "version": r.Version, "notes": r.Notes, "progress": 0, "reason": nil})
		return nil
	})
}
func regular(filename string) (os.FileInfo, error) {
	s, e := os.Lstat(filename)
	if e != nil {
		return nil, e
	}
	if !s.Mode().IsRegular() {
		return nil, errors.New("unsafe_update_path")
	}
	return s, nil
}
func VerifyArtifact(file string, a Artifact) error {
	s, e := regular(file)
	if e != nil {
		return e
	}
	if s.Size() != a.Size {
		return errors.New("update_checksum_mismatch")
	}
	f, e := os.Open(file)
	if e != nil {
		return e
	}
	defer f.Close()
	h := sha256.New()
	if _, e = io.Copy(h, f); e != nil {
		return e
	}
	if hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
		return errors.New("update_checksum_mismatch")
	}
	return nil
}
func (u *Updater) workingDirectory() (string, error) {
	if u.work != "" {
		return u.work, nil
	}
	parent := u.opts.CacheDir
	if parent == "" {
		parent = os.TempDir()
	}
	s, e := os.Lstat(parent)
	if e != nil {
		return "", e
	}
	if !s.IsDir() || s.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("unsafe_update_path")
	}
	parent, e = filepath.EvalSymlinks(parent)
	if e != nil {
		return "", e
	}
	u.work, e = os.MkdirTemp(parent, "tokenx-update-")
	return u.work, e
}
func (u *Updater) Download(ctx context.Context) (map[string]any, error) {
	return u.operation("downloading", func() error {
		if u.release == nil {
			return errors.New("update_not_available")
		}
		r, err := VerifyRelease(u.envelope, u.opts.Keys, u.opts.Now())
		if err != nil {
			return err
		}
		a, ok := r.Artifacts[u.target]
		cmp, _ := CompareVersions(r.Version, u.opts.CurrentVersion)
		if !ok || cmp <= 0 {
			return errors.New("update_not_available")
		}
		work, err := u.workingDirectory()
		if err != nil {
			return err
		}
		part := filepath.Join(work, uuid()+".part")
		defer os.Remove(part)
		file := filepath.Join(work, "download-"+uuid()+"."+a.Format)
		ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", a.URL, nil)
		req.Header.Set("Accept-Encoding", "identity")
		res, err := u.client(true).Do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return errors.New("update_download_failed")
		}
		if (res.ContentLength >= 0 && res.ContentLength != a.Size) || (res.Header.Get("Content-Encoding") != "" && res.Header.Get("Content-Encoding") != "identity") {
			return errors.New("update_size_mismatch")
		}
		f, err := os.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		defer f.Close()
		h := sha256.New()
		size := int64(0)
		buf := make([]byte, 128*1024)
		for {
			stall := time.AfterFunc(30*time.Second, cancel)
			n, e := res.Body.Read(buf)
			stall.Stop()
			if n > 0 {
				size += int64(n)
				if size > a.Size || size > MaxArtifact {
					return errors.New("update_size_mismatch")
				}
				if _, err = io.MultiWriter(f, h).Write(buf[:n]); err != nil {
					return err
				}
				u.set(map[string]any{"progress": int(size * 100 / a.Size)})
			}
			if e == io.EOF {
				break
			}
			if e != nil {
				return e
			}
		}
		if size != a.Size || hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
			return errors.New("update_checksum_mismatch")
		}
		if err = f.Sync(); err != nil {
			return err
		}
		if err = f.Close(); err != nil {
			return err
		}
		if a.Format == "zip" {
			err = InspectMacZip(part)
		} else {
			err = ValidateWindowsEXE(part)
		}
		if err != nil {
			return err
		}
		if err = os.Rename(part, file); err != nil {
			return err
		}
		u.file = file
		u.set(map[string]any{"state": "ready", "version": r.Version, "notes": r.Notes, "progress": 100})
		return nil
	})
}

func InspectMacZip(filename string) error {
	if _, e := regular(filename); e != nil {
		return e
	}
	z, e := zip.OpenReader(filename)
	if e != nil {
		return errors.New("invalid_update_archive")
	}
	defer z.Close()
	if len(z.File) == 0 || len(z.File) > 5000 {
		return errors.New("invalid_update_archive")
	}
	seen := map[string]bool{}
	var total uint64
	for _, f := range z.File {
		name := f.Name
		clean := strings.TrimSuffix(name, "/")
		if len(name) > 1024 || !utf8.ValidString(name) || !strings.HasPrefix(name, "TokenX.app/") || strings.ContainsAny(name, "\\:\x00\r\n") || path.Clean(clean) != clean || strings.Contains(name, "//") || seen[strings.ToLower(name)] || f.Flags&1 != 0 || (f.Method != 0 && f.Method != 8) || (f.Mode()&os.ModeType != 0 && !f.Mode().IsDir()) {
			return errors.New("unsafe_update_archive")
		}
		for _, r := range name {
			if r < 32 || r == 127 {
				return errors.New("unsafe_update_archive")
			}
		}
		seen[strings.ToLower(name)] = true
		total += f.UncompressedSize64
		if total > 1024*1024*1024 || f.UncompressedSize64 > uint64(MaxArtifact) {
			return errors.New("update_archive_too_large")
		}
	}
	if !seen["tokenx.app/contents/info.plist"] || !seen["tokenx.app/contents/macos/tokenx"] {
		return errors.New("invalid_update_archive")
	}
	return nil
}
func ValidateWindowsEXE(filename string) error {
	if _, e := regular(filename); e != nil {
		return e
	}
	f, e := pe.Open(filename)
	if e != nil {
		return errors.New("invalid_update_executable")
	}
	defer f.Close()
	if f.Machine != pe.IMAGE_FILE_MACHINE_AMD64 {
		return errors.New("invalid_update_executable")
	}
	h, ok := f.OptionalHeader.(*pe.OptionalHeader64)
	if !ok || h.Subsystem != 2 {
		return errors.New("invalid_update_executable")
	}
	return nil
}
func extractMacZip(filename, destination string) error {
	if e := InspectMacZip(filename); e != nil {
		return e
	}
	z, e := zip.OpenReader(filename)
	if e != nil {
		return e
	}
	defer z.Close()
	for _, item := range z.File {
		dst := filepath.Join(destination, filepath.FromSlash(item.Name))
		if item.FileInfo().IsDir() {
			if e = os.MkdirAll(dst, 0755); e != nil {
				return e
			}
			continue
		}
		if e = os.MkdirAll(filepath.Dir(dst), 0755); e != nil {
			return e
		}
		in, e := item.Open()
		if e != nil {
			return e
		}
		out, e := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, item.Mode().Perm()&0755)
		if e != nil {
			in.Close()
			return e
		}
		n, e := io.Copy(out, io.LimitReader(in, int64(item.UncompressedSize64)+1))
		in.Close()
		ce := out.Close()
		if e != nil {
			return e
		}
		if ce != nil {
			return ce
		}
		if uint64(n) != item.UncompressedSize64 {
			return errors.New("invalid_update_archive")
		}
	}
	return nil
}
func plistValue(ctx context.Context, file, key string) (string, error) {
	raw, e := exec.CommandContext(ctx, "/usr/libexec/PlistBuddy", "-c", "Print :"+key, file).Output()
	return strings.TrimSpace(string(raw)), e
}
func verifyMacBundle(ctx context.Context, bundle, version string) error {
	plist := filepath.Join(bundle, "Contents", "Info.plist")
	for key, want := range map[string]string{"CFBundleIdentifier": "app.tokenx.desktop", "CFBundleShortVersionString": version, "CFBundleExecutable": "tokenx"} {
		got, e := plistValue(ctx, plist, key)
		if e != nil || got != want {
			return errors.New("invalid_update_bundle")
		}
	}
	for _, rel := range []string{"Contents/MacOS/tokenx", "Contents/Resources/bin/tokenx-arm64", "Contents/Resources/bin/tokenx-x64", "Contents/Resources/bin/tokenx-device-key"} {
		s, e := regular(filepath.Join(bundle, rel))
		if e != nil || s.Mode().Perm()&0111 == 0 {
			return errors.New("invalid_update_bundle")
		}
	}
	if exec.CommandContext(ctx, "/usr/bin/codesign", "--verify", "--deep", "--strict", bundle).Run() != nil {
		return errors.New("invalid_update_bundle")
	}
	return nil
}
func (u *Updater) installationTarget(ctx context.Context) (string, error) {
	exe, e := filepath.Abs(u.opts.Executable)
	if e != nil {
		return "", e
	}
	target := exe
	if runtime.GOOS == "darwin" {
		suffix := filepath.ToSlash(exe)
		if !regexp.MustCompile(`/Contents/Resources/bin/tokenx-(?:arm64|x64)$`).MatchString(suffix) {
			return "", errors.New("manual_update_required")
		}
		target = filepath.Dir(filepath.Dir(filepath.Dir(filepath.Dir(exe))))
		if u.opts.AppPath != "" {
			target = u.opts.AppPath
		}
		if !strings.HasSuffix(target, ".app") || strings.Contains(target, "/AppTranslocation/") {
			return "", errors.New("manual_update_required")
		}
		value, e := plistValue(ctx, filepath.Join(target, "Contents", "Info.plist"), "CFBundleIdentifier")
		if e != nil || value != "app.tokenx.desktop" {
			return "", errors.New("manual_update_required")
		}
	} else if runtime.GOOS != "windows" {
		return "", errors.New("unsupported_platform")
	}
	abs, e := filepath.Abs(target)
	if e != nil {
		return "", e
	}
	real, e := filepath.EvalSymlinks(abs)
	if e != nil || real != abs {
		return "", errors.New("unsafe_update_path")
	}
	return abs, nil
}

type InstallPlan struct {
	Target, Incoming, Backup, Result, Version, Work, AckPath, AckNonce string
	PID, ParentPID, Port                                               int
}

func (u *Updater) PrepareInstall(ctx context.Context) (map[string]any, error) {
	return u.operation("installing", func() error {
		if u.file == "" || u.release == nil {
			return errors.New("update_not_ready")
		}
		r, e := VerifyRelease(u.envelope, u.opts.Keys, u.opts.Now())
		if e != nil {
			return e
		}
		a := r.Artifacts[u.target]
		cmp, _ := CompareVersions(r.Version, u.opts.CurrentVersion)
		if cmp <= 0 {
			return errors.New("update_not_available")
		}
		if e = VerifyArtifact(u.file, a); e != nil {
			return e
		}
		target, e := u.installationTarget(ctx)
		if e != nil {
			return e
		}
		work, e := u.workingDirectory()
		if e != nil {
			return e
		}
		suffix := ".exe"
		if runtime.GOOS == "darwin" {
			suffix = ".app"
		}
		id := uuid()
		incoming := filepath.Join(filepath.Dir(target), ".tokenx-incoming-"+id+suffix)
		backup := filepath.Join(filepath.Dir(target), ".tokenx-previous-"+id+suffix)
		scheduled := false
		defer func() {
			if !scheduled {
				_ = os.RemoveAll(incoming)
			}
		}()
		if runtime.GOOS == "darwin" {
			unpack := filepath.Join(work, "unpacked-"+id)
			if e = os.Mkdir(unpack, 0700); e != nil {
				return e
			}
			if e = extractMacZip(u.file, unpack); e != nil {
				return e
			}
			bundle := filepath.Join(unpack, "TokenX.app")
			if e = verifyMacBundle(ctx, bundle, r.Version); e != nil {
				return e
			}
			if e = exec.CommandContext(ctx, "/usr/bin/ditto", bundle, incoming).Run(); e != nil {
				return e
			}
			if e = verifyMacBundle(ctx, incoming, r.Version); e != nil {
				return e
			}
		} else {
			if e = ValidateWindowsEXE(u.file); e != nil {
				return e
			}
			if e = verifyWindowsVersion(ctx, u.file, r.Version); e != nil {
				return e
			}
			if e = copyExclusive(u.file, incoming, 0700); e != nil {
				return e
			}
			if e = VerifyArtifact(incoming, a); e != nil {
				return e
			}
		}
		plan := InstallPlan{Target: target, Incoming: incoming, Backup: backup, Result: filepath.Join(work, "install-result.txt"), Version: r.Version, Work: work, PID: os.Getpid(), ParentPID: u.opts.ParentPID, Port: u.opts.HealthPort}
		plan.AckPath = filepath.Join(work, "startup-"+id+".json")
		plan.AckNonce = uuid()
		planPath := filepath.Join(work, "install-"+id+".json")
		raw, _ := json.Marshal(plan)
		if e = os.WriteFile(planPath, raw, 0600); e != nil {
			return e
		}
		runner := filepath.Join(work, "tokenx-installer")
		if runtime.GOOS == "windows" {
			runner += ".exe"
		}
		if e = copyExclusive(u.opts.Executable, runner, 0700); e != nil {
			return e
		}
		cmd := exec.Command(runner, "--install-update", planPath)
		detach(cmd)
		cmd.Dir = work
		if e = cmd.Start(); e != nil {
			return errors.New("update_install_failed")
		}
		_ = cmd.Process.Release()
		scheduled = true
		u.set(map[string]any{"restartRequired": true})
		return nil
	})
}
func copyExclusive(source, dest string, mode os.FileMode) error {
	if _, e := regular(source); e != nil {
		return e
	}
	in, e := os.Open(source)
	if e != nil {
		return e
	}
	defer in.Close()
	out, e := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if e != nil {
		return e
	}
	_, e = io.Copy(out, in)
	return errors.Join(e, out.Close())
}
func RunInstall(planPath string) error {
	raw, e := os.ReadFile(planPath)
	if e != nil || len(raw) > 16384 {
		return errors.New("unsafe_update_path")
	}
	var p InstallPlan
	if json.Unmarshal(raw, &p) != nil || p.PID <= 1 || !strings.HasPrefix(filepath.Base(p.Work), "tokenx-update-") || filepath.Dir(planPath) != p.Work || filepath.Dir(p.Incoming) != filepath.Dir(p.Target) || filepath.Dir(p.Backup) != filepath.Dir(p.Target) || !strings.HasPrefix(filepath.Base(p.Incoming), ".tokenx-incoming-") || !strings.HasPrefix(filepath.Base(p.Backup), ".tokenx-previous-") || p.Result != filepath.Join(p.Work, "install-result.txt") || !validStartupAckPath(p.AckPath, p.AckNonce) || filepath.Dir(p.AckPath) != p.Work {
		return errors.New("unsafe_update_path")
	}
	write := func(status string) { _ = os.WriteFile(p.Result, []byte(status), 0600) }
	for _, pid := range []int{p.PID, p.ParentPID} {
		if pid <= 1 {
			continue
		}
		deadline := time.Now().Add(120 * time.Second)
		for processAlive(pid) {
			if time.Now().After(deadline) {
				write("shutdown_timeout")
				return errors.New("shutdown_timeout")
			}
			time.Sleep(time.Second)
		}
	}
	for _, file := range []string{p.Target, p.Incoming} {
		s, e := os.Lstat(file)
		if e != nil || s.Mode()&os.ModeSymlink != 0 {
			write("unsafe_update_path")
			return errors.New("unsafe_update_path")
		}
	}
	if _, e = os.Lstat(p.Backup); !os.IsNotExist(e) {
		return errors.New("unsafe_update_path")
	}
	if e = os.Rename(p.Target, p.Backup); e != nil {
		write("install_failed")
		return e
	}
	if e = os.Rename(p.Incoming, p.Target); e != nil {
		_ = os.Rename(p.Backup, p.Target)
		_ = launchInstalled(p.Target, nil)
		write("install_failed")
		return e
	}
	if e = launchInstalled(p.Target, map[string]string{"TOKENX_UPDATE_ACK_PATH": p.AckPath, "TOKENX_UPDATE_ACK_NONCE": p.AckNonce}); e != nil {
		_ = os.Rename(p.Target, p.Incoming+".failed")
		_ = os.Rename(p.Backup, p.Target)
		_ = launchInstalled(p.Target, nil)
		write("install_failed")
		return e
	}
	// The native control API has a fresh per-launch bearer. A one-time local
	// receipt confirms the new core version without weakening that API or
	// publishing a bearer in process arguments. Keep the prior app for recovery.
	deadline := time.Now().Add(45 * time.Second)
	for time.Now().Before(deadline) {
		if confirmedStartup(p.AckPath, p.AckNonce, p.Version) {
			write("installed")
			return nil
		}
		time.Sleep(time.Second)
	}
	write("restart_unconfirmed")
	return nil
}

func validStartupAckPath(file, nonce string) bool {
	return filepath.IsAbs(file) && strings.HasPrefix(filepath.Base(filepath.Dir(file)), "tokenx-update-") && regexp.MustCompile(`^startup-[a-f0-9-]{36}\.json$`).MatchString(filepath.Base(file)) && regexp.MustCompile(`^[a-f0-9-]{36}$`).MatchString(nonce)
}
func CompleteInstallStartup(version string) error {
	file, nonce := os.Getenv("TOKENX_UPDATE_ACK_PATH"), os.Getenv("TOKENX_UPDATE_ACK_NONCE")
	if file == "" && nonce == "" {
		return nil
	}
	_ = os.Unsetenv("TOKENX_UPDATE_ACK_PATH")
	_ = os.Unsetenv("TOKENX_UPDATE_ACK_NONCE")
	if !validStartupAckPath(file, nonce) {
		return errors.New("unsafe_update_path")
	}
	parent := filepath.Dir(file)
	real, e := filepath.EvalSymlinks(parent)
	if e != nil || real != parent {
		return errors.New("unsafe_update_path")
	}
	raw, _ := json.Marshal(map[string]string{"version": version, "nonce": nonce})
	f, e := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	_, e = f.Write(raw)
	return errors.Join(e, f.Close())
}
func confirmedStartup(file, nonce, version string) bool {
	s, e := regular(file)
	if e != nil || s.Size() > 4096 {
		return false
	}
	raw, e := os.ReadFile(file)
	if e != nil {
		return false
	}
	var receipt struct{ Version, Nonce string }
	return json.Unmarshal(raw, &receipt) == nil && receipt.Version == version && receipt.Nonce == nonce
}
func verifyWindowsVersion(ctx context.Context, file, version string) error {
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `$v=[System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:TOKENX_UPDATE_EXE);[pscustomobject]@{name=$v.ProductName;version=$v.ProductVersion;original=$v.OriginalFilename}|ConvertTo-Json -Compress`)
	cmd.Env = append(os.Environ(), "TOKENX_UPDATE_EXE="+file)
	hide(cmd)
	raw, e := cmd.Output()
	if e != nil {
		return errors.New("invalid_update_executable")
	}
	var v struct{ Name, Version, Original string }
	if json.Unmarshal(raw, &v) != nil || v.Name != "TokenX" || (v.Version != version && v.Version != version+".0") || !strings.EqualFold(v.Original, "tokenx.exe") {
		return errors.New("invalid_update_executable")
	}
	return nil
}
