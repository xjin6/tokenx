package bridge

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

func desktopTestApp(t *testing.T) *App {
	return testApp(t, func(*http.Request) (*http.Response, error) {
		return nil, errors.New("network forbidden in config tests")
	})
}

func TestClaudeNativeUpgradeRetainsTokenXProfileAndEffortMetadata(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node supplies the retained v2 TokenX profile oracle")
	}
	model := serviceTestModel("gpt-6.2-astra", "OpenAI", "/responses")
	caps := obj(model["capabilities"])
	caps["limits"] = object{"max_context_window_tokens": 1050000, "max_prompt_tokens": 922000}
	obj(caps["supports"])["reasoning_effort"] = nil
	caps["reasoning_effort"] = []any{"low", "medium", "high", "xhigh", "max"}
	requests := 0
	a := testApp(t, func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.URL.Path != "/models" {
			t.Fatalf("unexpected upstream %s %s", r.Method, r.URL.Path)
		}
		requests++
		return response(200, object{"data": []object{model}}), nil
	})
	if runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		t.Skip("native Desktop platform")
	}
	dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
	files, err := desktopFiles(dirs)
	if err != nil {
		t.Fatal(err)
	}
	const oldTokenXID = "4a5d871a-6dfa-443f-9d5e-731637905e8c"
	const foreignID = "8f96d38e-d52e-4dd8-b154-a063b0d18923"
	if claudeProfileID != oldTokenXID {
		t.Fatal("native app changed the installed TokenX ownership ID")
	}
	foreign := filepath.Join(filepath.Dir(files.Profile), foreignID+".json")
	foreignBytes := []byte("{\"inferenceProvider\":\"gateway\",\"inferenceGatewayBaseUrl\":\"https://foreign.example/v1\",\"inferenceGatewayApiKey\":\"private-user-owned\",\"unrelated\":9007199254740993}\n")
	if err = writeAtomic(foreign, foreignBytes); err != nil {
		t.Fatal(err)
	}
	for _, file := range files.Configs {
		if err = writeDesktopObject(file, object{"deploymentMode": "3p", "keep": true}); err != nil {
			t.Fatal(err)
		}
	}
	if err = writeDesktopObject(files.Meta, object{"appliedId": foreignID, "entries": []any{object{"id": foreignID, "name": "Kobashi"}}}); err != nil {
		t.Fatal(err)
	}
	module, _ := filepath.Abs("../../src/claude-desktop-config.js")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	platform := runtime.GOOS
	if platform == "windows" {
		platform = "win32"
	}
	script := `const {createClaudeDesktopConfig}=require(process.argv[1]);const home=process.argv[2];createClaudeDesktopConfig({home,platform:process.argv[3],env:{},stateDir:require('node:path').join(home,'.tokenx')}).apply({baseUrl:'http://127.0.0.1:43123/claude-desktop',token:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',models:[{id:'claude-sonnet-tx-123456-654321',name:'Old selection'}]});`
	if out, err := exec.CommandContext(ctx, "node", "-e", script, module, a.options.Home, platform).CombinedOutput(); err != nil {
		t.Fatalf("v2 profile fixture: %v: %s", err, out)
	}
	meta, _ := readDesktopMeta(files.Meta)
	if meta["appliedId"] != oldTokenXID {
		t.Fatal("old JS fixture did not select installed TokenX profile")
	}
	prepareServiceApp(a, nil)
	a.state.Claude = false
	if w := controlCall(a, "/api/toggle-claude", object{}); w.Code != 200 {
		t.Fatalf("native first-enable failed: %d %s", w.Code, w.Body)
	}
	profile, err := readDesktopObject(files.Profile)
	rows := arr(profile["inferenceModels"])
	if err != nil || len(rows) != 1 || requests != 1 {
		t.Fatalf("cold native enable did not publish complete profile: %v %v calls%d", rows, err, requests)
	}
	entry := obj(rows[0])
	if entry["behavesAs"] != "claude-sonnet-5" || entry["maxEffort"] != "max" || entry["supports1m"] != true || entry["prefer1m"] != true {
		t.Fatal("native first-enable dropped effort/window metadata", entry)
	}
	journal, err := readDesktopObject(a.path("claude-desktop-state.json"))
	if err != nil || nested(journal, "expected", "inferenceGatewayBaseUrl") != profile["inferenceGatewayBaseUrl"] || journal["previousExpected"] != nil {
		t.Fatal("dynamic-port upgrade did not settle expected ownership", journal, err)
	}
	meta, _ = readDesktopMeta(files.Meta)
	if meta["appliedId"] != oldTokenXID || len(arr(meta["entries"])) != 2 {
		t.Fatal("native upgrade created another profile or displaced foreign entry", meta)
	}
	if b, e := os.ReadFile(foreign); e != nil || !bytes.Equal(b, foreignBytes) {
		t.Fatal("native enable edited foreign profile", e)
	}
	// An external profile selection during TokenX's run must remain selected.
	meta["appliedId"] = foreignID
	if err = writeDesktopObject(files.Meta, meta); err != nil {
		t.Fatal(err)
	}
	if w := controlCall(a, "/api/toggle-claude", object{}); w.Code != 200 {
		t.Fatalf("native disable failed: %d %s", w.Code, w.Body)
	}
	meta, _ = readDesktopMeta(files.Meta)
	if meta["appliedId"] != foreignID || len(arr(meta["entries"])) != 1 {
		t.Fatal("disable did not preserve the independently selected profile", meta)
	}
	if b, e := os.ReadFile(foreign); e != nil || !bytes.Equal(b, foreignBytes) {
		t.Fatal("native restore edited foreign profile", e)
	}
	if _, e := os.Stat(files.Profile); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("managed upgraded profile was not cleaned by original ownership journal", e)
	}
}

