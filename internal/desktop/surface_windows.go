//go:build windows

package desktop

import (
	"image"
	"image/color"
	"image/draw"
	"math"
	"strings"
	"time"
	"unsafe"
)

func (w *Window) visualBounds(id int) visualRect {
	for _, c := range w.controls {
		if c.id == id {
			return visualRect{float64(c.x), float64(c.y), float64(c.w), float64(c.h)}
		}
	}
	return visualRect{}
}
func (w *Window) visualTheme() dashboardColors {
	c := windowsSolidTheme(w.dark)
	if !w.highContrast {
		return c
	}
	p := w.palette
	c.Base, c.Foreground, c.Muted, c.Accent, c.Secondary, c.Danger = p.background, p.text, p.text, p.accent, p.accent, p.text
	c.Toggle, c.ToggleBorder, c.On, c.Dot, c.DotGray, c.BadgeText = p.button, p.text, p.on, p.text, p.text, p.text
	c.Card = visualColor{p.background, 1}
	c.Panel = visualColor{p.background, 1}
	c.PanelBorder = visualColor{p.text, 1}
	c.Button = visualColor{p.button, 1}
	c.ButtonBorder = visualColor{p.text, 1}
	c.ButtonHover = visualColor{p.button, 1}
	c.HoverBorder = visualColor{p.accent, 1}
	c.Code = visualColor{p.input, 1}
	c.CodeBorder = visualColor{p.text, 1}
	c.Tile = visualColor{p.button, 1}
	c.TileBorder = visualColor{p.text, 1}
	c.Badge = visualColor{p.background, 1}
	c.BadgeBorder = visualColor{p.text, 1}
	c.OnShadow, c.DotShadow = visualColor{}, visualColor{}
	return c
}
func windowsSolidTheme(dark bool) dashboardColors {
	c := dashboardTheme(dark)
	if !dark {
		// The translucent reference surface lifted the light danger colour.
		// Use the opaque Windows equivalent so row errors retain 4.5:1 contrast.
		c.Danger = 0xb91c1c
	}
	// v3.1.1 painted these translucent layers over its already card-composited
	// shell. Windows no longer uses blur or transparency, so preserve the same
	// optical hierarchy by resolving each layer to its final opaque colour.
	base := visualMix(c.Base, c.Card.RGB, c.Card.A)
	panel := visualMix(base, c.Panel.RGB, c.Panel.A)
	tile := visualMix(panel, c.Tile.RGB, c.Tile.A)
	// Pin the one-level alpha/rounding differences to the reviewed Cocoa
	// optical fills, which reproduce the v3.1.1 screenshots on both themes.
	if dark {
		panel, tile = 0x1f242b, 0x2f343d
	} else {
		panel, tile = 0xf5fdf7, 0xfefffe
	}
	c.Base = base
	c.Card = visualColor{base, 1}
	c.Panel = visualColor{panel, 1}
	c.Button = visualColor{visualMix(base, c.Button.RGB, c.Button.A), 1}
	c.ButtonHover = visualColor{visualMix(base, c.ButtonHover.RGB, c.ButtonHover.A), 1}
	c.Code = visualColor{visualMix(base, c.Code.RGB, c.Code.A), 1}
	c.Tile = visualColor{tile, 1}
	return c
}

