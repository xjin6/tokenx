//go:build windows

package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"net/http"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"github.com/xjin6/tokenx/internal/bridge"
)

var user = syscall.NewLazyDLL("user32.dll")
var gdi = syscall.NewLazyDLL("gdi32.dll")
var shell = syscall.NewLazyDLL("shell32.dll")
var kernel = syscall.NewLazyDLL("kernel32.dll")
var active *Window

const eventMessage = 0x8001
const trayMessage = 0x8002
const launchNoticeTimer = 4
const (
	idConnect = 101 + iota
	idTokenView
	idToken
	idLogin
	idDone
	idCopy
	idBrowser
	idCodex
	idClaude
	idDisconnect
	idSettings
	idStartup
	idTray
	idQuit
	idTheme
	idProject
	idGrok
	idOpenClaude
	idOpenCodex
	idOpenGrok
	idInbox
	idUpdate
	idUsageTitle
	idUsageSync
	idUsageAmount
	idUsageRemaining
	idUsageReset
	idExpiryLabel
	idExpiry
	idAntigravity
	idOpenAntigravity
	idWorkBuddy
	idOpenWorkBuddy
	idRestoreFirst // one retry action per provider on the activation view
)

const (
	idStartingTitle  = 14
	idStartingDetail = 15
)

type point struct{ X, Y int32 }
type rect struct{ Left, Top, Right, Bottom int32 }
type message struct {
	HWnd           uintptr
	Message        uint32
	WParam, LParam uintptr
	Time           uint32
	Point          point
	Private        uint32
}
type windowClass struct {
	Size, Style                        uint32
	Procedure                          uintptr
	ClassExtra, WindowExtra            int32
	Instance, Icon, Cursor, Background uintptr
	Menu, Name                         *uint16
	SmallIcon                          uintptr
}
type notifyIcon struct {
	Size               uint32
	HWnd               uintptr
	ID, Flags, Message uint32
	Icon               uintptr
	Tip                [128]uint16
	State, StateMask   uint32
	Info               [256]uint16
	Version            uint32
	Title              [64]uint16
	InfoFlags          uint32
	GUID               [16]byte
	Balloon            uintptr
}
type control struct {
	handle           uintptr
	id               int
	view             string
	x, y, w, h       int
	title            string
	class            string
	previous         uintptr
	hover            bool
	hoverAt          time.Time
	hoverFrom        float64
	pressed          bool
	pressAt          time.Time
	pressFrom        float64
	nativePaintDepth int
}
type visualTransition struct {
	from float64
	at   time.Time
}
type event struct {
	dialogEpoch uint64
	path        string
	value       map[string]any
	settings    map[string]any
	err         error
	revision    uint64
}
type Window struct {
	keyboardFocus                                                                              bool
	aboutVersion, aboutReleaseDate                                                             string
	toggleErrors                                                                               map[int]string
	dialog                                                                                     *nativeDialog
	communicationsSerial                                                                       uint64
	copiedUntil                                                                                time.Time
	usageFrom, usageTarget                                                                     float64
	usageAt                                                                                    time.Time
	launches                                                                                   launchNotices
	providerTips                                                                               [5]rowTooltip
	providerActions                                                                            [5]providerAction
	disconnectFailed                                                                           bool
	activePath                                                                                 string
	transitioning                                                                              bool
	pulsePending                                                                               bool
	layoutOffset                                                                               int
	pendingLaunchID                                                                            int
	staticSurface                                                                              *image.NRGBA
	tokenErrorShift, tokenErrorHeight                                                          int
	tokenErrorLines                                                                            []string
	pageAt                                                                                     time.Time
	lastVisualView                                                                             string
	noTransitions, reducedMotion                                                               bool
	app                                                                                        *bridge.App
	Handle                                                                                     uintptr
	controls                                                                                   []control
	view                                                                                       string
	notice, code, device, verification                                                         string
	deviceExpiry, nextPoll                                                                     time.Time
	interval                                                                                   time.Duration
	status, settings                                                                           map[string]any
	events                                                                                     chan event
	client                                                                                     *http.Client
	polling                                                                                    atomic.Bool
	busy                                                                                       bool
	appearancePending                                                                          bool
	appearancePrevious                                                                         string
	focus                                                                                      uintptr
	tray                                                                                       bool
	dpi                                                                                        int
	font, heading, small, tiny, bold, codeFont, inputFont, symbolFont, icon, brush, inputBrush uintptr
	dark                                                                                       bool
	highContrast                                                                               bool
	foreground, background                                                                     uintptr
	palette                                                                                    palette
	artwork                                                                                    map[string]image.Image
	scaledArtwork                                                                              map[artworkKey]*image.NRGBA
	smallIcon                                                                                  uintptr
	taskbar                                                                                    uint32
	animation                                                                                  bool
	phase                                                                                      float64
	stateRevision                                                                              uint64
	tokenInvalid                                                                               bool
	surface                                                                                    *image.NRGBA
	toggleTransitions                                                                          [5]visualTransition
	lastToggle                                                                                 [5]bool
	visualInitialized                                                                          bool
	badgeFont, valueFont, footerFont, smallBold, tinyBold                                      uintptr
}

//go:uintptrescapes
func proc(name string, args ...uintptr) uintptr {
	value, _, _ := user.NewProc(name).Call(args...)
	return value
}
func wide(value string) *uint16 { p, _ := syscall.UTF16PtrFromString(value); return p }

