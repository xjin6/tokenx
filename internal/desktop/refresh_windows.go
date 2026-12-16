//go:build windows

package desktop

import (
	"math"
	"reflect"
	"strings"
	"time"
	"unsafe"
)

// Do not redraw the native window just because a lease, timestamp, or model
// directory changed. Compare only the things a user can see or interact with.
type rowAppearance struct {
	state                      providerState
	allowed, active, supported bool
	label                      string
}
type dashboardAppearance struct {
	rows                               [5]rowAppearance
	appearance, storage, compatibility string
	unread                             int
	updateBadge                        bool
}

func visibleDashboard(status map[string]any) dashboardAppearance {
	var view dashboardAppearance
	view.appearance = text(status["appearance"])
	view.compatibility = workBuddyCompatibilityHint(status)
	_, view.storage = deviceIssue(status)
	view.unread = int(numeric(object(status["inbox"])["unreadCount"]))
	switch text(object(status["update"])["state"]) {
	case "available", "downloading", "ready":
		view.updateBadge = true
	}
	for i, r := range dashboardBridges {
		key := strings.TrimSuffix(r.field, "Enabled")
		view.rows[i] = rowAppearance{provider(status, r.field), serviceAllowed(status, key), serviceActive(status, key), status[r.supportField] == true, serviceState(status, key)}
	}
	return view
}

func (w *Window) acceptRefresh(e event) {
	old, view, notice := w.status, w.view, w.notice
	sameSettings := e.settings == nil || reflect.DeepEqual(w.settings, e.settings)
	if e.settings != nil {
		w.settings = e.settings
	}
	reset := false
	if e.value != nil {
		reset = old["connected"] != e.value["connected"] || text(object(old["inbox"])["licenseId"]) != text(object(e.value["inbox"])["licenseId"])
		if reset {
			if w.dialog != nil && w.dialog.kind == "inbox" {
				w.closeCommunications()
			}
			w.launches, w.toggleErrors = nil, nil
			w.providerActions = [5]providerAction{}
			w.disconnectFailed = false
			w.tokenInvalid = false
			if old["connected"] == true {
				w.setText(idToken, "")
			}
		}
		w.status = e.value
		w.captureAboutMetadata(w.status)
		w.view = dashboardViewForStatus(view, w.status)
		if w.status["connected"] != true && (view == "starting" || view == "connected") && w.pendingRecovery() == 0 {
			if code := text(w.status["authError"]); code != "" {
				w.tokenInvalid = true
				w.notice = activationError(code)
			}
		}
	}
	if e.err != nil {
		w.notice = e.err.Error()
	}
	// Recreating native dialog controls loses focus, selection and scroll
	// position. Inbox content only changes on a dialog action. Only an actual
	// update-state change needs to refresh an open update sheet.
	if w.dialog != nil && w.dialog.kind == "update" && !reflect.DeepEqual(old["update"], w.status["update"]) {
		w.renderCommunications()
	}
	if !reset && notice == w.notice && view == w.view && sameSettings && visibleDashboard(old) == visibleDashboard(w.status) {
		if w.view == "connected" {
			w.refreshUsage(tokenxUsage(old), tokenxUsage(w.status))
		}
		return
	}
	w.render()
}

// A two-second usage tick must not start another whole-panel transition. A
// change smaller than one physical pixel remains in the latest status and is
// picked up once the progress bar actually advances.
func (w *Window) refreshUsage(old, next usageDisplay) {
	width := max(1, 286*w.dpi/96)
	fraction := func(value usageDisplay) float64 {
		if value.Fraction <= 0 {
			return 0
		}
		return max(value.Fraction, .0035)
	}
	target := fraction(next)
	old.Fraction, next.Fraction = 0, 0
	if old != next {
		w.renderUsage(next)
	}
	if old.Limited != next.Limited || math.Round(w.usageTarget*float64(width)) != math.Round(target*float64(width)) {
		w.usageFrom, w.usageTarget = target, target
		w.usageAt = time.Time{}
		w.surface, w.staticSurface = nil, nil
		w.invalidateBounds(55, 386, 345, 396)
	}
}

func (w *Window) invalidateBounds(x, y, right, bottom int) {
	r := rect{int32(x * w.dpi / 96), int32(y * w.dpi / 96), int32((right*w.dpi + 95) / 96), int32((bottom*w.dpi + 95) / 96)}
	proc("InvalidateRect", w.Handle, uintptr(unsafe.Pointer(&r)), 0)
}

func (w *Window) redrawDashboard() {
	// WM_PAINT owns all opaque pixels; Windows 10 should not erase children
	// separately between the parent and the native checkbox paints.
	proc("RedrawWindow", w.Handle, 0, 0, 0x81) // RDW_INVALIDATE | RDW_ALLCHILDREN
}
