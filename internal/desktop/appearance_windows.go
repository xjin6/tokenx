//go:build windows

package desktop

import (
	"bytes"
	"fmt"
	"image"
	"image/draw"
	"image/png"
	"math"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"github.com/xjin6/tokenx/assets"
)

type palette struct {
	background, text, muted, panel, border, button, hover, input uint32
	accent, secondary, danger, toggle, on, knob, tile, badge     uint32
	connected, disconnected                                      uint32
}

func colorRef(rgb uint32) uintptr {
	return uintptr(rgb&0xff)<<16 | uintptr(rgb&0xff00) | uintptr(rgb>>16)
}

func themePalette(dark, high bool) palette {
	if high {
		system := func(index uintptr) uint32 {
			ref := uint32(proc("GetSysColor", index))
			return ref&0xff<<16 | ref&0xff00 | ref>>16
		}
		bg, fg, face, accent := system(5), system(8), system(15), system(13)
		return palette{bg, fg, fg, bg, fg, face, face, bg, accent, accent, fg, bg, accent, system(14), face, bg, fg, fg}
	}
	c := windowsSolidTheme(dark)
	background := c.Base
	panel := visualMix(background, c.Panel.RGB, c.Panel.A)
	return palette{background, c.Foreground, c.Muted, panel, visualMix(panel, c.PanelBorder.RGB, c.PanelBorder.A), visualMix(background, c.Button.RGB, c.Button.A), visualMix(background, c.ButtonHover.RGB, c.ButtonHover.A), visualMix(background, c.Code.RGB, c.Code.A), c.Accent, c.Secondary, c.Danger, c.Toggle, c.On, 0xffffff, visualMix(panel, c.Tile.RGB, c.Tile.A), visualMix(panel, c.Badge.RGB, c.Badge.A), c.Dot, c.DotGray}
}

func (w *Window) loadArtwork() error {
	w.artwork = map[string]image.Image{}
	w.scaledArtwork = map[artworkKey]*image.NRGBA{}
	for name, data := range map[string][]byte{"wordmark": assets.Wordmark, "github": assets.GitHub, "claude": assets.Claude, "codex": assets.Codex, "codex-menu": assets.CodexMenu, "grok": assets.Grok, "antigravity": assets.Antigravity, "workbuddy": assets.WorkBuddy, "workbuddy-menu": assets.WorkBuddyMenu, "theme-sun": assets.ThemeSun, "theme-moon": assets.ThemeMoon} {
		im, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			return fmt.Errorf("load %s artwork: %w", name, err)
		}
		pixels := image.NewNRGBA(im.Bounds())
		draw.Draw(pixels, pixels.Bounds(), im, im.Bounds().Min, draw.Src)
		w.artwork[name] = pixels
		if name == "claude" || name == "codex" || name == "grok" || name == "antigravity" || name == "workbuddy" {
			visible := image.Rectangle{}
			for y := pixels.Rect.Min.Y; y < pixels.Rect.Max.Y; y++ {
				for x := pixels.Rect.Min.X; x < pixels.Rect.Max.X; x++ {
					if pixels.NRGBAAt(x, y).A > 0 {
						visible = visible.Union(image.Rect(x, y, x+1, y+1))
					}
				}
			}
			if !visible.Empty() {
				cropped := pixels.SubImage(visible)
				side := max(visible.Dx(), visible.Dy())
				menu := image.NewNRGBA(image.Rect(0, 0, side, side))
				offset := image.Pt((side-visible.Dx())/2, (side-visible.Dy())/2)
				draw.Draw(menu, image.Rectangle{Min: offset, Max: offset.Add(visible.Size())}, cropped, visible.Min, draw.Src)
				w.artwork["menu-"+name] = menu
			}
		}
	}
	return nil
}

