package bridge

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestAntigravityDesktopLauncherUsesManagedProfileBesidePersonalInstance(t *testing.T) {
	for _, platform := range []string{"windows", "darwin"} {
		t.Run(platform, func(t *testing.T) {
			root := t.TempDir()
			managedHome := filepath.Join(root, "managed", "home")
			managedData := filepath.Join(root, "managed", "electron-data")
			winExe := filepath.Join(root, "AppData", "Local", "Programs", "antigravity", "Antigravity.exe")
			macApp := filepath.Join(root, "Applications", "Antigravity.app")
			macExe := filepath.Join(macApp, "Contents", "MacOS", "Antigravity")
			started, activated, starts := false, false, 0
			l := &desktopLauncher{Platform: platform, Home: root, AntigravityHome: managedHome, AntigravityData: managedData, Wait: func(context.Context) error { return nil },
				Exists: func(path string) bool {
					return path == winExe || path == filepath.Join(macApp, "Contents", "Info.plist") || path == macExe
				}}
			l.Start = func(_ context.Context, file string, args, env []string) error {
				starts++
				want := winExe
				if platform == "darwin" {
					want = macExe
				}
				if file != want || len(args) != 1 || args[0] != "--user-data-dir="+managedData {
					t.Fatal("managed launch target", file, args)
				}
				home, profile := false, false
				for _, value := range env {
					home = home || value == "HOME="+managedHome
					profile = profile || value == "TOKENX_ANTIGRAVITY_PROFILE=1"
					if strings.HasPrefix(value, "AGY_LLM_GATEWAY_") || strings.HasPrefix(value, "GEMINI_API_KEY=") {
						t.Fatal("ambient gateway credentials leaked", value)
					}
				}
				if !home || !profile {
					t.Fatal("managed environment missing", env)
				}
				started = true
				return nil
			}
			l.Run = func(_ context.Context, file string, args, env []string) (string, error) {
				if strings.Contains(file, "plutil") {
					return `{"CFBundleExecutable":"Antigravity"}`, nil
				}
				if file == "/bin/ps" {
					text := macExe + "\n" // personal instance: no managed argument
					if started {
						text += macExe + " --user-data-dir=" + managedData + "\n"
					}
					return text, nil
				}
				if len(args) > 0 && args[len(args)-1] == windowsAntigravityProcesses {
					rows := []object{{"pid": 41, "executable": winExe, "commandLine": winExe}}
					if started {
						rows = append(rows, object{"pid": 42, "executable": winExe, "commandLine": `"` + winExe + `" "--user-data-dir=` + managedData + `"`})
					}
					return string(jsonBytes(rows)), nil
				}
				if len(args) > 0 && args[len(args)-1] == windowsCodexActivate {
					for _, value := range env {
						if strings.HasPrefix(value, "TOKENX_CODEX_LAUNCH_TARGET=") && strings.Contains(value, `"pid":42`) {
							activated = true
						}
					}
					return "", nil
				}
				return "", errors.New("unexpected launch operation")
			}
			first, err := l.openAntigravity(context.Background())
			if err != nil || first["state"] != "opened" || first["profile"] != "tokenx" || starts != 2 {
				t.Fatal(platform, first, err, starts)
			}
			second, err := l.openAntigravity(context.Background())
			if err != nil || second["state"] != "already_running" || second["profile"] != "tokenx" {
				t.Fatal(platform, second, err)
			}
			if starts != 3 {
				t.Fatal("same-profile activation did not use Electron's second-instance path", starts)
			}
			if platform == "windows" && !activated {
				t.Fatal("managed Windows window was not activated")
			}
		})
	}
}

// Opt-in Windows dual-profile check. It launches only a temporary managed
// Electron profile and waits for the tester to quit that profile normally.
// The personal Antigravity process, config, keychain and conversations are not
// read or changed. UI automation may inspect/quit the returned isolated window.
func TestAntigravityManagedDesktopInteractive(t *testing.T) {
	if runtime.GOOS != "windows" || os.Getenv("TOKENX_ANTIGRAVITY_DESKTOP_TEST") != "1" {
		t.Skip("opt-in Windows managed Desktop check")
	}
	binary := os.Getenv("TOKENX_ANTIGRAVITY_DESKTOP_BIN")
	source := os.Getenv("TOKENX_ANTIGRAVITY_GATEWAY_CONFIG")
	if binary == "" || source == "" {
		t.Fatal("explicit Desktop binary and synthetic/managed gateway config are required")
	}
	config, _, err := antigravityReadConfig(source)
	if err != nil || config["gateway"] == nil || config["models"] == nil {
		t.Fatal("gateway fixture is unavailable", err)
	}
	root, err := os.MkdirTemp("", "tokenx-antigravity-desktop-")
	if err != nil {
		t.Fatal(err)
	}
	managedHome, managedData := filepath.Join(root, "home"), filepath.Join(root, "electron-data")
	if err = writeJSON(filepath.Join(managedHome, ".gemini", "config", "config.json"), object{"gateway": config["gateway"], "models": config["models"]}); err != nil {
		t.Fatal(err)
	}
	l := &desktopLauncher{Platform: "windows", Home: os.Getenv("USERPROFILE"), AntigravityHome: managedHome, AntigravityData: managedData,
		Run: boundedLaunch, Start: startDesktop, Exists: func(path string) bool { return sameWindowsExecutable(path, binary) }, Wait: waitLaunch}
	result, err := l.openAntigravity(context.Background())
	if err != nil || result["profile"] != "tokenx" {
		t.Fatal(result, err)
	}
	t.Logf("Managed Antigravity Desktop profile ready: %s", root)
	deadline := time.Now().Add(5 * time.Minute)
	for time.Now().Before(deadline) {
		rows, e := l.windowsJSON(context.Background(), windowsAntigravityProcesses)
		if e != nil {
			t.Fatal(e)
		}
		running := false
		for _, row := range rows {
			running = running || managedAntigravityRow(row, binary, managedData)
		}
		if !running {
			if err := os.RemoveAll(root); err != nil {
				t.Logf("isolated profile cleanup: %v", err)
			}
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatal("managed Antigravity profile was not quit within five minutes")
}
