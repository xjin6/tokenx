package bridge

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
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

func TestUploadKeepsInMemoryFramingAndNoTransportReplay(t *testing.T) {
	raw := payloadTestRaw()
	r := payloadTestRequest(t.Context(), "https://example.invalid/v1/responses", raw)
	for _, compressed := range []bool{false, true} {
		wire := raw
		if compressed {
			wire = payloadTestGzip(t, raw)
		}
		current := payloadRequest(r, wire, compressed)
		if current.GetBody != nil || current.ContentLength != int64(len(wire)) {
			t.Fatal("request must be bounded and never rewindable")
		}
		var output bytes.Buffer
		buffer := bufio.NewWriterSize(&output, 2*len(raw))
		if err := current.Write(buffer); err != nil {
			t.Fatal(err)
		}
		if output.Len() != 0 {
			t.Fatal("in-memory payload sent HTTP headers separately")
		}
		if err := buffer.Flush(); err != nil || !bytes.HasSuffix(output.Bytes(), wire) {
			t.Fatal("incorrect wire body", err)
		}
	}
}

func TestUploadTimeoutRetriesOnIndependentConnection(t *testing.T) {
	for _, small := range []bool{false, true} {
		t.Run(map[bool]string{false: "gzip", true: "identity"}[small], func(t *testing.T) {
			raw := payloadTestRaw()
			if small {
				raw = []byte("{}")
			}
			var attempts atomic.Int32
			// In this fixture the timed-out HTTP/1 connection remains alive,
			// but will never succeed at a new request on the same socket.
			var original atomic.Value
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					original.Store(r.RemoteAddr)
					w.WriteHeader(204)
					return
				}
				n := attempts.Add(1)
				if !bytes.Equal(decodedPayload(t, r), raw) {
					t.Error("changed body")
				}
				if r.RemoteAddr == original.Load().(string) {
					w.WriteHeader(408)
					_, _ = io.WriteString(w, bodyTimeoutMessage)
					return
				}
				if n != 2 || (r.Header.Get("Content-Encoding") == "gzip") == small || r.Header.Get("X-Test-Admission") != "checked" {
					t.Error("incorrect attempt, encoding or authorization", n)
				}
				_, _ = io.WriteString(w, "ok")
			}))
			defer server.Close()
			client := server.Client()
			prime, err := client.Get(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			_ = prime.Body.Close()
			diag, _ := NewProxyDiagnostics("", "3.2.5")
			defer diag.Close()
			ctx := withPayloadRecovery(t.Context(), "", int64(len(raw)), diag)
			res, err := doPayloadRequest(client, payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, func(_ context.Context, r *http.Request) error {
				r.Header.Set("X-Test-Admission", "checked")
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			rows := diag.Snapshot()["records"].([]object)
			if attempts.Load() != 2 || res.StatusCode != 200 || len(rows) != 3 || rows[0]["connectionReused"] != true || rows[2]["connectionReused"] != false || rows[2]["writeCompleted"] != true || rows[2]["uploadWriteMs"] == nil {
				t.Fatalf("stale connection or missing diagnostics: %v", rows)
			}
			if rows[1]["recovery"] != map[bool]string{true: "upload_timeout_identity", false: "upload_timeout_gzip"}[small] {
				t.Fatal(rows[1])
			}
		})
	}
}

