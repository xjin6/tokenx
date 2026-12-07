package bridge

import (
	"os"
	"syscall"
)

func diagnosticsNoFollowFlag() int { return 0 }

// Go's Windows FileInfo has no link-count member. Symlinks/reparse redirects are
// rejected with Lstat and an open-handle SameFile check before writing.
func diagnosticsSingleLink(info os.FileInfo) bool { return info.Mode().IsRegular() }
func diagnosticsFileSingleLink(f *os.File) bool {
	var info syscall.ByHandleFileInformation
	return syscall.GetFileInformationByHandle(syscall.Handle(f.Fd()), &info) == nil && info.NumberOfLinks == 1
}