func (w *Window) hoverAmount(id int) float64 {
	for _, c := range w.controls {
		if c.id == id {
			if w.noTransitions || w.reducedMotion {
				if c.hover {
					return 1
				}
				return 0
			}
			progress := dashboardEase(time.Since(c.hoverAt).Seconds() / .2)
			if c.hover {
				return c.hoverFrom + (1-c.hoverFrom)*progress
			}
			return c.hoverFrom * (1 - progress)
		}
	}
	return 0
}
func (w *Window) pressAmount(id int) float64 {
	for _, c := range w.controls {
		if c.id == id {
			if w.noTransitions || w.reducedMotion {
				if c.pressed {
					return 1
				}
				return 0
			}
			progress := dashboardEase(time.Since(c.pressAt).Seconds() / .2)
			if c.pressed {
				return c.pressFrom + (1-c.pressFrom)*progress
			}
			return c.pressFrom * (1 - progress)
		}
	}
	return 0
}
func (w *Window) pressedBounds(id int) visualRect {
	r := w.visualBounds(id)
	s := 1 - .03*w.pressAmount(id)
	return visualRect{r.X + r.W*(1-s)/2, r.Y + r.H*(1-s)/2, r.W * s, r.H * s}
}
func (w *Window) pageOpacity() float64 {
	if w.noTransitions || w.reducedMotion || w.pageAt.IsZero() {
		return 1
	}
	return dashboardEase(time.Since(w.pageAt).Seconds() / .4)
}
func (w *Window) pageOffset() int { return int(math.Round(8 * (1 - w.pageOpacity()))) }
func (w *Window) usageFill() float64 {
	if w.noTransitions || w.reducedMotion || w.usageAt.IsZero() {
		return w.usageTarget
	}
	progress := dashboardBezier(time.Since(w.usageAt).Seconds()/.6, .4, 0, .2, 1)
	return w.usageFrom + (w.usageTarget-w.usageFrom)*progress
}
func (w *Window) rebuildSurface() {
	if w.surface != nil {
		return
	}
	scale := float64(w.dpi) / 96
	img := image.NewNRGBA(image.Rect(0, 0, 400*w.dpi/96, dashboardHeight*w.dpi/96))
	theme := w.visualTheme()
	background := theme.Base
	if w.highContrast {
		background = w.palette.background
	}
	bg := visualNRGBA(background, 1)
	for y := 0; y < img.Bounds().Dy(); y++ {
		for x := 0; x < img.Bounds().Dx(); x++ {
			img.SetNRGBA(x, y, bg)
		}
	}
	round := func(r visualRect, radius float64, fill, border visualColor) {
		visualRound(img, scale, r, radius, fill, border)
	}
	button := func(id int) {
		box := w.pressedBounds(id)
		hover := w.hoverAmount(id)
		opacity := 1.0
		if proc("IsWindowEnabled", w.control(id)) == 0 {
			hover = 0
			opacity = .45
		}
		fill := visualColor{visualMix(theme.Button.RGB, theme.ButtonHover.RGB, hover), theme.Button.A + (theme.ButtonHover.A-theme.Button.A)*hover}
		edge := visualColor{visualMix(theme.ButtonBorder.RGB, theme.HoverBorder.RGB, hover), theme.ButtonBorder.A + (theme.HoverBorder.A-theme.ButtonBorder.A)*hover}
		if !w.highContrast {
			visualShadow(img, scale, box, 10, 20, 0, visualColor{theme.Accent, .1 * hover})
		}
		visualRoundOpacity(img, scale, box, 10, fill, edge, opacity)
	}
	offset := float64(w.pageOffset())
	switch w.view {
	case "connected":
		round(visualRect{40, 73 + offset, 320, 390}, 12, theme.Panel, theme.PanelBorder)
		round(visualRect{57, 323 + offset, 286, 1}, 0, theme.PanelBorder, visualColor{})
		round(visualRect{57, 417 + offset, 286, 1}, 0, theme.PanelBorder, visualColor{})
		button(idDisconnect)
		for i, row := range dashboardBridges {
			id, openID := row.toggleID, row.openID
			name := strings.TrimSuffix(row.field, "Enabled")
			icon := w.visualBounds(openID)
			hover := w.hoverAmount(openID)
			if proc("IsWindowEnabled", w.control(openID)) == 0 || !serviceActive(w.status, name) {
				hover = 0
			}
			edge := visualColor{visualMix(theme.TileBorder.RGB, theme.HoverBorder.RGB, hover), theme.TileBorder.A + (theme.HoverBorder.A-theme.TileBorder.A)*hover}
			if w.launches[openID].label == "Open failed" {
				edge = visualColor{theme.Danger, 1}
			}
			opacity := 1.0
			if !serviceAllowed(w.status, name) {
				opacity = .49
			} else if w.busy && w.pendingLaunchID == openID {
				opacity = .65
			}
			visualGroup(img, scale, visualRect{icon.X - 30, icon.Y - 30, icon.W + 60, icon.H + 60}, opacity, func() {
				if !w.highContrast {
					visualShadow(img, scale, icon, 8, 20, 0, visualColor{0x58a6ff, .16 * hover})
				}
				round(icon, 8, theme.Tile, edge)
			})
			on := serviceSelected(w.status, name)
			amount := w.toggleAmount(i, on)
			track := w.visualBounds(id)
			opacity = 1
			if !serviceAllowed(w.status, name) {
				opacity = .45
			}
			visualGroup(img, scale, visualRect{track.X - 18, track.Y - 18, track.W + 36, track.H + 36}, opacity, func() {
				shadow := theme.OnShadow
				shadow.A *= amount
				visualShadow(img, scale, track, 12, 12, 0, shadow)
				round(track, 12, visualColor{visualMix(theme.Toggle, theme.On, amount), 1}, visualColor{visualMix(theme.ToggleBorder, theme.On, amount), 1})
				knob := visualRect{track.X + 3 + 20*amount, track.Y + 3, 18, 18}
				if !w.highContrast {
					visualShadow(img, scale, knob, 9, 3, 1, visualColor{0, .3})
				}
				round(knob, 9, visualColor{0xffffff, 1}, visualColor{})
			})
		}
		w.drawUsageTrack(img, scale, theme, offset)
	case "idle", "token":
		input := visualRect{60, 261.5 - float64(w.tokenErrorShift), 280, 39}
		border := theme.CodeBorder
		if proc("GetFocus") == w.control(idToken) {
			border = theme.HoverBorder
			if !w.highContrast {
				visualShadow(img, scale, input, 10, 20, 0, visualColor{theme.Accent, .1})
			}
		}
		if w.tokenInvalid {
			border = visualColor{theme.Danger, .3}
		}
		round(input, 10, theme.Code, border)
		button(idLogin)
		if w.tokenErrorHeight > 0 {
			top := 310.5 - float64(w.tokenErrorShift)
			round(visualRect{60, top, 280, float64(w.tokenErrorHeight)}, 9, visualColor{theme.Danger, .08}, visualColor{theme.Danger, .3})
			visualPaint(img, scale, visualRect{72, top + 11, 13, 13}, func(x, y float64) color.NRGBA {
				cx, cy := 78.5, top+17.5
				d := math.Abs(math.Hypot(x-cx, y-cy)-5.9) - .6
				d = min(d, visualDistance(x, y, visualRect{cx - .61, cy - 3, 1.22, 4}, .61))
				d = min(d, math.Hypot(x-cx, y-cy-3)-.85)
				return visualNRGBA(theme.Danger, max(0, min(1, .5-d*scale)))
			})
		}
	case "settings":
		round(visualRect{32, 118, 336, 88}, 12, theme.Panel, theme.PanelBorder)
		round(visualRect{32, 218, 336, 88}, 12, theme.Panel, theme.PanelBorder)
		button(idDone)
	}
	for _, id := range []int{idInbox, idUpdate} {
		if w.hoverAmount(id) > 0 {
			round(w.visualBounds(id), 8, theme.Button, theme.PanelBorder)
		}
	}
	if w.keyboardFocus && proc("SendMessageW", w.Handle, 0x129, 0, 0)&1 == 0 {
		for _, id := range []int{idCodex, idClaude, idGrok, idAntigravity, idWorkBuddy, idOpenCodex, idOpenClaude, idOpenGrok, idOpenAntigravity, idOpenWorkBuddy} {
			if proc("GetFocus") != w.control(id) || proc("IsWindowEnabled", w.control(id)) == 0 {
				continue
			}
			r := w.visualBounds(id)
			outer := visualRect{r.X - 5, r.Y - 5, r.W + 10, r.H + 10}
			inner := visualRect{r.X - 3, r.Y - 3, r.W + 6, r.H + 6}
			visualPaint(img, scale, outer, func(x, y float64) color.NRGBA {
				a := max(0, min(1, .5-visualDistance(x, y, outer, 13)*scale))
				b := max(0, min(1, .5-visualDistance(x, y, inner, 11)*scale))
				return visualNRGBA(theme.Accent, max(0, a-b))
			})
		}
	}
	// Preserve a clean background for the small steady-state animation. The
	// native child controls are independent windows; never repaint them for a
	// status-dot pulse.
	w.staticSurface = nil
	if w.view == "connected" && w.animation && !w.visualMoving() {
		w.staticSurface = img
		img = image.NewNRGBA(img.Bounds())
		copy(img.Pix, w.staticSurface.Pix)
	}
	w.paintDynamicSurface(img, scale, theme, false)
	w.surface = img
}

