package communications

import (
	"errors"
	"os"
	"os/exec"
	"strings"
	"syscall"
)

func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000008 | 0x00000200, HideWindow: true}
}
func hide(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
func processAlive(pid int) bool {
	h, e := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if e != nil {
		return false
	}
	defer syscall.CloseHandle(h)
	s, e := syscall.WaitForSingleObject(h, 0)
	return e == nil && s == syscall.WAIT_TIMEOUT
}
func launchInstalled(path string, environment map[string]string) error {
	cmd := exec.Command(path)
	for _, entry := range os.Environ() {
		if !strings.HasPrefix(entry, "TOKENX_UPDATE_ACK_") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	for key, value := range environment {
		cmd.Env = append(cmd.Env, key+"="+value)
	}
	detach(cmd)
	if e := cmd.Start(); e != nil {
		return e
	}
	h, err := syscall.OpenProcess(syscall.SYNCHRONIZE|syscall.PROCESS_QUERY_INFORMATION, false, uint32(cmd.Process.Pid))
	if err == nil {
		defer syscall.CloseHandle(h)
		if state, e := syscall.WaitForSingleObject(h, 2000); e == nil && state == syscall.WAIT_OBJECT_0 {
			var code uint32
			if syscall.GetExitCodeProcess(h, &code) == nil && code != 0 {
				_ = cmd.Process.Release()
				return errors.New("update_start_failed")
			}
		}
	}
	return cmd.Process.Release()
}
