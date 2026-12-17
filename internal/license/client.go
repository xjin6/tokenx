package license

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Error string

func (e Error) Error() string { return string(e) }
func Code(e error) string {
	if e == nil {
		return ""
	}
	if c, ok := e.(Error); ok {
		return string(c)
	}
	return "verification_unavailable"
}

var terminal = map[string]bool{"invalid_code": true, "license_disabled": true, "license_expired": true, "device_mismatch": true, "authorization_changed": true, "invalid_session": true, "invalid_device_proof": true}
var transient = map[string]bool{"verification_unavailable": true, "verification_timeout": true, "entry_upstream_unavailable": true, "entry_upstream_timeout": true, "entry_upstream_invalid_response": true, "retry_later": true, "source_switch_pending": true, "upstream_busy": true, "github_token_timeout": true, "github_token_network_error": true}

type Options struct {
	ServiceURL                      string
	PreviousServiceURLs             []string
	Home, HelperPath, TestNamespace string
	HelperResolver                  func() (string, error)
	HTTPClient                      *http.Client
	ResolveProxy                    ProxyResolver
	Device                          Device
	Clock                           func() time.Time
	Wait                            func(context.Context, time.Duration) error
}

// Validate a new policy in isolation. Until its session is saved, callers
// must see the old permission and quota snapshot, never a mixture of both.
type grantPolicy struct {
	quota, usage                  map[string]any
	services                      map[string]bool
	serviceVersion                int64
	protocol                      int
	usageDeadline, creditDeadline time.Time
	usageObserved, quotaObserved  time.Time
	serverAnchor                  time.Time
	serverTime                    float64
	licenseExpires                any
	usagePaused                   bool
	usageError, creditError       string
}

func emptyPolicy() grantPolicy {
	return grantPolicy{services: noServices(), serviceVersion: -1, usagePaused: true}
}

type Client struct {
	grantPolicy
	op                                     chan struct{}
	mu                                     sync.RWMutex
	options                                Options
	device                                 Device
	http                                   *http.Client
	session                                *Session
	grant                                  map[string]any
	generation                             uint64
	scope, lastError                       string
	authDeadline, renewDeadline, nextRetry time.Time
	failures                               int
	run                                    *usageRun
	nextUsage                              time.Time
	active                                 bool
	queues                                 map[string]*creditQueue
	nextCredits                            time.Time
	creditFailures                         int
}

func New(o Options) (*Client, error) {
	if o.ServiceURL == "" {
		o.ServiceURL = "https://auth.tokenx.dns.army"
	}
	u, e := url.Parse(o.ServiceURL)
	if e != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, Error("service_not_configured")
	}
	if u.Scheme != "https" && !(o.HTTPClient != nil && u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost")) {
		return nil, Error("service_not_configured")
	}
	o.ServiceURL = strings.TrimRight(o.ServiceURL, "/")
	if o.Home == "" {
		o.Home, e = os.UserHomeDir()
		if e != nil {
			return nil, e
		}
	}
	if o.Clock == nil {
		o.Clock = time.Now
	}
	if o.Wait == nil {
		o.Wait = func(ctx context.Context, d time.Duration) error {
			timer := time.NewTimer(d)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
				return nil
			}
		}
	}
	if o.Device == nil {
		// A development --home must isolate platform secure storage as well as
		// ordinary files. The production home continues using the unchanged v1
		// Keychain/CNG namespace so existing device bindings survive the upgrade.
		if nativeHome, err := os.UserHomeDir(); err == nil && filepath.Clean(o.Home) != filepath.Clean(nativeHome) && o.TestNamespace == "" {
			sum := sha256.Sum256([]byte(filepath.Clean(o.Home)))
			o.TestNamespace = "test-native-" + hex.EncodeToString(sum[:12])
		}
		o.Device = NativeDevice{HelperPath: o.HelperPath, TestNamespace: o.TestNamespace, HelperResolver: o.HelperResolver}
	}
	if o.HTTPClient == nil {
		o.HTTPClient = newServiceHTTPClient(o.ResolveProxy)
	}
	return &Client{options: o, device: o.Device, http: o.HTTPClient, op: make(chan struct{}, 1), grantPolicy: emptyPolicy(), queues: map[string]*creditQueue{}}, nil
}

