// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// cbNow is the fixed clock these fixtures were written against.
var cbNow = time.Date(2026, 10, 16, 10, 0, 0, 0, time.UTC)

func writeProgram(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
}

func TestCleanDropsPathsAddressesAndTokens(t *testing.T) {
	isolateHome(t)
	got := clean("open /Users/jane/Library/x and /home/bob/.config failed for jane@corp.io with abcd0123efgh4567ijkl8901mnop2345", "/Users/jane")
	if strings.Contains(got, "jane") || strings.Contains(got, "bob") || strings.Contains(got, "abcd0123") {
		t.Fatalf("clean = %q", got)
	}
}
