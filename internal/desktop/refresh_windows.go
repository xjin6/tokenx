//go:build windows

package desktop

import (
	"image"
	"math"
	"reflect"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

// Windows 10 and 11 both report major version 10. RtlGetVersion reports the
// actual build even in executables without a supportedOS manifest entry.
func windowsBuildNumber() uint32 {
	var v struct {
		size, major, minor, build, platform uint32
		servicePack                         [128]uint16
	}
	v.size = uint32(unsafe.Sizeof(v))
	version := syscall.NewLazyDLL("ntdll.dll").NewProc("RtlGetVersion")
	if version.Find() == nil {
		if status, _, _ := version.Call(uintptr(unsafe.Pointer(&v))); status == 0 {
			return v.build
		}
	}
	return 0
}

func staticDashboardForBuild(build uint32) bool {
	// On Windows 10, even a clipped pulse causes the GDI window to present
	// 20 times per second. Use the final state immediately, including hover
	// and keyboard cues. Unknown builds use the same conservative path.
	const windows11 = 22000
	return build < windows11
}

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
			w.refreshUsage(old, w.status)
		}
		return
	}
	w.render()
}

// A two-second usage tick must not start another whole-panel transition. A
// change smaller than one physical pixel remains in the latest status and is
// picked up once the progress bar actually advances.
func (w *Window) refreshUsage(previous, current map[string]any) {
	old, next := tokenxUsage(previous), tokenxUsage(current)
	_, _, hadTrack := usageMeter(previous)
	_, _, hasTrack := usageMeter(current)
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
	if hadTrack != hasTrack || math.Round(w.usageTarget*float64(width)) != math.Round(target*float64(width)) {
		w.usageFrom, w.usageTarget = target, target
		w.usageAt = time.Time{}
		w.refreshUsageTrack()
	}
}

func (w *Window) invalidateBounds(x, y, right, bottom int) {
	w.invalidatePixels(image.Rect(x*w.dpi/96, y*w.dpi/96, (right*w.dpi+95)/96, (bottom*w.dpi+95)/96))
}

func (w *Window) invalidatePixels(area image.Rectangle) {
	r := rect{int32(area.Min.X), int32(area.Min.Y), int32(area.Max.X), int32(area.Max.Y)}
	proc("InvalidateRect", w.Handle, uintptr(unsafe.Pointer(&r)), 0)
}

func (w *Window) redrawHover(c *control) {
	w.surface, w.staticSurface = nil, nil
	w.syncAnimation()
	if w.animation {
		w.redrawDashboard()
		return
	}
	// An immediate hover only changes this button and its surrounding
	// shadow. Do not ask Windows to present the entire child tree.
	proc("InvalidateRect", c.handle, 0, 0)
	switch c.id {
	case idOpenCodex, idOpenClaude, idOpenGrok, idOpenAntigravity, idOpenWorkBuddy, idLogin, idDisconnect, idDone:
		const shadow = 30
		w.invalidateBounds(c.x-shadow, c.y-shadow, c.x+c.w+shadow, c.y+c.h+shadow)
	}
}

func (w *Window) redrawDashboard() {
	// WM_PAINT owns all opaque pixels; Windows 10 should not erase children
	// separately between the parent and the native checkbox paints.
	proc("RedrawWindow", w.Handle, 0, 0, 0x81) // RDW_INVALIDATE | RDW_ALLCHILDREN
}