func ShowError(message string) {
	proc("MessageBoxW", 0, uintptr(unsafe.Pointer(wide(message))), uintptr(unsafe.Pointer(wide("TokenX"))), 0x10)
}
func FocusExisting() bool {
	h := proc("FindWindowW", uintptr(unsafe.Pointer(wide("TokenXNativeWindow"))), 0)
	if h == 0 {
		return false
	}
	proc("ShowWindow", h, 9)
	proc("SetForegroundWindow", h)
	return true
}
func OpenURL(address string) error {
	if !strings.HasPrefix(address, "https://") {
		return errors.New("only HTTPS links are allowed")
	}
	value, _, _ := shell.NewProc("ShellExecuteW").Call(0, uintptr(unsafe.Pointer(wide("open"))), uintptr(unsafe.Pointer(wide(address))), 0, 0, 1)
	if value <= 32 {
		return fmt.Errorf("could not open the browser (%d)", value)
	}
	return nil
}
func (w *Window) control(id int) uintptr {
	for _, c := range w.controls {
		if c.id == id {
			return c.handle
		}
	}
	return 0
}
func (w *Window) setText(id int, text string) {
	h := w.control(id)
	if h == 0 {
		return
	}
	buffer := make([]uint16, proc("GetWindowTextLengthW", h)+1)
	proc("GetWindowTextW", h, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
	if syscall.UTF16ToString(buffer) == text {
		return
	}
	proc("SetWindowTextW", h, uintptr(unsafe.Pointer(wide(text))))
	proc("NotifyWinEvent", 0x800c, h, ^uintptr(3), 0)
	if id == 12 && text != "" && !strings.HasPrefix(text, "v") {
		proc("NotifyWinEvent", 2, h, ^uintptr(3), 0)
	}
}
func (w *Window) captureAboutMetadata(value map[string]any) {
	if version := text(value["version"]); version != "" {
		w.aboutVersion = version
	}
	if date := text(value["releaseDate"]); date != "" {
		w.aboutReleaseDate = date
	}
}
func (w *Window) add(class, title, view string, id, x, y, width, height int, style uintptr) error {
	h, _, err := user.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(wide(class))), uintptr(unsafe.Pointer(wide(title))), 0x50000000|style, uintptr(x*w.dpi/96), uintptr(y*w.dpi/96), uintptr(width*w.dpi/96), uintptr(height*w.dpi/96), w.Handle, uintptr(id), 0, 0)
	if h == 0 {
		return fmt.Errorf("create %s control: %w", class, err)
	}
	w.controls = append(w.controls, control{handle: h, id: id, view: view, x: x, y: y, w: width, h: height, title: title, class: class})
	proc("SendMessageW", h, 0x30, w.font, 1)
	if class == "BUTTON" || class == "STATIC" || class == "EDIT" {
		previous := proc("SetWindowLongPtrW", h, ^uintptr(3), controlCallback)
		if previous == 0 {
			return fmt.Errorf("could not style %s control", title)
		}
		w.controls[len(w.controls)-1].previous = previous
	}
	return nil
}
func (w *Window) build() error {
	items := []struct {
		class, title, view      string
		id, x, y, width, height int
		style                   uintptr
	}{
		{"STATIC", "TokenX", "all", 1, 32, 20, 148, 44, 0},
		{"BUTTON", "Messages", "all", idInbox, 309, 29, 29, 29, 0x10000},
		{"BUTTON", "App updates", "all", idUpdate, 343, 29, 29, 29, 0x10000},
		{"STATIC", "Starting TokenX…", "starting", idStartingTitle, 32, 241, 336, 20, 1},
		{"STATIC", "Restoring your saved connection.", "starting", idStartingDetail, 32, 269, 336, 18, 1},
		{"STATIC", "Activation code", "idle", 4, 60, 236, 280, 16, 1},
		{"EDIT", "", "idle", idToken, 74, 273, 252, 16, 0x10000 | 0x80 | 0x20},
		{"BUTTON", "Connect", "idle", idLogin, 60, 475, 280, 44, 0x10000 | 1},
		{"BUTTON", "&Disconnect", "connected", idDisconnect, 60, 475, 280, 44, 0x10000},
		{"BUTTON", "&Codex", "connected", idCodex, 299, 96, 44, 24, 0x10000 | 3},
		{"BUTTON", "C&laude", "connected", idClaude, 299, 142, 44, 24, 0x10000 | 3},
		{"BUTTON", "&Grok", "connected", idGrok, 299, 188, 44, 24, 0x10000 | 3},
		{"BUTTON", "Open Codex", "connected", idOpenCodex, 57, 92, 32, 32, 0x10000},
		{"BUTTON", "Open Claude", "connected", idOpenClaude, 57, 138, 32, 32, 0x10000},
		{"BUTTON", "Open Grok", "connected", idOpenGrok, 57, 184, 32, 32, 0x10000},
		{"BUTTON", "&Antigravity", "connected", idAntigravity, 299, 234, 44, 24, 0x10000 | 3},
		{"BUTTON", "Open Antigravity", "connected", idOpenAntigravity, 57, 230, 32, 32, 0x10000},
		{"BUTTON", "&WorkBuddy", "connected", idWorkBuddy, 299, 280, 44, 24, 0x10000 | 3},
		{"BUTTON", "Open WorkBuddy", "connected", idOpenWorkBuddy, 57, 276, 32, 32, 0x10000},
		{"STATIC", "Today’s usage", "connected", idUsageTitle, 57, 334, 150, 15, 0},
		{"STATIC", "Waiting for report", "connected", idUsageSync, 205, 335, 138, 12, 2},
		{"STATIC", "—", "connected", idUsageAmount, 57, 355, 286, 27, 0},
		{"STATIC", "No report yet", "connected", idUsageRemaining, 57, 400, 150, 15, 0},
		{"STATIC", "", "connected", idUsageReset, 194, 400, 149, 15, 2},
		{"STATIC", "Expires on", "connected", idExpiryLabel, 57, 433, 70, 16, 0},
		{"STATIC", "—", "connected", idExpiry, 131, 432, 212, 17, 2},
		{"STATIC", "Settings", "settings", 9, 32, 70, 260, 32, 0},
		{"BUTTON", "Toggle light/dark &mode", "settings", idTheme, 336, 70, 32, 32, 0x10000},
		{"BUTTON", "&Start at login", "settings", idStartup, 32, 118, 336, 88, 0x10000 | 3},
		{"STATIC", "Start TokenX when you sign in to your computer.", "settings", 10, 48, 156, 268, 34, 0x100},
		{"BUTTON", "&Close to system tray", "settings", idTray, 32, 218, 336, 88, 0x10000 | 3},
		{"STATIC", "Keep bridges running when the window is closed.", "settings", 11, 48, 256, 268, 34, 0x100},
		{"STATIC", "", "all", 12, 32, 373, 336, 42, 0},
		{"BUTTON", "&Done", "settings", idDone, 32, 372, 336, 38, 0x10000},
		{"BUTTON", "&Quit TokenX", "settings", idQuit, 144, 418, 112, 24, 0x10000},
	}
	for _, item := range items {
		if err := w.add(item.class, item.title, item.view, item.id, item.x, item.y, item.width, item.height, item.style); err != nil {
			return err
		}
	}
	for i, row := range dashboardBridges {
		title := strings.ReplaceAll(launchMessages["provider_restore_action"], "{app}", row.name)
		if err := w.add("BUTTON", title, "restore", idRestoreFirst+i, 32, 60+i*24, 336, 22, 0x10000); err != nil {
			return err
		}
	}
	w.fonts()
	proc("SendMessageW", w.control(idToken), 0xc5, 8192, 0)
	proc("SendMessageW", w.control(idToken), 0xd3, 3, 0) // EM_SETMARGINS: CSS padding is outside this native text field.
	// Reveal keyboard cues when Alt/Tab is used; initial mouse-driven rendering
	// matches the reference without a permanent mnemonic underline.
	proc("SendMessageW", w.Handle, 0x127, 3<<16|1, 0)
	return nil
}
func (w *Window) fonts() {
	w.surface = nil
	w.staticSurface = nil
	old := []uintptr{w.font, w.heading, w.small, w.tiny, w.bold, w.codeFont, w.inputFont, w.symbolFont, w.badgeFont, w.valueFont, w.footerFont, w.smallBold, w.tinyBold}
	makeFont := func(size, weight int, name string) uintptr {
		f, _, _ := gdi.NewProc("CreateFontW").Call(uintptr(int64(-size*w.dpi/96)), 0, 0, 0, uintptr(weight), 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(wide(name))))
		return f
	}
	w.font = makeFont(14, 400, "Segoe UI")
	w.heading = makeFont(21, 550, "Segoe UI")
	w.small = makeFont(12, 400, "Segoe UI")
	w.tiny = makeFont(11, 400, "Segoe UI")
	w.bold = makeFont(14, 600, "Segoe UI")
	w.codeFont = makeFont(32, 800, "Consolas")
	w.badgeFont = makeFont(13, 550, "Segoe UI")
	w.valueFont = makeFont(13, 500, "Segoe UI")
	w.footerFont = makeFont(10, 400, "Segoe UI")
	w.smallBold = makeFont(12, 600, "Segoe UI")
	w.tinyBold = makeFont(11, 600, "Segoe UI")
	w.inputFont = makeFont(13, 400, "Consolas")
	w.symbolFont = makeFont(16, 400, "Segoe MDL2 Assets")
	for _, c := range w.controls {
		f := w.font
		if c.id == 1 || c.id == 9 {
			f = w.heading
		} else if c.id == 6 {
			f = w.codeFont
		} else if c.id == idToken {
			f = w.inputFont
		} else if c.id == 3 || c.id == 5 || c.id == 10 || c.id == 11 || c.id == 12 {
			f = w.small
		}
		proc("SendMessageW", c.handle, 0x30, f, 1)
	}
	for _, f := range old {
		if f != 0 {
			gdi.NewProc("DeleteObject").Call(f)
		}
	}
}
func (w *Window) addTray() error {
	n := notifyIcon{HWnd: w.Handle, ID: 1, Flags: 7, Message: trayMessage, Icon: w.smallIcon}
	n.Size = uint32(unsafe.Sizeof(n))
	copy(n.Tip[:], syscall.StringToUTF16("TokenX"))
	ok, _, err := shell.NewProc("Shell_NotifyIconW").Call(0, uintptr(unsafe.Pointer(&n)))
	w.tray = ok != 0
	if !w.tray {
		return fmt.Errorf("system tray registration failed: %w", err)
	}
	return nil
}
func (w *Window) removeTray() {
	if !w.tray {
		return
	}
	n := notifyIcon{HWnd: w.Handle, ID: 1}
	n.Size = uint32(unsafe.Sizeof(n))
	shell.NewProc("Shell_NotifyIconW").Call(2, uintptr(unsafe.Pointer(&n)))
	w.tray = false
}
func (w *Window) Show() { proc("ShowWindow", w.Handle, 9); proc("SetForegroundWindow", w.Handle) }
func (w *Window) request(path string, value map[string]any) (map[string]any, error) {
	method := "GET"
	var data []byte
	if value != nil {
		method = "POST"
		data, _ = json.Marshal(value)
	}
	ctx, cancel := context.WithCancel(context.Background())
	if method == "GET" {
		cancel()
		ctx, cancel = context.WithTimeout(context.Background(), 10*time.Second)
	}
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, w.app.ControlURL()+path, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+w.app.ControlToken())
	req.Header.Set("Content-Type", "application/json")
	response, err := w.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var out map[string]any
	if err = json.NewDecoder(response.Body).Decode(&out); err != nil {
		return nil, err
	}
	if response.StatusCode != 200 {
		err := errors.New(launchError(path, fmt.Sprint(out["error"])))
		if method == "GET" {
			return nil, err
		}
		return out, err
	}
	return out, nil
}
func (w *Window) pendingRecovery() int {
	if w.view == "idle" || w.view == "token" {
		for i, row := range dashboardBridges {
			if provider(w.status, row.field).phase == "pending_restore" {
				return idRestoreFirst + i
			}
		}
	}
	return 0
}

