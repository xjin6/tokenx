package bridge

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const MaxProxyRequestBytes int64 = 128 * 1024 * 1024
const MaxProxyErrorBytes int64 = 64 * 1024

type ProxyBody struct {
	Bytes         []byte
	ReceivedBytes int64
}
type PayloadError struct {
	Code                                     string
	Status                                   int
	ReceivedBytes, DeclaredBytes, LimitBytes int64
}

func (e *PayloadError) Error() string { return e.Code }

// The same bound applies independently to the received and decompressed body.
// Nothing truncates conversation/history/tool content to make a request fit.
func readProxyBody(r *http.Request, limits ...int64) (ProxyBody, error) {
	limit := MaxProxyRequestBytes
	if len(limits) > 0 && limits[0] > 0 {
		limit = limits[0]
	}
	encoding := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding")))
	if encoding == "" {
		encoding = "identity"
	}
	if encoding != "identity" && encoding != "gzip" {
		return ProxyBody{}, &PayloadError{Code: "unsupported_request_encoding", Status: 415, LimitBytes: limit}
	}
	if r.ContentLength > limit {
		return ProxyBody{}, &PayloadError{Code: "request_body_too_large", Status: 413, DeclaredBytes: r.ContentLength, LimitBytes: limit}
	}
	if r.Body == nil {
		return ProxyBody{}, nil
	}
	stop := context.AfterFunc(r.Context(), func() { _ = r.Body.Close() })
	defer stop()
	received, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	n := int64(len(received))
	if n > limit {
		return ProxyBody{}, &PayloadError{Code: "request_body_too_large", Status: 413, ReceivedBytes: n, DeclaredBytes: max(0, r.ContentLength), LimitBytes: limit}
	}
	if err != nil || r.Context().Err() != nil {
		return ProxyBody{}, &PayloadError{Code: "request_interrupted", Status: 400, ReceivedBytes: n, LimitBytes: limit}
	}
	if encoding == "identity" {
		return ProxyBody{Bytes: received, ReceivedBytes: n}, nil
	}
	z, err := gzip.NewReader(bytes.NewReader(received))
	if err != nil {
		return ProxyBody{}, &PayloadError{Code: "invalid_compressed_request", Status: 400, ReceivedBytes: n, LimitBytes: limit}
	}
	decompressed, err := io.ReadAll(io.LimitReader(z, limit+1))
	closeErr := z.Close()
	if int64(len(decompressed)) > limit {
		return ProxyBody{}, &PayloadError{Code: "request_body_too_large", Status: 413, ReceivedBytes: n, LimitBytes: limit}
	}
	if err != nil || closeErr != nil {
		return ProxyBody{}, &PayloadError{Code: "invalid_compressed_request", Status: 400, ReceivedBytes: n, LimitBytes: limit}
	}
	return ProxyBody{Bytes: decompressed, ReceivedBytes: n}, nil
}

type PayloadInfo struct {
	Source                                                            string
	RequestBytes, WireBytes, LimitBytes, ReceivedBytes, DeclaredBytes int64
	Recovery, RequestID                                               string
	HistoricalImages                                                  int
}

func payloadTooLargeResponse(p PayloadInfo) object {
	if p.Source == "" {
		p.Source = "upstream"
	}
	if p.Recovery == "" {
		p.Recovery = "unavailable"
	}
	mib := func(n int64) string { return fmt.Sprintf("%.2f MiB", float64(n)/(1024*1024)) }
	message := ""
	if p.Source == "local" {
		if p.LimitBytes <= 0 {
			p.LimitBytes = MaxProxyRequestBytes
		}
		message = "TokenX stopped this request at its local " + mib(p.LimitBytes) + " memory limit. Reduce large attachments or continue in a new conversation."
	} else {
		message = "The model service rejected the " + mib(p.RequestBytes) + " request as too large. "
		switch p.Recovery {
		case "rejected":
			message += "A lossless gzip retry (" + mib(p.WireBytes) + ") was also too large. "
		case "unsupported":
			message += "The service did not accept the lossless gzip retry. "
		case "not_smaller":
			message += "Lossless gzip could not make this request smaller. "
		default:
			message += "Automatic lossless recovery was unavailable. "
		}
		message += "Use /compact to reduce older context, or split the newest attachments into smaller messages. "
		if p.HistoricalImages > 0 {
			message += "TokenX also retried with older image data omitted from this request; the newest turn was preserved. "
		}
		message += "Your saved conversation and original images were not changed."
	}
	detail := object{"type": "invalid_request_error", "code": "request_body_too_large", "message": message, "source": p.Source, "requestBytes": p.RequestBytes, "wireBytes": p.WireBytes, "limitBytes": nil, "recovery": p.Recovery}
	if p.LimitBytes > 0 {
		detail["limitBytes"] = p.LimitBytes
	}
	if p.Source == "local" {
		detail["receivedBytes"] = p.ReceivedBytes
		detail["declaredBytes"] = p.DeclaredBytes
	}
	if p.RequestID != "" {
		detail["requestId"] = p.RequestID
	}
	if p.HistoricalImages > 0 {
		detail["historicalImagesOmitted"] = p.HistoricalImages
	}
	return object{"error": detail}
}

