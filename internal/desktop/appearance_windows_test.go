//go:build windows

package desktop

import (
	"bytes"
	"image"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
	"unsafe"
)

func TestWindowsAntigravityArtworkPreservesGrantedColors(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	services := statusObject(w.status["services"])
	for _, theme := range []string{"dark", "light"} {
		w.status["appearance"] = theme
		services["antigravity"] = true
		w.status["antigravityEnabled"] = true
		w.status["antigravityEffectiveActive"] = true
		w.render()
		flushNativePaint(w)
		if proc("IsWindowEnabled", w.control(idOpenAntigravity)) == 0 {
			t.Fatal("granted active Antigravity launch is disabled")
		}
		active := captureClient(t, w.control(idOpenAntigravity), 32, 32)
		artwork := w.artworkAt("antigravity", 20)
		box := w.visualBounds(idOpenAntigravity)
		background := w.surface.NRGBAAt(int(box.X)+16, int(box.Y)+16)
		reference := image.NewNRGBA(artwork.Bounds())
		draw.Draw(reference, reference.Bounds(), image.NewUniform(background), image.Point{}, draw.Src)
		draw.Draw(reference, reference.Bounds(), artwork, image.Point{}, draw.Over)
		for y := 0; y < 20; y++ {
			for x := 0; x < 20; x++ {
				got, want := active.NRGBAAt(x+6, y+6), reference.NRGBAAt(x, y)
				for _, delta := range []int{int(got.R) - int(want.R), int(got.G) - int(want.G), int(got.B) - int(want.B)} {
					if delta < -1 || delta > 1 {
						t.Fatalf("%s granted icon dims original artwork at (%d,%d): got %v want %v", theme, x, y, got, want)
					}
				}
			}
		}

		w.status["antigravityEnabled"] = false
		w.status["antigravityEffectiveActive"] = false
		w.render()
		flushNativePaint(w)
		paused := captureClient(t, w.control(idOpenAntigravity), 32, 32)
		if !bytes.Equal(active.Pix, paused.Pix) {
			t.Fatalf("%s granted paused icon changed its brand colors", theme)
		}
		if proc("IsWindowEnabled", w.control(idOpenAntigravity)) != 0 {
			t.Fatal("paused Antigravity launch should remain disabled")
		}

		services["antigravity"] = false
		w.render()
		flushNativePaint(w)
		denied := captureClient(t, w.control(idOpenAntigravity), 32, 32)
		if bytes.Equal(active.Pix, denied.Pix) {
			t.Fatalf("%s unavailable icon lost its distinct appearance", theme)
		}
		if proc("IsWindowEnabled", w.control(idAntigravity)) != 0 || proc("IsWindowEnabled", w.control(idOpenAntigravity)) != 0 {
			t.Fatal("unavailable Antigravity controls remain interactive")
		}
		if output := os.Getenv("TOKENX_UI_CAPTURE_DIR"); output != "" {
			if err := os.MkdirAll(output, 0700); err != nil {
				t.Fatal(err)
			}
			for name, frame := range map[string]*image.NRGBA{"active": active, "paused": paused, "unavailable": denied} {
				f, err := os.Create(filepath.Join(output, "antigravity-"+theme+"-"+name+".png"))
				if err != nil {
					t.Fatal(err)
				}
				err = png.Encode(f, frame)
				f.Close()
				if err != nil {
					t.Fatal(err)
				}
			}
		}
	}
}

func captureClient(t *testing.T, hwnd uintptr, width, height int) *image.NRGBA {
	return captureWindowPixels(t, hwnd, width, height, true)
}

