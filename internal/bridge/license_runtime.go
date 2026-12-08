package bridge

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

// Preferences remain compatible with the v2 desktop. Credentials and device
// sessions belong exclusively to the platform key helper, never this file.
func (a *App) readLicensePreferences() (session, error) {
	b, err := readOptional(a.path("session.json"))
	if err != nil || b == nil {
		return session{}, err
	}
	var saved session
	if err = json.Unmarshal(b, &saved); err != nil {
		return session{}, err
	}
	saved.Token, saved.Username, saved.Method = "", "", "activation"
	if saved.GrokRevision == "" {
		// TokenX 2.5 did not persist this field. Standalone Grok rereads the
		// file frequently, so a random value would cancel unchanged streams.
		saved.GrokRevision = digest(string(b))
	}
	return saved, nil
}
func (a *App) saveLicensePreferences() error {
	s := a.snapshot()
	return writeJSON(a.path("session.json"), object{"version": 1, "codexEnabled": s.Codex,
		"claudeEnabled": s.Claude, "grokEnabled": s.Grok, "grokRevision": s.GrokRevision, "antigravityEnabled": s.Antigravity, "workbuddyEnabled": s.WorkBuddy})
}

func (a *App) initializeLicense(saved session) {
	if !saved.Antigravity {
		if err := a.restoreAntigravity(); err != nil {
			a.report(err)
		}
	}
	if !saved.WorkBuddy {
		if err := a.restoreWorkBuddy(); err != nil {
			a.report(err)
		}
	}
	ctx, cancel := context.WithTimeout(a.ctx, 10*time.Second)
	restored, err := a.license.LoadSessionLocal(ctx)
	cancel()
	if err != nil {
		a.report(err)
	}
	a.syncLicenseState()
	a.mu.Lock()
	a.stateReady = true
	a.mu.Unlock()
	if a.options.Desktop && a.settingsError == "" && a.Settings().StartAtLogin {
		if err := a.configureStartup(true); err != nil {
			a.report(err)
		}
	}
	if restored && a.license.HasSession() {
		ctx, cancel := context.WithTimeout(a.ctx, 35*time.Second)
		if err = a.license.Renew(ctx, false); err != nil {
			a.report(err)
		}
		cancel()
		a.syncLicenseState()
		ctx, cancel = context.WithTimeout(a.ctx, 20*time.Second)
		if err := a.license.UpdateActive(ctx, a.anyLicensedService()); err != nil {
			a.report(err)
		}
		cancel()
		if a.license.Authorized() {
			a.prepareSelectedServices()
		}
	}
	a.startLicenseWatcher()
	a.startCommunications()
}
func (a *App) anyLicensedService() bool {
	s := a.snapshot()
	return a.license.HasSession() && (s.Codex && a.license.Allows("codex") || s.Claude && a.license.Allows("claude") || s.Grok && a.license.Allows("grok") || s.Antigravity && a.license.Allows("antigravity") || s.WorkBuddy && a.license.Allows("workbuddy"))
}
func (a *App) prepareSelectedServices() {
	s := a.snapshot()
	if s.Claude {
		if err := a.injectClaude(); err != nil {
			a.report(err)
		}
	}
	if s.Codex {
		if err := a.injectCodex(); err != nil {
			a.report(err)
		}
	}
	if s.Grok {
		if err := a.prepareGrok(); err != nil {
			a.report(err)
		}
	}
	if s.Antigravity {
		if err := a.injectAntigravity(a.ctx); err != nil {
			a.report(err)
		}
	}
	if s.WorkBuddy {
		if err := a.injectWorkBuddy(a.ctx); err != nil {
			a.report(err)
		}
	}
	a.startWatcher()
	a.mu.Lock()
	a.preparedLicenseScope = s.Token
	a.lastLicenseAuthorized = a.license.Authorized()
	a.mu.Unlock()
}
func (a *App) activateLicense(ctx context.Context, code string) (object, error) {
	if !strings.HasPrefix(strings.ToUpper(strings.TrimSpace(code)), "TX") {
		return nil, errors.New("invalid_code")
	}
	if err := a.license.Activate(ctx, code); err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.state.Codex, a.state.Claude, a.state.Grok, a.state.Antigravity, a.state.WorkBuddy = a.license.Allows("codex"), false, false, false, false
	a.state.GrokRevision = rand.Text()
	a.mu.Unlock()
	a.syncLicenseState()
	if err := a.saveLicensePreferences(); err != nil {
		return nil, err
	}
	if err := a.license.UpdateActive(ctx, a.anyLicensedService()); err != nil {
		a.report(err)
	}
	if a.license.Authorized() {
		a.prepareSelectedServices()
	}
	a.startLicenseWatcher()
	return object{"ok": true}, nil
}

