//go:build windows

// SPDX-License-Identifier: MIT
package cleanreset

import (
	"errors"
	"os"

	"golang.org/x/sys/windows"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// lockFile takes the lock that ModelPlan's own writers take on path (consent/lock_windows.go).
// The file is the open lock file, for clearMark.
func lockFile(path string) (*os.File, func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, nil, err
	}
	var overlapped windows.Overlapped
	if err := windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped); err != nil {
		f.Close()
		if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, nil, consent.ErrBusy
		}
		return nil, nil, err
	}
	return f, func() { _ = windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, &overlapped); _ = f.Close() }, nil
}
