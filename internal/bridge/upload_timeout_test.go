package bridge

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

const bodyTimeoutMessage = "Timed out reading request body. Try again, or use a smaller request size."

func TestUploadTimeoutRecoveryWithLicensedCodex(t *testing.T) {
	for _, mode := range []string{"success", "denied", "pause", "encoding-unsupported", "repeated-408"} {
		t.Run(mode, func(t *testing.T) {
			raw := licensedHistoryPayload()
			var f *historyLicenseFixture
			var attempts atomic.Int32
			f = newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
				n := attempts.Add(1)
				if n > 2 || n != f.preflights.Load() || !bytes.Equal(decodedPayload(t, r), raw) {
					t.Fatal("unexpected replay, admission count or changed request", n, f.preflights.Load())
				}
				if n == 1 {
					if mode == "denied" {
						f.admin(t, "/admin/api/licenses", object{"action": "set-services", "id": f.licenseID,
							"services": object{"codex": false, "claude": true}, "expectedServicesVersion": 0})
					}
					if mode == "pause" {
						f.app.mu.Lock()
						f.app.resetProviderLocked("codex")
						f.app.mu.Unlock()
					}
					return &http.Response{StatusCode: 408, Header: http.Header{"Content-Type": {"text/plain"}, "X-Request-Id": {"fixture-timeout"}}, Body: io.NopCloser(strings.NewReader(bodyTimeoutMessage))}, nil
				}
				if r.Header.Get("Content-Encoding") != "gzip" || int64(len(raw)) <= r.ContentLength {
					t.Fatal("retry did not reduce upload size")
				}
				switch mode {
				case "encoding-unsupported":
					return response(415, object{"message": "Unsupported content-encoding gzip"}), nil
				case "repeated-408":
					return response(408, object{"error": object{"message": bodyTimeoutMessage}}), nil
				}
				return historySuccess(), nil
			})
			out := httptest.NewRecorder()
			f.app.licensedHandler("codex", f.app.codex).ServeHTTP(out, httptest.NewRequest("POST", "/v1/responses", bytes.NewReader(raw)).WithContext(f.ctx))
			switch mode {
			case "success":
				if attempts.Load() != 2 || out.Code != 200 {
					t.Fatal(attempts.Load(), out.Code)
				}
				f.ledger(t, 150, 1)
				return
			case "denied", "pause":
				if attempts.Load() != 1 || out.Code == 200 {
					t.Fatal("replayed after pause or revocation", attempts.Load(), out.Code)
				}
			default:
				if attempts.Load() != 2 || out.Code != 408 || !strings.Contains(out.Body.String(), bodyTimeoutMessage) {
					t.Fatal("lost original timeout", attempts.Load(), out.Code, out.Body.String())
				}
			}
			f.ledger(t, 0, 0)
		})
	}
}

func TestOnlyConfirmedBodyReadTimeoutCanRetry(t *testing.T) {
	for _, tc := range []struct {
		name, path, body, contentType string
		want                          int
	}{
		{"structured", "/v1/responses", string(jsonBytes(object{"error": object{"message": bodyTimeoutMessage, "code": "request_timeout"}})), "application/json", 2},
		{"generation", "/v1/responses", "Timed out waiting for model", "text/plain", 1},
		{"denied", "/v1/responses", string(jsonBytes(object{"error": object{"code": "permission_denied", "message": bodyTimeoutMessage}})), "application/json", 1},
		{"partial", "/v1/responses", bodyTimeoutMessage, "text/event-stream", 1},
		{"other", "/v1/chat/completions", bodyTimeoutMessage, "text/plain", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw := payloadTestRaw()
			ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
			var count int
			client := &http.Client{Transport: payloadRoundTripper(func(r *http.Request) (*http.Response, error) {
				count++
				if count > 2 {
					t.Fatal("unbounded retries")
				}
				return &http.Response{StatusCode: 408, Header: http.Header{"Content-Type": {tc.contentType}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}
			res, err := doPayloadRequest(client, payloadTestRequest(ctx, "https://example.invalid"+tc.path, raw), raw, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if count != tc.want || res.StatusCode != 408 {
				t.Fatal(count, res.StatusCode)
			}
		})
	}
}
