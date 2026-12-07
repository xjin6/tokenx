package bridge

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func payloadTestGzip(t *testing.T, b []byte) []byte {
	t.Helper()
	var out bytes.Buffer
	z := gzip.NewWriter(&out)
	if _, err := z.Write(b); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
func payloadTestRequest(ctx context.Context, address string, raw []byte) *http.Request {
	r, _ := http.NewRequestWithContext(ctx, "POST", address, bytes.NewReader(raw))
	r.Header.Set("Content-Type", "application/json")
	return r
}
func payloadTestRaw() []byte {
	return []byte(`{"model":"gpt-6.2-astra","input":"` + strings.Repeat("unchanged history and image data ", 1024) + `","tools":[{"type":"function","name":"test_tool"}]}`)
}

func TestProxyBodyEncodingAndIndependentBounds(t *testing.T) {
	raw := bytes.Repeat([]byte("a"), 10000)
	compressed := payloadTestGzip(t, raw)
	for _, encoding := range []string{"identity", "gzip"} {
		body := raw
		if encoding == "gzip" {
			body = compressed
		}
		r := httptest.NewRequest("POST", "http://local/v1/responses", bytes.NewReader(body))
		r.Header.Set("Content-Encoding", encoding)
		got, err := readProxyBody(r, 20000)
		if err != nil || !bytes.Equal(got.Bytes, raw) || got.ReceivedBytes != int64(len(body)) {
			t.Fatal(encoding, len(got.Bytes), err)
		}
	}
	for _, tt := range []struct {
		name, encoding string
		body           []byte
		declared       int64
		limit          int64
		code           string
		status         int
	}{
		{"declared", "identity", nil, 101, 100, "request_body_too_large", 413},
		{"received", "identity", bytes.Repeat([]byte("a"), 101), -1, 100, "request_body_too_large", 413},
		{"expanded", "gzip", compressed, -1, 100, "request_body_too_large", 413},
		{"invalid", "gzip", []byte("not gzip"), -1, 100, "invalid_compressed_request", 400},
		{"encoding", "br", []byte("opaque"), -1, 100, "unsupported_request_encoding", 415},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest("POST", "http://local/v1/responses", bytes.NewReader(tt.body))
			r.ContentLength = tt.declared
			r.Header.Set("Content-Encoding", tt.encoding)
			_, err := readProxyBody(r, tt.limit)
			var detail *PayloadError
			if !errors.As(err, &detail) || detail.Code != tt.code || detail.Status != tt.status {
				t.Fatal(err)
			}
		})
	}
}
func TestPayload413RecoveryIsLosslessAndRechecksAuthorization(t *testing.T) {
	raw := payloadTestRaw()
	var requests, checks atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := requests.Add(1)
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		if n == 1 {
			if r.Header.Get("Content-Encoding") != "" || !bytes.Equal(body, raw) {
				t.Error("first body changed")
			}
			w.WriteHeader(413)
			return
		}
		if r.Header.Get("Content-Encoding") != "gzip" || r.Header.Get("Authorization") != "Bearer refreshed" {
			t.Error("retry headers wrong")
		}
		z, err := gzip.NewReader(bytes.NewReader(body))
		if err != nil {
			t.Error(err)
			return
		}
		expanded, err := io.ReadAll(z)
		_ = z.Close()
		if err != nil || !bytes.Equal(expanded, raw) {
			t.Error("content changed during compression")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	ctx := withPayloadRecovery(context.Background(), "12345678-1234-1234-1234-123456789abc", int64(len(raw)), nil)
	response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, func(_ context.Context, r *http.Request) error {
		checks.Add(1)
		r.Header.Set("Authorization", "Bearer refreshed")
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != 200 || requests.Load() != 2 || checks.Load() != 1 {
		t.Fatal(response.StatusCode, requests.Load(), checks.Load())
	}
}

func TestPayloadEarly413StopsRejectedUploadAndRecovers(t *testing.T) {
	raw := []byte(`{"model":"gpt-6.2-astra","input":"` + strings.Repeat("large history ", 400000) + `"}`)
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 1 {
			w.Header().Set("Connection", "close")
			w.WriteHeader(413)
			w.(http.Flusher).Flush()
			return
		}
		if r.Header.Get("Content-Encoding") != "gzip" {
			t.Error("early rejection did not compress retry")
		}
		z, err := gzip.NewReader(r.Body)
		if err != nil {
			t.Error(err)
			return
		}
		body, err := io.ReadAll(z)
		_ = z.Close()
		if err != nil || !bytes.Equal(body, raw) {
			t.Error("early rejection lost request bytes")
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ctx = withPayloadRecovery(ctx, "", int64(len(raw)), nil)
	response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != 200 || requests.Load() != 2 {
		t.Fatal(response.StatusCode, requests.Load())
	}
}
func TestPayloadRetryBudgetSurvivesAuthAndCompatibilityRetries(t *testing.T) {
	raw := payloadTestRaw()
	changed := bytes.Replace(raw, []byte(`"gpt-6.2-astra"`), []byte(`"gpt-6.2-sol"`), 1)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		b, _ := io.ReadAll(r.Body)
		switch n {
		case 1:
			w.WriteHeader(413)
		case 2:
			if r.Header.Get("Content-Encoding") != "gzip" {
				t.Error("no gzip")
			}
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
		case 3:
			z, e := gzip.NewReader(bytes.NewReader(b))
			if e != nil {
				t.Error(e)
				return
			}
			v, _ := io.ReadAll(z)
			_ = z.Close()
			if !bytes.Equal(v, changed) {
				t.Error("compat retry reused compressed old payload")
			}
			w.WriteHeader(413)
		default:
			t.Error("extra recovery replay")
			w.WriteHeader(500)
		}
	}))
	defer server.Close()
	ctx := withPayloadRecovery(context.Background(), "12345678-1234-1234-1234-123456789abc", int64(len(raw)), nil)
	first, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
	if err != nil {
		t.Fatal(err)
	}
	first.Body.Close()
	if first.StatusCode != 401 {
		t.Fatal(first.StatusCode)
	}
	last, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", changed), changed, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer last.Body.Close()
	var errorBody object
	_ = json.NewDecoder(last.Body).Decode(&errorBody)
	if attempts.Load() != 3 || last.StatusCode != 413 || nested(errorBody, "error", "recovery") != "rejected" {
		t.Fatal(attempts.Load(), last.StatusCode, errorBody)
	}
}
func TestPayloadDoesNotReplayNetworkServerOrOtherRoutes(t *testing.T) {
	for _, tt := range []struct {
		name, path string
		status     int
		raw        []byte
	}{
		{"server", "/v1/responses", 500, payloadTestRaw()},
		{"compact", "/v1/responses/compact", 413, payloadTestRaw()},
		{"invalidJSON", "/v1/responses", 413, []byte("{bad")},
		{"small", "/v1/responses", 413, []byte("{}")},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var n atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				n.Add(1)
				_, _ = io.Copy(io.Discard, r.Body)
				w.WriteHeader(tt.status)
				_, _ = w.Write([]byte(`{"error":"server"}`))
			}))
			defer server.Close()
			ctx := withPayloadRecovery(context.Background(), "", int64(len(tt.raw)), nil)
			r, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+tt.path, tt.raw), tt.raw, nil)
			if err != nil {
				t.Fatal(err)
			}
			r.Body.Close()
			if n.Load() != 1 || r.StatusCode != tt.status {
				t.Fatal(n.Load(), r.StatusCode)
			}
		})
	}
	var n atomic.Int32
	client := &http.Client{Transport: payloadRoundTripper(func(*http.Request) (*http.Response, error) { n.Add(1); return nil, io.ErrUnexpectedEOF })}
	raw := payloadTestRaw()
	ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
	_, err := doPayloadRequest(client, payloadTestRequest(ctx, "https://example.invalid/v1/responses", raw), raw, nil)
	if err == nil || n.Load() != 1 {
		t.Fatal(err, n.Load())
	}
}

