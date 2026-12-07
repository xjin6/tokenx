package communications

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func signed(t *testing.T, release Release) (Envelope, map[string]string) {
	t.Helper()
	pub, key, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	der, e := x509.MarshalPKIXPublicKey(pub)
	if e != nil {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(release)
	return Envelope{KeyID: "fixture", Payload: base64.RawURLEncoding.EncodeToString(raw), Signature: base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, raw))}, map[string]string{"fixture": string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))}
}
func releaseFixture() Release {
	return Release{Schema: 1, Channel: "stable", Version: "3.0.0", PublishedAt: 100, Notes: "Native release", Artifacts: map[string]Artifact{"darwin-universal": {URL: "https://downloads.example.com/TokenX.zip", SHA256: strings.Repeat("a", 64), Size: 100, Format: "zip"}}}
}
func TestSignedReleaseContractAndTampering(t *testing.T) {
	envelope, keys := signed(t, releaseFixture())
	if r, e := VerifyRelease(envelope, keys, 100); e != nil || r.Version != "3.0.0" {
		t.Fatal(r, e)
	}
	for _, mutate := range []func(*Envelope){func(e *Envelope) { e.KeyID = "unknown" }, func(e *Envelope) { e.Payload += "a" }, func(e *Envelope) { e.Signature = strings.Repeat("a", 86) }} {
		bad := envelope
		mutate(&bad)
		if _, e := VerifyRelease(bad, keys, 100); e == nil {
			t.Fatal("tampering accepted")
		}
	}
	for _, mutate := range []func(*Release){func(r *Release) { r.PublishedAt = 401 }, func(r *Release) { r.Version = "3.0.0-beta.1" }, func(r *Release) { r.Channel = "dev" }, func(r *Release) {
		a := r.Artifacts["darwin-universal"]
		a.URL = "https://127.0.0.1/TokenX.zip"
		r.Artifacts["darwin-universal"] = a
	}, func(r *Release) {
		a := r.Artifacts["darwin-universal"]
		a.Size = MaxArtifact + 1
		r.Artifacts["darwin-universal"] = a
	}} {
		r := releaseFixture()
		mutate(&r)
		bad, trust := signed(t, r)
		if _, e := VerifyRelease(bad, trust, 100); e == nil {
			t.Fatal("invalid signed manifest accepted", r)
		}
	}
	if cmp, e := CompareVersions("3.0.0", "3.0.0-beta.1"); e != nil || cmp != 1 {
		t.Fatal(cmp, e)
	}
}
func TestPublicDownloadURLPolicy(t *testing.T) {
	for _, raw := range []string{"http://example.com/a", "https://127.0.0.1/a", "https://[::1]/a", "https://app.local/a", "https://user:pass@example.com/a", "https://example.com:8443/a", "https://example.com/a#fragment"} {
		if _, e := SafeDownloadURL(raw); e == nil {
			t.Fatal(raw)
		}
	}
	if _, e := SafeDownloadURL("https://auth.tokenx.dns.army/downloads/TokenX.zip?v=3"); e != nil {
		t.Fatal(e)
	}
}
func zipBytes(t *testing.T, extra string, mode os.FileMode) []byte {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for _, name := range []string{"TokenX.app/Contents/Info.plist", "TokenX.app/Contents/MacOS/tokenx"} {
		h := &zip.FileHeader{Name: name, Method: zip.Deflate}
		h.SetMode(0755)
		w, e := z.CreateHeader(h)
		if e != nil {
			t.Fatal(e)
		}
		_, _ = w.Write([]byte("fixture"))
	}
	if extra != "" {
		h := &zip.FileHeader{Name: extra, Method: zip.Deflate}
		h.SetMode(mode)
		w, e := z.CreateHeader(h)
		if e != nil {
			t.Fatal(e)
		}
		_, _ = w.Write([]byte("fixture"))
	}
	if e := z.Close(); e != nil {
		t.Fatal(e)
	}
	return b.Bytes()
}
func TestZipInspectionRejectsTraversalLinksAndDuplicatePaths(t *testing.T) {
	dir := t.TempDir()
	for j, tc := range []struct {
		name  string
		mode  os.FileMode
		valid bool
	}{{"", 0, true}, {"TokenX.app/../escape", 0600, false}, {"TokenX.app/Contents/link", os.ModeSymlink | 0755, false}, {"TokenX.app/Contents/Info.plist", 0644, false}, {"Other.app/payload", 0644, false}, {"TokenX.app/Contents/secret\\name", 0644, false}} {
		f := filepath.Join(dir, string(rune('a'+j))+".zip")
		if e := os.WriteFile(f, zipBytes(t, tc.name, tc.mode), 0600); e != nil {
			t.Fatal(e)
		}
		e := InspectMacZip(f)
		if (e == nil) != tc.valid {
			t.Fatal(tc, e)
		}
	}
}

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestUpdaterChecksSignatureAndDownloadedBytesBeforeReady(t *testing.T) {
	raw := zipBytes(t, "", 0)
	hash := sha256.Sum256(raw)
	release := releaseFixture()
	a := release.Artifacts["darwin-universal"]
	a.Size = int64(len(raw))
	a.SHA256 = hex.EncodeToString(hash[:])
	release.Artifacts["darwin-universal"] = a
	envelope, keys := signed(t, release)
	manifest, _ := json.Marshal(map[string]any{"release": envelope})
	client := &http.Client{Transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		if req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" {
			t.Fatal("credential sent to public update endpoint")
		}
		body := raw
		if strings.HasSuffix(req.URL.Path, "/latest") {
			body = manifest
		}
		return &http.Response{StatusCode: 200, Header: make(http.Header), ContentLength: int64(len(body)), Body: io.NopCloser(bytes.NewReader(body)), Request: req}, nil
	})}
	u, e := NewUpdater(UpdateOptions{CurrentVersion: "3.0.0-beta.1", ServiceURL: "https://auth.example.com", Keys: keys, Client: client, CacheDir: t.TempDir(), Now: func() int64 { return 100 }})
	if e != nil {
		t.Fatal(e)
	}
	u.target = "darwin-universal"
	if view, e := u.Check(context.Background()); e != nil || view["state"] != "available" {
		t.Fatal(view, e)
	}
	if view, e := u.Download(context.Background()); e != nil || view["state"] != "ready" {
		t.Fatal(view, e)
	}
	if e := os.WriteFile(u.file, []byte("changed"), 0600); e != nil {
		t.Fatal(e)
	}
	if _, e := u.Check(context.Background()); e == nil {
		t.Fatal("download tamper accepted")
	}
}
func TestInboxSignsExistingProtocolAndClearsAfterIdentityChange(t *testing.T) {
	var mu sync.Mutex
	id := Identity{LicenseID: "a", Session: "signed-session-a", Generation: 1}
	identity := func() Identity { mu.Lock(); defer mu.Unlock(); return id }
	i := NewInbox(InboxOptions{Identity: identity, Clock: func() int64 { return 100 }, Sign: func(_ context.Context, m string) (string, error) {
		var p map[string]any
		_ = json.Unmarshal([]byte(m), &p)
		if p["domain"] != "tokenx-client-inbox-v1" || p["session"] != "signed-session-a" {
			t.Fatal(p)
		}
		return "fixture-signature", nil
	}, Request: func(_ context.Context, route string, b any) (map[string]any, error) {
		payload := b.(map[string]any)
		if route != "/v1/inbox" || payload["signature"] != "fixture-signature" {
			t.Fatal(route, payload)
		}
		var request map[string]any
		_ = json.Unmarshal([]byte(payload["message"].(string)), &request)
		if request["action"] == "read" {
			return map[string]any{"licenseId": "a", "unreadCount": float64(0), "serverTime": float64(101)}, nil
		}
		return map[string]any{"licenseId": "a", "unreadCount": float64(1), "serverTime": float64(100), "nextBefore": nil, "messages": []any{map[string]any{"id": float64(1), "ticketId": "TXS-12345678-1234-1234-1234-123456789012", "title": "Feedback", "body": "Original message", "createdAt": float64(99), "readAt": nil}}}, nil
	}})
	if view, e := i.Refresh(context.Background(), nil); e != nil || view["unreadCount"] != int64(1) {
		t.Fatal(view, e)
	}
	if view, e := i.Read(context.Background(), []int64{1}); e != nil || view["unreadCount"] != int64(0) {
		t.Fatal(view, e)
	}
	mu.Lock()
	id.Session = "renewed-session-a"
	mu.Unlock()
	if view := i.Snapshot(); len(view["messages"].([]map[string]any)) != 1 {
		t.Fatal("ordinary session renewal cleared inbox", view)
	}
	mu.Lock()
	id = Identity{LicenseID: "b", Session: "b", Generation: 2}
	mu.Unlock()
	view := i.Snapshot()
	if view["unreadCount"] != int64(0) || len(view["messages"].([]map[string]any)) != 0 {
		t.Fatal("previous activation content leaked", view)
	}
}

