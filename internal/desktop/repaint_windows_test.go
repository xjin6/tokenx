//go:build windows

package desktop

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"github.com/xjin6/tokenx/internal/bridge"
)

func isolatedPaintWindow(t testing.TB, dpi int) *Window {
	t.Helper()
	runtime.LockOSThread()
	t.Cleanup(runtime.UnlockOSThread)
	if active != nil {
		t.Fatal("another UI owns this process")
	}
	if f := user.NewProc("SetThreadDpiAwarenessContext"); f.Find() == nil {
		previous, _, _ := f.Call(^uintptr(3))
		t.Cleanup(func() { f.Call(previous) })
	}
	// The packaged EXE opts into common-controls v6. Go test binaries do not
	// have that manifest, so activate the same native control implementation.
	manifest := filepath.Join(t.TempDir(), "controls.manifest")
	if err := os.WriteFile(manifest, []byte(`<?xml version="1.0" encoding="UTF-8"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
<assemblyIdentity type="win32" name="TokenX.Isolated.UI" version="1.0.0.0"/>
<dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="amd64" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency>
</assembly>`), 0600); err != nil {
		t.Fatal(err)
	}
	var activation struct {
		Size, Flags                  uint32
		Source                       *uint16
		Architecture, Language       uint16
		Directory, Resource, AppName *uint16
		Module                       uintptr
	}
	activation.Size = uint32(unsafe.Sizeof(activation))
	activation.Source = wide(manifest)
	ctx, _, err := kernel.NewProc("CreateActCtxW").Call(uintptr(unsafe.Pointer(&activation)))
	if ctx == ^uintptr(0) {
		t.Fatal("create native v6 context", err)
	}
	t.Cleanup(func() { kernel.NewProc("ReleaseActCtx").Call(ctx) })
	var cookie uintptr
	if ok, _, err := kernel.NewProc("ActivateActCtx").Call(ctx, uintptr(unsafe.Pointer(&cookie))); ok == 0 {
		t.Fatal("activate native v6 controls", err)
	}
	t.Cleanup(func() { kernel.NewProc("DeactivateActCtx").Call(0, cookie) })
	w := &Window{dpi: dpi, view: "connected", noTransitions: true, phase: 1.25, events: make(chan event, 32),
		status: map[string]any{"ready": true, "connected": true, "appearance": "dark", "version": "3.1.0", "username": "example", "claudeEnabled": true, "codexEnabled": true, "grokEnabled": false, "antigravityEnabled": false, "workbuddyEnabled": false,
			"verified": true, "effectiveActive": true, "claudeEffectiveActive": true, "services": map[string]any{"codex": true, "claude": true, "grok": true, "antigravity": true, "workbuddy": true},
			"desktopLaunchSupported": true, "claudeDesktopLaunchSupported": true, "grokDesktopLaunchSupported": false, "antigravityDesktopLaunchSupported": true, "workbuddyDesktopLaunchSupported": true, "usage": map[string]any{"tracked": true, "usedSeconds": 3780, "limitSeconds": 7200, "remainingSeconds": 3420, "lastSyncedAgoSeconds": 4}, "licenseExpiresAt": 1798718400},
		settings: map[string]any{"startAtLogin": false, "closeToTray": true}}
	if err := w.loadArtwork(); err != nil {
		t.Fatal(err)
	}
	active = w
	t.Cleanup(func() { active = nil })
	w.fonts()
	w.updateIcons()
	class := windowClass{Procedure: syscall.NewCallback(windowProc), Icon: w.icon, SmallIcon: w.smallIcon, Cursor: proc("LoadCursorW", 0, 32512), Name: wide("TokenXIsolatedPaintTest")}
	class.Size = uint32(unsafe.Sizeof(class))
	if proc("RegisterClassExW", uintptr(unsafe.Pointer(&class))) == 0 {
		t.Fatal("register isolated class")
	}
	t.Cleanup(func() { proc("UnregisterClassW", uintptr(unsafe.Pointer(class.Name)), 0) })
	w.Handle = proc("CreateWindowExW", 0, uintptr(unsafe.Pointer(class.Name)), uintptr(unsafe.Pointer(wide("TokenX · isolated Windows preview"))), 0x02ca0000, 80, 80, 400, dashboardHeight, 0, 0, 0, 0)
	if w.Handle == 0 {
		t.Fatal("create isolated window")
	}
	t.Cleanup(func() {
		proc("DestroyWindow", w.Handle)
		if w.icon != 0 {
			proc("DestroyIcon", w.icon)
		}
		if w.smallIcon != 0 {
			proc("DestroyIcon", w.smallIcon)
		}
		var msg message
		for proc("PeekMessageW", uintptr(unsafe.Pointer(&msg)), 0, 0x12, 0x12, 1) != 0 {
		}
	})
	// Use the production monitor-fitting path before reading live screen pixels.
	// A hosted Windows runner can have a 768px-high desktop: a requested 144-DPI
	// 550px canvas is taller than that display, and BitBlt cannot capture its
	// clipped lower controls. The empty App is only the fixedSize mode sentinel;
	// no bridge is started and no application method is called here.
	w.app = &bridge.App{}
	w.fixedSize(80, 0)
	w.app = nil
	if err := w.build(); err != nil {
		t.Fatal(err)
	}
	w.render()
	proc("ShowWindow", w.Handle, 4)
	flushNativePaint(w)
	return w
}

