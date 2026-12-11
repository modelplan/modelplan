// SPDX-License-Identifier: MIT
package appserver

import (
	"os"

	"golang.org/x/sys/unix"
)

type inotifyFileWatch struct {
	fd      int
	file    *os.File
	changed chan struct{}
	done    chan struct{}
	watches map[int]struct{}
}

func newNativeFileWatch() nativeFileWatch {
	fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		return nil
	}
	w := &inotifyFileWatch{fd: fd, file: os.NewFile(uintptr(fd), "inotify"), changed: make(chan struct{}, 1), done: make(chan struct{})}
	go w.read()
	return w
}

func (w *inotifyFileWatch) read() {
	defer close(w.done)
	defer close(w.changed)
	var buffer [4096]byte
	for {
		if _, err := w.file.Read(buffer[:]); err != nil {
			return
		}
		signalWatch(w.changed)
	}
}

func (w *inotifyFileWatch) events() <-chan struct{} { return w.changed }

func (w *inotifyFileWatch) sync(paths map[string]struct{}, consentDir string) bool {
	next := make(map[int]struct{}, len(paths))
	consentWatched := false
	for path := range paths {
		mask := uint32(unix.IN_CREATE | unix.IN_DELETE | unix.IN_DELETE_SELF | unix.IN_MODIFY | unix.IN_ATTRIB |
			unix.IN_MOVE | unix.IN_MOVE_SELF | unix.IN_DONT_FOLLOW)
		if path == consentDir {
			// Watching a symlink inode cannot report creation in its target directory.
			mask |= unix.IN_ONLYDIR
		}
		wd, err := unix.InotifyAddWatch(w.fd, path, mask)
		if err == nil {
			next[wd] = struct{}{}
			consentWatched = consentWatched || path == consentDir
		}
	}
	for wd := range w.watches {
		if _, keep := next[wd]; !keep {
			_, _ = unix.InotifyRmWatch(w.fd, uint32(wd))
		}
	}
	w.watches = next
	return consentWatched
}

func (w *inotifyFileWatch) close() {
	_ = w.file.Close()
	<-w.done
}
