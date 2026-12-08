package bridge

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// Exercise the actual signed Worker admission and credit ledger around the
// proactive compaction path. A smaller request must not bypass licensing, and
// neither a local rejection nor a compatibility failure may produce credits.
func TestCodexCompactionLicensedUsageAndCompatibility(t *testing.T) {
	for _, mode := range []string{"success", "compatibility", "revoked-before-retry"} {
		t.Run(mode, func(t *testing.T) {
			content := []any{object{"type": "input_text", "text": "keep the same conversation"}}
			for range 65 {
				content = append(content, codexTestImage(strings.Repeat("I", 300)))
			}
			raw := jsonBytes(object{"model": "gpt-6-astra", "stream": true,
				"reasoning": object{"context": "all_turns"}, "future": json.Number("900719925474099312345"),
				"input": []any{object{"type": "message", "role": "user", "content": content}}})
			original := bytes.Clone(raw)
			var attempts atomic.Int32
			var f *historyLicenseFixture
			f = newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
				n := attempts.Add(1)
				forwarded := decodedPayload(t, r)
				body, err := decodeObject(forwarded)
				if err != nil {
					t.Fatal(err)
				}
				slots, err := collectCodexResponseImages(body)
				if err != nil || len(slots) != 64 || !bytes.Contains(forwarded, []byte("900719925474099312345")) {
					t.Fatalf("compaction not retained across admission/retry: images=%d err=%v", len(slots), err)
				}
				if got := f.preflights.Load(); got != n {
					t.Errorf("attempt %d had %d signed admissions", n, got)
				}
				if number(nested(f.client.Snapshot(), "aiCreditDiagnostics", "pendingRequests")) != 0 {
					t.Error("failed compatibility attempt was queued for billing")
				}
				if mode != "success" && n == 1 {
					if mode == "revoked-before-retry" {
						f.admin(t, "/admin/api/licenses", object{"action": "set-services", "id": f.licenseID,
							"services": object{"codex": false, "claude": true, "grok": false, "antigravity": false}, "expectedServicesVersion": 0})
					}
					return response(400, object{"error": object{"type": "invalid_request_error", "param": "reasoning.context",
						"message": "Unsupported value: 'all_turns'. Supported values are: 'current_turn'.", "supported_values": []any{"current_turn"}}}), nil
				}
				return historySuccess(), nil
			})
			w := httptest.NewRecorder()
			f.app.licensedHandler("codex", f.app.codex).ServeHTTP(w, httptest.NewRequest("POST", "/v1/responses", bytes.NewReader(raw)).WithContext(f.ctx))
			if !bytes.Equal(raw, original) {
				t.Fatal("original caller transcript changed")
			}
			if mode == "revoked-before-retry" {
				if w.Code == 200 || attempts.Load() != 1 || f.preflights.Load() != 2 || !strings.Contains(w.Body.String(), "service_not_enabled") {
					t.Fatalf("revocation failed: status=%d attempts=%d admission=%d reply=%s", w.Code, attempts.Load(), f.preflights.Load(), w.Body.String())
				}
				f.ledger(t, 0, 0)
				return
			}
			wantAttempts := int32(1)
			if mode == "compatibility" {
				wantAttempts = 2
			}
			if w.Code != 200 || attempts.Load() != wantAttempts || f.preflights.Load() != wantAttempts {
				t.Fatalf("status=%d attempts=%d admission=%d reply=%s", w.Code, attempts.Load(), f.preflights.Load(), w.Body.String())
			}
			f.ledger(t, 150, 1)
		})
	}
}

func TestCodexCompactionLocalRejectionDoesNotBill(t *testing.T) {
	var calls atomic.Int32
	f := newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		return historySuccess(), nil
	})
	raw := jsonBytes(object{"model": "gpt-6-astra", "input": strings.Repeat("x", codexResponsesOutboundMaxBytes)})
	w := httptest.NewRecorder()
	f.app.licensedHandler("codex", f.app.codex).ServeHTTP(w, httptest.NewRequest("POST", "/v1/responses", bytes.NewReader(raw)).WithContext(f.ctx))
	if w.Code != http.StatusRequestEntityTooLarge || calls.Load() != 0 || f.preflights.Load() != 0 || !strings.Contains(w.Body.String(), "request_too_large") {
		t.Fatalf("local rejection reached inference: status=%d calls=%d admissions=%d reply=%s", w.Code, calls.Load(), f.preflights.Load(), w.Body.String())
	}
	f.ledger(t, 0, 0)
}
