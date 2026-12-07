//go:build !windows

package license

import "os/exec"

func configureCommand(c *exec.Cmd) {}