func TestUploadCompressionLearnedOnlyAfterSuccessfulRetry(t *testing.T) {
	const endpoint = "https://api.githubcopilot.com/v1/responses"
	raw := jsonBytes(object{"input": strings.Repeat("long text ", preferGzipFromBytes/10+1), "model": "gpt-6.3-astra"})
	var policy uploadPolicy
	epoch, stop := context.WithCancel(t.Context())
	defer stop()
	check := func(epoch context.Context, url string, body []byte, encodings []string, statuses ...int) {
		t.Helper()
		ctx := withPayloadRecovery(t.Context(), "", int64(len(body)), nil)
		payloadState(ctx).epoch = epoch
		payloadState(ctx).uploads = &policy
		n, checks := 0, 0
		client := &http.Client{Transport: payloadRoundTripper(func(r *http.Request) (*http.Response, error) {
			if n >= len(statuses) || checks != n || r.Header.Get("Content-Encoding") != encodings[n] || !bytes.Equal(decodedPayload(t, r), body) {
				t.Fatalf("unexpected request %d to %s with encoding %q, expected %q", n, url, r.Header.Get("Content-Encoding"), encodings)
			}
			status := statuses[n]
			n++
			message := "unsupported content-encoding gzip"
			if status == 408 {
				message = bodyTimeoutMessage
			}
			if status == 403 {
				message = "permission denied"
			}
			return response(status, object{"message": message}), nil
		})}
		res, err := doPayloadRequest(client, payloadTestRequest(ctx, url, body), body, func(context.Context, *http.Request) error { checks++; return nil })
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if n != len(statuses) || res.StatusCode != statuses[n-1] || checks != n-1 {
			t.Fatal(n, statuses, res.StatusCode, checks)
		}
	}
	// No persistent state, and no speculative gzip on an unverified endpoint.
	check(epoch, endpoint, raw, []string{"", "gzip"}, 408, 408)
	check(epoch, endpoint, raw, []string{"", "gzip"}, 408, 200)
	check(epoch, endpoint, raw, []string{"gzip"}, 200)
	check(epoch, endpoint, raw, []string{"gzip"}, 403)
	check(epoch, endpoint, raw, []string{"gzip"}, 503)
	check(epoch, endpoint, payloadTestRaw(), []string{""}, 200)
	for _, url := range []string{endpoint + "/compact", "https://api.githubcopilot.com/v1/chat/completions", "https://example.invalid/v1/responses", "http://api.githubcopilot.com/v1/responses"} {
		check(epoch, url, raw, []string{""}, 200)
	}
	// A different backend rejects the learned encoding. Restore identity once,
	// and don't waste the next turn's retry sending a known-bad encoding.
	check(epoch, endpoint, raw, []string{"gzip", ""}, 415, 200)
	check(epoch, endpoint, raw, []string{"", ""}, 408, 200)
	policy.responses.expires = time.Time{}
	check(epoch, endpoint, raw, []string{"", "gzip"}, 408, 200)
	check(epoch, endpoint, raw, []string{"gzip", "gzip"}, 408, 408)
	stop()
	other, cancel := context.WithCancel(t.Context())
	defer cancel()
	check(other, endpoint, raw, []string{""}, 200)
}

func TestUploadLearnedCompressionRechecksAdmissionAndBillsOnce(t *testing.T) {
	raw := bytes.Replace(licensedHistoryPayload(), []byte("base64,OLD1"), []byte("base64,OLD1"+strings.Repeat("A", preferGzipFromBytes)), 1)
	var attempts atomic.Int32
	var f *historyLicenseFixture
	f = newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
		n := attempts.Add(1)
		if n > 2 || f.preflights.Load() != n || !bytes.Equal(decodedPayload(t, r), raw) {
			t.Fatal("changed history or unexpected admission count", n, f.preflights.Load())
		}
		if n == 1 {
			if r.Header.Get("Content-Encoding") != "gzip" {
				t.Fatal("verified endpoint should accept gzip first")
			}
			return response(415, object{"message": "Unsupported content-encoding gzip"}), nil
		}
		if r.Header.Get("Content-Encoding") != "" {
			t.Fatal("failed to restore the original upload")
		}
		return historySuccess(), nil
	})
	f.app.mu.RLock()
	epoch := f.app.imageCtx
	f.app.mu.RUnlock()
	f.app.codexUploads.responses.remember(epoch, true)
	out := httptest.NewRecorder()
	f.app.licensedHandler("codex", f.app.codex).ServeHTTP(out, httptest.NewRequest("POST", "/v1/responses", bytes.NewReader(raw)).WithContext(f.ctx))
	if out.Code != 200 || attempts.Load() != 2 {
		t.Fatalf("unexpected response %d and %d sends", out.Code, attempts.Load())
	}
	f.ledger(t, 150, 1)
}

func TestOnlyConfirmedBodyReadTimeoutCanRetry(t *testing.T) {
	for _, tc := range []struct {
		name, path, body, contentType string
		want                          int
	}{
		{"structured", "/v1/responses", string(jsonBytes(object{"error": object{"message": bodyTimeoutMessage, "code": "request_timeout"}})), "application/json", 2},
		{"invalid-request-body", "/v1/responses", string(jsonBytes(object{"error": object{"message": bodyTimeoutMessage, "code": "invalid_request_body"}})), "application/json", 2},
		{"wrapped-denial", "/v1/responses", string(jsonBytes(object{"message": "permission denied", "error": object{"message": bodyTimeoutMessage}})), "application/json", 1},
		{"wrapped-response", "/v1/responses", string(jsonBytes(object{"error": object{"message": bodyTimeoutMessage, "response": object{"status": "completed"}}})), "application/json", 1},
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
