package bridge

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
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
func (a *App) saveLicensePreferences() error { return a.writeLicensePreferences(a.snapshot()) }

func (a *App) writeLicensePreferences(s session) error {
	return writeJSON(a.path("session.json"), object{"version": 1, "codexEnabled": s.Codex,
		"claudeEnabled": s.Claude, "grokEnabled": s.Grok, "grokRevision": s.GrokRevision, "antigravityEnabled": s.Antigravity, "workbuddyEnabled": s.WorkBuddy})
}

// Only a temporary failure reading an existing session is eligible. A retry
// must never create a new key, claim a slot, or revive a disconnected session.
func (a *App) loadSavedLicense() (bool, error) {
	ctx, cancel := context.WithTimeout(a.ctx, 15*time.Second)
	defer cancel()
	if pending, err := a.finishPendingDisconnect(ctx); pending || err != nil {
		return false, err
	}
	gen := a.license.Generation()
	for attempt := 0; ; attempt++ {
		restored, err := a.license.LoadSessionLocal(ctx)
		if !restored && errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return false, license.Error("device_store_busy")
		}
		if restored || attempt == 2 || a.ctx.Err() != nil {
			return restored, err
		}
		switch license.Code(err) {
		case "device_store_busy", "device_helper_missing", "device_helper_failed", "device_store_unavailable":
		default:
			return false, err
		}
		delay := time.Duration(attempt+1) * time.Second
		if err = waitDeviceRetry(ctx, delay); err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				return false, license.Error("device_store_busy")
			}
			return false, err
		}
		if a.license.Generation() != gen || a.license.HasSession() {
			return false, context.Canceled
		}
	}
}

// A sign-out that lost access to the secure store must never turn into a
// silent reactivation on restart. The marker contains no session data.
func (a *App) finishPendingDisconnect(ctx context.Context) (bool, error) {
	file := a.path("disconnect-pending.json")
	if _, err := os.Lstat(file); errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	if err := a.license.Disconnect(ctx); err != nil {
		return true, err
	}
	if err := removeOptional(a.path("session.json")); err != nil {
		return true, err
	}
	return true, removeOptional(file)
}

func (a *App) initializeLicense(saved session) {
	restored, err := a.loadSavedLicense()
	if err != nil {
		a.report(err)
	}
	if !restored {
		// Unreadable secure storage is not an explicit sign-out. Leave the
		// selection on disk for the next successful read.
		saved = session{}
		a.mu.Lock()
		a.state = saved
		a.initializeRowsLocked(saved)
		a.mu.Unlock()
	}
	a.syncLicenseState()
	a.mu.Lock()
	a.stateReady = true
	a.mu.Unlock()
	a.recoverInterrupted(saved)
	if a.options.Desktop && a.settingsError == "" && a.Settings().StartAtLogin {
		if err := a.configureStartup(true); err != nil {
			a.report(err)
		}
	}
	if restored && a.license.HasSession() {
		ctx, cancel := context.WithTimeout(a.ctx, 35*time.Second)
		err = a.license.Renew(ctx, false)
		cancel()
		if err != nil {
			a.report(err)
		}
		a.syncLicenseState()
		a.updateLicensedActivity()
		a.startLicenseWatcher()
		if a.license.Authorized() {
			a.prepareSelectedServices()
		}
	}
	a.startLicenseWatcher()
	a.startCommunications()
}

func (a *App) anyLicensedService() bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	for _, name := range providers {
		row := a.providerLocked(name)
		if (a.activeLocked(name) || row.Phase == "preparing" && row.Requested) && a.license.Allows(name) {
			return true
		}
	}
	return false
}

func (a *App) updateLicensedActivity() {
	ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
	defer cancel()
	if err := a.license.UpdateActive(ctx, a.anyLicensedService()); err != nil {
		a.report(err)
	}
}

func (a *App) prepareSelectedServices() {
	a.mu.Lock()
	gen := a.accountGeneration
	a.preparedLicenseScope = a.state.Token
	a.lastLicenseAuthorized = a.license.Authorized()
	for _, name := range providers {
		row := a.providerLocked(name)
		if *a.state.flag(name) && !a.activeLocked(name) && row.Phase != "pending_restore" && a.preparing[name] == nil {
			a.markLocked(name, true, "preparing", "")
		}
	}
	a.mu.Unlock()
	_ = a.prepareProviders(gen)
	if a.ctx.Err() == nil && a.license.HasSession() {
		a.startWatcher()
		a.updateLicensedActivity()
	}
}
func (a *App) activateLicense(ctx context.Context, code string) (object, error) {
	if !strings.HasPrefix(strings.ToUpper(strings.TrimSpace(code)), "TX") {
		return nil, errors.New("invalid_code")
	}
	a.mu.RLock()
	for _, name := range providers {
		if a.providerLocked(name).Phase == "pending_restore" {
			a.mu.RUnlock()
			return nil, errors.New("Retry pending client restores before connecting")
		}
	}
	a.mu.RUnlock()
	if _, err := a.finishPendingDisconnect(ctx); err != nil {
		return nil, err
	}
	if err := a.license.Activate(ctx, code); err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.state.Codex, a.state.Claude, a.state.Grok, a.state.Antigravity, a.state.WorkBuddy = a.license.Allows("codex"), false, false, false, false
	a.state.GrokRevision = rand.Text()
	a.initializeRowsLocked(a.state)
	a.mu.Unlock()
	a.syncLicenseState()
	if err := a.saveLicensePreferences(); err != nil {
		return nil, err
	}
	if err := a.license.UpdateActive(ctx, a.anyLicensedService()); err != nil {
		a.report(err)
	}
	a.startLicenseWatcher()
	if a.license.Authorized() {
		a.prepareSelectedServices()
	}
	return a.providerSummary(object{"ok": true}), nil
}

