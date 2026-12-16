// Package license implements the existing TokenX licensing wire protocol.
// It deliberately has no GitHub credentials or direct upstream login path.
package license

import (
	"bytes"
	"context"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"time"
)

type Session struct {
	LicenseID       string `json:"licenseId"`
	Session         string `json:"session"`
	ServiceURL      string `json:"serviceUrl"`
	ServiceProtocol int    `json:"serviceProtocol,omitempty"`
}
type Device interface {
	Identity(context.Context, bool) (map[string]any, error)
	Sign(context.Context, string) (string, error)
	ReadSession(context.Context) (*Session, error)
	WriteSession(context.Context, *Session) error
	DeleteSession(context.Context) error
}
type NativeDevice struct {
	HelperPath, TestNamespace string
	HelperResolver            func() (string, error)
}

// Every operation uses the same platform store, including inbox signatures
// outside Client.op. Queue here instead of starting competing helper processes
// that exhaust the native mutex or Secure Enclave service. The wait is part of
// the same deadline and can be cancelled by the caller.
var nativeDeviceCalls = make(chan struct{}, 1)

func (d NativeDevice) call(ctx context.Context, action string, fields map[string]any) (map[string]any, error) {
	if d.TestNamespace != "" && !regexp.MustCompile(`^test-[a-zA-Z0-9-]{1,75}$`).MatchString(d.TestNamespace) {
		return nil, Error("invalid_request")
	}
	helper := d.HelperPath
	if helper == "" && d.HelperResolver == nil {
		exe, err := os.Executable()
		if err != nil {
			return nil, Error("device_helper_missing")
		}
		name := "tokenx-device-key"
		if runtime.GOOS == "windows" {
			name += ".exe"
		}
		helper = filepath.Join(filepath.Dir(exe), name)
	}
	body := map[string]any{"action": action}
	for k, v := range fields {
		body[k] = v
	}
	if d.TestNamespace != "" {
		body["testNamespace"] = d.TestNamespace
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	select {
	case nativeDeviceCalls <- struct{}{}:
		defer func() { <-nativeDeviceCalls }()
	case <-ctx.Done():
		return nil, Error("operation_cancelled")
	}
	// Retry only a positively classified temporary store failure. A locked
	// Keychain, denied access, corrupt DPAPI data or missing key must still fail
	// closed. No retry path changes identity, provider or session contents.
	delays := [...]time.Duration{100 * time.Millisecond, 300 * time.Millisecond, 900 * time.Millisecond}
	for attempt := 0; ; attempt++ {
		var result map[string]any
		var err error
		if ctx.Err() != nil {
			return nil, Error("operation_cancelled")
		}
		if d.HelperResolver != nil {
			helper, err = d.HelperResolver()
		}
		if err == nil {
			result, err = runDeviceHelper(ctx, helper, payload)
		} else {
			err = helperFileError(err)
		}
		if Code(err) != "device_store_busy" || attempt == len(delays) {
			return result, err
		}
		timer := time.NewTimer(delays[attempt])
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, Error("operation_cancelled")
		case <-timer.C:
		}
	}
}

func helperFileError(err error) error {
	switch {
	case errors.Is(err, os.ErrNotExist):
		return Error("device_helper_missing")
	case errors.Is(err, os.ErrPermission):
		return Error("device_helper_blocked")
	}
	return platformHelperError(err)
}

