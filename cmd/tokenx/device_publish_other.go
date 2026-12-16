//go:build !windows

package main

import "os"

// The portable fixture exercises the same exclusive publication policy.
func publishDeviceHelper(source, destination string) error {
	return os.Link(source, destination)
}
