package communications

import (
	"os/exec"
	"syscall"
)

func detach(cmd *exec.Cmd)      { cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }
func hide(cmd *exec.Cmd)        {}
func processAlive(pid int) bool { return syscall.Kill(pid, 0) == nil }
func launchInstalled(path string, environment map[string]string) error {
	args := []string{"-n"}
	for key, value := range environment {
		args = append(args, "--env", key+"="+value)
	}
	args = append(args, path)
	return exec.Command("/usr/bin/open", args...).Run()
}