func TestNativeStartupReceiptConfirmsOnlyExpectedVersionAndNonce(t *testing.T) {
	base, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	work, e := os.MkdirTemp(base, "tokenx-update-")
	if e != nil {
		t.Fatal(e)
	}
	file := filepath.Join(work, "startup-"+uuid()+".json")
	nonce := uuid()
	t.Setenv("TOKENX_UPDATE_ACK_PATH", file)
	t.Setenv("TOKENX_UPDATE_ACK_NONCE", nonce)
	if e = CompleteInstallStartup("3.0.0"); e != nil {
		t.Fatal(e)
	}
	if !confirmedStartup(file, nonce, "3.0.0") || confirmedStartup(file, nonce, "3.0.1") || confirmedStartup(file, uuid(), "3.0.0") {
		t.Fatal("wrong startup accepted")
	}
	if os.Getenv("TOKENX_UPDATE_ACK_PATH") != "" || os.Getenv("TOKENX_UPDATE_ACK_NONCE") != "" {
		t.Fatal("startup receipt environment was retained")
	}
	t.Setenv("TOKENX_UPDATE_ACK_PATH", filepath.Join(base, "arbitrary-file"))
	t.Setenv("TOKENX_UPDATE_ACK_NONCE", nonce)
	if e = CompleteInstallStartup("3.0.0"); e == nil {
		t.Fatal("arbitrary receipt destination accepted")
	}
	if _, e = os.Stat(filepath.Join(base, "arbitrary-file")); !os.IsNotExist(e) {
		t.Fatal("arbitrary file written")
	}
}
