//go:build windows

package desktop

import "strings"

func (w *Window) canToggle(index int) bool {
	if index < 0 || index >= len(dashboardBridges) {
		return false
	}
	row := dashboardBridges[index]
	state := provider(w.status, row.field)
	allowed := w.status["connected"] == true && serviceAllowed(w.status, strings.TrimSuffix(row.field, "Enabled"))
	if action := w.providerActions[index]; action.path != "" {
		return allowed && strings.HasPrefix(action.path, "/api/toggle-") && state.phase == "preparing"
	}
	return allowed || state.phase == "pending_restore"
}

// Allow status polling and other rows to continue during a slow catalog
// refresh. A cancellation supersedes the original POST on that row only.
func (w *Window) postProvider(index int) {
	if !w.canToggle(index) {
		return
	}
	row := dashboardBridges[index]
	operation := "/api/toggle-"
	if provider(w.status, row.field).phase == "preparing" {
		operation = "/api/cancel-"
	}
	path := operation + strings.TrimSuffix(row.field, "Enabled")
	w.stateRevision++
	ticket := w.stateRevision
	w.providerActions[index] = providerAction{path: path, revision: ticket}
	delete(w.toggleErrors, row.openID)
	delete(w.launches, row.openID)
	w.notice = ""
	w.render()
	go func() {
		value, err := w.request(path, map[string]any{})
		w.events <- event{path: path, value: value, err: err, revision: ticket}
		proc("PostMessageW", w.Handle, eventMessage, 0, 0)
	}()
}

// An older reply from one service can include a pre-cancellation snapshot of
// another. Only monotonic provider revisions may update the effective flags.
func (w *Window) applyProviderReply(reply map[string]any) {
	rows := object(w.status["providers"])
	incoming := object(reply["providers"])
	if rows == nil {
		rows = map[string]any{}
	}
	for _, row := range dashboardBridges {
		name := strings.TrimSuffix(row.field, "Enabled")
		if next := object(incoming[name]); next != nil {
			if numeric(next["revision"]) < numeric(object(rows[name])["revision"]) {
				continue
			}
			rows[name] = next
		}
		if value, ok := reply[row.field].(bool); ok {
			w.status[row.field] = value
		}
		effective := name + "EffectiveActive"
		if name == "codex" {
			effective = "effectiveActive"
		}
		if value, ok := reply[effective].(bool); ok {
			w.status[effective] = value
		}
		if name == "workbuddy" {
			if compatibility, ok := reply["workbuddyCompatibility"]; ok {
				w.status["workbuddyCompatibility"] = compatibility
			}
		}
	}
	if len(rows) > 0 {
		w.status["providers"] = rows
	}
}

func (w *Window) acceptProvider(index int, e event) {
	if w.view == "quitting" || w.providerActions[index].revision != e.revision {
		return
	}
	w.providerActions[index] = providerAction{}
	w.stateRevision++
	w.applyProviderReply(e.value)
	row := dashboardBridges[index]
	if e.err != nil {
		if w.toggleErrors == nil {
			w.toggleErrors = map[int]string{}
		}
		w.toggleErrors[row.openID] = bridgeToggleFailureLabel(provider(w.status, row.field).active(), e.err.Error())
		if w.view == "idle" || w.view == "token" {
			w.notice = "Could not restore " + row.name + " settings. Please try again."
		}
	}
	w.render()
	if w.view == "idle" || w.view == "token" {
		w.focus = w.control(idToken)
		w.restoreFocus()
	}
	w.refresh()
}