type payloadRoundTripper func(*http.Request) (*http.Response, error)

func (f payloadRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestPayloadRecoveryDenialAndCancellationSendNoRetry(t *testing.T) {
	for _, cancelled := range []bool{false, true} {
		t.Run(map[bool]string{false: "denied", true: "cancelled"}[cancelled], func(t *testing.T) {
			var n atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				n.Add(1)
				_, _ = io.Copy(io.Discard, r.Body)
				w.WriteHeader(413)
			}))
			defer server.Close()
			base, cancel := context.WithCancel(context.Background())
			defer cancel()
			raw := payloadTestRaw()
			ctx := withPayloadRecovery(base, "", int64(len(raw)), nil)
			_, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/chat/completions", raw), raw, func(context.Context, *http.Request) error {
				if cancelled {
					cancel()
					return nil
				}
				return errors.New("service_not_enabled")
			})
			if err == nil || n.Load() != 1 {
				t.Fatal(err, n.Load())
			}
		})
	}
}
func TestPayloadCompressionRejectionsAreStructuredAndErrorsBounded(t *testing.T) {
	for _, status := range []int{413, 415, 400} {
		t.Run(fmtStatus(status), func(t *testing.T) {
			var n atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				if n.Add(1) == 1 {
					w.WriteHeader(413)
					return
				}
				w.WriteHeader(status)
				_, _ = w.Write([]byte(`{"error":{"message":"Unsupported content-encoding gzip"}}`))
			}))
			defer server.Close()
			raw := payloadTestRaw()
			ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
			response, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			var body object
			_ = json.NewDecoder(response.Body).Decode(&body)
			expected := "unsupported"
			if status == 413 {
				expected = "rejected"
			}
			if response.StatusCode != 413 || nested(body, "error", "source") != "upstream" || nested(body, "error", "recovery") != expected {
				t.Fatal(body)
			}
		})
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(400)
		_, _ = w.Write(bytes.Repeat([]byte("private"), 20000))
	}))
	defer server.Close()
	raw := payloadTestRaw()
	ctx := withPayloadRecovery(context.Background(), "", int64(len(raw)), nil)
	_, err := doPayloadRequest(server.Client(), payloadTestRequest(ctx, server.URL+"/v1/responses", raw), raw, nil)
	var detail *PayloadError
	if !errors.As(err, &detail) || detail.Status != 502 || detail.Code != "upstream_error_too_large" {
		t.Fatal(err)
	}
}
func fmtStatus(status int) string {
	if status == 413 {
		return "413"
	}
	if status == 415 {
		return "415"
	}
	return "400"
}
func TestProxyDiagnosticsPrivacyBoundsRotationAndSymlinks(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "diagnostics")
	d, err := NewProxyDiagnostics(dir, "3.0.0-beta.1")
	if err != nil {
		t.Fatal(err)
	}
	d.maxBytes = 2048
	for i := 0; i < 100; i++ {
		d.Record(object{"kind": "upstream_response", "source": "upstream", "path": "/v1/responses?private=token", "model": "ghu_secret", "status": 413, "prompt": "PRIVATE TEXT", "headers": http.Header{"Authorization": []string{"secret"}, "Server": []string{"envoy"}, "X-Request-Id": []string{"bad private"}}, "requestBytes": 100})
	}
	d.Close()
	snapshot := d.Snapshot()
	rows := snapshot["records"].([]object)
	if len(rows) != 60 {
		t.Fatal(len(rows))
	}
	encoded, _ := json.Marshal(snapshot)
	for _, secret := range []string{"PRIVATE", "ghu_secret", "private=", "Authorization", "bad private"} {
		if bytes.Contains(encoded, []byte(secret)) {
			t.Fatal("diagnostic leaked", secret)
		}
	}
	for _, name := range []string{"proxy.jsonl", "proxy.previous.jsonl"} {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if len(b) > 2048 {
			t.Fatal("unbounded diagnostic")
		}
		if bytes.Contains(b, []byte("PRIVATE")) {
			t.Fatal("disk leak")
		}
	}
	if _, err = NewProxyDiagnostics(string(filepath.Separator), "3.0.0"); err == nil {
		t.Fatal("root log accepted")
	}
	root := t.TempDir()
	target := filepath.Join(root, "target")
	if err = os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "redirected")
	if err = os.Symlink(target, link); err != nil {
		t.Skip("symlink creation unavailable")
	}
	bad, err := NewProxyDiagnostics(link, "3.0.0")
	if err != nil {
		t.Fatal(err)
	}
	bad.Record(object{"kind": "transport_error"})
	bad.Close()
	if number(bad.Snapshot()["writeFailures"]) != 1 {
		t.Fatal("symlink accepted")
	}
	if _, err = os.Stat(filepath.Join(target, "proxy.jsonl")); !os.IsNotExist(err) {
		t.Fatal("followed symlink")
	}
}
func TestPayloadCompositionOnlyRetainsCounts(t *testing.T) {
	value := object{"input": []any{object{"type": "input_image", "image_url": "data:image/png;base64,abc"}, object{"type": "function_call_output", "output": "private"}, object{"role": "tool", "content": "secret"}}}
	c := payloadComposition(value)
	if c["inlineImages"] != int64(1) || c["toolOutputBytes"] != int64(13) {
		t.Fatal(c)
	}
	b, _ := json.Marshal(c)
	if bytes.Contains(b, []byte("private")) {
		t.Fatal("composition retained text")
	}
}
