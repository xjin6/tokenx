package bridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

type historyLicenseFixture struct {
	app        *App
	client     *license.Client
	ctx        context.Context
	endpoint   string
	licenseID  string
	preflights atomic.Int32
}

func newHistoryLicenseFixture(t *testing.T, transport roundTripFunc) *historyLicenseFixture {
	return historyFixtureWithOptions(t, transport, nil)
}

func historyFixtureWithOptions(t *testing.T, transport roundTripFunc, configure func(*license.Options)) *historyLicenseFixture {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node needed for isolated Worker protocol oracle")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	command := exec.CommandContext(ctx, "node", "../license/testdata/worker-fixture.mjs")
	stdout, err := command.StdoutPipe()
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	if err = command.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = command.Wait() })
	scanner := bufio.NewScanner(stdout)
	if !scanner.Scan() {
		t.Fatal("isolated Worker fixture did not start")
	}
	var endpoint struct{ URL, Code, ID string }
	if json.Unmarshal(scanner.Bytes(), &endpoint) != nil || endpoint.URL == "" {
		t.Fatal("invalid Worker fixture endpoint")
	}
	f := &historyLicenseFixture{ctx: ctx, endpoint: endpoint.URL, licenseID: endpoint.ID}
	serviceHTTP := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		// Count actual signed admission checks at the unchanged Worker. Merely
		// refreshing a cached bearer must not count as a retry authorization.
		if r.URL.Path == "/v1/usage" {
			raw, e := io.ReadAll(r.Body)
			if e != nil {
				return nil, e
			}
			r.Body.Close()
			r.Body = io.NopCloser(bytes.NewReader(raw))
			var envelope, message object
			_ = json.Unmarshal(raw, &envelope)
			_ = json.Unmarshal([]byte(str(envelope["message"])), &message)
			if message["event"] == "status" && message["model"] == "gpt-6-astra" {
				f.preflights.Add(1)
			}
		}
		return http.DefaultTransport.RoundTrip(r)
	})}
	home := t.TempDir()
	options := license.Options{ServiceURL: endpoint.URL, HTTPClient: serviceHTTP, Device: &bridgeTestDevice{}, Home: home}
	if configure != nil {
		configure(&options)
	}
	f.client, err = license.New(options)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.client.Activate(ctx, endpoint.Code); err != nil {
		t.Fatal(err)
	}
	f.app, err = New(Options{Home: home, CodexHome: filepath.Join(home, ".codex"), License: f.client, Client: &http.Client{Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		f.app.mu.Lock()
		f.app.state.Codex = false
		f.app.mu.Unlock()
		_ = f.app.Stop()
	})
	f.app.mu.Lock()
	f.app.state.Codex = true
	f.app.mu.Unlock()
	f.app.syncLicenseState()
	setVerifiedModels(f.app, []object{compatibleModel("gpt-6-astra")})
	return f
}

func (f *historyLicenseFixture) admin(t *testing.T, path string, body object) {
	t.Helper()
	r, err := http.NewRequestWithContext(f.ctx, "POST", f.endpoint+path, bytes.NewReader(jsonBytes(body)))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+strings.Repeat("native-admin-test-", 4))
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("isolated admin action failed: %d %s", res.StatusCode, body)
	}
}

func (f *historyLicenseFixture) ledger(t *testing.T, credits float64, batches float64) {
	t.Helper()
	if err := f.client.FlushCredits(f.ctx, true); err != nil {
		t.Fatal(err)
	}
	if got := number(nested(f.client.Snapshot(), "quota", "usedCredits")); got != credits {
		t.Fatalf("charged %v credits, want %v", got, credits)
	}
	r, err := http.NewRequestWithContext(f.ctx, "GET", f.endpoint+"/__state", nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var state object
	if err = json.NewDecoder(res.Body).Decode(&state); err != nil || number(state["batches"]) != batches {
		t.Fatalf("Worker ledger batches = %v, want %v: %v", state["batches"], batches, err)
	}
}

func licensedHistoryPayload() []byte {
	raw := bytes.ReplaceAll(historyPayload(), []byte("gpt-6.2-astra"), []byte("gpt-6-astra"))
	// Give historical image bytes realistic size: replacing a tiny fake URL
	// with an honest omission notice would correctly make a byte overflow worse.
	for _, marker := range []string{"OLD1", "OLD2"} {
		raw = bytes.ReplaceAll(raw, []byte("base64,"+marker), []byte("base64,"+marker+strings.Repeat("A", 2048)))
	}
	return raw
}

func historyRejection(status int) *http.Response {
	message := "Too many images. Maximum allowed is 2 images."
	if status == 413 {
		message = "Payload too large"
	}
	// Even if an error body happens to carry usage-like fields, a rejected
	// attempt must never enter the credit ledger.
	return response(status, object{"error": object{"code": "invalid_request_body", "message": message},
		"model": "gpt-6-astra", "usage": object{"input_tokens": 900000, "output_tokens": 90000}})
}

func historySuccess() *http.Response {
	result := object{"id": "resp_history_fixture", "model": "gpt-6-astra", "status": "completed",
		"output": []any{}, "usage": object{"input_tokens": 100000, "output_tokens": 10000,
			"input_tokens_details": object{"cached_tokens": 0, "cache_write_tokens": 0}}}
	wire := "data: " + string(jsonBytes(object{"type": "response.completed", "response": result})) + "\n\n"
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(wire))}
}

