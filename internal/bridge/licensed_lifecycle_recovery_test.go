package bridge

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

// A second app can restore the first app's fixture identity. The only network
// endpoint is the private loopback Worker fixture with an in-memory database.
type lifecycleDevice struct {
	bridgeTestDevice
	busyRead, denyDelete    atomic.Bool
	reads, creates, deletes atomic.Int32
	deadlines               []time.Time
}

func (d *lifecycleDevice) Identity(ctx context.Context, create bool) (map[string]any, error) {
	if create {
		d.creates.Add(1)
	}
	return d.bridgeTestDevice.Identity(ctx, create)
}
func (d *lifecycleDevice) ReadSession(ctx context.Context) (*license.Session, error) {
	d.reads.Add(1)
	deadline, _ := ctx.Deadline()
	d.deadlines = append(d.deadlines, deadline)
	if d.busyRead.Swap(false) {
		return nil, license.Error("device_store_busy")
	}
	return d.bridgeTestDevice.ReadSession(ctx)
}
func (d *lifecycleDevice) DeleteSession(ctx context.Context) error {
	d.deletes.Add(1)
	if d.denyDelete.Load() {
		return license.Error("device_store_denied")
	}
	return d.bridgeTestDevice.DeleteSession(ctx)
}

func licensedLifecycle(t *testing.T) (*App, *lifecycleDevice, func() *App) {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node needed for in-memory Worker fixture")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	command := exec.CommandContext(ctx, "node", "../license/testdata/worker-fixture.mjs")
	t.Cleanup(func() {
		cancel()
		if command.Process != nil {
			_ = command.Wait()
		}
	})
	stdout, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = command.Start(); err != nil {
		t.Fatal(err)
	}
	scanner := bufio.NewScanner(stdout)
	var endpoint struct{ URL, Code string }
	if !scanner.Scan() || json.Unmarshal(scanner.Bytes(), &endpoint) != nil || endpoint.URL == "" {
		t.Fatal("fixture failed to start")
	}
	home := t.TempDir()
	d := &lifecycleDevice{}
	newApp := func() *App {
		t.Helper()
		client, err := license.New(license.Options{ServiceURL: endpoint.URL, HTTPClient: http.DefaultClient, Device: d, Home: home})
		if err != nil {
			t.Fatal(err)
		}
		a, err := New(Options{License: client, Home: home, CodexHome: filepath.Join(home, ".codex"), WorkBuddyHome: filepath.Join(home, ".workbuddy-ai"),
			Client: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				return nil, errors.New("unexpected upstream request during restored-provider test")
			})},
			ReadEnvironment:  func(string) (*string, error) { return nil, nil },
			WriteEnvironment: func(string, *string) error { return nil },
			Startup:          func(bool) error { return nil },
			NativeCatalog:    func(context.Context, string) ([]object, error) { return nil, nil },
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := a.Stop(); err != nil {
				t.Error(err)
			}
		})
		return a
	}
	a := newApp()
	if err := a.license.Activate(ctx, endpoint.Code); err != nil {
		t.Fatal(err)
	}
	a.syncLicenseState()
	return a, d, newApp
}