func (w *Window) post(path string, value map[string]any) {
	if w.busy || w.view == "quitting" {
		return
	}
	if path == "/api/token-login" && w.pendingRecovery() != 0 {
		return
	}
	if path == "/api/disconnect" {
		w.disconnectFailed = false
	}
	if index := bridgeToggleIndex(path); index >= 0 {
		w.postProvider(index)
		return
	}
	if path == "/api/appearance" {
		if w.appearancePending {
			return
		}
		w.appearancePending = true
		w.appearancePrevious = text(w.status["appearance"])
		w.status["appearance"] = value["appearance"]
		w.stateRevision++
		w.render()
		go func() {
			out, err := w.request(path, value)
			w.events <- event{path: path, value: out, err: err}
			proc("PostMessageW", w.Handle, eventMessage, 0, 0)
		}()
		return
	}
	w.focus = proc("GetFocus")
	w.busy = true
	w.stateRevision++
	w.notice = "Working..."
	if name := launchName(path); name != "" {
		for _, row := range dashboardBridges {
			if row.name == name {
				w.pendingLaunchID = row.openID
				delete(w.launches, row.openID)
				delete(w.toggleErrors, row.openID)
			}
		}
		w.notice = ""
	}
	w.activePath = path
	revision := w.stateRevision
	w.render()
	go func() {
		out, err := w.request(path, value)
		w.events <- event{path: path, value: out, err: err, revision: revision}
		proc("PostMessageW", w.Handle, eventMessage, 0, 0)
	}()
}
func (w *Window) refresh() {
	if w.busy || w.appearancePending || w.view == "quitting" {
		return
	}
	if !w.polling.CompareAndSwap(false, true) {
		return
	}
	revision := w.stateRevision
	go func() {
		defer w.polling.Store(false)
		status, err := w.request("/api/status", nil)
		settings, settingErr := w.request("/api/settings", nil)
		if err == nil {
			err = settingErr
		}
		w.events <- event{path: "refresh", value: status, settings: settings, err: err, revision: revision}
		proc("PostMessageW", w.Handle, eventMessage, 0, 0)
	}()
}
func (w *Window) render() {
	if used, total, valid := w.usage(); valid {
		target := max(0, min(1, used/total))
		if target > 0 {
			target = max(target, .0035)
		}
		if target != w.usageTarget {
			w.usageFrom = w.usageFill()
			w.usageTarget = target
			w.usageAt = time.Now()
		}
	}
	if w.view != w.lastVisualView {
		w.lastVisualView = w.view
		if w.view == "connected" || w.view == "device" {
			w.pageAt = time.Now()
		} else {
			w.pageAt = time.Time{}
		}
	}
	for i, row := range dashboardBridges {
		name := strings.TrimSuffix(row.field, "Enabled")
		on := serviceSelected(w.status, name)
		if !serviceAllowed(w.status, name) {
			delete(w.toggleErrors, row.openID)
			delete(w.launches, row.openID)
		}
		if w.visualInitialized && on != w.lastToggle[i] {
			from := w.toggleAmount(i, w.lastToggle[i])
			w.toggleTransitions[i] = visualTransition{from: from, at: time.Now()}
		}
		w.lastToggle[i] = on
	}
	w.visualInitialized = true
	w.surface = nil
	w.staticSurface = nil
	w.layout()
	pending := w.pendingRecovery() != 0
	for _, c := range w.controls {
		show := c.view == "all" || c.view == w.view || (c.view == "sign-in" && (w.view == "idle" || w.view == "token"))
		if c.view == "restore" {
			row := dashboardBridges[c.id-idRestoreFirst]
			show = pending && provider(w.status, row.field).phase == "pending_restore"
		}
		if c.id == 8 {
			_, _, show = w.usage()
			show = show && w.view == "connected"
		}
		if c.id == 12 {
			// An empty STATIC still paints its background. On the connected
			// page status belongs to the affected provider row, never a header.
			show = w.view == "connected" && w.disconnectFailed || w.view != "connected" && w.view != "starting" && (pending || w.notice != "" || text(w.status["error"]) != "" || w.view == "bridge-error" || w.view == "settings" || w.view == "device")
		}
		visible := uintptr(0)
		if show {
			visible = 5
		}
		if (proc("GetWindowLongW", c.handle, ^uintptr(15))&0x10000000 != 0) != show {
			proc("ShowWindow", c.handle, visible)
		}
		if c.id >= idConnect && c.id != idQuit && c.id != idDone {
			enabled := uintptr(1)
			if w.busy {
				enabled = 0
			}
			if w.view == "starting" {
				enabled = 0
			}
			if c.id == idLogin && w.tokenValue() == "" || pending && (c.id == idLogin || c.id == idToken) {
				enabled = 0
			}
			for i, row := range dashboardBridges {
				if (c.id == row.toggleID || c.id == idRestoreFirst+i) && !w.canToggle(i) || c.id == row.openID && !w.bridgeLauncherEnabled(c.id) {
					enabled = 0
				}
			}
			if proc("IsWindowEnabled", c.handle) != enabled {
				proc("EnableWindow", c.handle, enabled)
			}
		}
	}
	check := func(id int, value any) {
		n := uintptr(0)
		if value == true {
			n = 1
		}
		if proc("SendMessageW", w.control(id), 0xf0, 0, 0) != n {
			proc("SendMessageW", w.control(id), 0xf1, n, 0)
		}
	}
	for _, row := range dashboardBridges {
		check(row.toggleID, serviceSelected(w.status, strings.TrimSuffix(row.field, "Enabled")))
	}
	w.syncBridgeAccessibility()
	check(idStartup, w.settings["startAtLogin"])
	check(idTray, w.settings["closeToTray"])
	w.setText(6, w.code)
	copyLabel, _ := copyButtonFeedback(w.copiedUntil, time.Now())
	w.setText(idCopy, copyLabel)
	if w.activePath == "/api/token-login" {
		w.setText(idLogin, "Verifying…")
	} else {
		w.setText(idLogin, "Connect")
	}
	w.renderUsage(tokenxUsage(w.status))
	if w.verification != "" {
		w.setText(idBrowser, w.verification)
	}
	notice := w.notice
	if w.view == "connected" && w.disconnectFailed {
		notice = launchMessages["disconnect_failed"]
	}
	if pending && notice == "" {
		notice = launchMessages["provider_restore_hint"]
	}
	if notice == "" && w.view == "starting" {
		notice = "Starting TokenX…"
	}
	if notice == "" {
		notice = text(w.status["error"])
	}
	if notice == "" && w.view == "settings" {
		notice = text(w.settings["error"])
	}
	if notice == "" && w.view == "settings" {
		notice = "Changes are saved automatically."
	} else if notice == "" && w.view == "device" {
		notice = "Waiting for authorization..."
	}
	w.setText(12, notice)
	w.applyTheme()
	w.syncAnimation()
	w.redrawDashboard()
}
func (w *Window) renderUsage(display usageDisplay) {
	w.setText(idUsageTitle, display.Title)
	w.setText(idUsageSync, display.Sync)
	w.setText(idUsageAmount, display.Used+" "+display.Limit)
	w.setText(idUsageRemaining, display.Remaining)
	w.setText(idUsageReset, display.Reset)
	w.setText(idExpiry, display.Expiry)
}
func text(v any) string           { s, _ := v.(string); return s }
func object(v any) map[string]any { m, _ := v.(map[string]any); return m }

