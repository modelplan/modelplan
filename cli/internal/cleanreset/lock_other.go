//go:build !darwin && !linux && !windows

// SPDX-License-Identifier: MIT
package cleanreset

import (
	"errors"
	"os"
)

func lockFile(string) (*os.File, func(), error) {
	return nil, nil, errors.New("a reset is unsupported on this platform")
}
