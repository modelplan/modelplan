// SPDX-License-Identifier: MIT
package consent

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// A process name is insufficient (the executable could have been renamed).
// ps gives the process's executable path; lsof verifies the mapped text
// vnode's device and inode, so a replaced on-disk binary cannot stand in for
// the older image. Missing process or vnode evidence makes recovery unsafe.
func legacyWritersQuiescent() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	ps := exec.CommandContext(ctx, "/bin/ps", "-axo", "pid=,uid=,stat=,comm=")
	output, err := ps.Output()
	if err != nil {
		return false
	}
	processes := map[int]string{}
	uid := strconv.Itoa(os.Getuid())
	for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 {
			return false
		}
		pid, err := strconv.Atoi(fields[0])
		if err != nil {
			return false
		}
		if fields[1] != uid || pid == os.Getpid() || pid == ps.Process.Pid || strings.HasPrefix(fields[2], "Z") {
			continue
		}
		path := strings.Join(fields[3:], " ")
		if !filepath.IsAbs(path) {
			return false
		}
		processes[pid] = path
	}
	if len(processes) == 0 {
		return true
	}
	// lsof's field format preserves path spaces and identifies each mapped vnode.
	pids := make([]string, 0, len(processes))
	for pid := range processes {
		pids = append(pids, strconv.Itoa(pid))
	}
	output, err = exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-a", "-p", strings.Join(pids, ","), "-d", "txt", "-F", "pfnDi").Output()
	if err != nil {
		// A process can exit between the snapshots. A partial lsof result
		// is usable only if every remaining live PID is verified below.
		var exit *exec.ExitError
		if ctx.Err() != nil || !errors.As(err, &exit) {
			return false
		}
	}
	var pid int
	var dev, ino string
	for _, line := range strings.Split(string(output), "\n") {
		if line == "" {
			continue
		}
		switch line[0] {
		case 'p':
			pid, err = strconv.Atoi(line[1:])
			if err != nil {
				return false
			}
		case 'f':
			dev, ino = "", ""
		case 'D':
			dev = line[1:]
		case 'i':
			ino = line[1:]
		case 'n':
			path, pending := processes[pid]
			if !pending || path != line[1:] {
				continue
			}
			info, err := os.Stat(path)
			if err != nil {
				return false
			}
			stat, ok := info.Sys().(*syscall.Stat_t)
			device, devErr := strconv.ParseUint(dev, 0, 64)
			inode, inoErr := strconv.ParseUint(ino, 10, 64)
			if !ok || devErr != nil || inoErr != nil || uint64(stat.Dev) != device || stat.Ino != inode || !legacyExecutableClear(path) {
				return false
			}
			after, err := os.Stat(path)
			if err != nil || !os.SameFile(info, after) {
				return false
			}
			delete(processes, pid)
		}
	}
	for pid := range processes {
		if !errors.Is(unix.Kill(pid, 0), unix.ESRCH) {
			return false
		}
	}
	return ctx.Err() == nil
}

func refreshLegacyMarker(f *os.File, now time.Time) bool {
	stamp := unix.NsecToTimeval(now.UnixNano())
	return unix.Futimes(int(f.Fd()), []unix.Timeval{stamp, stamp}) == nil
}
