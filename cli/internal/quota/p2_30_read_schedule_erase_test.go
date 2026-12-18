// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Invariant (macrevb-1871-5): the read schedule's failure record is derived from reads made under a
// tool's grants, so every withdrawal of a non-local scope erases it, with or without an engine and
// with or without any other cache, and reports success only when the file is gone.
func TestEveryWithdrawalErasesTheReadScheduleRecord(t *testing.T) {
	for _, definition := range consent.Definitions() {
		if definition.Class == consent.Local {
			continue
		}
		for _, forget := range []bool{false, true} {
			name := definition.ID + map[bool]string{false: "/deny", true: "/forget"}[forget]
			t.Run(name, func(t *testing.T) {
				t.Setenv("HOME", t.TempDir())
				cache := t.TempDir()
				path := ReadSchedulePath(cache, definition.Tool)
				if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("{\"streak\":1,\"withheld\":true}\n"), 0600); err != nil {
					t.Fatal(err)
				}
				other := ReadSchedulePath(cache, "no-such-tool-kept")
				if err := os.WriteFile(other, []byte("{}"), 0600); err != nil {
					t.Fatal(err)
				}
				if err := EraseScope(Paths{Cache: cache}, definition.ID, forget); err != nil {
					t.Fatal(err)
				}
				if _, err := os.Stat(path); !os.IsNotExist(err) {
					t.Fatalf("record survived a withdrawal that reported success: %v", err)
				}
				if _, err := os.Stat(other); err != nil {
					t.Fatalf("another tool's record was touched: %v", err)
				}
			})
		}
	}
}

func TestDisconnectErasesTheReadScheduleRecordWithoutAnObservedCache(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	cache := t.TempDir()
	path := ReadSchedulePath(cache, "kimi")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{\"streak\":2}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := ForgetTool(Paths{Cache: cache}, "kimi"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("record survived a disconnect: %v", err)
	}
}

func TestAResetOfTheConsentStoreErasesEveryReadScheduleRecord(t *testing.T) {
	cache := t.TempDir()
	for _, tool := range []string{"kimi", "claude"} {
		path := ReadSchedulePath(cache, tool)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("{\"streak\":2}\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := EraseAllReadSchedules(cache); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(cache, "read-schedule")); !os.IsNotExist(err) {
		t.Fatalf("records survived: %v", err)
	}
	if err := EraseAllReadSchedules(cache); err != nil {
		t.Fatal(err) // nothing to erase is not a failure
	}
}