func TestClaudeDesktopRestorePreservesRuntimeProfileEdits(t *testing.T) {
	for _, mutation := range []string{"models", "destination", "credentials", "both"} {
		t.Run(mutation, func(t *testing.T) {
			a := desktopTestApp(t)
			dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
			if len(dirs) != 2 {
				t.Skip("Desktop platform")
			}
			files, _ := desktopFiles(dirs)
			before := object{"inferenceProvider": "gateway", "inferenceGatewayBaseUrl": "https://prior.example", "inferenceGatewayApiKey": "prior-private-key", "inferenceModels": []any{object{"name": "old-model"}}, "user-field": true}
			if err := writeDesktopObject(files.Profile, before); err != nil {
				t.Fatal(err)
			}
			if err := a.applyClaudeDesktop(buildClaudeRoutes([]object{serviceTestModel("fixture", "Example", "/responses")}), false); err != nil {
				t.Fatal(err)
			}
			live, _ := readDesktopObject(files.Profile)
			switch mutation {
			case "models":
				live["inferenceModels"] = []any{object{"name": "user-edited-model"}}
			case "destination":
				live["inferenceGatewayBaseUrl"] = "https://new.example"
			case "credentials":
				live["inferenceGatewayApiKey"] = "new-private-key"
			case "both":
				live["inferenceGatewayBaseUrl"] = "https://new.example"
				live["inferenceGatewayApiKey"] = "new-private-key"
			}
			if err := writeDesktopObject(files.Profile, live); err != nil {
				t.Fatal(err)
			}
			if err := a.restoreClaudeDesktop(); err != nil {
				t.Fatal(err)
			}
			got, _ := readDesktopObject(files.Profile)
			if got["user-field"] != true {
				t.Fatal("user-owned field removed")
			}
			if mutation == "models" {
				if !reflect.DeepEqual(got["inferenceModels"], live["inferenceModels"]) || got["inferenceGatewayBaseUrl"] != before["inferenceGatewayBaseUrl"] || got["inferenceGatewayApiKey"] != before["inferenceGatewayApiKey"] {
					t.Fatal("runtime model edit or owned baseline lost", got)
				}
				return
			}
			if got["inferenceGatewayApiKey"] == "prior-private-key" || got["inferenceGatewayBaseUrl"] == "https://prior.example" {
				t.Fatal("old credential/route revived in repurposed profile", got)
			}
			if mutation == "destination" || mutation == "both" {
				if got["inferenceGatewayBaseUrl"] != "https://new.example" {
					t.Fatal("new route overwritten", got)
				}
			} else if _, ok := got["inferenceGatewayBaseUrl"]; ok {
				t.Fatal("owned route left paired with foreign token", got)
			}
			if mutation == "credentials" || mutation == "both" {
				if got["inferenceGatewayApiKey"] != "new-private-key" {
					t.Fatal("user token overwritten", got)
				}
			} else if _, ok := got["inferenceGatewayApiKey"]; ok {
				t.Fatal("owned token left paired with foreign route", got)
			}
		})
	}
}