func runDeviceHelper(ctx context.Context, helper string, payload []byte) (map[string]any, error) {
	if ctx.Err() != nil {
		return nil, Error("operation_cancelled")
	}
	if info, err := os.Lstat(helper); err != nil {
		return nil, helperFileError(err)
	} else if !info.Mode().IsRegular() {
		return nil, Error("device_helper_blocked")
	}
	command := exec.CommandContext(ctx, helper)
	configureCommand(command)
	command.Stdin = bytes.NewReader(payload)
	output := &boundedBuffer{limit: 16384}
	command.Stdout = output
	command.Stderr = &boundedBuffer{limit: 16384}
	runErr := command.Run()
	if ctx.Err() != nil {
		return nil, Error("operation_cancelled")
	}
	var result map[string]any
	if runErr != nil && command.Process == nil {
		return nil, helperFileError(runErr)
	}
	if output.exceeded || json.Unmarshal(output.Bytes(), &result) != nil || result == nil {
		return nil, Error("device_helper_failed")
	}
	if result["ok"] != true {
		// Only documented helper errors may reach the control API. Never send
		// process diagnostics, paths or an arbitrary terminal license code.
		switch code := str(result["error"], ""); code {
		case "device_store_busy", "device_store_locked", "device_store_unavailable",
			"device_store_denied", "device_key_missing", "device_session_unreadable",
			"invalid_request", "invalid_signature", "invalid_session":
			return nil, Error(code)
		default:
			return nil, Error("device_helper_failed")
		}
	}
	if runErr != nil {
		return nil, Error("device_helper_failed")
	}
	return result, nil
}

type boundedBuffer struct {
	data     bytes.Buffer
	limit    int
	exceeded bool
}

func (b *boundedBuffer) Write(p []byte) (int, error) {
	if b.data.Len()+len(p) > b.limit {
		b.exceeded = true
		return 0, errors.New("output limit")
	}
	return b.data.Write(p)
}
func (b *boundedBuffer) Bytes() []byte { return b.data.Bytes() }
func (d NativeDevice) Identity(ctx context.Context, create bool) (map[string]any, error) {
	r, e := d.call(ctx, "identity", map[string]any{"create": create})
	if e != nil {
		return nil, e
	}
	pub, ok := r["publicKey"].(map[string]any)
	if !ok {
		return nil, Error("device_store_unavailable")
	}
	return pub, nil
}
func (d NativeDevice) Sign(ctx context.Context, message string) (string, error) {
	r, e := d.call(ctx, "sign", map[string]any{"message": message})
	if e != nil {
		return "", e
	}
	data, e := base64.StdEncoding.DecodeString(str(r["signature"], ""))
	if e != nil {
		return "", Error("invalid_signature")
	}
	if r["signatureFormat"] == "ieee-p1363" {
		if len(data) != 64 {
			return "", Error("invalid_signature")
		}
		return base64.RawURLEncoding.EncodeToString(data), nil
	}
	if format := str(r["signatureFormat"], ""); format != "" && format != "der" {
		return "", Error("invalid_signature")
	}
	var pair struct{ R, S *big.Int }
	rest, e := asn1.Unmarshal(data, &pair)
	if e != nil || len(rest) != 0 || pair.R == nil || pair.S == nil || pair.R.Sign() < 1 || pair.S.Sign() < 1 || pair.R.BitLen() > 256 || pair.S.BitLen() > 256 {
		return "", Error("invalid_signature")
	}
	raw := make([]byte, 64)
	pair.R.FillBytes(raw[:32])
	pair.S.FillBytes(raw[32:])
	return base64.RawURLEncoding.EncodeToString(raw), nil
}
func (d NativeDevice) ReadSession(ctx context.Context) (*Session, error) {
	r, e := d.call(ctx, "read-session", nil)
	if e != nil {
		return nil, e
	}
	if r["session"] == nil {
		return nil, nil
	}
	var s Session
	if json.Unmarshal([]byte(str(r["session"], "")), &s) != nil || s.LicenseID == "" || s.Session == "" {
		return nil, Error("invalid_session")
	}
	return &s, nil
}
func (d NativeDevice) WriteSession(ctx context.Context, s *Session) error {
	b, e := json.Marshal(s)
	if e != nil {
		return e
	}
	_, e = d.call(ctx, "write-session", map[string]any{"session": string(b)})
	return e
}
func (d NativeDevice) DeleteSession(ctx context.Context) error {
	_, e := d.call(ctx, "delete-session", nil)
	return e
}
