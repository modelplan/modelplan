//go:build darwin || linux || windows

// SPDX-License-Identifier: MIT
package consent

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestCacheLockReleaseLetsLegacyWriterCreateMarker(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "cache.lock")
	unlock, ok := TryCacheLock(marker)
	if !ok {
		t.Fatal("could not acquire cache lock")
	}
	t.Cleanup(func() {
		if unlock != nil {
			unlock()
		}
	})

	if second, ok := TryCacheLock(marker); ok {
		second()
		t.Fatal("another cache writer acquired a held lock")
	}
	legacy, err := os.OpenFile(marker, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if !errors.Is(err, os.ErrExist) {
		if err == nil {
			legacy.Close()
		}
		t.Fatalf("legacy writer must be blocked while the lock is held: %v", err)
	}

	unlock()
	unlock = nil

	legacy, err = os.OpenFile(marker, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatalf("legacy writer could not create marker after release: %v", err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
}
