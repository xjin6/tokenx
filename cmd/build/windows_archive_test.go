package main

import (
	"archive/zip"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWindowsArchiveContainsOnlyExecutable(t *testing.T) {
	root := t.TempDir()
	binary := filepath.Join(root, windowsExecutable)
	payload := []byte("synthetic PE fixture")
	if err := os.WriteFile(binary, payload, 0700); err != nil {
		t.Fatal(err)
	}
	archivePath := filepath.Join(root, windowsZIP)
	if err := createWindowsArchive(binary, archivePath); err != nil {
		t.Fatal(err)
	}
	archive, err := zip.OpenReader(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	defer archive.Close()
	if len(archive.File) != 1 || archive.File[0].Name != windowsExecutable || archive.File[0].Method != zip.Deflate {
		t.Fatal("unexpected Windows ZIP contents", archive.File)
	}
	reader, err := archive.File[0].Open()
	if err != nil {
		t.Fatal(err)
	}
	actual, err := io.ReadAll(reader)
	closeErr := reader.Close()
	if err != nil || closeErr != nil || string(actual) != string(payload) {
		t.Fatal("Windows executable changed in ZIP", err, closeErr)
	}
	plan, err := planRelease("windows", "amd64")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GITHUB_ACTIONS", "true")
	t.Setenv("GITHUB_SHA", "fixture-commit")
	t.Setenv("GITHUB_RUN_ID", "419")
	if err := recordBuild(root, root, plan, "3.2.5", 0, map[string]string{"internal/app.go": "fixture"}, time.Now(), false); err != nil {
		t.Fatal(err)
	}
	jsonData, err := os.ReadFile(filepath.Join(root, "output", plan.provenanceName()))
	if err != nil {
		t.Fatal(err)
	}
	var metadata struct {
		File, SHA256, Commit, WorkflowRun, SourceDigest string
		Archive                                         struct{ File, SHA256 string }
	}
	if err := json.Unmarshal(jsonData, &metadata); err != nil {
		t.Fatal(err)
	}
	binarySHA, err := checksum(binary)
	if err != nil {
		t.Fatal(err)
	}
	zipSHA, err := checksum(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	if metadata.File != windowsExecutable || metadata.SHA256 != binarySHA ||
		metadata.Archive.File != windowsZIP || metadata.Archive.SHA256 != zipSHA ||
		metadata.Commit != "fixture-commit" || metadata.WorkflowRun != "419" || len(metadata.SourceDigest) != 64 {
		t.Fatal("failed to record both Windows artifacts and source identity", metadata)
	}
}
