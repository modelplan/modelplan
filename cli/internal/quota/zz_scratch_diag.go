// SPDX-License-Identifier: MIT

package quota

import (
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// Diag is scratch diagnostics for the ZCode journey. Never merge.
func Diag(format string, args ...any) {
	if os.Getenv("MODELPLAN_TEST_READER_JOURNEY") != "zcode-signin" {
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	f, err := os.OpenFile(filepath.Join(home, "diag.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return
	}
	defer f.Close()
	command := ""
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	fmt.Fprintf(f, "%s pid=%d %s %s\n", time.Now().UTC().Format("15:04:05.000000"), os.Getpid(), command, fmt.Sprintf(format, args...))
}
