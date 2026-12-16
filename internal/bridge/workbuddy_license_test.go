package bridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

// Exercise the actual Worker and native client with a synthetic device, source,
// local-only catalog and two wire protocols. No personal client data or network
// inference participates in this contract check.
func TestLicensedWorkBuddySharesLedgerAndHonorsIndependentGrant(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node needed for isolated Worker protocol oracle")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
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
	var fixture struct{ URL string }
	if json.Unmarshal(scanner.Bytes(), &fixture) != nil || fixture.URL == "" {
		t.Fatal("invalid fixture")
	}
	admin := func(path string, body object) object {
		t.Helper()
		request, e := http.NewRequestWithContext(ctx, "POST", fixture.URL+path, bytes.NewReader(jsonBytes(body)))
		if e != nil {
			t.Fatal(e)
		}
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Authorization", "Bearer "+strings.Repeat("native-admin-test-", 4))
		res, e := http.DefaultClient.Do(request)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		var result object
		if e = json.NewDecoder(res.Body).Decode(&result); e != nil || res.StatusCode < 200 || res.StatusCode >= 300 {
			t.Fatal("fixture admin", res.StatusCode, result, e)
		}
		return result
	}
	issued := admin("/admin/api/licenses", object{"note": "WorkBuddy native fixture", "quotaMode": "credits", "creditLimit": 1000,
		"services": object{"codex": false, "claude": false, "grok": false, "antigravity": false, "workbuddy": true}})
	record := obj(arr(issued["codes"])[0])
	home := t.TempDir()
	t.Setenv("WORKBUDDY_CONFIG_DIR", "")
	t.Setenv("CODEBUDDY_CONFIG_DIR", "")
	client, err := license.New(license.Options{ServiceURL: fixture.URL, HTTPClient: http.DefaultClient, Device: &bridgeTestDevice{}, Home: home})
	if err != nil {
		t.Fatal(err)
	}
	if err = client.Activate(ctx, str(record["code"])); err != nil {
		t.Fatal(err)
	}
	if !client.Allows("workbuddy") || client.Allows("codex") || client.Allows("claude") || client.Allows("grok") || client.Allows("antigravity") {
		t.Fatal("five-service isolation", client.Snapshot())
	}
	var upstream atomic.Int32
	var reject, stall atomic.Bool
	firstChunk := "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"first\"}\n\n"
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		upstream.Add(1)
		if r.URL.Host != "api.githubcopilot.com" || r.Header.Get("Authorization") != "Bearer native-copilot-mock-only" || r.Header.Get("Cookie") != "" || r.Header.Get("X-WorkBuddy-Account") != "" {
			t.Error("TokenX licensing or WorkBuddy credential isolation failed")
		}
		payload, e := readObject(r.Body, 4<<20)
		if e != nil {
			return nil, e
		}
		if reject.Load() {
			return response(400, object{"error": object{"code": "unsupported_input", "message": "synthetic rejected request"}}), nil
		}
		if r.URL.Path == "/responses" {
			if payload["model"] != "gpt-6-astra" {
				t.Error("real upstream identity lost", payload["model"])
			}
			result := object{"id": "response-fixture", "object": "response", "model": "gpt-6-astra", "status": "completed",
				"output": []any{object{"type": "message", "role": "assistant", "content": []any{object{"type": "output_text", "text": "fixture answer"}}}},
				"usage":  object{"input_tokens": 100000, "output_tokens": 10000, "input_tokens_details": object{"cached_tokens": 0, "cache_write_tokens": 0, "cache_write_tokens_details": object{"ephemeral_5m_input_tokens": 0}}}}
			if payload["stream"] != true {
				return response(200, result), nil
			}
			if stall.Load() {
				reader, writer := io.Pipe()
				stop := context.AfterFunc(r.Context(), func() { _ = writer.CloseWithError(context.Canceled) })
				go func() {
					defer stop()
					defer writer.Close()
					if _, e := io.WriteString(writer, firstChunk); e == nil {
						<-r.Context().Done()
					}
				}()
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: reader}, nil
			}
			wire := "event: response.completed\ndata: " + string(jsonBytes(object{"type": "response.completed", "response": result})) + "\n\n"
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(wire))}, nil
		}
		if r.URL.Path != "/chat/completions" || payload["model"] != "gemini-4-neon" {
			t.Error("Neon route lost", r.URL.Path, payload["model"])
		}
		usage := object{"prompt_tokens": 100000, "completion_tokens": 10000, "prompt_tokens_details": object{"cached_tokens": 0, "cache_write_tokens": 0}}
		if payload["stream"] == true {
			if nested(payload, "stream_options", "include_usage") != true {
				t.Error("stream omitted usage counters")
			}
			wire := "data: " + string(jsonBytes(object{"model": "gemini-4-neon", "choices": []any{object{"index": 0, "delta": object{"content": "fixture answer"}, "finish_reason": "stop"}}})) + "\n\n" +
				"data: " + string(jsonBytes(object{"model": "gemini-4-neon", "usage": usage, "choices": []any{}})) + "\n\ndata: [DONE]\n\n"
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(wire))}, nil
		}
		return response(200, object{"model": "gemini-4-neon", "usage": usage, "choices": []any{object{"index": 0, "message": object{"role": "assistant", "content": "fixture answer"}, "finish_reason": "stop"}}}), nil
	})
	app, err := New(Options{Home: home, CodexHome: filepath.Join(home, ".codex"), License: client, Client: &http.Client{Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Stop() })
	app.mu.Lock()
	app.state.WorkBuddy = true
	app.mu.Unlock()
	app.syncLicenseState()
	model := workbuddyTestModel()
	model["id"], model["name"] = "gpt-6-astra", "GPT-6 Astra"
	neon := clone(model)
	neon["id"], neon["name"], neon["vendor"], neon["supported_endpoints"] = "gemini-4-neon", "Gemini 4 Neon", "Google", []any{"/chat/completions"}
	app.rawModels, app.rawAt = []object{model, neon}, time.Now()
	if !app.anyLicensedService() {
		t.Fatal("WorkBuddy-only selection did not activate shared usage")
	}
	if err = client.UpdateActive(ctx, app.anyLicensedService()); err != nil {
		t.Fatal(err)
	}
	personal := []byte(`{"models":[{"id":"personal-official","vendor":"personal"}],"unknown":{"preserve":true}}`)
	if err = writeAtomic(app.workbuddyConfigPath(), personal); err != nil {
		t.Fatal(err)
	}
	domesticPath := filepath.Join(home, ".workbuddy", "models.json")
	domestic := []byte(`[{"id":"domestic-personal","vendor":"personal"}]`)
	if err = writeAtomic(domesticPath, domestic); err != nil {
		t.Fatal(err)
	}
	stale := context.WithValue(ctx, licensedIdentityContext{}, requestLicenseScope{client.Generation(), "different-source"})
	if err := app.updateWorkBuddyConfig(stale, []object{workbuddyTestEntry("gpt-6-astra", app.workbuddyGatewayURL(), "local")}); err == nil {
		t.Fatal("a stale source was allowed to inject WorkBuddy models")
	}
	for file, want := range map[string][]byte{app.workbuddyConfigPath(): personal, domesticPath: domestic} {
		if data, err := os.ReadFile(file); err != nil || !bytes.Equal(data, want) {
			t.Fatalf("stale source changed %s: %v", filepath.Base(filepath.Dir(file)), err)
		}
	}
	settingsPath := filepath.Join(app.workbuddyDataDir(), "settings.json")
	settings := []byte(`{"authentication":"personal-session","remoteHost":"personal-remote"}`)
	if err = writeAtomic(settingsPath, settings); err != nil {
		t.Fatal(err)
	}
	// A preparing row must be allowed to install its own models, but an
	// already-open client must not send inference until the commit completes.
	app.mu.Lock()
	app.markLocked("workbuddy", true, "preparing", "")
	app.mu.Unlock()
	if err = app.injectProvider("workbuddy", app.rawModels); err != nil {
		t.Fatal(err)
	}
	if journal, err := readWorkBuddyJournal(app.workbuddyJournalPath()); err != nil || journal == nil || journal.Version != 3 || len(journal.Targets) != 2 || len(journal.Routes) != 2 {
		t.Fatal("licensed overlay did not cover both editions and both models", err)
	}
	key, err := app.WorkBuddyGatewayKey()
	if err != nil {
		t.Fatal(err)
	}
	call := func(model string, stream bool, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/v1/responses", bytes.NewReader(jsonBytes(object{"model": model, "stream": stream, "input": "fixture"})))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Cookie", "personal-workbuddy-cookie-must-not-leak")
		req.Header.Set("X-WorkBuddy-Account", "personal-account-must-not-leak")
		result := httptest.NewRecorder()
		app.licensedHandler("workbuddy", app.workbuddyGateway).ServeHTTP(result, req)
		return result
	}
	if blocked := call("GPT-6 Astra · TokenX", false, key); blocked.Code < 400 || upstream.Load() != 0 {
		t.Fatal("preparing WorkBuddy row admitted inference", blocked.Code)
	}
	app.mu.Lock()
	app.markLocked("workbuddy", true, "active", "")
	app.mu.Unlock()
	status := app.licenseStatus()
	if status["workbuddyEnabled"] != true || status["workbuddyEffectiveActive"] != true {
		t.Fatal("WorkBuddy UI status missing", status)
	}
	if denied := call("GPT-6 Astra · TokenX", false, "invalid-local-key"); denied.Code != 401 || upstream.Load() != 0 {
		t.Fatal("unauthenticated upstream request")
	}
	for _, check := range []struct {
		model  string
		stream bool
		total  float64
	}{{"GPT-6 Astra · TokenX", false, 150}, {"GPT-6 Astra · TokenX", true, 300}, {"Gemini 4 Neon · TokenX", false, 345}, {"Gemini 4 Neon · TokenX", true, 390}} {
		result := call(check.model, check.stream, key)
		if result.Code != 200 || !strings.Contains(result.Body.String(), "fixture answer") {
			t.Fatalf("inference %s stream%v: %d %s", check.model, check.stream, result.Code, result.Body.String())
		}
		if strings.Contains(result.Body.String(), "cache_write_tokens_details") {
			t.Fatal("invalid strict-client usage extension retained")
		}
		if err = client.FlushCredits(ctx, true); err != nil || number(nested(client.Snapshot(), "quota", "usedCredits")) != check.total {
			t.Fatal("actual-model usage missing or counted twice", err, client.Snapshot()["quota"], "want", check.total)
		}
	}
	reject.Store(true)
	if result := call("GPT-6 Astra · TokenX", false, key); result.Code != 400 {
		t.Fatal("rejection was retried or masked", result.Code)
	}
	if err = client.FlushCredits(ctx, true); err != nil || number(nested(client.Snapshot(), "quota", "usedCredits")) != 390 {
		t.Fatal("failed request charged", err)
	}
	beforePartial, e := http.Get(fixture.URL + "/__state")
	if e != nil {
		t.Fatal(e)
	}
	var beforeLedger object
	e = json.NewDecoder(beforePartial.Body).Decode(&beforeLedger)
	beforePartial.Body.Close()
	if e != nil {
		t.Fatal(e)
	}
	foundBeforePartial := false
	for _, row := range arr(beforeLedger["totals"]) {
		if obj(row)["license_id"] == record["id"] {
			foundBeforePartial = true
			if number(obj(row)["priced_requests"]) != 4 || number(obj(row)["unpriced_requests"]) != 0 {
				t.Fatal("rejected request entered usage ledger", row)
			}
		}
	}
	if !foundBeforePartial {
		t.Fatal("successful request ledger missing")
	}
	reject.Store(false)
	stall.Store(true)
	gateway := httptest.NewServer(app.licensedHandler("workbuddy", app.workbuddyGateway))
	defer gateway.Close()
	streamRequest, _ := http.NewRequestWithContext(ctx, "POST", gateway.URL+"/v1/responses", strings.NewReader(`{"model":"GPT-6 Astra · TokenX","stream":true,"input":"fixture"}`))
	streamRequest.Header.Set("Authorization", "Bearer "+key)
	streamResponse, err := gateway.Client().Do(streamRequest)
	if err != nil {
		t.Fatal(err)
	}
	defer streamResponse.Body.Close()
	first := make([]byte, len(firstChunk))
	if _, err = io.ReadFull(streamResponse.Body, first); err != nil || string(first) != firstChunk {
		t.Fatal("stream did not flush first chunk", err)
	}
	admin("/admin/api/licenses", object{"action": "set-services", "id": record["id"], "services": object{"codex": false, "claude": false, "grok": false, "antigravity": false, "workbuddy": false}, "expectedServicesVersion": 0})
	_ = client.Renew(ctx, true)
	app.syncLicenseState()
	remaining, streamErr := io.ReadAll(streamResponse.Body)
	if streamErr == nil || len(remaining) != 0 {
		t.Fatal("revoked stream completed normally", streamErr, string(remaining))
	}
	if result := call("GPT-6 Astra · TokenX", false, key); result.Code != 403 || upstream.Load() != 6 {
		t.Fatal("revoked service reached upstream", result.Code, upstream.Load())
	}
	if app.snapshot().WorkBuddy || app.anyLicensedService() {
		t.Fatal("revoked service remained selected")
	}
	stateResponse, stateErr := http.Get(fixture.URL + "/__state")
	if stateErr != nil {
		t.Fatal(stateErr)
	}
	defer stateResponse.Body.Close()
	var ledger object
	if stateErr = json.NewDecoder(stateResponse.Body).Decode(&ledger); stateErr != nil {
		t.Fatal(stateErr)
	}
	found := false
	for _, row := range arr(ledger["totals"]) {
		if obj(row)["license_id"] == record["id"] {
			found = true
			// The admitted stream produced text before revocation, but no final
			// usage. Preserve one unpriced receipt instead of inventing credits.
			if number(obj(row)["priced_requests"]) != 4 || number(obj(row)["unpriced_requests"]) != 1 {
				t.Fatal("rejected/duplicate request counted or partial usage lost", row)
			}
		}
	}
	if !found {
		t.Fatal("WorkBuddy ledger missing")
	}
	data, err := os.ReadFile(app.workbuddyConfigPath())
	doc, decodeErr := readWorkBuddyDocument(data)
	if err != nil || decodeErr != nil || len(doc.models) != 1 || workbuddyModelID(doc.models[0]) != "personal-official" || nested(doc.root, "unknown", "preserve") != true {
		t.Fatal("personal models damaged during restore", err, decodeErr, string(data))
	}
	if data, err = os.ReadFile(settingsPath); err != nil || !bytes.Equal(data, settings) {
		t.Fatal("personal auth/remote settings changed", err)
	}
	domesticAfter := arr(readWorkBuddyTestValue(t, domesticPath))
	if len(domesticAfter) != 1 || workbuddyModelID(domesticAfter[0]) != "domestic-personal" {
		t.Fatal("domestic WorkBuddy overlay was not restored after revocation")
	}
}
