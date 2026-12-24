// SPDX-License-Identifier: MIT
package appserver

import (
	"testing"
	"time"
)

func decided(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

// #2951: a scheduled retry whose timer fires late is late, not lost. Its channel stays open until
// the check was decided, and the import it started is then one Wait waits for.
func TestScheduledRetryReportsItsDecisionHoweverLate(t *testing.T) {
	e := &countingOwed{}
	e.owed.Store(true)
	c := NewImportController(e)
	defer c.Close()
	due, fire := make(chan struct{}), make(chan struct{})
	testHookRetryDue = func(start func()) {
		close(due)
		<-fire
		start()
	}
	defer func() { testHookRetryDue = nil }()
	done := c.StartOwedAfter(0, 30)
	<-due
	c.Wait() // no run yet: the state in which the old quiet window gave up
	if n := e.runs.Load(); n != 0 || decided(done) {
		t.Fatalf("before the check: %d runs, decided %v", n, decided(done))
	}
	close(fire)
	<-done
	c.Wait()
	if n := e.runs.Load(); n != 1 {
		t.Fatalf("the late retry ran %d imports, want 1", n)
	}
}

// A retry that Cancel or Close stops, or that is asked for after Close, is decided too: a waiter
// never hangs on it.
func TestStoppedRetryIsDecided(t *testing.T) {
	e := &countingOwed{}
	e.owed.Store(true)
	c := NewImportController(e)
	cancelled := c.StartOwedAfter(time.Hour, 30)
	if _, err := call(t, HistoryImportHandlers(c), "history/import_cancel", `{}`); err != nil {
		t.Fatal(err)
	}
	closed := c.StartOwedAfter(time.Hour, 30)
	if !decided(cancelled) || decided(closed) {
		t.Fatalf("after Cancel: cancelled retry decided %v, new retry decided %v", decided(cancelled), decided(closed))
	}
	c.Close()
	if !decided(closed) || !decided(c.StartOwedAfter(0, 30)) {
		t.Fatal("a retry stopped by Close, or asked for after it, is not decided")
	}
	if n := e.runs.Load(); n != 0 {
		t.Fatalf("a stopped retry ran %d imports", n)
	}
}