// Wait for the same serialization boundary as before, but never let an
// expired waiter begin a proof or change the next request's retry state.
func (c *Client) acquire(ctx context.Context) error {
	select {
	case c.op <- struct{}{}:
		if ctx.Err() == nil {
			return nil
		}
		c.release()
	case <-ctx.Done():
	}
	return contextFailure(ctx)
}

func (c *Client) release() { <-c.op }

func contextFailure(ctx context.Context) error {
	if ctx.Err() == context.DeadlineExceeded {
		return Error("verification_timeout")
	}
	return Error("operation_cancelled")
}

func callerInterrupted(ctx context.Context, err error) bool {
	return Code(err) == "operation_cancelled" || (ctx.Err() != nil && Code(err) == "verification_timeout")
}
func noServices() map[string]bool {
	return map[string]bool{"codex": false, "claude": false, "grok": false, "antigravity": false, "workbuddy": false}
}
func str(value any, fallback string) string {
	if s, ok := value.(string); ok {
		return s
	}
	return fallback
}
func num(value any) float64 {
	switch v := value.(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case int64:
		return float64(v)
	case json.Number:
		f, _ := v.Float64()
		return f
	}
	return 0
}
func finite(value any) bool {
	f, ok := value.(float64)
	if !ok {
		switch value.(type) {
		case int, int64, json.Number:
			ok = true
			f = num(value)
		}
	}
	return ok && !math.IsNaN(f) && !math.IsInf(f, 0)
}
func integer(value any) bool {
	return finite(value) && num(value) == math.Trunc(num(value)) && math.Abs(num(value)) <= 9007199254740991
}
func obj(value any) map[string]any { m, _ := value.(map[string]any); return m }
func clone(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	b, _ := json.Marshal(m)
	var out map[string]any
	_ = json.Unmarshal(b, &out)
	return out
}
func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func (c *Client) now() time.Time     { return c.options.Clock() }
func (c *Client) Generation() uint64 { c.mu.RLock(); defer c.mu.RUnlock(); return c.generation }
func (c *Client) HasSession() bool   { c.mu.RLock(); defer c.mu.RUnlock(); return c.session != nil }
func (c *Client) Scope() string      { c.mu.RLock(); defer c.mu.RUnlock(); return c.scope }
func (c *Client) Allows(s string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.session != nil && c.services[s]
}
func (c *Client) Authorized() bool { c.mu.RLock(); defer c.mu.RUnlock(); return c.authorizedLocked() }

// CheckRequest reads one coherent policy without serializing a copy of the
// grant/usage queue every 250ms. Credits are reserved at admission. Once a
// stream starts, its own credit receipt must not interrupt the final reply.
func (c *Client) CheckRequest(service, scope string, generation uint64, admitted bool) error {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.session == nil || c.generation != generation || c.scope != scope {
		return Error("authorization_changed")
	}
	if !c.services[service] {
		return Error("service_not_enabled")
	}
	if admitted && c.quota["mode"] == "time" && !c.authorizedLocked() {
		return Error(c.reasonLocked())
	}
	return nil
}

