// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestClaudeSubagentActivityReachesBoundAccount(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	now := time.Now().UTC().Truncate(time.Second)
	parentAt := now.Add(-12 * time.Minute)
	childAt := now.Add(-4 * time.Minute)
	project := filepath.Join(home, "projects", "p")
	parent := filepath.Join(project, "s.jsonl")
	child := filepath.Join(project, "s", "subagents", "agent-a.jsonl")
	if err := os.MkdirAll(filepath.Dir(child), 0700); err != nil {
		t.Fatal(err)
	}
	write := func(path, message string, at time.Time) {
		t.Helper()
		line := fmt.Sprintf(`{"timestamp":%q,"type":"assistant","message":%s}`+"\n", at.Format(time.RFC3339), message)
		if err := os.WriteFile(path, []byte(line), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	write(parent, `{"stop_reason":"end_turn"}`, parentAt)
	// Later bookkeeping keeps the parent discoverable without changing its last turn.
	parentWrite := childAt.Add(-time.Second)
	if err := os.Chtimes(parent, parentWrite, parentWrite); err != nil {
		t.Fatal(err)
	}
	observer := speed.NewActivityObserver()
	logs := []speed.LiveLog{{Path: parent, Source: "claude-code"}}
	initial := observer.Observe(context.Background(), logs, nil, now)
	if len(initial) != 1 {
		t.Fatal("missing parent session")
	}
	ref := "aaaaaaaaaaaaaaaa"
	binding := speed.ActivityBinding{Source: "claude-code", Key: initial[0].SessionKey,
		SubscriptionRef: ref, SessionRef: "bbbbbbbbbbbbbbbb", Verified: true, NotBefore: parentAt}
	observe := func() speed.SessionActivity {
		t.Helper()
		got := observer.Observe(context.Background(), logs, []speed.ActivityBinding{binding}, now)
		if len(got) != 1 || !got[0].RecordAt.Equal(parentAt) {
			t.Fatalf("parent activity = %+v", got)
		}
		return got[0]
	}
	write(child, `{}`, childAt)
	binding.NotBefore = parentAt.Add(time.Second)
	if observe().SubscriptionRef != "" {
		t.Fatal("child write revived a binding newer than the parent")
	}
	binding.NotBefore = parentAt
	fresh := now.Add(time.Hour)
	in := rows.Input{Now: now, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "claude", Generation: 1, State: rows.ConsentAllowed}},
		Profiles: []rows.ProfileState{{ToolID: "claude", ProfileKey: "a", LatestAttempt: rows.AttemptResultSucceeded,
			AttemptedAt: &now, ObservedAt: &now, WithinFreshness: true, FreshUntil: &fresh}},
		Accounts: []rows.AccountInput{{ToolID: "claude", ProfileKey: "a", SubscriptionRef: &ref, PlanID: "pro"}},
	}
	for _, phase := range []rows.ActivityPhase{rows.ActivityPhaseModel, rows.ActivityPhaseTool} {
		if phase == rows.ActivityPhaseTool {
			write(child, `{"stop_reason":"tool_use"}`, childAt)
		}
		in.Activities = []rows.ActivityInput{activityInput("claude", observe())}
		p := rows.Build(in)
		if err := rows.Validate(in, p); err != nil {
			t.Fatal(err)
		}
		activity := p.Rows[0].Accounts[0].Activity
		if len(activity) != 1 || activity[0].Phase != phase || !activity[0].WorkingAt(now) ||
			!activity[0].RecordAt.Equal(childAt) ||
			!activity[0].ExpiresAt.Equal(childAt.Add(10*time.Minute)) || activity[0].WorkingAt(childAt.Add(10*time.Minute)) {
			t.Fatalf("want working %s on bound account, got %+v", phase, activity)
		}
	}
}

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
