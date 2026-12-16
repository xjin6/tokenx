package main

import (
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type releasePlan struct {
	Target, Architecture, Filename string
	Architectures                  []string
}

const (
	macArmZIP          = "TokenX-macOS-arm64.zip"
	macIntelZIP        = "TokenX-macOS-x64.zip"
	legacyUniversalZIP = "TokenX.zip"
	windowsExecutable  = "TokenX.exe"
	windowsZIP         = "TokenX_Windows.zip"
)

func releasePlans(target, architecture string) ([]releasePlan, error) {
	if target == "all" {
		if architecture != "" {
			return nil, errors.New("-target all selects darwin/arm64 and windows/amd64 automatically")
		}
		arm, _ := planRelease("darwin", "arm64")
		win, _ := planRelease("windows", "amd64")
		return []releasePlan{arm, win}, nil
	}
	if target == "darwin" && architecture == "" {
		arm, _ := planRelease(target, "arm64")
		return []releasePlan{arm}, nil
	}
	p, err := planRelease(target, architecture)
	if err != nil {
		return nil, err
	}
	return []releasePlan{p}, nil
}

func planRelease(target, architecture string) (releasePlan, error) {
	p := releasePlan{Target: target}
	switch target {
	case "windows":
		if architecture != "" && architecture != "amd64" {
			return p, errors.New("Windows currently supports -arch amd64 only")
		}
		p.Architecture, p.Architectures, p.Filename = "amd64", []string{"amd64"}, windowsExecutable
	case "darwin":
		p.Architecture = architecture
		switch architecture {
		case "arm64":
			p.Architectures, p.Filename = []string{"arm64"}, macArmZIP
		case "amd64":
			p.Architectures, p.Filename = []string{"amd64"}, macIntelZIP
		case "universal":
			p.Architectures, p.Filename = []string{"arm64", "amd64"}, legacyUniversalZIP
		default:
			return p, errors.New("macOS -arch must be arm64, amd64 or universal; the default release is Apple Silicon")
		}
	default:
		return p, errors.New("target must be windows or darwin")
	}
	return p, nil
}

func (p releasePlan) provenanceName() string {
	suffix := p.Target
	if p.Target == "darwin" {
		suffix += "-" + p.Architecture
	}
	return "last-native-" + suffix + "-build.json"
}

func (p releasePlan) canSelfTest(hostOS, hostArch string) bool {
	return p.Target == hostOS && slices.Contains(p.Architectures, hostArch)
}

type macArchitecture struct{ goArch, swiftArch, binary string }

func macArchitectures(architectures []string) ([]macArchitecture, error) {
	if len(architectures) < 1 || len(architectures) > 2 || (len(architectures) == 2 && architectures[0] == architectures[1]) {
		return nil, errors.New("a macOS package must contain one architecture or both unique architectures")
	}
	result := []macArchitecture{}
	for _, architecture := range architectures {
		switch architecture {
		case "arm64":
			result = append(result, macArchitecture{"arm64", "arm64", "tokenx-arm64"})
		case "amd64":
			result = append(result, macArchitecture{"amd64", "x86_64", "tokenx-x64"})
		default:
			return nil, fmt.Errorf("unsupported macOS architecture: %s", architecture)
		}
	}
	return result, nil
}

var releaseFiles = []string{windowsExecutable, windowsZIP, macArmZIP, macIntelZIP, legacyUniversalZIP}

func buildDateStamp(created time.Time) string {
	return created.In(time.FixedZone("Asia/Shanghai", 8*60*60)).Format("2006-01-02")
}

func nativeLinkerFlags(version, date string, windows bool) string {
	flags := []string{"-s", "-w", "-X", "main.Version=" + version, "-X", "main.BuildDate=" + date}
	if windows {
		flags = append(flags, "-H=windowsgui")
	}
	return strings.Join(flags, " ")
}

func unpackedSize(root string) (int64, error) {
	var size int64
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("non-regular file in finished app: %s", path)
		}
		info, err := entry.Info()
		if err == nil {
			size += info.Size()
		}
		return err
	})
	return size, err
}
