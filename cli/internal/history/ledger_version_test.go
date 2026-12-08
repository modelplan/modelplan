// SPDX-License-Identifier: MIT
package history

import (
	"os"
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
