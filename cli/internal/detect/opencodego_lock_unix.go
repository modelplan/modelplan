//go:build darwin || linux

// SPDX-License-Identifier: MIT
package detect

import (
	"os"
	"syscall"
)

// lockOpenCodeCopyOwner takes the owner lock of a private copy directory without waiting. create makes a new lock
// file (the owner); otherwise an existing one is opened (the cleanup). held is false, with no error, when another
// open file holds the lock, that is, its owner process is still alive.
func lockOpenCodeCopyOwner(path string, create bool) (release func(), held bool, err error) {
	flags := os.O_RDWR
	if create {
		flags |= os.O_CREATE | os.O_EXCL
	}
	f, err := os.OpenFile(path, flags|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, false, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if err == syscall.EWOULDBLOCK {
			return nil, false, nil
		}
		return nil, false, err
	}
	return func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN); _ = f.Close() }, true, nil
}
