package bridge

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var tokenXClaudeCLIKeys = []string{"ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS"}

type tokenXClaudeCLIJournal struct {
	SettingsFile string `json:"settingsFile"`
	Existed      bool   `json:"existed"`
	HadEnv       bool   `json:"hadEnv"`
	Fields       object `json:"fields"`
	Expected     object `json:"expected"`
}

// Match the pre-native Claude Code journal. In particular, never turn a stale
// dynamic TokenX port into the user's baseline by taking an ordinary .bak copy.
func (a *App) injectTokenXClaudeSettings() error {
	key, err := a.tokenXClaudeGatewayKey()
	if err != nil {
		return err
	}
	return applyTokenXClaudeCLI(a.tokenXClaudeSettingsFile(), a.path("claude-code-state.json"), fmt.Sprintf("http://127.0.0.1:%d", a.options.Ports.Claude), key)
}
func (a *App) restoreTokenXClaudeSettings() error {
	return restoreTokenXClaudeCLI(a.path("claude-code-state.json"))
}
func (a *App) tokenXClaudeSettingsFile() string {
	// An isolated --home never follows the operator's real CLAUDE_CONFIG_DIR.
	actual, _ := os.UserHomeDir()
	home, _ := filepath.Abs(a.options.Home)
	actual, _ = filepath.Abs(actual)
	custom := ""
	if actual != "" && filepath.Clean(home) == filepath.Clean(actual) {
		custom = os.Getenv("CLAUDE_CONFIG_DIR")
	}
	return tokenXClaudeSettingsFile(a.options.Home, custom)
}
func tokenXClaudeSettingsFile(home, custom string) string {
	if filepath.IsAbs(custom) {
		return filepath.Join(filepath.Clean(custom), "settings.json")
	}
	return filepath.Join(home, ".claude", "settings.json")
}

