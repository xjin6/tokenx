package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"github.com/xjin6/tokenx/assets"
	"os"
	"path/filepath"
	"runtime"
)

func isolatedNamespace(home string) string {
	s := sha256.Sum256([]byte(home))
	return "test-native-" + hex.EncodeToString(s[:12])
}
func resolveDeviceHelper(executable string) (string, error) {
	if runtime.GOOS == "darwin" {
		candidate := filepath.Join(filepath.Dir(executable), "tokenx-device-key")
		if s, e := os.Lstat(candidate); e == nil && s.Mode().IsRegular() && s.Mode().Perm()&0111 != 0 {
			return candidate, nil
		}
		candidate = filepath.Join("output", "native", "tokenx-device-key")
		if s, e := os.Lstat(candidate); e == nil && s.Mode().IsRegular() && s.Mode().Perm()&0111 != 0 {
			return filepath.Abs(candidate)
		}
		return "", errors.New("Build the native device helper with npm run build:device before source startup")
	}
	if runtime.GOOS != "windows" || len(assets.DeviceHelper) == 0 {
		return "", errors.New("native device identity is unavailable")
	}
	base, e := os.UserCacheDir()
	if e != nil {
		return "", e
	}
	sum := sha256.Sum256(assets.DeviceHelper)
	digest := hex.EncodeToString(sum[:])
	directory := filepath.Join(base, "TokenX", "native-device", digest)
	if e = os.MkdirAll(directory, 0700); e != nil {
		return "", e
	}
	for p := directory; p != filepath.Dir(base) && p != ""; p = filepath.Dir(p) {
		s, e := os.Lstat(p)
		if e != nil || !s.IsDir() || s.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("unsafe native device helper directory")
		}
		if p == base {
			break
		}
	}
	filename := filepath.Join(directory, "tokenx-device-key.exe")
	if s, e := os.Lstat(filename); e == nil {
		if !s.Mode().IsRegular() {
			return "", errors.New("unsafe native device helper file")
		}
		raw, e := os.ReadFile(filename)
		if e == nil && sha256.Sum256(raw) == sum {
			return filename, nil
		}
		return "", errors.New("native device helper checksum mismatch")
	}
	file, e := os.CreateTemp(directory, "incoming-")
	if e != nil {
		return "", e
	}
	name := file.Name()
	defer os.Remove(name)
	if e = file.Chmod(0700); e != nil {
		file.Close()
		return "", e
	}
	if _, e = file.Write(assets.DeviceHelper); e != nil {
		file.Close()
		return "", e
	}
	if e = file.Close(); e != nil {
		return "", e
	}
	if e = os.Rename(name, filename); e != nil {
		raw, re := os.ReadFile(filename)
		if re != nil || sha256.Sum256(raw) != sum {
			return "", e
		}
	}
	return filename, nil
}
