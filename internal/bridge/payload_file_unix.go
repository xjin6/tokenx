//go:build !windows

package bridge

import (
	"os"
	"syscall"
)

func diagnosticsNoFollowFlag() int { return syscall.O_NOFOLLOW }
func diagnosticsSingleLink(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Nlink == 1
}
func diagnosticsFileSingleLink(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && diagnosticsSingleLink(info)
}
