package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestDeviceHelperSurvivesCacheEvictionWithoutReplacingExistingContent(t *testing.T) {
	base := t.TempDir()
	embedded := []byte("disposable-helper-fixture")
	helper, err := resolveBundledHelper(base, embedded)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(helper); err != nil {
		t.Fatal(err)
	}
	var wait sync.WaitGroup
	for range 8 {
		wait.Go(func() {
			if path, err := resolveBundledHelper(base, embedded); err != nil || path != helper {
				t.Errorf("competing launch: path %q, error %v", path, err)
			}
		})
	}
	wait.Wait()
	contents, err := os.ReadFile(helper)
	if err != nil || !bytes.Equal(contents, embedded) {
		t.Fatal("missing verified cache", err)
	}
	entries, err := os.ReadDir(filepath.Dir(helper))
	if err != nil || len(entries) != 1 {
		t.Fatal("left helper temporaries", entries, err)
	}
	changed := bytes.Repeat([]byte("x"), len(embedded))
	if err := os.WriteFile(helper, changed, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveBundledHelper(base, embedded); !errors.Is(err, os.ErrPermission) {
		t.Fatal("modified executable was accepted", err)
	}
	if got, err := os.ReadFile(helper); err != nil || !bytes.Equal(got, changed) {
		t.Fatal("unowned file was overwritten", err)
	}
}

func TestDeviceHelperRejectsAChangedCacheParentBeforeWriting(t *testing.T) {
	base, outside := t.TempDir(), t.TempDir()
	if err := os.Symlink(outside, filepath.Join(base, "TokenX")); err != nil {
		t.Skip("symlink not supported")
	}
	if _, err := resolveBundledHelper(base, []byte("test")); !errors.Is(err, os.ErrPermission) {
		t.Fatal("linked parent was accepted", err)
	}
	if files, err := os.ReadDir(outside); err != nil || len(files) != 0 {
		t.Fatal("cache directories created through redirected parent", err)
	}
}