func TestClaudeDesktopInterruptedCatalogRefreshRestoresEitherExpectedSnapshot(t *testing.T) {
	for _, writeNew := range []bool{false, true} {
		t.Run(fmt.Sprint(writeNew), func(t *testing.T) {
			a := desktopTestApp(t)
			dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
			if len(dirs) != 2 {
				t.Skip("Desktop platform")
			}
			files, _ := desktopFiles(dirs)
			if err := writeDesktopObject(files.Profile, object{"unrelated": "keep"}); err != nil {
				t.Fatal(err)
			}
			if err := a.applyClaudeDesktop(buildClaudeRoutes([]object{serviceTestModel("fixture-a", "Example", "/responses")}), false); err != nil {
				t.Fatal(err)
			}
			journal, _ := readDesktopObject(a.path("claude-desktop-state.json"))
			old := obj(journal["expected"])
			next := copyObject(old)
			next["inferenceModels"] = claudeDesktopModels(buildClaudeRoutes([]object{serviceTestModel("fixture-b", "Example", "/responses")}))
			journal["previousExpected"] = old
			journal["expected"] = next
			if err := writeDesktopObject(a.path("claude-desktop-state.json"), journal); err != nil {
				t.Fatal(err)
			}
			if writeNew {
				profile, _ := readDesktopObject(files.Profile)
				profile["inferenceModels"] = next["inferenceModels"]
				if err := writeDesktopObject(files.Profile, profile); err != nil {
					t.Fatal(err)
				}
			}
			if err := a.restoreClaudeDesktop(); err != nil {
				t.Fatal(err)
			}
			got, _ := readDesktopObject(files.Profile)
			if !reflect.DeepEqual(got, object{"unrelated": "keep"}) {
				t.Fatal("interrupted refresh left managed fields", got)
			}
		})
	}
}