func (w *Window) tokenValue() string {
	buffer := make([]uint16, 8193)
	proc("GetWindowTextW", w.control(idToken), uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
	return strings.TrimSpace(syscall.UTF16ToString(buffer))
}

func (w *Window) usage() (float64, float64, bool) {
	u, q := object(w.status["usage"]), object(w.status["quota"])
	used, total := u["usedSeconds"], u["limitSeconds"]
	if q["mode"] == "credits" {
		used, total = q["usedCredits"], q["creditLimit"]
	}
	n, nOK := statusNumber(used)
	d, dOK := statusNumber(total)
	return n, d, nOK && dOK && d > 0
}

func credits(value float64) string {
	parts := strings.SplitN(strconv.FormatFloat(value, 'f', -1, 64), ".", 2)
	for i := len(parts[0]) - 3; i > 0; i -= 3 {
		parts[0] = parts[0][:i] + "," + parts[0][i:]
	}
	return strings.Join(parts, ".")
}

func (w *Window) layout() {
	w.layoutOffset = w.pageOffset()
	dc := proc("GetDC", w.Handle)
	measure := func(value string) int {
		var extent point
		if dc == 0 {
			return len(value) * 7
		}
		old, _, _ := gdi.NewProc("SelectObject").Call(dc, w.small)
		gdi.NewProc("GetTextExtentPoint32W").Call(dc, uintptr(unsafe.Pointer(wide(value))), uintptr(len(syscall.StringToUTF16(value))-1), uintptr(unsafe.Pointer(&extent)))
		gdi.NewProc("SelectObject").Call(dc, old)
		return int(math.Ceil(float64(extent.X) * 96 / float64(w.dpi)))
	}
	w.tokenErrorShift, w.tokenErrorHeight = 0, 0
	w.tokenErrorLines = nil
	if (w.view == "idle" || w.view == "token") && w.tokenInvalid && w.notice != "" && w.pendingRecovery() == 0 {
		line := ""
		for _, word := range strings.Fields(w.notice) {
			next := word
			if line != "" {
				next = line + " " + word
			}
			if line != "" && measure(next) > 236 {
				w.tokenErrorLines = append(w.tokenErrorLines, line)
				line = word
			} else {
				line = next
			}
		}
		if line != "" {
			w.tokenErrorLines = append(w.tokenErrorLines, line)
		}
		w.tokenErrorHeight = 20 + 18*max(1, len(w.tokenErrorLines))
		w.tokenErrorShift = (10 + w.tokenErrorHeight) / 2
	}
	restoreY := 104
	for i := range w.controls {
		c := &w.controls[i]
		before := [4]int{c.x, c.y, c.w, c.h}
		if c.view == "restore" && provider(w.status, dashboardBridges[c.id-idRestoreFirst].field).phase == "pending_restore" {
			c.y = restoreY
			restoreY += 24
		}
		switch c.id {
		case idToken:
			c.y = 273 - w.tokenErrorShift
		case 4:
			c.y = 236 - w.tokenErrorShift
		case idLogin, idDisconnect:
			c.x, c.y, c.w, c.h = 60, 475, 280, 44
		case idCodex, idClaude, idGrok, idAntigravity, idWorkBuddy:
			index := map[int]int{idCodex: 0, idClaude: 1, idGrok: 2, idAntigravity: 3, idWorkBuddy: 4}[c.id]
			c.x, c.y, c.w, c.h = 299, 96+46*index, 44, 24
		case idOpenCodex, idOpenClaude, idOpenGrok, idOpenAntigravity, idOpenWorkBuddy:
			index := map[int]int{idOpenCodex: 0, idOpenClaude: 1, idOpenGrok: 2, idOpenAntigravity: 3, idOpenWorkBuddy: 4}[c.id]
			c.x, c.y, c.w, c.h = 57, 92+46*index, 32, 32
		case idUsageTitle:
			c.y = 334
		case idUsageSync:
			c.y = 335
		case idUsageAmount:
			c.y = 355
		case idUsageRemaining, idUsageReset:
			c.y = 400
		case idExpiryLabel:
			c.y = 433
		case idExpiry:
			c.y = 432
		case 12:
			c.x, c.y, c.w, c.h = 32, 335, 336, 60
			switch w.view {
			case "connected":
				c.y, c.h = 525, 20
			case "idle", "token":
				c.x, c.y, c.w, c.h = 92, 321-w.tokenErrorShift, 236, max(0, w.tokenErrorHeight-20)
			case "settings":
				c.y, c.h = 320, 36
			}
			if w.pendingRecovery() != 0 {
				c.x, c.y, c.w, c.h = 32, 68, 336, 32
			}
		}
		if c.view == "connected" {
			c.y += w.layoutOffset
		}
		if before != [4]int{c.x, c.y, c.w, c.h} {
			proc("MoveWindow", c.handle, uintptr(c.x*w.dpi/96), uintptr(c.y*w.dpi/96), uintptr(c.w*w.dpi/96), uintptr(c.h*w.dpi/96), 0)
		}
	}
	if dc != 0 {
		proc("ReleaseDC", w.Handle, dc)
	}
}

type paintStruct struct {
	DC              uintptr
	Erase           uint32
	Rect            rect
	Restore, Update uint32
	Reserved        [32]byte
}

type painter struct {
	w                *Window
	dc               uintptr
	originX, originY int
	fade             bool
	opacity          float64
	groupOpacity     float64
	groupBack        uint32
}

func blend(a, b uint32, fraction float64) uint32 {
	var out uint32
	for shift := uint(0); shift <= 16; shift += 8 {
		out |= uint32(float64((a>>shift)&255)*(1-fraction)+float64((b>>shift)&255)*fraction) << shift
	}
	return out
}

func keyboardNavigationMessage(msg uint32, key uintptr) bool {
	if msg != 0x100 && msg != 0x104 { // WM_KEYDOWN / WM_SYSKEYDOWN
		return false
	}
	switch key {
	case 0x09, 0x0d, 0x20, 0x25, 0x26, 0x27, 0x28: // Tab, Enter, Space, arrows
		return true
	}
	return false
}

func keyboardFocusRingVisible(keyboard bool, focused, target uintptr, enabled, cuesHidden bool) bool {
	return keyboard && enabled && !cuesHidden && focused != 0 && focused == target
}

func (w *Window) setKeyboardFocus(value bool) {
	if w.keyboardFocus == value {
		return
	}
	w.keyboardFocus = value
	w.surface, w.staticSurface = nil, nil
	if w.Handle != 0 {
		w.redrawDashboard()
	}
}

func (w *Window) syncAnimation() {
	on := w.view == "connected" && anyServiceActive(w.status) && !w.highContrast
	if w.view == "device" {
		on = true
	}
	for _, c := range w.controls {
		if !c.hoverAt.IsZero() && time.Since(c.hoverAt) < 200*time.Millisecond {
			on = true
		}
		if !c.pressAt.IsZero() && time.Since(c.pressAt) < 200*time.Millisecond {
			on = true
		}
	}
	for _, tr := range w.toggleTransitions {
		if !tr.at.IsZero() && time.Since(tr.at) < 300*time.Millisecond {
			on = true
		}
	}
	if !w.pageAt.IsZero() && time.Since(w.pageAt) < 400*time.Millisecond {
		on = true
	}
	if !w.usageAt.IsZero() && time.Since(w.usageAt) < 600*time.Millisecond {
		on = true
	}
	w.transitioning = w.transitioning || w.visualMoving()
	var enabled uint32 = 1
	proc("SystemParametersInfoW", 0x1042, 0, uintptr(unsafe.Pointer(&enabled)), 0) // SPI_GETCLIENTAREAANIMATION
	w.reducedMotion = enabled == 0
	animate := !w.noTransitions && on && enabled != 0 && w.view != "quitting" && proc("IsWindowVisible", w.Handle) != 0 && proc("IsIconic", w.Handle) == 0
	if animate && !w.animation {
		proc("SetTimer", w.Handle, 2, 50, 0)
	} else if !animate && w.animation {
		proc("KillTimer", w.Handle, 2)
	}
	w.animation = animate
}

func (p painter) s(n int) uintptr { return uintptr(int64(n * p.w.dpi / 96)) }

func (p painter) fill(x, y, width, height int, rgb uint32) {
	brush, _, _ := gdi.NewProc("CreateSolidBrush").Call(colorRef(rgb))
	defer gdi.NewProc("DeleteObject").Call(brush)
	r := rect{int32(p.s(x)), int32(p.s(y)), int32(p.s(x + width)), int32(p.s(y + height))}
	proc("FillRect", p.dc, uintptr(unsafe.Pointer(&r)), brush)
}

func (p painter) round(x, y, width, height, radius int, fill, border uint32) {
	outer, _, _ := gdi.NewProc("CreateSolidBrush").Call(colorRef(border))
	inner, _, _ := gdi.NewProc("CreateSolidBrush").Call(colorRef(fill))
	pen, _, _ := gdi.NewProc("GetStockObject").Call(8)
	oldBrush, _, _ := gdi.NewProc("SelectObject").Call(p.dc, outer)
	oldPen, _, _ := gdi.NewProc("SelectObject").Call(p.dc, pen)
	// Penless GDI RoundRect omits the final pixel row and column.
	left, top, right, bottom := p.s(x), p.s(y), p.s(x+width)+1, p.s(y+height)+1
	stroke := uintptr(max(1, (p.w.dpi+48)/96))
	diameter := p.s(radius * 2)
	gdi.NewProc("RoundRect").Call(p.dc, left, top, right, bottom, diameter, diameter)
	if right > left+2*stroke && bottom > top+2*stroke {
		gdi.NewProc("SelectObject").Call(p.dc, inner)
		insetDiameter := uintptr(max(0, int(diameter)-2*int(stroke)))
		gdi.NewProc("RoundRect").Call(p.dc, left+stroke, top+stroke, right-stroke, bottom-stroke, insetDiameter, insetDiameter)
	}
	gdi.NewProc("SelectObject").Call(p.dc, oldBrush)
	gdi.NewProc("SelectObject").Call(p.dc, oldPen)
	gdi.NewProc("DeleteObject").Call(outer)
	gdi.NewProc("DeleteObject").Call(inner)
}

func (p painter) line(x1, y1, x2, y2, width int, rgb uint32) {
	pen, _, _ := gdi.NewProc("CreatePen").Call(0, p.s(width), colorRef(rgb))
	old, _, _ := gdi.NewProc("SelectObject").Call(p.dc, pen)
	gdi.NewProc("MoveToEx").Call(p.dc, p.s(x1), p.s(y1), 0)
	gdi.NewProc("LineTo").Call(p.dc, p.s(x2), p.s(y2))
	gdi.NewProc("SelectObject").Call(p.dc, old)
	gdi.NewProc("DeleteObject").Call(pen)
}

func (p painter) text(value string, x, y, width, height int, font uintptr, rgb uint32, flags uintptr) {
	if p.fade {
		bg := visualRGB(p.w.surface.NRGBAAt((p.originX+x+width/2)*p.w.dpi/96, (p.originY+y+height/2)*p.w.dpi/96))
		rgb = visualMix(bg, rgb, p.opacity)
	}
	gdi.NewProc("SelectObject").Call(p.dc, font)
	gdi.NewProc("SetTextColor").Call(p.dc, colorRef(rgb))
	gdi.NewProc("SetBkMode").Call(p.dc, 1)
	r := rect{int32(p.s(x)), int32(p.s(y)), int32(p.s(x + width)), int32(p.s(y + height))}
	if proc("SendMessageW", p.w.Handle, 0x129, 0, 0)&2 != 0 {
		flags |= 0x100000
	}
	proc("DrawTextW", p.dc, uintptr(unsafe.Pointer(wide(value))), ^uintptr(0), uintptr(unsafe.Pointer(&r)), flags)
}

func (p painter) gradient(x, y, width, height int) {
	type vertex struct {
		X, Y                    int32
		Red, Green, Blue, Alpha uint16
	}
	v := func(x, y int, rgb uint32) vertex {
		return vertex{int32(p.s(x)), int32(p.s(y)), uint16(rgb>>16) << 8, uint16(rgb>>8) << 8, uint16(rgb) << 8, 0xff00}
	}
	vertices := [2]vertex{v(x, y, p.w.palette.accent), v(x+width, y+height, p.w.palette.secondary)}
	mesh := [2]uint32{0, 1}
	syscall.NewLazyDLL("msimg32.dll").NewProc("GradientFill").Call(p.dc, uintptr(unsafe.Pointer(&vertices[0])), 2, uintptr(unsafe.Pointer(&mesh[0])), 1, 0)
}

func (p painter) gradientText(value string, x, y, width, height int, font uintptr) {
	mem, _, _ := gdi.NewProc("CreateCompatibleDC").Call(p.dc)
	defer gdi.NewProc("DeleteDC").Call(mem)
	header := struct {
		Size                   uint32
		Width, Height          int32
		Planes, Bits           uint16
		Compression, ImageSize uint32
		X, Y                   int32
		Used, Important        uint32
	}{Size: 40, Width: int32(p.s(width)), Height: -int32(p.s(height)), Planes: 1, Bits: 32}
	var pixels uintptr
	bitmap, _, _ := gdi.NewProc("CreateDIBSection").Call(p.dc, uintptr(unsafe.Pointer(&header)), 0, uintptr(unsafe.Pointer(&pixels)), 0, 0)
	if bitmap == 0 || pixels == 0 {
		p.w.notice = "Windows could not render the gradient text."
		p.text(value, x, y, width, height, font, p.w.palette.text, 0x824)
		return
	}
	old, _, _ := gdi.NewProc("SelectObject").Call(mem, bitmap)
	defer func() {
		gdi.NewProc("SelectObject").Call(mem, old)
		gdi.NewProc("DeleteObject").Call(bitmap)
	}()
	mask := painter{w: p.w, dc: mem}
	mask.fill(0, 0, width, height, 0)
	gdi.NewProc("SelectObject").Call(mem, font)
	extra, _, _ := gdi.NewProc("GetTextCharacterExtra").Call(p.dc)
	gdi.NewProc("SetTextCharacterExtra").Call(mem, extra)
	gdi.NewProc("SetTextColor").Call(mem, 0xffffff)
	gdi.NewProc("SetBkMode").Call(mem, 1)
	gdi.NewProc("TextOutW").Call(mem, 0, 0, uintptr(unsafe.Pointer(wide(value))), uintptr(len(syscall.StringToUTF16(value))-1))
	gdi.NewProc("GdiFlush").Call()
	data := make([]byte, int(header.Width)*int(-header.Height)*4)
	kernel.NewProc("RtlMoveMemory").Call(uintptr(unsafe.Pointer(&data[0])), pixels, uintptr(len(data)))
	for row := 0; row < int(-header.Height); row++ {
		for column := 0; column < int(header.Width); column++ {
			index := (row*int(header.Width) + column) * 4
			alpha := (uint32(data[index]) + uint32(data[index+1]) + uint32(data[index+2])) / 3
			if p.fade {
				alpha = uint32(math.Round(float64(alpha) * p.opacity))
			}
			bg := visualRGB(p.w.surface.NRGBAAt((p.originX+x)*p.w.dpi/96+column, (p.originY+y)*p.w.dpi/96+row))
			t := float64(column+row) / float64(int(header.Width)+int(-header.Height))
			for channel := 0; channel < 3; channel++ {
				shift := uint(channel * 8)
				start, end := (p.w.palette.accent>>shift)&255, (p.w.palette.secondary>>shift)&255
				rgb := uint32(float64(start)*(1-t) + float64(end)*t)
				data[index+channel] = byte((rgb*alpha + ((bg>>shift)&255)*(255-alpha)) / 255)
			}
		}
	}
	gdi.NewProc("StretchDIBits").Call(p.dc, p.s(x), p.s(y), p.s(width), p.s(height), 0, 0, uintptr(header.Width), uintptr(-header.Height),
		uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Pointer(&header)), 0, 0xcc0020)
}