type payloadContextKey struct{}
type payloadRecovery struct {
	epoch                  context.Context
	mu                     sync.Mutex
	requestID              string
	receivedBytes          int64
	started                time.Time
	diagnostics            *ProxyDiagnostics
	attempted              bool
	compressed             []byte
	compressedHash         [32]byte
	attempts               int
	historyAttempted       bool
	historyOverflow        payloadOverflow
	historyRemoved         int
	compressionUnsupported bool
}

func withPayloadRecovery(ctx context.Context, requestID string, receivedBytes int64, diagnostics *ProxyDiagnostics) context.Context {
	return context.WithValue(ctx, payloadContextKey{}, &payloadRecovery{requestID: requestID, receivedBytes: receivedBytes, started: time.Now(), diagnostics: diagnostics})
}
func payloadState(ctx context.Context) *payloadRecovery {
	v, _ := ctx.Value(payloadContextKey{}).(*payloadRecovery)
	return v
}

type contextBuffer struct {
	bytes.Buffer
	ctx   context.Context
	limit int
}

var errGzipNotSmaller = errors.New("gzip_not_smaller")

func (b *contextBuffer) Write(p []byte) (int, error) {
	if err := b.ctx.Err(); err != nil {
		return 0, err
	}
	if b.Len()+len(p) > b.limit {
		return 0, errGzipNotSmaller
	}
	return b.Buffer.Write(p)
}
func smallerGzip(ctx context.Context, raw []byte) ([]byte, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	out := &contextBuffer{ctx: ctx, limit: len(raw) - 1}
	z := gzip.NewWriter(out)
	_, err := z.Write(raw)
	if err == nil {
		err = z.Close()
	} else {
		_ = z.Close()
	}
	if errors.Is(err, errGzipNotSmaller) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if out.Len() >= len(raw) {
		return nil, nil
	}
	return out.Bytes(), nil
}

type proxyRequestBody struct {
	reader *bytes.Reader
	ctx    context.Context
	mu     sync.Mutex
	closed bool
}

