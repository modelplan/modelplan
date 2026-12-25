// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// #3166: a read queued for the idle rhythm moves up when the user looks or the Mac wakes, because
// both reach the plan through quota.Paths.
func TestLookAndWakeMoveAQueuedReadUp(t *testing.T) {
	r := newScheduleRig(t)
	var last time.Time
	r.due = func(p quota.Paths, now time.Time) time.Time {
		switch {
		case last.IsZero(), p.LookedAt.After(last), p.WokeAt.After(last):
			return now
		}
		return last.Add(30 * time.Minute)
	}
	r.during = func() { last = r.clock.read() }
	r.engine()
	r.want(0)
	r.at(6 * time.Minute)
	r.want(0)

	view := r.s.Looks(Handler{Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) { return Reply{}, nil }})
	if _, err := view.Handle(context.Background(), nil, Stamp{}); err != nil {
		t.Fatal(err)
	}
	r.settle()
	r.want(0, 6*time.Minute)

	r.at(12 * time.Minute)
	r.want(0, 6*time.Minute)
	r.signal(wire.SignalWake)
	r.at(12*time.Minute + wakeQuiet)
	r.want(0, 6*time.Minute, 12*time.Minute+wakeQuiet)
}

// #3166: a look starts no automatic pass. Showing a hidden subscription is a request, which is a
// look: a pass woken by it read the subscription, and then the request read it again
// (TestAHideThatOvertakesAPreparedReadStopsIt, in CI).
func TestALookStartsNoReadThatNothingQueued(t *testing.T) {
	r := newExclusionRig(t)
	r.hidden = []string{hiddenRef}
	r.engine()
	r.want()
	r.s.Exclude(excludeList()) // readable again, between two passes, with nothing queued
	view := r.s.Looks(Handler{Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) { return Reply{}, nil }})
	if _, err := view.Handle(context.Background(), nil, Stamp{}); err != nil {
		t.Fatal(err)
	}
	r.settle()
	r.want()
	r.at(time.Minute) // the ordinary pass takes it
	r.want(time.Minute)
}
