package bridge

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"sync"
)

const claudeModelCache = "claude-desktop-models.json"

// This UUID is the installed TokenX v2 ownership identity. Kobashi's native
// implementation is the behavior reference, but its profile must stay foreign.
const claudeProfileID = "4a5d871a-6dfa-443f-9d5e-731637905e8c"

var claudeProfileKeys = []string{"inferenceGatewayBaseUrl", "inferenceGatewayAuthScheme", "inferenceGatewayApiKey", "inferenceProvider", "modelDiscoveryEnabled", "inferenceModels"}
var claudeDesktopMu sync.Mutex

func readDesktopObject(path string) (object, error) {
	data, err := readOptional(path)
	if err != nil || data == nil {
		return nil, err
	}
	v, err := decodeObject(bytes.TrimPrefix(data, []byte("\ufeff")))
	if err != nil {
		return nil, fmt.Errorf("Expected a JSON object in %s", filepath.Base(path))
	}
	return v, nil
}
func writeDesktopObject(path string, value object) error {
	mode := os.FileMode(0600)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}
	if err := writeJSON(path, value); err != nil {
		return err
	}
	return os.Chmod(path, mode)
}
func writeDesktopChange(path string, before, after object, removeEmpty bool) error {
	if removeEmpty && len(after) == 0 {
		if before != nil {
			return removeOptional(path)
		}
		return nil
	}
	if reflect.DeepEqual(before, after) {
		return nil
	}
	return writeDesktopObject(path, after)
}
func copyObject(v object) object {
	out := object{}
	for k, v := range v {
		out[k] = v
	}
	return out
}
func picked(v object, keys []string) object {
	out := object{}
	for _, key := range keys {
		if value, ok := v[key]; ok {
			out[key] = value
		}
	}
	return out
}
func restoredKeys(v object, keys []string, saved object) object {
	out := copyObject(v)
	for _, key := range keys {
		delete(out, key)
	}
	for key, value := range saved {
		out[key] = value
	}
	return out
}

func revertMatchingDesktopKeys(current object, keys []string, saved, expected object) object {
	matching := []string{}
	for _, key := range keys {
		value, present := current[key]
		injected, tracked := expected[key]
		if present == tracked && reflect.DeepEqual(value, injected) {
			matching = append(matching, key)
		}
	}
	return restoredKeys(current, matching, picked(saved, matching))
}

