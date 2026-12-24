// SPDX-License-Identifier: MIT
package main

import (
	"bufio"
	"context"
	"io"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// heldHistoryWrite delays the quota-history write the engine starts in the background, so the
// order "the caller is done, the writer is not" is forced instead of left to the scheduler.
type heldHistoryWrite struct {
	started, release, written chan struct{}
	once                      sync.Once
}

func holdHistoryWrite(t *testing.T) (*heldHistoryWrite, appServerSources) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home+"/config")
	t.Setenv("MODELPLAN_CACHE", home+"/cache")
	held := &heldHistoryWrite{started: make(chan struct{}), release: make(chan struct{}), written: make(chan struct{})}
	return held, appServerSources{Reported: func(write func(quota.Report, time.Time)) func(quota.Report, time.Time) {
		return func(report quota.Report, now time.Time) {
			held.once.Do(func() { close(held.started) })
			<-held.release
			write(report, now)
			close(held.written)
		}
	}}
}

// requireJoined fails if returned closes while the write is still held, then lets the write run
// and requires it to have finished by the time the caller sees the return.
func (held *heldHistoryWrite) requireJoined(t *testing.T, returned <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-returned:
		close(held.release)
		<-held.written // the writer must not run into TempDir removal
		t.Fatalf("%s returned while its history write was still running", what)
	case <-time.After(300 * time.Millisecond):
	}
	close(held.release)
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatalf("%s did not return", what)
	}
	select {
	case <-held.written:
	default:
		t.Fatalf("%s returned before its history write finished", what)
	}
}

// The server returns only after the history write its first view started.
func TestAppServerReturnsAfterItsHistoryWrite(t *testing.T) {
	held, sources := holdHistoryWrite(t)
	server, closeBackend, err := newAppServerWithSources(t.Context(), appServerOptions{Offline: true}, sources)
	if err != nil {
		t.Fatal(err)
	}
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	defer outR.Close()
	returned := make(chan struct{})
	go func() {
		defer close(returned)
		defer closeBackend()
		if err := server.Serve(context.Background(), inR, outW); err != nil {
			t.Errorf("serve: %v", err)
		}
	}()
	_, _ = inW.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"1.0","sessionId":"return-order","appVersion":"test","capabilities":["rows"]}}` + "\n"))
	reader := bufio.NewReader(outR)
	if _, err := readCommittedFrame(reader, wire.MaxFrameBytes); err != nil {
		t.Fatal(err)
	}
	go func() { _, _ = io.Copy(io.Discard, reader) }()
	select {
	case <-held.started:
	case <-time.After(5 * time.Second):
		t.Fatal("no history write was started")
	}
	inW.Close()
	held.requireJoined(t, returned, "the app-server")
}

// A caller that builds views without serving, as several tests do, joins the write on close.
func TestAppServerCloseJoinsItsHistoryWrite(t *testing.T) {
	held, sources := holdHistoryWrite(t)
	var shared *appserver.SharedBackend
	sources.Built = func(b *appserver.SharedBackend, _ *appserver.RefreshScheduler) { shared = b }
	_, closeBackend, err := newAppServerWithSources(t.Context(), appServerOptions{Offline: true}, sources)
	if err != nil || shared == nil {
		t.Fatalf("app-server: %v", err)
	}
	if _, err := shared.Get(t.Context()); err != nil {
		closeBackend()
		t.Fatal(err)
	}
	select {
	case <-held.started:
	case <-time.After(5 * time.Second):
		t.Fatal("no history write was started")
	}
	returned := make(chan struct{})
	go func() { defer close(returned); closeBackend() }()
	held.requireJoined(t, returned, "close")
}
