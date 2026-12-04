// SPDX-License-Identifier: MIT
//go:build darwin || linux

package quota

import (
	"os"
	"syscall"
)

func fileInode(st os.FileInfo) uint64 {
	if sys, ok := st.Sys().(*syscall.Stat_t); ok {
		return uint64(sys.Ino)
	}
	return 0
}
