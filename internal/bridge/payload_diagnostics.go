package bridge

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptrace"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const MaxProxyLogBytes int64 = 1024 * 1024
const MaxProxyRecent = 60
const MaxProxyPending = 64

// These callbacks can race with an early HTTP response. Snapshot only
// transfer timing and flags, never the connection, addresses or raw errors.
type uploadTrace struct {
	mu               sync.Mutex
	connected, wrote time.Time
	reused           bool
	started          time.Time
}

func traceUpload(r *http.Request, started time.Time) (*http.Request, *uploadTrace) {
	t := &uploadTrace{started: started}
	trace := &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) {
			t.mu.Lock()
			t.connected, t.reused = time.Now(), info.Reused
			t.mu.Unlock()
		},
		WroteRequest: func(info httptrace.WroteRequestInfo) {
			if info.Err == nil {
				t.mu.Lock()
				t.wrote = time.Now()
				t.mu.Unlock()
			}
		},
	}
	return r.WithContext(httptrace.WithClientTrace(r.Context(), trace)), t
}
func (t *uploadTrace) apply(event object) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.connected.IsZero() {
		event["connectionReused"] = t.reused
		event["connectionWaitMs"] = t.connected.Sub(t.started).Milliseconds()
		event["writeCompleted"] = !t.wrote.IsZero()
		if !t.wrote.IsZero() {
			event["uploadWriteMs"] = t.wrote.Sub(t.connected).Milliseconds()
		}
	}
}

type ProxyDiagnostics struct {
	mu                     sync.Mutex
	directory, version     string
	maxBytes               int64
	recent                 []object
	dropped, writeFailures int64
	queue                  chan object
	done                   chan struct{}
	closed                 bool
}