func (p painter) artwork(name string, x, y, size int, bg, tint uint32, mask bool) {
	p.artworkRect(name, x, y, size, size, bg, tint, mask)
}
func (p painter) artworkRect(name string, x, y, width, height int, bg, tint uint32, mask bool) {
	im := p.w.artworkRectAt(name, width*p.w.dpi/96, height*p.w.dpi/96)
	bounds := im.Bounds()
	data := make([]byte, bounds.Dx()*bounds.Dy()*4)
	for y := 0; y < bounds.Dy(); y++ {
		for x := 0; x < bounds.Dx(); x++ {
			c := im.NRGBAAt(x, y)
			if p.fade {
				c.A = uint8(math.Round(float64(c.A) * p.opacity))
			}
			rgb := uint32(c.R)<<16 | uint32(c.G)<<8 | uint32(c.B)
			if mask {
				rgb = tint
			}
			if p.groupOpacity > 0 {
				rgb = visualMix(p.groupBack, rgb, p.groupOpacity)
			}
			offset := (y*bounds.Dx() + x) * 4
			for channel := 0; channel < 3; channel++ {
				shift := uint(channel * 8)
				foreground, background := (rgb>>shift)&0xff, (bg>>shift)&0xff
				data[offset+channel] = byte((foreground*uint32(c.A) + background*(255-uint32(c.A))) / 255)
			}
		}
	}
	header := struct {
		Size                   uint32
		Width, Height          int32
		Planes, Bits           uint16
		Compression, ImageSize uint32
		X, Y                   int32
		Used, Important        uint32
	}{Size: 40, Width: int32(bounds.Dx()), Height: -int32(bounds.Dy()), Planes: 1, Bits: 32}
	gdi.NewProc("SetStretchBltMode").Call(p.dc, 4)
	gdi.NewProc("SetBrushOrgEx").Call(p.dc, 0, 0, 0)
	gdi.NewProc("StretchDIBits").Call(p.dc, p.s(x), p.s(y), p.s(width), p.s(height), 0, 0, uintptr(bounds.Dx()), uintptr(bounds.Dy()),
		uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Pointer(&header)), 0, 0xcc0020)
}