func (b *proxyRequestBody) Read(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return 0, io.ErrClosedPipe
	}
	if err := b.ctx.Err(); err != nil {
		return 0, err
	}
	if len(p) > 64*1024 {
		p = p[:64*1024]
	}
	return b.reader.Read(p)
}
func (b *proxyRequestBody) Close() error { b.mu.Lock(); b.closed = true; b.mu.Unlock(); return nil }
func payloadRequest(req *http.Request, wire []byte, compressed bool) *http.Request {
	next := req.Clone(req.Context())
	next.Header = req.Header.Clone()
	next.Header.Del("Content-Length")
	next.Header.Del("Content-Encoding")
	if compressed {
		next.Header.Set("Content-Encoding", "gzip")
	}
	next.ContentLength = int64(len(wire))
	next.GetBody = nil
	next.Body = &proxyRequestBody{reader: bytes.NewReader(wire), ctx: req.Context()}
	return next
}
func payloadEligible(req *http.Request, raw []byte) bool {
	if req.Method != "POST" || req.URL == nil {
		return false
	}
	path := strings.TrimPrefix(req.URL.Path, "/v1")
	if path != "/responses" && path != "/responses/compact" && path != "/chat/completions" {
		return false
	}
	if !strings.Contains(strings.ToLower(req.Header.Get("Content-Type")), "json") {
		return false
	}
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 1 && trimmed[0] == '{' && json.Valid(trimmed)
}
func boundedErrorResponse(response *http.Response) ([]byte, error) {
	if response.Body == nil {
		return nil, nil
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, MaxProxyErrorBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > MaxProxyErrorBytes {
		return nil, &PayloadError{Code: "upstream_error_too_large", Status: 502, ReceivedBytes: int64(len(raw)), LimitBytes: MaxProxyErrorBytes}
	}
	return raw, nil
}
func compressionRejection(status int, raw []byte) bool {
	// An explicit image/permission refusal is not an encoding failure, even
	// when a gateway labels it 415. Reuse the exclusions before generic 415.
	if classifyPayloadOverflow(413, raw).kind != "bytes" {
		return false
	}
	if status == 415 {
		return true
	}
	if status != 400 {
		return false
	}
	var body object
	if json.Unmarshal(raw, &body) != nil {
		return false
	}
	message := str(nested(body, "error", "message"))
	if message == "" {
		message = str(body["message"])
	}
	patterns := []string{`(?i)(?:unsupported|invalid|unrecognized|not supported)[^\n]{0,80}(?:content.encoding|gzip)`, `(?i)(?:content.encoding|gzip)[^\n]{0,80}(?:unsupported|invalid|unrecognized|not supported)`, `(?i)invalid character ['"]\\x1f['"] looking for beginning of value`}
	for _, pattern := range patterns {
		if regexp.MustCompile(pattern).MatchString(message) {
			return true
		}
	}
	return false
}

// A generic 408 can mean a timeout after inference started. Only the explicit
// upload failure is safe to retry. Never match text echoed inside a response,
// a nested authorization error, a model timeout or an SSE event.
func requestBodyTimeout(response *http.Response, data []byte) bool {
	if response.StatusCode != http.StatusRequestTimeout ||
		strings.Contains(strings.ToLower(response.Header.Get("Content-Type")), "text/event-stream") ||
		response.Header.Get("Retry-After") != "" {
		return false
	}
	message := strings.TrimSpace(string(data))
	if strings.HasPrefix(message, "{") {
		body, err := decodeObject(data)
		if err != nil || body["output"] != nil || body["usage"] != nil || body["response"] != nil {
			return false
		}
		if detail := obj(body["error"]); detail != nil {
			if !timeoutFields(detail) || !timeoutFields(body) {
				return false
			}
			message = str(detail["message"])
		} else if timeoutFields(body) {
			message = str(body["error"])
			if message == "" {
				message = str(body["message"])
			}
		} else {
			return false
		}
	}
	switch strings.ToLower(strings.TrimSpace(message)) {
	case "timed out reading request body", "timed out reading request body.",
		"timed out reading request body. try again, or use a smaller request size.":
		return true
	}
	return false
}

func timeoutFields(detail object) bool {
	for _, key := range []string{"type", "code"} {
		if value := detail[key]; value != nil && !contains([]string{"request_timeout", "request_body_timeout", "timeout", "invalid_request_error", "error"}, str(value)) {
			return false
		}
	}
	return true
}
func syntheticPayloadResponse(req *http.Request, state *payloadRecovery, rawBytes, wireBytes int, recovery string) *http.Response {
	info := PayloadInfo{Source: "upstream", RequestBytes: int64(rawBytes), WireBytes: int64(wireBytes), Recovery: recovery}
	if state != nil {
		info.RequestID = state.requestID
		info.HistoricalImages = state.historyRemoved
	}
	data := jsonBytes(payloadTooLargeResponse(info))
	h := make(http.Header)
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-store")
	h.Set("X-TokenX-Error-Source", "upstream")
	if info.RequestID != "" {
		h.Set("X-TokenX-Request-Id", info.RequestID)
	}
	if state != nil && state.diagnostics != nil {
		state.diagnostics.Record(object{"kind": "payload_recovery", "source": "upstream", "path": req.URL.Path, "requestId": state.requestID, "requestBytes": rawBytes, "wireBytes": wireBytes, "receivedBytes": state.receivedBytes, "status": 413, "recovery": recovery, "elapsedMs": time.Since(state.started).Milliseconds()})
	}
	return &http.Response{StatusCode: 413, Status: "413 Request Entity Too Large", Header: h, Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data)), Request: req}
}

