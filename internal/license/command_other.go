//go:build !windows

package license

import "os/exec"

func configureCommand(c *exec.Cmd) {}

func platformHelperError(error) error { return Error("device_helper_failed") }