var dashboardBridges = []struct {
	name, field, supportField string
	openID, toggleID          int
}{
	{"Codex", "codexEnabled", "desktopLaunchSupported", idOpenCodex, idCodex},
	{"Claude", "claudeEnabled", "claudeDesktopLaunchSupported", idOpenClaude, idClaude},
	{"Grok", "grokEnabled", "grokDesktopLaunchSupported", idOpenGrok, idGrok},
	{"Antigravity", "antigravityEnabled", "antigravityDesktopLaunchSupported", idOpenAntigravity, idAntigravity},
	{"WorkBuddy", "workbuddyEnabled", "workbuddyDesktopLaunchSupported", idOpenWorkBuddy, idWorkBuddy},
}

func bridgeToggleIndex(path string) int {
	key, ok := strings.CutPrefix(path, "/api/toggle-")
	if !ok {
		key, ok = strings.CutPrefix(path, "/api/cancel-")
	}
	if !ok {
		return -1
	}
	for i, row := range dashboardBridges {
		if strings.EqualFold(strings.TrimSuffix(row.field, "Enabled"), key) {
			return i
		}
	}
	return -1
}

func bridgeToggleFailureLabel(enabled bool, message string) string {
	value := strings.ToLower(message)
	switch {
	case strings.Contains(value, "no verified") && strings.Contains(value, "workbuddy"):
		return launchMessages["provider_not_installed"]
	case strings.Contains(value, "unsupported installation"):
		return "Unsupported app"
	case strings.Contains(value, "no_workbuddy_models"), strings.Contains(value, "no available") && strings.Contains(value, "model"):
		return "No models"
	case strings.Contains(value, "config"), strings.Contains(value, "models.json"), strings.Contains(value, "profile"):
		return "Config failed"
	case strings.Contains(value, "network"), strings.Contains(value, "timeout"), strings.Contains(value, "timed out"), strings.Contains(value, "connection"), strings.Contains(value, "eof"):
		return "Network failed"
	case enabled:
		return "Pause failed"
	default:
		return "Enable failed"
	}
}

func (w *Window) bridgeLauncherEnabled(id int) bool {
	if w.status["connected"] != true {
		return false
	}
	for i, row := range dashboardBridges {
		if row.openID == id {
			return w.providerActions[i].path == "" && serviceActive(w.status, strings.TrimSuffix(row.field, "Enabled")) && w.status[row.supportField] == true
		}
	}
	return false
}

