// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #1981, #1418 B18: an empty marker left by an interrupted older build never blocks Forget.
func TestForgetCompletesWithAbandonedLockMarkers(t *testing.T) {
	for _, name := range []string{"native.lock", "codexbar.lock", "codex-account.lock", "cycles.lock", "pace.lock"} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			observed := filepath.Join(cache, "observed")
			if err := os.MkdirAll(observed, 0700); err != nil {
				t.Fatal(err)
			}
			marker := filepath.Join(observed, name)
			if err := os.WriteFile(marker, nil, 0600); err != nil {
				t.Fatal(err)
			}
			old := time.Now().Add(-24 * time.Hour)
			if err := os.Chtimes(marker, old, old); err != nil {
				t.Fatal(err)
			}
			capture := filepath.Join(observed, "codex-account.json")
			if err := os.WriteFile(capture, []byte(`{"schemaVersion":1}`), 0600); err != nil {
				t.Fatal(err)
			}
			var err error
			if name == "codex-account.lock" {
				err = EraseScope(Paths{Cache: cache}, consent.ScopeCodexRuntimeUsage, true)
			} else {
				err = ForgetTool(Paths{Cache: cache}, "codex")
			}
			if err != nil {
				t.Fatal("abandoned marker blocked Forget", err)
			}
			if _, err := os.Stat(capture); !os.IsNotExist(err) {
				t.Fatal("forgotten capture was left on disk", err)
			}
		})
	}
}