func (w *Window) drawUsageTrack(img *image.NRGBA, scale float64, theme dashboardColors, offset float64) {
	if _, _, ok := w.usage(); !ok {
		return
	}
	track := visualRect{57, 388 + offset, 286, 5}
	visualRound(img, scale, track, 3, visualColor{theme.Toggle, 1}, visualColor{})
	fill := track
	fill.W *= w.usageFill()
	if fill.W <= 0 {
		return
	}
	first, last := theme.Accent, theme.Secondary
	if !anyServiceActive(w.status) {
		first, last = 0x6e7681, theme.Muted
	}
	visualPaint(img, scale, fill, func(x, y float64) color.NRGBA {
		return visualNRGBA(visualMix(first, last, (x-fill.X)/max(1, fill.W)), max(0, min(1, .5-visualDistance(x, y, fill, 3)*scale)))
	})
}

func (w *Window) usageStrip() image.Rectangle {
	return image.Rect(55*w.dpi/96, 386*w.dpi/96, (345*w.dpi+95)/96, (396*w.dpi+95)/96)
}

func (w *Window) refreshUsageTrack() {
	// The track is on a solid part of the panel between two native text
	// rows. Restore only this strip, including the previous rounded ends
	// when remaining usage resets. Never draw a partial transition frame.
	if w.surface == nil || w.transitioning || w.visualMoving() || w.layoutOffset != 0 {
		w.surface, w.staticSurface = nil, nil
	} else {
		theme, area := w.visualTheme(), w.usageStrip()
		draw.Draw(w.surface, area, image.NewUniform(visualNRGBA(theme.Panel.RGB, 1)), image.Point{}, draw.Src)
		w.drawUsageTrack(w.surface, float64(w.dpi)/96, theme, 0)
		if w.staticSurface != nil {
			draw.Draw(w.staticSurface, area, w.surface, area.Min, draw.Src)
		}
	}
	w.invalidatePixels(w.usageStrip())
}

