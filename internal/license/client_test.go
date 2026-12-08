package license

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryDevice struct {
	mu      sync.Mutex
	key     *ecdsa.PrivateKey
	session *Session
	created int
}

func (d *memoryDevice) Identity(_ context.Context, create bool) (map[string]any, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.key == nil {
		if !create {
			return nil, Error("device_key_missing")
		}
		d.key, _ = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		d.created++
	}
	return map[string]any{"kty": "EC", "crv": "P-256", "x": base64.RawURLEncoding.EncodeToString(d.key.X.FillBytes(make([]byte, 32))), "y": base64.RawURLEncoding.EncodeToString(d.key.Y.FillBytes(make([]byte, 32)))}, nil
}
func (d *memoryDevice) Sign(_ context.Context, m string) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.key == nil {
		return "", Error("device_key_missing")
	}
	h := sha256.Sum256([]byte(m))
	r, s, e := ecdsa.Sign(rand.Reader, d.key, h[:])
	if e != nil {
		return "", e
	}
	b := make([]byte, 64)
	r.FillBytes(b[:32])
	s.FillBytes(b[32:])
	return base64.RawURLEncoding.EncodeToString(b), nil
}
func (d *memoryDevice) ReadSession(context.Context) (*Session, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.session == nil {
		return nil, nil
	}
	s := *d.session
	return &s, nil
}
func (d *memoryDevice) WriteSession(_ context.Context, s *Session) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	v := *s
	d.session = &v
	return nil
}
func (d *memoryDevice) DeleteSession(context.Context) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.session = nil
	return nil
}

type serviceFixture struct {
	mu                 sync.Mutex
	t                  *testing.T
	now                time.Time
	mode               string
	settings, revision int
	used, limit        float64
	services           map[string]any
	serviceVersion     int
	serviceProtocol    int
	token, scope       string
	requests           []string
	challenge          map[string]string
	public             map[string]any
	sequence           map[string]int
	batches            map[string]string
	rejectRenew        string
	loseCreditACK      bool
	server             *httptest.Server
}