func TestClaudeDesktopLegacyNativeJournalOnlyRestoresProvenOwnedRoute(t *testing.T) {
	for _, foreign := range []bool{false, true} {
		t.Run(fmt.Sprint(foreign), func(t *testing.T) {
			a := desktopTestApp(t)
			dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
			if len(dirs) != 2 {
				t.Skip("Desktop platform")
			}
			files, _ := desktopFiles(dirs)
			if err := writeDesktopObject(files.Profile, object{"unrelated": "keep"}); err != nil {
				t.Fatal(err)
			}
			if err := a.applyClaudeDesktop(nil, false); err != nil {
				t.Fatal(err)
			}
			journal, _ := readDesktopObject(a.path("claude-desktop-state.json"))
			delete(journal, "expected")
			if err := writeDesktopObject(a.path("claude-desktop-state.json"), journal); err != nil {
				t.Fatal(err)
			}
			profile, _ := readDesktopObject(files.Profile)
			if foreign {
				profile["inferenceGatewayBaseUrl"] = "https://foreign.example"
				profile["inferenceGatewayApiKey"] = "foreign-secret"
				if err := writeDesktopObject(files.Profile, profile); err != nil {
					t.Fatal(err)
				}
			}
			if err := a.restoreClaudeDesktop(); err != nil {
				t.Fatal(err)
			}
			got, _ := readDesktopObject(files.Profile)
			want := object{"unrelated": "keep"}
			if foreign {
				want = profile
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatal("legacy journal claimed unproven fields", got, want)
			}
		})
	}
}
func TestClaudeDesktopJournalPreservesForeignGatewayAndRuntimeEdits(t *testing.T) {
	a := desktopTestApp(t)
	dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
	if len(dirs) != 2 {
		t.Skip("unsupported config platform")
	}
	target, _ := desktopFiles(dirs)
	first := object{"deploymentMode": "custom", "unrelated": "one"}
	second := object{"deploymentMode": "3p", "unrelated": "two"}
	meta := object{"appliedId": "personal", "entries": []any{object{"id": "personal", "name": "Personal", "custom": true}}, "other": "keep"}
	profile := object{"unrelated": "managed-file-user-field"}
	for path, value := range map[string]object{target.Configs[0]: first, target.Configs[1]: second, target.Meta: meta, target.Profile: profile} {
		if e := writeDesktopObject(path, value); e != nil {
			t.Fatal(e)
		}
	}
	routes := buildClaudeRoutes([]object{serviceTestModel("gpt-6-test", "OpenAI", "/responses")})
	if e := a.applyClaudeDesktop(routes, false); e != nil {
		t.Fatal(e)
	}
	key, e := a.claudeGatewayKey()
	if e != nil {
		t.Fatal(e)
	}
	injected, e := readDesktopObject(target.Profile)
	if e != nil {
		t.Fatal(e)
	}
	if injected["inferenceGatewayApiKey"] != key || nested(obj(arr(injected["inferenceModels"])[0]), "maxEffort") != "max" {
		t.Fatal(injected)
	}
	config, _ := readDesktopObject(target.Configs[0])
	config["live-change"] = true
	if e = writeDesktopObject(target.Configs[0], config); e != nil {
		t.Fatal(e)
	}
	if e = a.applyClaudeDesktop(routes, true); e != nil {
		t.Fatal(e)
	}
	if e = a.restoreClaudeDesktop(); e != nil {
		t.Fatal(e)
	}
	want := copyObject(first)
	want["live-change"] = true
	got, _ := readDesktopObject(target.Configs[0])
	if !reflect.DeepEqual(got, want) {
		t.Fatal(got, want)
	}
	got, _ = readDesktopObject(target.Configs[1])
	if !reflect.DeepEqual(got, second) {
		t.Fatal(got)
	}
	got, _ = readDesktopObject(target.Meta)
	if !reflect.DeepEqual(got, meta) {
		t.Fatal(got)
	}
	got, _ = readDesktopObject(target.Profile)
	if !reflect.DeepEqual(got, profile) {
		t.Fatal(got)
	}
	if _, e = os.Stat(a.path("claude-desktop-state.json")); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("journal not cleared", e)
	}
}
func TestClaudeDesktopExternalProfileSelectionSurvivesRestore(t *testing.T) {
	a := desktopTestApp(t)
	dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
	target, _ := desktopFiles(dirs)
	if e := writeDesktopObject(target.Configs[0], object{"deploymentMode": "native"}); e != nil {
		t.Fatal(e)
	}
	if e := a.applyClaudeDesktop(nil, false); e != nil {
		t.Fatal(e)
	}
	meta, _ := readDesktopObject(target.Meta)
	meta["appliedId"] = "new-personal"
	meta["entries"] = append(arr(meta["entries"]), object{"id": "new-personal", "name": "New Personal"})
	if e := writeDesktopObject(target.Meta, meta); e != nil {
		t.Fatal(e)
	}
	if e := a.restoreClaudeDesktop(); e != nil {
		t.Fatal(e)
	}
	got, _ := readDesktopObject(target.Meta)
	if got["appliedId"] != "new-personal" || len(arr(got["entries"])) != 1 {
		t.Fatal(got)
	}
	config, _ := readDesktopObject(target.Configs[0])
	if config["deploymentMode"] != "3p" {
		t.Fatal("changed newly selected deployment", config)
	}
}
func TestClaudeDesktopWindowsRedirectedFolders(t *testing.T) {
	home, local := t.TempDir(), t.TempDir()
	custom := filepath.Join(local, "ClaudeEnterprise")
	if e := writeDesktopObject(filepath.Join(custom, "claude_desktop_config.json"), object{}); e != nil {
		t.Fatal(e)
	}
	dirs := claudeDesktopDirs(home, "windows", local)
	if dirs[0] != custom || dirs[1] != filepath.Join(local, "Claude-3p") {
		t.Fatal(dirs)
	}
	if strings.HasPrefix(dirs[0], home) {
		t.Fatal("ignored redirected LocalAppData")
	}
}
func TestClaudeGatewayKeyContinuityAndSymlinkRefusal(t *testing.T) {
	a := desktopTestApp(t)
	path := a.path("claude-gateway-key")
	if e := writeAtomic(path, []byte("legacy-key\n")); e != nil {
		t.Fatal(e)
	}
	key, e := a.claudeGatewayKey()
	if e != nil || key != "legacy-key" {
		t.Fatal(key, e)
	}
	if runtime.GOOS == "windows" {
		return
	}
	if e = os.Remove(path); e != nil {
		t.Fatal(e)
	}
	outside := filepath.Join(t.TempDir(), "key")
	if e = os.WriteFile(outside, []byte("foreign"), 0600); e != nil {
		t.Fatal(e)
	}
	if e = os.Symlink(outside, path); e != nil {
		t.Fatal(e)
	}
	if _, e = a.claudeGatewayKey(); e == nil {
		t.Fatal("followed key symlink")
	}
	content, _ := os.ReadFile(outside)
	if string(content) != "foreign" {
		t.Fatal("changed foreign key")
	}
}

