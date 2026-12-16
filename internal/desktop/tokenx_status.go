package desktop

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
)

func statusObject(value any) map[string]any {
	if flags, ok := value.(map[string]bool); ok {
		result := map[string]any{}
		for k, v := range flags {
			result[k] = v
		}
		return result
	}
	out, _ := value.(map[string]any)
	return out
}
func statusNumber(value any) (float64, bool) {
	var v float64
	switch n := value.(type) {
	case float64:
		v = n
	case int:
		v = float64(n)
	case int64:
		v = float64(n)
	case json.Number:
		var err error
		v, err = n.Float64()
		if err != nil {
			return 0, false
		}
	default:
		return 0, false
	}
	return v, v >= 0 && !math.IsNaN(v) && !math.IsInf(v, 0)
}
func serviceAllowed(status map[string]any, name string) bool {
	services := statusObject(status["services"])
	if services == nil {
		return name == "codex"
	}
	return services[name] == true
}
func serviceSelected(status map[string]any, name string) bool {
	return serviceAllowed(status, name) && provider(status, name+"Enabled").active()
}
func serviceActive(status map[string]any, name string) bool {
	if status["connected"] != true {
		return false
	}
	q, u := statusObject(status["quota"]), statusObject(status["usage"])
	exhausted := u["quotaExhausted"] == true || status["pauseReason"] == "daily_limit_reached"
	if q["mode"] == "credits" {
		remaining, known := statusNumber(q["remainingCredits"])
		exhausted = q["exhausted"] == true || known && remaining == 0 || q["accountingBlocked"] == true
	}
	field := name + "EffectiveActive"
	if name == "codex" {
		field = "effectiveActive"
	}
	return serviceSelected(status, name) && status["verified"] == true && !exhausted && status[field] == true
}
func anyServiceActive(status map[string]any) bool {
	return serviceActive(status, "codex") || serviceActive(status, "claude") || serviceActive(status, "grok") || serviceActive(status, "antigravity") || serviceActive(status, "workbuddy")
}
func serviceState(status map[string]any, name string) string {
	if !serviceAllowed(status, name) {
		return "Unavailable"
	}
	if !serviceSelected(status, name) {
		return "Paused"
	}
	if serviceActive(status, name) {
		return "Active"
	}
	q, u := statusObject(status["quota"]), statusObject(status["usage"])
	if q["mode"] == "credits" {
		remaining, known := statusNumber(q["remainingCredits"])
		if q["exhausted"] == true || known && remaining == 0 {
			return "Credit limit reached"
		}
		if q["accountingBlocked"] == true {
			return "Usage unavailable"
		}
	}
	if u["quotaExhausted"] == true || status["pauseReason"] == "daily_limit_reached" {
		return "Daily limit reached"
	}
	if label, _ := deviceIssue(status); label != "" {
		return label
	}
	return "Verification paused"
}
func usageDuration(value any) string {
	seconds, ok := statusNumber(value)
	if !ok {
		return "—"
	}
	minutes := int64(seconds / 60)
	hours := minutes / 60
	if hours == 0 {
		if seconds > 0 && minutes == 0 {
			return "< 1 min"
		}
		return fmt.Sprintf("%d min", minutes)
	}
	out := fmt.Sprintf("%02d hr", hours)
	if minutes%60 != 0 {
		out += fmt.Sprintf(" %02d min", minutes%60)
	}
	return out
}
func creditAmount(value any) string {
	n, ok := statusNumber(value)
	if !ok {
		return "—"
	}
	if n > 0 && n < .01 {
		return "< 0.01"
	}
	v := strconv.FormatFloat(n, 'f', 2, 64)
	v = strings.TrimRight(strings.TrimRight(v, "0"), ".")
	parts := strings.SplitN(v, ".", 2)
	for i := len(parts[0]) - 3; i > 0; i -= 3 {
		parts[0] = parts[0][:i] + "," + parts[0][i:]
	}
	return strings.Join(parts, ".")
}
func beijingDate(value any) string {
	seconds, ok := statusNumber(value)
	if !ok || seconds > 8640000000000 {
		return "—"
	}
	return time.Unix(int64(seconds), 0).In(time.FixedZone("Asia/Shanghai", 8*3600)).Format("2006-01-02 15:04") + " · UTC+8"
}
func activationError(code string) string {
	if message := deviceMessage(code); message != "" {
		return message
	}
	messages := map[string]string{
		"invalid_code":          "That activation code isn't valid. Check the code you received.",
		"device_mismatch":       "This code is already bound to another device. Contact the administrator to change devices.",
		"device_limit_reached":  "This code has reached its allowed device count. Contact the administrator.",
		"license_disabled":      "This code has been disabled. Contact the administrator.",
		"license_expired":       "This code has expired. Contact the administrator.",
		"invalid_session":       "Please enter your activation code again.",
		"authorization_changed": "Your activation has changed. Please enter your current code again.",
		"retry_later":           "Please wait a few seconds and try again.",
		"service_not_enabled":   "This service is not enabled for your activation code.",
	}
	if message, ok := messages[code]; ok {
		return message
	}
	return "Couldn't reach the verification service. Please try again."
}

