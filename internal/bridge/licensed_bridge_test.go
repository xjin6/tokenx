package bridge

import (
	"bufio"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

type bridgeTestDevice struct {
	mu    sync.Mutex
	key   *ecdsa.PrivateKey
	saved *license.Session
}

func (d *bridgeTestDevice) Identity(_ context.Context, create bool) (map[string]any, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.key == nil {
		if !create {
			return nil, license.Error("device_key_missing")
		}
		d.key, _ = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	}
	return object{"kty": "EC", "crv": "P-256", "x": base64.RawURLEncoding.EncodeToString(d.key.X.FillBytes(make([]byte, 32))), "y": base64.RawURLEncoding.EncodeToString(d.key.Y.FillBytes(make([]byte, 32)))}, nil
}
func (d *bridgeTestDevice) Sign(_ context.Context, message string) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	sum := sha256.Sum256([]byte(message))
	r, s, e := ecdsa.Sign(rand.Reader, d.key, sum[:])
	if e != nil {
		return "", e
	}
	out := make([]byte, 64)
	r.FillBytes(out[:32])
	s.FillBytes(out[32:])
	return base64.RawURLEncoding.EncodeToString(out), nil
}
func (d *bridgeTestDevice) ReadSession(context.Context) (*license.Session, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.saved == nil {
		return nil, nil
	}
	s := *d.saved
	return &s, nil
}
func (d *bridgeTestDevice) WriteSession(_ context.Context, s *license.Session) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	v := *s
	d.saved = &v
	return nil
}
func (d *bridgeTestDevice) DeleteSession(context.Context) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.saved = nil
	return nil
}

func TestNativeRequiresActivationClient(t *testing.T) {
	if _, err := New(Options{Home: t.TempDir()}); err == nil {
		t.Fatal("native app must require TokenX licensing")
	}
}

