//go:build !darwin && !linux

// SPDX-License-Identifier: MIT
package detect

import "os"

// lockOpenCodeCopyOwner: ModelPlan reads OpenCode's store on macOS and Linux only. Elsewhere the owner file is
// created, and a cleanup never treats a directory as ownerless.
func lockOpenCodeCopyOwner(path string, create bool) (release func(), held bool, err error) {
	if !create {
		return nil, false, nil
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, false, err
	}
	return func() { _ = f.Close() }, true, nil
}