func readTokenXClaudeObject(path string) (object, []byte, error) {
	return readSettingsObjectWithRetry(path, func(filename string) ([]byte, error) {
		info, err := os.Lstat(filename)
		if os.IsNotExist(err) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("Expected a regular file at %s", filename)
		}
		data, err := os.ReadFile(filename)
		return bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf}), err
	}, time.Sleep)
}
func readTokenXClaudeJournal(path string) (*tokenXClaudeCLIJournal, error) {
	fields, source, err := readTokenXClaudeObject(path)
	if err != nil {
		return nil, fmt.Errorf("Invalid Claude Code settings journal: %v", err)
	}
	if source == nil {
		return nil, nil
	}
	_, existed := fields["existed"].(bool)
	_, hadEnv := fields["hadEnv"].(bool)
	if !existed || !hadEnv || obj(fields["fields"]) == nil || obj(fields["expected"]) == nil {
		return nil, errors.New("Invalid Claude Code settings journal")
	}
	var state tokenXClaudeCLIJournal
	decoder := json.NewDecoder(bytes.NewReader(source))
	decoder.UseNumber()
	if decoder.Decode(&state) != nil || !filepath.IsAbs(state.SettingsFile) || filepath.Base(state.SettingsFile) != "settings.json" || len(state.Expected) != 2 {
		return nil, errors.New("Invalid Claude Code settings journal")
	}
	if _, err = tokenXClaudeOrigin(str(state.Expected["ANTHROPIC_BASE_URL"]), str(state.Expected["ANTHROPIC_AUTH_TOKEN"])); err != nil {
		return nil, errors.New("Invalid Claude Code settings journal")
	}
	for key := range state.Fields {
		if !contains(tokenXClaudeCLIKeys, key) {
			return nil, errors.New("Invalid Claude Code settings journal")
		}
	}
	return &state, nil
}
func tokenXClaudeOrigin(base, token string) (string, error) {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("Expected a local Claude gateway URL")
	}
	if !regexp.MustCompile(`^[A-Za-z0-9_-]{32,256}$`).MatchString(token) {
		return "", errors.New("Invalid local Claude gateway key")
	}
	return u.Scheme + "://" + u.Host, nil
}
func tokenXOtherLocalBridge(env object, base string) bool {
	if env["ANTHROPIC_AUTH_TOKEN"] != "PROXY_MANAGED" {
		return false
	}
	u, err := url.Parse(str(env["ANTHROPIC_BASE_URL"]))
	if err != nil {
		return false
	}
	return contains([]string{"127.0.0.1", "localhost", "::1"}, u.Hostname()) && u.Scheme+"://"+u.Host != base
}
func tokenXRevertMatching(current object, keys []string, saved, expected object) object {
	result := copyObject(current)
	for _, key := range keys {
		actual, exists := current[key]
		want, owned := expected[key]
		if exists != owned || !reflect.DeepEqual(actual, want) {
			continue
		}
		delete(result, key)
		if previous, ok := saved[key]; ok {
			result[key] = previous
		}
	}
	return result
}
func tokenXWriteSettingsChange(path string, before object, source []byte, after object, removeIfEmpty bool) error {
	// The CLI can save preferences between our initial read and journal
	// commit. Check its live bytes again before either a write or removal.
	_, live, err := readTokenXClaudeObject(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(source, live) || (source == nil) != (live == nil) {
		return errors.New("Claude settings changed during preparation")
	}
	if removeIfEmpty && len(after) == 0 {
		if source != nil {
			return removeOptional(path)
		}
		return nil
	}
	if source == nil || !reflect.DeepEqual(before, after) {
		return writeJSON(path, after)
	}
	return nil
}
func restoreTokenXClaudeCLI(journal string) error {
	state, err := readTokenXClaudeJournal(journal)
	if err != nil || state == nil {
		return err
	}
	current, source, err := readTokenXClaudeObject(state.SettingsFile)
	if err != nil {
		return err
	}
	if source != nil {
		if currentEnv, exists := current["env"]; exists {
			env := obj(currentEnv)
			if env == nil {
				return errors.New("Expected an env object in Claude Code settings")
			}
			if reflect.DeepEqual(picked(env, tokenXClaudeCLIKeys), state.Fields) {
				return removeOptional(journal)
			}
			stillOwned := reflect.DeepEqual(env["ANTHROPIC_BASE_URL"], state.Expected["ANTHROPIC_BASE_URL"]) && reflect.DeepEqual(env["ANTHROPIC_AUTH_TOKEN"], state.Expected["ANTHROPIC_AUTH_TOKEN"])
			var remaining object
			if stillOwned {
				remaining = tokenXRevertMatching(env, tokenXClaudeCLIKeys, state.Fields, state.Expected)
			} else {
				// An external gateway owns its own URL and credentials. Only remove
				// matching TokenX fields; never restore a prior bearer beside it.
				remaining = tokenXRevertMatching(env, []string{"ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"}, object{}, state.Expected)
			}
			next := copyObject(current)
			if len(remaining) > 0 || state.HadEnv {
				next["env"] = remaining
			} else {
				delete(next, "env")
			}
			if err = tokenXWriteSettingsChange(state.SettingsFile, current, source, next, !state.Existed); err != nil {
				return err
			}
		}
	}
	return removeOptional(journal)
}
func applyTokenXClaudeCLI(settingsFile, journal, base, token string) error {
	origin, err := tokenXClaudeOrigin(base, token)
	if err != nil {
		return err
	}
	expected := object{"ANTHROPIC_BASE_URL": origin, "ANTHROPIC_AUTH_TOKEN": token}
	state, err := readTokenXClaudeJournal(journal)
	if err != nil {
		return err
	}
	current, source, err := readTokenXClaudeObject(settingsFile)
	if err != nil {
		return err
	}
	env := obj(current["env"])
	if env == nil {
		env = object{}
	}
	if tokenXOtherLocalBridge(env, origin) {
		return errors.New("claude_configuration_conflict")
	}
	if state != nil {
		if settingsFile == state.SettingsFile {
			managed := reflect.DeepEqual(picked(env, []string{"ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"}), state.Expected)
			if managed && reflect.DeepEqual(expected, state.Expected) {
				// Optional overrides changed by the user remain in effect.
				return nil
			}
			if !managed && !reflect.DeepEqual(picked(env, tokenXClaudeCLIKeys), state.Fields) {
				return errors.New("Claude settings changed outside TokenX")
			}
		}
		if err = restoreTokenXClaudeCLI(journal); err != nil {
			return err
		}
		current, source, err = readTokenXClaudeObject(settingsFile)
		if err != nil {
			return err
		}
		env = obj(current["env"])
		if env == nil {
			env = object{}
		}
	}
	_, hadEnv := current["env"]
	state = &tokenXClaudeCLIJournal{SettingsFile: settingsFile, Existed: source != nil, HadEnv: hadEnv, Fields: picked(env, tokenXClaudeCLIKeys), Expected: expected}
	if err = writeJSON(journal, state); err != nil {
		return err
	}
	next := copyObject(current)
	next["env"] = restoredKeys(env, tokenXClaudeCLIKeys, expected)
	if err = tokenXWriteSettingsChange(settingsFile, current, source, next, false); err != nil {
		return errors.Join(err, restoreTokenXClaudeCLI(journal))
	}
	return nil
}

func (a *App) tokenXClaudeGatewayKey() (string, error) {
	path := a.path("claude-gateway-key")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	var bytes [32]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err == nil {
		_, err = file.WriteString(hex.EncodeToString(bytes[:]))
		err = errors.Join(err, file.Close())
	}
	if err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() > 128 || !diagnosticsSingleLink(info) {
		return "", errors.New("Invalid local Claude gateway key file")
	}
	file, err = os.OpenFile(path, os.O_RDONLY|diagnosticsNoFollowFlag(), 0)
	if err != nil {
		return "", err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) || !diagnosticsFileSingleLink(file) {
		return "", errors.New("Invalid local Claude gateway key file")
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		if err = file.Chmod(0600); err != nil {
			return "", err
		}
	}
	data := make([]byte, 129)
	n, err := file.Read(data)
	if err != nil {
		return "", err
	}
	key := strings.TrimSpace(string(data[:n]))
	if n > 128 || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(key) {
		return "", errors.New("Invalid local Claude gateway key file")
	}
	return key, nil
}