func fixture(t *testing.T) *serviceFixture {
	f := &serviceFixture{t: t, now: time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC), mode: "none", limit: 100, token: "temporary-copilot", scope: strings.Repeat("a", 43), serviceProtocol: 4, services: map[string]any{"codex": true, "claude": true, "grok": false, "antigravity": false, "workbuddy": false}, challenge: map[string]string{}, sequence: map[string]int{}, batches: map[string]string{}}
	f.server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.server.Close)
	return f
}
func (f *serviceFixture) clock() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.now }
func (f *serviceFixture) snapshot() map[string]any {
	now := float64(f.now.Unix())
	day := float64(f.now.Unix() / 86400 * 86400)
	mode := f.mode
	q := map[string]any{"mode": mode, "scope": map[string]string{"none": "none", "time": "daily", "credits": "lifetime"}[mode], "settingsVersion": f.settings, "revision": f.revision, "usedCredits": f.used, "creditLimit": nil, "remainingCredits": nil, "unpricedRequests": 0, "incompleteRequests": 0, "validUntil": now + 60, "exhausted": false, "accountingBlocked": false, "periodStart": day, "periodEnd": day + 86400, "nextResetAt": day + 86400, "resetTime": "00:00", "pendingResetTime": nil}
	u := map[string]any{"tracked": true, "usedSeconds": 0, "totalSeconds": 0, "limitSeconds": nil, "remainingSeconds": nil, "periodStart": day, "periodEnd": day + 86400, "nextResetAt": day + 86400, "resetTime": "00:00", "quotaExhausted": false, "active": true}
	if mode == "credits" {
		q["creditLimit"] = f.limit
		q["remainingCredits"] = max(0, f.limit-f.used)
		q["exhausted"] = f.used >= f.limit
		for _, k := range []string{"periodStart", "periodEnd", "nextResetAt", "resetTime", "pendingResetTime"} {
			q[k] = nil
		}
	}
	if mode == "time" {
		u["limitSeconds"] = 120
		u["remainingSeconds"] = 120
	}
	services := clone(f.services)
	if f.serviceProtocol < 4 {
		delete(services, "workbuddy")
	}
	if f.serviceProtocol < 3 {
		delete(services, "antigravity")
	}
	if f.serviceProtocol < 2 {
		delete(services, "grok")
	}
	return map[string]any{"ok": true, "serverTime": now, "quota": q, "usage": u, "usageLeaseExpiresAt": now + 60, "reportAfter": 50, "serviceProtocol": f.serviceProtocol, "servicesVersion": f.serviceVersion, "services": services, "licenseExpiresAt": now + 86400}
}
func (f *serviceFixture) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, r.URL.Path)
	var b map[string]any
	data, _ := io.ReadAll(io.LimitReader(r.Body, 70000))
	if json.Unmarshal(data, &b) != nil {
		w.WriteHeader(400)
		return
	}
	out := f.snapshot()
	w.Header().Set("Content-Type", "application/json")
	reject := func(code string, status int) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": code, "services": out["services"], "servicesVersion": f.serviceVersion, "serviceProtocol": f.serviceProtocol})
	}
	switch r.URL.Path {
	case "/v1/challenge":
		if num(b["serviceProtocol"]) > float64(f.serviceProtocol) {
			reject("invalid_request", 400)
			return
		}
		if num(b["usageProtocol"]) != 2 || num(b["creditQuotaProtocol"]) != 2 || num(b["serviceProtocol"]) != float64(f.serviceProtocol) {
			f.t.Errorf("wrong negotiation: %v", b)
		}
		if b["purpose"] == "renew" && f.rejectRenew != "" {
			reject(f.rejectRenew, 403)
			return
		}
		f.public = obj(b["publicKey"])
		id := uuid()
		proof := map[string]any{"domain": "tokenx-device-proof-v1", "purpose": b["purpose"], "id": id, "publicKey": f.public, "serviceProtocol": f.serviceProtocol}
		p, _ := json.Marshal(proof)
		f.challenge[id] = string(p)
		_ = json.NewEncoder(w).Encode(map[string]any{"challengeId": id, "message": string(p)})
		return
	case "/v1/activate", "/v1/renew":
		m := f.challenge[str(b["challengeId"], "")]
		if !f.verify(m, str(b["signature"], "")) {
			reject("invalid_device_proof", 401)
			return
		}
		delete(f.challenge, str(b["challengeId"], ""))
		claims, _ := json.Marshal(map[string]any{"id": "license-1", "device": strings.Repeat("d", 43)})
		out["session"] = base64.RawURLEncoding.EncodeToString(claims) + ".signed"
		out["licenseId"] = "license-1"
		out["copilotToken"] = f.token
		out["usageProtocol"] = 2
		out["usageReporting"] = true
		out["creditQuotaProtocol"] = 2
		out["aiCreditsReporting"] = 1
		out["imageUsageReporting"] = 1
		out["modelCatalogScope"] = f.scope
		out["tokenExpiresAt"] = f.now.Unix() + 1800
		out["leaseExpiresAt"] = f.now.Unix() + 1200
		out["renewAfter"] = f.now.Unix() + 600
	case "/v1/usage", "/v1/credits":
		m := str(b["message"], "")
		if !f.verify(m, str(b["signature"], "")) {
			reject("invalid_device_proof", 401)
			return
		}
		var report map[string]any
		_ = json.Unmarshal([]byte(m), &report)
		if r.URL.Path == "/v1/usage" {
			if report["domain"] != "tokenx-usage-v2" {
				f.t.Error("wrong usage domain")
			}
			if service, ok := report["service"]; ok && f.services[str(service, "")] != true {
				reject("service_not_enabled", 403)
				return
			}
			id := str(report["runId"], "")
			n := int(num(report["sequence"]))
			if n <= f.sequence[id] {
				out["duplicate"] = true
			} else {
				f.sequence[id] = n
			}
			if report["event"] == "stop" {
				obj(out["usage"])["active"] = false
			}
		}
		if r.URL.Path == "/v1/credits" {
			if report["domain"] != "tokenx-ai-credits-v1" {
				f.t.Error("wrong credits domain")
			}
			id := str(report["batchId"], "")
			records, _ := json.Marshal(report["records"])
			if original, ok := f.batches[id]; ok {
				if original != string(records) {
					reject("credit_batch_conflict", 409)
					return
				}
				out["duplicate"] = true
			} else {
				f.batches[id] = string(records)
				f.used += 10
				f.revision++
			}
			out = f.snapshot()
			out["batchId"] = id
			if f.loseCreditACK {
				f.loseCreditACK = false
				w.WriteHeader(503)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": "verification_unavailable"})
				return
			}
		}
	default:
		f.t.Errorf("unexpected route %s", r.URL.Path)
		w.WriteHeader(404)
		return
	}
	_ = json.NewEncoder(w).Encode(out)
}
func (f *serviceFixture) verify(message, sig string) bool {
	if message == "" {
		return false
	}
	x, e := base64.RawURLEncoding.DecodeString(str(f.public["x"], ""))
	if e != nil {
		return false
	}
	y, e := base64.RawURLEncoding.DecodeString(str(f.public["y"], ""))
	if e != nil {
		return false
	}
	b, e := base64.RawURLEncoding.DecodeString(sig)
	if e != nil || len(b) != 64 {
		return false
	}
	sum := sha256.Sum256([]byte(message))
	return ecdsa.Verify(&ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(x), Y: new(big.Int).SetBytes(y)}, sum[:], new(big.Int).SetBytes(b[:32]), new(big.Int).SetBytes(b[32:]))
}
func (f *serviceFixture) client(t *testing.T, d Device, home string) *Client {
	c, e := New(Options{ServiceURL: f.server.URL, HTTPClient: f.server.Client(), Device: d, Clock: f.clock, Home: home, Wait: func(context.Context, time.Duration) error { return nil }})
	if e != nil {
		t.Fatal(e)
	}
	return c
}
func activate(t *testing.T, c *Client) {
	t.Helper()
	if e := c.Activate(context.Background(), "TX-"+strings.Repeat("A", 40)); e != nil {
		t.Fatal(e)
	}
}