func captureWindowPixels(t *testing.T, hwnd uintptr, width, height int, print bool) *image.NRGBA {
	t.Helper()
	dc := proc("GetDC", hwnd)
	defer proc("ReleaseDC", hwnd, dc)
	mem, _, _ := gdi.NewProc("CreateCompatibleDC").Call(dc)
	defer gdi.NewProc("DeleteDC").Call(mem)
	header := struct {
		Size                   uint32
		Width, Height          int32
		Planes, Bits           uint16
		Compression, ImageSize uint32
		X, Y                   int32
		Used, Important        uint32
	}{Size: 40, Width: int32(width), Height: -int32(height), Planes: 1, Bits: 32}
	var pixels uintptr
	bitmap, _, _ := gdi.NewProc("CreateDIBSection").Call(dc, uintptr(unsafe.Pointer(&header)), 0, uintptr(unsafe.Pointer(&pixels)), 0, 0)
	if bitmap == 0 || pixels == 0 {
		t.Fatal("could not create native capture bitmap")
	}
	defer gdi.NewProc("DeleteObject").Call(bitmap)
	old, _, _ := gdi.NewProc("SelectObject").Call(mem, bitmap)
	defer gdi.NewProc("SelectObject").Call(mem, old)
	if print {
		proc("SendMessageW", hwnd, 0x317, mem, 0x14)
	} else {
		gdi.NewProc("BitBlt").Call(mem, 0, 0, uintptr(width), uintptr(height), dc, 0, 0, 0xcc0020)
	}
	gdi.NewProc("GdiFlush").Call()
	im := image.NewNRGBA(image.Rect(0, 0, width, height))
	kernel.NewProc("RtlMoveMemory").Call(uintptr(unsafe.Pointer(&im.Pix[0])), pixels, uintptr(len(im.Pix)))
	for i := 0; i < len(im.Pix); i += 4 {
		im.Pix[i], im.Pix[i+2], im.Pix[i+3] = im.Pix[i+2], im.Pix[i], 255
	}
	return im
}
func TestNativeAppearanceMatchesTokenXInterface(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if active != nil {
		t.Fatal("another native window owns this process")
	}
	w := &Window{dpi: 96, view: "idle", noTransitions: true, phase: 1.25, settings: map[string]any{"startAtLogin": false, "closeToTray": true}, status: map[string]any{
		"ready": true, "version": "3.0.0", "connected": true, "verified": true, "codexEnabled": true, "effectiveActive": true, "claudeEnabled": false, "grokEnabled": false,
		"services": map[string]any{"codex": true, "claude": true, "grok": true}, "desktopLaunchSupported": true, "claudeDesktopLaunchSupported": true, "grokDesktopLaunchSupported": true,
		"usage": map[string]any{"tracked": true, "usedSeconds": float64(3780), "limitSeconds": float64(7200), "remainingSeconds": float64(3420), "resetTime": "00:00", "lastSyncedAgoSeconds": float64(4)},
		"quota": map[string]any{"mode": "time"}, "licenseExpiresAt": float64(1798718400)}}
	if err := w.loadArtwork(); err != nil {
		t.Fatal(err)
	}
	active = w
	defer func() { active = nil }()
	w.fonts()
	for name, font := range map[string]uintptr{"body": w.font, "button": w.bold, "value": w.heading} {
		dc, _, _ := gdi.NewProc("CreateCompatibleDC").Call(0)
		gdi.NewProc("SelectObject").Call(dc, font)
		face := make([]uint16, 128)
		gdi.NewProc("GetTextFaceW").Call(dc, 128, uintptr(unsafe.Pointer(&face[0])))
		got := syscall.UTF16ToString(face)
		gdi.NewProc("DeleteDC").Call(dc)
		if got != "Segoe UI" {
			t.Fatalf("%s font resolved to %q", name, got)
		}
	}
	class := windowClass{Procedure: syscall.NewCallback(windowProc), Name: wide("TokenXAppearanceTest")}
	class.Size = uint32(unsafe.Sizeof(class))
	if proc("RegisterClassExW", uintptr(unsafe.Pointer(&class))) == 0 {
		t.Fatal("could not register isolated UI test class")
	}
	defer proc("UnregisterClassW", uintptr(unsafe.Pointer(class.Name)), 0)
	w.Handle = proc("CreateWindowExW", 0, uintptr(unsafe.Pointer(class.Name)), uintptr(unsafe.Pointer(wide("Isolated TokenX UI test"))), 0x82000000, 0, 0, 400, dashboardHeight, 0, 0, 0, 0)
	if w.Handle == 0 {
		t.Fatal("could not create isolated native UI")
	}
	defer func() {
		proc("DestroyWindow", w.Handle)
		var m message
		for proc("PeekMessageW", uintptr(unsafe.Pointer(&m)), 0, 0x12, 0x12, 1) != 0 {
		}
	}()
	if err := w.build(); err != nil {
		t.Fatal(err)
	}
	if w.control(idConnect) != 0 || w.control(idTokenView) != 0 {
		t.Fatal("GitHub login controls leaked into TokenX")
	}
	for _, view := range []string{"starting", "idle", "connected", "settings"} {
		w.view = view
		w.render()
		if view == "idle" {
			if proc("GetWindowLongW", w.control(idToken), ^uintptr(15))&0x10000000 == 0 || proc("GetWindowLongW", w.control(idLogin), ^uintptr(15))&0x10000000 == 0 {
				t.Fatal("activation form missing")
			}
			if proc("IsWindowEnabled", w.control(idLogin)) != 0 {
				t.Fatal("empty activation code can submit")
			}
			if proc("GetWindowLongW", w.control(idToken), ^uintptr(15))&0x20 == 0 {
				t.Fatal("activation code is not protected")
			}
		}
		if view == "connected" {
			for id, want := range map[int]visualRect{idCodex: {299, 96, 44, 24}, idClaude: {299, 142, 44, 24}, idGrok: {299, 188, 44, 24}, idAntigravity: {299, 234, 44, 24}, idWorkBuddy: {299, 280, 44, 24}, idOpenCodex: {57, 92, 32, 32}, idOpenClaude: {57, 138, 32, 32}, idOpenGrok: {57, 184, 32, 32}, idOpenAntigravity: {57, 230, 32, 32}, idOpenWorkBuddy: {57, 276, 32, 32}, idDisconnect: {60, 475, 280, 44}, idInbox: {309, 29, 29, 29}, idUpdate: {343, 29, 29, 29}} {
				if got := w.visualBounds(id); got != want {
					t.Fatalf("TokenX DOM geometry changed id=%d got=%+v want=%+v", id, got, want)
				}
			}
			if w.visualBounds(idLogin) != w.visualBounds(idDisconnect) {
				t.Fatal("Connect and Disconnect moved")
			}
		}
		if output := os.Getenv("TOKENX_UI_CAPTURE_DIR"); output != "" {
			if err := os.MkdirAll(output, 0700); err != nil {
				t.Fatal(err)
			}
			f, err := os.Create(filepath.Join(output, "native-"+view+".png"))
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
	w.view = "connected"
	w.status["services"] = map[string]any{"codex": true, "claude": false, "grok": false}
	w.render()
	if proc("IsWindowEnabled", w.control(idClaude)) != 0 || proc("IsWindowEnabled", w.control(idOpenClaude)) != 0 {
		t.Fatal("unavailable service remains interactive")
	}
	w.status["verified"] = false
	w.render()
	if anyServiceActive(w.status) || serviceState(w.status, "codex") != "Verification paused" {
		t.Fatal("verification lease ignored")
	}
	for _, dpi := range []int{96, 120, 144, 168, 192, 240, 288} {
		w.dpi = dpi
		w.fonts()
		w.fixedSize(0, 0)
		w.render()
		var client rect
		proc("GetClientRect", w.Handle, uintptr(unsafe.Pointer(&client)))
		if int(client.Right) != 400*dpi/96 || int(client.Bottom) != dashboardHeight*dpi/96 {
			t.Fatalf("DPI scaling changed canvas %d: %+v", dpi, client)
		}
		if box := w.visualBounds(idDisconnect); dashboardHeight-(box.Y+box.H) != 31 {
			t.Fatal("incorrect bottom inset below Disconnect")
		}
	}
}

func TestWindowsWorkBuddyArtworkPreservesGrantedColors(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	services := statusObject(w.status["services"])
	for _, theme := range []string{"dark", "light"} {
		w.status["appearance"] = theme
		services["workbuddy"] = true
		w.status["workbuddyEnabled"] = true
		w.status["workbuddyEffectiveActive"] = true
		w.render()
		flushNativePaint(w)
		if proc("IsWindowEnabled", w.control(idOpenWorkBuddy)) == 0 {
			t.Fatal("granted active WorkBuddy launch is disabled")
		}
		active := captureClient(t, w.control(idOpenWorkBuddy), 32, 32)
		artwork := w.artworkAt("workbuddy", 30)
		box := w.visualBounds(idOpenWorkBuddy)
		background := w.surface.NRGBAAt(int(box.X)+16, int(box.Y)+16)
		reference := image.NewNRGBA(artwork.Bounds())
		draw.Draw(reference, reference.Bounds(), image.NewUniform(background), image.Point{}, draw.Src)
		draw.Draw(reference, reference.Bounds(), artwork, image.Point{}, draw.Over)
		for y := 0; y < 30; y++ {
			for x := 0; x < 30; x++ {
				got, want := active.NRGBAAt(x+1, y+1), reference.NRGBAAt(x, y)
				for _, delta := range []int{int(got.R) - int(want.R), int(got.G) - int(want.G), int(got.B) - int(want.B)} {
					if delta < -1 || delta > 1 {
						t.Fatalf("%s granted icon dims original artwork at (%d,%d): got %v want %v", theme, x, y, got, want)
					}
				}
			}
		}

		w.status["workbuddyEnabled"] = false
		w.status["workbuddyEffectiveActive"] = false
		w.render()
		flushNativePaint(w)
		paused := captureClient(t, w.control(idOpenWorkBuddy), 32, 32)
		if !bytes.Equal(active.Pix, paused.Pix) {
			t.Fatalf("%s granted paused icon changed its brand colors", theme)
		}
		if proc("IsWindowEnabled", w.control(idOpenWorkBuddy)) != 0 {
			t.Fatal("paused WorkBuddy launch should remain disabled")
		}

		services["workbuddy"] = false
		w.render()
		flushNativePaint(w)
		denied := captureClient(t, w.control(idOpenWorkBuddy), 32, 32)
		if bytes.Equal(active.Pix, denied.Pix) {
			t.Fatalf("%s unavailable icon lost its distinct appearance", theme)
		}
		if proc("IsWindowEnabled", w.control(idWorkBuddy)) != 0 || proc("IsWindowEnabled", w.control(idOpenWorkBuddy)) != 0 {
			t.Fatal("unavailable WorkBuddy controls remain interactive")
		}
		if output := os.Getenv("TOKENX_UI_CAPTURE_DIR"); output != "" {
			if err := os.MkdirAll(output, 0700); err != nil {
				t.Fatal(err)
			}
			for name, frame := range map[string]*image.NRGBA{"active": active, "paused": paused, "unavailable": denied} {
				f, err := os.Create(filepath.Join(output, "workbuddy-"+theme+"-"+name+".png"))
				if err != nil {
					t.Fatal(err)
				}
				err = png.Encode(f, frame)
				f.Close()
				if err != nil {
					t.Fatal(err)
				}
			}
		}
	}
}

func TestWindowsWorkBuddyHoverKeepsTileBorderAndSharedGlow(t *testing.T) {
	w := isolatedPaintWindow(t, 96)
	w.status["workbuddyEnabled"] = true
	w.status["workbuddyEffectiveActive"] = true
	w.render()
	capture := func(hover bool) (edge, glow [4]uint8) {
		for i := range w.controls {
			if w.controls[i].id == idOpenWorkBuddy {
				w.controls[i].hover = hover
			}
		}
		w.staticSurface, w.surface = nil, nil
		w.rebuildSurface()
		box := w.visualBounds(idOpenWorkBuddy)
		a := w.surface.NRGBAAt(int(box.X), int(box.Y)+16)
		b := w.surface.NRGBAAt(int(box.X)-4, int(box.Y)+16)
		return [4]uint8{a.R, a.G, a.B, a.A}, [4]uint8{b.R, b.G, b.B, b.A}
	}
	baseEdge, baseGlow := capture(false)
	hoverEdge, hoverGlow := capture(true)
	if baseEdge == hoverEdge || baseGlow == hoverGlow {
		t.Fatal("enabled WorkBuddy lost visible border interpolation or shared glow")
	}
	w.status["workbuddyEnabled"] = false
	w.status["workbuddyEffectiveActive"] = false
	w.render()
	baseEdge, baseGlow = capture(false)
	hoverEdge, hoverGlow = capture(true)
	if baseEdge != hoverEdge || baseGlow != hoverGlow {
		t.Fatal("paused WorkBuddy shows a hover border or glow")
	}
}
