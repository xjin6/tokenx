package main

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// TokenX's signed-update contract deliberately rejects archive content outside
// TokenX.app. Write the regular bundle tree directly: ditto --sequesterRsrc can
// add __MACOSX/AppleDouble metadata and make an otherwise valid update unusable.
func archiveMac(app, destination string) error {
	if filepath.Base(app) != "TokenX.app" {
		return errors.New("unexpected app bundle name")
	}
	file, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	archive := zip.NewWriter(file)
	err = filepath.WalkDir(app, func(filename string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		info, e := entry.Info()
		if e != nil {
			return e
		}
		if !info.Mode().IsRegular() && !info.IsDir() {
			return fmt.Errorf("non-regular bundle entry: %s", filename)
		}
		rel, e := filepath.Rel(filepath.Dir(app), filename)
		if e != nil {
			return e
		}
		header, e := zip.FileInfoHeader(info)
		if e != nil {
			return e
		}
		header.Name = filepath.ToSlash(rel)
		// Windows file modes cannot express executable bits. The bundle's
		// executable directories have a fixed contract on both build hosts.
		mode := os.FileMode(0644)
		if info.IsDir() || header.Name == "TokenX.app/Contents/Helpers/tokenx-pdf" || strings.Contains(header.Name, "/MacOS/") || strings.Contains(header.Name, "/Resources/bin/") {
			mode = 0755
		}
		if info.IsDir() {
			mode |= os.ModeDir
		}
		header.SetMode(mode)
		if info.IsDir() {
			header.Name += "/"
			header.Method = zip.Store
		} else {
			header.Method = zip.Deflate
		}
		writer, e := archive.CreateHeader(header)
		if e != nil {
			return e
		}
		if info.IsDir() {
			return nil
		}
		input, e := os.Open(filename)
		if e != nil {
			return e
		}
		_, e = io.Copy(writer, input)
		return errors.Join(e, input.Close())
	})
	return errors.Join(err, archive.Close(), file.Close())
}
