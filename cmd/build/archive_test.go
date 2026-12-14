package main

import (
	"archive/zip"
	"github.com/xjin6/tokenx/internal/communications"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMacArchiveMatchesExistingSignedUpdateContract(t *testing.T) {
	root := t.TempDir()
	app := filepath.Join(root, "TokenX.app")
	fixture(t, app, map[string]string{"Contents/Info.plist": "plist", "Contents/MacOS/tokenx": "native launcher", "Contents/Resources/bin/tokenx-arm64": "go core", "Contents/Helpers/tokenx-pdf": "pdf renderer", "Contents/_CodeSignature/CodeResources": "signature"})
	if err := os.Chmod(filepath.Join(app, "Contents/MacOS/tokenx"), 0755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "TokenX.zip")
	if err := archiveMac(app, file); err != nil {
		t.Fatal(err)
	}
	if err := communications.InspectMacZip(file); err != nil {
		t.Fatal("updater rejects build output", err)
	}
	z, err := zip.OpenReader(file)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	for _, entry := range z.File {
		if !strings.HasPrefix(entry.Name, "TokenX.app/") {
			t.Fatal("non-bundle metadata", entry.Name)
		}
		if (entry.Name == "TokenX.app/Contents/MacOS/tokenx" || entry.Name == "TokenX.app/Contents/Helpers/tokenx-pdf") && entry.Mode().Perm() != 0755 {
			t.Fatal("lost executable mode")
		}
	}
}