// Scope is a server-provided catalog identity. A bearer renewal alone must not
// invalidate model caches; source/activation changes must invalidate all streams.
func (a *App) syncLicenseState() {
	snap := a.license.Snapshot()
	scope := a.license.Scope()
	if a.license.HasSession() && scope == "" {
		scope = str(nested(snap, "session", "licenseId"))
	}
	if !a.license.HasSession() {
		scope = ""
	}
	gen := a.license.Generation()
	policyKnown := obj(snap["grant"]) != nil || !a.license.HasSession()
	a.mu.Lock()
	old := a.state
	changed := a.state.Token != scope || a.licenseGeneration != gen
	if changed {
		a.state.Token = scope
		a.licenseGeneration = gen
		a.accountGeneration++
		a.bearer, a.expiry, a.rawModels, a.rawAt = "", 0, nil, time.Time{}
		a.resetImagesLocked()
		a.resetServiceLocked("claude")
		a.resetServiceLocked("grok")
		a.resetServiceLocked("antigravity")
		a.resetServiceLocked("workbuddy")
	}
	if policyKnown && !a.license.Allows("codex") {
		a.state.Codex = false
		if old.Codex {
			a.resetImagesLocked()
		}
	}
	if policyKnown && !a.license.Allows("claude") {
		a.state.Claude = false
		if old.Claude {
			a.resetServiceLocked("claude")
		}
	}
	if policyKnown && !a.license.Allows("grok") {
		a.state.Grok = false
		if old.Grok {
			a.resetServiceLocked("grok")
		}
	}
	if policyKnown && !a.license.Allows("antigravity") {
		a.state.Antigravity = false
		if old.Antigravity {
			a.resetServiceLocked("antigravity")
		}
	}
	if policyKnown && !a.license.Allows("workbuddy") {
		a.state.WorkBuddy = false
		if old.WorkBuddy {
			a.resetServiceLocked("workbuddy")
		}
	}
	live, passive := a.state, a.passiveSession
	a.mu.Unlock()
	if changed {
		a.models.setAccount(scope)
	}
	if passive {
		// A standalone gateway reloads the desktop-owned selection; it must
		// never rewrite that file or restore another process's client profiles.
		return
	}
	// This routine is called on the serialized lifecycle queue.
	if old.Codex && !live.Codex {
		if err := a.restoreCodex(); err != nil {
			a.report(err)
		}
	}
	if old.Claude && !live.Claude {
		if err := a.restoreClaude(); err != nil {
			a.report(err)
		}
	}
	if old.Antigravity && !live.Antigravity {
		if err := a.restoreAntigravity(); err != nil {
			a.report(err)
		}
	}
	if old.WorkBuddy && !live.WorkBuddy {
		if err := a.restoreWorkBuddy(); err != nil {
			a.report(err)
		}
	}
	if old.Codex != live.Codex || old.Claude != live.Claude || old.Grok != live.Grok || old.Antigravity != live.Antigravity || old.WorkBuddy != live.WorkBuddy {
		_ = a.saveLicensePreferences()
	}
}
func (a *App) startLicenseWatcher() {
	a.licenseWatchOnce.Do(func() {
		a.wg.Add(1)
		go func() {
			defer a.wg.Done()
			ticker := time.NewTicker(time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-a.ctx.Done():
					return
				case <-ticker.C:
					ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
					_ = a.license.Tick(ctx)
					_ = a.license.UpdateActive(ctx, a.anyLicensedService())
					_ = a.license.FlushCredits(ctx, false)
					cancel()
					a.actions.Lock()
					if a.ctx.Err() == nil {
						a.syncLicenseState()
						authorized := a.license.Authorized()
						a.mu.RLock()
						needsPrepare := !a.standaloneGrok && authorized && (!a.lastLicenseAuthorized || a.preparedLicenseScope != a.state.Token)
						a.mu.RUnlock()
						if needsPrepare && a.anyLicensedService() {
							a.prepareSelectedServices()
						}
						a.mu.Lock()
						a.lastLicenseAuthorized = authorized
						a.mu.Unlock()
					}
					a.actions.Unlock()
				}
			}
		}()
	})
}
func (a *App) licenseStatus() object {
	status := object(a.license.Snapshot())
	delete(status, "session")
	delete(status, "grant")
	delete(status, "modelCatalogScope")
	a.mu.RLock()
	s, ready, errText, effort := a.state, a.stateReady, a.lastError, a.lastEffort
	appearance := a.appearance
	a.mu.RUnlock()
	status["appearance"] = appearance
	status["ready"], status["initializing"] = ready, !ready
	status["connected"] = a.license.HasSession()
	status["verified"] = a.license.Authorized()
	status["codexEnabled"], status["claudeEnabled"], status["grokEnabled"] = s.Codex, s.Claude, s.Grok
	status["antigravityEnabled"] = s.Antigravity
	status["workbuddyEnabled"] = s.WorkBuddy
	status["effectiveActive"] = s.Codex && a.license.Allows("codex") && a.license.Authorized()
	status["claudeEffectiveActive"] = s.Claude && a.license.Allows("claude") && a.license.Authorized()
	status["grokEffectiveActive"] = s.Grok && a.license.Allows("grok") && a.license.Authorized()
	status["antigravityEffectiveActive"] = s.Antigravity && a.license.Allows("antigravity") && a.license.Authorized()
	status["workbuddyEffectiveActive"] = s.WorkBuddy && a.license.Allows("workbuddy") && a.license.Authorized()
	status["version"], status["releaseDate"] = a.options.Version, a.options.ReleaseDate
	if str(status["authError"]) == "" && errText != "" {
		status["authError"] = errText
	}
	status["proxyPort"], status["lastEffort"] = a.options.Ports.Codex, effort
	status["desktopLaunchSupported"], status["claudeDesktopLaunchSupported"], status["grokDesktopLaunchSupported"] = true, true, grokDesktopSupported()
	status["antigravityDesktopLaunchSupported"] = true
	status["workbuddyDesktopLaunchSupported"] = workbuddyDesktopSupported()
	status["codexModels"] = a.models.status()
	if a.options.Inbox != nil {
		status["inbox"] = a.options.Inbox.Status()
	}
	if a.options.Updater != nil {
		status["update"] = a.options.Updater.Status()
	}
	return status
}