func (w *Window) bridgeRowState(index int) (label, kind string) {
	if index < 0 || index >= len(dashboardBridges) {
		return "Paused", "paused"
	}
	row := dashboardBridges[index]
	name := strings.TrimSuffix(row.field, "Enabled")
	if !serviceAllowed(w.status, name) && provider(w.status, row.field).phase != "pending_restore" {
		return "Unavailable", "paused"
	}
	if w.busy && w.pendingLaunchID == row.openID {
		return "Opening…", "opening"
	}
	state := provider(w.status, row.field)
	if action := w.providerActions[index]; action.path != "" {
		if strings.HasPrefix(action.path, "/api/cancel-") {
			return launchMessages["provider_cancelling"], "opening"
		}
		if state.phase == "pending_restore" || state.active() {
			return "Restoring…", "opening"
		}
		if state.phase != "preparing" {
			return "Preparing…", "opening"
		}
	}
	if state.phase == "pending_restore" || state.phase == "failed" || state.phase == "preparing" {
		return state.label()
	}
	if notice, ok := w.launches[row.openID]; ok {
		return notice.label, "error"
	}
	if label := w.toggleErrors[row.openID]; label != "" {
		return label, "error"
	}
	if state.phase == "needs_restart" {
		return state.label()
	}
	if _, detail := deviceIssue(w.status); detail != "" && serviceSelected(w.status, name) && !serviceActive(w.status, name) {
		return serviceState(w.status, name), "error"
	}
	if serviceActive(w.status, name) {
		return "Active", "active"
	}
	return serviceState(w.status, name), "paused"
}

func bridgeAccessibleLabel(name, status string) string {
	return name + ", " + strings.TrimSuffix(status, "…")
}

func (w *Window) syncBridgeAccessibility() {
	compatibility := ""
	if w.view == "connected" {
		compatibility = workBuddyCompatibilityHint(w.status)
	}
	for i, row := range dashboardBridges {
		label, _ := w.bridgeRowState(i)
		id := row.toggleID
		detail := ""
		if w.view == "connected" {
			state := provider(w.status, row.field)
			detail = state.detailLabel()
			name := strings.TrimSuffix(row.field, "Enabled")
			if serviceSelected(w.status, name) && !serviceActive(w.status, name) {
				if _, storage := deviceIssue(w.status); storage != "" {
					detail = storage
				}
			}
			if notice, ok := w.launches[row.openID]; ok && state.active() && notice.detail != "" {
				detail = notice.detail
			}
		}
		hint := detail
		if id == idWorkBuddy && compatibility != "" && serviceAllowed(w.status, "workbuddy") {
			if hint != "" {
				hint += "\r\n"
			}
			hint += compatibility
		}
		w.setProviderTooltip(i, hint)
		before := make([]uint16, 384)
		proc("GetWindowTextW", w.control(id), uintptr(unsafe.Pointer(&before[0])), uintptr(len(before)))
		value := bridgeAccessibleLabel(row.name, label)
		if hint != "" {
			value += ". " + strings.ReplaceAll(hint, "\r\n", ". ")
		}
		if syscall.UTF16ToString(before) == value {
			continue
		}
		w.setText(id, value)
		proc("NotifyWinEvent", 0x800e, w.control(id), ^uintptr(3), 0) // EVENT_OBJECT_VALUECHANGE / OBJID_CLIENT
	}
}

func (w *Window) paintWindow(dc uintptr) {
	var ps paintStruct
	if dc == 0 {
		dc = proc("BeginPaint", w.Handle, uintptr(unsafe.Pointer(&ps)))
		defer proc("EndPaint", w.Handle, uintptr(unsafe.Pointer(&ps)))
		if w.paintPulse(dc, ps.Rect) {
			return
		}
	}
	w.buffered(dc, 400, dashboardHeight, func(p painter) {
		p.backgroundSurface(0, 0, 400, dashboardHeight)
		if w.view == "connected" {
			p.fade, p.opacity = true, w.pageOpacity()
			_, _, usage := w.usage()
			for i, name := range []string{"codex", "claude", "grok", "antigravity", "workbuddy"} {
				y := int(dashboardPanelTop(i, usage)) + w.pageOffset()
				fg := w.palette.text
				if !serviceAllowed(w.status, name) {
					fg = w.palette.muted
				}
				p.text(serviceTitle(name), 101, y+2, 180, 17, w.badgeFont, fg, 0x820)
				label, kind := w.bridgeRowState(i)
				tint := w.palette.muted
				if kind == "error" {
					tint = w.palette.danger
				} else if kind == "opening" {
					tint = w.palette.accent
				}
				p.text(label, 112, y+21, 180, 15, w.tiny, tint, 0x820)
			}
		}
	})
}

func (w *Window) buffered(dc uintptr, width, height int, draw func(painter)) {
	mem, _, _ := gdi.NewProc("CreateCompatibleDC").Call(dc)
	bitmap, _, _ := gdi.NewProc("CreateCompatibleBitmap").Call(dc, uintptr(width*w.dpi/96), uintptr(height*w.dpi/96))
	old, _, _ := gdi.NewProc("SelectObject").Call(mem, bitmap)
	draw(painter{w: w, dc: mem})
	gdi.NewProc("BitBlt").Call(dc, 0, 0, uintptr(width*w.dpi/96), uintptr(height*w.dpi/96), mem, 0, 0, 0xcc0020)
	gdi.NewProc("SelectObject").Call(mem, old)
	gdi.NewProc("DeleteObject").Call(bitmap)
	gdi.NewProc("DeleteDC").Call(mem)
}

