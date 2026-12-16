package bridge

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

// Exercise the same license transitions as a user who receives Grok access
// while the panel is open. No real Grok installation or account is consulted.
func TestLicensedGrokBuildProfilePDFAndStreamAccounting(t *testing.T) {
	var calls atomic.Int32
	model := serviceTestModel("grok-4.7", "xAI", "/chat/completions")
	obj(nested(model, "capabilities", "supports"))["vision"] = true
	f := newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/models" {
			return response(200, object{"data": []object{model}}), nil
		}
		calls.Add(1)
		payload, err := readObject(r.Body, 4<<20)
		if err != nil {
			return nil, err
		}
		if r.URL.Path != "/chat/completions" || payload["model"] != "grok-4.7" ||
			r.Header.Get("Copilot-Vision-Request") != "true" || r.Header.Get("X-Initiator") != "agent" ||
			nested(payload, "stream_options", "include_usage") != true || nested(payload, "stream_options", "future_option") != true {
			t.Error("lost Grok model, tool continuation or usage options")
		}
		messages := arr(payload["messages"])
		if len(messages) != 3 || obj(messages[1])["tool_call_id"] != "read-pdf" || chatImageCount(arr(obj(messages[2])["content"])) != 2 {
			t.Error("the model did not receive two pages associated with the tool")
		}
		usage := object{"prompt_tokens": 100000, "completion_tokens": 10000, "prompt_tokens_details": object{"cached_tokens": 0, "cache_write_tokens": 0}}
		sse := "data: " + string(jsonBytes(object{"model": "grok-4.7", "choices": []any{object{"index": 0, "delta": object{"content": "OK"}, "finish_reason": "stop"}}})) + "\n\n" +
			"data: " + string(jsonBytes(object{"model": "grok-4.7", "usage": usage, "choices": []any{}})) + "\n\ndata: [DONE]\n\n"
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(sse))}, nil
	})
	a := f.app
	// A stale enabled preference does not grant access, even while another
	// service on the same account is licensed.
	a.mu.Lock()
	a.state.Grok = true
	a.mu.Unlock()
	if _, err := a.openDesktop(f.ctx, "grok"); err == nil || err.Error() != "bridge_not_ready" {
		t.Fatal("unlicensed launcher", err)
	}
	if _, _, _, err := a.PrepareGrokBuildProfile(f.ctx); err == nil {
		t.Fatal("wrote profile without a grant")
	}
	if _, err := os.Stat(a.path("grok-build-desktop")); !os.IsNotExist(err) {
		t.Fatal("unexpected managed directory", err)
	}
	_, err := a.discoverStrict(withLicensedService(f.ctx, "grok"), true)
	var grantError license.Error
	if !errors.As(err, &grantError) || grantError != "service_not_enabled" {
		t.Fatal("lost license error", err)
	}
	if _, err := a.discoverStrict(withLicensedService(f.ctx, "codex"), false); err != nil {
		t.Fatal("Grok denial poisoned Codex directory", err)
	}
	edit := func(enabled bool, rev int) {
		f.admin(t, "/admin/api/licenses", object{"action": "set-services", "id": f.licenseID,
			"services": object{"codex": true, "claude": true, "grok": enabled}, "expectedServicesVersion": rev})
		if err := f.client.BeforeInference(f.ctx, "gpt-6-astra", "codex"); err != nil {
			t.Fatal(err)
		}
	}
	edit(true, 0)
	a.mu.Lock()
	a.rawAt = time.Now()
	a.markLocked("grok", true, "preparing", "")
	a.mu.Unlock()
	if err := a.injectProvider("grok", nil); err != nil {
		t.Fatal("Grok could not prepare its own gateway", err)
	}
	if _, err := a.openDesktop(f.ctx, "grok"); err == nil || err.Error() != "bridge_not_ready" {
		t.Fatal("preparing Grok row reached launcher", err)
	}
	a.mu.Lock()
	a.markLocked("grok", true, "active", "")
	a.mu.Unlock()
	_, config, key, err := a.PrepareGrokBuildProfile(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(config)
	if err != nil || key == "" || bytes.Contains(data, []byte(key)) || !bytes.Contains(data, []byte(grokBuildGatewayKeyEnv)) || !bytes.Contains(data, []byte("grok-4.7")) {
		t.Fatal("invalid private-inference configuration", err)
	}
	doc, err := os.ReadFile("testdata/document-two-pages.pdf")
	if err != nil {
		t.Fatal(err)
	}
	name := "mcp__reader.load"
	body := object{"model": "grok-4.7", "stream": true, "stream_options": object{"include_usage": false, "future_option": true},
		"messages": []any{object{"role": "assistant", "tool_calls": []any{object{"id": "read-pdf", "type": "function", "function": object{"name": name, "arguments": "{}"}}}},
			object{"role": "tool", "tool_call_id": "read-pdf", "content": []any{object{"type": "file", "file": object{"filename": "fixture.pdf", "file_data": base64.StdEncoding.EncodeToString(doc)}}}}},
		"tools": []any{object{"type": "function", "function": object{"name": name, "parameters": object{"type": "object"}}}}}
	send := func() int {
		r := httptest.NewRequest("POST", "/v1/chat/completions", bytes.NewReader(jsonBytes(body))).WithContext(f.ctx)
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		a.licensedHandler("grok", a.grokGateway).ServeHTTP(w, r)
		return w.Code
	}
	if code := send(); code != 200 || calls.Load() != 1 {
		t.Fatal("Grok admission", code, calls.Load())
	}
	f.ledger(t, 26, 1)
	edit(false, 1)
	if code := send(); code != 403 || calls.Load() != 1 {
		t.Fatal("revocation did not block inference", code, calls.Load())
	}
	if _, err := a.openDesktop(f.ctx, "grok"); err == nil || err.Error() != "bridge_not_ready" {
		t.Fatal("Grok can still launch after revocation", err)
	}
	f.ledger(t, 26, 1)
}
