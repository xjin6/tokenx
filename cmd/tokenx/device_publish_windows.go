package main

import "syscall"

// MoveFileW is same-volume and never replaces an existing cache entry. Unlike
// a hard link, it also works on local Windows volumes without hard-link support.
func publishDeviceHelper(source, destination string) error {
	from, err := syscall.UTF16PtrFromString(source)
	if err != nil {
		return err
	}
	to, err := syscall.UTF16PtrFromString(destination)
	if err != nil {
		return err
	}
	return syscall.MoveFile(from, to)
}