func (w *Window) paintControl(c control, dc uintptr) {
	w.buffered(dc, c.w, c.h, func(p painter) {
		p.originX, p.originY = c.x, c.y
		p.backgroundSurface(c.x, c.y, c.w, c.h)
		p.fade = c.view == "connected" || c.view == "device" || (c.id == 12 && w.view == "device")
		p.opacity = w.pageOpacity()
		if c.id == idConnect || c.id == idLogin || c.id == idDisconnect {
			amount := w.pressAmount(c.id)
			if amount > 0 {
				saved, _, _ := gdi.NewProc("SaveDC").Call(p.dc)
				defer gdi.NewProc("RestoreDC").Call(p.dc, saved)
				gdi.NewProc("SetGraphicsMode").Call(p.dc, 2)
				s := float32(1 - .03*amount)
				matrix := [6]float32{s, 0, 0, s, float32(c.w*w.dpi/96) * (1 - s) / 2, float32(c.h*w.dpi/96) * (1 - s) / 2}
				gdi.NewProc("SetWorldTransform").Call(p.dc, uintptr(unsafe.Pointer(&matrix[0])))
			}
		}
		colors := w.palette
		buffer := make([]uint16, proc("GetWindowTextLengthW", c.handle)+1)
		proc("GetWindowTextW", c.handle, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
		title := syscall.UTF16ToString(buffer)
		fg := colors.text
		disabled := proc("IsWindowEnabled", c.handle) == 0
		if disabled && (c.id == idConnect || c.id == idLogin) {
			fg = visualMix(visualRGB(w.surface.NRGBAAt((c.x+c.w/2)*w.dpi/96, (c.y+c.h/2)*w.dpi/96)), fg, .45)
		}
		switch c.id {
		case 1:
			bg := visualRGB(w.surface.NRGBAAt(c.x*w.dpi/96, c.y*w.dpi/96))
			p.artworkRect("wordmark", 0, 0, 148, 44, bg, 0, false)
		case 3, 4, 10, 11, 12, idStartingTitle, idStartingDetail:
			if c.id == 12 && (w.view == "token" || w.view == "idle") && w.tokenErrorHeight > 0 {
				for i, line := range w.tokenErrorLines {
					p.text(line, 0, i*18, c.w, 18, w.small, colors.danger, 0x824)
				}
				break
			}
			rgb, font, flags := colors.muted, w.small, uintptr(0x810)
			if c.id == 12 && w.notice != "" && w.notice != "Working..." && w.notice != "Settings saved." && w.notice != "Code copied." && w.notice != launchMessages["antigravity_restart_required"] && !strings.HasPrefix(w.notice, "Opening ") && !strings.HasSuffix(w.notice, " opened.") && !strings.HasSuffix(w.notice, " is already running.") && w.view != "quitting" {
				rgb = colors.danger
			}
			if c.id == 3 {
				flags = 0x824
			}
			if c.id == 4 {
				font = w.badgeFont
				rgb = colors.text
				flags = 0x825
			}
			if c.id == 12 && (w.pendingRecovery() != 0 || w.disconnectFailed) {
				rgb, flags = colors.danger, 0x811
			}
			if c.id == 12 && w.view == "starting" {
				font, flags = w.badgeFont, 0x825
			}
			if c.id == idStartingTitle {
				rgb, font, flags = colors.text, w.font, 0x825
			} else if c.id == idStartingDetail {
				font, flags = w.small, 0x825
			}
			if c.id == 12 && w.view == "device" {
				font = w.badgeFont
			}
			p.text(title, 0, 0, c.w, c.h, font, rgb, flags)
		case 5:
			p.text(title, 0, 0, c.w, c.h, w.small, 0x8b949e, 0x825)
		case 6:
			var extent point
			gdi.NewProc("SelectObject").Call(p.dc, w.codeFont)
			gdi.NewProc("SetTextCharacterExtra").Call(p.dc, uintptr(math.Round(5.76*float64(w.dpi)/96)))
			gdi.NewProc("GetTextExtentPoint32W").Call(p.dc, uintptr(unsafe.Pointer(wide(title))), uintptr(len(syscall.StringToUTF16(title))-1), uintptr(unsafe.Pointer(&extent)))
			x := max(0, (c.w-int(extent.X)*96/w.dpi)/2)
			p.gradientText(title, x, 0, c.w-x, c.h, w.codeFont)
		case 7:
			bg := visualRGB(w.surface.NRGBAAt((c.x+10)*w.dpi/96, (c.y+10)*w.dpi/96))
			p.artwork("github", 5, 5, 16, bg, w.visualTheme().BadgeText, true)
			p.text(title, 27, 0, c.w-40, c.h, w.badgeFont, w.visualTheme().BadgeText, 0x8824)
		case 8:
			used, total, _ := w.usage()
			p.text("AI credits this cycle", 0, 0, 160, c.h, w.tiny, colors.muted, 0x824)
			suffix := " / " + credits(total)
			var extent point
			gdi.NewProc("SelectObject").Call(p.dc, w.tiny)
			gdi.NewProc("GetTextExtentPoint32W").Call(p.dc, uintptr(unsafe.Pointer(wide(suffix))), uintptr(len(syscall.StringToUTF16(suffix))-1), uintptr(unsafe.Pointer(&extent)))
			tail := int(math.Ceil(float64(extent.X) * 96 / float64(w.dpi)))
			p.text(credits(used), 0, 0, c.w-tail, c.h, w.tinyBold, colors.text, 0x826)
			p.text(suffix, c.w-tail, 0, tail, c.h, w.tiny, colors.muted, 0x826)
		case 9:
			p.text(title, 0, 0, c.w, c.h, w.heading, fg, 0x824)
		case idUsageTitle, idUsageSync, idUsageRemaining, idUsageReset, idExpiryLabel, idExpiry:
			font, rgb, flags := w.footerFont, colors.muted, uintptr(0x824)
			if c.id == idUsageTitle {
				font = w.small
			}
			if c.id == idUsageSync {
				font = w.footerFont
				flags = 0x826
			}
			if c.id == idUsageReset || c.id == idExpiry {
				flags = 0x826
			}
			if c.id == idUsageRemaining && anyServiceActive(w.status) {
				rgb = colors.accent
			}
			if c.id == idExpiry {
				font = w.tiny
				if anyServiceActive(w.status) {
					rgb = colors.text
				}
			}
			p.text(title, 0, 0, c.w, c.h, font, rgb, flags)
		case idUsageAmount:
			u := tokenxUsage(w.status)
			rgb := colors.text
			if !u.Active {
				rgb = colors.muted
			}
			var extent point
			gdi.NewProc("SelectObject").Call(p.dc, w.heading)
			gdi.NewProc("GetTextExtentPoint32W").Call(p.dc, uintptr(unsafe.Pointer(wide(u.Used))), uintptr(len(syscall.StringToUTF16(u.Used))-1), uintptr(unsafe.Pointer(&extent)))
			width := int(math.Ceil(float64(extent.X) * 96 / float64(w.dpi)))
			p.text(u.Used, 0, 0, width+2, c.h, w.heading, rgb, 0x824)
			p.text(u.Limit, width+6, 7, c.w-width-6, 20, w.small, colors.muted, 0x824)
		case idInbox, idUpdate:
			rgb := colors.muted
			if c.hover {
				rgb = colors.text
			}
			if c.id == idInbox {
				p.line(9, 10, 20, 10, 1, rgb)
				p.line(20, 10, 20, 18, 1, rgb)
				p.line(20, 18, 14, 18, 1, rgb)
				p.line(14, 18, 10, 21, 1, rgb)
				p.line(10, 21, 10, 18, 1, rgb)
				p.line(10, 18, 9, 18, 1, rgb)
				p.line(9, 18, 9, 10, 1, rgb)
				p.line(11, 13, 18, 13, 1, rgb)
				p.line(11, 15, 15, 15, 1, rgb)
				unread := int(numeric(object(w.status["inbox"])["unreadCount"]))
				if unread > 0 {
					p.round(15, 0, 14, 14, 7, 0x8678ed, 0x8678ed)
					label := fmt.Sprint(unread)
					if unread > 99 {
						label = "99+"
					}
					p.text(label, 15, 0, 14, 14, w.footerFont, 0xffffff, 0x825)
				}
			} else {
				p.line(15, 8, 15, 16, 1, rgb)
				p.line(12, 13, 15, 16, 1, rgb)
				p.line(15, 16, 18, 13, 1, rgb)
				p.line(10, 16, 10, 20, 1, rgb)
				p.line(10, 20, 20, 20, 1, rgb)
				p.line(20, 20, 20, 16, 1, rgb)
				state := text(object(w.status["update"])["state"])
				if state == "available" || state == "ready" || state == "downloading" {
					p.round(22, 2, 5, 5, 3, 0x8a85ff, 0x8a85ff)
				}
			}
		case idClaude, idCodex, idGrok, idAntigravity, idWorkBuddy:
			// The native checkbox is the original 44×24 switch; labels are not click targets.
		case idOpenClaude, idOpenCodex, idOpenGrok, idOpenAntigravity, idOpenWorkBuddy:
			bg := visualRGB(w.surface.NRGBAAt((c.x+16)*w.dpi/96, (c.y+16)*w.dpi/96))
			if w.busy && w.pendingLaunchID == c.id {
				p.groupOpacity = .65
				p.groupBack = visualRGB(w.surface.NRGBAAt((c.x+c.w+2)*w.dpi/96, (c.y+16)*w.dpi/96))
			}
			name := map[int]string{idOpenClaude: "claude", idOpenCodex: "codex", idOpenGrok: "grok", idOpenAntigravity: "antigravity", idOpenWorkBuddy: "workbuddy"}[c.id]
			if !serviceAllowed(w.status, name) {
				p.groupOpacity = .49
				p.groupBack = bg
			}
			if c.id == idOpenClaude {
				tint := uint32(0xd97757)
				if w.highContrast {
					tint = colors.text
				}
				p.artwork("claude", 6, 6, 20, bg, tint, true)
			} else if c.id == idOpenCodex {
				p.artwork("codex", 4, 4, 24, bg, colors.text, w.highContrast)
			} else if c.id == idOpenAntigravity {
				p.artwork("antigravity", 6, 6, 20, bg, colors.text, w.highContrast)
			} else if c.id == idOpenWorkBuddy {
				p.artwork("workbuddy", 1, 1, 30, bg, colors.text, w.highContrast)
			} else {
				p.artwork("grok", 6, 6, 20, bg, colors.text, true)
			}
		case idStartup, idTray:
			p.text(title, 16, 12, 256, 24, w.bold, fg, 0x24)
			fill, border := colors.button, colors.muted
			checked := proc("SendMessageW", c.handle, 0xf0, 0, 0) == 1
			if checked {
				fill, border = colors.accent, colors.accent
			}
			p.round(294, 16, 20, 20, 4, fill, border)
			if checked {
				p.line(298, 26, 302, 30, 2, colors.knob)
				p.line(302, 30, 310, 21, 2, colors.knob)
			}
		case idTokenView, idBrowser, idProject, idQuit, idRestoreFirst, idRestoreFirst + 1, idRestoreFirst + 2, idRestoreFirst + 3, idRestoreFirst + 4:
			rgb, font, flags := colors.accent, w.small, uintptr(0x825)
			if c.id == idBrowser {
				font = w.badgeFont
			}
			if c.id == idProject {
				font = w.footerFont
				rgb = visualMix(visualRGB(w.surface.NRGBAAt((c.x+c.w-1)*w.dpi/96, (c.y+c.h/2)*w.dpi/96)), colors.muted, .65)
				flags = 0x826
			} else if c.id == idQuit {
				rgb, flags = colors.danger, 0x25
			}
			if c.hover && c.id != idProject && c.id != idQuit {
				rgb = colors.secondary
			}
			p.text(title, 0, 0, c.w, c.h, font, rgb, flags)
		case idTheme:
			name := "theme-sun"
			if w.dark {
				name = "theme-moon"
			}
			bg := visualRGB(w.surface.NRGBAAt((c.x+16)*w.dpi/96, (c.y+16)*w.dpi/96))
			p.artwork(name, 8, 8, 16, bg, visualMix(colors.muted, colors.text, w.hoverAmount(c.id)), true)
		case idDisconnect:
			rgb := colors.text
			if disabled {
				rgb = visualMix(visualRGB(w.surface.NRGBAAt((c.x+c.w/2)*w.dpi/96, (c.y+c.h/2)*w.dpi/96)), rgb, .45)
			}
			p.text(title, 1, 0, c.w-2, c.h, w.bold, rgb, 0x25)
		case idConnect:
			bg := visualRGB(w.surface.NRGBAAt((c.x+23)*w.dpi/96, (c.y+20)*w.dpi/96))
			p.artwork("github", 23, 12, 18, bg, fg, true)
			p.text(title, 49, 0, c.w-72, c.h, w.bold, fg, 0x24)
		case idCopy:
			_, copied := copyButtonFeedback(w.copiedUntil, time.Now())
			rgb := colors.muted
			if copied {
				rgb = w.visualTheme().Dot
			} else {
				if c.hover {
					rgb = colors.text
				}
				bg := visualRGB(w.surface.NRGBAAt((c.x+15)*w.dpi/96, (c.y+10)*w.dpi/96))
				p.round(13, 8, 7, 8, 1, bg, rgb)
				p.round(16, 5, 7, 8, 1, bg, rgb)
			}
			p.text(title, 29, 0, c.w-42, c.h, w.tiny, rgb, 0x24)
		default:
			p.text(title, 2, 0, c.w-4, c.h, w.bold, fg, 0x25)
		}
		cssFocus := c.id == idClaude || c.id == idCodex || c.id == idGrok || c.id == idAntigravity || c.id == idWorkBuddy || c.id == idOpenClaude || c.id == idOpenCodex || c.id == idOpenGrok || c.id == idOpenAntigravity || c.id == idOpenWorkBuddy
		if !cssFocus && c.class == "BUTTON" && keyboardFocusRingVisible(w.keyboardFocus, proc("GetFocus"), c.handle, proc("IsWindowEnabled", c.handle) != 0, proc("SendMessageW", w.Handle, 0x129, 0, 0)&1 != 0) {
			r := rect{int32(p.s(2)), int32(p.s(2)), int32(p.s(c.w - 2)), int32(p.s(c.h - 2))}
			gdi.NewProc("SetTextColor").Call(p.dc, colorRef(colors.accent))
			proc("DrawFocusRect", p.dc, uintptr(unsafe.Pointer(&r)))
		}
	})
}

var controlCallback = syscall.NewCallback(controlProc)

func controlProc(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	w := active
	if w != nil {
		for i := range w.controls {
			c := &w.controls[i]
			if c.handle != hwnd {
				continue
			}
			if msg == 0x201 || msg == 0x204 || msg == 0x207 || msg == 0x20b {
				w.setKeyboardFocus(false)
			} else if keyboardNavigationMessage(msg, wp) {
				w.setKeyboardFocus(true)
			}
			if c.class != "EDIT" {
				switch msg {
				case 0x20:
					if c.id == idQuit {
						proc("SetCursor", proc("LoadCursorW", 0, 32649))
						return 1
					}
				case 0xf:
					var ps paintStruct
					dc := proc("BeginPaint", hwnd, uintptr(unsafe.Pointer(&ps)))
					w.paintControl(*c, dc)
					proc("EndPaint", hwnd, uintptr(unsafe.Pointer(&ps)))
					return 0
				case 0x318:
					w.paintControl(*c, wp)
					return 0
				case 0x14:
					return 1
				case 0x200:
					if c.class != "BUTTON" {
						break
					}
					if !c.hover {
						c.hoverFrom = w.hoverAmount(c.id)
						c.hoverAt = time.Now()
						c.hover = true
						w.surface = nil
						w.staticSurface = nil
						w.syncAnimation()
						track := struct {
							Size, Flags uint32
							Window      uintptr
							Time        uint32
						}{Window: hwnd, Flags: 2}
						track.Size = uint32(unsafe.Sizeof(track))
						proc("TrackMouseEvent", uintptr(unsafe.Pointer(&track)))
						w.redrawDashboard()
						if c.id == idOpenClaude || c.id == idOpenCodex || c.id == idOpenGrok || c.id == idOpenAntigravity || c.id == idOpenWorkBuddy {
							proc("InvalidateRect", w.control(map[int]int{idOpenClaude: idClaude, idOpenCodex: idCodex, idOpenGrok: idGrok, idOpenAntigravity: idAntigravity, idOpenWorkBuddy: idWorkBuddy}[c.id]), 0, 0)
						}
					}
				case 0x2a3:
					if c.class != "BUTTON" {
						break
					}
					c.hoverFrom = w.hoverAmount(c.id)
					c.hoverAt = time.Now()
					c.hover = false
					w.surface = nil
					w.staticSurface = nil
					w.syncAnimation()
					w.redrawDashboard()
					if c.id == idOpenClaude || c.id == idOpenCodex || c.id == idOpenGrok || c.id == idOpenAntigravity || c.id == idOpenWorkBuddy {
						proc("InvalidateRect", w.control(map[int]int{idOpenClaude: idClaude, idOpenCodex: idCodex, idOpenGrok: idGrok, idOpenAntigravity: idAntigravity, idOpenWorkBuddy: idWorkBuddy}[c.id]), 0, 0)
					}
				}
			}
			previous := c.previous
			// BUTTON/STATIC also paint synchronously from state messages, using
			// GetDC rather than WM_PAINT. Keep their native input/accessibility
			// behaviour, but defer those paints to our single WM_PAINT path.
			suppress := c.class != "EDIT" && nativeControlPaintMessage(msg)
			visible := false
			if suppress {
				if c.nativePaintDepth == 0 {
					visible = proc("GetWindowLongW", hwnd, ^uintptr(15))&0x10000000 != 0
					if visible {
						proc("CallWindowProcW", previous, hwnd, 0xb, 0, 0)
					}
				}
				c.nativePaintDepth++
			}
			result := proc("CallWindowProcW", previous, hwnd, uintptr(msg), wp, lp)
			if suppress {
				c.nativePaintDepth--
				if visible {
					proc("CallWindowProcW", previous, hwnd, 0xb, 1, 0)
					proc("InvalidateRect", hwnd, 0, 0)
				}
			}
			if c.class == "BUTTON" && (msg == 0x201 || msg == 0x202 || msg == 0x100 || msg == 0x101 || msg == 0xf3) {
				pressed := proc("SendMessageW", hwnd, 0xf2, 0, 0)&4 != 0
				if pressed != c.pressed {
					c.pressFrom = w.pressAmount(c.id)
					c.pressAt = time.Now()
					c.pressed = pressed
					w.surface = nil
					w.staticSurface = nil
					w.syncAnimation()
					w.redrawDashboard()
				}
			}
			if c.class == "EDIT" && (msg == 0x318 || msg == 0xf) && proc("GetWindowTextLengthW", hwnd) == 0 {
				dc := wp
				if msg == 0xf {
					dc = proc("GetDC", hwnd)
				}
				rgb := visualMix(w.palette.input, w.palette.muted, .6)
				painter{w: w, dc: dc}.text("Paste your TokenX code", 0, 0, c.w, c.h, w.inputFont, rgb, 0x824)
				if msg == 0xf {
					proc("ReleaseDC", hwnd, dc)
				}
			}
			if msg == 7 || msg == 8 || msg == 0xf1 || msg == 0xf3 || msg == 0x128 {
				w.surface, w.staticSurface = nil, nil
				proc("InvalidateRect", hwnd, 0, 0)
				w.redrawDashboard()
				if hwnd == w.control(idToken) {
					proc("InvalidateRect", w.Handle, 0, 0)
				}
			}
			return result
		}
	}
	return proc("DefWindowProcW", hwnd, uintptr(msg), wp, lp)
}

func nativeControlPaintMessage(msg uint32) bool {
	switch msg {
	case 7, 8, 0xa, 0xc, 0x30, 0xf1, 0xf3, 0xf4, 0x128, 0x31a:
		return true
	}
	return false
}
