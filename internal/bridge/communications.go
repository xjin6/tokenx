package bridge

import (
	"context"
	"net/http"
	"strings"
	"time"
)

func (a *App) startCommunications() {
	a.communicationsOnce.Do(func() {
		a.wg.Add(1)
		go func() {
			defer a.wg.Done()
			nextUpdate := time.Time{}
			ticker := time.NewTicker(5 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-a.ctx.Done():
					return
				case <-ticker.C:
					ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
					if a.options.Inbox != nil {
						a.options.Inbox.Tick(ctx)
					}
					if a.options.Updater != nil && time.Now().After(nextUpdate) {
						_, _ = a.options.Updater.Check(ctx)
						nextUpdate = time.Now().Add(30 * time.Minute)
					}
					cancel()
				}
			}
		}()
	})
}
func (a *App) communicationsControl(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	if !strings.HasPrefix(path, "/api/inbox") && !strings.HasPrefix(path, "/api/update/") {
		return false
	}
	if path == "/api/inbox" && r.Method == "GET" && a.options.Inbox != nil {
		respond(w, 200, a.options.Inbox.Snapshot())
		return true
	}
	if r.Method != "POST" {
		respond(w, 405, object{"error": "method_not_allowed"})
		return true
	}
	body, err := readObject(r.Body, 8192)
	if err != nil {
		respond(w, 400, object{"error": "invalid_request"})
		return true
	}
	result := object{"ok": true}
	switch path {
	case "/api/inbox/refresh":
		if a.options.Inbox == nil {
			respond(w, 503, object{"error": "inbox_unavailable"})
			return true
		}
		var before *int64
		if body["before"] != nil {
			v := number(body["before"])
			n := int64(v)
			if v != float64(n) || n <= 0 {
				respond(w, 400, object{"error": "invalid_request"})
				return true
			}
			before = &n
		}
		_, err = a.options.Inbox.Refresh(r.Context(), before)
		result = object(a.options.Inbox.Snapshot())
	case "/api/inbox/read":
		if a.options.Inbox == nil {
			respond(w, 503, object{"error": "inbox_unavailable"})
			return true
		}
		ids := []int64{}
		for _, v := range arr(body["ids"]) {
			n := int64(number(v))
			if n <= 0 || number(v) != float64(n) {
				respond(w, 400, object{"error": "invalid_request"})
				return true
			}
			ids = append(ids, n)
		}
		_, err = a.options.Inbox.Read(r.Context(), ids)
		result = object(a.options.Inbox.Snapshot())
	case "/api/update/check":
		if a.options.Updater == nil {
			respond(w, 503, object{"error": "updates_unavailable"})
			return true
		}
		_, err = a.options.Updater.Check(r.Context())
		result["update"] = a.options.Updater.Status()
	case "/api/update/download":
		if a.options.Updater == nil {
			respond(w, 503, object{"error": "updates_unavailable"})
			return true
		}
		a.mu.Lock()
		if a.ctx.Err() != nil {
			a.mu.Unlock()
			respond(w, 503, object{"error": "shutting_down"})
			return true
		}
		a.wg.Add(1)
		a.mu.Unlock()
		go func() { defer a.wg.Done(); _, _ = a.options.Updater.Download(a.ctx) }()
		respond(w, 202, object{"ok": true, "update": a.options.Updater.Status()})
		return true
	case "/api/update/install":
		if a.options.Updater == nil {
			respond(w, 503, object{"error": "updates_unavailable"})
			return true
		}
		status := a.options.Updater.Status()
		if body["confirm"] != true || body["version"] != status["version"] || status["state"] != "ready" {
			respond(w, 400, object{"error": "update_confirmation_required"})
			return true
		}
		_, err = a.options.Updater.PrepareInstall(r.Context())
		if err == nil {
			respond(w, 200, object{"ok": true, "update": a.options.Updater.Status(), "restartRequired": true})
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			go a.Stop()
			return true
		}
	default:
		respond(w, 404, object{"error": "not_found"})
		return true
	}
	if err != nil {
		respond(w, 400, object{"error": err.Error(), "ok": false})
		return true
	}
	respond(w, 200, result)
	return true
}