func (w *Window) paintUsageStrip(dc uintptr, r rect) bool {
	dirty := image.Rect(int(r.Left), int(r.Top), int(r.Right), int(r.Bottom))
	if w.view != "connected" || w.surface == nil || dirty.Empty() || !dirty.In(w.usageStrip()) {
		return false
	}
	p := painter{w: w, dc: dc}
	p.blitSurface(dirty.Min.X, dirty.Min.Y, dirty.Min.X, dirty.Min.Y, dirty.Dx(), dirty.Dy())
	return true
}

func (w *Window) toggleAmount(index int, on bool) float64 {
	target := 0.0
	if on {
		target = 1
	}
	transition := w.toggleTransitions[index]
	if w.noTransitions || w.reducedMotion || transition.at.IsZero() {
		return target
	}
	progress := dashboardEase(time.Since(transition.at).Seconds() / .3)
	return transition.from + (target-transition.from)*progress
}
func (p painter) backgroundSurface(x, y, width, height int) {
	p.w.rebuildSurface()
	startX, startY := x*p.w.dpi/96, y*p.w.dpi/96
	pixelW, pixelH := width*p.w.dpi/96, height*p.w.dpi/96
	p.blitSurface(0, 0, startX, startY, pixelW, pixelH)
}
func (p painter) blitSurface(dstX, dstY, startX, startY, pixelW, pixelH int) {
	if pixelW <= 0 || pixelH <= 0 {
		return
	}
	data := make([]byte, pixelW*pixelH*4)
	for row := 0; row < pixelH; row++ {
		for column := 0; column < pixelW; column++ {
			c := p.w.surface.NRGBAAt(startX+column, startY+row)
			i := (row*pixelW + column) * 4
			data[i], data[i+1], data[i+2] = c.B, c.G, c.R
		}
	}
	header := struct {
		Size                   uint32
		Width, Height          int32
		Planes, Bits           uint16
		Compression, ImageSize uint32
		X, Y                   int32
		Used, Important        uint32
	}{Size: 40, Width: int32(pixelW), Height: -int32(pixelH), Planes: 1, Bits: 32}
	gdi.NewProc("StretchDIBits").Call(p.dc, uintptr(dstX), uintptr(dstY), uintptr(pixelW), uintptr(pixelH), 0, 0, uintptr(pixelW), uintptr(pixelH), uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Pointer(&header)), 0, 0xcc0020)
}