func TestActivationProtocolDeviceRestoreAndScope(t *testing.T) {
	f := fixture(t)
	d := &memoryDevice{}
	home := t.TempDir()
	c := f.client(t, d, home)
	activate(t, c)
	if services, ok := c.Snapshot()["services"].(map[string]any); !ok || services["claude"] != true {
		t.Fatal("native desktop service snapshot shape", c.Snapshot()["services"])
	}
	if !c.Authorized() || !c.Allows("codex") || !c.Allows("claude") || c.Allows("grok") {
		t.Fatal(c.Snapshot())
	}
	if e := c.BeforeInference(context.Background(), "gpt-6.2-astra", "codex"); e != nil {
		t.Fatal(e)
	}
	if token, e := c.Token(context.Background(), "codex", false); e != nil || token != "temporary-copilot" {
		t.Fatal(token, e)
	}
	if d.created != 1 {
		t.Fatal("wrong key count")
	}
	fresh := f.client(t, d, home)
	if ok, e := fresh.Restore(context.Background()); e != nil || !ok {
		t.Fatal(ok, e)
	}
	if d.created != 1 {
		t.Fatal("restore recreated device")
	}
	f.mu.Lock()
	f.scope = strings.Repeat("b", 43)
	f.mu.Unlock()
	if e := fresh.Renew(context.Background(), true); e != nil {
		t.Fatal(e)
	}
	if fresh.Scope() != strings.Repeat("b", 43) {
		t.Fatal("stale scope")
	}
	data, e := os.ReadFile(filepath.Join(home, ".tokenx", "session.json"))
	if e == nil && strings.Contains(string(data), "temporary-copilot") {
		t.Fatal("bearer persisted")
	}
}

