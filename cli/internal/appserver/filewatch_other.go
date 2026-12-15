//go:build !linux && !darwin

// SPDX-License-Identifier: MIT
package appserver

func newNativeFileWatch() nativeFileWatch { return nil }
