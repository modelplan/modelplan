// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/speed"
)

// A try-lock cleanup lost every retry to a short-lived holder (the engine's own activity observer or a
// history writer). The erase must wait a bounded time for the holder instead of failing at once.
func TestCleanupLocksWaitForShortHolder(t *testing.T) {
	names := []string{"native.lock", "codexbar.lock", "cycles.lock", "pace.lock"}
	t.Run("lock file", func(t *testing.T) {
		cache := t.TempDir()
		observed := filepath.Join(cache, "observed")
		if err := os.MkdirAll(observed, 0o700); err != nil {
			t.Fatal(err)
		}
		held := filepath.Join(observed, "cycles.lock")
		if err := os.WriteFile(held, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		time.AfterFunc(200*time.Millisecond, func() { os.Remove(held) })
		release, ok := acquireCleanupLocks(cache, observed, names, 5*time.Second)
		if !ok {
			t.Fatal("erase gave up on a lock file released after 200 ms")
		}
		release()
		for _, n := range names {
			if _, err := os.Stat(filepath.Join(observed, n)); !os.IsNotExist(err) {
				t.Fatal("lock file left behind", n)
			}
		}
	})
	t.Run("ledger lock", func(t *testing.T) {
		cache := t.TempDir()
		observed := filepath.Join(cache, "observed")
		if err := os.MkdirAll(observed, 0o700); err != nil {
			t.Fatal(err)
		}
		unlock, ok := speed.LockLedgersForCleanup(cache)
		if !ok {
			t.Fatal("setup lock")
		}
		time.AfterFunc(200*time.Millisecond, unlock)
		release, ok := acquireCleanupLocks(cache, observed, names, 5*time.Second)
		if !ok {
			t.Fatal("erase gave up on a ledger lock released after 200 ms")
		}
		release()
	})
	t.Run("bounded", func(t *testing.T) {
		cache := t.TempDir()
		observed := filepath.Join(cache, "observed")
		if err := os.MkdirAll(observed, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(observed, "pace.lock"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if _, ok := acquireCleanupLocks(cache, observed, names, 100*time.Millisecond); ok {
			t.Fatal("a lock held for good must still fail the erase")
		}
		for _, n := range names[:3] {
			if _, err := os.Stat(filepath.Join(observed, n)); !os.IsNotExist(err) {
				t.Fatal("partial locks kept while waiting", n)
			}
		}
	})
}