type usageDisplay struct {
	Title, Used, Limit, Remaining, Reset, Sync, Expiry string
	Fraction                                           float64
	Limited, Active                                    bool
}

func tokenxUsage(status map[string]any) usageDisplay {
	q, u := statusObject(status["quota"]), statusObject(status["usage"])
	credit := q["mode"] == "credits"
	result := usageDisplay{Active: anyServiceActive(status), Title: "Today’s usage", Used: "—", Limit: "/ Usage unavailable", Remaining: "No report yet", Expiry: "—"}
	used, total, source := u["usedSeconds"], u["limitSeconds"], u
	if credit {
		used, total, source = q["usedCredits"], q["creditLimit"], q
		result.Title = "AI credits"
		result.Used = creditAmount(used)
		result.Limit = "/ " + creditAmount(total) + " credits"
		result.Remaining = creditAmount(q["remainingCredits"]) + " remaining"
		if q["accountingBlocked"] == true || q["syncError"] != nil {
			result.Remaining = "—"
		}
	}
	n, known := statusNumber(used)
	d, limit := statusNumber(total)
	result.Limited = limit && d > 0
	if known && result.Limited {
		result.Fraction = math.Max(0, math.Min(1, n/d))
	}
	if !credit {
		if u["tracked"] == true {
			result.Used = usageDuration(used)
		}
		if u["policyPending"] == true {
			result.Limit = "/ Syncing time allowance"
			result.Remaining = "Verifying time allowance"
		} else if result.Limited {
			result.Limit = "/ " + usageDuration(total)
			if u["tracked"] == true {
				result.Remaining = usageDuration(u["remainingSeconds"]) + " remaining"
			}
			reset, _ := u["resetTime"].(string)
			if reset == "" {
				reset = "00:00"
			}
			result.Reset = "Resets " + reset + " · UTC+8"
		} else if u != nil {
			result.Limit = "/ No daily limit"
			if u["tracked"] == true {
				result.Remaining = "No daily cap"
			}
		}
	}
	enabled := serviceSelected(status, "codex") || serviceSelected(status, "claude") || serviceSelected(status, "grok") || serviceSelected(status, "antigravity") || serviceSelected(status, "workbuddy")
	ago, synced := statusNumber(source["lastSyncedAgoSeconds"])
	diag := statusObject(status["usageDiagnostics"])
	if credit {
		diag = statusObject(status["aiCreditDiagnostics"])
	}
	pending, _ := statusNumber(diag["pendingRequests"])
	switch {
	case !enabled:
		result.Sync = "Paused"
		if !credit {
			result.Sync += " · not counting"
		}
	case source["syncError"] != nil || diag["lastError"] != nil:
		result.Sync = "Sync unavailable"
	case credit && pending > 0:
		result.Sync = "Syncing usage"
	case !synced:
		result.Sync = "Waiting for report"
	case ago < 60:
		result.Sync = "Synced just now"
	default:
		result.Sync = fmt.Sprintf("Synced %d min ago", int(ago/60))
	}
	if label, _ := deviceIssue(status); label != "" && result.Sync == "Sync unavailable" {
		result.Sync = label
	}
	if expiry, ok := status["licenseExpiresAt"]; ok {
		if expiry == nil {
			result.Expiry = "No expiration"
		} else {
			result.Expiry = beijingDate(expiry)
		}
	}
	return result
}

func serviceTitle(name string) string {
	if name == "workbuddy" {
		return "WorkBuddy"
	}
	if name == "" {
		return ""
	}
	return strings.ToUpper(name[:1]) + name[1:]
}
