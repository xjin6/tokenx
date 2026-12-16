package license

import (
	"errors"
	"os/exec"
	"syscall"
)

func configureCommand(c *exec.Cmd) {
	// HideWindow alone can still create a transient console on Windows 10.
	// Keep the redirected standard handles, with no console host to paint.
	const createNoWindow = 0x08000000
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}

func platformHelperError(err error) error {
	var code syscall.Errno
	if errors.As(err, &code) {
		switch code {
		case 32, 33, 170: // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_BUSY
			return Error("device_store_busy")
		case 5, 225, 226, 577, 740, 1260: // policy, access or signature denial
			return Error("device_helper_blocked")
		}
	}
	return Error("device_helper_failed")
}
