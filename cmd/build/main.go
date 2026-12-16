package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/xjin6/tokenx/internal/pdfinput"
	"github.com/xjin6/tokenx/internal/winicon"
)

var stableVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

func main() {
	target := flag.String("target", runtime.GOOS, "windows, darwin, or all (paired local snapshot)")
	destination := flag.String("output", "", "Directory for finished artifacts; default: dist/<version>")
	architecture := flag.String("arch", "", "macOS: arm64 (default); amd64/universal retained for updater compatibility; Windows: amd64")
	testMac := flag.Bool("test-mac", false, "Run isolated Cocoa lifecycle checks on macOS")
	smoke := flag.Bool("smoke", false, "Run the interactive isolated Cocoa smoke check")
	flag.Parse()
	var err error
	if *testMac {
		err = checkMac(*smoke)
	} else {
		err = build(*target, *destination, *architecture)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func within(path, root string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}
func resolvedLocation(path string) (string, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	suffix := []string{}
	for {
		resolved, err := filepath.EvalSymlinks(path)
		if err == nil {
			return filepath.Join(append([]string{resolved}, suffix...)...), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(path)
		if parent == path {
			return "", err
		}
		suffix = append([]string{filepath.Base(path)}, suffix...)
		path = parent
	}
}
func localPath(path, source string) (string, error) {
	resolved, err := resolvedLocation(path)
	if err != nil {
		return "", err
	}
	source, err = resolvedLocation(source)
	if err != nil {
		return "", err
	}
	if within(resolved, source) {
		return "", fmt.Errorf("build scratch must be outside the checkout: %s", path)
	}
	normalized := strings.ToLower(strings.ReplaceAll(resolved, `\`, "/"))
	for _, part := range strings.Split(normalized, "/") {
		if strings.HasPrefix(part, "onedrive") {
			return "", fmt.Errorf("build scratch must be outside OneDrive: %s", path)
		}
	}
	if strings.Contains(normalized, "/library/cloudstorage/") {
		return "", fmt.Errorf("cloud-backed scratch is not allowed: %s", path)
	}
	for _, key := range []string{"OneDrive", "OneDriveConsumer", "OneDriveCommercial"} {
		if value := os.Getenv(key); value != "" {
			root, e := resolvedLocation(value)
			if e != nil {
				return "", e
			}
			if within(resolved, root) {
				return "", fmt.Errorf("cloud-backed scratch is not allowed: %s", path)
			}
		}
	}
	return resolved, nil
}
func copyFile(source, target string) error {
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	info, err := input.Stat()
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(target), 0700); err != nil {
		return err
	}
	output, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm())
	if err != nil {
		return err
	}
	_, err = io.Copy(output, input)
	closeErr := output.Close()
	return errors.Join(err, closeErr)
}
func copyTree(source, target string) error {
	return filepath.WalkDir(source, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return os.MkdirAll(filepath.Join(target, rel), 0700)
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("build source contains a symlink: %s", path)
		}
		return copyFile(path, filepath.Join(target, rel))
	})
}
func envWith(env []string, key, value string) []string {
	out := []string{}
	for _, s := range env {
		if !strings.HasPrefix(strings.ToUpper(s), strings.ToUpper(key)+"=") {
			out = append(out, s)
		}
	}
	return append(out, key+"="+value)
}
func run(workspace string, env []string, name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.Dir = workspace
	cmd.Env = env
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}
func build(target, destination, architecture string) error {
	plans, err := releasePlans(target, architecture)
	if err != nil {
		return err
	}
	created := time.Now().UTC()
	buildDate := buildDateStamp(created)
	if (target == "darwin" || target == "all") && runtime.GOOS != "darwin" {
		return errors.New("a macOS host with Xcode Command Line Tools is required to build the Cocoa app")
	}
	source, err := os.Getwd()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(filepath.Join(source, "package.json"))
	if err != nil {
		return err
	}
	var pkg struct{ Version string }
	if err = json.Unmarshal(data, &pkg); err != nil || pkg.Version == "" {
		return errors.New("package.json must contain the app version")
	}
	if !stableVersion.MatchString(pkg.Version) {
		return errors.New("package.json version must be a stable MAJOR.MINOR.PATCH release")
	}
	scratchRoot := os.Getenv("TOKENX_BUILD_TMPDIR")
	if scratchRoot == "" {
		scratchRoot = os.TempDir()
	}
	scratchRoot, err = localPath(scratchRoot, source)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(scratchRoot, 0700); err != nil {
		return err
	}
	workspace, err := os.MkdirTemp(scratchRoot, "tokenx-native-build-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(workspace)
	fmt.Println("Native build workspace:", workspace)
	sources, err := sourceSnapshot(source)
	if err != nil {
		return err
	}
	for _, name := range []string{"go.mod", "package.json"} {
		if err = copyFile(filepath.Join(source, name), filepath.Join(workspace, name)); err != nil {
			return err
		}
	}
	if _, statErr := os.Stat(filepath.Join(source, "go.sum")); statErr == nil {
		if err = copyFile(filepath.Join(source, "go.sum"), filepath.Join(workspace, "go.sum")); err != nil {
			return err
		}
	}
	for _, name := range []string{"cmd", "internal", "native", "assets"} {
		if err = copyTree(filepath.Join(source, name), filepath.Join(workspace, name)); err != nil {
			return err
		}
	}
	if err = unchangedSources(sources, workspace); err != nil {
		return err
	}
	env := envWith(os.Environ(), "CGO_ENABLED", "0")
	env = envWith(env, "GOTOOLCHAIN", "local")
	env = envWith(env, "GOWORK", "off")
	env = envWith(env, "GOFLAGS", "-mod=readonly")
	for _, key := range []string{"GOCACHE", "GOMODCACHE"} {
		cache := os.Getenv(key)
		if cache == "" {
			if base, e := os.UserCacheDir(); e == nil {
				cache = filepath.Join(base, "tokenx-native", strings.ToLower(key))
			}
		}
		if local, e := localPath(cache, source); e == nil && cache != "" {
			cache = local
		} else {
			cache = filepath.Join(workspace, strings.ToLower(key))
		}
		if err = os.MkdirAll(cache, 0700); err != nil {
			return err
		}
		env = envWith(env, key, cache)
	}
	scratch := filepath.Join(workspace, "tmp")
	if err = os.MkdirAll(scratch, 0700); err != nil {
		return err
	}
	env = envWith(env, "TMPDIR", scratch)
	env = envWith(env, "TMP", scratch)
	env = envWith(env, "TEMP", scratch)
	env = envWith(env, "CLANG_MODULE_CACHE_PATH", filepath.Join(workspace, "clang-module-cache"))
	if destination == "" {
		destination = filepath.Join(source, "dist", pkg.Version)
	}
	destination, err = filepath.Abs(destination)
	if err != nil {
		return err
	}
	packages := make(map[string]string, len(plans))
	sizes := make(map[string]int64, len(plans))
	for _, plan := range plans {
		output := filepath.Join(workspace, "output", plan.Architecture)
		if err := os.MkdirAll(output, 0700); err != nil {
			return err
		}
		size, err := buildPackage(workspace, output, env, pkg.Version, buildDate, plan)
		if err != nil {
			return err
		}
		packages[plan.Filename] = filepath.Join(output, plan.Filename)
		if plan.Target == "windows" {
			// Installed updaters verify the standalone EXE. Keep the same
			// bytes available in a one-file ZIP for manual distribution.
			packages[windowsZIP] = filepath.Join(output, windowsZIP)
		}
		sizes[plan.Filename] = size
		// Prepare each verified package's provenance before publishing either ZIP.
		if err := recordBuild(workspace, output, plan, pkg.Version, size, sources, created, len(plans) == 2); err != nil {
			return err
		}
	}
	if err = unchangedSources(sources, source); err != nil {
		return err
	}
	records := make(map[string]string, len(plans))
	for _, plan := range plans {
		records[plan.provenanceName()] = filepath.Join(workspace, "output", plan.provenanceName())
	}
	if err := publishReleases(destination, packages, filepath.Join(source, "output"), records); err != nil {
		return err
	}
	for _, plan := range plans {
		fmt.Println("Built:", filepath.Join(destination, plan.Filename))
		if plan.Target == "windows" {
			fmt.Println("Built:", filepath.Join(destination, windowsZIP))
		}
		if size := sizes[plan.Filename]; size > 0 {
			fmt.Printf("Unpacked TokenX.app: %d bytes (%s)\n", size, plan.Architecture)
		}
	}
	return nil
}

func buildPackage(workspace, output string, env []string, version, buildDate string, plan releasePlan) (int64, error) {
	name := plan.Filename
	var installedBytes int64
	var err error
	if plan.Target == "windows" {
		if err = prepareWindowsDeviceHelper(workspace, env); err != nil {
			return 0, err
		}
		icon, readErr := winicon.ICO()
		if readErr != nil {
			return 0, readErr
		}
		if err = writeWindowsResources(filepath.Join(workspace, "cmd", "tokenx", "resources_windows_amd64.syso"), icon, version); err != nil {
			return 0, err
		}
		winEnv := envWith(env, "GOOS", "windows")
		winEnv = envWith(winEnv, "GOARCH", "amd64")
		if err = run(workspace, winEnv, "go", "build", "-trimpath", "-ldflags", nativeLinkerFlags(version, buildDate, true), "-o", filepath.Join(output, name), "./cmd/tokenx"); err != nil {
			return 0, err
		}
		if err = verifyWindows(filepath.Join(output, name), version); err != nil {
			return 0, err
		}
		if runtime.GOOS == "windows" {
			if err = verifyRuntime(workspace, env, filepath.Join(output, name), version); err != nil {
				return 0, err
			}
			if err = verifyPDFPages(workspace, pdfinput.Renderer{}); err != nil {
				return 0, err
			}
		}
		binary := filepath.Join(output, name)
		archive := filepath.Join(output, windowsZIP)
		if err = createWindowsArchive(binary, archive); err != nil {
			return 0, err
		}
		if err = verifyWindowsArchive(archive, binary, version); err != nil {
			return 0, err
		}
	} else {
		if err = buildMac(workspace, output, env, version, buildDate, plan.Architectures); err != nil {
			return 0, err
		}
		app := filepath.Join(output, "TokenX.app")
		installedBytes, err = unpackedSize(app)
		if err != nil {
			return 0, err
		}
		if err = archiveMac(app, filepath.Join(output, name)); err != nil {
			return 0, err
		}
		verification := filepath.Join(output, "verify-extracted")
		if err = run(workspace, env, "/usr/bin/ditto", "-x", "-k", filepath.Join(output, name), verification); err != nil {
			return 0, err
		}
		if err = verifyMac(workspace, env, filepath.Join(verification, "TokenX.app"), version, plan.Architectures, true); err != nil {
			return 0, err
		}
	}
	return installedBytes, nil
}
func buildMac(workspace, output string, env []string, version, buildDate string, architectures []string) error {
	specs, err := macArchitectures(architectures)
	if err != nil {
		return err
	}
	app := filepath.Join(output, "TokenX.app", "Contents")
	binaries := filepath.Join(app, "Resources", "bin")
	if err := os.MkdirAll(binaries, 0700); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(app, "MacOS"), 0700); err != nil {
		return err
	}
	for _, name := range []string{"github.png", "claude.png", "codex.png", "codex-menu.png", "grok.png", "antigravity.png", "workbuddy.png", "workbuddy-menu.png", "theme-sun.png", "theme-moon.png", "native-messages.json", "tokenx-wordmark.png", "tokenx-icon.png", "third-party-notices.txt"} {
		if err := copyFile(filepath.Join(workspace, "assets", name), filepath.Join(app, "Resources", name)); err != nil {
			return err
		}
	}
	launcher := filepath.Join(app, "MacOS", "tokenx")
	helper := filepath.Join(binaries, "tokenx-device-key")
	pdfRenderer := filepath.Join(app, "Helpers", "tokenx-pdf")
	if err := os.MkdirAll(filepath.Dir(pdfRenderer), 0700); err != nil {
		return err
	}
	launchers, helpers, renderers := []string{}, []string{}, []string{}
	for _, architecture := range specs {
		childEnv := envWith(env, "GOOS", "darwin")
		childEnv = envWith(childEnv, "GOARCH", architecture.goArch)
		if err := run(workspace, childEnv, "go", "build", "-trimpath", "-ldflags", nativeLinkerFlags(version, buildDate, false), "-o", filepath.Join(binaries, architecture.binary), "./cmd/tokenx"); err != nil {
			return err
		}
		thinLauncher := filepath.Join(output, "launcher-"+architecture.goArch)
		thinHelper := filepath.Join(output, "device-"+architecture.goArch)
		thinRenderer := filepath.Join(output, "pdf-"+architecture.goArch)
		for _, build := range []struct{ source, framework, output string }{
			{"native/macos/main.swift", "Cocoa", thinLauncher},
			{"native/macos/device-key.swift", "Security", thinHelper},
			{"native/macos/pdf_renderer.swift", "CoreGraphics", thinRenderer},
		} {
			if err := run(workspace, env, "xcrun", "--toolchain", "XcodeDefault", "swiftc", "-O", "-module-cache-path", filepath.Join(workspace, "swift-module-cache"), "-framework", build.framework, "-target", architecture.swiftArch+"-apple-macos12", build.source, "-o", build.output); err != nil {
				return err
			}
		}
		launchers = append(launchers, thinLauncher)
		helpers = append(helpers, thinHelper)
		renderers = append(renderers, thinRenderer)
	}
	for _, entry := range []struct {
		parts []string
		dest  string
	}{{launchers, launcher}, {helpers, helper}, {renderers, pdfRenderer}} {
		if len(entry.parts) == 1 {
			if err := copyFile(entry.parts[0], entry.dest); err != nil {
				return err
			}
		} else {
			args := append([]string{"-create"}, entry.parts...)
			args = append(args, "-output", entry.dest)
			if err := run(workspace, env, "lipo", args...); err != nil {
				return err
			}
		}
	}
	// Retain the established TokenX Dock composition byte-for-byte.
	if err := copyFile(filepath.Join(workspace, "assets", "tokenx-icon.icns"), filepath.Join(app, "Resources", "AppIcon.icns")); err != nil {
		return err
	}
	macVersion := strings.Join(strings.Split(numericVersion(version), ".")[:3], ".")
	plist := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>TokenX</string><key>CFBundleDisplayName</key><string>TokenX</string>
<key>CFBundleIdentifier</key><string>app.tokenx.desktop</string><key>CFBundleVersion</key><string>` + macVersion + `</string>
<key>CFBundleShortVersionString</key><string>` + macVersion + `</string><key>TokenXVersion</key><string>` + version + `</string><key>TokenXBuildDate</key><string>` + buildDate + `</string><key>TokenXArchitectures</key><string>` + strings.Join(architectures, ",") + `</string><key>CFBundleExecutable</key><string>tokenx</string>
<key>CFBundleIconFile</key><string>AppIcon</string><key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>12.0</string><key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict></dict></plist>`
	if err := os.WriteFile(filepath.Join(app, "Info.plist"), []byte(plist), 0644); err != nil {
		return err
	}
	if err := filepath.WalkDir(filepath.Dir(app), func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		mode := os.FileMode(0644)
		if entry.IsDir() || path == pdfRenderer || strings.Contains(filepath.ToSlash(path), "/MacOS/") || strings.Contains(filepath.ToSlash(path), "/Resources/bin/") {
			mode = 0755
		}
		return os.Chmod(path, mode)
	}); err != nil {
		return err
	}
	sign := []string{pdfRenderer}
	for _, architecture := range specs {
		sign = append(sign, filepath.Join(binaries, architecture.binary))
	}
	sign = append(sign, helper)
	sign = append(sign, filepath.Dir(app))
	for _, file := range sign {
		if err := run(workspace, env, "codesign", "--force", "--sign", "-", file); err != nil {
			return err
		}
	}
	return verifyMac(workspace, env, filepath.Dir(app), version, architectures, false)
}
func checksum(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