type licensedServiceContext struct{}

func inferenceErrorStatus(err error) int {
	if _, ok := err.(license.Error); !ok {
		return 502
	}
	switch license.Code(err) {
	case "not_activated", "invalid_session", "invalid_code":
		return 401
	case "service_not_enabled", "license_disabled", "license_expired", "authorization_changed", "device_mismatch":
		return 403
	case "credit_limit_reached", "daily_limit_reached":
		return 429
	case "model_pricing_unavailable", "unsupported_credit_request":
		return 400
	case "credit_usage_unavailable", "verification_unavailable", "verification_timeout":
		return 503
	default:
		return 502
	}
}

type licensedIdentityContext struct{}
type requestLicenseScope struct {
	generation uint64
	scope      string
}

func (a *App) licensedContextValid(ctx context.Context) bool {
	if a.license == nil {
		return true
	}
	snapshot, ok := ctx.Value(licensedIdentityContext{}).(requestLicenseScope)
	return !ok || (a.license.HasSession() && a.license.Generation() == snapshot.generation && a.license.Scope() == snapshot.scope)
}

func (a *App) licensedHandler(service string, next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.license == nil {
			next(w, r)
			return
		}
		if !a.license.HasSession() || !a.license.Allows(service) {
			respond(w, 403, object{"error": "service_not_enabled"})
			return
		}
		gen, scope := a.license.Generation(), a.license.Scope()
		parent := context.WithValue(withLicensedService(r.Context(), service), licensedIdentityContext{}, requestLicenseScope{gen, scope})
		ctx, cancel := context.WithCancel(parent)
		defer cancel()
		// Revocation, service changes and time leases invalidate in-flight work.
		// Credit exhaustion applies to the next request, allowing the admitted
		// response to finish and deliver its measured usage.
		go func() {
			ticker := time.NewTicker(250 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					s := a.snapshot()
					selected := map[string]bool{"codex": s.Codex, "claude": s.Claude, "grok": s.Grok, "antigravity": s.Antigravity, "workbuddy": s.WorkBuddy}[service]
					mode := str(nested(a.license.Snapshot(), "quota", "mode"))
					if !selected || !a.license.HasSession() || !a.license.Allows(service) || a.license.Generation() != gen || a.license.Scope() != scope || (mode == "time" && !a.license.Authorized()) {
						cancel()
						return
					}
				}
			}
		}()
		next(w, r.WithContext(ctx))
	})
}
func withLicensedService(ctx context.Context, service string) context.Context {
	return context.WithValue(ctx, licensedServiceContext{}, service)
}
func (a *App) licensedToken(ctx context.Context) (string, error) {
	service, _ := ctx.Value(licensedServiceContext{}).(string)
	if service == "" {
		for _, name := range []string{"codex", "claude", "grok", "antigravity", "workbuddy"} {
			if a.license.Allows(name) {
				service = name
				break
			}
		}
	}
	a.mu.Lock()
	force := a.forceLicenseRenew
	a.forceLicenseRenew = false
	a.mu.Unlock()
	token, err := a.license.Token(ctx, service, force)
	if err != nil {
		return "", err
	}
	if !a.licensedContextValid(ctx) {
		return "", errors.New("source_switch_pending")
	}
	a.mu.Lock()
	a.bearer = token
	a.mu.Unlock()
	return token, nil
}