func TestAntigravityGrantRequiresProtocolThreeAndPreservesLegacyFallback(t *testing.T) {
	for _, protocol := range []int{1, 2, 3} {
		t.Run(string(rune('0'+protocol)), func(t *testing.T) {
			f := fixture(t)
			f.serviceProtocol = protocol
			f.services["antigravity"] = true
			d := &memoryDevice{}
			c := f.client(t, d, t.TempDir())
			activate(t, c)
			if c.Allows("antigravity") != (protocol == 3) {
				t.Fatal(c.Snapshot())
			}
			if num(c.Snapshot()["serviceProtocol"]) != float64(protocol) {
				t.Fatal(c.Snapshot())
			}
			if protocol < 3 {
				if e := c.BeforeInference(context.Background(), "gemini-4-neon", "antigravity"); Code(e) != "service_not_enabled" {
					t.Fatal(e)
				}
				f.mu.Lock()
				f.serviceProtocol = 3
				f.mu.Unlock()
				if e := c.Renew(context.Background(), true); e != nil {
					t.Fatal(e)
				}
			}
			if !c.Allows("antigravity") {
				t.Fatal("v3 upgrade did not learn independent grant")
			}
			if e := c.BeforeInference(context.Background(), "gemini-4-neon", "antigravity"); e != nil {
				t.Fatal(e)
			}
			f.mu.Lock()
			f.services["antigravity"] = false
			f.serviceVersion++
			f.mu.Unlock()
			if e := c.BeforeInference(context.Background(), "gemini-4-neon", "antigravity"); Code(e) != "service_not_enabled" {
				t.Fatal(e)
			}
			if c.Allows("antigravity") || !c.Allows("codex") {
				t.Fatal(c.Snapshot())
			}
		})
	}
}

func TestSavedProtocolThreeDoesNotDowngradeToOldServer(t *testing.T) {
	f := fixture(t)
	f.serviceProtocol = 3
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	f.mu.Lock()
	f.serviceProtocol = 2
	before := len(f.requests)
	f.mu.Unlock()
	if e := c.Renew(context.Background(), true); Code(e) != "invalid_request" {
		t.Fatal(e)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests)-before != 2 {
		t.Fatal("saved v3 policy silently downgraded", f.requests[before:])
	}
}

func TestProtocolThreeRejectsMissingOrAmbiguousAntigravityGrants(t *testing.T) {
	for _, services := range []map[string]any{
		{"codex": true, "claude": false, "grok": false},
		{"codex": true, "claude": false, "grok": false, "antigravity": "true"},
		{"codex": true, "claude": false, "grok": false, "antigravity": true, "other": true},
	} {
		if _, _, _, e := parseServices(map[string]any{"serviceProtocol": 3, "servicesVersion": 0, "services": services}, true); Code(e) != "invalid_service_policy" {
			t.Fatal(e, services)
		}
	}
}

func TestWorkBuddyGrantRequiresProtocolFourAndPreservesLegacyFallback(t *testing.T) {
	for _, protocol := range []int{1, 2, 3, 4} {
		t.Run(string(rune('0'+protocol)), func(t *testing.T) {
			f := fixture(t)
			f.serviceProtocol = protocol
			f.services["workbuddy"] = true
			c := f.client(t, &memoryDevice{}, t.TempDir())
			activate(t, c)
			if c.Allows("workbuddy") != (protocol == 4) || num(c.Snapshot()["serviceProtocol"]) != float64(protocol) {
				t.Fatal(c.Snapshot())
			}
			if protocol < 4 {
				if e := c.BeforeInference(context.Background(), "gpt-6-astra", "workbuddy"); Code(e) != "service_not_enabled" {
					t.Fatal(e)
				}
				f.mu.Lock()
				f.serviceProtocol = 4
				f.mu.Unlock()
				if e := c.Renew(context.Background(), true); e != nil {
					t.Fatal(e)
				}
			}
			if !c.Allows("workbuddy") {
				t.Fatal("v4 upgrade did not learn independent WorkBuddy grant")
			}
			if e := c.BeforeInference(context.Background(), "gpt-6-astra", "workbuddy"); e != nil {
				t.Fatal(e)
			}
			f.mu.Lock()
			f.services["workbuddy"] = false
			f.serviceVersion++
			f.mu.Unlock()
			if e := c.BeforeInference(context.Background(), "gpt-6-astra", "workbuddy"); Code(e) != "service_not_enabled" {
				t.Fatal(e)
			}
			if c.Allows("workbuddy") || !c.Allows("codex") {
				t.Fatal(c.Snapshot())
			}
		})
	}
}

