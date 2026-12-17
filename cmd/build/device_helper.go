package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
)

// Cross builds reuse exactly the helper verified on Windows (CNG TPM identity
// and DPAPI session restore), and reject any mismatch with its reviewed source.
// Windows-native builds compile the same C# helper using the OS .NET compiler.
func prepareWindowsDeviceHelper(workspace string, env []string) error {
	source := filepath.Join(workspace, "native", "windows", "device-key.cs")
	output := filepath.Join(workspace, "assets", "native", "tokenx-device-key.exe")
	if runtime.GOOS == "windows" {
		root := os.Getenv("SystemRoot")
		if root == "" {
			root = `C:\Windows`
		}
		for _, framework := range []string{"Framework64", "Framework"} {
			compiler := filepath.Join(root, "Microsoft.NET", framework, "v4.0.30319", "csc.exe")
			if _, e := os.Stat(compiler); e == nil {
				return run(workspace, env, compiler, "/nologo", "/optimize+", "/target:exe", "/platform:anycpu", "/reference:System.Web.Extensions.dll", "/reference:System.Security.dll", "/out:"+output, source)
			}
		}
		return errors.New(".NET Framework C# compiler unavailable")
	}
	// The embedded helper is the one compiled and self-tested by the
	// Windows job of Actions 49845024831, shipped in TokenX v3.2.5.
	expected := map[string]string{
		source: "5b56586dcb2db0da8a8aaddfb46b06ae3f0f1d0a043bc85515859882798ff8f2",
		output: "575d6dd643d497324faada228722a8a693cf31c6596000eec30b378ceb8a0393",
	}
	for file, want := range expected {
		got, e := checksum(file)
		if e != nil || got != want {
			return fmt.Errorf("Windows device helper source/provenance changed; rebuild and verify on Windows: %s", filepath.Base(file))
		}
	}
	return nil
}
