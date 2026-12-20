// SPDX-License-Identifier: MIT
package testenv

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// SetToolFixture writes a synthetic tool control under the isolated HOME.
// Shell fixtures source the file themselves after the engine launches them.
func SetToolFixture(t *testing.T, key, value string) {
	t.Helper()
	path := filepath.Join(os.Getenv("HOME"), ".modelplan-test-tool-env")
	old, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	line := "export " + key + "='" + strings.ReplaceAll(value, "'", "'\\''") + "'\n"
	if err := os.WriteFile(path, append(old, line...), 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if len(old) == 0 {
			_ = os.Remove(path)
		} else if err := os.WriteFile(path, old, 0600); err != nil {
			t.Error(err)
		}
	})
}
