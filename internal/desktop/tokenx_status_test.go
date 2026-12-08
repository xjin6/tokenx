package desktop

import "testing"

func TestTokenXServicePermissionAndEffectiveActivity(t *testing.T) {
	s := map[string]any{"connected": true, "verified": true, "codexEnabled": true, "effectiveActive": true, "claudeEnabled": true, "claudeEffectiveActive": true, "services": map[string]any{"codex": true, "claude": false, "grok": false}}
	if !serviceActive(s, "codex") || serviceState(s, "claude") != "Unavailable" || serviceActive(s, "claude") {
		t.Fatal("service grants must gate selection and active state")
	}
	s["verified"] = false
	if serviceState(s, "codex") != "Verification paused" || anyServiceActive(s) {
		t.Fatal("verification loss masquerades as active")
	}
	s["quota"] = map[string]any{"mode": "credits", "remainingCredits": float64(0)}
	if serviceState(s, "codex") != "Credit limit reached" {
		t.Fatal("credit exhaustion label")
	}
	s["codexEnabled"] = false
	if serviceState(s, "codex") != "Paused" {
		t.Fatal("manual pause must retain user choice")
	}
}
func TestTokenXUsagePreservesTimeCreditExpiryAndMissingValues(t *testing.T) {
	s := map[string]any{"connected": true, "verified": true, "codexEnabled": true, "effectiveActive": true, "services": map[string]any{"codex": true}, "licenseExpiresAt": float64(1798718400), "quota": map[string]any{"mode": "time"}, "usage": map[string]any{"tracked": true, "usedSeconds": float64(3780), "limitSeconds": float64(7200), "remainingSeconds": float64(3420), "resetTime": "00:00", "lastSyncedAgoSeconds": float64(4)}}
	u := tokenxUsage(s)
	if u.Used != "01 hr 03 min" || u.Limit != "/ 02 hr" || u.Remaining != "57 min remaining" || u.Reset != "Resets 00:00 · UTC+8" || u.Expiry != "2026-12-31 20:00 · UTC+8" || u.Fraction != .525 || !u.Active {
		t.Fatalf("time view: %+v", u)
	}
	s["quota"] = map[string]any{"mode": "credits", "usedCredits": 1234.56, "creditLimit": float64(5000), "remainingCredits": 3765.44, "lastSyncedAgoSeconds": float64(4), "syncError": nil}
	u = tokenxUsage(s)
	if u.Title != "AI credits" || u.Used != "1,234.56" || u.Limit != "/ 5,000 credits" || u.Remaining != "3,765.44 remaining" || u.Reset != "" || u.Sync != "Synced just now" {
		t.Fatalf("credits view: %+v", u)
	}
	s["licenseExpiresAt"] = nil
	if tokenxUsage(s).Expiry != "No expiration" {
		t.Fatal("null expiry")
	}
	delete(s, "licenseExpiresAt")
	if tokenxUsage(s).Expiry != "—" {
		t.Fatal("missing expiry must not promise unlimited")
	}
	if usageDuration(float64(1)) != "< 1 min" || creditAmount(.005) != "< 0.01" || creditAmount(nil) != "—" {
		t.Fatal("small or missing values")
	}
}

func TestAntigravityOnlySharesUsageAndCannotEscapeTheGrantedService(t *testing.T) {
	s := map[string]any{"connected": true, "verified": true, "antigravityEnabled": true, "antigravityEffectiveActive": true, "services": map[string]any{"codex": false, "claude": false, "grok": false, "antigravity": true}, "quota": map[string]any{"mode": "credits", "usedCredits": 1234.56, "creditLimit": 5000, "remainingCredits": 3765.44, "lastSyncedAgoSeconds": 4}}
	if !anyServiceActive(s) || serviceState(s, "antigravity") != "Active" || tokenxUsage(s).Sync != "Synced just now" {
		t.Fatal("Antigravity-only license is not reflected in shared activity")
	}
	s["services"] = map[string]any{"antigravity": false}
	if anyServiceActive(s) || serviceState(s, "antigravity") != "Unavailable" {
		t.Fatal("revoked Antigravity grant remained active")
	}
}

func TestDisconnectedViewNeverAnimatesStaleServiceFlags(t *testing.T) {
	s := map[string]any{"connected": false, "verified": true, "codexEnabled": true, "effectiveActive": true, "services": map[string]any{"codex": true}}
	if anyServiceActive(s) || tokenxUsage(s).Active {
		t.Fatal("disconnected stale status drives active animation")
	}
}

func TestWorkBuddyOnlySharesUsageAndCannotEscapeTheGrantedService(t *testing.T) {
	s := map[string]any{"connected": true, "verified": true, "workbuddyEnabled": true, "workbuddyEffectiveActive": true, "services": map[string]any{"codex": false, "claude": false, "grok": false, "workbuddy": true}, "quota": map[string]any{"mode": "credits", "usedCredits": 1234.56, "creditLimit": 5000, "remainingCredits": 3765.44, "lastSyncedAgoSeconds": 4}}
	if !anyServiceActive(s) || serviceState(s, "workbuddy") != "Active" || tokenxUsage(s).Sync != "Synced just now" {
		t.Fatal("WorkBuddy-only license is not reflected in shared activity")
	}
	s["services"] = map[string]any{"workbuddy": false}
	if anyServiceActive(s) || serviceState(s, "workbuddy") != "Unavailable" {
		t.Fatal("revoked WorkBuddy grant remained active")
	}
}
