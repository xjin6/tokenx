// check-native-archives validates finished archives with the exact native
// updater policy without launching an app or accessing any live user state.
package main

import (
	"fmt"
	"os"

	"github.com/xjin6/tokenx/internal/communications"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: go run ./scripts/check-native-archives PATH.zip ...")
		os.Exit(1)
	}
	for _, file := range os.Args[1:] {
		if err := communications.InspectMacZip(file); err != nil {
			fmt.Fprintln(os.Stderr, file, err)
			os.Exit(1)
		}
		fmt.Println("Native updater archive accepted:", file)
	}
}
