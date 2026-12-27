//go:build !darwin && !linux

package advicestate

import "time"

// Lock: no cross-process lock where the plugins do not run.
func Lock(string, time.Duration) (func(), error) { return func() {}, nil }