// Callers attach one recovery context to the original request, outside their
// authentication and compatibility loops. An explicit upload timeout shares
// the lossless gzip budget with 413. Only a confirmed size error can omit images.
// Network failures, 5xx, or stream interruptions never trigger replay.
// beforeRetry reruns current access/source guards and may replace Authorization.
func doPayloadRequest(client *http.Client, req *http.Request, raw []byte, beforeRetry func(context.Context, *http.Request) error) (*http.Response, error) {
	state := payloadState(req.Context())
	if state == nil {
		return timedUpstream(client, req)
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if err := req.Context().Err(); err != nil {
		return nil, err
	}
	eligible := payloadEligible(req, raw)
	// Authentication/parameter retries receive the caller's original body. Apply
	// the same request-only image decision again rather than resurrecting images.
	if state.historyAttempted && eligible {
		if reduced, removed := reduceHistoricalImages(raw, state.historyOverflow); removed > 0 {
			raw = reduced
		}
	}
	wire, compressed := raw, false
	selectWire := func() error {
		wire, compressed = raw, false
		if !state.attempted || !eligible || state.compressionUnsupported {
			return nil
		}
		sum := sha256.Sum256(raw)
		if state.compressed == nil || sum != state.compressedHash {
			var err error
			state.compressed, err = smallerGzip(req.Context(), raw)
			if err != nil {
				return err
			}
			state.compressedHash = sum
		}
		if state.compressed != nil {
			wire = state.compressed
			compressed = true
		}
		return nil
	}
	if err := selectWire(); err != nil {
		return nil, err
	}
	var uploadTimeout *http.Response
	for {
		if state.epoch != nil && state.epoch.Err() != nil {
			return nil, context.Canceled
		}
		current := payloadRequest(req, wire, compressed)
		state.attempts++
		started := time.Now()
		response, err := timedUpstream(client, current)
		if state.diagnostics != nil {
			event := object{"kind": "upstream_response", "source": "upstream", "requestId": state.requestID, "path": req.URL.Path, "attempt": state.attempts, "receivedBytes": state.receivedBytes, "requestBytes": len(raw), "wireBytes": len(wire), "encoding": "identity", "elapsedMs": time.Since(started).Milliseconds()}
			if compressed {
				event["encoding"] = "gzip"
			}
			var parsed object
			if json.Unmarshal(raw, &parsed) == nil {
				event["model"] = parsed["model"]
				for k, v := range payloadComposition(parsed) {
					event[k] = v
				}
			}
			if err != nil {
				event["kind"] = "transport_error"
				event["source"] = "local"
			} else {
				event["status"] = response.StatusCode
				event["headers"] = response.Header
			}
			state.diagnostics.Record(event)
		}
		if err != nil {
			return response, err
		}
		if response.StatusCode >= 400 {
			data, readErr := boundedErrorResponse(response)
			completeError := true
			if readErr != nil {
				var limitError *PayloadError
				if response.StatusCode != 413 || !errors.As(readErr, &limitError) || limitError.Code != "upstream_error_too_large" {
					return nil, readErr
				}
				// A large gateway error page does not erase the definite 413.
				// Allow lossless gzip from status alone, but no lossy retry based
				// on a truncated/uninspectable refusal. Never retain the page.
				completeError = false
				data = nil
			}
			response.Body = io.NopCloser(bytes.NewReader(data))
			response.ContentLength = int64(len(data))
			if uploadTimeout != nil && compressed && compressionRejection(response.StatusCode, data) {
				// The service rejected the encoding. Preserve the original 408,
				// not a synthetic size error or a second uncompressed replay.
				state.compressionUnsupported = true
				_ = response.Body.Close()
				return uploadTimeout, nil
			}
			uploadTimeout = nil
			overflow := classifyPayloadOverflow(response.StatusCode, data)
			recovery := "rejected"
			if compressed && compressionRejection(response.StatusCode, data) {
				// A provider without gzip may still accept the reduced history as
				// ordinary JSON. Do not retry the same oversized identity body.
				state.compressionUnsupported = true
				overflow = payloadOverflow{kind: "bytes"}
				recovery = "unsupported"
			}
			shouldRetry, retryKind := false, ""
			uploadFailed := eligible && responsesPayloadPath(req.URL.Path) && requestBodyTimeout(response, data)
			if (overflow.kind == "bytes" || uploadFailed) && eligible && !state.attempted {
				state.attempted = true
				if err = selectWire(); err != nil {
					_ = response.Body.Close()
					return nil, err
				}
				shouldRetry = compressed
				retryKind = "gzip_retry"
				if uploadFailed && shouldRetry {
					original := new(http.Response)
					*original = *response
					original.Body = io.NopCloser(bytes.NewReader(data))
					uploadTimeout = original
					retryKind = "upload_timeout_gzip"
				}
				if !compressed {
					recovery = "not_smaller"
				}
			}
			if !shouldRetry && completeError && overflow.kind != "" && eligible && !state.historyAttempted && responsesPayloadPath(req.URL.Path) {
				if reduced, removed := reduceHistoricalImages(raw, overflow); removed > 0 {
					state.historyAttempted = true
					state.historyOverflow = overflow
					state.historyRemoved = removed
					raw = reduced
					if err = selectWire(); err != nil {
						_ = response.Body.Close()
						return nil, err
					}
					shouldRetry, retryKind = true, "historical_images"
				}
			}
			if shouldRetry {
				_ = response.Body.Close()
				_ = current.Body.Close()
				if state.diagnostics != nil {
					encoding := "identity"
					if compressed {
						encoding = "gzip"
					}
					state.diagnostics.Record(object{"kind": "payload_recovery", "source": "upstream", "requestId": state.requestID, "path": req.URL.Path, "attempt": state.attempts, "requestBytes": len(raw), "wireBytes": len(wire), "receivedBytes": state.receivedBytes, "encoding": encoding, "status": response.StatusCode, "recovery": retryKind, "historicalImagesOmitted": state.historyRemoved})
				}
				// Every replay passes the same current authorization/source guard.
				retry := payloadRequest(req, wire, compressed)
				if beforeRetry != nil {
					if err = beforeRetry(req.Context(), retry); err != nil {
						_ = retry.Body.Close()
						return nil, err
					}
				}
				if err = req.Context().Err(); err != nil {
					_ = retry.Body.Close()
					return nil, err
				}
				req = retry
				continue
			}
			if overflow.kind == "bytes" {
				_ = response.Body.Close()
				if !state.attempted {
					recovery = "unavailable"
				}
				response = syntheticPayloadResponse(current, state, len(raw), len(wire), recovery)
			}
		}
		if state.historyRemoved > 0 {
			if response.Header == nil {
				response.Header = make(http.Header)
			}
			response.Header.Set("X-TokenX-Payload-Recovery", "historical_images")
			response.Header.Set("X-TokenX-Historical-Images-Omitted", strconv.Itoa(state.historyRemoved))
		}
		return response, nil
	}
}

func responsesPayloadPath(path string) bool {
	path = strings.TrimPrefix(path, "/v1")
	return path == "/responses" || path == "/responses/compact"
}

func payloadComposition(value any) object {
	result := object{"inlineImages": int64(0), "inlineImageBytes": int64(0), "toolOutputBytes": int64(0), "scannedCompletely": true}
	stack := []any{value}
	visited := 0
	image := regexp.MustCompile(`(?i)^data:image/[a-z0-9.+-]+;base64,`)
	for len(stack) > 0 {
		visited++
		if visited > 100000 {
			result["scannedCompletely"] = false
			break
		}
		v := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		switch data := v.(type) {
		case string:
			if image.MatchString(data) {
				result["inlineImages"] = result["inlineImages"].(int64) + 1
				result["inlineImageBytes"] = result["inlineImageBytes"].(int64) + int64(len(data))
			}
		case []any:
			count := min(len(data), max(0, 100000-visited-len(stack)))
			if count < len(data) {
				result["scannedCompletely"] = false
			}
			stack = append(stack, data[:count]...)
		case map[string]any:
			if data["type"] == "function_call_output" {
				if s, ok := data["output"].(string); ok {
					result["toolOutputBytes"] = result["toolOutputBytes"].(int64) + int64(len(s))
				}
			} else if data["role"] == "tool" {
				if s, ok := data["content"].(string); ok {
					result["toolOutputBytes"] = result["toolOutputBytes"].(int64) + int64(len(s))
				}
			}
			for _, item := range data {
				if visited+len(stack) >= 100000 {
					result["scannedCompletely"] = false
					break
				}
				stack = append(stack, item)
			}
		}
	}
	return result
}
