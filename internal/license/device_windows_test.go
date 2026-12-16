package license

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestWindowsDeviceLaunchFailures(t *testing.T) {
	for _, tc := range []struct {
		code syscall.Errno
		want string
	}{
		{32, "device_store_busy"}, {33, "device_store_busy"}, {170, "device_store_busy"},
		{5, "device_helper_blocked"}, {577, "device_helper_blocked"}, {1260, "device_helper_blocked"},
		{2, "device_helper_missing"}, {193, "device_helper_failed"},
	} {
		if got := Code(helperFileError(&os.PathError{Op: "start", Path: "private", Err: tc.code})); got != tc.want {
			t.Fatalf("Win32 error %d returned %q, expected %q", tc.code, got, tc.want)
		}
	}
}

// Exercise the actual framework helper through the GUI client's console-free
// pipes. Only test-namespaced synthetic session data is written, no Key Storage
// Provider is opened and the user's enrolled device identity is never touched.
func TestWindowsNoConsoleDPAPISessionRoundTrip(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	root := os.Getenv("SystemRoot")
	if root == "" {
		t.Fatal("Windows system root is unavailable")
	}
	var compiler string
	for _, family := range []string{"Framework64", "Framework"} {
		path := filepath.Join(root, "Microsoft.NET", family, "v4.0.30319", "csc.exe")
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			compiler = path
			break
		}
	}
	if compiler == "" {
		t.Fatal("the native Windows build requires the .NET Framework compiler")
	}
	exe := filepath.Join(t.TempDir(), "device-test.exe")
	cmd := exec.CommandContext(ctx, compiler, "/nologo", "/optimize+", "/target:exe",
		"/reference:System.Web.Extensions.dll", "/reference:System.Security.dll",
		"/out:"+exe, filepath.Join("..", "..", "native", "windows", "device-key.cs"))
	configureCommand(cmd)
	if cmd.SysProcAttr == nil || cmd.SysProcAttr.CreationFlags&0x08000000 == 0 {
		t.Fatal("the helper would briefly create a Windows console")
	}
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("compile Windows device adapter: %v: %s", err, output)
	}
	ns := "test-native-" + rand.Text()
	d := NativeDevice{HelperPath: exe, TestNamespace: ns}
	base, err := os.UserCacheDir()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(base, "TokenX", "identity", ns)
	if _, err := os.Lstat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("test store unexpectedly exists")
	}
	t.Cleanup(func() {
		if err := d.DeleteSession(context.Background()); err != nil {
			t.Error(err)
		}
		if err := os.Remove(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
			t.Error(err)
		}
	})
	if s, err := d.ReadSession(ctx); err != nil || s != nil {
		t.Fatal("initial session read", err)
	}
	s := &Session{LicenseID: "fixture", ServiceURL: "https://example.invalid", ServiceProtocol: 4}
	for _, value := range []string{"synthetic-session-1", "synthetic-session-2-续期"} {
		s.Session = value
		if err := d.WriteSession(ctx, s); err != nil {
			t.Fatal("DPAPI write", err)
		}
		if read, err := d.ReadSession(ctx); err != nil || read == nil || *read != *s {
			t.Fatal("DPAPI read", err)
		}
	}
	encrypted := filepath.Join(dir, "license-session.bin")
	bytes, err := os.ReadFile(encrypted)
	if err != nil || len(bytes) == 0 {
		t.Fatal("missing synthetic DPAPI ciphertext", err)
	}
	bytes[len(bytes)-1] ^= 1
	if err := os.WriteFile(encrypted, bytes, 0600); err != nil {
		t.Fatal(err)
	}
	if read, err := d.ReadSession(ctx); read != nil || Code(err) != "device_session_unreadable" {
		t.Fatal("corrupt DPAPI data was accepted or mistaken for a locked device", err)
	}
}
