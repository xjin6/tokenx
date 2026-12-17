package bridge

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

func TestTimeLeaseAdmissionDoesNotCancelItsOwnHeartbeat(t *testing.T) {
	t.Run("successful response", func(t *testing.T) { exerciseSlowTimeAdmission(t, false) })
	t.Run("expiration during stream", func(t *testing.T) { exerciseSlowTimeAdmission(t, true) })
}

func exerciseSlowTimeAdmission(t *testing.T, expireInFlight bool) {
	var shift atomic.Int64
	var delay atomic.Bool
	var upstream atomic.Int32
	var f *historyLicenseFixture
	f = historyFixtureWithOptions(t, func(r *http.Request) (*http.Response, error) {
		upstream.Add(1)
		if !f.client.Authorized() || f.preflights.Load() != 1 {
			t.Error("sent without a valid lease or signed model check")
		}
		if !expireInFlight {
			return historySuccess(), nil
		}
		// Once admitted, the same time lease must still stop a long running stream.
		shift.Add(int64(65 * time.Second))
		select {
		case <-r.Context().Done():
			return nil, r.Context().Err()
		case <-time.After(2 * time.Second):
			t.Error("in-flight stream not stopped at lease expiry")
			return historySuccess(), nil
		}
	}, func(o *license.Options) {
		o.Clock = func() time.Time { return time.Now().Add(time.Duration(shift.Load())) }
		original := o.HTTPClient.Transport
		o.HTTPClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if delay.Swap(false) {
				select {
				case <-time.After(500 * time.Millisecond):
				case <-r.Context().Done():
					return nil, r.Context().Err()
				}
			}
			return original.RoundTrip(r)
		})
	})
	f.admin(t, "/admin/api/licenses", object{"action": "set-daily-limit", "id": f.licenseID, "quotaMode": "time", "dailyLimit": 120})
	if err := f.client.UpdateActive(f.ctx, true); err != nil || !f.client.Authorized() {
		t.Fatal("start time lease", err)
	}
	shift.Store(int64(65 * time.Second))
	if f.client.Authorized() {
		t.Fatal("expected an expired local timer")
	}
	delay.Store(true)
	r := httptest.NewRequest("POST", "/v1/responses", bytes.NewReader(licensedHistoryPayload())).WithContext(f.ctx)
	w := httptest.NewRecorder()
	f.app.licensedHandler("codex", f.app.codex).ServeHTTP(w, r)
	want := http.StatusOK
	if expireInFlight {
		want = http.StatusServiceUnavailable
	}
	if upstream.Load() != 1 || w.Code != want || bytes.Contains(w.Body.Bytes(), []byte("operation_cancelled")) {
		t.Fatalf("upstream calls %d, response %d %s", upstream.Load(), w.Code, w.Body.String())
	}
	if f.ctx.Err() != nil || !f.client.HasSession() {
		t.Fatal("caller or account was lost")
	}
	if expireInFlight {
		rows := f.app.diagnostics.Snapshot()["records"].([]object)
		if len(rows) == 0 || rows[len(rows)-1]["stage"] != "after_admission" || rows[len(rows)-1]["reason"] != "verification_unavailable" {
			t.Fatal("missing time lease diagnostic")
		}
	}
}

func TestAdmissionFailureDiagnosticNeverStoresUntrustedText(t *testing.T) {
	row := cleanProxyEvent(object{"kind": "license_error", "stage": "preflight", "path": "/v1/responses?private",
		"reason": "private upstream text", "prompt": "private body", "session": "private session"}, "test", time.Now())
	if row["reason"] != "other" || row["stage"] != "preflight" || row["upstreamHost"] != nil || bytes.Contains(jsonBytes(row), []byte("private")) {
		t.Fatal("diagnostic must use only allowlisted labels")
	}
}

func TestLicensedPermissionRevocationStillCancelsPreflight(t *testing.T) {
	f := newHistoryLicenseFixture(t, func(r *http.Request) (*http.Response, error) {
		t.Error("unexpected upstream")
		return historySuccess(), nil
	})
	h := f.app.licensedHandler("codex", func(w http.ResponseWriter, r *http.Request) {
		f.admin(t, "/admin/api/licenses", object{"action": "set-services", "id": f.licenseID, "services": object{"codex": false, "claude": true, "grok": false, "antigravity": false}, "expectedServicesVersion": 0})
		if err := f.client.BeforeInference(f.ctx, "gpt-6-astra", "codex"); license.Code(err) != "service_not_enabled" {
			t.Fatal(err)
		}
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
			t.Fatal("revoked service remained active during admission")
		}
	})
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/v1/responses", nil).WithContext(f.ctx))
}