// Schedule the nearest row deadline independently of status polling. User
// actions can replace a notice without changing another row's expiry time.
func (w *Window) scheduleLaunchNotices() {
	proc("KillTimer", w.Handle, launchNoticeTimer)
	var next time.Time
	for _, n := range w.launches {
		if next.IsZero() || n.until.Before(next) {
			next = n.until
		}
	}
	if !next.IsZero() {
		proc("SetTimer", w.Handle, launchNoticeTimer, uintptr(max(1, time.Until(next).Milliseconds())), 0)
	}
}

func (w *Window) accept(e event) {
	if strings.HasPrefix(e.path, "/api/inbox") || strings.HasPrefix(e.path, "/api/update/") {
		w.acceptCommunication(e)
		return
	}
	if e.path == "/api/appearance" {
		w.appearancePending = false
		if e.err != nil {
			w.status["appearance"] = w.appearancePrevious
			w.notice = e.err.Error()
			w.render()
		}
		return
	}
	if i := bridgeToggleIndex(e.path); i >= 0 {
		w.acceptProvider(i, e)
		return
	}
	if e.path == "refresh" {
		if e.revision != w.stateRevision {
			return
		}
		w.acceptRefresh(e)
		return
	}
	w.busy, w.activePath = false, ""
	launchID := w.pendingLaunchID
	w.pendingLaunchID = 0
	w.applyProviderReply(e.value)
	if w.launches == nil {
		w.launches = launchNotices{}
	}
	w.notice = ""
	if e.err != nil {
		w.notice = e.err.Error()
		if launchID != 0 {
			notice := launchNotice{label: "Open failed", until: time.Now().Add(6 * time.Second)}
			code := text(e.value["error"])
			if launchID == idOpenGrok && code == "grok_build_unreviewed" {
				notice.label, notice.detail = launchMessages["provider_unsupported_version"], launchMessages[code]
			} else if launchID == idOpenWorkBuddy {
				switch code {
				case "workbuddy_install_pending", "workbuddy_not_installed", "workbuddy_custom_models_unavailable", "workbuddy_model_format":
					notice.label = launchMessages["provider_"+strings.TrimPrefix(code, "workbuddy_")]
					notice.detail = launchMessages["provider_detail_"+code]
				}
			}
			w.launches[launchID] = notice
			w.scheduleLaunchNotices()
			w.notice = ""
		}
		if e.path == "/api/disconnect" {
			w.disconnectFailed = true
			w.notice = ""
		}
		if e.path == "/api/token-login" {
			w.notice = activationError(e.err.Error())
			w.tokenInvalid = true
			w.focus = w.control(idToken)
		}
		w.render()
		w.restoreFocus()
		w.refresh()
		return
	}
	switch e.path {
	case "/api/start":
		if code := text(e.value["user_code"]); code != "" {
			w.code = code
			w.device = text(e.value["device_code"])
			w.verification = text(e.value["verification_uri"])
			w.view = "device"
			seconds, _ := e.value["interval"].(float64)
			if seconds < 1 {
				seconds = 5
			}
			w.interval = time.Duration(seconds) * time.Second
			w.nextPoll = time.Now().Add(w.interval)
			expiry, _ := e.value["expires_in"].(float64)
			if expiry <= 0 {
				expiry = 900
			}
			w.deviceExpiry = time.Now().Add(time.Duration(expiry) * time.Second)
			if err := OpenURL(w.verification); err != nil {
				w.notice = err.Error()
			}
			w.focus = w.control(idCopy)
		} else {
			w.notice = "GitHub did not return a device code."
		}
	case "/api/token-login", "/api/poll":
		if e.value["ok"] == true {
			w.tokenInvalid = false
			w.device = ""
			w.view = "connected"
			w.status["connected"] = true
			w.setText(idToken, "")
			w.refresh()
			w.focus = w.control(idClaude)
		} else if e.value["pending"] == true {
			reason := text(e.value["error"])
			if reason == "slow_down" {
				w.interval += 5 * time.Second
			} else if reason != "authorization_pending" && reason != "" {
				w.device = ""
				w.notice = "GitHub authorization: " + reason
			}
			w.nextPoll = time.Now().Add(w.interval)
		} else {
			w.notice = activationError(text(e.value["reason"]))
			if e.path == "/api/token-login" {
				w.tokenInvalid = true
				w.focus = w.control(idToken)
			}
		}
	case "/api/settings":
		w.settings = e.value
		w.notice = "Settings saved."
	case "/api/disconnect":
		w.launches = nil
		w.providerActions = [5]providerAction{}
		w.tokenInvalid = false
		w.setText(idToken, "")
		delete(w.status, "usage")
		delete(w.status, "quota")
		w.toggleErrors = nil
		w.view = "idle"
		w.focus = w.control(idToken)
		w.closeCommunications()
		if text(e.value["next"]) == "token" {
			w.view = "token"
			w.focus = w.control(idToken)
		}
		w.status["connected"] = false
		w.refresh()
	default:
		w.refresh()
	}
	if e.value["restartRequired"] == true && object(e.value["providers"]) == nil {
		if launchID == 0 {
			launchID = idOpenAntigravity
		}
		w.launches[launchID] = launchNotice{label: launchMessages["provider_needs_restart"], until: time.Now().Add(10 * time.Second)}
		w.scheduleLaunchNotices()
	}
	w.render()
	w.restoreFocus()
	if w.tokenInvalid {
		proc("SendMessageW", w.control(idToken), 0xb1, 0, ^uintptr(0))
	}
}
func (w *Window) restoreFocus() {
	if id := w.pendingRecovery(); id != 0 {
		w.focus = w.control(id)
	}
	focus := w.focus
	w.focus = 0
	if focus != 0 && proc("IsWindowVisible", focus) != 0 && proc("IsWindowEnabled", focus) != 0 {
		proc("SetFocus", focus)
	}
}
func (w *Window) command(id int) {
	if i := id - idRestoreFirst; i >= 0 && i < len(dashboardBridges) {
		if (w.view == "idle" || w.view == "token") && provider(w.status, dashboardBridges[i].field).phase == "pending_restore" {
			w.command(dashboardBridges[i].toggleID)
		}
		return
	}
	switch id {
	case 10:
		proc("SendMessageW", w.control(idStartup), 0xf5, 0, 0)
	case 11:
		proc("SendMessageW", w.control(idTray), 0xf5, 0, 0)
	case idConnect:
		w.command(idLogin)
	case idTokenView:
		w.view = "token"
		w.notice = ""
		w.render()
		proc("SetFocus", w.control(idToken))
	case idLogin:
		if token := w.tokenValue(); token != "" && !w.busy {
			w.post("/api/token-login", map[string]any{"token": token})
		}
	case idDone:
		w.device = ""
		w.view = "idle"
		if w.status["connected"] == true {
			w.view = "connected"
		}
		w.notice = ""
		w.render()
		proc("SetFocus", w.control(idSettings))
	case idCopy:
		if err := copyClipboard(w.Handle, w.code); err != nil {
			w.notice = err.Error()
		} else {
			w.copiedUntil = time.Now().Add(copyFeedbackDuration)
			proc("SetTimer", w.Handle, 3, uintptr(copyFeedbackDuration.Milliseconds()), 0)
		}
		w.render()
	case idBrowser:
		if err := OpenURL(w.verification); err != nil {
			w.notice = err.Error()
			w.render()
		}
	case idCodex:
		w.post("/api/toggle-codex", map[string]any{})
	case idClaude:
		w.post("/api/toggle-claude", map[string]any{})
	case idGrok:
		w.post("/api/toggle-grok", map[string]any{})
	case idAntigravity:
		w.post("/api/toggle-antigravity", map[string]any{})
	case idWorkBuddy:
		w.post("/api/toggle-workbuddy", map[string]any{})
	case idOpenClaude:
		if w.bridgeLauncherEnabled(idOpenClaude) {
			w.post("/api/claude/open", map[string]any{})
		}
	case idOpenCodex:
		if w.bridgeLauncherEnabled(idOpenCodex) {
			w.post("/api/codex/open", map[string]any{})
		}
	case idOpenGrok:
		if w.bridgeLauncherEnabled(idOpenGrok) {
			w.post("/api/grok/open", map[string]any{})
		}
	case idOpenAntigravity:
		if w.bridgeLauncherEnabled(idOpenAntigravity) {
			w.post("/api/antigravity/open", map[string]any{})
		}
	case idOpenWorkBuddy:
		if w.bridgeLauncherEnabled(idOpenWorkBuddy) {
			w.post("/api/workbuddy/open", map[string]any{})
		}
	case idDisconnect:
		w.post("/api/disconnect", map[string]any{})
	case idInbox:
		w.openCommunications("inbox")
	case idUpdate:
		w.openCommunications("update")
	case idSettings:
		w.view = "settings"
		w.notice = ""
		w.render()
		proc("SetFocus", w.control(idStartup))
	case idStartup, idTray:
		key := "startAtLogin"
		if id == idTray {
			key = "closeToTray"
		}
		checked := proc("SendMessageW", w.control(id), 0xf0, 0, 0) == 1
		w.post("/api/settings", map[string]any{key: checked})
	case idTheme:
		mode := nextAppearance(text(w.status["appearance"]), systemDark())
		w.post("/api/appearance", map[string]any{"appearance": mode})
	case idProject:
		if err := OpenURL("https://github.com/xjin6/tokenx"); err != nil {
			w.notice = err.Error()
			w.render()
		}
	case idQuit:
		w.quit()
	}
}
func copyClipboard(hwnd uintptr, text string) error {
	if proc("OpenClipboard", hwnd) == 0 {
		return errors.New("clipboard is busy")
	}
	defer proc("CloseClipboard")
	data, err := syscall.UTF16FromString(text)
	if err != nil {
		return err
	}
	h, _, err := kernel.NewProc("GlobalAlloc").Call(2, uintptr(len(data)*2))
	if h == 0 {
		return err
	}
	p, _, err := kernel.NewProc("GlobalLock").Call(h)
	if p == 0 {
		kernel.NewProc("GlobalFree").Call(h)
		return err
	}
	kernel.NewProc("RtlMoveMemory").Call(p, uintptr(unsafe.Pointer(&data[0])), uintptr(len(data)*2))
	kernel.NewProc("GlobalUnlock").Call(h)
	if proc("EmptyClipboard") == 0 || proc("SetClipboardData", 13, h) == 0 {
		kernel.NewProc("GlobalFree").Call(h)
		return errors.New("could not write clipboard")
	}
	return nil
}
func (w *Window) quit() {
	if w.view == "quitting" {
		return
	}
	w.view = "quitting"
	w.notice = "Restoring client configurations..."
	w.render()
	go func() {
		err := w.app.Stop()
		w.events <- event{path: "stopped", err: err}
		proc("PostMessageW", w.Handle, eventMessage, 0, 0)
	}()
}
func (w *Window) fixedSize(x, y int) {
	style := proc("GetWindowLongW", w.Handle, ^uintptr(15))
	extended := proc("GetWindowLongW", w.Handle, ^uintptr(19))
	frameDPI := proc("GetDpiForWindow", w.Handle)
	if frameDPI == 0 {
		frameDPI = uintptr(w.dpi)
	}
	r := rect{Right: int32(400 * w.dpi / 96), Bottom: int32(dashboardHeight * w.dpi / 96)}
	adjust := user.NewProc("AdjustWindowRectExForDpi")
	if adjust.Find() == nil {
		adjust.Call(uintptr(unsafe.Pointer(&r)), style, 0, extended, frameDPI)
	} else {
		proc("AdjustWindowRectEx", uintptr(unsafe.Pointer(&r)), style, 0, extended)
	}
	if w.app != nil {
		var monitor struct {
			Size         uint32
			Bounds, Work rect
			Flags        uint32
		}
		monitor.Size = uint32(unsafe.Sizeof(monitor))
		position := rect{Left: int32(x), Top: int32(y), Right: int32(x + 1), Bottom: int32(y + 1)}
		id := proc("MonitorFromRect", uintptr(unsafe.Pointer(&position)), 2)
		if id != 0 && proc("GetMonitorInfoW", id, uintptr(unsafe.Pointer(&monitor))) != 0 {
			borderX := int(r.Right-r.Left) - 400*w.dpi/96
			borderY := int(r.Bottom-r.Top) - dashboardHeight*w.dpi/96
			dpi := effectiveCanvasDPI(w.dpi, int(monitor.Work.Right-monitor.Work.Left), int(monitor.Work.Bottom-monitor.Work.Top), borderX, borderY)
			if dpi != w.dpi {
				w.dpi = dpi
				w.fonts()
				r.Right = r.Left + int32(400*dpi/96+borderX)
				r.Bottom = r.Top + int32(dashboardHeight*dpi/96+borderY)
			}
			x = max(int(monitor.Work.Left), min(x, int(monitor.Work.Right)-int(r.Right-r.Left)))
			y = max(int(monitor.Work.Top), min(y, int(monitor.Work.Bottom)-int(r.Bottom-r.Top)))
		}
	}
	proc("SetWindowPos", w.Handle, 0, uintptr(x), uintptr(y), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), 0x4|0x10)
	for _, c := range w.controls {
		proc("MoveWindow", c.handle, uintptr(c.x*w.dpi/96), uintptr(c.y*w.dpi/96), uintptr(c.w*w.dpi/96), uintptr(c.h*w.dpi/96), 1)
	}
}
func (w *Window) applyTheme() {
	dark := w.status["appearance"] != "light"
	if w.status["appearance"] == "system" {
		dark = systemDark()
	}
	type highContrast struct {
		Size, Flags uint32
		Scheme      *uint16
	}
	hc := highContrast{}
	hc.Size = uint32(unsafe.Sizeof(hc))
	proc("SystemParametersInfoW", 0x42, uintptr(hc.Size), uintptr(unsafe.Pointer(&hc)), 0)
	high := hc.Flags&1 != 0
	if high {
		dark = false
	}
	p := themePalette(dark, high)
	if w.brush != 0 && p == w.palette {
		return
	}
	w.dark, w.highContrast, w.palette = dark, high, p
	w.surface = nil
	w.staticSurface = nil
	w.foreground, w.background = colorRef(p.text), colorRef(p.background)
	if w.brush != 0 {
		gdi.NewProc("DeleteObject").Call(w.brush)
		gdi.NewProc("DeleteObject").Call(w.inputBrush)
	}
	w.brush, _, _ = gdi.NewProc("CreateSolidBrush").Call(w.background)
	w.inputBrush, _, _ = gdi.NewProc("CreateSolidBrush").Call(colorRef(p.input))
	var enabled int32
	if dark {
		enabled = 1
	}
	syscall.NewLazyDLL("dwmapi.dll").NewProc("DwmSetWindowAttribute").Call(w.Handle, 20, uintptr(unsafe.Pointer(&enabled)), 4)
	for _, c := range w.controls {
		if c.class != "EDIT" {
			continue
		}
		theme := "Explorer"
		if dark {
			theme = "DarkMode_Explorer"
		}
		syscall.NewLazyDLL("uxtheme.dll").NewProc("SetWindowTheme").Call(c.handle, uintptr(unsafe.Pointer(wide(theme))), 0)
	}
	w.redrawDashboard()
}
func systemDark() bool {
	adv := syscall.NewLazyDLL("advapi32.dll")
	var key uintptr
	code, _, _ := adv.NewProc("RegOpenKeyExW").Call(0x80000001, uintptr(unsafe.Pointer(wide(`Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`))), 0, 0x20019, uintptr(unsafe.Pointer(&key)))
	if code != 0 {
		return false
	}
	defer adv.NewProc("RegCloseKey").Call(key)
	var value uint32 = 1
	size := uint32(4)
	code, _, _ = adv.NewProc("RegQueryValueExW").Call(key, uintptr(unsafe.Pointer(wide("AppsUseLightTheme"))), 0, 0, uintptr(unsafe.Pointer(&value)), uintptr(unsafe.Pointer(&size)))
	return code == 0 && value == 0
}
func windowProc(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	w := active
	if w == nil || (w.Handle != 0 && hwnd != w.Handle) {
		return proc("DefWindowProcW", hwnd, uintptr(msg), wp, lp)
	}
	if msg == w.taskbar && w.taskbar != 0 {
		if err := w.addTray(); err != nil {
			w.notice = err.Error()
			w.Show()
			w.render()
		}
		return 0
	}
	switch msg {
	case 0x2c: // WM_MEASUREITEM: native tray menu owner-drawn bridge rows.
		if w.measureMenuItem(lp) {
			return 1
		}
	case 0x2b: // WM_DRAWITEM
		if w.drawMenuItem(lp) {
			return 1
		}
	case 0x11:
		return 1
	case 0x16:
		if wp != 0 {
			_ = w.app.Stop()
			proc("DestroyWindow", hwnd)
		}
		return 0
	case 0x111:
		if wp>>16 == 0 {
			w.command(int(wp & 0xffff))
		} else if int(wp&0xffff) == idToken && wp>>16 == 0x300 && (w.view == "token" || w.view == "idle") {
			w.notice = ""
			w.tokenInvalid = false
			w.render()
		}
		return 0
	case 0x10:
		if w.app.Settings().CloseToTray && w.tray {
			proc("ShowWindow", hwnd, 0)
		} else {
			w.quit()
		}
		return 0
	case 0x113:
		if wp == launchNoticeTimer {
			if w.launches.expire(time.Now()) && w.view != "quitting" {
				w.render()
			}
			w.scheduleLaunchNotices()
			return 0
		}
		if wp == 3 {
			proc("KillTimer", hwnd, 3)
			w.copiedUntil = time.Time{}
			w.render()
			return 0
		}
		if wp == 2 {
			if w.animation {
				if !w.visualMoving() && (w.view != "connected" || w.highContrast || !anyServiceActive(w.status)) {
					w.syncAnimation()
				}
				w.advanceAnimation()
			}
			return 0
		}
		if w.view != "quitting" {
			w.refresh()
			if w.device != "" && !w.busy && time.Now().After(w.nextPoll) {
				if time.Now().After(w.deviceExpiry) {
					w.device = ""
					w.notice = "GitHub authorization expired. Connect again."
					w.render()
				} else {
					w.post("/api/poll", map[string]any{"device_code": w.device})
				}
			}
		}
		return 0
	case eventMessage:
		for {
			select {
			case e := <-w.events:
				if e.path == "core-closed" {
					w.quit()
					continue
				}
				if e.path == "stopped" {
					if e.err != nil {
						ShowError(e.err.Error())
					}
					proc("DestroyWindow", hwnd)
					return 0
				}
				w.accept(e)
			default:
				return 0
			}
		}
	case trayMessage:
		if lp == 0x203 {
			w.Show()
		} else if lp == 0x202 || lp == 0x205 || lp == 0x7b {
			w.trayMenu()
		}
		return 0
	case 0x2e0:
		w.dpi = int(wp & 0xffff)
		w.fonts()
		var r rect
		kernel.NewProc("RtlMoveMemory").Call(uintptr(unsafe.Pointer(&r)), lp, unsafe.Sizeof(r))
		w.fixedSize(int(r.Left), int(r.Top))
		w.updateIcons()
		w.render()
		return 0
	case 0xf:
		w.paintWindow(0)
		return 0
	case 0x318:
		w.paintWindow(wp)
		return 0
	case 0x317:
		w.paintWindow(wp)
		if lp&0x10 != 0 {
			for _, c := range w.controls {
				if proc("GetWindowLongW", c.handle, ^uintptr(15))&0x10000000 == 0 {
					continue
				}
				saved, _, _ := gdi.NewProc("SaveDC").Call(wp)
				gdi.NewProc("IntersectClipRect").Call(wp, uintptr(c.x*w.dpi/96), uintptr(c.y*w.dpi/96), uintptr((c.x+c.w)*w.dpi/96), uintptr((c.y+c.h)*w.dpi/96))
				gdi.NewProc("SetViewportOrgEx").Call(wp, uintptr(c.x*w.dpi/96), uintptr(c.y*w.dpi/96), 0)
				proc("SendMessageW", c.handle, 0x318, wp, 0)
				gdi.NewProc("RestoreDC").Call(wp, saved)
			}
		}
		return 0
	case 0x14:
		return 1
	case 0x133, 0x135, 0x138:
		if w.brush != 0 {
			gdi.NewProc("SetTextColor").Call(wp, w.foreground)
			background := w.background
			if lp == w.control(idToken) {
				background = colorRef(w.palette.input)
			}
			gdi.NewProc("SetBkColor").Call(wp, background)
			if lp == w.control(idToken) {
				return w.inputBrush
			}
			return w.brush
		}
	case 0x1a, 0x31a:
		w.applyTheme()
		w.syncAnimation()
	case 0x06, 0x18, 0x05:
		w.syncAnimation()
	case 2:
		proc("KillTimer", hwnd, 1)
		proc("KillTimer", hwnd, 2)
		proc("KillTimer", hwnd, 3)
		proc("KillTimer", hwnd, launchNoticeTimer)
		for i := range w.providerTips {
			w.setProviderTooltip(i, "")
		}
		w.removeTray()
		for _, f := range []uintptr{w.font, w.heading, w.small, w.tiny, w.bold, w.codeFont, w.inputFont, w.symbolFont, w.badgeFont, w.valueFont, w.footerFont, w.smallBold, w.tinyBold} {
			if f != 0 {
				gdi.NewProc("DeleteObject").Call(f)
			}
		}
		if w.brush != 0 {
			gdi.NewProc("DeleteObject").Call(w.brush)
			gdi.NewProc("DeleteObject").Call(w.inputBrush)
		}
		proc("PostQuitMessage", 0)
		return 0
	}
	return proc("DefWindowProcW", hwnd, uintptr(msg), wp, lp)
}
func Run(app *bridge.App, hidden bool) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	awareness := user.NewProc("SetProcessDpiAwarenessContext")
	if awareness.Find() == nil {
		awareness.Call(^uintptr(3))
	} else {
		proc("SetProcessDPIAware")
	}
	w := &Window{app: app, view: "starting", dpi: 96, events: make(chan event, 32), status: map[string]any{}, settings: map[string]any{"startAtLogin": false, "closeToTray": true}, client: &http.Client{Transport: &http.Transport{Proxy: nil}}}
	w.noTransitions = staticDashboardForBuild(windowsBuildNumber())
	if status, err := w.request("/api/status", nil); err == nil {
		w.captureAboutMetadata(status)
	}
	if err := w.loadArtwork(); err != nil {
		return err
	}
	active = w
	defer func() { active = nil }()
	if get := user.NewProc("GetDpiForSystem"); get.Find() == nil {
		d, _, _ := get.Call()
		if d > 0 {
			w.dpi = int(d)
		}
	}
	w.fonts()
	w.updateIcons()
	class := windowClass{Procedure: syscall.NewCallback(windowProc), Icon: w.icon, SmallIcon: w.smallIcon, Cursor: proc("LoadCursorW", 0, 32512), Name: wide("TokenXNativeWindow")}
	class.Size = uint32(unsafe.Sizeof(class))
	if atom, _, err := user.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&class))); atom == 0 {
		return err
	}
	defer user.NewProc("UnregisterClassW").Call(uintptr(unsafe.Pointer(wide("TokenXNativeWindow"))), 0)
	h, _, err := user.NewProc("CreateWindowExW").Call(0x10000, uintptr(unsafe.Pointer(wide("TokenXNativeWindow"))), uintptr(unsafe.Pointer(wide("TokenX"))), 0x02ca0000, 100, 100, 400, dashboardHeight, 0, 0, 0, 0)
	if h == 0 {
		return err
	}
	w.Handle = h
	go func() {
		<-app.Closed()
		w.events <- event{path: "core-closed"}
		proc("PostMessageW", h, eventMessage, 0, 0)
	}()
	w.fixedSize(100, 100)
	if err = w.build(); err != nil {
		proc("DestroyWindow", h)
		return err
	}
	w.taskbar = uint32(proc("RegisterWindowMessageW", uintptr(unsafe.Pointer(wide("TaskbarCreated")))))
	if err = w.addTray(); err != nil {
		w.notice = err.Error()
		hidden = false
	}
	w.render()
	if !hidden {
		w.Show()
		proc("SetFocus", w.control(idToken))
	}
	proc("SetTimer", h, 1, 2000, 0)
	w.refresh()
	var msg message
	for {
		result, _, err := user.NewProc("GetMessageW").Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(result) == -1 {
			return err
		}
		if result == 0 {
			break
		}
		if w.dialog != nil {
			if msg.Message == 0x100 && msg.WParam == 0x1b {
				w.closeCommunications()
				continue
			}
			if msg.Message == 0x100 && msg.WParam == 0xd && int(proc("GetDlgCtrlID", proc("GetFocus"))) == dialogList {
				proc("SendMessageW", w.dialog.handle, 0x111, dialogList|2<<16, proc("GetFocus"))
				continue
			}
			if proc("IsDialogMessageW", w.dialog.handle, uintptr(unsafe.Pointer(&msg))) != 0 {
				continue
			}
			proc("TranslateMessage", uintptr(unsafe.Pointer(&msg)))
			proc("DispatchMessageW", uintptr(unsafe.Pointer(&msg)))
			continue
		}
		if msg.Message == 0x100 && msg.WParam == 0x1b && (w.view == "settings" || w.view == "token" || w.view == "device") {
			w.command(idDone)
			continue
		}
		if keyboardNavigationMessage(msg.Message, msg.WParam) {
			w.setKeyboardFocus(true)
		}
		if msg.Message == 0x100 && msg.WParam == 0xd {
			focus := proc("GetFocus")
			if (w.view == "token" || w.view == "idle") && focus == w.control(idToken) {
				w.command(idLogin)
				continue
			}
			activated := false
			for _, c := range w.controls {
				if c.handle == focus && c.class == "BUTTON" && proc("IsWindowEnabled", focus) != 0 {
					proc("SendMessageW", focus, 0xf5, 0, 0)
					activated = true
					break
				}
			}
			if activated {
				continue
			}
		}
		if proc("IsDialogMessageW", h, uintptr(unsafe.Pointer(&msg))) == 0 {
			proc("TranslateMessage", uintptr(unsafe.Pointer(&msg)))
			proc("DispatchMessageW", uintptr(unsafe.Pointer(&msg)))
		}
	}
	if w.icon != 0 {
		proc("DestroyIcon", w.icon)
	}
	if w.smallIcon != 0 {
		proc("DestroyIcon", w.smallIcon)
	}
	return nil
}