func TestHistoryRecoveryLicensedUsageAndCompactRoute(t *testing.T) {
	for _, tc := range []struct {
		name, path string
		byteLimit  bool
		direct     bool
	}{
		{"codex-image-count", "/v1/responses", false, false},
		{"codex-gzip-then-history", "/v1/responses", true, false},
		{"compact-admission-and-usage", "/v1/responses/compact", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw := licensedHistoryPayload()
			original := bytes.Clone(raw)
			var calls atomic.Int32
			var f *historyLicenseFixture
			f = newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
				n := calls.Add(1)
				body := decodedPayload(t, r)
				if r.URL.Hostname() != "api.githubcopilot.com" || r.URL.Path != tc.path || r.Header.Get("Authorization") != "Bearer native-copilot-mock-only" {
					t.Errorf("unexpected or unauthorized upstream: %s", r.URL)
				}
				if got := f.preflights.Load(); got != n {
					t.Errorf("attempt %d had %d signed preflights", n, got)
				}
				if number(nested(f.client.Snapshot(), "quota", "usedCredits")) != 0 || number(nested(f.client.Snapshot(), "aiCreditDiagnostics", "pendingRequests")) != 0 {
					t.Error("an oversized failed attempt was billed or queued")
				}
				if n == 1 || tc.byteLimit && n == 2 {
					if !bytes.Equal(body, original) {
						t.Error("history changed before a definite limit rejection")
					}
					if n == 2 && r.Header.Get("Content-Encoding") != "gzip" {
						t.Error("byte overflow did not try lossless gzip first")
					}
					if tc.byteLimit {
						return historyRejection(413), nil
					}
					return historyRejection(403), nil
				}
				if bytes.Contains(body, []byte("base64,OLD1")) || !bytes.Contains(body, []byte("base64,NEW")) || !bytes.Contains(body, []byte("Keep the old requirement")) {
					t.Error("history recovery lost latest image/text or retained oldest image")
				}
				return historySuccess(), nil
			})
			var status int
			var reply []byte
			if tc.direct {
				ctx := context.WithValue(withLicensedService(f.ctx, "codex"), licensedIdentityContext{}, requestLicenseScope{f.client.Generation(), f.client.Scope()})
				ctx = withPayloadRecovery(ctx, "history-accounting", int64(len(raw)), f.app.diagnostics)
				res, err := f.app.request(ctx, "POST", "https://api.githubcopilot.com"+tc.path, raw, headers("untrusted-placeholder"))
				if err != nil {
					t.Fatal(err)
				}
				status = res.StatusCode
				reply, err = io.ReadAll(res.Body)
				_ = res.Body.Close()
				_ = res.Body.Close()
				if err != nil {
					t.Fatal(err)
				}
			} else {
				w := httptest.NewRecorder()
				f.app.licensedHandler("codex", f.app.codex).ServeHTTP(w, httptest.NewRequest("POST", tc.path, bytes.NewReader(raw)).WithContext(f.ctx))
				status, reply = w.Code, w.Body.Bytes()
			}
			wantAttempts := int32(2)
			if tc.byteLimit {
				wantAttempts = 3
			}
			if status != 200 || !bytes.Contains(reply, []byte("response.completed")) || calls.Load() != wantAttempts || f.preflights.Load() != wantAttempts {
				t.Fatalf("history recovery status %d, attempts %d, admissions %d: %s", status, calls.Load(), f.preflights.Load(), reply)
			}
			if !bytes.Equal(raw, original) {
				t.Fatal("saved caller history was mutated")
			}
			f.ledger(t, 150, 1)
		})
	}
}

func TestHistoryRecoveryRechecksPermissionAndIdentityBeforeReplay(t *testing.T) {
	for _, path := range []string{"/v1/responses", "/v1/responses/compact"} {
		for _, revoke := range []string{"service-permission", "identity-generation"} {
			t.Run(strings.TrimPrefix(path, "/v1/")+"/"+revoke, func(t *testing.T) {
				var calls atomic.Int32
				var f *historyLicenseFixture
				f = newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
					if calls.Add(1) != 1 {
						t.Error("revoked history retry reached inference upstream")
					}
					_ = decodedPayload(t, r)
					if revoke == "service-permission" {
						f.admin(t, "/admin/api/licenses", object{"action": "set-services", "id": f.licenseID,
							"services": object{"codex": false, "claude": true, "grok": false, "antigravity": false}, "expectedServicesVersion": 0})
					} else {
						// Reload the saved identity through the public lifecycle API.
						// It invalidates the captured generation without touching the
						// device binding; source/activation changes use this same guard.
						if loaded, err := f.client.LoadSessionLocal(f.ctx); err != nil || !loaded {
							t.Fatal("identity fixture reload failed", loaded, err)
						}
					}
					return historyRejection(403), nil
				})
				raw := licensedHistoryPayload()
				w := httptest.NewRecorder()
				f.app.licensedHandler("codex", f.app.codex).ServeHTTP(w, httptest.NewRequest("POST", path, bytes.NewReader(raw)).WithContext(f.ctx))
				if w.Code == 200 || calls.Load() != 1 {
					t.Fatalf("revocation failed: status %d, upstream %d: %s", w.Code, calls.Load(), w.Body.String())
				}
				wantError, wantPreflights := "service_not_enabled", int32(2)
				if revoke == "identity-generation" {
					wantError, wantPreflights = "source_switch_pending", 1
				}
				if !strings.Contains(w.Body.String(), wantError) || f.preflights.Load() != wantPreflights {
					t.Fatalf("wrong revocation guard: %s, admissions %d", w.Body.String(), f.preflights.Load())
				}
				f.ledger(t, 0, 0)
			})
		}
	}
}
