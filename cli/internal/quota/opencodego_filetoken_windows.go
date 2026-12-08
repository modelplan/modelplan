// SPDX-License-Identifier: MIT
//go:build windows

package quota

// fileIdentity: no device or inode on Windows; size and mtime still form the token.
func fileIdentity(any) string { return "" }