func flushNativePaint(w *Window) {
	proc("RedrawWindow", w.Handle, 0, 0, 0x181) // invalidate + all children + update now
	var msg message
	for proc("PeekMessageW", uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1) != 0 {
		if msg.Message == 0x12 {
			continue
		}
		proc("TranslateMessage", uintptr(unsafe.Pointer(&msg)))
		proc("DispatchMessageW", uintptr(unsafe.Pointer(&msg)))
	}
	gdi.NewProc("GdiFlush").Call()
}

func TestWindowsWindowAndCanvasStayFullyOpaque(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	const wsExLayered = uintptr(0x00080000)
	if style := proc("GetWindowLongW", w.Handle, ^uintptr(19)); style&wsExLayered != 0 {
		t.Fatalf("dashboard unexpectedly uses whole-window alpha: exstyle=%#x", style)
	}
	for _, point := range [][2]int{{0, 0}, {200, 80}, {399, dashboardHeight - 1}} {
		if alpha := w.surface.NRGBAAt(point[0], point[1]).A; alpha != 255 {
			t.Fatalf("dashboard pixel at %v is translucent: alpha=%d", point, alpha)
		}
	}
}

func TestWindowsProviderActionsAndIndependentLaunchFeedback(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	root := t.TempDir()
	a, err := bridge.New(bridge.Options{Home: root, License: uiTestLicense(t, root), CodexHome: filepath.Join(root, ".codex")})
	if err != nil {
		t.Fatal(err)
	}
	w.app = a
	defer a.Stop()
	w.polling.Store(true)
	w.client = &http.Client{Transport: previewTransport(func(r *http.Request) (*http.Response, error) {
		code, body := 200, "{}"
		switch r.URL.Path {
		case "/api/claude/open", "/api/disconnect":
			code, body = 400, `{"error":"desktop_not_found"}`
		case "/api/grok/open":
			code, body = 400, `{"error":"grok_build_unreviewed"}`
		case "/api/workbuddy/open":
			code, body = 400, `{"error":"workbuddy_install_pending"}`
		case "/api/cancel-codex":
			body = `{"providers":{"codex":{"phase":"paused"},"workbuddy":{"phase":"failed","reason":"catalog_unavailable"}}}`
		case "/api/toggle-workbuddy":
			body = `{"providers":{"codex":{"phase":"paused"},"workbuddy":{"phase":"active"}},"workbuddyEffectiveActive":true}`
		case "/api/toggle-claude":
			body = `{"providers":{"claude":{"phase":"paused"}}}`
		default:
			return nil, fmt.Errorf("unexpected path %q", r.URL.Path)
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	press := func(id int, path string) {
		t.Helper()
		w.command(id)
		select {
		case e := <-w.events:
			if e.path != path {
				t.Fatalf("expected %s got %s", path, e.path)
			}
			w.accept(e)
		case <-time.After(3 * time.Second):
			t.Fatal("no reply for " + path)
		}
	}
	w.status["workbuddyEffectiveActive"] = false
	w.status["providers"] = map[string]any{
		"codex":     map[string]any{"phase": "preparing"},
		"workbuddy": map[string]any{"phase": "failed", "reason": "catalog_unavailable"},
	}
	w.render()
	if proc("IsWindowEnabled", w.control(idOpenCodex)) != 0 || proc("IsWindowEnabled", w.control(idCodex)) == 0 {
		t.Fatal("preparation should allow only cancellation")
	}
	press(idOpenClaude, "/api/claude/open")
	until := w.launches[idOpenClaude].until
	press(idCodex, "/api/cancel-codex")
	if label, _ := w.bridgeRowState(4); label != "Catalog failed · Retry" {
		t.Fatal("unrelated cancellation lost provider error", label)
	}
	press(idWorkBuddy, "/api/toggle-workbuddy")
	if !w.bridgeLauncherEnabled(idOpenWorkBuddy) || until.IsZero() || w.launches[idOpenClaude].until != until {
		t.Fatal("other controls changed Claude's deadline or retry failed")
	}
	if !w.launches.expire(until) {
		t.Fatal("Claude launch failure never expired")
	}
	w.render()
	if label, _ := w.bridgeRowState(1); label != "Active" {
		t.Fatal(label)
	}
	press(idOpenWorkBuddy, "/api/workbuddy/open")
	if label, _ := w.bridgeRowState(4); label != "Check install · Retry" || !strings.Contains(w.providerTips[4].hint, "update finish") || !w.bridgeLauncherEnabled(idOpenWorkBuddy) {
		t.Fatal("temporary installation change must preserve the active bridge and explain retry", label)
	}
	w.launches.expire(w.launches[idOpenWorkBuddy].until)
	w.render()
	if label, _ := w.bridgeRowState(4); label != "Active" || w.providerTips[4].hint != "" {
		t.Fatal("stale WorkBuddy launch feedback", label)
	}
	w.status["grokEnabled"] = true
	w.status["grokEffectiveActive"] = true
	w.status["grokDesktopLaunchSupported"] = true
	w.render()
	press(idOpenGrok, "/api/grok/open")
	if label, _ := w.bridgeRowState(2); label != "Unsupported version" || !strings.Contains(w.providerTips[2].hint, "Grok Build") || !w.bridgeLauncherEnabled(idOpenGrok) {
		t.Fatal("unreviewed update must be distinct from a missing app", label)
	}
	w.post("/api/disconnect", map[string]any{})
	select {
	case e := <-w.events:
		w.accept(e)
	case <-time.After(3 * time.Second):
		t.Fatal("disconnect timeout")
	}
	if !w.disconnectFailed || w.view != "connected" || proc("IsWindowVisible", w.control(12)) == 0 {
		t.Fatal("could not see disconnect failure")
	}
	w.disconnectFailed = false
	w.setText(idToken, "old input")
	w.accept(event{path: "/api/disconnect", value: map[string]any{"next": "token", "providers": map[string]any{"claude": map[string]any{"phase": "pending_restore"}}}})
	if w.view != "token" || w.tokenValue() != "" || proc("IsWindowVisible", w.control(idRestoreFirst+1)) == 0 || proc("IsWindowEnabled", w.control(idToken)) != 0 {
		t.Fatal("no signed-out recovery or empty focused token field")
	}
	w.command(idConnect)
	if w.busy || proc("IsWindowEnabled", w.control(idLogin)) != 0 {
		t.Fatal("sign-in allowed before pending restore")
	}
	press(idRestoreFirst+1, "/api/toggle-claude")
	if proc("IsWindowVisible", w.control(idRestoreFirst+1)) != 0 {
		t.Fatal("completed restore still offered")
	}
}

func TestWorkBuddyCompatibilityUsesNativeTooltip(t *testing.T) {
	w := isolatedPaintWindow(t, 144)
	w.status["workbuddyEnabled"] = true
	w.status["workbuddyEffectiveActive"] = true
	w.status["workbuddyCompatibility"] = []any{
		map[string]any{"edition": "international", "version": "5.13.1", "reason": ""},
		map[string]any{"edition": "domestic", "version": "8.0.0", "reason": "custom_models_unavailable"},
	}
	w.render()
	const getToolCount = 0x400 + 13
	if w.providerTips[4].handle == 0 || proc("SendMessageW", w.providerTips[4].handle, getToolCount, 0, 0) != 3 {
		t.Fatal("tooltip missing from the row, switch or launcher")
	}
	var title [256]uint16
	proc("GetWindowTextW", w.control(idWorkBuddy), uintptr(unsafe.Pointer(&title[0])), uintptr(len(title)))
	if got := syscall.UTF16ToString(title[:]); !strings.Contains(got, "WorkBuddy 8.0.0 — Custom models unavailable") || strings.Contains(got, "5.13.1") || !w.bridgeLauncherEnabled(idOpenWorkBuddy) {
		t.Fatal("only the restricted edition should have a warning", got)
	}
	w.status["providers"] = map[string]any{"workbuddy": map[string]any{
		"phase": "failed", "reason": "model_format", "detail": "workbuddy_model_format",
	}}
	w.render()
	if label, _ := w.bridgeRowState(4); label != "Check models.json" || !strings.Contains(w.providerTips[4].hint, "left it unchanged") || w.bridgeLauncherEnabled(idOpenWorkBuddy) {
		t.Fatal("unrecognized settings must show the file-specific reason and disable launch", label)
	}
	w.view = "idle"
	w.render()
	if w.providerTips[4].handle != 0 {
		t.Fatal("stale compatibility tooltip after leaving connected view")
	}
}

func TestProviderFailureDetailUsesNativeTooltip(t *testing.T) {
	w := isolatedPaintWindow(t, 144)
	w.status["providers"] = map[string]any{"codex": map[string]any{
		"phase": "failed", "reason": "configuration_failed", "detail": "catalog_write",
	}}
	w.render()
	const getToolCount = 0x400 + 13
	if w.providerTips[0].handle == 0 || proc("SendMessageW", w.providerTips[0].handle, getToolCount, 0, 0) != 3 {
		t.Fatal("Codex failure detail tooltip is missing")
	}
	var title [512]uint16
	proc("GetWindowTextW", w.control(idCodex), uintptr(unsafe.Pointer(&title[0])), uintptr(len(title)))
	if !strings.Contains(syscall.UTF16ToString(title[:]), "The Codex model catalog could not be updated") {
		t.Fatal("Codex failure detail is missing from the accessible name")
	}
}

func TestWindowsPollingDoesNotInvalidateUnchangedDashboard(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	base, frames := w.surface, w.pageAt
	oldUsage := object(w.status["usage"])
	now := time.Now()
	usage := map[string]any{"tracked": true, "usedSeconds": 3781.0, "remainingSeconds": 3419.0, "limitSeconds": 7200.0, "lastSyncedAgoSeconds": 5.0}
	next := map[string]any{}
	for k, v := range w.status {
		next[k] = v
	}
	// Advance a lease, a model timestamp and the sub-minute display clock.
	// The visible minute labels and progress-bar pixel are unchanged.
	next["usage"] = usage
	next["modelRefreshAt"] = now.Unix()
	next["serverTime"] = now.Unix()
	next["leaseExpiresAt"] = now.Add(time.Minute).Unix()
	w.accept(event{path: "refresh", revision: w.stateRevision, value: next, settings: w.settings})
	if w.surface != base || w.pageAt != frames || numeric(object(w.status["usage"])["usedSeconds"]) == numeric(oldUsage["usedSeconds"]) {
		t.Fatal("an invisible clock update discarded the frame or failed to refresh state")
	}
	if proc("GetUpdateRect", w.Handle, 0, 0) != 0 || proc("GetUpdateRect", w.control(idCodex), 0, 0) != 0 {
		t.Fatal("an unchanged clock update invalidated the native window or its switches")
	}
	advanced := map[string]any{}
	for k, v := range next {
		advanced[k] = v
	}
	advanced["usage"] = map[string]any{"tracked": true, "usedSeconds": 3900.0, "remainingSeconds": 3300.0, "limitSeconds": 7200.0, "lastSyncedAgoSeconds": 65.0}
	w.accept(event{path: "refresh", revision: w.stateRevision, value: advanced, settings: w.settings})
	if w.usageTarget != 3900.0/7200.0 || !w.usageAt.IsZero() || proc("GetUpdateRect", w.control(idCodex), 0, 0) != 0 {
		t.Fatal("advancing the usage meter started a window-wide animation or missed its new value")
	}
}

func TestWindows10SteadyDashboardHasNoAnimationTimer(t *testing.T) {
	for build, want := range map[uint32]bool{0: true, 17763: true, 19045: true, 22000: false, 26100: false} {
		if got := staticDashboardForBuild(build); got != want {
			t.Fatalf("build %d static mode %t, want %t", build, got, want)
		}
	}
	w := isolatedPaintWindow(t, 96)
	w.noTransitions = staticDashboardForBuild(19045)
	w.pageAt, w.usageAt = time.Now(), time.Now()
	w.toggleTransitions[0] = visualTransition{from: 0, at: time.Now()}
	w.syncAnimation()
	if w.animation || w.transitioning || w.pageOffset() != 0 || w.toggleAmount(0, true) != 1 {
		t.Fatal("Windows 10 should go directly to its final visual state")
	}
	frame, phase := w.surface, w.phase
	for range 40 {
		proc("SendMessageW", w.Handle, 0x113, 2, 0)
	}
	if frame != w.surface || w.phase != phase || proc("GetUpdateRect", w.Handle, 0, 0) != 0 {
		t.Fatal("idle Windows 10 dashboard still presented animation frames")
	}
	for i := range w.controls {
		c := &w.controls[i]
		if c.id != idOpenCodex {
			continue
		}
		c.hover, c.hoverAt = true, time.Now()
		w.redrawHover(c)
		if w.hoverAmount(c.id) != 1 || w.animation || proc("GetUpdateRect", c.handle, 0, 0) == 0 {
			t.Fatal("hover did not take effect immediately")
		}
		for _, id := range []int{idCodex, idUsageSync, idDisconnect, idInbox} {
			if proc("GetUpdateRect", w.control(id), 0, 0) != 0 {
				t.Fatalf("hover affected unrelated native control %d", id)
			}
		}
		return
	}
	t.Fatal("missing launcher")
}

func TestWindowsUsageLabelKeepsNativeVisibilityAndText(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	for i := range w.controls {
		label := &w.controls[i]
		if label.id != idUsageSync {
			continue
		}
		// Observe the messages forwarded to STATIC. A final visibility check
		// alone misses the transient hide/show pair during WM_SETTEXT.
		previous, redraws := label.previous, 0
		label.previous = syscall.NewCallback(func(h uintptr, msg uint32, wp, lp uintptr) uintptr {
			if msg == 0xb {
				redraws++
			}
			return proc("CallWindowProcW", previous, h, uintptr(msg), wp, lp)
		})
		defer func() { label.previous = previous }()
		for _, value := range []string{"Waiting for report", "Synced 1 min ago", "Synced just now"} {
			w.setText(label.id, value)
			var title [80]uint16
			proc("GetWindowTextW", label.handle, uintptr(unsafe.Pointer(&title[0])), uintptr(len(title)))
			if got := syscall.UTF16ToString(title[:]); got != value || redraws != 0 || proc("IsWindowVisible", label.handle) == 0 {
				t.Fatalf("text %q, want %q with no redraw suspensions, got %d", got, value, redraws)
			}
			if proc("GetUpdateRect", w.Handle, 0, 0) != 0 || proc("GetUpdateRect", label.handle, 0, 0) == 0 {
				t.Fatal("changed label must invalidate only its own native window")
			}
			proc("UpdateWindow", label.handle)
		}
		return
	}
	t.Fatal("usage sync label missing")
}

func TestWindowsUsageStripMatchesFullSceneAfterReset(t *testing.T) {
	for _, dpi := range []int{96, 120, 144} {
		t.Run(fmt.Sprint(dpi), func(t *testing.T) {
			w := isolatedPaintWindow(t, dpi)
			for _, seconds := range []any{7200, 0, nil, 0, 3550} {
				frame := w.surface
				next := map[string]any{}
				for k, v := range w.status {
					next[k] = v
				}
				next["usage"] = map[string]any{"usedSeconds": seconds, "tracked": true, "limitSeconds": 7200}
				w.acceptRefresh(event{value: next})
				if w.surface != frame || frame == nil {
					t.Fatal("meter change discarded the whole backing frame")
				}
				var invalid rect
				area := w.usageStrip()
				if proc("GetUpdateRect", w.Handle, uintptr(unsafe.Pointer(&invalid)), 0) == 0 ||
					int(invalid.Left) != area.Min.X || int(invalid.Top) != area.Min.Y || int(invalid.Right) != area.Max.X || int(invalid.Bottom) != area.Max.Y {
					t.Fatalf("unexpected meter update: %+v, wanted %v", invalid, area)
				}
				proc("UpdateWindow", w.Handle)
				w.surface = nil
				w.rebuildSurface()
				if !bytes.Equal(w.surface.Pix, frame.Pix) {
					t.Fatalf("strip left stale pixels after usage changed to %v", seconds)
				}
			}
		})
	}
}

func TestWindowsPulseKeepsStaticFrameAndNativeChildren(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	w.animation = true
	w.surface, w.staticSurface = nil, nil
	w.rebuildSurface()
	old, base := w.surface, w.staticSurface
	if old == nil || base == nil {
		t.Fatal("steady-state backing surface is missing")
	}
	for range 3 {
		w.advanceAnimation()
	}
	if old != w.surface || base != w.staticSurface {
		t.Fatal("a pulse allocated a full dashboard")
	}
	var dirty rect
	if proc("GetUpdateRect", w.Handle, uintptr(unsafe.Pointer(&dirty)), 0) == 0 || dirty.Left < 90 || dirty.Right > 112 || dirty.Bottom > 320 {
		t.Fatalf("steady-state pulse invalidated unrelated pixels: %+v", dirty)
	}
	for _, id := range []int{idOpenClaude, idCodex, idUsageTitle, idDisconnect, idUpdate} {
		if proc("GetUpdateRect", w.control(id), 0, 0) != 0 {
			t.Fatalf("pulse invalidated child %d", id)
		}
	}
}

func TestWindowsProviderRepliesCannotUndoCancellation(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	w.polling.Store(true)
	w.status["providers"] = map[string]any{"codex": map[string]any{"phase": "preparing", "revision": 4.0}}
	w.providerActions[0] = providerAction{path: "/api/cancel-codex", revision: 7}
	w.accept(event{path: "/api/cancel-codex", revision: 7, value: map[string]any{"providers": map[string]any{"codex": map[string]any{"phase": "paused", "revision": 5.0}}}})
	stale := map[string]any{"providers": map[string]any{"codex": map[string]any{"phase": "active", "revision": 4.0}}}
	w.accept(event{path: "/api/toggle-codex", revision: 6, value: stale})
	w.applyProviderReply(stale)
	if w.bridgeLauncherEnabled(idOpenCodex) || serviceSelected(w.status, "codex") {
		t.Fatal("a late enable or another row's stale reply undid cancellation")
	}
}

func TestWindowsSettingsStopAnimationAfterHoverEvenWithActiveBridges(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	w.view = "settings"
	w.render()
	if !anyServiceActive(w.status) {
		t.Fatal("fixture needs a live bridge behind the settings page")
	}
	w.noTransitions = false
	w.usageAt, w.pageAt = time.Time{}, time.Time{}
	w.animation = true
	w.transitioning = true
	proc("SendMessageW", w.Handle, 0x113, 2, 0)
	if w.animation || w.transitioning {
		t.Fatal("settings kept repainting after the final transition frame")
	}
}

func TestWindowsSecureStorePauseShowsRecoveryWithoutRawError(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	w.status["verified"] = false
	w.status["authError"] = "device_store_unavailable"
	w.render()
	label, kind := w.bridgeRowState(0)
	if label != "Storage unavailable" || kind != "error" || w.bridgeLauncherEnabled(idOpenCodex) || !strings.Contains(w.providerTips[0].hint, "Restart your device") {
		t.Fatalf("storage pause did not expose safe actionable feedback: %s/%s", label, kind)
	}
}

func TestWindowsLiveHeaderAndNativeStateRepaints(t *testing.T) {
	w := isolatedPaintWindow(t, 144)
	for _, theme := range []string{"dark", "light", "dark", "light"} {
		w.status["appearance"] = theme
		w.render()
		flushNativePaint(w)
		if proc("IsWindowVisible", w.control(12)) != 0 || w.control(13) != 0 {
			t.Fatal("connected header must remain free of status overlays and the old subtitle")
		}
		var bounds rect
		for _, id := range []int{idInbox, idDisconnect, idClaude} {
			h := w.control(id)
			proc("GetWindowRect", h, uintptr(unsafe.Pointer(&bounds)))
			width, height := int(bounds.Right-bounds.Left), int(bounds.Bottom-bounds.Top)
			before := captureWindowPixels(t, h, width, height, false)
			wanted := captureClient(t, h, width, height)
			if !bytes.Equal(before.Pix, wanted.Pix) {
				t.Errorf("%s control %d live pixels differ from custom paint", theme, id)
			}
			// These messages repaint native controls without sending WM_PAINT.
			// No system button text/background may appear between our frames.
			for _, m := range []struct {
				msg   uint32
				value uintptr
			}{{0xf3, 1}, {0xf3, 0}, {0x31a, 0}} {
				proc("SendMessageW", h, uintptr(m.msg), m.value, 0)
				after := captureWindowPixels(t, h, width, height, false)
				if !bytes.Equal(before.Pix, after.Pix) {
					t.Errorf("%s control %d leaked default drawing after %#x", theme, id, m.msg)
				}
			}
			flushNativePaint(w)
		}
		if dir := os.Getenv("TOKENX_UI_CAPTURE_DIR"); dir != "" {
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			f, err := os.Create(filepath.Join(dir, theme+"-connected-live-144.png"))
			if err != nil {
				t.Fatal(err)
			}
			err = png.Encode(f, captureWindowPixels(t, w.Handle, 400*w.dpi/96, dashboardHeight*w.dpi/96, false))
			f.Close()
			if err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestWindowsTrayBridgeMenuStates(t *testing.T) {
	w := isolatedPaintWindow(t, 144)
	for _, state := range []struct {
		view            string
		connected, busy bool
	}{{"starting", false, false}, {"idle", false, false}, {"connected", true, false}, {"connected", true, true}, {"quitting", true, false}} {
		w.view, w.status["connected"], w.busy = state.view, state.connected, state.busy
		menu := w.createTrayMenu()
		if menu == 0 {
			t.Fatal("create tray menu")
		}
		for _, row := range trayBridges {
			info := menuItemInfo{Mask: 0x1 | 0x2 | 0x40}
			name := make([]uint16, 32)
			info.Text = &name[0]
			info.Length = uint32(len(name))
			info.Size = uint32(unsafe.Sizeof(info))
			if proc("GetMenuItemInfoW", menu, uintptr(row.id), 0, uintptr(unsafe.Pointer(&info))) == 0 {
				t.Fatal("missing bridge row", row.title)
			}
			if syscall.UTF16ToString(name) != row.title {
				t.Fatal("lost native menu label", row.title, syscall.UTF16ToString(name))
			}
			actionable := w.trayConnected() && !w.busy
			if (info.State&3 == 0) != actionable {
				t.Fatal("incorrect menu action state", state, row.title)
			}
			if (info.State&8 != 0) != (w.trayConnected() && w.status[row.field] == true) {
				t.Fatal("incorrect checked state", row.title)
			}
		}
		about := menuItemInfo{Mask: 0x40}
		name := make([]uint16, 32)
		about.Text, about.Length, about.Size = &name[0], uint32(len(name)), uint32(unsafe.Sizeof(about))
		if proc("GetMenuItemInfoW", menu, 5, 0, uintptr(unsafe.Pointer(&about))) == 0 || syscall.UTF16ToString(name) != "About TokenX" {
			t.Fatal("tray menu lost the About entry")
		}
		proc("DestroyMenu", menu)
	}
}

func TestAntigravityOnlyNativeCreditStateAndCapture(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	w.status["codexEnabled"] = false
	w.status["claudeEnabled"] = false
	w.status["antigravityEnabled"] = true
	w.status["antigravityEffectiveActive"] = true
	w.status["quota"] = map[string]any{"mode": "credits", "usedCredits": 1234.56, "creditLimit": 5000, "remainingCredits": 3765.44, "lastSyncedAgoSeconds": 4}
	w.render()
	flushNativePaint(w)
	if !anyServiceActive(w.status) || serviceState(w.status, "antigravity") != "Active" || proc("IsWindowEnabled", w.control(idOpenAntigravity)) == 0 {
		t.Fatal("Antigravity-only state missing or disabled")
	}
	if dir := os.Getenv("TOKENX_UI_CAPTURE_DIR"); dir != "" {
		f, err := os.Create(filepath.Join(dir, "native-antigravity-credit.png"))
		if err != nil {
			t.Fatal(err)
		}
		err = png.Encode(f, captureClient(t, w.Handle, 400, dashboardHeight))
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
}

func BenchmarkWindowsThemeSwitch(b *testing.B) {
	w := isolatedPaintWindow(b, 144)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		w.status["appearance"] = []string{"light", "dark"}[i%2]
		w.render()
		flushNativePaint(w)
	}
}

type previewTransport func(*http.Request) (*http.Response, error)

func (f previewTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestWindowsAppearanceRespondsBeforePersistenceAndRollsBackFailure(t *testing.T) {
	w := isolatedPaintWindow(t, 144)
	root := t.TempDir()
	a, err := bridge.New(bridge.Options{Home: root, License: uiTestLicense(t, root), CodexHome: filepath.Join(root, ".codex")})
	if err != nil {
		t.Fatal(err)
	}
	w.app = a
	defer a.Stop()
	release := make(chan struct{})
	var once sync.Once
	defer once.Do(func() { close(release) })
	w.client = &http.Client{Transport: previewTransport(func(r *http.Request) (*http.Response, error) {
		<-release
		return nil, errors.New("synthetic save failure")
	})}
	previousRevision := w.stateRevision
	w.post("/api/appearance", map[string]any{"appearance": "light"})
	if w.dark || w.busy || !w.appearancePending {
		t.Fatal("theme waits for persistence or disables unrelated controls")
	}
	if w.control(13) != 0 || proc("IsWindowVisible", w.control(12)) != 0 {
		t.Fatal("theme change overlaid the compact dashboard with Working")
	}
	w.accept(event{path: "refresh", revision: previousRevision, value: map[string]any{"appearance": "dark"}})
	if w.dark {
		t.Fatal("old status rolled back immediate appearance")
	}
	once.Do(func() { close(release) })
	select {
	case e := <-w.events:
		w.accept(e)
		if !w.dark || w.appearancePending || !strings.Contains(w.notice, "synthetic save failure") {
			t.Fatal("failed persistence did not restore theme")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("appearance request did not finish")
	}
}

func TestWindowsToggleFailureStaysOnRowAndActivationErrorIsVisible(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	root := t.TempDir()
	a, err := bridge.New(bridge.Options{Home: root, License: uiTestLicense(t, root), CodexHome: filepath.Join(root, ".codex")})
	if err != nil {
		t.Fatal(err)
	}
	w.app = a
	defer a.Stop()
	w.client = &http.Client{Transport: previewTransport(func(r *http.Request) (*http.Response, error) {
		message := "no verified supported WorkBuddy installation or explicit profile"
		if r.URL.Path == "/api/token-login" {
			message = "invalid_code"
		}
		data, _ := json.Marshal(map[string]any{"error": message})
		return &http.Response{StatusCode: 400, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(data))}, nil
	})}
	w.polling.Store(true)
	defer w.polling.Store(false)
	w.post("/api/toggle-workbuddy", map[string]any{})
	select {
	case e := <-w.events:
		w.accept(e)
	case <-time.After(5 * time.Second):
		t.Fatal("toggle failure request did not finish")
	}
	if label, kind := w.bridgeRowState(4); label != "App not found · Retry" || kind != "error" || w.notice != "" {
		t.Fatal("toggle failure was not retained on the WorkBuddy row", label, kind, w.notice)
	}
	if proc("IsWindowVisible", w.control(12)) != 0 {
		t.Fatal("connected toggle failure restored the removed header notice")
	}
	name := make([]uint16, 96)
	proc("GetWindowTextW", w.control(idWorkBuddy), uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)))
	if got := syscall.UTF16ToString(name); got != "WorkBuddy, App not found · Retry" {
		t.Fatal("native switch accessible status missing", got)
	}
	w.view = "idle"
	w.status["connected"] = false
	w.render()
	w.post("/api/token-login", map[string]any{})
	select {
	case e := <-w.events:
		w.accept(e)
	case <-time.After(5 * time.Second):
		t.Fatal("activation failure request did not finish")
	}
	if !strings.Contains(w.notice, "activation code") || proc("IsWindowVisible", w.control(12)) == 0 {
		t.Fatal("activation failure did not show the backend's actionable message", w.notice)
	}
}

func TestWindowsProviderLaunchersFollowTheirBridgeToggles(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	for _, row := range dashboardBridges {
		w.status[row.supportField] = true
		w.status[row.field] = false
	}
	w.render()
	for _, row := range dashboardBridges {
		if proc("IsWindowEnabled", w.control(row.openID)) != 0 {
			t.Fatalf("%s launcher is clickable while its bridge is off", row.name)
		}
	}

	for _, activeRow := range dashboardBridges {
		w.status[activeRow.field] = true
		key := strings.TrimSuffix(activeRow.field, "Enabled") + "EffectiveActive"
		if activeRow.openID == idOpenCodex {
			key = "effectiveActive"
		}
		w.status[key] = true
		w.render()
		for _, row := range dashboardBridges {
			want := row.openID == activeRow.openID
			got := proc("IsWindowEnabled", w.control(row.openID)) != 0
			if got != want {
				t.Fatalf("active=%s launcher=%s enabled=%t want=%t", activeRow.name, row.name, got, want)
			}
		}
		w.status[activeRow.field] = false
	}
}

func TestWindowsTrayActionsUseExistingToggleAPI(t *testing.T) {
	w := isolatedPaintWindow(t, 144)
	w.polling.Store(true) // This test drives confirmations; periodic status is covered separately.
	root := t.TempDir()
	a, err := bridge.New(bridge.Options{Home: root, License: uiTestLicense(t, root), CodexHome: filepath.Join(root, ".codex")})
	if err != nil {
		t.Fatal(err)
	}
	w.app = a
	defer a.Stop()
	calls := make(chan string, 3)
	w.client = &http.Client{Transport: previewTransport(func(r *http.Request) (*http.Response, error) {
		calls <- r.URL.Path
		field := strings.TrimPrefix(r.URL.Path, "/api/toggle-") + "Enabled"
		value := field == "grokEnabled" || field == "antigravityEnabled" || field == "workbuddyEnabled"
		data, _ := json.Marshal(map[string]any{field: value})
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(data))}, nil
	})}
	proc("ShowWindow", w.Handle, 0)
	for _, row := range trayBridges {
		w.activateTrayItem(uintptr(row.id))
		select {
		case e := <-w.events:
			w.accept(e)
		case <-time.After(5 * time.Second):
			t.Fatal("tray toggle did not complete", row.title)
		}
		if path := <-calls; path != "/api/toggle-"+strings.ToLower(row.title) {
			t.Fatal("wrong route", path)
		}
		if proc("IsWindowVisible", w.Handle) != 0 {
			t.Fatal("tray action unexpectedly opened dashboard")
		}
		if w.status[row.field] != (row.field == "grokEnabled" || row.field == "antigravityEnabled" || row.field == "workbuddyEnabled") {
			t.Fatal("confirmed state not reflected", row.title)
		}
	}
	w.status["connected"] = false
	w.activateTrayItem(idClaude)
	select {
	case path := <-calls:
		t.Fatal("disconnected menu called gateway", path)
	default:
	}
}

// Opt-in interactive harness: real production Win32 controls with synthetic
// state and a fake transport. It never binds live ports or writes client config.
func TestWindowsInteractivePreview(t *testing.T) {
	if os.Getenv("TOKENX_UI_PREVIEW") != "1" {
		t.Skip("opt-in native preview")
	}
	w := isolatedPaintWindow(t, 144)
	w.noTransitions = false
	root := t.TempDir()
	a, err := bridge.New(bridge.Options{Home: root, License: uiTestLicense(t, root), CodexHome: filepath.Join(root, ".codex"), Version: "3.1.0"})
	if err != nil {
		t.Fatal(err)
	}
	w.app = a
	defer a.Stop()
	w.client = &http.Client{}
	var mu sync.Mutex
	toggles := map[string]bool{"claudeEnabled": true, "codexEnabled": true, "grokEnabled": false, "antigravityEnabled": false, "workbuddyEnabled": false}
	w.client.Transport = previewTransport(func(r *http.Request) (*http.Response, error) {
		mu.Lock()
		defer mu.Unlock()
		out := map[string]any{"ok": true}
		if strings.HasPrefix(r.URL.Path, "/api/toggle-") {
			field := strings.TrimPrefix(r.URL.Path, "/api/toggle-") + "Enabled"
			toggles[field] = !toggles[field]
			out = map[string]any{field: toggles[field]}
		} else if r.URL.Path == "/api/appearance" {
			_ = json.NewDecoder(r.Body).Decode(&out)
		}
		data, _ := json.Marshal(out)
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(data))}, nil
	})
	if err := w.addTray(); err != nil {
		t.Fatal(err)
	}
	proc("SetWindowTextW", w.Handle, uintptr(unsafe.Pointer(wide("TokenX · isolated Windows preview"))))
	w.render()
	deadline := time.Now().Add(5 * time.Minute)
	fmt.Println("Isolated Windows preview ready; auto-closes in five minutes.")
	for time.Now().Before(deadline) && proc("IsWindow", w.Handle) != 0 {
		var msg message
		if proc("PeekMessageW", uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 1) != 0 {
			if msg.Message == 0x12 {
				break
			}
			if msg.Message == 0x100 && msg.WParam == 0x77 {
				w.trayMenu() // F8 opens the actual tray popup in this test only.
				continue
			}
			if proc("IsDialogMessageW", w.Handle, uintptr(unsafe.Pointer(&msg))) == 0 {
				proc("TranslateMessage", uintptr(unsafe.Pointer(&msg)))
				proc("DispatchMessageW", uintptr(unsafe.Pointer(&msg)))
			}
		} else {
			time.Sleep(time.Millisecond)
		}
	}
}

func TestWorkBuddyOnlyNativeCreditStateAndCapture(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	w.status["codexEnabled"] = false
	w.status["claudeEnabled"] = false
	w.status["workbuddyEnabled"] = true
	w.status["workbuddyEffectiveActive"] = true
	w.status["quota"] = map[string]any{"mode": "credits", "usedCredits": 1234.56, "creditLimit": 5000, "remainingCredits": 3765.44, "lastSyncedAgoSeconds": 4}
	w.render()
	flushNativePaint(w)
	if !anyServiceActive(w.status) || serviceState(w.status, "workbuddy") != "Active" || proc("IsWindowEnabled", w.control(idOpenWorkBuddy)) == 0 {
		t.Fatal("WorkBuddy-only state missing or disabled")
	}
	if dir := os.Getenv("TOKENX_UI_CAPTURE_DIR"); dir != "" {
		f, err := os.Create(filepath.Join(dir, "native-workbuddy-credit.png"))
		if err != nil {
			t.Fatal(err)
		}
		err = png.Encode(f, captureClient(t, w.Handle, 400, dashboardHeight))
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
}
