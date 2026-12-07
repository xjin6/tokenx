package bridge

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func historyPayload() []byte {
	return []byte(`{"model":"gpt-6.2-astra","stream":true,"input":[{"role":"user","content":[{"type":"input_text","text":"Keep the old requirement"},{"type":"input_image","image_url":"data:image/png;base64,OLD1"},{"type":"input_image","image_url":"data:image/png;base64,OLD2"}]},{"role":"assistant","content":[{"type":"output_text","text":"Existing description"}]},{"role":"user","content":[{"type":"input_text","text":"Now inspect the new image"},{"type":"input_image","image_url":"data:image/png;base64,NEW"}]}]}`)
}

func decodedPayload(t *testing.T, r *http.Request) []byte {
	t.Helper()
	var reader io.Reader = r.Body
	if r.Header.Get("Content-Encoding") == "gzip" {
		z, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Error(err)
			return nil
		}
		defer z.Close()
		reader = z
	}
	raw, err := io.ReadAll(reader)
	if err != nil {
		t.Error(err)
	}
	return raw
}

func TestHistoryRecovery403ImageLimitContinuesSameStream(t *testing.T) {
	raw := historyPayload()
	original := bytes.Clone(raw)
	var attempts, guards atomic.Int32
	diagnostics, _ := NewProxyDiagnostics("", "3.1.0")
	defer diagnostics.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := decodedPayload(t, r)
		if attempts.Add(1) == 1 {
			if !bytes.Equal(body, original) {
				t.Error("pruned without rejection")
			}
			w.WriteHeader(403)
			_, _ = io.WriteString(w, `{"error":{"code":"invalid_request_body","message":"too many images: maximum allowed for model gpt-6.2-astra is 2, got 3"}}`)
			return
		}
		if bytes.Contains(body, []byte("base64,OLD1")) || !bytes.Contains(body, []byte("base64,OLD2")) || !bytes.Contains(body, []byte("base64,NEW")) || !bytes.Contains(body, []byte("Keep the old requirement")) {
			t.Error("did not omit only the oldest required image", string(body))
		}
		if r.Header.Get("Content-Encoding") != "" {
			t.Error("gzip cannot reduce image count")
		}
		if r.Header.Get("Authorization") != "Bearer new" {
			t.Error("missing refreshed authorization")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"type\":\"response.completed\"}\n\n")
	}))
	defer server.Close()
	ctx := withPayloadRecovery(context.Background(), "12345678-1234-1234-1234-123456789abc", int64(len(raw)), diagnostics)
	response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, func(_ context.Context, retry *http.Request) error {
		guards.Add(1)
		retry.Header.Set("Authorization", "Bearer new")
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(response.Body)
	if response.StatusCode != 200 || attempts.Load() != 2 || guards.Load() != 1 || response.Header.Get("X-TokenX-Historical-Images-Omitted") != "1" || !bytes.Contains(data, []byte("response.completed")) {
		t.Fatal(response.StatusCode, attempts.Load(), guards.Load(), string(data), response.Header)
	}
	if !bytes.Equal(raw, original) {
		t.Fatal("mutated caller's saved request")
	}
	records := diagnostics.Snapshot()["records"].([]object)
	if len(records) != 3 || records[1]["recovery"] != "historical_images" || number(records[1]["historicalImagesOmitted"]) != 1 {
		t.Fatal(records)
	}
}

func TestHistoryRecoveryAfterLosslessRetryAndSharedBudget(t *testing.T) {
	for _, gzipUnsupported := range []bool{false, true} {
		t.Run(map[bool]string{true: "unsupported-gzip", false: "decompressed-limit"}[gzipUnsupported], func(t *testing.T) {
			raw := historyPayload()
			raw = bytes.ReplaceAll(raw, []byte("base64,OLD1"), []byte("base64,OLD1"+strings.Repeat("a", 4096)))
			raw = bytes.ReplaceAll(raw, []byte("base64,OLD2"), []byte("base64,OLD2"+strings.Repeat("b", 4096)))
			var attempts, guards atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body := decodedPayload(t, r)
				n := attempts.Add(1)
				if n <= 2 {
					if !bytes.Equal(body, raw) {
						t.Error("lossless attempt changed body")
					}
					if n == 2 && r.Header.Get("Content-Encoding") != "gzip" {
						t.Error("missing lossless first retry")
					}
					if n == 2 && gzipUnsupported {
						w.WriteHeader(415)
					} else {
						w.WriteHeader(413)
					}
					return
				}
				if bytes.Contains(body, []byte("base64,OLD")) || !bytes.Contains(body, []byte("base64,NEW")) {
					t.Error("historical recovery missing", string(body))
				}
				if gzipUnsupported && r.Header.Get("Content-Encoding") != "" {
					t.Error("retried unsupported encoding")
				}
				if n == 3 {
					w.WriteHeader(401)
					return
				}
				if n != 4 {
					t.Error("unbounded retry", n)
				}
				w.WriteHeader(413)
			}))
			defer server.Close()
			ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
			guard := func(context.Context, *http.Request) error { guards.Add(1); return nil }
			first, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, guard)
			if err != nil {
				t.Fatal(err)
			}
			first.Body.Close()
			if first.StatusCode != 401 {
				t.Fatal(first.StatusCode)
			}
			// Simulate the outer auth/parameter loop sending the original history.
			changed := bytes.Replace(raw, []byte("gpt-6.2-astra"), []byte("gpt-6.2-sol"), 1)
			last, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", changed), changed, guard)
			if err != nil {
				t.Fatal(err)
			}
			defer last.Body.Close()
			data, _ := io.ReadAll(last.Body)
			if attempts.Load() != 4 || guards.Load() != 2 || last.StatusCode != 413 || !bytes.Contains(data, []byte(`"historicalImagesOmitted":2`)) {
				t.Fatal(attempts.Load(), guards.Load(), string(data))
			}
		})
	}
}

