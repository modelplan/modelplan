//go:build darwin || linux || windows

// SPDX-License-Identifier: MIT
package consent

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCacheLockExcludesAndIgnoresAbandonedMarkers(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "cache.lock")
	// An empty file left at the old marker path, whatever its age, holds nothing.
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	unlock, ok := TryCacheLock(marker)
	if !ok {
		t.Fatal("an abandoned marker blocked the cache lock")
	}
	if second, ok := TryCacheLock(marker); ok {
		second()
		t.Fatal("another cache writer acquired a held lock")
	}
	unlock()
	next, ok := TryCacheLock(marker)
	if !ok {
		t.Fatal("released lock remained busy")
	}
	next()
	if data, err := os.ReadFile(marker); err != nil || len(data) != 0 {
		t.Fatal("the lock touched the old marker", err)
	}
}
