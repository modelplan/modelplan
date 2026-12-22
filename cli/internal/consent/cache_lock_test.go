//go:build darwin || linux || windows

// SPDX-License-Identifier: MIT
package consent

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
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

func TestLegacyMarkerNeedsQuiescenceAndKeepsExclusiveCreate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("legacy process-image proof unavailable on Windows")
	}
	dir := t.TempDir()
	// Recovery refuses a group-writable directory, which t.TempDir is under umask 0002.
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(dir, "pace.lock")
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(marker, old, old); err != nil {
		t.Fatal(err)
	}
	original, err := os.Stat(marker)
	if err != nil {
		t.Fatal(err)
	}
	quiescent := false
	SetLegacyCacheQuiescenceForTest(t, func() bool { return quiescent })
	if unlock, ok := TryCacheLock(marker); ok {
		unlock()
		t.Fatal("took over an unproven legacy owner")
	}
	after, err := os.Stat(marker)
	if err != nil || !os.SameFile(original, after) || !original.ModTime().Equal(after.ModTime()) {
		t.Fatal("unproven marker changed", err)
	}
	quiescent = true
	unlock, ok := TryCacheLock(marker)
	if !ok {
		t.Fatal("abandoned marker was not recovered")
	}
	defer unlock()
	if file, err := os.OpenFile(marker, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600); !errors.Is(err, os.ErrExist) {
		if file != nil {
			file.Close()
		}
		t.Fatalf("old writer did not see exclusive-create marker: %v", err)
	}
	if other, ok := TryCacheLock(marker); ok {
		other()
		t.Fatal("live kernel owner lost its lock")
	}
}
