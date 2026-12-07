package license

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// Re-exec only this fixture instead of touching CNG, Keychain or live identity.
// A test namespace is mandatory even though this helper never opens a store.
func TestMain(m *testing.M) {
	if root := os.Getenv("TOKENX_TEST_DEVICE_HELPER"); root != "" {
		os.Exit(deviceHelperFixture(root))
	}
	os.Exit(m.Run())
}

func deviceHelperFixture(root string) int {
	input, _ := io.ReadAll(io.LimitReader(os.Stdin, 131073))
	var command map[string]any
	if json.Unmarshal(input, &command) != nil || !strings.HasPrefix(str(command["testNamespace"], ""), "test-") {
		return 2
	}
	emit := func(result map[string]any) int {
		_ = json.NewEncoder(os.Stdout).Encode(result)
		if result["ok"] != true {
			return 1
		}
		return 0
	}
	failure := func(code string) int { return emit(map[string]any{"ok": false, "error": code}) }
	lock := filepath.Join(root, "active")
	f, err := os.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		_ = os.WriteFile(filepath.Join(root, "overlap"), []byte("overlap"), 0600)
		return failure("device_store_busy")
	}
	f.Close()
	defer os.Remove(lock)
	action := str(command["action"], "")
	log, _ := os.OpenFile(filepath.Join(root, "calls"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if log == nil {
		return 2
	}
	fmt.Fprintf(log, "%s %x\n", action, sha256.Sum256(input))
	log.Close()
	mode, _ := os.ReadFile(filepath.Join(root, "mode"))
	switch string(mode) {
	case "busy-once":
		if _, err := os.Stat(filepath.Join(root, "retried")); os.IsNotExist(err) {
			_ = os.WriteFile(filepath.Join(root, "retried"), nil, 0600)
			return failure("device_store_busy")
		}
	case "busy-always":
		return failure("device_store_busy")
	case "locked":
		return failure("device_store_locked")
	case "missing":
		return failure("device_key_missing")
	case "unavailable":
		return failure("device_store_unavailable")
	case "cancel":
		time.Sleep(10 * time.Second)
	case "concurrent":
		time.Sleep(30 * time.Millisecond)
	case "bad-exit":
		emit(map[string]any{"ok": true, "session": nil})
		return 1
	}
	key := &ecdsa.PrivateKey{PublicKey: ecdsa.PublicKey{Curve: elliptic.P256()}, D: big.NewInt(1)}
	key.X, key.Y = key.Curve.ScalarBaseMult(key.D.Bytes())
	switch action {
	case "identity":
		return emit(map[string]any{"ok": true, "publicKey": map[string]any{"kty": "EC", "crv": "P-256", "x": base64.RawURLEncoding.EncodeToString(key.X.FillBytes(make([]byte, 32))), "y": base64.RawURLEncoding.EncodeToString(key.Y.FillBytes(make([]byte, 32)))}})
	case "sign":
		hash := sha256.Sum256([]byte(str(command["message"], "")))
		r, s, err := ecdsa.Sign(rand.Reader, key, hash[:])
		if err != nil {
			return 2
		}
		signature := make([]byte, 64)
		r.FillBytes(signature[:32])
		s.FillBytes(signature[32:])
		return emit(map[string]any{"ok": true, "signatureFormat": "ieee-p1363", "signature": base64.StdEncoding.EncodeToString(signature)})
	case "read-session":
		return emit(map[string]any{"ok": true, "session": nil})
	case "write-session", "delete-session":
		return emit(map[string]any{"ok": true})
	}
	return failure("invalid_request")
}

func nativeDeviceFixture(t *testing.T, mode string) (NativeDevice, string) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("TOKENX_TEST_DEVICE_HELPER", root)
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	setDeviceHelperMode(t, root, mode)
	return NativeDevice{HelperPath: executable, TestNamespace: "test-native-helper"}, root
}

func setDeviceHelperMode(t *testing.T, root, mode string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, "mode"), []byte(mode), 0600); err != nil {
		t.Fatal(err)
	}
}