func TestLicensedLifecycleWarmCatalogAndBusyRestore(t *testing.T) {
	a, d, restart := licensedLifecycle(t)
	setVerifiedModels(a, fastPair("gpt-6-astra"))
	files := map[string][]byte{}
	for _, name := range []string{"codex-model-capabilities.json", "codex-model-catalog.json"} {
		data, err := os.ReadFile(a.path(name))
		if err != nil || !bytes.Contains(data, []byte("gpt-6-astra")) {
			t.Fatal("warm catalog fixture failed", name, err)
		}
		files[name] = data
	}
	if err := a.Stop(); err != nil {
		t.Fatal(err)
	}
	b := restart()
	d.busyRead.Store(true)
	start := time.Now()
	if restored, err := b.loadSavedLicense(); !restored || err != nil {
		t.Fatal("a temporary device error prevented restore", err)
	}
	if d.reads.Load() != 2 || d.creates.Load() != 1 || len(d.deadlines) != 2 || d.deadlines[0].IsZero() ||
		!d.deadlines[0].Equal(d.deadlines[1]) || d.deadlines[0].Sub(start) > 16*time.Second {
		t.Fatal("storage retries recreated an identity or exceeded the single startup budget")
	}
	b.syncLicenseState()
	if b.license.Authorized() || len(b.models.visible()) != 0 {
		t.Fatal("unverified local session authorized the cached catalog")
	}
	for name, before := range files {
		data, err := os.ReadFile(b.path(name))
		if err != nil || !bytes.Equal(before, data) {
			t.Fatal("local session replaced the catalog before source verification", name, err)
		}
	}
	b.report(license.Error("device_store_busy"))
	if err := b.license.Renew(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	b.syncLicenseState()
	if !b.license.Authorized() || b.license.Scope() != a.license.Scope() || len(b.models.visible()) != 2 || findFastModel("gpt-6-astra", b.models.visible()) == nil {
		t.Fatal("verified source did not recover its own cached catalog")
	}
	if status := b.licenseStatus(); str(status["authError"]) != "" || status["verified"] != true {
		t.Fatal("stale storage feedback after successful recovery")
	}
}

func TestLicensedLifecycleDisconnectFailureNeverRestoresStaleSession(t *testing.T) {
	a, d, restart := licensedLifecycle(t)
	config := a.tokenXClaudeSettingsFile()
	if err := writeJSON(config, object{"theme": "personal", "env": object{"ANTHROPIC_MODEL": "preserve"}}); err != nil {
		t.Fatal(err)
	}
	a.mu.Lock()
	a.state.Claude = true
	a.markLocked("claude", true, "active", "")
	a.mu.Unlock()
	if err := a.saveLicensePreferences(); err != nil {
		t.Fatal(err)
	}
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if !a.needsRestore("claude") {
		t.Fatal("missing managed Claude fixture")
	}
	d.denyDelete.Store(true)
	if w := controlCall(a, "/api/disconnect", object{}); w.Code != 400 {
		t.Fatal("failed device deletion was hidden", w.Code)
	}
	if a.license.HasSession() || a.active("claude") || a.needsRestore("claude") {
		t.Fatal("sign-out left a live grant or owned settings")
	}
	restored, _, err := readSettingsObject(config)
	if err != nil || restored["theme"] != "personal" || nested(restored, "env", "ANTHROPIC_MODEL") != "preserve" ||
		nested(restored, "env", "ANTHROPIC_AUTH_TOKEN") != nil || nested(restored, "env", "ANTHROPIC_BASE_URL") != nil {
		t.Fatal("personal Claude settings were not restored", err)
	}
	path := a.path("disconnect-pending.json")
	if _, err := os.Stat(path); err != nil {
		t.Fatal("missing durable sign-out intent", err)
	}
	if err := a.Stop(); err != nil {
		t.Fatal(err)
	}
	b := restart()
	if restored, err := b.loadSavedLicense(); restored || err == nil || b.license.HasSession() || d.reads.Load() != 0 {
		t.Fatal("an unavailable secure store reopened an explicitly disconnected session")
	}
	d.denyDelete.Store(false)
	if restored, err := b.loadSavedLicense(); restored || err != nil || b.license.HasSession() || d.reads.Load() != 0 {
		t.Fatal("recovery should only complete pending deletion", err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("sign-out marker survived successful cleanup", err)
	}
	if restored, err := b.loadSavedLicense(); restored || err != nil || d.reads.Load() != 1 || d.creates.Load() != 1 {
		t.Fatal("old activation returned on subsequent launch", err)
	}
}

func TestLicensedLifecycleSameSourceKeepsLiveEpoch(t *testing.T) {
	a, _, _ := licensedLifecycle(t)
	a.mu.Lock()
	a.state.Claude = true
	a.markLocked("claude", true, "active", "")
	before := a.providerLocked("claude")
	epoch := a.claudeCtx
	a.preparedLicenseScope = a.state.Token
	a.lastLicenseAuthorized = false
	a.mu.Unlock()
	if err := a.license.Renew(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	a.actions.Lock()
	a.syncLicenseState()
	a.prepareSelectedServices()
	a.actions.Unlock()
	a.mu.RLock()
	after := a.providerLocked("claude")
	same := a.claudeCtx == epoch
	a.mu.RUnlock()
	if !same || epoch.Err() != nil || after != before || !a.active("claude") || a.licenseStatus()["claudeEffectiveActive"] != true {
		t.Fatal("same-source renewal reset an already active provider", before, after)
	}
	if a.needsRestore("claude") {
		t.Fatal("renewal rewrote the active provider configuration")
	}
}

func TestLicensedToggleReturnsEffectiveStateAndSavesOnlyPreferences(t *testing.T) {
	a, _, _ := licensedLifecycle(t)
	a.watchOnce.Do(func() {}) // Never inspect a real Codex process.
	setVerifiedModels(a, fastPair("gpt-6.3-astra"))
	for _, enabled := range []bool{true, false} {
		w := controlCall(a, "/api/toggle-codex", object{})
		reply := decodedServiceResponse(t, w)
		if w.Code != 200 || reply["codexEnabled"] != enabled || reply["effectiveActive"] != enabled {
			t.Fatalf("toggle did not carry its own effective state: status=%d", w.Code)
		}
		stored, err := os.ReadFile(a.path("session.json"))
		if err != nil {
			t.Fatal(err)
		}
		var fields object
		if json.Unmarshal(stored, &fields) != nil || fields["codexEnabled"] != enabled || fields["version"] != float64(1) {
			t.Fatal("expected versioned TokenX preferences")
		}
		for key := range fields {
			if !contains([]string{"version", "codexEnabled", "claudeEnabled", "grokEnabled", "grokRevision", "antigravityEnabled", "workbuddyEnabled"}, key) {
				t.Fatalf("unexpected field in local preferences: %s", key)
			}
		}
	}
	if w := controlCall(a, "/api/toggle-grok", object{}); w.Code == 200 || a.active("grok") {
		t.Fatal("an unavailable service was enabled")
	}
}
