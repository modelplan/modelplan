//go:build linux || darwin

// SPDX-License-Identifier: MIT
package consent

import (
	"os"
	"path/filepath"
	"syscall"
)

// Process inspection is scoped to the profile's OS user. A shared or
// foreign-owned directory could admit an owner outside that census.
func privateLegacyMarker(marker string, info os.FileInfo) bool {
	dir, err := os.Lstat(filepath.Dir(marker))
	if err != nil || !dir.IsDir() {
		return false
	}
	for _, item := range []os.FileInfo{dir, info} {
		stat, ok := item.Sys().(*syscall.Stat_t)
		if !ok || stat.Uid != uint32(os.Getuid()) || item.Mode().Perm()&0022 != 0 {
			return false
		}
	}
	return os.Getuid() == os.Geteuid()
}
