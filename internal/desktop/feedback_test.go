package desktop

import (
	"testing"
	"time"
)

func TestCopyFeedbackExpiresAtTwoSeconds(t *testing.T) {
	now := time.Unix(1000, 0)
	until := now.Add(copyFeedbackDuration)
	for _, tc := range []struct {
		delta  time.Duration
		label  string
		active bool
	}{{0, "Copied!", true}, {1999 * time.Millisecond, "Copied!", true}, {2 * time.Second, "Copy", false}, {3 * time.Second, "Copy", false}} {
		label, active := copyButtonFeedback(until, now.Add(tc.delta))
		if label != tc.label || active != tc.active {
			t.Fatalf("feedback at %v: %q/%t", tc.delta, label, active)
		}
	}
	if label, active := copyButtonFeedback(time.Time{}, now); label != "Copy" || active {
		t.Fatal("fresh device page must not claim a copy")
	}
}
func TestReturningToSystemThemeRestoresAutomaticAppearance(t *testing.T) {
	for _, tc := range []struct {
		saved      string
		systemDark bool
		want       string
	}{{"", true, "light"}, {"system", true, "light"}, {"light", true, "system"}, {"dark", true, "light"}, {"", false, "dark"}, {"system", false, "dark"}, {"dark", false, "system"}, {"light", false, "dark"}} {
		if got := nextAppearance(tc.saved, tc.systemDark); got != tc.want {
			t.Fatalf("%+v produced %q", tc, got)
		}
	}
}

func TestProviderStatusOverridesSavedIntent(t *testing.T) {
	for _, tc := range []struct {
		phase, reason, label string
		active               bool
	}{
		{"preparing", "", "Preparing… · Cancel", false},
		{"paused", "", "Paused", false},
		{"active", "", "Active", true},
		{"failed", "catalog_unavailable", "Catalog failed · Retry", false},
		{"failed", "configuration_failed", "Config failed · Retry", false},
		{"failed", "storage_failed", "Save failed · Retry", false},
		{"failed", "custom_models_unavailable", "Models unavailable", false},
		{"failed", "model_format", "Check models.json", false},
		{"failed", "install_pending", "Check install · Retry", false},
		{"failed", "not_installed", "App not found · Retry", false},
		{"failed", "unknown", "Enable failed · Retry", false},
		{"needs_restart", "restart_required", "Restart required", true},
		{"pending_restore", "restore_conflict", "Restore pending · Retry", false},
	} {
		status := map[string]any{"workbuddyEnabled": !tc.active, "providers": map[string]any{"workbuddy": map[string]any{
			"requested": true, "phase": tc.phase, "reason": tc.reason, "revision": float64(5),
		}}}
		state := provider(status, "workbuddyEnabled")
		if label, _ := state.label(); state.active() != tc.active || label != tc.label {
			t.Errorf("%+v: %v %q", tc, state.active(), label)
		}
	}
}

func TestProviderFailureDetailUsesOnlyBundledMessages(t *testing.T) {
	status := map[string]any{"providers": map[string]any{"codex": map[string]any{
		"phase": "failed", "reason": "configuration_failed", "detail": "catalog_write",
	}}}
	state := provider(status, "codexEnabled")
	if got := state.detailLabel(); got != "The Codex model catalog could not be updated. Close Codex, then retry." {
		t.Fatal(got)
	}
	status["providers"].(map[string]any)["codex"].(map[string]any)["detail"] = `C:\Users\private`
	if got := provider(status, "codexEnabled").detailLabel(); got != "" {
		t.Fatal("untrusted backend text reached native UI", got)
	}
}

func TestLaunchNoticesExpireOnIndependentDeadlines(t *testing.T) {
	now := time.Unix(1000, 0)
	feedback := launchNotices{1: {label: "Open failed", until: now.Add(6 * time.Second)}, 2: {label: "Restart required", until: now.Add(10 * time.Second)}}
	if feedback.expire(now.Add(5999*time.Millisecond)) || len(feedback) != 2 {
		t.Fatal("cleared a row early")
	}
	if !feedback.expire(now.Add(6*time.Second)) || len(feedback) != 1 || feedback[2].label != "Restart required" {
		t.Fatal("other row cleared or first deadline lost")
	}
	if !feedback.expire(now.Add(10*time.Second)) || len(feedback) != 0 {
		t.Fatal("second deadline lost")
	}
}

func TestSecureStorageFeedbackIsSafeOnBothScreens(t *testing.T) {
	for _, code := range []string{"device_store_busy", "device_store_locked", "device_store_denied", "device_store_unavailable", "device_key_missing", "device_helper_blocked", "device_helper_failed", "device_helper_missing", "device_session_unreadable"} {
		for _, status := range []map[string]any{
			{"authError": code}, {"quota": map[string]any{"syncError": code}}, {"usage": map[string]any{"syncError": code}},
			{"usageDiagnostics": map[string]any{"lastError": code}}, {"aiCreditDiagnostics": map[string]any{"lastError": code}},
		} {
			short, detail := deviceIssue(status)
			if short == "" || detail == "" || activationError(code) != detail || len(short) > 24 {
				t.Fatal(code, short, detail)
			}
			status["connected"], status["codexEnabled"] = true, true
			if label := serviceState(status, "codex"); label != short {
				t.Fatal(code, label)
			}
			status["verified"], status["effectiveActive"] = true, true
			if label := serviceState(status, "codex"); label != "Active" {
				t.Fatal("stale issue overrode active status", label)
			}
		}
	}
	if short, detail := deviceIssue(map[string]any{"authError": "device_store_opaque: private file path"}); short != "" || detail != "" {
		t.Fatal("untrusted diagnostic exposed")
	}
}
