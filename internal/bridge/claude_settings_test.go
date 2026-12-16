package bridge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/xjin6/tokenx/internal/license"
)

func nativeCLIApp(t *testing.T) *App {
	t.Helper()
	a := testApp(t, func(*http.Request) (*http.Response, error) { return nil, errors.New("no external requests") })
	var err error
	a.license, err = license.New(license.Options{Home: a.options.Home})
	if err != nil {
		t.Fatal(err)
	}
	return a
}
func oldJSClaudeCLIApply(t *testing.T, home, custom string) string {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node reference runner unavailable")
	}
	module, err := filepath.Abs("../../src/claude-settings.js")
	if err != nil {
		t.Fatal(err)
	}
	script := `const {createClaudeSettings}=require(process.argv[1]);const home=process.argv[2];const custom=process.argv[3];const config=createClaudeSettings({home,env:custom?{CLAUDE_CONFIG_DIR:custom}:{},platform:'darwin',desktop:{apply(){},restore(){return false}}});const token=config.getGatewayToken();config.apply({baseUrl:'http://127.0.0.1:43123',token});process.stdout.write(JSON.stringify({token}));`
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "node", "-e", script, module, home, custom).CombinedOutput()
	if err != nil {
		t.Fatalf("old JS fixture: %v %s", err, out)
	}
	var result struct{ Token string }
	if json.Unmarshal(out, &result) != nil || len(result.Token) != 64 {
		t.Fatal("invalid old fixture")
	}
	return result.Token
}
func cliRead(t *testing.T, path string) object {
	t.Helper()
	v, _, err := readTokenXClaudeObject(path)
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func cliWrite(t *testing.T, path string, value object) {
	t.Helper()
	if err := writeJSON(path, value); err != nil {
		t.Fatal(err)
	}
}
func TestTokenXClaudeSettingsRestorePreservesNumericValues(t *testing.T) {
	a := nativeCLIApp(t)
	file := a.tokenXClaudeSettingsFile()
	raw := []byte(`{"userField":90071992547409931,"env":{"ANTHROPIC_MODEL":90071992547409933,"CUSTOM":90071992547409935}}`)
	if err := writeAtomic(file, raw); err != nil {
		t.Fatal(err)
	}
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if err := a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	want, err := decodeObject(raw)
	if err != nil || !reflect.DeepEqual(cliRead(t, file), want) {
		t.Fatal("lost exact numeric settings during licensed CLI restore")
	}
}

func TestTokenXNativeCLIUpgradeRestoresOldJournalBeforeTakingBaseline(t *testing.T) {
	a := nativeCLIApp(t)
	file := filepath.Join(a.options.Home, ".claude", "settings.json")
	original := object{"theme": "dark", "permissions": object{"allow": []any{"safe-command"}}, "env": object{"CUSTOM": "keep", "ANTHROPIC_BASE_URL": "https://original.invalid", "ANTHROPIC_AUTH_TOKEN": "original-bearer", "ANTHROPIC_API_KEY": "original-api", "ANTHROPIC_MODEL": "original-model", "ANTHROPIC_CUSTOM_HEADERS": "original-header"}}
	cliWrite(t, file, original)
	key := oldJSClaudeCLIApply(t, a.options.Home, "")
	if nested(cliRead(t, file), "env", "ANTHROPIC_BASE_URL") != "http://127.0.0.1:43123" {
		t.Fatal("fixture did not apply old dynamic port")
	}
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	live := cliRead(t, file)
	if nested(live, "env", "ANTHROPIC_BASE_URL") != "http://127.0.0.1:18923" || nested(live, "env", "ANTHROPIC_AUTH_TOKEN") != key {
		t.Fatal("native route did not reuse old key", live)
	}
	state, err := readTokenXClaudeJournal(a.path("claude-code-state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(state.Fields, picked(obj(original["env"]), tokenXClaudeCLIKeys)) {
		t.Fatal("managed dead port became baseline", state.Fields)
	}
	if _, err = os.Stat(file + ".bak"); !os.IsNotExist(err) {
		t.Fatal("ordinary backup must not replace ownership journal")
	}
	if err = a.injectClaudeSettings(); err != nil {
		t.Fatal("repeat inject", err)
	}
	if err = a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cliRead(t, file), original) {
		t.Fatal("exit did not restore original", cliRead(t, file))
	}
	if _, err = os.Stat(a.path("claude-code-state.json")); !os.IsNotExist(err) {
		t.Fatal("journal not consumed")
	}
	if returned, err := a.tokenXClaudeGatewayKey(); err != nil || returned != key {
		t.Fatal("gateway key changed")
	}
}
func TestClaudeLicensedRestartPreservesUserModelAndExternalRoute(t *testing.T) {
	a := nativeCLIApp(t)
	file := a.tokenXClaudeSettingsFile()
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	edit := cliRead(t, file)
	obj(edit["env"])["ANTHROPIC_MODEL"] = "user-selected"
	cliWrite(t, file, edit)
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cliRead(t, file), edit) {
		t.Fatal("restart removed an optional user override")
	}
	prev, bytes, err := readTokenXClaudeObject(file)
	if err != nil {
		t.Fatal(err)
	}
	foreign := object{"env": object{"ANTHROPIC_BASE_URL": "https://user.invalid", "ANTHROPIC_AUTH_TOKEN": "external"}}
	cliWrite(t, file, foreign)
	for _, remove := range []bool{false, true} {
		if err := tokenXWriteSettingsChange(file, prev, bytes, object{}, remove); err == nil {
			t.Fatal("late write replaced an external edit")
		}
	}
	if err := a.injectClaudeSettings(); err == nil {
		t.Fatal("restart reclaimed another provider")
	}
	if err := a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cliRead(t, file), foreign) {
		t.Fatal("personal gateway was changed")
	}
}

