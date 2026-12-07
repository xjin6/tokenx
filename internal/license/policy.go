package license

import (
	"math"
	"regexp"
	"time"
)

func validQuota(q map[string]any, server float64) bool {
	if q == nil {
		return false
	}
	mode := str(q["mode"], "")
	scope := map[string]string{"none": "none", "time": "daily", "credits": "lifetime"}[mode]
	if scope == "" || q["scope"] != scope {
		return false
	}
	for _, key := range []string{"settingsVersion", "revision", "validUntil", "unpricedRequests", "incompleteRequests"} {
		if !integer(q[key]) || num(q[key]) < 0 {
			return false
		}
	}
	if num(q["validUntil"]) < server {
		return false
	}
	noPeriod := true
	for _, key := range []string{"periodStart", "periodEnd", "nextResetAt", "resetTime", "pendingResetTime"} {
		noPeriod = noPeriod && q[key] == nil
	}
	if mode == "credits" {
		if !noPeriod {
			return false
		}
	} else if !noPeriod || mode == "time" {
		if !integer(q["periodStart"]) || !integer(q["periodEnd"]) || !integer(q["nextResetAt"]) || num(q["periodStart"]) >= num(q["periodEnd"]) || num(q["nextResetAt"]) != num(q["periodEnd"]) {
			return false
		}
		pattern := regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)
		if !pattern.MatchString(str(q["resetTime"], "")) || (q["pendingResetTime"] != nil && !pattern.MatchString(str(q["pendingResetTime"], ""))) {
			return false
		}
	}
	if !finite(q["usedCredits"]) || num(q["usedCredits"]) < 0 {
		return false
	}
	if _, ok := q["exhausted"].(bool); !ok {
		return false
	}
	if _, ok := q["accountingBlocked"].(bool); !ok {
		return false
	}
	if mode == "credits" {
		if !finite(q["creditLimit"]) || num(q["creditLimit"]) <= 0 || !finite(q["remainingCredits"]) || num(q["remainingCredits"]) < 0 || num(q["remainingCredits"]) > num(q["creditLimit"]) || math.Abs(num(q["remainingCredits"])-math.Max(0, num(q["creditLimit"])-num(q["usedCredits"]))) > 0.000002 {
			return false
		}
	} else if q["creditLimit"] != nil || q["remainingCredits"] != nil {
		return false
	}
	return true
}
func olderQuota(next, current map[string]any) bool {
	if current == nil {
		return false
	}
	if num(next["settingsVersion"]) != num(current["settingsVersion"]) {
		return num(next["settingsVersion"]) < num(current["settingsVersion"])
	}
	if next["mode"] != current["mode"] || next["scope"] != current["scope"] {
		return true
	}
	if next["scope"] != "lifetime" && num(next["periodStart"]) != num(current["periodStart"]) {
		return num(next["periodStart"]) < num(current["periodStart"])
	}
	return num(next["revision"]) < num(current["revision"])
}
func (c *Client) applyQuotaLocked(r map[string]any, started time.Time) error {
	q := obj(r["quota"])
	if q == nil {
		if c.isCreditsLocked() {
			return Error("invalid_quota_response")
		}
		return nil
	}
	if !validQuota(q, num(r["serverTime"])) {
		return Error("invalid_quota_response")
	}
	if olderQuota(q, c.quota) {
		return nil
	}
	if c.quota != nil && num(q["settingsVersion"]) == num(c.quota["settingsVersion"]) && num(q["revision"]) == num(c.quota["revision"]) && num(q["periodStart"]) == num(c.quota["periodStart"]) && started.Before(c.quotaObserved) {
		return nil
	}
	c.quota = clone(q)
	c.quotaObserved = started
	c.creditDeadline = c.deadline(num(q["validUntil"]), r, started)
	c.creditError = ""
	if q["mode"] != "time" && c.usage != nil {
		c.usage["limitSeconds"] = nil
		c.usage["remainingSeconds"] = nil
		c.usage["quotaExhausted"] = false
	}
	return nil
}
func (c *Client) applyResponseLocked(r map[string]any, started time.Time, event string) error {
	if !finite(r["serverTime"]) {
		return Error("invalid_service_response")
	}
	c.serverTime = num(r["serverTime"])
	c.serverAnchor = c.now()
	if expiry, ok := r["licenseExpiresAt"]; ok && (expiry == nil || integer(expiry) && num(expiry) >= 0) {
		c.licenseExpires = expiry
	}
	if e := c.applyQuotaLocked(r, started); e != nil {
		return e
	}
	u := obj(r["usage"])
	if u == nil {
		return nil
	}
	for _, key := range []string{"usedSeconds", "totalSeconds", "nextResetAt", "periodStart", "periodEnd"} {
		if !finite(u[key]) {
			return Error("invalid_usage_response")
		}
	}
	if u["limitSeconds"] != nil && (!finite(u["limitSeconds"]) || num(u["limitSeconds"]) <= 0) || !regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`).MatchString(str(u["resetTime"], "")) {
		return Error("invalid_usage_response")
	}
	if q := obj(r["quota"]); q != nil && c.quota != nil && (num(q["settingsVersion"]) < num(c.quota["settingsVersion"]) || q["mode"] != c.quota["mode"]) {
		return nil
	}
	if started.Before(c.usageObserved) {
		return nil
	}
	if event == "start" || event == "heartbeat" {
		c.usagePaused = false
	} else if event == "stop" {
		c.usagePaused = true
	}
	c.usage = clone(u)
	c.usage["active"] = u["active"] == true && !c.usagePaused
	c.usageObserved = c.now()
	c.usageError = ""
	if finite(r["usageLeaseExpiresAt"]) && !c.usagePaused {
		at := math.Min(num(r["usageLeaseExpiresAt"]), num(u["nextResetAt"]))
		if u["limitSeconds"] != nil {
			at = math.Min(at, num(r["serverTime"])+math.Max(0, num(u["remainingSeconds"])))
		}
		c.usageDeadline = c.deadline(at, r, started)
	} else if c.usagePaused || event != "status" || u["active"] != true {
		c.usageDeadline = time.Time{}
	}
	return nil
}
func (c *Client) usageStatusLocked() map[string]any {
	if c.usage == nil {
		return nil
	}
	u := clone(c.usage)
	elapsed := 0.0
	if u["active"] == true {
		end := c.now()
		if end.After(c.usageDeadline) {
			end = c.usageDeadline
		}
		elapsed = math.Max(0, end.Sub(c.usageObserved).Seconds())
	}
	u["usedSeconds"] = math.Floor(num(u["usedSeconds"]) + elapsed)
	u["totalSeconds"] = math.Floor(num(u["totalSeconds"]) + elapsed)
	if u["limitSeconds"] != nil {
		u["remainingSeconds"] = math.Max(0, num(u["limitSeconds"])-num(u["usedSeconds"]))
		u["quotaExhausted"] = u["quotaExhausted"] == true || num(u["remainingSeconds"]) == 0
	}
	u["active"] = u["active"] == true && c.usageDeadline.After(c.now())
	u["syncError"] = nil
	if c.usageError != "" {
		u["syncError"] = c.usageError
	}
	u["lastSyncedAgoSeconds"] = math.Max(0, c.now().Sub(c.usageObserved).Seconds())
	u["leaseRemainingSeconds"] = math.Max(0, c.usageDeadline.Sub(c.now()).Seconds())
	return u
}
func (c *Client) quotaStatusLocked() map[string]any {
	q := clone(c.quota)
	if q == nil {
		return nil
	}
	q["verified"] = c.creditDeadline.After(c.now()) && c.creditError == ""
	q["syncError"] = nil
	if c.creditError != "" {
		q["syncError"] = c.creditError
	}
	q["lastSyncedAgoSeconds"] = math.Max(0, c.now().Sub(c.quotaObserved).Seconds())
	return q
}