// Earlier native snapshots did not record expected profile fields. Only infer
// ownership for their exact local route and the existing TokenX gateway key;
// never regenerate a key or claim another gateway during cleanup.
func (a *App) inferredClaudeProfileExpected(profile object) object {
	key, err := readOptional(a.path("claude-gateway-key"))
	if err != nil || len(key) == 0 || profile["inferenceProvider"] != "gateway" ||
		profile["inferenceGatewayBaseUrl"] != fmt.Sprintf("http://127.0.0.1:%d/claude-desktop", a.options.Ports.Claude) ||
		profile["inferenceGatewayApiKey"] != strings.TrimSpace(string(key)) {
		return nil
	}
	return picked(profile, claudeProfileKeys)
}
func (a *App) localGatewayKey(name string, strict bool) (string, error) {
	path := a.path(name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return "", err
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err == nil {
		_, err = file.WriteString(hex.EncodeToString(key))
		closeErr := file.Close()
		if err == nil {
			err = closeErr
		}
	}
	if err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	return readLocalGatewayKey(path, strict)
}

func readLocalGatewayKey(path string, strict bool) (string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("Invalid local gateway key file")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	value := strings.TrimSpace(string(data))
	if value == "" {
		return "", errors.New("Empty local gateway key")
	}
	if strict {
		decoded, e := hex.DecodeString(value)
		if e != nil || len(decoded) != 32 || strings.ToLower(value) != value {
			return "", errors.New("Invalid local Grok gateway key file")
		}
	}
	return value, nil
}
func (a *App) claudeGatewayKey() (string, error) {
	return a.localGatewayKey("claude-gateway-key", false)
}
func claudeDesktopDirs(home, platform, local string) []string {
	base := filepath.Join(home, "Library", "Application Support")
	if platform == "windows" {
		base = local
		if base == "" {
			base = filepath.Join(home, "AppData", "Local")
		}
	} else if platform == "linux" {
		base = filepath.Join(home, ".config")
	} else if platform != "darwin" {
		return nil
	}
	dirs := []string{}
	for _, name := range []string{"Claude", "Claude-3p"} {
		exact := filepath.Join(base, name)
		if platform == "windows" {
			if _, err := os.Stat(exact); errors.Is(err, os.ErrNotExist) {
				entries, _ := os.ReadDir(base)
				names := []string{}
				for _, e := range entries {
					if e.IsDir() && strings.HasPrefix(e.Name(), "Claude") && strings.Contains(e.Name(), "-3p") == strings.Contains(name, "-3p") {
						names = append(names, e.Name())
					}
				}
				sort.Strings(names)
				for _, n := range names {
					candidate := filepath.Join(base, n)
					if _, e := os.Stat(filepath.Join(candidate, "claude_desktop_config.json")); e == nil {
						exact = candidate
						break
					}
				}
			}
		}
		dirs = append(dirs, exact)
	}
	return dirs
}

type claudeDesktopFiles struct {
	Configs       []string
	Profile, Meta string
}

func desktopFiles(dirs []string) (claudeDesktopFiles, error) {
	if len(dirs) != 2 {
		return claudeDesktopFiles{}, errors.New("Invalid Claude Desktop state directories")
	}
	library := filepath.Join(dirs[1], "configLibrary")
	return claudeDesktopFiles{Configs: []string{filepath.Join(dirs[0], "claude_desktop_config.json"), filepath.Join(dirs[1], "claude_desktop_config.json")}, Profile: filepath.Join(library, claudeProfileID+".json"), Meta: filepath.Join(library, "_meta.json")}, nil
}
func readDesktopMeta(path string) (object, error) {
	meta, err := readDesktopObject(path)
	if err != nil {
		return nil, err
	}
	if v, ok := meta["entries"]; ok && arr(v) == nil {
		return nil, errors.New("Expected a Claude configLibrary entries array")
	}
	return meta, nil
}
func claudeDesktopModels(routes []claudeRoute) []any {
	out := []any{}
	for _, r := range routes {
		entry := object{"name": r.ID}
		if r.Name != "" {
			entry["labelOverride"] = r.Name
		}
		if r.BehavesAs != "" && r.MaxEffort != "" {
			entry["behavesAs"] = r.BehavesAs
			entry["maxEffort"] = r.MaxEffort
		}
		if r.Supports1M {
			entry["supports1m"] = true
			entry["prefer1m"] = true
		}
		out = append(out, entry)
		if len(out) == 200 {
			break
		}
	}
	return out
}

// A v2 profile can still point to an old dynamic loopback port. Its journal
// proves the exact original local route and key, including interrupted writes.
// A different loopback server is just as foreign as a remote gateway.
func ownedClaudeDesktopRoute(profile, state object) bool {
	base, ok := strings.CutSuffix(str(profile["inferenceGatewayBaseUrl"]), "/claude-desktop")
	key := str(profile["inferenceGatewayApiKey"])
	if !ok || profile["inferenceProvider"] != "gateway" {
		return false
	}
	if origin, err := tokenXClaudeOrigin(base, key); err != nil || origin != base {
		return false
	}
	for _, name := range []string{"expected", "previousExpected"} {
		expected := obj(state[name])
		if expected["inferenceGatewayBaseUrl"] == profile["inferenceGatewayBaseUrl"] &&
			expected["inferenceProvider"] == "gateway" && expected["inferenceGatewayApiKey"] == key {
			return true
		}
	}
	return false
}

func (a *App) claudeDesktopRedirected(profile object) bool {
	return profile != nil && (profile["inferenceProvider"] != "gateway" || profile["inferenceGatewayBaseUrl"] != fmt.Sprintf("http://127.0.0.1:%d/claude-desktop", a.options.Ports.Claude))
}

func (a *App) restoreClaudeDesktop() error {
	claudeDesktopMu.Lock()
	defer claudeDesktopMu.Unlock()
	return a.restoreClaudeDesktopLocked()
}
func (a *App) restoreClaudeDesktopLocked() error {
	journal := a.path("claude-desktop-state.json")
	state, err := readDesktopObject(journal)
	if err != nil || state == nil {
		return err
	}
	target, err := desktopFiles(stringsOf(state["dirs"]))
	if err != nil {
		return err
	}
	configs := []object{}
	for _, path := range target.Configs {
		v, e := readDesktopObject(path)
		if e != nil {
			return e
		}
		configs = append(configs, v)
	}
	meta, err := readDesktopMeta(target.Meta)
	if err != nil {
		return err
	}
	profile, err := readDesktopObject(target.Profile)
	if err != nil {
		return err
	}
	var localKey string
	if profile != nil {
		localKey, err = readLocalGatewayKey(a.path("claude-gateway-key"), false)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if state["phase"] == "active" && a.claudeDesktopRedirected(profile) && !ownedClaudeDesktopRoute(profile, state) {
		// The user repurposed this profile at the same ID. Leave it registered
		// and selected as they left it. A loopback key still present in the
		// redirected profile belongs exclusively to the previous destination.
		liveKey := str(profile["inferenceGatewayApiKey"])
		if liveKey != "" && (liveKey == localKey || liveKey == str(nested(state, "expected", "inferenceGatewayApiKey")) || liveKey == str(nested(state, "previousExpected", "inferenceGatewayApiKey"))) {
			next := copyObject(profile)
			delete(next, "inferenceGatewayApiKey")
			if err = writeDesktopChange(target.Profile, profile, next, false); err != nil {
				return err
			}
		}
		return removeOptional(journal)
	}
	if state["phase"] != "restoring" {
		next := copyObject(state)
		next["phase"] = "restoring"
		if err = writeDesktopObject(journal, next); err != nil {
			return err
		}
	}
	beforeConfigs := arr(state["configs"])
	if len(beforeConfigs) != 2 {
		return errors.New("Invalid Claude Desktop state configs")
	}
	if meta["appliedId"] == claudeProfileID {
		for i, config := range configs {
			if config["deploymentMode"] == "3p" {
				saved := obj(beforeConfigs[i])
				if err = writeDesktopChange(target.Configs[i], config, restoredKeys(config, []string{"deploymentMode"}, obj(saved["fields"])), saved["existed"] != true); err != nil {
					return err
				}
			}
		}
	}
	savedMeta := obj(state["meta"])
	if meta != nil {
		next := copyObject(meta)
		if next["appliedId"] == claudeProfileID {
			next = restoredKeys(next, []string{"appliedId"}, obj(savedMeta["fields"]))
			registered := false
			for _, v := range arr(meta["entries"]) {
				entry := obj(v)
				if entry["id"] != nil && entry["id"] == next["appliedId"] {
					registered = true
				}
			}
			if savedMeta["priorIdRegistered"] == true && !registered {
				delete(next, "appliedId")
				for _, v := range arr(meta["entries"]) {
					id := obj(v)["id"]
					if id != nil && id != claudeProfileID {
						next["appliedId"] = id
						break
					}
				}
			}
		}
		if arr(next["entries"]) != nil {
			entries := []any{}
			for _, v := range arr(next["entries"]) {
				entry := obj(v)
				if entry["id"] != claudeProfileID {
					entries = append(entries, v)
					continue
				}
				saved := obj(savedMeta["entry"])
				if saved == nil {
					continue
				}
				if entry["name"] == "TokenX" {
					entry = restoredKeys(entry, []string{"name"}, saved)
				}
				entries = append(entries, entry)
			}
			next["entries"] = entries
			if len(entries) == 0 && savedMeta["hadEntries"] != true {
				delete(next, "entries")
			}
		}
		if err = writeDesktopChange(target.Meta, meta, next, savedMeta["existed"] != true); err != nil {
			return err
		}
	}
	if profile != nil {
		saved := obj(state["profile"])
		expected, previous := obj(state["expected"]), obj(state["previousExpected"])
		if expected == nil {
			expected = a.inferredClaudeProfileExpected(profile)
		}
		if expected != nil {
			switched := false
			for _, key := range []string{"inferenceGatewayBaseUrl", "inferenceGatewayApiKey"} {
				if value, present := profile[key]; present && !reflect.DeepEqual(value, expected[key]) &&
					(previous == nil || !reflect.DeepEqual(value, previous[key])) {
					switched = true
				}
			}
			keys, fields := claudeProfileKeys, obj(saved["fields"])
			if switched {
				keys, fields = []string{"inferenceGatewayBaseUrl", "inferenceGatewayApiKey"}, object{}
			}
			next := revertMatchingDesktopKeys(profile, keys, fields, expected)
			if previous != nil {
				matching := []string{}
				for _, key := range keys {
					if reflect.DeepEqual(picked(profile, []string{key}), picked(previous, []string{key})) {
						matching = append(matching, key)
					}
				}
				next = restoredKeys(next, matching, picked(fields, matching))
			}
			if err = writeDesktopChange(target.Profile, profile, next, saved["existed"] != true); err != nil {
				return err
			}
		}
	}
	return removeOptional(journal)
}
func (a *App) prepareClaudeDesktop(ctx context.Context, refresh bool) error {
	// The selected profile is snapshotted at Desktop startup. Discover before
	// selecting it: the HTTP discovery list alone cannot set behavesAs/prefer1m.
	raw, err := a.discover(ctx, false)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		log.Printf("Claude Desktop model discovery unavailable: %v", err)
		if refresh {
			return nil
		}
		return a.applyClaudeDesktop(nil, false)
	}
	return a.applyClaudeDesktop(buildClaudeRoutes(raw), refresh)
}

// The launcher owns the action lock. Only prepare the TokenX picker if the
// user is still using it. A prior CLI-only install may have no journal yet.
func (a *App) refreshClaudeBeforeOpen(ctx context.Context) error {
	state := a.snapshot()
	if !state.Claude || state.Token == "" {
		return nil
	}
	_, err := os.Stat(a.path("claude-desktop-state.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	ctx, cancel, _ := a.bindSession(ctx, "claude")
	defer cancel()
	return a.prepareClaudeDesktop(ctx, err == nil)
}

// Publishing is driven by catalog changes, never a synchronous side effect
// of a model-list read or message. Discard superseded work before file I/O.
func (a *App) publishClaudeRoutes(raw []object, version uint64, epoch context.Context) {
	defer a.wg.Done()
	routes := buildClaudeRoutes(raw)
	a.actions.Lock()
	defer a.actions.Unlock()
	a.mu.RLock()
	valid := epoch.Err() == nil && a.catalogVersion == version && a.activeLocked("claude")
	a.mu.RUnlock()
	if valid {
		if err := a.applyClaudeDesktop(routes, true); err != nil {
			a.report(err)
		}
	}
}
func (a *App) applyClaudeDesktop(routes []claudeRoute, refresh bool) error {
	claudeDesktopMu.Lock()
	defer claudeDesktopMu.Unlock()
	return a.applyClaudeDesktopLocked(routes, refresh)
}
func (a *App) applyClaudeDesktopLocked(routes []claudeRoute, refresh bool) error {
	journal := a.path("claude-desktop-state.json")
	state, err := readDesktopObject(journal)
	if err != nil {
		return err
	}
	if refresh && state["phase"] != "active" {
		return nil
	}
	if state["phase"] == "restoring" {
		if err = a.restoreClaudeDesktopLocked(); err != nil {
			return err
		}
		state = nil
	}
	dirs := stringsOf(state["dirs"])
	if len(dirs) == 0 {
		local := ""
		// Respect Windows Known Folder redirection in a normal launch. An
		// explicitly isolated Home must never reach the real user's AppData.
		if home, err := os.UserHomeDir(); err == nil && sameDesktopPath(home, a.options.Home) {
			local = os.Getenv("LOCALAPPDATA")
		}
		dirs = claudeDesktopDirs(a.options.Home, runtime.GOOS, local)
	}
	if dirs == nil {
		return nil
	}
	hasApp := false
	if runtime.GOOS == "darwin" {
		for _, app := range []string{"/Applications/Claude.app", filepath.Join(a.options.Home, "Applications", "Claude.app")} {
			if _, e := os.Stat(app); e == nil {
				hasApp = true
			}
		}
	}
	present := false
	for _, dir := range dirs {
		if _, e := os.Stat(dir); e == nil {
			present = true
		}
	}
	if state == nil && !hasApp && !present {
		return nil
	}
	target, err := desktopFiles(dirs)
	if err != nil {
		return err
	}
	configs := []object{}
	for _, path := range target.Configs {
		v, e := readDesktopObject(path)
		if e != nil {
			return e
		}
		configs = append(configs, v)
	}
	meta, err := readDesktopMeta(target.Meta)
	if err != nil {
		return err
	}
	selected := meta["appliedId"] == claudeProfileID && configs[0]["deploymentMode"] == "3p" && configs[1]["deploymentMode"] == "3p"
	if state["phase"] == "active" && !selected {
		// The journal belongs to an already enabled bridge. A restart is not
		// a fresh opt-in to replace the user's newly selected profile.
		return nil
	}
	profile, err := readDesktopObject(target.Profile)
	if err != nil {
		return err
	}
	nextProfile := copyObject(profile)
	migratePort := state["phase"] == "active" && a.claudeDesktopRedirected(profile) && !refresh && ownedClaudeDesktopRoute(profile, state)
	if state["phase"] == "active" && a.claudeDesktopRedirected(profile) && !migratePort {
		// Changing the selected profile's destination is also a manual switch.
		// Never write Copilot rows over the new gateway's model list.
		return nil
	}
	initialSetup := state["phase"] != "active" || profile == nil || migratePort
	if initialSetup {
		key, e := a.claudeGatewayKey()
		if e != nil {
			return e
		}
		nextProfile["inferenceProvider"] = "gateway"
		nextProfile["inferenceGatewayAuthScheme"] = "bearer"
		nextProfile["inferenceGatewayBaseUrl"] = fmt.Sprintf("http://127.0.0.1:%d/claude-desktop", a.options.Ports.Claude)
		nextProfile["inferenceGatewayApiKey"] = key
		nextProfile["modelDiscoveryEnabled"] = true
	} else if !refresh {
		// The licensed CLI shares this key and may already have regenerated it
		// during startup. Restore a stale owned key without claiming a user edit.
		key, e := readLocalGatewayKey(a.path("claude-gateway-key"), false)
		missing := errors.Is(e, os.ErrNotExist)
		if e != nil && !missing {
			return e
		}
		if ownedClaudeDesktopRoute(profile, state) || (missing && state["expected"] == nil) {
			if missing {
				key, e = a.claudeGatewayKey()
				if e != nil {
					return e
				}
			}
			nextProfile["inferenceGatewayApiKey"] = key
		}
	}
	// Keep only the last picker projection (never credentials or routing
	// records) for an offline restart. A successful empty catalog supersedes
	// it. A cached row can render a picker but cannot authorize inference.
	var snapshot, cached object
	account := a.snapshot().Token
	cacheFile := a.path(claudeModelCache)
	if account != "" {
		cached, _ = readDesktopObject(cacheFile)
	}
	if routes != nil {
		list := claudeDesktopModels(routes)
		if len(list) > 0 {
			nextProfile["inferenceModels"] = list
		} else {
			delete(nextProfile, "inferenceModels")
		}
		if account != "" {
			snapshot = object{"account": digest(account), "models": list}
		}
	} else if account != "" && cached["account"] == digest(account) {
		delete(nextProfile, "inferenceModels")
		// Copy only TokenX's stable presentation fields while offline.
		// The live gateway still resolves all inference against its raw catalog.
		var rows []any
		for _, item := range arr(cached["models"]) {
			row := obj(item)
			if !claudeRoleID.MatchString(str(row["name"])) {
				continue
			}
			rows = append(rows, picked(row, []string{"name", "labelOverride", "supports1m", "prefer1m", "behavesAs", "maxEffort"}))
			if len(rows) == 200 {
				break
			}
		}
		if len(rows) > 0 {
			nextProfile["inferenceModels"] = rows
		}
	} else {
		delete(nextProfile, "inferenceModels")
	}
	if snapshot != nil {
		if e := writeDesktopChange(cacheFile, cached, snapshot, false); e != nil {
			log.Printf("Claude Desktop picker cache unavailable: %v", e)
		}
	}
	if !initialSetup {
		if reflect.DeepEqual(profile, nextProfile) {
			return nil
		}
		previous := obj(state["expected"])
		if previous == nil {
			previous = a.inferredClaudeProfileExpected(profile)
		}
		state = copyObject(state)
		changed := []string{"inferenceModels"}
		if !reflect.DeepEqual(nextProfile["inferenceGatewayApiKey"], profile["inferenceGatewayApiKey"]) {
			changed = append(changed, "inferenceGatewayApiKey")
		}
		state["expected"] = restoredKeys(previous, changed, picked(nextProfile, changed))
		state["previousExpected"] = previous
		if err = writeDesktopObject(journal, state); err != nil {
			return err
		}
		if err = writeDesktopChange(target.Profile, profile, nextProfile, false); err != nil {
			return err
		}
		delete(state, "previousExpected")
		return writeDesktopObject(journal, state)
	}
	entries := arr(meta["entries"])
	updated := []any{}
	var own object
	registered := false
	for _, v := range entries {
		entry := obj(v)
		if entry["id"] != nil && entry["id"] == meta["appliedId"] {
			registered = true
		}
		if entry["id"] == claudeProfileID {
			own = entry
			entry = copyObject(entry)
			entry["name"] = "TokenX"
		}
		updated = append(updated, entry)
	}
	if own == nil {
		updated = append(updated, object{"id": claudeProfileID, "name": "TokenX"})
	}
	if state == nil {
		savedConfigs := []any{}
		for _, config := range configs {
			savedConfigs = append(savedConfigs, object{"existed": config != nil, "fields": picked(config, []string{"deploymentMode"})})
		}
		var savedEntry any
		if own != nil {
			savedEntry = picked(own, []string{"name"})
		}
		state = object{"phase": "applying", "dirs": dirs, "expected": picked(nextProfile, claudeProfileKeys), "configs": savedConfigs, "profile": object{"existed": profile != nil, "fields": picked(profile, claudeProfileKeys)}, "meta": object{"existed": meta != nil, "hadEntries": entries != nil, "fields": picked(meta, []string{"appliedId"}), "priorIdRegistered": registered, "entry": savedEntry}}
		if err = writeDesktopObject(journal, state); err != nil {
			return err
		}
	} else {
		previous := obj(state["expected"])
		if previous == nil {
			previous = a.inferredClaudeProfileExpected(profile)
		}
		state = copyObject(state)
		state["previousExpected"] = previous
		state["expected"] = picked(nextProfile, claudeProfileKeys)
		if err = writeDesktopObject(journal, state); err != nil {
			return err
		}
	}
	apply := func() error {
		if e := writeDesktopChange(target.Profile, profile, nextProfile, false); e != nil {
			return e
		}
		nextMeta := copyObject(meta)
		nextMeta["entries"] = updated
		nextMeta["appliedId"] = claudeProfileID
		if e := writeDesktopChange(target.Meta, meta, nextMeta, false); e != nil {
			return e
		}
		for _, i := range []int{1, 0} {
			next := copyObject(configs[i])
			next["deploymentMode"] = "3p"
			if e := writeDesktopChange(target.Configs[i], configs[i], next, false); e != nil {
				return e
			}
		}
		_, pendingExpected := state["previousExpected"]
		if state["phase"] != "active" || pendingExpected {
			state["phase"] = "active"
			delete(state, "previousExpected")
			return writeDesktopObject(journal, state)
		}
		return nil
	}
	if err = apply(); err != nil {
		if state["phase"] == "applying" {
			_ = a.restoreClaudeDesktopLocked()
		}
		return err
	}
	return nil
}
