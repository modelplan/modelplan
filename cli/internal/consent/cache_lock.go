// SPDX-License-Identifier: MIT
package consent

import (
	"errors"
	"os"
	"path/filepath"
	"time"
)

// TryCacheLock takes an advisory lock on a stable inode. Publish a hard link
// at the old exclusive-create path so older writers still see contention.
// A marker left by a killed holder can be reused only if it names our inode;
// a standalone legacy marker requires a separate legacy-writer quiescence check.
func TryCacheLock(marker string) (func(), bool) {
	if err := os.MkdirAll(filepath.Dir(marker), 0700); err != nil {
		return nil, false
	}
	if err := writable(); err != nil {
		return nil, false
	}
	path := marker + ".flock"
	unlock, err := lockFileOS(path, true)
	if err != nil {
		return nil, false
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		unlock()
		return nil, false
	}
	sameInode := func() bool {
		current, err := os.Lstat(marker)
		return err == nil && os.SameFile(info, current)
	}

	// Older writers use the marker's age. Start each acquisition with a
	// fresh timestamp, including when we inherit a marker after a crash.
	now := time.Now()
	if err := os.Chtimes(path, now, now); err != nil {
		unlock()
		return nil, false
	}
	if err := os.Link(path, marker); err != nil {
		if !errors.Is(err, os.ErrExist) {
			unlock()
			return nil, false
		}
		if !sameInode() {
			if !recoverLegacyMarker(marker) {
				unlock()
				return nil, false
			}
			now = time.Now()
			if os.Chtimes(path, now, now) != nil || os.Link(path, marker) != nil {
				unlock()
				return nil, false
			}
		}
	}
	return func() {
		if sameInode() {
			_ = os.Remove(marker)
		}
		unlock()
	}, true
}
