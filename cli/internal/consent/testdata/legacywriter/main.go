// SPDX-License-Identifier: MIT
// A pre-reader-fence writer: it creates an empty O_EXCL marker, closes its
// file descriptor, and can be killed while the marker remains on disk.
package main

import (
	"fmt"
	"io"
	"os"
	"time"
)

func main() {
	marker := os.Args[1]
	f, err := os.OpenFile(marker, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		panic(err)
	}
	if err := f.Close(); err != nil {
		panic(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(marker, old, old); err != nil {
		panic(err)
	}
	fmt.Println("locked")
	_, _ = io.Copy(io.Discard, os.Stdin)
}