func deviceHelperCalls(t *testing.T, root string) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, "calls"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func TestNativeDeviceRecoversTransientStoreWithIdenticalOperation(t *testing.T) {
	d, root := nativeDeviceFixture(t, "busy-once")
	message := "disposable device proof"
	signature, err := d.Sign(context.Background(), message)
	if err != nil {
		t.Fatal(err)
	}
	calls := deviceHelperCalls(t, root)
	if len(calls) != 2 || calls[0] != calls[1] {
		t.Fatalf("expected one identical retry, got %v", calls)
	}
	x, y := elliptic.P256().ScalarBaseMult([]byte{1})
	raw, _ := base64.RawURLEncoding.DecodeString(signature)
	hash := sha256.Sum256([]byte(message))
	if len(raw) != 64 || !ecdsa.Verify(&ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, hash[:], new(big.Int).SetBytes(raw[:32]), new(big.Int).SetBytes(raw[32:])) {
		t.Fatal("retry did not return a valid same-identity signature")
	}
}

func TestNativeDeviceRetriesAreBoundedAndHardFailuresStayClosed(t *testing.T) {
	for _, tc := range []struct {
		mode, code string
		attempts   int
	}{
		{"busy-always", "device_store_busy", 4},
		{"locked", "device_store_locked", 1},
		{"missing", "device_key_missing", 1},
		{"unavailable", "device_store_unavailable", 1},
		{"bad-exit", "device_store_unavailable", 1},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			d, root := nativeDeviceFixture(t, tc.mode)
			if _, err := d.Sign(context.Background(), "fixture"); Code(err) != tc.code {
				t.Fatalf("error = %v, want %s", err, tc.code)
			}
			calls := deviceHelperCalls(t, root)
			if len(calls) != tc.attempts {
				t.Fatalf("got %d attempts, want %d", len(calls), tc.attempts)
			}
			for _, call := range calls {
				if !strings.HasPrefix(call, "sign ") {
					t.Fatal("recovery altered device/session:", call)
				}
			}
		})
	}
}

func TestNativeDeviceSerializesConcurrentCopies(t *testing.T) {
	d, root := nativeDeviceFixture(t, "concurrent")
	var group sync.WaitGroup
	for i := 0; i < 10; i++ {
		group.Go(func() {
			copy := d
			if _, err := copy.Sign(context.Background(), "concurrent fixture"); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if _, err := os.Stat(filepath.Join(root, "overlap")); !os.IsNotExist(err) {
		t.Fatal("multiple helper processes touched the store concurrently")
	}
	if len(deviceHelperCalls(t, root)) != 10 {
		t.Fatal("contention caused an unexpected retry")
	}
}

func TestNativeDeviceQueueAndRetryRespectCancellation(t *testing.T) {
	for _, queued := range []bool{false, true} {
		t.Run(fmt.Sprint(queued), func(t *testing.T) {
			d, root := nativeDeviceFixture(t, "busy-always")
			if queued {
				nativeDeviceCalls <- struct{}{}
				defer func() { <-nativeDeviceCalls }()
			}
			ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
			defer cancel()
			if _, err := d.Sign(ctx, "cancelled fixture"); Code(err) != "operation_cancelled" {
				t.Fatalf("error = %v", err)
			}
			if calls := deviceHelperCalls(t, root); queued && len(calls) != 0 || !queued && len(calls) > 1 {
				t.Fatal("cancelled call started or retried a helper:", calls)
			}
		})
	}
}

func TestInferenceStoreFailureRecoversWithoutDiscardingActivation(t *testing.T) {
	d, root := nativeDeviceFixture(t, "success")
	f := fixture(t)
	c := f.client(t, d, t.TempDir())
	activate(t, c)
	generation := c.Generation()
	setDeviceHelperMode(t, root, "busy-once")
	if err := c.BeforeInference(context.Background(), "gpt-6.2-astra", "codex"); err != nil {
		t.Fatal("transient store failure escaped inference preflight:", err)
	}
	setDeviceHelperMode(t, root, "locked")
	if err := c.BeforeInference(context.Background(), "gpt-6.2-astra", "codex"); Code(err) != "device_store_locked" {
		t.Fatal("locked store allowed inference:", err)
	}
	if !c.HasSession() || c.Generation() != generation {
		t.Fatal("store failure discarded activation")
	}
	setDeviceHelperMode(t, root, "success")
	if err := c.BeforeInference(context.Background(), "gpt-6.2-astra", "codex"); err != nil {
		t.Fatal("unlock did not recover inference on the existing session:", err)
	}
	for _, call := range deviceHelperCalls(t, root) {
		if strings.HasPrefix(call, "delete-session ") {
			t.Fatal("store failure deleted the activation")
		}
	}
}