func TestNativeGatewayUsesExistingWorkerPermissionsAccountingAndRevocation(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node needed for unchanged Worker protocol oracle")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", "../license/testdata/worker-fixture.mjs")
	stdout, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = command.Wait() })
	scanner := bufio.NewScanner(stdout)
	if !scanner.Scan() {
		t.Fatal("fixture did not start")
	}
	var fixture struct{ URL, Code, ID string }
	if json.Unmarshal(scanner.Bytes(), &fixture) != nil || fixture.URL == "" {
		t.Fatal("invalid fixture")
	}
	home := t.TempDir()
	client, err := license.New(license.Options{ServiceURL: fixture.URL, HTTPClient: http.DefaultClient, Device: &bridgeTestDevice{}, Home: home})
	if err != nil {
		t.Fatal(err)
	}
	if err = client.Activate(ctx, fixture.Code); err != nil {
		t.Fatal(err)
	}
	if err = client.UpdateActive(ctx, true); err != nil {
		t.Fatal(err)
	}
	var upstream atomic.Int32
	var needGzip atomic.Bool
	largeRaw := string(jsonBytes(object{"model": "gpt-6-astra", "messages": []any{object{"role": "user", "content": strings.Repeat("private-payload-marker", 1000)}}}))
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		upstream.Add(1)
		if r.URL.Host != "api.githubcopilot.com" || r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected upstream %s", r.URL)
		}
		if r.Header.Get("Authorization") != "Bearer native-copilot-mock-only" {
			t.Error("licensing bearer not used")
		}
		if needGzip.Load() {
			if r.Header.Get("Content-Encoding") != "gzip" {
				return response(413, object{"error": "too large"}), nil
			}
			reader, e := gzip.NewReader(r.Body)
			if e != nil {
				t.Fatal(e)
			}
			decoded, e := io.ReadAll(reader)
			reader.Close()
			if e != nil || string(decoded) != largeRaw {
				t.Fatal("gzip changed inference payload", e)
			}
		}
		return response(200, object{"model": "gpt-6-astra", "usage": object{"prompt_tokens": 100000, "completion_tokens": 10000, "prompt_tokens_details": object{"cached_tokens": 0, "cache_write_tokens": 0}}, "choices": []any{}}), nil
	})
	app, err := New(Options{Home: home, CodexHome: filepath.Join(home, ".codex"), License: client, Client: &http.Client{Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	app.mu.Lock()
	app.state.Codex = true
	app.mu.Unlock()
	app.syncLicenseState()
	t.Cleanup(func() { app.mu.Lock(); app.state.Codex = false; app.mu.Unlock(); _ = app.Stop() })
	request := httptest.NewRequest("POST", "http://127.0.0.1/v1/chat/completions", strings.NewReader(`{"model":"gpt-6-astra","messages":[{"role":"user","content":"test"}]}`))
	w := httptest.NewRecorder()
	app.licensedHandler("codex", app.codex).ServeHTTP(w, request)
	if w.Code != 200 {
		t.Fatalf("inference HTTP %d: %s", w.Code, w.Body.String())
	}
	if err = client.FlushCredits(ctx, true); err != nil {
		t.Fatal(err)
	}
	if used := number(nested(client.Snapshot(), "quota", "usedCredits")); used != 150 {
		t.Fatalf("actual Worker did not account native response: %v", client.Snapshot()["quota"])
	}
	needGzip.Store(true)
	w = httptest.NewRecorder()
	app.licensedHandler("codex", app.codex).ServeHTTP(w, httptest.NewRequest("POST", "/v1/chat/completions", strings.NewReader(largeRaw)))
	if w.Code != 200 || upstream.Load() != 3 {
		t.Fatalf("lossless413 recovery failed: status%d calls%d", w.Code, upstream.Load())
	}
	if err = client.FlushCredits(ctx, true); err != nil {
		t.Fatal(err)
	}
	if number(nested(client.Snapshot(), "quota", "usedCredits")) != 300 {
		t.Fatal("failed413 attempt charged or successful retry unaccounted")
	}
	if strings.Contains(string(jsonBytes(app.diagnostics.Snapshot())), "private-payload-marker") {
		t.Fatal("diagnostics retained prompt contents")
	}
	// The native CLI and Desktop retain TokenX's one private gateway key.
	// Metadata/count-token calls must not become an unauthenticated exception.
	app.mu.Lock()
	app.state.Claude = true
	app.mu.Unlock()
	claudeKey, keyErr := app.claudeGatewayKey()
	if keyErr != nil {
		t.Fatal(keyErr)
	}
	for _, auth := range []struct {
		path, header, value string
		status              int
	}{
		{"/v1/messages/count_tokens", "", "", 401},
		{"/v1/messages/count_tokens", "Authorization", "Bearer invalid-key", 401},
		{"/v1/messages/count_tokens", "Authorization", "Bearer " + claudeKey, 200},
		{"/v1/messages/count_tokens", "x-api-key", claudeKey, 200},
		{"/claude-desktop/v1/messages/count_tokens", "Authorization", "Bearer " + claudeKey, 200},
	} {
		req := httptest.NewRequest("POST", auth.path, strings.NewReader(`{"model":"gpt-6-astra","messages":[{"role":"user","content":"test"}]}`))
		if auth.header != "" {
			req.Header.Set(auth.header, auth.value)
		}
		out := httptest.NewRecorder()
		app.licensedHandler("claude", app.claudeGateway).ServeHTTP(out, req)
		if out.Code != auth.status || upstream.Load() != 3 {
			t.Fatalf("Claude gateway authentication: %s %s => %d (want %d)", auth.path, auth.header, out.Code, auth.status)
		}
	}
	status := app.licenseStatus()
	for _, field := range []string{"session", "grant", "username", "github_token", "copilotToken"} {
		if _, ok := status[field]; ok {
			t.Fatalf("private field %s exposed", field)
		}
	}
	stale := context.WithValue(withLicensedService(ctx, "codex"), licensedIdentityContext{}, requestLicenseScope{client.Generation(), "stale-source-scope"})
	if _, err = app.request(stale, "POST", "https://api.githubcopilot.com/v1/chat/completions", []byte(`{"model":"gpt-6-astra"}`), headers("unused")); err == nil || upstream.Load() != 3 {
		t.Fatal("stale source request reached upstream")
	}
	w = httptest.NewRecorder()
	app.licensedHandler("grok", app.grokGateway).ServeHTTP(w, httptest.NewRequest("POST", "/v1/responses", strings.NewReader(`{}`)))
	if w.Code != 403 || upstream.Load() != 3 {
		t.Fatal("unavailable service reached upstream")
	}
	request, _ = http.NewRequestWithContext(ctx, "POST", fixture.URL+"/admin/api/licenses/"+fixture.ID+"/disable", strings.NewReader(`{}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+strings.Repeat("native-admin-test-", 4))
	resp, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatal("fixture disable failed")
	}
	w = httptest.NewRecorder()
	app.licensedHandler("codex", app.codex).ServeHTTP(w, httptest.NewRequest("POST", "/v1/chat/completions", strings.NewReader(`{"model":"gpt-6-astra"}`)))
	if w.Code == 200 || upstream.Load() != 3 {
		t.Fatal("revoked activation was allowed to infer")
	}
	// An independent Grok launcher must obtain the same shared time lease and
	// reload preferences without restarting its model/cache generation each time.
	request, _ = http.NewRequestWithContext(ctx, "POST", fixture.URL+"/admin/api/licenses", strings.NewReader(`{"note":"Grok native fixture","quotaMode":"time","dailyLimit":60,"services":{"codex":false,"claude":false,"grok":true}}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+strings.Repeat("native-admin-test-", 4))
	resp, err = http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	var issued struct{ Codes []struct{ Code string } }
	err = json.NewDecoder(resp.Body).Decode(&issued)
	resp.Body.Close()
	if err != nil || len(issued.Codes) != 1 {
		t.Fatal("Grok fixture issuance failed", err)
	}
	grokHome := t.TempDir()
	grokClient, err := license.New(license.Options{ServiceURL: fixture.URL, HTTPClient: http.DefaultClient, Device: &bridgeTestDevice{}, Home: grokHome})
	if err != nil {
		t.Fatal(err)
	}
	if err = grokClient.Activate(ctx, issued.Codes[0].Code); err != nil {
		t.Fatal(err)
	}
	grokApp, err := New(Options{Home: grokHome, CodexHome: filepath.Join(grokHome, ".codex"), License: grokClient, Client: &http.Client{Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = grokApp.Stop() })
	// TokenX 2.5 saves bridge preferences without a Grok revision. Reading the
	// unchanged legacy file repeatedly must keep the same active stream epoch.
	if err = writeJSON(grokApp.path("session.json"), object{"version": 1, "grokEnabled": true}); err != nil {
		t.Fatal(err)
	}
	if err = grokApp.LoadGrokSession(); err != nil {
		t.Fatal(err)
	}
	if !grokClient.Authorized() || !grokApp.snapshot().Grok {
		t.Fatal("standalone Grok did not receive a time lease")
	}
	beforeGeneration := grokApp.accountGeneration
	beforeRevision, beforeContext := grokApp.snapshot().GrokRevision, grokApp.grokCtx
	if err = grokApp.LoadGrokSession(); err != nil {
		t.Fatal(err)
	}
	if grokApp.accountGeneration != beforeGeneration {
		t.Fatal("preference reload invalidated unchanged Grok session")
	}
	if grokApp.snapshot().GrokRevision != beforeRevision || beforeContext.Err() != nil {
		t.Fatal("legacy preference reload canceled unchanged Grok requests")
	}
}

func TestServerProviderAliasesPreserveCustomConfigAndOldThreads(t *testing.T) {
	source := "model_provider = \"custom\"\n[model_providers.custom]\nname=\"User\"\nbase_url=\"https://example.test/v1\"\n"
	got := injectConfigOptionsWithAliases(source, 18921, "/tmp/catalog.json", true, "", nil, []string{"old-tokenx", "custom", "openai", "../bad"})
	if !strings.Contains(got, "[model_providers.old-tokenx]") || strings.Count(got, "[model_providers.custom]") != 1 || strings.Contains(got, "[model_providers.openai]") {
		t.Fatal(got)
	}
	restored := restoreConfig(got, source, "/tmp/catalog.json")
	if strings.Contains(restored, "old-tokenx") || !strings.Contains(restored, `model_provider = "custom"`) || !strings.Contains(restored, "https://example.test/v1") {
		t.Fatal(restored)
	}
	for _, base := range []string{"https://remote.test/v1", "http://127.0.0.1:18921/other", "https://127.0.0.1:18921/v1"} {
		custom := "[model_providers.copilot-bridge]\nname = \"User\"\nbase_url = " + string(jsonBytes(base)) + "\n"
		injected := injectConfigOptionsWithAliases(custom, 18921, "", true, "", nil, []string{"copilot-bridge"})
		if !strings.Contains(injected, custom) || strings.Count(injected, "[model_providers.copilot-bridge]") != 1 {
			t.Fatal("custom provider overwritten", injected)
		}
	}
}
