// SPDX-License-Identifier: MIT
package consent

import (
	"errors"
	"os"
	"path/filepath"
	"time"
)

// TryReaderCacheLock acquires a nonblocking kernel lock on an observed cache.
// Production callers hold ReaderLock, which also serializes writers from older
// releases that used exclusive-create markers. The .flock inode stays in place
// so closing the descriptor (including on process death) releases ownership.
func TryReaderCacheLock(cache, name string) (func(), error) {
	if err := writable(); err != nil {
		return nil, err
	}
	dir := filepath.Join(cache, "observed")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	unlock, err := lockFileOS(filepath.Join(dir, name+".flock"))
	if err != nil {
		return nil, err
	}
	// Keep a grace period for fresh legacy markers. With ReaderLock held, an
	// aged marker cannot be held by a legacy writer. Leave its inode alone.
	const legacyGrace = 10 * time.Second
	info, err := os.Lstat(filepath.Join(dir, name+".lock"))
	if errors.Is(err, os.ErrNotExist) || err == nil && info.Mode().IsRegular() && time.Since(info.ModTime()) > legacyGrace {
		return unlock, nil
	}
	unlock()
	if err != nil {
		return nil, err
	}
	return nil, ErrBusy
}