func TestClaudeRepurposedDesktopProfileSurvivesRefreshAndDisable(t *testing.T) {
	for _, customKey := range []bool{false, true} {
		t.Run(map[bool]string{true: "new key", false: "old local key"}[customKey], func(t *testing.T) {
			a := desktopTestApp(t)
			dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
			if len(dirs) != 2 {
				t.Skip("unsupported Desktop platform")
			}
			target, _ := desktopFiles(dirs)
			if err := writeDesktopObject(target.Configs[0], object{}); err != nil {
				t.Fatal(err)
			}
			if err := a.applyClaudeDesktop(nil, false); err != nil {
				t.Fatal(err)
			}
			p, err := readDesktopObject(target.Profile)
			if err != nil {
				t.Fatal(err)
			}
			const foreignURL = "https://example.invalid/another-gateway"
			p["inferenceGatewayBaseUrl"] = foreignURL
			p["inferenceModels"] = []any{"foreign-only"}
			if customKey {
				p["inferenceGatewayApiKey"] = "foreign-key"
			}
			if err = writeDesktopObject(target.Profile, p); err != nil {
				t.Fatal(err)
			}
			for _, refresh := range []bool{true, false} {
				if err = a.applyClaudeDesktop(nil, refresh); err != nil {
					t.Fatal(err)
				}
				live, err := readDesktopObject(target.Profile)
				if err != nil || !reflect.DeepEqual(live, p) {
					t.Fatal("repurposed gateway was overwritten on refresh/start")
				}
			}
			if err = a.restoreClaudeDesktop(); err != nil {
				t.Fatal(err)
			}
			got, err := readDesktopObject(target.Profile)
			if !customKey {
				delete(p, "inferenceGatewayApiKey")
			}
			if err != nil || !reflect.DeepEqual(got, p) {
				t.Fatal("repurposed profile was changed on disable")
			}
			meta, err := readDesktopMeta(target.Meta)
			if err != nil || meta["appliedId"] != claudeProfileID || len(arr(meta["entries"])) != 1 {
				t.Fatal("user's gateway was unregistered")
			}
			if _, err := os.Stat(a.path("claude-desktop-state.json")); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("previous ownership still active")
			}
		})
	}
}

func TestClaudeSettingsPreserveLargeNumbersOutsideManagedFields(t *testing.T) {
	a := desktopTestApp(t)
	dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
	if len(dirs) != 2 {
		t.Skip("unsupported Desktop platform")
	}
	target, _ := desktopFiles(dirs)
	cli := filepath.Join(a.options.Home, ".claude", "settings.json")
	for _, p := range []string{cli, target.Configs[0]} {
		if err := writeAtomic(p, []byte(`{"userField":9007199254740993}`)); err != nil {
			t.Fatal(err)
		}
	}
	if err := a.injectClaudeSettings(); err != nil {
		t.Fatal(err)
	}
	if err := a.applyClaudeDesktop(nil, false); err != nil {
		t.Fatal(err)
	}
	verify := func() {
		for _, p := range []string{cli, target.Configs[0]} {
			b, err := os.ReadFile(p)
			if err != nil || !strings.Contains(string(b), "9007199254740993") {
				t.Fatalf("numeric value in %s changed: %s (%v)", filepath.Base(p), b, err)
			}
		}
	}
	verify()
	if err := a.restoreClaude(); err != nil {
		t.Fatal(err)
	}
	verify()
}

