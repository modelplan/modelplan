//go:build darwin

// SPDX-License-Identifier: MIT
package detect

import "golang.org/x/sys/unix"

// cloneRegular makes dst an APFS clone of src: one step whatever the size, so OpenCode's database, which grows with
// every message, is neither copied in full nor changed halfway through. false when the volume cannot clone (another
// file system, another volume); nothing is left at dst then and the caller copies.
func cloneRegular(src, dst string) bool {
	return unix.Clonefile(src, dst, unix.CLONE_NOFOLLOW|unix.CLONE_NOOWNERCOPY) == nil
}
