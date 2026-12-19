//go:build !darwin

// SPDX-License-Identifier: MIT
package detect

// cloneRegular: only macOS clones; elsewhere the caller copies.
func cloneRegular(_, _ string) bool { return false }
