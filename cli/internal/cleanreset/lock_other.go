//go:build !darwin && !linux && !windows

// SPDX-License-Identifier: MIT
package cleanreset

import "errors"

func lockFile(string) (func(), error) {
	return nil, errors.New("a reset is unsupported on this platform")
}
