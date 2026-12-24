// SPDX-License-Identifier: MIT

// Package resetmark tells a writer that `modelplan reset` cleared the data behind its lock.
//
// A reset holds the lock while it removes the data and keeps the lock file (package cleanreset). A
// writer that read the data before the reset and gets the lock after it would bring the old data back.
// So a reset makes the lock file one byte longer before the removal and again after it, and such a
// writer compares Count before its read with Count under the lock. Nothing else changes the length of a lock file.
package resetmark

import "os"

// Count grows with each reset of the data guarded by the lock file. A missing file is 0, like
// the empty one a writer creates.
func Count(lockFile string) int64 {
	info, err := os.Stat(lockFile)
	if err != nil {
		return 0
	}
	return info.Size()
}