func TestTokenXNativeCLIUpgradePreservesRuntimeEdits(t *testing.T) {
	a := nativeCLIApp(t)
	file := filepath.Join(a.options.Home, ".claude", "settings.json")
	base := object{"theme": "dark", "env": object{"ANTHROPIC_BASE_URL": "https://original.invalid", "ANTHROPIC_AUTH_TOKEN": "original-bearer", "ANTHROPIC_DEFAULT_OPUS_MODEL": "original-model", "CUSTOM": "keep"}}
	cliWrite(t, file, base)
	oldJSClaudeCLIApply(t, a.options.Home, "")
	edited := cliRead(t, file)
	edited["theme"] = "light"
	obj(edited["env"])["ANTHROPIC_DEFAULT_OPUS_MODEL"] = "user-selected"
	obj(edited["env"])["ADDED"] = "keep-too"
	cliWrite(t, file, edited)
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if err := a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	want := object{"theme": "light", "env": object{"ANTHROPIC_BASE_URL": "https://original.invalid", "ANTHROPIC_AUTH_TOKEN": "original-bearer", "ANTHROPIC_DEFAULT_OPUS_MODEL": "user-selected", "CUSTOM": "keep", "ADDED": "keep-too"}}
	if got := cliRead(t, file); !reflect.DeepEqual(got, want) {
		t.Fatal(got)
	}
}
func TestTokenXNativeCLIExternalSwitchNeverReceivesOldCredentials(t *testing.T) {
	a := nativeCLIApp(t)
	file := filepath.Join(a.options.Home, ".claude", "settings.json")
	cliWrite(t, file, object{"env": object{"ANTHROPIC_BASE_URL": "https://old.invalid", "ANTHROPIC_AUTH_TOKEN": "old-bearer", "ANTHROPIC_API_KEY": "old-api", "ANTHROPIC_CUSTOM_HEADERS": "old-headers"}})
	oldJSClaudeCLIApply(t, a.options.Home, "")
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	current := cliRead(t, file)
	obj(current["env"])["ANTHROPIC_BASE_URL"] = "https://external.invalid"
	obj(current["env"])["USER_SETTING"] = "preserve"
	cliWrite(t, file, current)
	if err := a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	want := object{"env": object{"ANTHROPIC_BASE_URL": "https://external.invalid", "USER_SETTING": "preserve"}}
	if got := cliRead(t, file); !reflect.DeepEqual(got, want) {
		t.Fatal("cross-gateway credential contamination", got)
	}
}
func TestTokenXNativeCLIRelocatedJournalSurvivesDirectoryChange(t *testing.T) {
	a := nativeCLIApp(t)
	custom := filepath.Join(a.options.Home, "custom-claude")
	file := filepath.Join(custom, "settings.json")
	normal := filepath.Join(a.options.Home, ".claude", "settings.json")
	cliWrite(t, file, object{"theme": "custom", "env": object{"CUSTOM": "kept"}})
	cliWrite(t, normal, object{"normal": "untouched"})
	key := oldJSClaudeCLIApply(t, a.options.Home, custom)
	if err := applyTokenXClaudeCLI(file, a.path("claude-code-state.json"), "http://127.0.0.1:18923", key); err != nil {
		t.Fatal(err)
	}
	if nested(cliRead(t, file), "env", "ANTHROPIC_AUTH_TOKEN") != key {
		t.Fatal("custom key was lost")
	}
	// Restore consults the journal's absolute file even if today's env selects
	// the ordinary home directory, exactly as the released JavaScript app did.
	if err := a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cliRead(t, file), object{"theme": "custom", "env": object{"CUSTOM": "kept"}}) {
		t.Fatal("custom baseline lost")
	}
	if !reflect.DeepEqual(cliRead(t, normal), object{"normal": "untouched"}) {
		t.Fatal("unrelated normal path touched")
	}
	oldJSClaudeCLIApply(t, a.options.Home, custom)
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if nested(cliRead(t, normal), "env", "ANTHROPIC_BASE_URL") != "http://127.0.0.1:18923" {
		t.Fatal("new directory not configured")
	}
	if !reflect.DeepEqual(cliRead(t, file), object{"theme": "custom", "env": object{"CUSTOM": "kept"}}) {
		t.Fatal("old directory not restored before new baseline")
	}
	if err := a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
}
func TestTokenXNativeCLICustomDirHonorsIsolationAndAbsolutePaths(t *testing.T) {
	a := nativeCLIApp(t)
	external := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", external)
	if got := a.tokenXClaudeSettingsFile(); got != filepath.Join(a.options.Home, ".claude", "settings.json") {
		t.Fatal("isolated app used real environment", got)
	}
	if got := tokenXClaudeSettingsFile(a.options.Home, external); got != filepath.Join(external, "settings.json") {
		t.Fatal(got)
	}
	if got := tokenXClaudeSettingsFile(a.options.Home, "relative"); got != filepath.Join(a.options.Home, ".claude", "settings.json") {
		t.Fatal(got)
	}
	actual, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	a.options.Home = actual
	if got := a.tokenXClaudeSettingsFile(); got != filepath.Join(external, "settings.json") {
		t.Fatal("normal app ignored custom directory", got)
	}
	// Restore the isolated option before test cleanup; no real-home mutation.
	a.options.Home = filepath.Dir(a.options.CodexHome)
}
func TestTokenXNativeCLIEmptyAndMissingBaselines(t *testing.T) {
	for _, baseline := range []object{nil, {}, object{"env": object{}}} {
		t.Run(fmtBaseline(baseline), func(t *testing.T) {
			a := nativeCLIApp(t)
			file := filepath.Join(a.options.Home, ".claude", "settings.json")
			if baseline != nil {
				cliWrite(t, file, baseline)
			}
			oldJSClaudeCLIApply(t, a.options.Home, "")
			if err := a.injectClaudeSettings(); err != nil {
				t.Fatal(err)
			}
			if err := a.restoreClaudeSettings(); err != nil {
				t.Fatal(err)
			}
			if baseline == nil {
				if _, err := os.Stat(file); !os.IsNotExist(err) {
					t.Fatal("new empty file retained")
				}
			} else if !reflect.DeepEqual(cliRead(t, file), baseline) {
				t.Fatal("empty baseline changed", cliRead(t, file))
			}
		})
	}
}
func fmtBaseline(v object) string {
	if v == nil {
		return "missing"
	}
	if len(v) == 0 {
		return "empty-object"
	}
	return "empty-env"
}
func TestTokenXNativeCLIInvalidContentConflictAndSymlinksAreUntouched(t *testing.T) {
	a := nativeCLIApp(t)
	file := filepath.Join(a.options.Home, ".claude", "settings.json")
	broken := []byte(`{"env":`)
	if err := writeAtomic(file, broken); err != nil {
		t.Fatal(err)
	}
	if err := a.injectClaudeSettings(); !errors.Is(err, errInvalidJSONConfiguration) {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(file); !bytes.Equal(b, broken) {
		t.Fatal("invalid settings overwritten")
	}
	conflict := object{"env": object{"ANTHROPIC_BASE_URL": "http://127.0.0.1:43122", "ANTHROPIC_AUTH_TOKEN": "PROXY_MANAGED"}}
	cliWrite(t, file, conflict)
	if err := a.injectClaudeSettings(); err == nil || err.Error() != "claude_configuration_conflict" {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cliRead(t, file), conflict) {
		t.Fatal("other bridge altered")
	}
	if runtime.GOOS != "windows" {
		target := filepath.Join(a.options.Home, "external-settings.json")
		cliWrite(t, target, object{"private": "keep"})
		if err := os.Remove(file); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, file); err != nil {
			t.Fatal(err)
		}
		if err := a.injectClaudeSettings(); err == nil {
			t.Fatal("symlink accepted")
		}
		if !reflect.DeepEqual(cliRead(t, target), object{"private": "keep"}) {
			t.Fatal("symlink target changed")
		}
	}
}
func TestTokenXNativeCLIBOMAndGatewayKeyOwnership(t *testing.T) {
	a := nativeCLIApp(t)
	file := filepath.Join(a.options.Home, ".claude", "settings.json")
	if err := writeAtomic(file, append([]byte{0xef, 0xbb, 0xbf}, []byte(`{"theme":"original"}`)...)); err != nil {
		t.Fatal(err)
	}
	keyPath := a.path("claude-gateway-key")
	if err := writeAtomic(keyPath, []byte(strings.Repeat("a", 64))); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(keyPath, 0644)
	}
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if nested(cliRead(t, file), "env", "ANTHROPIC_AUTH_TOKEN") != strings.Repeat("a", 64) {
		t.Fatal("stable gateway key replaced")
	}
	if err := a.restoreClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cliRead(t, file), object{"theme": "original"}) {
		t.Fatal("BOM baseline lost")
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(keyPath)
		if err != nil || info.Mode().Perm() != 0600 {
			t.Fatal("key permissions", err)
		}
	}
}