// CanLaunch checks one consistent grant. A saved toggle can outlive the lease
// or a source change while the desktop is waiting for a status refresh.
func (c *Client) CanLaunch(service, scope string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.session != nil && c.services[service] && c.scope == scope && c.authorizedLocked()
}
func (c *Client) hasAuthLocked() bool {
	return c.grant != nil && c.authDeadline.After(c.now().Add(5*time.Second))
}
func (c *Client) isCreditsLocked() bool { return str(c.quota["mode"], "") == "credits" }
func (c *Client) blockedLocked() bool {
	if c.isCreditsLocked() {
		return c.quota["exhausted"] == true || c.quota["accountingBlocked"] == true || num(c.quota["remainingCredits"]) == 0
	}
	return c.usage != nil && c.usage["limitSeconds"] != nil && (c.usage["quotaExhausted"] == true || num(c.usage["remainingSeconds"]) == 0)
}
func (c *Client) authorizedLocked() bool {
	if !c.hasAuthLocked() || str(c.grant["copilotToken"], "") == "" || !(c.services["codex"] || c.services["claude"] || c.services["grok"] || c.services["antigravity"] || c.services["workbuddy"]) {
		return false
	}
	if c.isCreditsLocked() {
		return c.creditDeadline.After(c.now()) && c.creditError == "" && !c.blockedLocked() && !c.queueBlockedLocked()
	}
	if c.quota["mode"] == "none" {
		return true
	}
	if c.quota["mode"] == "time" {
		return c.usage != nil && c.usage["limitSeconds"] != nil && c.usageDeadline.After(c.now())
	}
	return c.usage == nil || c.usage["limitSeconds"] == nil || c.usageDeadline.After(c.now())
}
func (c *Client) reasonLocked() string {
	if c.isCreditsLocked() {
		if c.quota["accountingBlocked"] == true || c.queueBlockedLocked() {
			return "credit_usage_unavailable"
		}
		if c.blockedLocked() {
			return "credit_limit_reached"
		}
		if c.creditError != "" {
			return c.creditError
		}
		return "credit_verification_unavailable"
	}
	if c.blockedLocked() {
		return "daily_limit_reached"
	}
	if c.lastError != "" {
		return c.lastError
	}
	return "verification_unavailable"
}
func (c *Client) request(ctx context.Context, route string, body any) (map[string]any, time.Time, error) {
	started := c.now()
	payload, e := json.Marshal(body)
	if e != nil {
		return nil, started, Error("invalid_request")
	}
	req, e := http.NewRequestWithContext(ctx, "POST", c.options.ServiceURL+route, bytes.NewReader(payload))
	if e != nil {
		return nil, started, Error("verification_unavailable")
	}
	req.Header.Set("Content-Type", "application/json")
	res, e := c.http.Do(req)
	if e != nil {
		if ctx.Err() != nil {
			return nil, started, contextFailure(ctx)
		}
		if n, ok := e.(net.Error); ok && n.Timeout() {
			return nil, started, Error("verification_timeout")
		}
		return nil, started, Error("verification_unavailable")
	}
	defer res.Body.Close()
	responseLimit := int64(32768)
	if route == "/v1/inbox" {
		responseLimit = 1024 * 1024
	}
	b, e := io.ReadAll(io.LimitReader(res.Body, responseLimit+1))
	if e != nil && ctx.Err() != nil {
		return nil, started, contextFailure(ctx)
	}
	if e != nil || int64(len(b)) > responseLimit {
		return nil, started, Error("invalid_service_response")
	}
	var out map[string]any
	if json.Unmarshal(b, &out) != nil {
		return nil, started, Error("invalid_service_response")
	}
	if res.StatusCode != 200 || (out["ok"] != true && route != "/v1/challenge" && route != "/v1/inbox") {
		return out, started, Error(str(out["error"], "verification_unavailable"))
	}
	return out, started, nil
}
func (c *Client) proof(ctx context.Context, purpose, code string, force bool, generation uint64) (map[string]any, time.Time, error) {
	for attempt := 0; attempt < 2; attempt++ {
		grant, started, err := c.proofOnce(ctx, purpose, code, force, generation)
		if err == nil {
			return grant, started, nil
		}
		if ctx.Err() != nil || attempt == 1 || !transient[Code(err)] && Code(err) != "challenge_expired" {
			return nil, started, err
		}
		delay := 3200 * time.Millisecond
		if strings.HasPrefix(Code(err), "github_token_") {
			delay = 15500 * time.Millisecond
		}
		if e := c.options.Wait(ctx, delay); e != nil {
			return nil, started, contextFailure(ctx)
		}
	}
	return nil, c.now(), Error("verification_unavailable")
}
func (c *Client) proofOnce(ctx context.Context, purpose, code string, force bool, generation uint64) (map[string]any, time.Time, error) {
	key, e := c.device.Identity(ctx, purpose == "activate")
	if e != nil {
		return nil, c.now(), e
	}
	request := map[string]any{"purpose": purpose, "publicKey": key, "force": force, "usageProtocol": 2, "creditQuotaProtocol": 2, "serviceProtocol": 4}
	c.mu.RLock()
	s := c.session
	c.mu.RUnlock()
	if purpose == "activate" {
		request["code"] = code
	} else {
		if s == nil {
			return nil, c.now(), Error("not_activated")
		}
		request["session"] = s.Session
	}
	challenge, _, e := c.request(ctx, "/v1/challenge", request)
	if Code(e) == "invalid_request" && (s == nil || s.ServiceProtocol < 4) {
		request["serviceProtocol"] = 3
		challenge, _, e = c.request(ctx, "/v1/challenge", request)
	}
	if Code(e) == "invalid_request" && (s == nil || s.ServiceProtocol < 3) {
		request["serviceProtocol"] = 2
		challenge, _, e = c.request(ctx, "/v1/challenge", request)
	}
	if Code(e) == "invalid_request" && (s == nil || s.ServiceProtocol < 2) {
		request["serviceProtocol"] = 1
		challenge, _, e = c.request(ctx, "/v1/challenge", request)
	}
	if e != nil {
		return nil, c.now(), e
	}
	if c.Generation() != generation {
		return nil, c.now(), Error("operation_cancelled")
	}
	message := str(challenge["message"], "")
	var proof map[string]any
	if len(message) > 4096 || json.Unmarshal([]byte(message), &proof) != nil || proof["domain"] != "tokenx-device-proof-v1" || proof["purpose"] != purpose || proof["id"] != challenge["challengeId"] || obj(proof["publicKey"])["x"] != key["x"] || obj(proof["publicKey"])["y"] != key["y"] {
		return nil, c.now(), Error("invalid_service_response")
	}
	protocol := int(num(proof["serviceProtocol"]))
	if protocol != 0 && protocol != 1 && protocol != 2 && protocol != 3 && protocol != 4 || purpose == "renew" && s.ServiceProtocol > protocol {
		return nil, c.now(), Error("invalid_service_policy")
	}
	signature, e := c.device.Sign(ctx, message)
	if e != nil {
		return nil, c.now(), e
	}
	grant, started, e := c.request(ctx, "/v1/"+purpose, map[string]any{"challengeId": challenge["challengeId"], "signature": signature})
	if e != nil {
		return nil, started, e
	}
	if c.Generation() != generation {
		return nil, started, Error("operation_cancelled")
	}
	server := num(grant["serverTime"])
	if !finite(grant["serverTime"]) || str(grant["session"], "") == "" || str(grant["licenseId"], "") == "" || !finite(grant["tokenExpiresAt"]) || !finite(grant["leaseExpiresAt"]) || !finite(grant["renewAfter"]) || math.Min(num(grant["tokenExpiresAt"]), num(grant["leaseExpiresAt"])) <= server+5 {
		return nil, started, Error("invalid_service_response")
	}
	svcs, p, _, e := parseServices(grant, protocol > 0)
	if e != nil || protocol > 0 && p != protocol {
		return nil, started, Error("invalid_service_policy")
	}
	anyService := svcs["codex"] || svcs["claude"] || svcs["grok"] || svcs["antigravity"] || svcs["workbuddy"]
	if anyService && str(grant["copilotToken"], "") == "" || !anyService && grant["copilotToken"] != nil {
		return nil, started, Error("invalid_service_response")
	}
	return grant, started, nil
}
func parseServices(r map[string]any, required bool) (map[string]bool, int, int64, error) {
	s, p, version := obj(r["services"]), int(num(r["serviceProtocol"])), int64(num(r["servicesVersion"]))
	if s == nil && r["serviceProtocol"] == nil && r["servicesVersion"] == nil {
		if required {
			return nil, 0, 0, Error("invalid_service_policy")
		}
		return map[string]bool{"codex": true, "claude": false, "grok": false, "antigravity": false, "workbuddy": false}, 0, -1, nil
	}
	if (p != 1 && p != 2 && p != 3 && p != 4) || !integer(r["serviceProtocol"]) || !integer(r["servicesVersion"]) || version < 0 || len(s) != p+1 {
		return nil, 0, 0, Error("invalid_service_policy")
	}
	out := noServices()
	for _, key := range []string{"codex", "claude", "grok", "antigravity", "workbuddy"} {
		if key == "grok" && p < 2 || key == "antigravity" && p < 3 || key == "workbuddy" && p < 4 {
			continue
		}
		value, ok := s[key].(bool)
		if !ok {
			return nil, 0, 0, Error("invalid_service_policy")
		}
		out[key] = value
	}
	return out, p, version, nil
}
func (c *Client) applyServicesLocked(r map[string]any, required bool) error {
	s, p, v, e := parseServices(r, required)
	if e != nil {
		c.services = noServices()
		return e
	}
	if p < c.protocol || v < c.serviceVersion {
		return nil
	}
	if v == c.serviceVersion && v >= 0 {
		for k, value := range s {
			if k == "grok" && c.protocol < 2 || k == "antigravity" && c.protocol < 3 || k == "workbuddy" && c.protocol < 4 {
				continue
			}
			if value != c.services[k] {
				c.services = noServices()
				return Error("invalid_service_policy")
			}
		}
	}
	c.services, c.protocol, c.serviceVersion = s, p, v
	return nil
}
func (c *Client) deadline(at float64, r map[string]any, started time.Time) time.Time {
	return started.Add(time.Duration(math.Max(0, at-num(r["serverTime"])) * float64(time.Second)))
}
func (c *Client) commit(ctx context.Context, grant map[string]any, started time.Time, generation uint64) error {
	// The caller holds c.op across this transaction. Do not hold c.mu
	// through CNG/DPAPI or Keychain IPC: status and UI reads must stay live.
	c.mu.RLock()
	if generation != c.generation {
		c.mu.RUnlock()
		return Error("operation_cancelled")
	}
	same := c.session != nil && c.session.LicenseID == str(grant["licenseId"], "")
	next := &Client{options: c.options, grantPolicy: emptyPolicy()}
	prevCreditError := c.creditError
	if same {
		next.grantPolicy = c.grantPolicy
		// Changing from time to credit mode can mutate the existing usage map.
		next.usage = clone(c.usage)
	}
	c.mu.RUnlock()
	if e := next.applyServicesLocked(grant, next.protocol > 0); e != nil {
		return e
	}
	if e := next.applyResponseLocked(grant, started, "grant"); e != nil {
		return e
	}
	saved := &Session{LicenseID: str(grant["licenseId"], ""), Session: str(grant["session"], ""), ServiceURL: c.options.ServiceURL, ServiceProtocol: next.protocol}
	if e := c.device.WriteSession(ctx, saved); e != nil {
		// An undurable renewal may include changed rights or a source switch.
		// Preserve the prior session for retry, without extending its authority.
		if same {
			c.mu.Lock()
			c.authDeadline = time.Time{}
			c.renewDeadline = time.Time{}
			c.mu.Unlock()
		}
		return e
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if same && c.creditError != prevCreditError {
		// An already admitted response may have failed to persist its usage
		// while the helper was saving the grant. A renewal is not its ACK.
		next.creditError = c.creditError
	}
	if !same {
		c.run = nil
		c.nextUsage = time.Time{}
	} else if c.active && c.quota["mode"] != "time" && next.quota["mode"] == "time" {
		// An unlimited account's next heartbeat can still be minutes away.
		c.nextUsage = time.Time{}
	}
	c.grantPolicy = next.grantPolicy
	c.session = saved
	c.grant = clone(grant)
	c.authDeadline = c.deadline(math.Min(num(grant["leaseExpiresAt"]), num(grant["tokenExpiresAt"])), grant, started)
	c.renewDeadline = c.deadline(num(grant["renewAfter"]), grant, started)
	c.scope = str(grant["modelCatalogScope"], "")
	if !regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`).MatchString(c.scope) {
		sum := sha256.Sum256([]byte(str(grant["copilotToken"], "")))
		c.scope = "legacy-" + hex.EncodeToString(sum[:])
	}
	c.lastError = ""
	c.failures = 0
	c.nextRetry = time.Time{}
	if id := c.captureLocked(); id != nil {
		_ = c.queueLocked(id)
	}
	return nil
}
func (c *Client) Activate(ctx context.Context, code string) error {
	if !regexp.MustCompile(`(?i)^TX-[0-9A-F\s-]{40,}$`).MatchString(strings.TrimSpace(code)) {
		return Error("invalid_code")
	}
	if e := c.acquire(ctx); e != nil {
		return e
	}
	defer c.release()
	c.mu.Lock()
	c.generation++
	g := c.generation
	c.mu.Unlock()
	grant, started, e := c.proof(ctx, "activate", code, false, g)
	if e != nil {
		return e
	}
	return c.commit(ctx, grant, started, g)
}
func (c *Client) Restore(ctx context.Context) (bool, error) {
	if e := c.acquire(ctx); e != nil {
		return false, e
	}
	defer c.release()
	loaded, e := c.loadSessionLocal(ctx)
	if e != nil || !loaded {
		return loaded, e
	}
	e = c.renew(ctx, false)
	return e == nil, e
}

// LoadSessionLocal exposes the saved connection state without waiting for the
// network. The native window can show a restoring connection immediately;
// authorization remains false until Renew accepts a fresh signed grant.
func (c *Client) LoadSessionLocal(ctx context.Context) (bool, error) {
	if e := c.acquire(ctx); e != nil {
		return false, e
	}
	defer c.release()
	return c.loadSessionLocal(ctx)
}
func (c *Client) loadSessionLocal(ctx context.Context) (bool, error) {
	s, e := c.device.ReadSession(ctx)
	if e != nil || s == nil {
		return false, e
	}
	trusted := s.ServiceURL == c.options.ServiceURL
	for _, u := range c.options.PreviousServiceURLs {
		trusted = trusted || s.ServiceURL == u
	}
	if !trusted {
		return false, nil
	}
	if _, e = c.device.Identity(ctx, false); e != nil {
		return false, e
	}
	c.mu.Lock()
	c.clearLocked()
	c.session = s
	c.mu.Unlock()
	return true, nil
}
func (c *Client) Renew(ctx context.Context, force bool) error {
	if e := c.acquire(ctx); e != nil {
		return e
	}
	defer c.release()
	return c.renew(ctx, force)
}
func (c *Client) renew(ctx context.Context, force bool) error {
	c.mu.RLock()
	s, g, retry := c.session, c.generation, c.nextRetry
	last := c.lastError
	c.mu.RUnlock()
	if s == nil {
		return Error("not_activated")
	}
	if retry.After(c.now()) {
		if last == "" {
			last = "verification_unavailable"
		}
		return Error(last)
	}
	grant, started, e := c.proof(ctx, "renew", "", force, g)
	if e == nil {
		e = c.commit(ctx, grant, started, g)
	}
	if e != nil {
		// Cancellation belongs to one caller. A different request or the
		// periodic watcher must be able to revalidate immediately. Still act
		// on authoritative denials even if the caller has since gone away.
		if callerInterrupted(ctx, e) {
			return contextFailure(ctx)
		}
		c.fail(ctx, e, g)
	}
	return e
}
func (c *Client) fail(ctx context.Context, e error, g uint64) {
	c.mu.Lock()
	if g != c.generation {
		c.mu.Unlock()
		return
	}
	code := Code(e)
	c.lastError = code
	if code == "invalid_service_policy" {
		c.services = noServices()
	}
	if terminal[code] {
		c.clearLocked()
		c.lastError = code
		c.mu.Unlock()
		_ = c.device.DeleteSession(ctx)
		return
	}
	c.failures++
	c.nextRetry = c.now().Add(time.Duration(math.Min(60, 5*math.Pow(2, float64(min(c.failures-1, 4))))) * time.Second)
	c.mu.Unlock()
}
func (c *Client) clearLocked() {
	c.generation++
	c.session = nil
	c.grant = nil
	c.grantPolicy = emptyPolicy()
	c.scope = ""
	c.run = nil
	c.active = false
	c.nextUsage = time.Time{}
	c.nextRetry = time.Time{}
	c.lastError = ""
}
func (c *Client) Disconnect(ctx context.Context) error {
	_ = c.StopUsage(ctx)
	_ = c.FlushCredits(ctx, true)
	// Local sign-out is mandatory even when the final report timed out.
	_ = c.acquire(context.Background())
	defer c.release()
	c.mu.Lock()
	c.clearLocked()
	c.mu.Unlock()
	return c.device.DeleteSession(ctx)
}
func (c *Client) Token(ctx context.Context, service string, force bool) (string, error) {
	if e := c.acquire(ctx); e != nil {
		return "", e
	}
	defer c.release()
	c.mu.RLock()
	credits := c.isCreditsLocked()
	c.mu.RUnlock()
	if credits {
		if err := c.flush(ctx, true); err != nil {
			return "", err
		}
	}
	c.mu.RLock()
	session, allowed, auth, renew := c.session != nil, c.services[service], c.authorizedLocked(), c.renewDeadline
	needsGrant := !auth && (c.quota["mode"] != "time" || !c.hasAuthLocked())
	c.mu.RUnlock()
	if !session {
		return "", Error("not_activated")
	}
	if !allowed {
		return "", Error("service_not_enabled")
	}
	if !force {
		if err := c.refreshRunningLease(ctx); err != nil {
			return "", err
		}
	}
	if force || needsGrant || !renew.After(c.now()) {
		if e := c.renew(ctx, force); e != nil {
			if ctx.Err() != nil {
				return "", e
			}
			c.mu.RLock()
			valid := !force && c.authorizedLocked() && c.services[service] && !terminal[Code(e)]
			c.mu.RUnlock()
			if !valid {
				return "", e
			}
		} else if err := c.refreshRunningLease(ctx); err != nil {
			return "", err
		}
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !c.services[service] {
		return "", Error("service_not_enabled")
	}
	if !c.authorizedLocked() {
		return "", Error(c.reasonLocked())
	}
	return str(c.grant["copilotToken"], ""), nil
}
func (c *Client) Tick(ctx context.Context) error {
	return c.TickActive(ctx, nil)
}

// Each operation has its own time budget. A slow account renewal used to
// start the heartbeat and credit flush with an already-cancelled context.
func (c *Client) TickActive(ctx context.Context, selected func() bool) error {
	bounded, stop := context.WithTimeout(ctx, 20*time.Second)
	e := c.renewIfDue(bounded)
	stop()
	if e != nil && !c.HasSession() {
		return e
	}
	bounded, stop = context.WithTimeout(ctx, 20*time.Second)
	e = c.syncActivity(bounded, selected)
	stop()
	bounded, stop = context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	if e2 := c.FlushCredits(bounded, false); e == nil {
		e = e2
	}
	return e
}

func (c *Client) syncActivity(ctx context.Context, selected func() bool) error {
	if err := c.acquire(ctx); err != nil {
		return err
	}
	defer c.release()
	active := c.active
	if selected != nil {
		active = selected()
	}
	return c.updateActive(ctx, active)
}

func (c *Client) renewIfDue(ctx context.Context) error {
	if err := c.acquire(ctx); err != nil {
		return err
	}
	defer c.release()
	c.mu.RLock()
	due := c.session != nil && !c.nextRetry.After(c.now()) && (c.grant == nil || !c.renewDeadline.After(c.now()))
	c.mu.RUnlock()
	if !due {
		return nil
	}
	if e := c.refreshRunningLease(ctx); e != nil && (ctx.Err() != nil || !c.HasSession()) {
		return e
	}
	return c.renew(ctx, false)
}
func (c *Client) ServerNow() int64 { c.mu.RLock(); defer c.mu.RUnlock(); return c.serverNowLocked() }
func (c *Client) serverNowLocked() int64 {
	if c.serverAnchor.IsZero() {
		return c.now().Unix()
	}
	return int64(c.serverTime + c.now().Sub(c.serverAnchor).Seconds())
}
func (c *Client) Snapshot() map[string]any {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := map[string]any{"connected": c.session != nil, "verified": c.authorizedLocked(), "services": map[string]any{"codex": c.services["codex"], "claude": c.services["claude"], "grok": c.services["grok"], "antigravity": c.services["antigravity"], "workbuddy": c.services["workbuddy"]}, "servicesVersion": c.serviceVersion, "serviceProtocol": c.protocol, "usage": c.usageStatusLocked(), "quota": c.quotaStatusLocked(), "licenseExpiresAt": c.licenseExpires, "modelCatalogScope": c.scope, "authError": c.lastError, "generation": c.generation, "grant": clone(c.grant), "serviceUrl": c.options.ServiceURL}
	if c.session != nil {
		s := *c.session
		out["session"] = map[string]any{"licenseId": s.LicenseID, "session": s.Session, "serviceUrl": s.ServiceURL, "serviceProtocol": s.ServiceProtocol}
	}
	if !c.authorizedLocked() {
		out["pauseReason"] = c.reasonLocked()
	} else {
		out["pauseReason"] = nil
	}
	out["aiCreditDiagnostics"] = c.diagnosticsLocked()
	out["usageDiagnostics"] = map[string]any{"protocol": 2, "lastError": c.usageError,
		"clockSkewSeconds": c.now().Unix() - c.serverNowLocked(), "reporting": c.run != nil && c.run.Started}
	return out
}
func (c *Client) QueueDirectory() string { return filepath.Join(c.options.Home, ".tokenx", "ai-usage") }
