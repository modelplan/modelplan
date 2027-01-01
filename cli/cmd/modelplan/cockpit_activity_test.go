// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestCockpitShowsDockActivityBeforeHistoryHasRecordedTheTurn(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	ref := "aaaaaaaaaaaaaaaa"
	const session = "bbbbbbbbbbbbbbbb"
	now := time.Now().UTC()
	record := rows.AccountActivity{SessionRef: session, SubscriptionRef: ref, BindingVerified: true,
		Phase: rows.ActivityPhaseTool, RecordAt: now.Add(-time.Second), ExpiresAt: now.Add(299 * time.Second)}
	view := appserver.View{ActivityObserved: true, Projection: rows.Projection{Rows: []rows.Row{
		{ID: "codex", Surfaces: []rows.Surface{rows.SurfaceDock},
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Activity: []rows.AccountActivity{record}}}},
	}}}
	admission := queries.CockpitAdmission{
		Stamp:  appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation},
		Scopes: []string{consent.ScopeCodexLocalHistory},
	}
	source := sharedCockpit{cache: t.TempDir()} // the activity scan ran before the history sampler
	read := func() wire.CockpitDetails {
		t.Helper()
		got, err := source.cockpitDetails(context.Background(), view, admission, map[string][]wire.CockpitAccount{ref: {}})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	got := read()
	if got.SessionCoverage != "local-last-seen" || len(got.Sessions) != 1 {
		t.Fatalf("shared activity did not reach the cockpit: %+v", got)
	}
	if s := got.Sessions[0]; s.SessionRef != session || s.SubscriptionRef == nil || *s.SubscriptionRef != ref || s.Source != "codex" || s.State != "running" {
		t.Fatalf("wrong activity session: %+v", s)
	}
	record.Phase = rows.ActivityPhaseFinished
	record.RecordAt = now.Add(-3 * time.Second)
	record.ExpiresAt = record.RecordAt.Add(5 * time.Minute)
	view.Projection.Rows[0].Accounts[0].Activity[0] = record
	got = read()
	if len(got.Sessions) != 1 || got.Sessions[0].State != "idle" {
		t.Fatalf("finished activity still running: %+v", got.Sessions)
	}
}

// #4254: a session's speed follows the state it ends up with: an idle one has no value, and a running one without a
// measurement says it is missing.
func TestCockpitSpeedFollowsTheSessionState(t *testing.T) {
	rate := 41.0
	read := func() wire.CockpitDetails {
		return wire.CockpitDetails{Sessions: []wire.CockpitSession{
			{State: "running", Rate: &rate, LiveSpeed: rows.NewLiveSpeed(true, &rate, nil, nil)},
			{State: "idle", Rate: &rate, LiveSpeed: rows.NewLiveSpeed(true, &rate, nil, nil)},
			{State: "running", LiveSpeed: rows.NewLiveSpeed(false, nil, nil, nil)},
			{State: "running"},
		}}
	}
	got := read()
	settleCockpitSpeeds(&got, true)
	for i, want := range []rows.LiveSpeedState{rows.LiveSpeedMeasured, rows.LiveSpeedIdle, rows.LiveSpeedMissing, rows.LiveSpeedMissing} {
		if s := got.Sessions[i]; s.LiveSpeed == nil || s.LiveSpeed.State != want || (s.Rate != nil) != (want == rows.LiveSpeedMeasured) {
			t.Fatalf("session %d: %+v", i, s.LiveSpeed)
		}
	}
	older := read()
	older.Sessions = older.Sessions[3:]
	settleCockpitSpeeds(&older, false)
	if older.Sessions[0].LiveSpeed != nil {
		t.Fatal("unnegotiated client received a live speed")
	}
}
