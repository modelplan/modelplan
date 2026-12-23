// SPDX-License-Identifier: MIT
package history

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// cycles.json of a newer schema reads as empty, and a reading is never written over it.
func TestNewerSchemaCyclesAreNotOverwritten(t *testing.T) {
	cache := t.TempDir()
	os.MkdirAll(cache+"/observed", 0o700)
	newer := []byte(`{"schemaVersion":2,"cycles":[],"future":true}` + "\n")
	os.WriteFile(Path(cache), newer, 0o600)
	if !Load(cache).Newer {
		t.Fatal("a newer schema was not recognised")
	}
	reset := now.Add(72 * time.Hour)
	for i, used := range []float64{10, 20} {
		at := now.Add(time.Duration(i) * time.Minute)
		if err := Observe(cache, reading("codex", "gpt", "high", "", used, at, reset), at); err != nil {
			t.Fatal(err)
		}
	}
	if got, _ := os.ReadFile(Path(cache)); string(got) != string(newer) {
		t.Fatalf("overwritten: %s", got)
	}
}

// A recording must preserve any existing ledger it cannot interpret.
func TestObservePreservesUnusableCycleLedger(t *testing.T) {
	for _, tc := range []struct {
		name string
		data string
		mode os.FileMode
	}{
		{"unreadable", `{"schemaVersion":1,"cycles":[]}`, 0},
		{"schema-2", `{"schemaVersion":2,"cycles":[{"source":"codex"}]}`, 0600},
		{"schema-0", `{"schemaVersion":0,"cycles":[]}`, 0600},
		{"malformed", `{"schemaVersion":1,"cycles":[`, 0600},
		{"oversized", `{"schemaVersion":1,"cycles":[]}` + strings.Repeat(" ", 1<<20), 0600},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := t.TempDir()
			path := Path(cache)
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(tc.data), tc.mode); err != nil {
				t.Fatal(err)
			}
			if tc.mode == 0 {
				if _, err := os.ReadFile(path); err == nil {
					t.Skip("process can read files with mode 000")
				} else if !os.IsPermission(err) {
					t.Fatal(err)
				}
			}
			t.Setenv("MODELPLAN_HISTORY", "")
			err := Observe(cache, reading("codex", "synthetic", "", "", 20, now, now.Add(time.Hour)), now)
			if tc.name != "schema-2" && err == nil {
				t.Error("unusable ledger was not reported to the writer")
			}
			if err := os.Chmod(path, 0600); err != nil {
				t.Fatal(err)
			}
			b, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(b, []byte(tc.data)) {
				t.Fatalf("Observe replaced or changed cycles.json (read error: %v)", err)
			}
		})
	}
}
