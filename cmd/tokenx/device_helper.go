package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"

	"github.com/xjin6/tokenx/assets"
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
	return resolveBundledHelper(base, assets.DeviceHelper)
}

// Keep the content-addressed cache separate from the device identity. Only a
// missing file may be materialized. Do not overwrite a changed or blocked one.
func resolveBundledHelper(base string, embedded []byte) (string, error) {
	if !filepath.IsAbs(base) || len(embedded) == 0 {
		return "", os.ErrPermission
	}
	sum := sha256.Sum256(embedded)
	digest := hex.EncodeToString(sum[:])
	directory := base
	for _, child := range []string{"", "TokenX", "native-device", digest} {
		directory = filepath.Join(directory, child)
		info, err := os.Lstat(directory)
		if errors.Is(err, os.ErrNotExist) && child != "" {
			if err = os.Mkdir(directory, 0700); err != nil && !errors.Is(err, os.ErrExist) {
				return "", err
			}
			info, err = os.Lstat(directory)
		}
		if err != nil {
			return "", err
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return "", os.ErrPermission
		}
	}
	filename := filepath.Join(directory, "tokenx-device-key.exe")
	verify := func() error {
		info, err := os.Lstat(filename)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Size() != int64(len(embedded)) {
			return os.ErrPermission
		}
		file, err := os.Open(filename)
		if err != nil {
			return err
		}
		defer file.Close()
		current, err := file.Stat()
		if err != nil {
			return err
		}
		if !os.SameFile(info, current) {
			return os.ErrPermission
		}
		raw, err := io.ReadAll(io.LimitReader(file, int64(len(embedded))+1))
		if err != nil {
			return err
		}
		if sha256.Sum256(raw) != sum {
			return os.ErrPermission
		}
		return nil
	}
	if err := verify(); err == nil {
		return filename, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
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
	if _, e = file.Write(embedded); e != nil {
		file.Close()
		return "", e
	}
	if e = file.Close(); e != nil {
		return "", e
	}
	// Create exclusively even if two TokenX processes prepare the same path.
	if e = publishDeviceHelper(name, filename); e != nil && !errors.Is(e, os.ErrExist) {
		return "", e
	}
	if e = verify(); e != nil {
		return "", e
	}
	return filename, nil
}
