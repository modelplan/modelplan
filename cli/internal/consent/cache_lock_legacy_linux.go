// SPDX-License-Identifier: MIT
package consent

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// /proc/PID/exe refers to the running executable even after an upgrade has
// renamed or replaced the installed binary. Inspect the effective/real user
// rather than trusting a process name or argv. An inaccessible possible
// writer makes the census inconclusive.
func legacyWritersQuiescent() bool {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return false
	}
	uid := strconv.Itoa(os.Getuid())
	self, err := os.Stat("/proc/self/exe")
	if err != nil {
		return false
	}
	deadline := time.Now().Add(2 * time.Second)
	for _, entry := range entries {
		if time.Now().After(deadline) {
			return false
		}
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid == os.Getpid() {
			continue
		}
		proc := filepath.Join("/proc", entry.Name())
		status, err := os.ReadFile(filepath.Join(proc, "status"))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return false
		}
		var user, state []string
		for _, line := range strings.Split(string(status), "\n") {
			if strings.HasPrefix(line, "Uid:") {
				user = strings.Fields(line)
			}
			if strings.HasPrefix(line, "State:") {
				state = strings.Fields(line)
			}
		}
		if len(user) != 5 || len(state) < 2 {
			return false
		}
		if state[1] == "Z" || (user[1] != uid && user[2] != uid && user[3] != uid && user[4] != uid) {
			continue
		}
		image := filepath.Join(proc, "exe")
		// Another invocation of this exact running image uses the same
		// stable kernel lock protocol and cannot own a standalone marker.
		if info, err := os.Stat(image); err == nil && os.SameFile(self, info) {
			continue
		}
		if !legacyExecutableClear(image) {
			// A process that exited during inspection can no longer write.
			if !errors.Is(unix.Kill(pid, 0), unix.ESRCH) {
				return false
			}
		}
	}
	return true
}

func refreshLegacyMarker(f *os.File, now time.Time) bool {
	stamp := unix.NsecToTimeval(now.UnixNano())
	return unix.Futimes(int(f.Fd()), []unix.Timeval{stamp, stamp}) == nil
}
