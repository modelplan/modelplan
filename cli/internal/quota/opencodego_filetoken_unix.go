// SPDX-License-Identifier: MIT
//go:build !windows

package quota

import "syscall"

// fileIdentity: device and inode of a stat result, "" when unknown.
func fileIdentity(sys any) string {
	if st, ok := sys.(*syscall.Stat_t); ok {
		return uitoa(uint64(st.Dev)) + ":" + uitoa(uint64(st.Ino))
	}
	return ""
}
