//go:build windows

package desktop

import (
	"fmt"
	"strings"
	"syscall"
	"unsafe"
)

const (
	dialogList    = 5001
	dialogBody    = 5002
	dialogAction  = 5003
	dialogClose   = 5004
	dialogBack    = 5005
	dialogSupport = 5006
	dialogEarlier = 5007
)

type nativeDialog struct {
	handle   uintptr
	kind     string
	children []uintptr
	messages []map[string]any
	before   any
	selected int
	busy     bool
	err      string
	epoch    uint64
}

var communicationsProc = syscall.NewCallback(communicationsWindowProc)

func (w *Window) openCommunications(kind string) {
	w.closeCommunications()
	instance, _, _ := kernel.NewProc("GetModuleHandleW").Call(0)
	class := windowClass{Procedure: communicationsProc, Instance: instance, Cursor: proc("LoadCursorW", 0, 32512), Background: 6, Name: wide("TokenXCommunications")}
	class.Size = uint32(unsafe.Sizeof(class))
	proc("RegisterClassExW", uintptr(unsafe.Pointer(&class)))
	var position rect
	proc("GetWindowRect", w.Handle, uintptr(unsafe.Pointer(&position)))
	title := "Messages"
	if kind == "update" {
		title = "App updates"
	}
	handle := proc("CreateWindowExW", 0x00000001, uintptr(unsafe.Pointer(class.Name)), uintptr(unsafe.Pointer(wide(title))), 0x00c80000, uintptr(position.Left+16), uintptr(position.Top+55), uintptr(368*w.dpi/96), uintptr(470*w.dpi/96), w.Handle, 0, instance, 0)
	if handle == 0 {
		ShowError("Could not open " + title + ".")
		return
	}
	w.communicationsSerial++
	w.dialog = &nativeDialog{handle: handle, kind: kind, selected: -1, epoch: w.communicationsSerial}
	proc("EnableWindow", w.Handle, 0)
	proc("ShowWindow", handle, 5)
	proc("SetForegroundWindow", handle)
	w.renderCommunications()
	if kind == "inbox" && w.status["connected"] == true {
		w.communicationRequest("/api/inbox/refresh", map[string]any{})
	}
}
func (w *Window) closeCommunications() {
	if w.dialog == nil {
		return
	}
	dialog := w.dialog
	w.dialog = nil
	w.communicationsSerial++
	proc("DestroyWindow", dialog.handle)
	proc("EnableWindow", w.Handle, 1)
	proc("SetForegroundWindow", w.Handle)
}
func (w *Window) renderCommunications() {
	d := w.dialog
	if d == nil {
		return
	}
	for _, h := range d.children {
		proc("DestroyWindow", h)
	}
	d.children = nil
	add := func(class, title string, id, x, y, width, height int, style uintptr) uintptr {
		h := proc("CreateWindowExW", 0, uintptr(unsafe.Pointer(wide(class))), uintptr(unsafe.Pointer(wide(title))), 0x50000000|style, uintptr(x*w.dpi/96), uintptr(y*w.dpi/96), uintptr(width*w.dpi/96), uintptr(height*w.dpi/96), d.handle, uintptr(id), 0, 0)
		d.children = append(d.children, h)
		proc("SendMessageW", h, 0x30, w.small, 1)
		syscall.NewLazyDLL("uxtheme.dll").NewProc("SetWindowTheme").Call(h, uintptr(unsafe.Pointer(wide("DarkMode_Explorer"))), 0)
		return h
	}
	button := func(title string, id, x, y, width int) {
		h := add("BUTTON", title, id, x, y, width, 30, 0x10000)
		if d.busy && id != dialogClose {
			proc("EnableWindow", h, 0)
		}
	}
	button("Close", dialogClose, 270, 393, 70)
	if d.kind == "inbox" {
		summary := "Messages from TokenX Support"
		if w.status["connected"] != true {
			summary = "Connect with your activation code to view messages."
		}
		if d.busy {
			summary = "Refreshing…"
		}
		add("STATIC", summary, 0, 16, 15, 230, 38, 0)
		if d.selected >= 0 && d.selected < len(d.messages) {
			m := d.messages[d.selected]
			body := text(m["title"]) + "\r\n" + beijingDate(m["createdAt"]) + "\r\n\r\n" + strings.ReplaceAll(text(m["body"]), "\n", "\r\n")
			add("EDIT", body, dialogBody, 16, 58, 324, 315, 0x200000|0x0800|0x0040|0x0004|0x10000)
			button("← All messages", dialogBack, 16, 393, 120)
			button("Reply in Support ↗", dialogSupport, 143, 393, 120)
		} else {
			button("Refresh", dialogAction, 254, 12, 86)
			list := add("LISTBOX", "", dialogList, 16, 58, 324, 315, 0x200000|0x0001|0x10000|0x0080)
			for _, item := range d.messages {
				unread := ""
				if item["readAt"] == nil {
					unread = "● "
				}
				line := unread + text(item["title"]) + "   " + beijingDate(item["createdAt"])
				proc("SendMessageW", list, 0x180, 0, uintptr(unsafe.Pointer(wide(line))))
			}
			if len(d.messages) == 0 {
				proc("ShowWindow", list, 0)
				empty := "No messages yet."
				if w.status["connected"] != true {
					empty = "Connect to view your messages."
				}
				add("STATIC", empty, 0, 16, 68, 324, 80, 0)
			}
			if d.before != nil {
				button("Load earlier", dialogEarlier, 16, 393, 120)
			}
		}
	} else {
		u := object(w.status["update"])
		state := text(u["state"])
		current := text(u["currentVersion"])
		if current == "" {
			current = text(w.status["version"])
		}
		add("STATIC", "Installed · "+current, 0, 16, 15, 324, 25, 0)
		states := map[string]string{"idle": "Check for a newer version.", "checking": "Checking for updates…", "up-to-date": "You’re up to date.", "available": "A new version is available.", "downloading": fmt.Sprintf("Downloading · %.0f%%", numeric(u["progress"])), "ready": "Ready to install.", "installing": "Restarting TokenX…", "error": "Update paused."}
		textValue := "TokenX " + text(u["version"]) + "\r\n\r\n" + states[state] + "\r\n\r\n" + strings.ReplaceAll(text(u["notes"]), "\n", "\r\n")
		if e := text(u["error"]); e != "" {
			textValue += "\r\n\r\n" + communicationError(e)
		}
		if d.err != "" {
			textValue += "\r\n\r\n" + communicationError(d.err)
		}
		add("EDIT", textValue, dialogBody, 16, 58, 324, 315, 0x200000|0x0800|0x0040|0x0004|0x10000)
		title := "Check for updates"
		if state == "available" {
			title = "Download update"
		}
		if state == "ready" {
			title = "Restart and install"
		}
		if state != "checking" && state != "downloading" && state != "installing" {
			button(title, dialogAction, 16, 393, 180)
		}
	}
	if d.err != "" && d.kind == "inbox" {
		add("STATIC", communicationError(d.err), 0, 16, 355, 324, 36, 0)
	}
}
func numeric(value any) float64 { n, _ := statusNumber(value); return n }
func communicationError(code string) string {
	messages := map[string]string{"not_activated": "Connect with your activation code to view messages.", "not_packaged": "This development copy cannot install an update.", "manual_update_required": "Install the new version in a writable folder.", "no_release": "No update has been published yet.", "update_hash_mismatch": "The download did not pass verification. Download it again.", "update_network_error": "Could not reach the update service. Please try again.", "update_signature_invalid": "The update could not be verified. Please check again later."}
	if v := messages[code]; v != "" {
		return v
	}
	return "Could not complete this request. Please try again."
}
func (w *Window) communicationRequest(path string, body map[string]any) {
	d := w.dialog
	if d == nil || d.busy {
		return
	}
	d.busy = true
	d.err = ""
	epoch := d.epoch
	w.renderCommunications()
	go func() {
		value, err := w.request(path, body)
		w.events <- event{path: path, value: value, err: err, dialogEpoch: epoch}
		proc("PostMessageW", w.Handle, eventMessage, 0, 0)
	}()
}
func (w *Window) acceptCommunication(e event) {
	d := w.dialog
	if d == nil || e.dialogEpoch != d.epoch {
		return
	}
	d.busy = false
	if e.err != nil {
		d.err = e.err.Error()
	} else if strings.HasPrefix(e.path, "/api/inbox") {
		if e.value["licenseId"] != object(w.status["inbox"])["licenseId"] {
			w.closeCommunications()
			return
		}
		if incoming, ok := e.value["messages"].([]any); ok {
			d.messages = nil
			for _, v := range incoming {
				if m := object(v); m != nil {
					d.messages = append(d.messages, m)
				}
			}
		}
		d.before = e.value["nextBefore"]
		w.status["inbox"] = e.value
	} else {
		u := object(e.value["update"])
		if u == nil {
			u = e.value
		}
		w.status["update"] = u
		if e.path == "/api/update/install" && e.value["restartRequired"] == true {
			w.closeCommunications()
			w.quit()
			return
		}
	}
	w.render()
	w.renderCommunications()
}
func communicationsWindowProc(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	w := active
	if w == nil || w.dialog == nil || w.dialog.handle != hwnd {
		return proc("DefWindowProcW", hwnd, uintptr(msg), wp, lp)
	}
	d := w.dialog
	switch msg {
	case 0x14:
		var r rect
		proc("GetClientRect", hwnd, uintptr(unsafe.Pointer(&r)))
		proc("FillRect", wp, uintptr(unsafe.Pointer(&r)), w.brush)
		return 1
	case 0x133, 0x134, 0x135, 0x138:
		gdi.NewProc("SetTextColor").Call(wp, w.foreground)
		gdi.NewProc("SetBkColor").Call(wp, w.background)
		return w.brush
	case 0x10:
		w.closeCommunications()
		return 0
	case 0x111:
		id := int(wp & 0xffff)
		if id == dialogClose {
			w.closeCommunications()
			return 0
		}
		if d.busy {
			return 0
		}
		switch id {
		case dialogBack:
			d.selected = -1
			w.renderCommunications()
		case dialogSupport:
			_ = OpenURL("https://auth.tokenx.dns.army/support")
		case dialogEarlier:
			w.communicationRequest("/api/inbox/refresh", map[string]any{"before": d.before})
		case dialogList:
			if (wp >> 16) == 2 {
				n := int(proc("SendMessageW", lp, 0x188, 0, 0))
				if n >= 0 && n < len(d.messages) {
					d.selected = n
					w.renderCommunications()
					if d.messages[n]["readAt"] == nil {
						w.communicationRequest("/api/inbox/read", map[string]any{"ids": []any{d.messages[n]["id"]}})
					}
				}
			}
		case dialogAction:
			if d.kind == "inbox" {
				w.communicationRequest("/api/inbox/refresh", map[string]any{})
				return 0
			}
			state := text(object(w.status["update"])["state"])
			action := "check"
			fields := map[string]any{}
			if state == "available" {
				action = "download"
			}
			if state == "ready" {
				if proc("MessageBoxW", hwnd, uintptr(unsafe.Pointer(wide("TokenX will disconnect briefly and restart. Your activation and settings will be kept."))), uintptr(unsafe.Pointer(wide("Restart and install?"))), 0x24) != 6 {
					return 0
				}
				action = "install"
				fields = map[string]any{"confirm": true, "version": object(w.status["update"])["version"]}
			}
			w.communicationRequest("/api/update/"+action, fields)
		}
		return 0
	}
	return proc("DefWindowProcW", hwnd, uintptr(msg), wp, lp)
}