func TestSavedProtocolFourNeverDowngradesOrLosesItsWorkBuddyGrant(t *testing.T) {
	for _, protocol := range []int{1, 2, 3} {
		t.Run(string(rune('0'+protocol)), func(t *testing.T) {
			f := fixture(t)
			f.services["workbuddy"] = true
			d := &memoryDevice{}
			home := t.TempDir()
			c := f.client(t, d, home)
			activate(t, c)
			// Reload the persisted v4 identity, not merely in-memory policy.
			c = f.client(t, d, home)
			if loaded, e := c.LoadSessionLocal(context.Background()); e != nil || !loaded {
				t.Fatal(loaded, e)
			}
			f.mu.Lock()
			f.serviceProtocol = protocol
			before := len(f.requests)
			f.mu.Unlock()
			if e := c.Renew(context.Background(), true); Code(e) != "invalid_request" {
				t.Fatal(e)
			}
			snapshot := c.Snapshot()
			f.mu.Lock()
			defer f.mu.Unlock()
			if len(f.requests)-before != 1 || num(obj(snapshot["session"])["serviceProtocol"]) != 4 {
				t.Fatal("saved v4 policy silently downgraded", f.requests[before:], snapshot)
			}
		})
	}
}

func TestProtocolFourRejectsMissingOrAmbiguousWorkBuddyGrants(t *testing.T) {
	for _, services := range []map[string]any{
		{"codex": true, "claude": false, "grok": false, "antigravity": false},
		{"codex": true, "claude": false, "grok": false, "antigravity": false, "workbuddy": "true"},
		{"codex": true, "claude": false, "grok": false, "antigravity": false, "other": true},
		{"codex": true, "claude": false, "grok": false, "antigravity": false, "workbuddy": true, "other": true},
	} {
		if _, _, _, e := parseServices(map[string]any{"serviceProtocol": 4, "servicesVersion": 0, "services": services}, true); Code(e) != "invalid_service_policy" {
			t.Fatal(e, services)
		}
	}
}

func TestWorkBuddyOnlyGrantAuthorizesWithoutOtherServices(t *testing.T) {
	f := fixture(t)
	f.services = map[string]any{"codex": false, "claude": false, "grok": false, "antigravity": false, "workbuddy": true}
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	if !c.Authorized() || !c.Allows("workbuddy") || c.Allows("codex") || c.Allows("antigravity") {
		t.Fatal(c.Snapshot())
	}
	if e := c.BeforeInference(context.Background(), "gpt-6-astra", "workbuddy"); e != nil {
		t.Fatal(e)
	}
}

