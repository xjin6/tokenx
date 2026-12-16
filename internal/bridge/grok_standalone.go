package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"time"
)

// LoadGrokSession consumes only the desktop-owned session. Standalone execution
// never injects/restores other client configuration or rewrites that session.
func (a *App) LoadGrokSession() error {
	a.mu.Lock()
	a.passiveSession = true
	a.mu.Unlock()
	if a.license != nil {
		if _, err := os.Lstat(a.path("disconnect-pending.json")); !errors.Is(err, os.ErrNotExist) {
			a.mu.Lock()
			a.state.Grok = false
			a.resetServiceLocked("grok")
			a.mu.Unlock()
			return errors.New("desktop sign-out pending")
		}
		saved, err := a.readLicensePreferences()
		if err != nil {
			return err
		}
		ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
		defer cancel()
		if !a.license.HasSession() {
			if _, err = a.license.Restore(ctx); err != nil {
				return err
			}
		}
		saved.Codex, saved.Claude, saved.Antigravity, saved.WorkBuddy = false, false, false, false
		a.mu.Lock()
		saved.Token = a.state.Token
		if saved.Grok != a.state.Grok || saved.GrokRevision != a.state.GrokRevision {
			a.resetServiceLocked("grok")
		}
		a.state = saved
		a.mu.Unlock()
		a.syncLicenseState()
		return a.license.UpdateActive(ctx, a.anyLicensedService())
	}
	data, err := os.ReadFile(a.path("session.json"))
	var saved session
	var fields object
	if err == nil {
		err = json.Unmarshal(data, &saved)
		if err == nil {
			err = json.Unmarshal(data, &fields)
		}
	}
	if err != nil {
		saved = session{}
	} else {
		if _, ok := fields["grokEnabled"]; !ok {
			saved.Grok = true
		}
		if saved.GrokRevision == "" {
			saved.GrokRevision = digest(string(data))
		}
	}
	saved.Codex = false
	saved.Claude = false
	saved.Antigravity = false
	saved.WorkBuddy = false
	a.mu.Lock()
	if a.state.Token != saved.Token || a.state.Grok != saved.Grok || a.state.GrokRevision != saved.GrokRevision {
		if a.state.Token != saved.Token {
			a.bearer = ""
			a.expiry = 0
			a.rawModels = nil
			a.rawAt = time.Time{}
			a.accountGeneration++
		}
		a.state = saved
		a.resetServiceLocked("grok")
	}
	a.mu.Unlock()
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (a *App) StartGrokOnly() error {
	a.mu.Lock()
	a.standaloneGrok = true
	a.passiveSession = true
	a.mu.Unlock()
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", a.options.Ports.Grok))
	if err != nil {
		return fmt.Errorf("Grok port is already in use; reuse the running bridge: %w", err)
	}
	var refresh sync.Mutex
	load := func() {
		refresh.Lock()
		defer refresh.Unlock()
		if err := a.LoadGrokSession(); err != nil {
			a.report(err)
		}
	}
	load()
	if a.license != nil {
		a.startLicenseWatcher()
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		load()
		a.licensedHandler("grok", a.grokGateway).ServeHTTP(w, r)
	}), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second, BaseContext: func(net.Listener) context.Context { return a.ctx }}
	a.servers = append(a.servers, server)
	a.wg.Add(2)
	go func() {
		defer a.wg.Done()
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			a.report(err)
		}
	}()
	go func() {
		defer a.wg.Done()
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-a.ctx.Done():
				return
			case <-ticker.C:
				load()
			}
		}
	}()
	return nil
}
