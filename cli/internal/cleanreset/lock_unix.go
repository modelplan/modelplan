//go:build darwin || linux

// SPDX-License-Identifier: MIT
package cleanreset

import (
	"errors"
	"os"
	"syscall"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// lockFile takes the kernel lock that ModelPlan's own writers take on path (consent/lock_unix.go).
// The file is the open lock file, for clearMark.
func lockFile(path string) (*os.File, func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, nil, consent.ErrBusy
		}
		return nil, nil, err
	}
	return f, func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN); _ = f.Close() }, nil
}