func TestHistoryRecoveryGuardAndCancellation(t *testing.T) {
	for _, cancelRequest := range []bool{false, true} {
		t.Run(map[bool]string{true: "cancelled", false: "denied"}[cancelRequest], func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				attempts.Add(1)
				_, _ = io.Copy(io.Discard, r.Body)
				w.WriteHeader(400)
				_, _ = io.WriteString(w, `{"error":{"message":"Too many images. Maximum allowed is 2 images."}}`)
			}))
			defer server.Close()
			base, cancel := context.WithCancel(context.Background())
			defer cancel()
			raw := historyPayload()
			ctx := withPayloadRecovery(base, "", int64(len(raw)), nil)
			_, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, func(context.Context, *http.Request) error {
				if cancelRequest {
					cancel()
					return nil
				}
				return errors.New("service_not_enabled")
			})
			if err == nil || attempts.Load() != 1 {
				t.Fatal(err, attempts.Load())
			}
		})
	}
}

func TestHistoricalRecoveryNeverReplaysSuccessOrServerFailures(t *testing.T) {
	for _, status := range []int{200, 403, 429, 500, 503} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				attempts.Add(1)
				_, _ = io.Copy(io.Discard, r.Body)
				w.WriteHeader(status)
				_, _ = io.WriteString(w, `{"error":{"code":"forbidden","message":"Account access denied; images are not permitted"}}`)
			}))
			defer server.Close()
			raw := historyPayload()
			ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
			response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if response.StatusCode != status || attempts.Load() != 1 {
				t.Fatal(response.StatusCode, attempts.Load())
			}
		})
	}
}

func TestLegacyCompactSupportsLosslessRecovery(t *testing.T) {
	var attempts atomic.Int32
	raw := []byte(`{"model":"gpt-6.2-astra","input":"` + strings.Repeat("older text ", 100) + `"}`)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !bytes.Equal(decodedPayload(t, r), raw) {
			t.Error("compaction body changed")
		}
		if attempts.Add(1) == 1 {
			w.WriteHeader(413)
			return
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
	response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses/compact", raw), raw, nil)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 200 || attempts.Load() != 2 {
		t.Fatal(response.StatusCode, attempts.Load())
	}
}

func TestOversized413ErrorPageStillAllowsLosslessRecovery(t *testing.T) {
	var attempts atomic.Int32
	raw := payloadTestRaw()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !bytes.Equal(decodedPayload(t, r), raw) {
			t.Error("lossless request changed")
		}
		if attempts.Add(1) == 1 {
			w.WriteHeader(413)
			_, _ = io.WriteString(w, strings.Repeat("gateway error page", int(MaxProxyErrorBytes/10)))
			return
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
	response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 200 || attempts.Load() != 2 {
		t.Fatal(response.StatusCode, attempts.Load())
	}
}

func TestGzip415AttachmentOrPermissionErrorDoesNotOmitHistory(t *testing.T) {
	for _, detail := range []string{
		`{"code":"unsupported_image","message":"Unsupported image format"}`,
		`{"type":"permission_error","message":"Unsupported content-encoding gzip"}`,
	} {
		var attempts atomic.Int32
		raw := bytes.ReplaceAll(historyPayload(), []byte("base64,OLD1"), []byte("base64,OLD1"+strings.Repeat("a", 4096)))
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !bytes.Equal(decodedPayload(t, r), raw) {
				t.Error("attachment/permission failure pruned history")
			}
			if attempts.Add(1) == 1 {
				w.WriteHeader(413)
				return
			}
			w.WriteHeader(415)
			_, _ = io.WriteString(w, `{"error":`+detail+`}`)
		}))
		ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
		response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
		if err != nil {
			server.Close()
			t.Fatal(err)
		}
		data, _ := io.ReadAll(response.Body)
		response.Body.Close()
		server.Close()
		if response.StatusCode != 415 || attempts.Load() != 2 || !bytes.Contains(data, []byte(detail)) {
			t.Fatal(response.StatusCode, attempts.Load(), string(data))
		}
	}
}

func TestRecoveredConversationAcceptsNewImagesOnLaterTurn(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		body := decodedPayload(t, r)
		if bytes.Count(body, []byte(`"type":"input_image"`)) > 2 {
			w.WriteHeader(400)
			_, _ = io.WriteString(w, `{"error":{"message":"Too many images; at most 2 images per request"}}`)
			return
		}
		if !bytes.Contains(body, []byte("base64,NEW")) {
			t.Error("current picture missing")
		}
		if attempts.Load() >= 3 && !bytes.Contains(body, []byte("base64,NEXT")) {
			t.Error("next turn's picture missing")
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	first := historyPayload()
	// The saved transcript still contains the original images. A later turn
	// adds a fresh image instead of depending on any persisted proxy rewrite.
	next := bytes.Replace(first, []byte(`]}]}`), []byte(`]},{"role":"assistant","content":"Previous answer"},{"role":"user","content":[{"type":"input_image","image_url":"data:image/png;base64,NEXT"}]}]}`), 1)
	for _, raw := range [][]byte{first, next} {
		ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
		response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != 200 {
			t.Fatal("conversation remained unusable", response.StatusCode)
		}
	}
	if attempts.Load() != 4 {
		t.Fatal("unexpected recovery budget", attempts.Load())
	}
}
