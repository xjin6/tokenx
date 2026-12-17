package license

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

type Identity struct {
	LicenseID, DeviceHash, Session string
	Generation                     uint64
	ServiceProtocol                int
}

func (c *Client) Capture() *Identity { c.mu.RLock(); defer c.mu.RUnlock(); return c.captureLocked() }
func (c *Client) captureLocked() *Identity {
	if c.session == nil || num(c.grant["aiCreditsReporting"]) != 1 {
		return nil
	}
	parts := regexp.MustCompile(`\.`).Split(c.session.Session, 2)
	data, e := base64.RawURLEncoding.DecodeString(parts[0])
	var token map[string]any
	if e != nil || json.Unmarshal(data, &token) != nil || str(token["id"], "") != c.session.LicenseID || !regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`).MatchString(str(token["device"], "")) {
		return nil
	}
	return &Identity{LicenseID: c.session.LicenseID, DeviceHash: str(token["device"], ""), Session: c.session.Session, Generation: c.generation, ServiceProtocol: c.session.ServiceProtocol}
}
func (c *Client) Sign(ctx context.Context, message string) (string, error) {
	return c.device.Sign(ctx, message)
}
func (c *Client) Request(ctx context.Context, route string, body any) (map[string]any, error) {
	r, _, e := c.request(ctx, route, body)
	return r, e
}
func (c *Client) SignMessage(ctx context.Context, message string) (string, error) {
	return c.Sign(ctx, message)
}
func (c *Client) ServiceRequest(ctx context.Context, route string, body any) (map[string]any, error) {
	return c.Request(ctx, route, body)
}

type usageRun struct {
	ID        string
	Sequence  int
	Started   bool
	Pending   string
	LicenseID string
}

func (c *Client) sendUsage(ctx context.Context, event string, run *usageRun) error {
	c.mu.RLock()
	s, g := c.session, c.generation
	c.mu.RUnlock()
	if s == nil {
		return nil
	}
	message := run.Pending
	if message == "" || event == "stop" || event == "status" {
		run.Sequence++
		body := map[string]any{"domain": "tokenx-usage-v2", "session": s.Session, "runId": run.ID, "sequence": run.Sequence, "event": event, "creditQuotaProtocol": 2}
		if s.ServiceProtocol > 0 {
			body["serviceProtocol"] = s.ServiceProtocol
		}
		b, _ := json.Marshal(body)
		message = string(b)
		if event != "status" {
			run.Pending = message
		}
	}
	signature, e := c.device.Sign(ctx, message)
	if e != nil {
		// A failed signature never reached the server. Keep this exact run and
		// sequence, but don't spawn another helper on every status tick.
		c.mu.Lock()
		if c.generation == g && c.session == s {
			if !callerInterrupted(ctx, e) {
				c.usageError = Code(e)
			}
			c.nextUsage = c.now().Add(5 * time.Second)
		}
		c.mu.Unlock()
		return e
	}
	r, started, e := c.request(ctx, "/v1/usage", map[string]any{"message": message, "signature": signature})
	c.mu.Lock()
	if c.generation != g || c.session == nil || c.session.LicenseID != s.LicenseID {
		c.mu.Unlock()
		return Error("operation_cancelled")
	}
	if e == nil || Code(e) == "service_not_enabled" {
		e2 := c.applyServicesLocked(r, s.ServiceProtocol > 0)
		if e2 != nil {
			e = e2
		}
	}
	if e != nil {
		if !callerInterrupted(ctx, e) {
			c.usageError = Code(e)
		}
		c.nextUsage = c.now().Add(5 * time.Second)
		if Code(e) == "usage_run_closed" {
			c.run = nil
		}
		c.mu.Unlock()
		if terminal[Code(e)] {
			c.fail(ctx, e, g)
		}
		return e
	}
	var actual map[string]any
	_ = json.Unmarshal([]byte(message), &actual)
	event = str(actual["event"], event)
	run.Pending = ""
	if event != "status" {
		run.Started = event != "stop"
	}
	e = c.applyResponseLocked(r, started, event)
	interval := num(r["reportAfter"])
	if interval <= 0 || interval > 300 {
		interval = 50
	}
	next := started.Add(time.Duration(interval) * time.Second)
	deadline := c.usageDeadline
	if c.isCreditsLocked() {
		deadline = c.creditDeadline
	}
	margin := math.Max(10, c.now().Sub(started).Seconds()+5)
	if c.quota["mode"] == "time" {
		// A 60s lease needs room for signing, a slow round trip and one
		// retry. Use the server deadline, never extend it on this device.
		margin = math.Max(20, margin)
	}
	if !deadline.IsZero() && deadline.Add(-time.Duration(margin)*time.Second).Before(next) {
		next = deadline.Add(-time.Duration(margin) * time.Second)
	}
	if event == "status" {
		interval = 300
		if c.isCreditsLocked() || c.active {
			interval = 50
		}
		next = c.now().Add(time.Duration(interval) * time.Second)
		if c.active && !c.blockedLocked() {
			next = c.now()
		}
	}
	if next.Before(c.now().Add(time.Second)) {
		next = c.now().Add(time.Second)
	}
	c.nextUsage = next
	c.mu.Unlock()
	return e
}
func (c *Client) UpdateActive(ctx context.Context, enabled bool) error {
	if e := c.acquire(ctx); e != nil {
		return e
	}
	defer c.release()
	return c.updateActive(ctx, enabled)
}

// Called under the operation lock, including on the first request after
// wake. Only a signed heartbeat/start can refresh a running time lease.
// A paused run, exhausted quota or missing account grant stays closed.
func (c *Client) refreshRunningLease(ctx context.Context) error {
	c.mu.RLock()
	due := c.active && c.session != nil && c.hasAuthLocked() && c.quota["mode"] == "time" &&
		!c.blockedLocked() && !c.nextUsage.After(c.now())
	c.mu.RUnlock()
	if !due {
		return nil
	}
	if err := c.updateActive(ctx, true); err != nil {
		if ctx.Err() != nil || !c.Authorized() || !transient[Code(err)] {
			return err
		}
	}
	return nil
}

func (c *Client) updateActive(ctx context.Context, enabled bool) error {
	c.mu.Lock()
	if enabled && !c.active {
		c.nextUsage = time.Time{}
	}
	c.active = enabled
	session := c.session
	eligible := enabled && session != nil && c.hasAuthLocked()
	run := c.run
	if run != nil && (!eligible || run.LicenseID != session.LicenseID) {
		c.run = nil
		c.usagePaused = true
		c.usageDeadline = time.Time{}
		c.mu.Unlock()
		if session != nil && run.LicenseID == session.LicenseID {
			return c.sendUsage(ctx, "stop", run)
		}
		return nil
	}
	if session == nil {
		c.mu.Unlock()
		return nil
	}
	if c.nextUsage.After(c.now()) {
		c.mu.Unlock()
		return nil
	}
	if !eligible || c.blockedLocked() {
		status := &usageRun{ID: uuid(), LicenseID: session.LicenseID}
		c.mu.Unlock()
		return c.sendUsage(ctx, "status", status)
	}
	if run == nil {
		run = &usageRun{ID: uuid(), LicenseID: session.LicenseID}
		c.run = run
	}
	event := "start"
	if run.Started {
		event = "heartbeat"
	}
	c.mu.Unlock()
	return c.sendUsage(ctx, event, run)
}
func (c *Client) StopUsage(ctx context.Context) error {
	if e := c.acquire(ctx); e != nil {
		return e
	}
	defer c.release()
	c.mu.Lock()
	run := c.run
	c.run = nil
	c.active = false
	c.usage = c.usageStatusLocked()
	c.usagePaused = true
	if c.usage != nil {
		c.usage["active"] = false
	}
	c.usageDeadline = time.Time{}
	c.nextUsage = c.now().Add(50 * time.Second)
	c.mu.Unlock()
	if run == nil {
		return nil
	}
	return c.sendUsage(ctx, "stop", run)
}

type creditBatch struct {
	BatchID string        `json:"batchId"`
	Records []UsageRecord `json:"records"`
}
type creditQueue struct {
	Version         int           `json:"version"`
	LicenseID       string        `json:"licenseId"`
	DeviceHash      string        `json:"deviceHash"`
	Active          []UsageRecord `json:"active"`
	Batches         []creditBatch `json:"batches"`
	DroppedRequests int           `json:"droppedRequests"`
	CoverageGapAt   *int64        `json:"coverageGapAt"`
	UpdatedAt       int64         `json:"updatedAt"`
	blocked         bool
	dirty           bool
}

func queueKey(id *Identity) string {
	s := sha256.Sum256([]byte(id.LicenseID + ":" + id.DeviceHash))
	return hex.EncodeToString(s[:])
}
func (c *Client) queueLocked(id *Identity) *creditQueue {
	key := queueKey(id)
	if q := c.queues[key]; q != nil {
		return q
	}
	q := &creditQueue{Version: 1, LicenseID: id.LicenseID, DeviceHash: id.DeviceHash, Active: []UsageRecord{}, Batches: []creditBatch{}}
	file := filepath.Join(c.QueueDirectory(), key+".json")
	info, e := os.Lstat(file)
	if e == nil {
		if !info.Mode().IsRegular() || info.Size() > 4*1024*1024 {
			q.blocked = true
		} else {
			data, err := os.ReadFile(file)
			if err != nil || json.Unmarshal(data, q) != nil || q.Version != 1 || q.LicenseID != id.LicenseID || q.DeviceHash != id.DeviceHash || len(q.Active) > 10000 || len(q.Batches) > 10000 || q.DroppedRequests < 0 {
				q.blocked = true
			}
			seen := map[string]bool{}
			for _, batch := range q.Batches {
				if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`).MatchString(batch.BatchID) || len(batch.Records) == 0 || len(batch.Records) > 50 || seen[batch.BatchID] {
					q.blocked = true
				}
				seen[batch.BatchID] = true
			}
		}
	} else if !os.IsNotExist(e) {
		q.blocked = true
	}
	if q.blocked {
		c.creditError = "credit_queue_invalid"
	}
	c.queues[key] = q
	return q
}
func queueCount(q *creditQueue) int {
	n := len(q.Active)
	for _, b := range q.Batches {
		n += len(b.Records)
	}
	return n
}
func (c *Client) persistLocked(q *creditQueue) error {
	if q.blocked {
		return Error("credit_queue_invalid")
	}
	// A failed write after the last ACK leaves an empty but dirty queue.
	// That write must still be retried even when there is nothing to send.
	q.dirty = true
	q.UpdatedAt = c.serverNowLocked()
	data, e := json.Marshal(q)
	if e != nil || len(data) > 4*1024*1024 {
		return Error("credit_queue_unavailable")
	}
	root := c.QueueDirectory()
	if e = os.MkdirAll(root, 0700); e != nil {
		return Error("credit_queue_unavailable")
	}
	info, e := os.Lstat(root)
	if e != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return Error("credit_queue_unavailable")
	}
	key := queueKey(&Identity{LicenseID: q.LicenseID, DeviceHash: q.DeviceHash})
	file := filepath.Join(root, key+".json")
	if stat, err := os.Lstat(file); err == nil && !stat.Mode().IsRegular() {
		return Error("credit_queue_unavailable")
	}
	temp := filepath.Join(root, key+"."+uuid()+".tmp")
	f, e := os.OpenFile(temp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return Error("credit_queue_unavailable")
	}
	defer os.Remove(temp)
	_, e = f.Write(data)
	if e == nil {
		e = f.Sync()
	}
	closeErr := f.Close()
	if e == nil {
		e = closeErr
	}
	if e == nil {
		e = os.Rename(temp, file)
	}
	if e != nil {
		return Error("credit_queue_unavailable")
	}
	q.dirty = false
	return nil
}
func (c *Client) pruneLocked(q *creditQueue) {
	cutoff := c.serverNowLocked() - 30*86400
	dropped := 0
	active := q.Active[:0]
	for _, r := range q.Active {
		if r.CompletedAt < cutoff {
			dropped++
		} else {
			active = append(active, r)
		}
	}
	q.Active = active
	batches := q.Batches[:0]
	for _, b := range q.Batches {
		old := false
		for _, r := range b.Records {
			old = old || r.CompletedAt < cutoff
		}
		if old {
			dropped += len(b.Records)
		} else {
			batches = append(batches, b)
		}
	}
	q.Batches = batches
	for queueCount(q) > 10000 && len(q.Batches) > 0 {
		dropped += len(q.Batches[0].Records)
		q.Batches = q.Batches[1:]
	}
	if n := queueCount(q) - 10000; n > 0 {
		dropped += n
		q.Active = q.Active[n:]
	}
	if dropped > 0 {
		q.dirty = true
		q.DroppedRequests += dropped
		now := c.serverNowLocked()
		q.CoverageGapAt = &now
		c.creditError = "credit_queue_coverage_gap"
	}
}
func (c *Client) queueBlockedLocked() bool {
	if !c.isCreditsLocked() {
		return false
	}
	id := c.captureLocked()
	if id == nil {
		return true
	}
	q := c.queues[queueKey(id)]
	if q == nil {
		return false
	}
	return q.blocked || q.dirty || queueCount(q) > 0 || q.CoverageGapAt != nil
}
func (c *Client) diagnosticsLocked() map[string]any {
	out := map[string]any{"supported": false, "pendingRequests": 0, "droppedRequests": 0, "coverageGapAt": nil, "queueBlocked": false, "lastError": c.creditError}
	id := c.captureLocked()
	if id == nil {
		return out
	}
	out["supported"] = true
	if q := c.queues[queueKey(id)]; q != nil {
		out["pendingRequests"] = queueCount(q)
		out["droppedRequests"] = q.DroppedRequests
		out["coverageGapAt"] = q.CoverageGapAt
		out["queueBlocked"] = q.blocked
	}
	return out
}
func (c *Client) RecordUsage(ctx context.Context, r UsageRecord) error {
	return c.RecordFor(ctx, c.Capture(), r)
}
func (c *Client) RecordFor(ctx context.Context, id *Identity, r UsageRecord) error {
	if id == nil {
		return nil
	}
	c.mu.Lock()
	q := c.queueLocked(id)
	if q.blocked {
		c.mu.Unlock()
		return Error("credit_queue_invalid")
	}
	r = SanitizeRecord(r, c.serverNowLocked())
	q.Active = append(q.Active, r)
	c.pruneLocked(q)
	e := c.persistLocked(q)
	if e != nil {
		c.creditError = Code(e)
	}
	if c.nextCredits.IsZero() {
		c.nextCredits = c.now().Add(300 * time.Second)
	}
	if len(q.Active) >= 50 {
		c.nextCredits = c.now()
	}
	credits := c.isCreditsLocked()
	c.mu.Unlock()
	if e != nil {
		return e
	}
	if credits {
		return c.FlushCredits(ctx, true)
	}
	return nil
}
func (c *Client) FlushCredits(ctx context.Context, force bool) error {
	if e := c.acquire(ctx); e != nil {
		return e
	}
	defer c.release()
	return c.flush(ctx, force)
}
func (c *Client) flush(ctx context.Context, force bool) error {
	c.mu.Lock()
	id := c.captureLocked()
	if id == nil || !force && c.nextCredits.After(c.now()) {
		c.mu.Unlock()
		return nil
	}
	q := c.queueLocked(id)
	if q.blocked {
		c.mu.Unlock()
		return Error("credit_queue_invalid")
	}
	if !q.dirty && len(q.Active) == 0 && len(q.Batches) == 0 {
		c.mu.Unlock()
		return nil
	}
	c.pruneLocked(q)
	c.nextCredits = c.now().Add(300 * time.Second)
	c.mu.Unlock()
	for sent := 0; sent < 4; sent++ {
		c.mu.Lock()
		if len(q.Batches) == 0 && len(q.Active) > 0 {
			n := min(50, len(q.Active))
			records := append([]UsageRecord{}, q.Active[:n]...)
			q.Active = q.Active[n:]
			q.Batches = append(q.Batches, creditBatch{BatchID: uuid(), Records: records})
		}
		if len(q.Batches) == 0 {
			var e error
			if q.dirty {
				e = c.persistLocked(q)
			}
			c.mu.Unlock()
			return e
		}
		batch := q.Batches[0]
		e := c.persistLocked(q)
		c.mu.Unlock()
		if e != nil {
			return e
		}
		b, _ := json.Marshal(map[string]any{"domain": "tokenx-ai-credits-v1", "session": id.Session, "batchId": batch.BatchID, "records": batch.Records})
		if len(b) > 65536 {
			return Error("credit_batch_too_large")
		}
		message := string(b)
		signature, e := c.device.Sign(ctx, message)
		if e != nil {
			// Leave the durable batch untouched. Otherwise a local store outage
			// can look like a successful sync for the full five-minute interval.
			c.mu.Lock()
			if c.generation == id.Generation && c.session != nil && c.session.LicenseID == id.LicenseID {
				if !callerInterrupted(ctx, e) {
					c.creditError = Code(e)
				}
				c.nextCredits = c.now().Add(5 * time.Second)
			}
			c.mu.Unlock()
			return e
		}
		r, started, e := c.request(ctx, "/v1/credits", map[string]any{"message": message, "signature": signature})
		c.mu.Lock()
		if e != nil {
			code := Code(e)
			if callerInterrupted(ctx, e) {
				c.nextCredits = c.now().Add(5 * time.Second)
				c.mu.Unlock()
				return e
			}
			if code == "credit_report_expired" || code == "invalid_credit_report" || code == "credit_batch_conflict" {
				q.Batches = q.Batches[1:]
				q.DroppedRequests += len(batch.Records)
				now := c.serverNowLocked()
				q.CoverageGapAt = &now
				_ = c.persistLocked(q)
				c.creditError = "credit_queue_coverage_gap"
				c.mu.Unlock()
				continue
			}
			c.creditError = code
			c.creditFailures++
			c.nextCredits = c.now().Add(time.Duration(math.Min(300, 15*math.Pow(2, float64(min(c.creditFailures-1, 5))))) * time.Second)
			c.mu.Unlock()
			return e
		}
		if r["batchId"] != batch.BatchID || r["ok"] != true {
			c.creditError = "invalid_credit_response"
			c.mu.Unlock()
			return Error("invalid_credit_response")
		}
		if c.generation == id.Generation && c.session != nil && c.session.LicenseID == id.LicenseID {
			e = c.applyQuotaLocked(r, started)
		}
		q.Batches = q.Batches[1:]
		if e2 := c.persistLocked(q); e == nil {
			e = e2
		}
		c.creditFailures = 0
		if q.CoverageGapAt == nil {
			c.creditError = ""
		}
		c.mu.Unlock()
		if e != nil {
			return e
		}
	}
	c.mu.Lock()
	if queueCount(q) > 0 {
		c.nextCredits = c.now().Add(15 * time.Second)
	}
	c.mu.Unlock()
	return nil
}
func (c *Client) BeforeInference(ctx context.Context, model, service string) error {
	if e := c.acquire(ctx); e != nil {
		return e
	}
	defer c.release()
	c.mu.RLock()
	s, g := c.session, c.generation
	allowed := c.services[service]
	credits := c.isCreditsLocked()
	c.mu.RUnlock()
	if s == nil {
		return Error("not_activated")
	}
	if !allowed {
		return Error("service_not_enabled")
	}
	if credits {
		if e := c.flush(ctx, true); e != nil {
			return e
		}
		c.mu.Lock()
		id := c.captureLocked()
		if id != nil {
			_ = c.queueLocked(id)
		}
		blocked := c.queueBlockedLocked()
		c.mu.Unlock()
		if blocked {
			return Error("credit_usage_unavailable")
		}
	}
	body := map[string]any{"domain": "tokenx-usage-v2", "session": s.Session, "runId": uuid(), "sequence": 1, "event": "status", "creditQuotaProtocol": 2, "model": model}
	if s.ServiceProtocol > 0 {
		body["serviceProtocol"] = s.ServiceProtocol
		body["service"] = service
	}
	b, _ := json.Marshal(body)
	message := string(b)
	sig, e := c.device.Sign(ctx, message)
	if e != nil {
		return e
	}
	r, started, e := c.request(ctx, "/v1/usage", map[string]any{"message": message, "signature": sig})
	c.mu.Lock()
	if g != c.generation || c.session == nil || s.LicenseID != c.session.LicenseID {
		c.mu.Unlock()
		return Error("operation_cancelled")
	}
	if e == nil || Code(e) == "service_not_enabled" {
		if serviceErr := c.applyServicesLocked(r, s.ServiceProtocol > 0); serviceErr != nil {
			e = serviceErr
		}
	}
	if e != nil {
		if c.isCreditsLocked() && !callerInterrupted(ctx, e) && Code(e) != "model_pricing_unavailable" && Code(e) != "service_not_enabled" {
			c.creditError = Code(e)
			c.creditDeadline = time.Time{}
		}
		c.mu.Unlock()
		if terminal[Code(e)] {
			c.fail(ctx, e, g)
		}
		return e
	}
	wasTime := c.quota["mode"] == "time"
	e = c.applyResponseLocked(r, started, "status")
	if e == nil && c.active && !wasTime && c.quota["mode"] == "time" {
		c.nextUsage = time.Time{}
	}
	if e == nil && !c.services[service] {
		e = Error("service_not_enabled")
	}
	newCredits := c.isCreditsLocked()
	c.mu.Unlock()
	if e != nil {
		return e
	}
	if e := c.refreshRunningLease(ctx); e != nil {
		return e
	}
	if newCredits {
		if e = c.flush(ctx, true); e != nil {
			return e
		}
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.services[service] {
		return Error("service_not_enabled")
	}
	if !c.authorizedLocked() {
		return Error(c.reasonLocked())
	}
	return nil
}
