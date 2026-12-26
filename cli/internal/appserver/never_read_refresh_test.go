// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// #3001: a tool that was never read is paused. The automatic rounds leave it alone; "Try again" reads.
func TestPausedToolRunsOnlyWhenTheUserAsks(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	backend, paths, _ := refreshFixture(t, consent.ScopeKiroRuntimeUsage)
	ran := make(chan bool, 2)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: func() time.Time { return now },
		Plan: func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now, Paused: true}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
			ran <- quota.IsManualRefresh(ctx)
			return nil
		}})
	t.Cleanup(s.Close)
	params := wire.RefreshRequestParams{Scopes: []string{consent.ScopeKiroRuntimeUsage}}

	got, _, err := s.request(context.Background(), params, true)
	if err != nil || len(got) != 1 || got[0].DisabledReason == nil || *got[0].DisabledReason != wire.RefreshCooldown {
		t.Fatalf("automatic round: %+v %v", got, err)
	}
	select {
	case <-ran:
		t.Fatal("an automatic round read a paused tool")
	case <-time.After(300 * time.Millisecond):
	}

	got, _, err = s.Request(context.Background(), params)
	if err != nil || len(got) != 1 || got[0].DisabledReason != nil {
		t.Fatalf("Try again: %+v %v", got, err)
	}
	select {
	case manual := <-ran:
		if !manual {
			t.Fatal("the read did not carry the manual mark")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Try again did not run")
	}
}

// The published row of a paused tool says so, and is neither a failure nor something that needs action.
func TestPausedToolPublishesTheNeverReadRow(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "kiro", true, "native:kiro", quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	if err := os.MkdirAll(filepath.Join(cache, "first-read"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache, "first-read", "kiro.json"), []byte(`{"schemaVersion":1,"failures":5}`), 0o600); err != nil {
		t.Fatal(err)
	}
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
		return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "kiro", Preferred: "native", ReaderID: "native:kiro"}, Detected: true}}}
	}, Paths: func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	view, err := b.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range view.Projection.Rows {
		if row.ID == "kiro" {
			if row.Reason.Code != rows.CodeNeverRead || row.State != rows.StateOff {
				t.Fatalf("row = %s %s", row.State, row.Reason.Code)
			}
			return
		}
	}
	t.Fatal("no Kiro row")
}

// The line of a paused tool names how its last real read ended: five failed reads, then the row the
// app is sent.
func TestPausedToolRowNamesTheLastFailedRead(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "kiro", true, "native:kiro", quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	// A kiro-cli that answers that it is signed out.
	bin := filepath.Join(t.TempDir(), "kiro-cli")
	script := `#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
    *getUsage*) echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Not logged in: please run kiro-cli login"}}' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", bin)
	cache := t.TempDir()
	paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
		return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "kiro", Preferred: "native", ReaderID: "native:kiro"}, Detected: true}}}
	}, Paths: paths, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	p := paths(consent.Capture())
	if err := quota.SetConnection(p.ConnectionsFile, quota.QuotaSource{Provider: "kiro", Backend: quota.BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-6 * time.Hour)
	for range quota.FirstReadLimit {
		at = at.Add(time.Hour)
		_ = quota.RefreshNative(context.Background(), p, at)
	}
	view, err := b.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range view.Projection.Rows {
		if row.ID == "kiro" {
			if row.Reason.Code != rows.CodeNeverRead || row.Reason.LastCause != rows.CodeNotSignedIn ||
				row.Reason.Text.EN != "Never read successfully; automatic reading is paused. Last try: not signed in." ||
				row.Reason.Text.ZH != "从未读取成功，已暂停自动读取。上次尝试：未登录。" {
				t.Fatalf("row = %+v", row.Reason)
			}
			return
		}
	}
	t.Fatal("no Kiro row")
}

// #3185: the first automatic failure keeps the figures. Pressing Refresh during
// the cooldown must show the failed attempt and its cause without another read.
func TestRefreshDuringCooldownShowsFirstAutomaticFailure(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	backend, paths, cache := refreshFixture(t, scope)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	now := time.Now().UTC()
	var reads, changes atomic.Int32
	s := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: backend, Paths: paths, Now: func() time.Time { return now },
		Plan: func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now}, nil
		},
		Run: func(context.Context, quota.Paths, string, time.Time) error {
			reads.Add(1)
			return errSynthetic
		},
		Changed: func() { changes.Add(1) },
	})
	defer s.Close()
	s.StartAutomatic()
	waitAutomaticFloor(t, s, "claude", now)
	shown := func() rows.Row {
		observed, remaining, reset := now.Add(-time.Minute), 40.0, now.Add(5*time.Hour)
		fresh := observed.Add(time.Hour)
		in := rows.Input{Now: now, ConsentGeneration: 1,
			Catalogue: []rows.CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
			Consents:  []rows.ConsentRecord{{ToolID: "claude", State: rows.ConsentAllowed, Generation: 1}},
			Accounts:  []rows.AccountInput{{ToolID: "claude", ProfileKey: "p", Route: rows.RouteSavedLoginAPI, Windows: []rows.WindowInput{{Kind: "weekly", RemainingPercent: &remaining, ResetsAt: &reset, ObservedAt: &observed}}}},
			Profiles: []rows.ProfileState{{ToolID: "claude", ProfileKey: "p", LatestAttempt: rows.AttemptResultFailed, AttemptedAt: &now,
				ObservedAt: &observed, FreshUntil: &fresh, WithinFreshness: true, LastFailure: &rows.FailureInput{Code: "network", At: &now}}},
		}
		s.WithholdFirstFailures(&in, cache)
		for _, row := range rows.Build(in).Rows {
			if row.ID == "claude" {
				return row
			}
		}
		t.Fatal("no Claude row")
		return rows.Row{}
	}
	if row := shown(); !readFailureRecord(cache, "claude").Withheld || row.State != rows.StateFresh || failureShown(row) {
		t.Fatalf("first automatic failure: %+v, row %s", readFailureRecord(cache, "claude"), row.State)
	}

	// Another scheduler pass during the same cooldown must keep the failure hidden.
	if _, _, err := s.request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}}, true); err != nil {
		t.Fatal(err)
	}
	if failureShown(shown()) {
		t.Fatal("an automatic request revealed the failure")
	}

	before := changes.Load()
	reply, err := s.Handler().Handle(context.Background(), []byte("{}"), backend.view.Stamp)
	if err != nil {
		t.Fatal(err)
	}
	result := reply.Data.([]wire.RefreshScheduled)
	if len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != wire.RefreshCooldown {
		t.Fatalf("Refresh during cooldown: %+v", result)
	}
	row := shown()
	if !failureShown(row) || len(row.Accounts) != 1 || row.Accounts[0].LastFailure == nil || row.Accounts[0].LastFailure.Code != rows.CodeNetwork {
		t.Fatalf("Refresh should show the network failure, got %s with no network failure", row.State)
	}
	if reads.Load() != 1 || changes.Load() == before {
		t.Fatalf("reads = %d, changes before and after Refresh = %d, %d", reads.Load(), before, changes.Load())
	}
}
