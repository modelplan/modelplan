// SPDX-License-Identifier: MIT
package consent

import (
	"os"
	"path/filepath"
)

// TryCacheLock takes an advisory lock beside path, on an inode that is never removed. The kernel
// drops it when the holder exits, so an interrupted holder leaves nothing to recover. A file at
// path itself, such as an older build's marker, neither holds nor blocks the lock.
func TryCacheLock(path string) (func(), bool) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, false
	}
	if err := writable(); err != nil {
		return nil, false
	}
	lock := path + ".flock"
	unlock, err := lockFileOS(lock, true)
	if err != nil {
		return nil, false
	}
	if info, err := os.Lstat(lock); err != nil || !info.Mode().IsRegular() {
		unlock()
		return nil, false
	}
	return unlock, true
}