func TestTimeLeaseUsesMonotonicSnapshotAndStops(t *testing.T) {
	f := fixture(t)
	f.mode = "time"
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	if c.Authorized() {
		t.Fatal("grant must not start counting")
	}
	if e := c.UpdateActive(context.Background(), true); e != nil {
		t.Fatal(e)
	}
	if !c.Authorized() {
		t.Fatal(c.Snapshot())
	}
	f.mu.Lock()
	f.now = f.now.Add(20 * time.Second)
	f.mu.Unlock()
	u := obj(c.Snapshot()["usage"])
	if num(u["usedSeconds"]) != 20 {
		t.Fatal(u)
	}
	if e := c.StopUsage(context.Background()); e != nil {
		t.Fatal(e)
	}
	if c.Authorized() {
		t.Fatal("pause retained lease")
	}
	f.mu.Lock()
	f.now = f.now.Add(100 * time.Second)
	f.mu.Unlock()
	if obj(c.Snapshot()["usage"])["active"] == true {
		t.Fatal("stop resumed")
	}
}
func TestCreditQueueReplayUsesExactBatchAndNeverSavesSession(t *testing.T) {
	f := fixture(t)
	f.mode = "credits"
	d := &memoryDevice{}
	home := t.TempDir()
	c := f.client(t, d, home)
	activate(t, c)
	f.mu.Lock()
	f.loseCreditACK = true
	f.mu.Unlock()
	r := UsageRecord{Model: "gpt-6.2-astra", InputTokens: Count(100), OutputTokens: Count(10), CachedInputTokens: Count(0), CacheWriteTokens: Count(0), CompletedAt: c.ServerNow()}
	id := c.Capture()
	if e := c.RecordFor(context.Background(), id, r); Code(e) != "verification_unavailable" {
		t.Fatal(e)
	}
	if c.Authorized() {
		t.Fatal("unacknowledged credits permitted")
	}
	file := filepath.Join(c.QueueDirectory(), queueKey(id)+".json")
	b, e := os.ReadFile(file)
	if e != nil {
		t.Fatal(e)
	}
	if strings.Contains(string(b), ".signed") || strings.Contains(string(b), "temporary-copilot") {
		t.Fatal("credentials in queue")
	}
	next := f.client(t, d, home)
	if _, e = next.Restore(context.Background()); e != nil {
		t.Fatal(e)
	}
	if next.Authorized() {
		t.Fatal("restart ignored queue")
	}
	if e = next.BeforeInference(context.Background(), "gpt-6.2-astra", "codex"); e != nil {
		t.Fatal(e)
	}
	f.mu.Lock()
	n := len(f.batches)
	used := f.used
	f.mu.Unlock()
	if n != 1 || used != 10 {
		t.Fatal(n, used)
	}
	if num(obj(next.Snapshot()["quota"])["usedCredits"]) != 10 {
		t.Fatal(next.Snapshot())
	}
}
func TestRevocationAndServiceDenial(t *testing.T) {
	f := fixture(t)
	d := &memoryDevice{}
	c := f.client(t, d, t.TempDir())
	activate(t, c)
	f.mu.Lock()
	f.services["claude"] = false
	f.serviceVersion++
	f.mu.Unlock()
	if e := c.BeforeInference(context.Background(), "claude-sonnet-5.5", "claude"); Code(e) != "service_not_enabled" {
		t.Fatal(e)
	}
	if c.Allows("claude") {
		t.Fatal("permission still enabled")
	}
	f.mu.Lock()
	f.rejectRenew = "license_disabled"
	f.mu.Unlock()
	if e := c.Renew(context.Background(), true); Code(e) != "license_disabled" {
		t.Fatal(e)
	}
	if c.HasSession() || c.Authorized() {
		t.Fatal("revoked session survived")
	}
	s, _ := d.ReadSession(context.Background())
	if s != nil {
		t.Fatal("revoked session persisted")
	}
}
func TestSignedReportsCarryNoClientClockAndThrottle(t *testing.T) {
	f := fixture(t)
	c := f.client(t, &memoryDevice{}, t.TempDir())
	activate(t, c)
	if e := c.UpdateActive(context.Background(), true); e != nil {
		t.Fatal(e)
	}
	if e := c.UpdateActive(context.Background(), true); e != nil {
		t.Fatal(e)
	}
	f.mu.Lock()
	count := 0
	for _, path := range f.requests {
		if path == "/v1/usage" {
			count++
		}
	}
	f.mu.Unlock()
	if count != 1 {
		t.Fatal("heartbeat not throttled", count)
	}
}
func TestUntrustedRestoreDoesNotSendSession(t *testing.T) {
	f := fixture(t)
	d := &memoryDevice{session: &Session{LicenseID: "x", Session: "private", ServiceURL: "https://untrusted.invalid"}}
	c := f.client(t, d, t.TempDir())
	if ok, e := c.Restore(context.Background()); e != nil || ok {
		t.Fatal(ok, e)
	}
	if len(f.requests) != 0 {
		t.Fatal("leaked old session")
	}
}
func TestCorruptQueueFailClosed(t *testing.T) {
	f := fixture(t)
	f.mode = "credits"
	d := &memoryDevice{}
	home := t.TempDir()
	c := f.client(t, d, home)
	activate(t, c)
	id := c.Capture()
	if e := os.MkdirAll(c.QueueDirectory(), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(filepath.Join(c.QueueDirectory(), queueKey(id)+".json"), []byte("{broken"), 0600); e != nil {
		t.Fatal(e)
	}
	next := f.client(t, d, home)
	if _, e := next.Restore(context.Background()); e != nil {
		t.Fatal(e)
	}
	if next.Authorized() {
		t.Fatal("corrupt queue allowed")
	}
	if e := next.BeforeInference(context.Background(), "gpt-6.2-astra", "codex"); e == nil {
		t.Fatal("corrupt queue permitted preflight")
	}
}

func TestObserverResponsesMessagesAndBoundedRecovery(t *testing.T) {
	cases := []struct {
		name, wire    string
		input, output int64
	}{
		{"responses", "data: {\"type\":\"response.completed\",\"response\":{\"model\":\"gpt-6.2-astra\",\"usage\":{\"input_tokens\":100,\"output_tokens\":20}}}\n\n", 100, 20},
		{"messages", "data: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-opus-5.5\",\"usage\":{\"input_tokens\":10,\"cache_read_input_tokens\":80,\"cache_creation_input_tokens\":5}}}\n\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":30}}\n\n", 95, 30},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			var records []UsageRecord
			o := NewUsageObserver("gpt-6.2-astra", "text/event-stream", "", func() int64 { return 100 }, func(r UsageRecord) { records = append(records, r) })
			for _, b := range []byte(tt.wire) {
				_, _ = o.Write([]byte{b})
			}
			o.Finish()
			o.Finish()
			if len(records) != 1 || records[0].InputTokens == nil || *records[0].InputTokens != tt.input || records[0].OutputTokens == nil || *records[0].OutputTokens != tt.output {
				t.Fatal(records)
			}
		})
	}
	var got UsageRecord
	o := NewUsageObserver("gpt-6.2-astra", "text/event-stream", "", nil, func(r UsageRecord) { got = r })
	_, _ = o.Write([]byte(strings.Repeat("x", MaxEventBytes+100) + "\n\n" + cases[0].wire))
	o.Finish()
	if got.InputTokens == nil || *got.InputTokens != 100 {
		t.Fatal(got)
	}
}
func TestQuotaValidationAndOrdering(t *testing.T) {
	f := fixture(t)
	f.mode = "credits"
	q := obj(f.snapshot()["quota"])
	if !validQuota(q, float64(f.now.Unix())) {
		t.Fatal(q)
	}
	q["remainingCredits"] = 101
	if validQuota(q, float64(f.now.Unix())) {
		t.Fatal("accepted invalid quota")
	}
	old := map[string]any{"mode": "credits", "scope": "lifetime", "settingsVersion": 1, "revision": 4}
	newer := map[string]any{"mode": "credits", "scope": "lifetime", "settingsVersion": 1, "revision": 5}
	if olderQuota(newer, old) || !olderQuota(old, newer) {
		t.Fatal("wrong revision order")
	}
}

