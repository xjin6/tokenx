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

func TestLicensedAntigravitySharesLedgerPreservesPersonalProfileAndHonorsRevocation(t *testing.T) {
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
	issued := admin("/admin/api/licenses", object{"note": "Antigravity native fixture", "quotaMode": "credits", "creditLimit": 1000,
		"services": object{"codex": false, "claude": false, "grok": false, "antigravity": true}})
	record := obj(arr(issued["codes"])[0])
	home := t.TempDir()
	client, err := license.New(license.Options{ServiceURL: fixture.URL, HTTPClient: http.DefaultClient, Device: &bridgeTestDevice{}, Home: home})
	if err != nil {
		t.Fatal(err)
	}
	if err = client.Activate(ctx, str(record["code"])); err != nil {
		t.Fatal(err)
	}
	if !client.Allows("antigravity") || client.Allows("codex") || client.Allows("claude") || client.Allows("grok") || client.Allows("workbuddy") {
		t.Fatal("Antigravity-only permission was not isolated")
	}
	var upstream atomic.Int32
	var stall atomic.Bool
	firstChunk := "data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n"
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		upstream.Add(1)
		if r.URL.Host != "api.githubcopilot.com" || r.Header.Get("Authorization") != "Bearer native-copilot-mock-only" || r.Header.Get("Cookie") != "" || r.Header.Get("X-Goog-Api-Key") != "" {
			t.Error("TokenX licensing or Google credential isolation failed")
		}
		payload, e := readObject(r.Body, 4<<20)
		if e != nil {
			return nil, e
		}
		if r.URL.Path == "/responses" {
			if payload["model"] != "gpt-6-astra" {
				t.Error("search helper model identity changed", payload["model"])
			}
			if strings.Contains(string(jsonBytes(payload)), "private workspace marker") {
				t.Error("Gemini CLI workspace details reached the hosted search helper")
			}
			result := antigravitySearchFixture()
			result["model"] = "gpt-6-astra"
			result["usage"] = object{"input_tokens": 100000, "output_tokens": 10000, "input_tokens_details": object{"cached_tokens": 0, "cache_write_tokens": 0}}
			return response(200, result), nil
		}
		if r.URL.Path != "/chat/completions" || payload["model"] != "gemini-4-neon" || payload["reasoning_effort"] != "medium" {
			t.Error("main Gemini route changed", r.URL.Path, payload["model"], payload["reasoning_effort"])
		}
		usage := object{"prompt_tokens": 100000, "completion_tokens": 10000, "prompt_tokens_details": object{"cached_tokens": 0, "cache_write_tokens": 0}}
		if payload["stream"] == true {
			if nested(payload, "stream_options", "include_usage") != true {
				t.Error("licensed streaming omitted usage counters")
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
			wire := "data: " + string(jsonBytes(object{"model": "gemini-4-neon", "choices": []any{object{"index": 0, "delta": object{"content": "fixture answer"}}}})) + "\n\n" +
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
	app.state.Antigravity = true
	app.mu.Unlock()
	app.syncLicenseState()
	helper := antigravitySearchHelperModel()
	helper["id"] = "gpt-6-astra"
	app.rawModels, app.rawAt = []object{antigravityTestModel(), helper}, time.Now()
	if !app.anyLicensedService() {
		t.Fatal("Antigravity-only selection did not activate shared usage")
	}
	if err = client.UpdateActive(ctx, app.anyLicensedService()); err != nil {
		t.Fatal(err)
	}
	personalPath := app.antigravityUserConfigPath()
	personal := []byte("{\"userSettings\":{\"theme\":\"personal\"},\"plugins\":{\"fixture\":true}}\n")
	if err = writeAtomic(personalPath, personal); err != nil {
		t.Fatal(err)
	}
	if err = app.injectAntigravity(ctx); err != nil {
		t.Fatal(err)
	}
	config, _, err := antigravityReadConfig(app.antigravityConfigPath())
	if err != nil || nested(config, "gateway", "wireProtocol") != "genai" {
		t.Fatal("native managed profile unavailable", err)
	}
	if after, err := os.ReadFile(personalPath); err != nil || !bytes.Equal(after, personal) {
		t.Fatal("personal Antigravity configuration changed", err)
	}
	status := app.licenseStatus()
	if status["antigravityEnabled"] != true || status["antigravityEffectiveActive"] != true || status["appearance"] != "dark" {
		t.Fatal("Antigravity status not available to native UI", status)
	}
	key, err := app.localGatewayKey("antigravity-gateway.key", false)
	if err != nil {
		t.Fatal(err)
	}
	call := func(path string, body object) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", path, bytes.NewReader(jsonBytes(body)))
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Cookie", "personal-google-cookie-must-not-leak")
		result := httptest.NewRecorder()
		app.licensedHandler("antigravity", app.antigravityGateway).ServeHTTP(result, req)
		return result
	}
	genai := object{"contents": []any{object{"role": "user", "parts": []any{object{"text": "fixture"}}}}}
	result := call("/v1beta/models/gemini-4-neon@medium:generateContent", genai)
	if result.Code != 200 || !strings.Contains(result.Body.String(), "fixture answer") {
		t.Fatal("licensed GenAI inference", result.Code, result.Body.String())
	}
	if err = client.FlushCredits(ctx, true); err != nil || number(nested(client.Snapshot(), "quota", "usedCredits")) != 45 {
		t.Fatal("Gemini usage not charged by actual model", err, client.Snapshot()["quota"])
	}
	search := object{"systemInstruction": object{"parts": []any{object{"text": antigravitySearchInstruction}}}, "contents": []any{object{"role": "user", "parts": []any{object{"text": "current Go stable release"}}}}, "tools": []any{object{"googleSearch": object{}}}}
	result = call("/v1beta/models/gemini-4-neon@medium:generateContent", search)
	if result.Code != 200 || !strings.Contains(result.Body.String(), "https://go.dev/dl/") {
		t.Fatal("licensed search helper", result.Code, result.Body.String())
	}
	if err = client.FlushCredits(ctx, true); err != nil || number(nested(client.Snapshot(), "quota", "usedCredits")) != 195 {
		t.Fatal("helper must charge actual OpenAI model without Codex permission", err, client.Snapshot()["quota"])
	}
	result = call("/v1/chat/completions", object{"model": "gemini-4-neon@medium", "stream": true, "messages": []any{object{"role": "user", "content": "fixture"}}})
	if result.Code != 200 || !strings.Contains(result.Body.String(), "[DONE]") {
		t.Fatal("licensed Chat stream", result.Code, result.Body.String())
	}
	if err = client.FlushCredits(ctx, true); err != nil || number(nested(client.Snapshot(), "quota", "usedCredits")) != 240 {
		t.Fatal("stream usage missing or counted twice", err, client.Snapshot()["quota"])
	}
	cliSearch := func() *httptest.ResponseRecorder {
		body := object{
			"systemInstruction": object{"parts": []any{object{"text": "private workspace marker"}}},
			"contents":          []any{object{"role": "user", "parts": []any{object{"text": "Go stable"}}}},
			"tools":             []any{object{"googleSearch": object{}}},
			"generationConfig":  object{"temperature": 0, "topP": 1},
		}
		req := httptest.NewRequest("POST", "/v1beta/models/gemini-3-flash-preview:generateContent", bytes.NewReader(jsonBytes(body)))
		req.Header.Set("X-Goog-Api-Key", key)
		req.Header.Set("User-Agent", "GeminiCLI-tui/0.73.0/gemini-4-neon (darwin; arm64; terminal)")
		result := httptest.NewRecorder()
		app.licensedHandler("antigravity", app.antigravityGateway).ServeHTTP(result, req)
		return result
	}
	if result := cliSearch(); result.Code != 200 || !strings.Contains(result.Body.String(), "https://go.dev/dl/") {
		t.Fatal("standalone licensed Gemini CLI search", result.Code, result.Body.String())
	}
	if err = client.FlushCredits(ctx, true); err != nil || number(nested(client.Snapshot(), "quota", "usedCredits")) != 390 {
		t.Fatal("Gemini CLI helper usage missing or counted twice", err, client.Snapshot()["quota"])
	}
	stall.Store(true)
	gateway := httptest.NewServer(app.licensedHandler("antigravity", app.antigravityGateway))
	defer gateway.Close()
	streamRequest, _ := http.NewRequestWithContext(ctx, "POST", gateway.URL+"/v1/chat/completions", strings.NewReader(`{"model":"gemini-4-neon@medium","stream":true,"messages":[{"role":"user","content":"fixture"}]}`))
	streamRequest.Header.Set("Authorization", "Bearer "+key)
	streamResponse, err := gateway.Client().Do(streamRequest)
	if err != nil {
		t.Fatal(err)
	}
	defer streamResponse.Body.Close()
	first := make([]byte, len(firstChunk))
	if _, err = io.ReadFull(streamResponse.Body, first); err != nil || string(first) != firstChunk {
		t.Fatal("licensed stream did not flush first chunk", err)
	}
	admin("/admin/api/licenses", object{"action": "set-services", "id": record["id"], "services": object{"codex": false, "claude": false, "grok": false, "antigravity": false}, "expectedServicesVersion": 0})
	_ = client.Renew(ctx, true)
	app.syncLicenseState()
	remaining, streamErr := io.ReadAll(streamResponse.Body)
	if streamErr == nil || len(remaining) != 0 {
		t.Fatal("revoked in-flight stream sent additional bytes or completed normally", streamErr, string(remaining))
	}
	result = call("/v1beta/models/gemini-4-neon@medium:generateContent", genai)
	if result.Code != 403 || upstream.Load() != 5 {
		t.Fatal("revoked Antigravity permission reached upstream", result.Code, upstream.Load(), result.Body.String())
	}
	if result := cliSearch(); result.Code != 403 || upstream.Load() != 5 {
		t.Fatal("revoked Gemini CLI search reached upstream", result.Code, upstream.Load())
	}
	app.syncLicenseState()
	if app.snapshot().Antigravity || app.anyLicensedService() {
		t.Fatal("revoked service remained selected")
	}
}