func NewProxyDiagnostics(directory, version string) (*ProxyDiagnostics, error) {
	if directory != "" && (!filepath.IsAbs(directory) || filepath.Clean(directory) == filepath.VolumeName(directory)+string(filepath.Separator)) {
		return nil, errors.New("Expected a dedicated absolute diagnostics directory")
	}
	if !regexp.MustCompile(`(?i)^\d+\.\d+\.\d+(?:[-.][a-z0-9]+)*$`).MatchString(version) {
		version = "unknown"
	}
	d := &ProxyDiagnostics{directory: directory, version: version, maxBytes: MaxProxyLogBytes, recent: []object{}, done: make(chan struct{})}
	if directory != "" {
		d.queue = make(chan object, MaxProxyPending)
		go func() {
			defer close(d.done)
			for record := range d.queue {
				if d.append(record) != nil {
					d.mu.Lock()
					d.writeFailures++
					d.mu.Unlock()
				}
			}
		}()
	} else {
		close(d.done)
	}
	return d, nil
}
func (d *ProxyDiagnostics) Record(event object) {
	if d == nil {
		return
	}
	record := cleanProxyEvent(event, d.version, time.Now())
	d.mu.Lock()
	defer d.mu.Unlock()
	d.recent = append(d.recent, record)
	if len(d.recent) > MaxProxyRecent {
		d.recent = d.recent[len(d.recent)-MaxProxyRecent:]
	}
	if d.queue == nil || d.closed {
		return
	}
	select {
	case d.queue <- record:
	default:
		d.dropped++
	}
}
func (d *ProxyDiagnostics) Snapshot() object {
	if d == nil {
		return object{"schema": 1, "records": []object{}}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	records := make([]object, len(d.recent))
	for i, record := range d.recent {
		copy := object{}
		for k, v := range record {
			copy[k] = v
		}
		records[i] = copy
	}
	return object{"schema": 1, "version": d.version, "dropped": d.dropped, "writeFailures": d.writeFailures, "records": records}
}
func (d *ProxyDiagnostics) Close() {
	if d == nil {
		return
	}
	d.mu.Lock()
	if !d.closed {
		d.closed = true
		if d.queue != nil {
			close(d.queue)
		}
	}
	d.mu.Unlock()
	<-d.done
}
func safeProxyInteger(value any) int64 {
	n := number(value)
	if math.IsNaN(n) || math.IsInf(n, 0) || n < 0 || n > 9007199254740991 || math.Trunc(n) != n {
		return 0
	}
	return int64(n)
}
func cleanProxyEvent(event object, version string, t time.Time) object {
	path := strings.SplitN(str(event["path"]), "?", 2)[0]
	if !contains([]string{"/v1/responses", "/v1/responses/compact", "/v1/chat/completions"}, path) {
		path = "other"
	}
	kind := str(event["kind"])
	if !contains([]string{"upstream_response", "transport_error", "local_rejection", "payload_recovery", "license_error"}, kind) {
		kind = "transport_error"
	}
	model := str(event["model"])
	if !regexp.MustCompile(`(?i)^(?:gpt[-.][a-z0-9._-]{1,90}|o[1-9][a-z0-9._-]{0,90})$`).MatchString(model) {
		model = "other"
	}
	var id any
	if value := str(event["requestId"]); regexp.MustCompile(`(?i)^[a-f0-9-]{36}$`).MatchString(value) {
		id = value
	}
	source := "local"
	if event["source"] == "upstream" {
		source = "upstream"
	}
	encoding := "identity"
	if event["encoding"] == "gzip" {
		encoding = "gzip"
	}
	r := object{"time": t.UTC().Format(time.RFC3339Nano), "version": version, "requestId": id, "kind": kind, "source": source, "path": path, "model": model, "upstreamHost": "api.githubcopilot.com", "encoding": encoding, "scannedCompletely": event["scannedCompletely"] != false}
	if kind == "license_error" {
		delete(r, "upstreamHost")
		if stage := str(event["stage"]); stage == "preflight" || stage == "after_admission" {
			r["stage"] = stage
		}
		// Unknown service responses must never be logged verbatim.
		switch reason := str(event["reason"]); reason {
		case "verification_unavailable", "verification_timeout", "operation_cancelled", "credit_verification_unavailable",
			"credit_limit_reached", "daily_limit_reached", "service_not_enabled", "authorization_changed",
			"device_store_busy", "device_store_locked", "device_store_denied", "device_store_unavailable":
			r["reason"] = reason
		default:
			r["reason"] = "other"
		}
	}
	for _, key := range []string{"attempt", "status", "receivedBytes", "declaredBytes", "requestBytes", "wireBytes", "elapsedMs", "inlineImages", "inlineImageBytes", "toolOutputBytes", "historicalImagesOmitted"} {
		r[key] = safeProxyInteger(event[key])
	}
	for _, key := range []string{"connectionWaitMs", "uploadWriteMs"} {
		if value, ok := event[key]; ok {
			r[key] = safeProxyInteger(value)
		}
	}
	for _, key := range []string{"connectionReused", "writeCompleted"} {
		if value, ok := event[key].(bool); ok {
			r[key] = value
		}
	}
	if recovery := str(event["recovery"]); contains([]string{"gzip_retry", "upload_timeout_gzip", "upload_timeout_identity", "identity_after_gzip", "historical_images", "rejected", "unsupported", "not_smaller", "unavailable"}, recovery) {
		r["recovery"] = recovery
	}
	header := func(key string) string {
		switch h := event["headers"].(type) {
		case http.Header:
			return h.Get(key)
		case map[string]string:
			return h[strings.ToLower(key)]
		case map[string]any:
			return str(h[strings.ToLower(key)])
		}
		return ""
	}
	if server := header("server"); regexp.MustCompile(`(?i)^(?:cloudflare|nginx|envoy|istio-envoy|Microsoft-IIS|Apache)(?:/[0-9.]+)?$`).MatchString(server) {
		r["server"] = server
	}
	if ray := header("cf-ray"); regexp.MustCompile(`(?i)^[a-f0-9]{12,32}-[a-z]{3}$`).MatchString(ray) {
		r["cfRay"] = ray
	}
	for _, key := range []string{"x-request-id", "x-github-request-id", "request-id"} {
		if value := header(key); regexp.MustCompile(`(?i)^[a-f0-9:-]{8,100}$`).MatchString(value) {
			r[key] = value
		}
	}
	return r
}
func diagnosticsRegular(path string) (os.FileInfo, error) {
	info, e := os.Lstat(path)
	if os.IsNotExist(e) {
		return nil, nil
	}
	if e != nil {
		return nil, e
	}
	if !info.Mode().IsRegular() || !diagnosticsSingleLink(info) {
		return nil, errors.New("unsafe diagnostics file")
	}
	return info, nil
}
func (d *ProxyDiagnostics) append(record object) error {
	parent := filepath.Dir(d.directory)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(parent)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("unsafe diagnostics parent")
	}
	if err = os.MkdirAll(d.directory, 0700); err != nil {
		return err
	}
	info, err = os.Lstat(d.directory)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("unsafe diagnostics directory")
	}
	line, err := json.Marshal(record)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	if int64(len(line)) > d.maxBytes {
		return errors.New("diagnostics entry exceeds budget")
	}
	current, previous := filepath.Join(d.directory, "proxy.jsonl"), filepath.Join(d.directory, "proxy.previous.jsonl")
	original, err := diagnosticsRegular(current)
	if err != nil {
		return err
	}
	if original != nil && original.Size()+int64(len(line)) > d.maxBytes {
		if _, err = diagnosticsRegular(previous); err != nil {
			return err
		}
		if err = os.Rename(current, previous); err != nil {
			return err
		}
		original = nil
	}
	flags := os.O_WRONLY | os.O_APPEND | os.O_CREATE | diagnosticsNoFollowFlag()
	if original == nil {
		flags |= os.O_EXCL
	}
	f, err := os.OpenFile(current, flags, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil {
		return err
	}
	if !opened.Mode().IsRegular() || !diagnosticsSingleLink(opened) || !diagnosticsFileSingleLink(f) || (original != nil && !os.SameFile(original, opened)) {
		return errors.New("unsafe diagnostics handle")
	}
	_, err = f.Write(line)
	return err
}