func TestUnmodifiedWorkerAcceptsNativeProtocol(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node reference runner unavailable")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", "testdata/worker-fixture.mjs")
	stdout, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	command.Stderr = os.Stderr
	if err = command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = command.Process.Kill(); _ = command.Wait() })
	scanner := bufio.NewScanner(stdout)
	if !scanner.Scan() {
		t.Fatal("Worker fixture did not start")
	}
	var endpoint struct{ URL, Code, ID string }
	if err = json.Unmarshal(scanner.Bytes(), &endpoint); err != nil {
		t.Fatal(err)
	}
	d := &memoryDevice{}
	home := t.TempDir()
	c, err := New(Options{ServiceURL: endpoint.URL, HTTPClient: &http.Client{Timeout: 5 * time.Second}, Device: d, Home: home})
	if err != nil {
		t.Fatal(err)
	}
	if err = c.Activate(ctx, endpoint.Code); err != nil {
		t.Fatal("actual Worker activation:", err)
	}
	if !c.Authorized() || !c.Allows("codex") {
		t.Fatal(c.Snapshot())
	}
	identity := c.Capture()
	messageBytes, _ := json.Marshal(map[string]any{"domain": "tokenx-client-inbox-v1", "session": identity.Session, "action": "list", "sentAt": c.ServerNow(), "requestId": uuid(), "before": nil})
	signature, err := c.Sign(ctx, string(messageBytes))
	if err != nil {
		t.Fatal(err)
	}
	inbox, err := c.Request(ctx, "/v1/inbox", map[string]any{"message": string(messageBytes), "signature": signature})
	if err != nil || inbox["licenseId"] != identity.LicenseID || num(inbox["unreadCount"]) != 0 {
		t.Fatal("actual Worker inbox list (no ok field):", inbox, err)
	}
	if err = c.UpdateActive(ctx, true); err != nil {
		t.Fatal("actual Worker start:", err)
	}
	if err = c.BeforeInference(ctx, "gpt-6-astra", "codex"); err != nil {
		t.Fatal("actual Worker preflight:", err)
	}
	record := UsageRecord{Model: "gpt-6-astra", InputTokens: Count(100000), OutputTokens: Count(10000), CachedInputTokens: Count(0), CacheWriteTokens: Count(0), CompletedAt: c.ServerNow()}
	if err = c.RecordUsage(ctx, record); err != nil {
		t.Fatal("actual Worker accounting:", err)
	}
	q := obj(c.Snapshot()["quota"])
	if num(q["usedCredits"]) != 150 || num(q["remainingCredits"]) != 850 {
		t.Fatal(q)
	}
	if err = c.StopUsage(ctx); err != nil {
		t.Fatal("actual Worker stop:", err)
	}
	// Simulate a v2 JavaScript process that exited after the server accepted a
	// batch but before receiving its ACK. Native startup must reuse its UUID.
	priorResponse, err := http.Get(endpoint.URL + "/__state")
	if err != nil {
		t.Fatal(err)
	}
	var prior map[string]any
	if err = json.NewDecoder(priorResponse.Body).Decode(&prior); err != nil {
		t.Fatal(err)
	}
	priorResponse.Body.Close()
	batchID := obj(prior["batchIds"].([]any)[0])["batch_id"]
	recordMap := map[string]any{"completedAt": record.CompletedAt, "cacheWriteTokens": 0, "cachedInputTokens": 0, "outputTokens": 10000, "inputTokens": 100000, "model": "gpt-6-astra"}
	legacyQueue, _ := json.Marshal(map[string]any{"version": 1, "licenseId": identity.LicenseID, "deviceHash": identity.DeviceHash, "active": []any{}, "batches": []any{map[string]any{"batchId": batchID, "records": []any{recordMap}}}, "droppedRequests": 0, "coverageGapAt": nil, "updatedAt": c.ServerNow()})
	if err = os.WriteFile(filepath.Join(c.QueueDirectory(), queueKey(identity)+".json"), legacyQueue, 0600); err != nil {
		t.Fatal(err)
	}
	fresh, err := New(Options{ServiceURL: endpoint.URL, HTTPClient: &http.Client{Timeout: 5 * time.Second}, Device: d, Home: home})
	if err != nil {
		t.Fatal(err)
	}
	// The unchanged server throttles proofs per device for three seconds.
	time.Sleep(3100 * time.Millisecond)
	if ok, err := fresh.Restore(ctx); err != nil || !ok {
		t.Fatal("actual Worker restore:", ok, err)
	}
	if num(obj(fresh.Snapshot()["quota"])["usedCredits"]) != 150 {
		t.Fatal("restore lost total")
	}
	if fresh.Authorized() {
		t.Fatal("legacy pending queue was ignored")
	}
	if _, err = fresh.Token(ctx, "codex", false); err != nil {
		t.Fatal("legacy queue resume:", err)
	}
	if num(obj(fresh.Snapshot()["quota"])["usedCredits"]) != 150 {
		t.Fatal("legacy replay double charged")
	}
	response, err := http.Get(endpoint.URL + "/__state")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var state map[string]any
	if err = json.NewDecoder(response.Body).Decode(&state); err != nil {
		t.Fatal(err)
	}
	if num(state["devices"]) != 1 || num(state["batches"]) != 1 || d.created != 1 {
		t.Fatal("identity/batch mismatch", state, d.created)
	}
}
