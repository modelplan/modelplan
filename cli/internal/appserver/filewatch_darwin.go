// SPDX-License-Identifier: MIT
package appserver

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

type vnodeWatch struct {
	file *os.File
	info os.FileInfo
}

type kqueueFileWatch struct {
	queue   int
	changed chan struct{}
	done    chan struct{}
	watches map[string]vnodeWatch
}

func newNativeFileWatch() nativeFileWatch {
	queue, err := unix.Kqueue()
	if err != nil {
		return nil
	}
	unix.CloseOnExec(queue)
	stop := unix.Kevent_t{Ident: 1, Filter: unix.EVFILT_USER, Flags: unix.EV_ADD | unix.EV_CLEAR}
	if _, err := unix.Kevent(queue, []unix.Kevent_t{stop}, nil, nil); err != nil {
		_ = unix.Close(queue)
		return nil
	}
	w := &kqueueFileWatch{queue: queue, changed: make(chan struct{}, 1), done: make(chan struct{}), watches: make(map[string]vnodeWatch)}
	go w.read()
	return w
}

func (w *kqueueFileWatch) read() {
	defer close(w.done)
	defer close(w.changed)
	var events [16]unix.Kevent_t
	for {
		n, err := unix.Kevent(w.queue, nil, events[:], nil)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if err != nil {
			return
		}
		for _, event := range events[:n] {
			if event.Filter == unix.EVFILT_USER {
				return
			}
		}
		signalWatch(w.changed)
	}
}

func (w *kqueueFileWatch) events() <-chan struct{} { return w.changed }

func (w *kqueueFileWatch) sync(paths map[string]struct{}, consentDir string) bool {
	for path, held := range w.watches {
		if _, keep := paths[path]; keep {
			if info, err := os.Lstat(path); err == nil && os.SameFile(info, held.info) {
				continue
			}
		}
		_ = held.file.Close()
		delete(w.watches, path)
	}
	for path := range paths {
		if _, exists := w.watches[path]; exists {
			continue
		}
		fd, err := unix.Open(path, unix.O_EVTONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
		if err != nil {
			continue
		}
		file := os.NewFile(uintptr(fd), path)
		info, err := file.Stat()
		if err != nil {
			_ = file.Close()
			continue
		}
		event := unix.Kevent_t{Ident: uint64(fd), Filter: unix.EVFILT_VNODE, Flags: unix.EV_ADD | unix.EV_CLEAR,
			Fflags: unix.NOTE_WRITE | unix.NOTE_EXTEND | unix.NOTE_ATTRIB | unix.NOTE_DELETE | unix.NOTE_RENAME | unix.NOTE_REVOKE}
		if _, err := unix.Kevent(w.queue, []unix.Kevent_t{event}, nil, nil); err != nil {
			_ = file.Close()
			continue
		}
		w.watches[path] = vnodeWatch{file: file, info: info}
	}
	_, consentWatched := w.watches[consentDir]
	return consentWatched
}

func (w *kqueueFileWatch) close() {
	stop := unix.Kevent_t{Ident: 1, Filter: unix.EVFILT_USER, Fflags: unix.NOTE_TRIGGER}
	for {
		if _, err := unix.Kevent(w.queue, []unix.Kevent_t{stop}, nil, nil); !errors.Is(err, unix.EINTR) {
			break
		}
	}
	<-w.done
	for _, held := range w.watches {
		_ = held.file.Close()
	}
	_ = unix.Close(w.queue)
}