func (w *Window) visualMoving() bool {
	if w.noTransitions || w.reducedMotion {
		return false
	}
	if !w.pageAt.IsZero() && time.Since(w.pageAt) < 400*time.Millisecond {
		return true
	}
	if !w.usageAt.IsZero() && time.Since(w.usageAt) < 600*time.Millisecond {
		return true
	}
	for _, c := range w.controls {
		if (!c.hoverAt.IsZero() && time.Since(c.hoverAt) < 200*time.Millisecond) || (!c.pressAt.IsZero() && time.Since(c.pressAt) < 200*time.Millisecond) {
			return true
		}
	}
	for _, tr := range w.toggleTransitions {
		if !tr.at.IsZero() && time.Since(tr.at) < 300*time.Millisecond {
			return true
		}
	}
	return false
}
func (w *Window) paintDynamicSurface(img *image.NRGBA, scale float64, theme dashboardColors, usage bool) {
	pageOffset := float64(w.pageOffset())
	if w.view == "connected" {
		for i := range dashboardBridges {
			dot := visualRect{101, dashboardPanelTop(i, usage) + pageOffset + 25.5, 6, 6}
			alpha := w.pageOpacity()
			rgb := theme.DotGray
			_, kind := w.bridgeRowState(i)
			if kind == "error" {
				rgb = theme.Danger
			} else if kind == "active" || kind == "opening" {
				if !w.highContrast {
					alpha *= dashboardPulse(w.phase)
				}
				rgb = theme.Dot
				if kind == "opening" {
					rgb = theme.Accent
				}
				shadow := theme.DotShadow
				shadow.A *= alpha
				visualShadow(img, scale, dot, 4, 8, 0, shadow)
			}
			visualRound(img, scale, dot, 4, visualColor{rgb, alpha}, visualColor{})
		}
	}
	if w.view == "device" {
		spinner := visualRect{32, 425 + pageOffset, 14, 14}
		angle := math.Mod(w.phase/.7, 1) * 2 * math.Pi
		visualPaint(img, scale, spinner, func(x, y float64) color.NRGBA {
			d := math.Hypot(x-39, y-432-pageOffset)
			cover := max(0, min(1, .5-math.Abs(d-6)*scale))
			theta := math.Atan2(y-432-pageOffset, x-39) - angle
			for theta < 0 {
				theta += 2 * math.Pi
			}
			rgb, a := theme.ButtonBorder.RGB, theme.ButtonBorder.A
			if theta > math.Pi && theta < 1.5*math.Pi {
				rgb, a = theme.Accent, 1
			}
			return visualNRGBA(rgb, a*cover)
		})
	}

}

func (w *Window) advanceAnimation() {
	w.phase += .05
	moving := w.visualMoving()
	if moving || w.transitioning || !w.animation || w.view != "connected" {
		// Complete the last frame even if the pulse timer remains active.
		w.transitioning = moving
		w.surface, w.staticSurface = nil, nil
		if offset := w.pageOffset(); offset != w.layoutOffset {
			w.layout()
		}
		w.redrawDashboard()
		return
	}
	if w.staticSurface == nil || w.surface == nil {
		w.surface = nil
		w.rebuildSurface()
	} else {
		// Restore just the backing pixels touched by the five dot shadows.
		// The previous frame must not accumulate alpha in the next one.
		for i := range dashboardBridges {
			top := int(dashboardPanelTop(i, false))
			area := image.Rect(84*w.dpi/96, (top+9)*w.dpi/96, 125*w.dpi/96, (top+49)*w.dpi/96)
			draw.Draw(w.surface, area, w.staticSurface, area.Min, draw.Src)
		}
		w.paintDynamicSurface(w.surface, float64(w.dpi)/96, w.visualTheme(), false)
	}
	w.pulsePending = proc("GetUpdateRect", w.Handle, 0, 0) == 0
	for i := range dashboardBridges {
		_, kind := w.bridgeRowState(i)
		if kind == "active" || kind == "opening" {
			y := int(dashboardPanelTop(i, false))
			w.invalidateBounds(94, y+21, 111, y+39)
		}
	}
}

// Redraw only the invalidated dot pixels. The paint DC clips disjoint row
// regions. Reject a larger update so a real window exposure still paints text.
func (w *Window) paintPulse(dc uintptr, dirty rect) bool {
	pending := w.pulsePending
	w.pulsePending = false
	if !pending || w.view != "connected" || w.staticSurface == nil || w.surface == nil ||
		dirty.Left != int32(94*w.dpi/96) || dirty.Right != int32((111*w.dpi+95)/96) {
		return false
	}
	p := painter{w: w, dc: dc}
	for i := range dashboardBridges {
		top := int(dashboardPanelTop(i, false))
		y := max(int(dirty.Top), (top+21)*w.dpi/96)
		bottom := min(int(dirty.Bottom), ((top+39)*w.dpi+95)/96)
		if bottom > y {
			p.blitSurface(int(dirty.Left), y, int(dirty.Left), y, int(dirty.Right-dirty.Left), bottom-y)
		}
	}
	return true
}