// Scope is a server-provided catalog identity. A bearer renewal alone must not
// invalidate model caches; source/activation changes must invalidate all streams.
func (a *App) syncLicenseState() {
	snap := a.license.Snapshot()
	scope := str(snap["modelCatalogScope"])
	gen, _ := snap["generation"].(uint64)
	policyKnown := obj(snap["grant"]) != nil || snap["connected"] != true
	a.mu.Lock()
	old := a.state
	changed := a.state.Token != scope || a.licenseGeneration != gen
	if changed {
		a.changeAccountLocked()
		a.state.Token = scope
		a.licenseGeneration = gen
		a.preparedLicenseScope = ""
		a.lastLicenseAuthorized = false
	}
	revoked := []string{}
	for _, name := range providers {
		row := a.providerLocked(name)
		if row.Phase == "pending_restore" {
			*a.state.flag(name) = false
			continue
		}
		if policyKnown && nested(snap, "services", name) != true {
			if *old.flag(name) || row.Requested || row.Phase == "preparing" {
				if cancel := a.preparing[name]; cancel != nil {
					cancel()
					delete(a.preparing, name)
				}
				*a.state.flag(name) = false
				a.resetProviderLocked(name)
				a.markLocked(name, false, "paused", "")
				revoked = append(revoked, name)
			}
		} else if changed && a.providers != nil && !a.passiveSession {
			if *a.state.flag(name) {
				a.markLocked(name, true, "preparing", "")
			} else {
				a.markLocked(name, false, "paused", "")
			}
		}
	}
	passive := a.passiveSession
	a.mu.Unlock()
	// Until a signed renewal establishes the actual source, never replace
	// the previous model catalog with an empty one keyed by license ID.
	if changed && policyKnown {
		a.models.setAccount(scope)
	}
	if passive {
		return
	}
	for _, name := range revoked {
		if *old.flag(name) || a.needsRestore(name) {
			if err := a.finishRestore(name); err != nil {
				a.report(err)
			}
		}
	}
	if len(revoked) != 0 && a.license.HasSession() {
		if err := a.saveLicensePreferences(); err != nil {
			a.report(err)
		}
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
					_ = a.license.TickActive(a.ctx, a.anyLicensedService)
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
	ready, errText, effort := a.stateReady, a.lastError, a.lastEffort
	a.providerSummaryLocked(status)
	appearance := a.appearance
	a.mu.RUnlock()
	status["appearance"] = appearance
	status["ready"], status["initializing"] = ready, !ready
	status["version"], status["releaseDate"] = a.options.Version, a.options.ReleaseDate
	if status["connected"] != true && str(status["authError"]) == "" && errText != "" {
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
	case "credit_usage_unavailable", "verification_unavailable", "verification_timeout", "operation_cancelled", "credit_verification_unavailable":
		return 503
	default:
		return 502
	}
}

type licensedIdentityContext struct{}
type admissionContext struct{}

// A time lease is needed before dispatch and throughout the stream. While
// preparing the request we may still be obtaining that very lease. Revocation
// and changes of account or service are enforced throughout both phases.
func (a *App) markAdmission(ctx context.Context) error {
	admitted, _ := ctx.Value(admissionContext{}).(*atomic.Bool)
	if admitted == nil || a.license == nil {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return context.Cause(ctx)
	}
	identity := ctx.Value(licensedIdentityContext{}).(requestLicenseScope)
	service := ctx.Value(licensedServiceContext{}).(string)
	if err := a.license.CheckRequest(service, identity.scope, identity.generation, true); err != nil {
		return err
	}
	admitted.Store(true)
	return nil
}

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
		a.mu.RLock()
		ready := a.activeLocked(service) && a.state.Token == scope && a.licenseGeneration == gen
		a.mu.RUnlock()
		if !ready {
			respond(w, 403, object{"error": "bridge_not_ready"})
			return
		}
		parent := context.WithValue(withLicensedService(r.Context(), service), licensedIdentityContext{}, requestLicenseScope{gen, scope})
		var admitted atomic.Bool
		parent = context.WithValue(parent, admissionContext{}, &admitted)
		ctx, cancel := context.WithCancelCause(parent)
		defer cancel(nil)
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
					// Codex may finish an admitted stream after a local pause.
					// Revocation, source changes and quota expiry still cancel it.
					selected := service == "codex" || a.active(service)
					if !selected {
						cancel(license.Error("service_not_enabled"))
						return
					}
					if err := a.license.CheckRequest(service, scope, gen, admitted.Load()); err != nil {
						cancel(err)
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
