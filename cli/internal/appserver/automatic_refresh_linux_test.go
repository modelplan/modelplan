// SPDX-License-Identifier: MIT
package appserver

import (
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestAutomaticOpenCodeStoreFileOpens(t *testing.T) {
	s, _, path := automaticOpenCodeStore(t)
	fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close(fd)
	if _, err := unix.InotifyAddWatch(fd, path, unix.IN_OPEN); err != nil {
		t.Fatal(err)
	}
	var previous Stamp
	s.automaticPass(true, &previous)
	buf := make([]byte, 4096)
	if n, err := unix.Read(fd, buf); err != unix.EAGAIN {
		t.Fatalf("hidden store opened: %d event bytes, %v", n, err)
	}
	s.Exclude(excludeList())
	start := time.Now()
	s.automaticPass(false, &previous)
	waitAutomaticFloor(t, s, toolid.OpenCodeGo, start)
	if n, err := unix.Read(fd, buf); err != nil || n < unix.SizeofInotifyEvent {
		t.Fatalf("visible store open was not observed: %d event bytes, %v", n, err)
	}
}