type licensedRequest struct {
	identity *license.Identity
	model    string
	context  context.Context
}

func (a *App) prepareLicensedRequest(ctx context.Context, method, address string, body []byte) (*licensedRequest, error) {
	if !a.licensedContextValid(ctx) {
		return nil, errors.New("source_switch_pending")
	}
	if a.license == nil || method != "POST" {
		return nil, nil
	}
	service, _ := ctx.Value(licensedServiceContext{}).(string)
	if service == "" {
		return nil, nil
	} // Startup catalog probes have their own bounded path.
	u, err := url.Parse(address)
	if err != nil || u.Hostname() != "api.githubcopilot.com" {
		return nil, err
	}
	if !strings.HasSuffix(u.Path, "/responses") && !strings.HasSuffix(u.Path, "/responses/compact") && !strings.HasSuffix(u.Path, "/chat/completions") && !strings.HasSuffix(u.Path, "/messages") {
		return nil, nil
	}
	var payload object
	if err = json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	model := str(payload["model"])
	if err = a.license.BeforeInference(ctx, model, service); err != nil {
		return nil, err
	}
	if !a.licensedContextValid(ctx) {
		return nil, errors.New("source_switch_pending")
	}
	return &licensedRequest{identity: a.license.Capture(), model: model, context: ctx}, nil
}

type usageReadCloser struct {
	io.ReadCloser
	observer io.Writer
	finish   func()
	once     sync.Once
	valid    func() bool
}

func (r *usageReadCloser) Read(p []byte) (int, error) {
	if r.valid != nil && !r.valid() {
		_ = r.Close()
		return 0, errors.New("authorization_changed")
	}
	n, err := r.ReadCloser.Read(p)
	if r.valid != nil && !r.valid() {
		_ = r.Close()
		return 0, errors.New("authorization_changed")
	}
	if n > 0 {
		_, _ = r.observer.Write(p[:n])
	}
	if err != nil {
		r.once.Do(r.finish)
	}
	return n, err
}
func (r *usageReadCloser) Close() error { err := r.ReadCloser.Close(); r.once.Do(r.finish); return err }
func (a *App) observeLicensedResponse(response *http.Response, tracked *licensedRequest) {
	if response.StatusCode < 200 || response.StatusCode >= 300 || tracked.identity == nil {
		return
	}
	observer := license.NewUsageObserver(tracked.model, response.Header.Get("Content-Type"), response.Header.Get("Content-Encoding"),
		func() int64 { return a.license.ServerNow() }, func(record license.UsageRecord) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if err := a.license.RecordFor(ctx, tracked.identity, record); err != nil {
				a.report(err)
			}
		})
	response.Body = &usageReadCloser{ReadCloser: response.Body, observer: observer, finish: observer.Finish, valid: func() bool { return tracked.context.Err() == nil && a.licensedContextValid(tracked.context) }}
}

func (a *App) captureLicenseUsage() *license.Identity {
	if a.license == nil {
		return nil
	}
	return a.license.Capture()
}
func (a *App) recordImageUsage(identity *license.Identity, model string, data []byte) {
	if identity == nil {
		return
	}
	var response map[string]any
	_ = json.Unmarshal(data, &response)
	usage, _ := response["usage"].(map[string]any)
	record := license.NormalizeUsage(model, usage, true, a.license.ServerNow())
	if number(nested(a.license.Snapshot(), "grant", "imageUsageReporting")) != 1 {
		record.HasImage = false
		record.ImageInputTokens = nil
		record.CachedImageInputTokens = nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := a.license.RecordFor(ctx, identity, record); err != nil {
		a.report(err)
	}
}