func TestClaudeActiveRestartRespectsSameGatewayCredentialAndSelection(t *testing.T) {
	a := desktopTestApp(t)
	dirs := claudeDesktopDirs(a.options.Home, runtime.GOOS, "")
	target, err := desktopFiles(dirs)
	if err != nil {
		t.Skip("unsupported Desktop platform")
	}
	if err = writeDesktopObject(target.Configs[0], object{}); err != nil {
		t.Fatal(err)
	}
	if err = a.applyClaudeDesktop(nil, false); err != nil {
		t.Fatal(err)
	}
	profile, err := readDesktopObject(target.Profile)
	if err != nil {
		t.Fatal(err)
	}
	profile["inferenceGatewayApiKey"] = "user-edited"
	profile["modelDiscoveryEnabled"] = false
	if err = writeDesktopObject(target.Profile, profile); err != nil {
		t.Fatal(err)
	}
	for _, refresh := range []bool{false, true} {
		if err = a.applyClaudeDesktop(nil, refresh); err != nil {
			t.Fatal(err)
		}
		got, err := readDesktopObject(target.Profile)
		if err != nil || !reflect.DeepEqual(got, profile) {
			t.Fatal("same-gateway runtime edits were overwritten", err)
		}
	}
	meta, err := readDesktopMeta(target.Meta)
	if err != nil {
		t.Fatal(err)
	}
	meta["appliedId"] = "personal"
	meta["entries"] = append(arr(meta["entries"]), object{"id": "personal", "name": "Personal"})
	if err = writeDesktopObject(target.Meta, meta); err != nil {
		t.Fatal(err)
	}
	if err = a.applyClaudeDesktop(nil, false); err != nil {
		t.Fatal(err)
	}
	got, err := readDesktopMeta(target.Meta)
	if err != nil || !reflect.DeepEqual(got, meta) {
		t.Fatal("an already active restart reselected the TokenX profile")
	}
}

func TestTokenXClaudeDesktopFollowsRegeneratedCLIKeyOnlyForOwnedProfile(t *testing.T) {
	for _, edited := range []bool{false, true} {
		t.Run(fmt.Sprint(edited), func(t *testing.T) {
			a := nativeCLIApp(t)
			target, err := desktopFiles(claudeDesktopDirs(a.options.Home, runtime.GOOS, ""))
			if err != nil {
				t.Skip("unsupported Desktop platform")
			}
			if err = writeDesktopObject(target.Configs[0], object{}); err != nil {
				t.Fatal(err)
			}
			if err = a.applyClaudeDesktop(nil, false); err != nil {
				t.Fatal(err)
			}
			profile, err := readDesktopObject(target.Profile)
			if err != nil {
				t.Fatal(err)
			}
			if edited {
				profile["inferenceGatewayApiKey"] = "custom-gateway-key"
				if err = writeDesktopObject(target.Profile, profile); err != nil {
					t.Fatal(err)
				}
			}
			if err = os.Remove(a.path("claude-gateway-key")); err != nil {
				t.Fatal(err)
			}
			if err = a.injectClaudeSettings(); err != nil {
				t.Fatal(err)
			}
			key, err := a.tokenXClaudeGatewayKey()
			if err != nil || key == profile["inferenceGatewayApiKey"] {
				t.Fatal("CLI did not regenerate its local key", err)
			}
			routes := buildClaudeRoutes([]object{serviceTestModel("gpt-6-astra", "OpenAI", "/responses")})
			if err = a.applyClaudeDesktop(routes, false); err != nil {
				t.Fatal(err)
			}
			got, err := readDesktopObject(target.Profile)
			if edited {
				key = "custom-gateway-key"
			}
			if err != nil || got["inferenceGatewayApiKey"] != key || len(arr(got["inferenceModels"])) != 1 {
				t.Fatal("restart did not respect profile key ownership", err)
			}
			if err = a.restoreClaude(); err != nil {
				t.Fatal(err)
			}
			got, err = readDesktopObject(target.Profile)
			if err != nil || edited && got["inferenceGatewayApiKey"] != key || !edited && got != nil {
				t.Fatal("shutdown restored the wrong profile key", err)
			}
		})
	}
}
