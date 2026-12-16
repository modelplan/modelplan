// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

type readerPerfBackend struct {
	*memoryBackend
	views atomic.Int32
}

func (b *readerPerfBackend) Get(ctx context.Context) (View, error) {
	b.views.Add(1)
	return b.memoryBackend.Get(ctx)
}

// TestReaderPerformance writes the scheduler inputs for the WP-17 reporter.
// A due, responsive stub counts one synthetic provider request per dispatch.
// Neither quota.ExecuteScopeRefresh nor any provider transport is called.
func TestReaderPerformance(t *testing.T) {
	output := os.Getenv("MODELPLAN_READER_PERF_OUT")
	if output == "" {
		t.Skip("run through the WP-17 reader performance tool")
	}

	scopes := []string{
		consent.ScopeAntigravityRuntimeUsage, consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeCodexRuntimeUsage, consent.ScopeCopilotRuntimeUsage,
		consent.ScopeKiroRuntimeUsage, consent.ScopeZaiAccountUsageAPIKey,
	}
	base, paths, _ := refreshFixture(t, scopes[0])
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "")
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.RequireConsent = true
		for _, scope := range scopes {
			state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	base.view.Stamp = stampOfFence(consent.Capture().Fence())
	base.view.Scopes = scopes
	backend := &readerPerfBackend{memoryBackend: base}

	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	clock := &syntheticRefreshClock{now: start}
	plan := func(_ quota.Paths, _ string, now time.Time) (quota.ScopeRefreshPlan, error) {
		return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now}, nil
	}
	requests := map[string]*[24]int{}
	tools := make([]string, 0, len(scopes))
	for _, scope := range scopes {
		definition, _ := consent.Definition(scope)
		requests[definition.Tool] = new([24]int)
		tools = append(tools, definition.Tool)
	}

	var mu sync.Mutex
	automatic := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: backend, Paths: paths, Now: clock.read, Plan: plan,
		Run: func(_ context.Context, _ quota.Paths, scope string, at time.Time) error {
			definition, _ := consent.Definition(scope)
			mu.Lock()
			defer mu.Unlock()
			hour := at.Sub(start) / time.Hour
			if counts := requests[definition.Tool]; counts != nil && hour >= 0 && hour < 24 {
				counts[hour]++
			} else {
				t.Errorf("unexpected synthetic request for %s at %s", scope, at)
			}
			return nil
		},
	})
	defer automatic.Close()
	automatic.StartAutomatic()
	for now := start; now.Before(start.Add(24 * time.Hour)); {
		// Wait for every source's dispatch to settle before moving simulated
		// time. A loaded host may take longer, but cannot skip virtual time.
		next := readerPerfNext(t, automatic, now, tools...)
		if !next.Before(start.Add(24 * time.Hour)) {
			break
		}
		clock.set(next)
		signalAutomatic(automatic)
		now = next
	}
	automatic.Close()
	views := backend.views.Load()

	const scope = consent.ScopeCodexRuntimeUsage
	const samples = 10
	finished := make(chan time.Time, 1)
	manual := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: base, Paths: paths, Now: clock.read, Plan: plan,
		Run: func(ctx context.Context, _ quota.Paths, dispatchedScope string, _ time.Time) error {
			if dispatchedScope != scope || !quota.IsManualRefresh(ctx) {
				t.Error("expected a manual Codex refresh")
			}
			finished <- time.Now()
			return nil
		},
	})
	defer manual.Close()
	var refreshMs [samples]float64
	for index := range refreshMs {
		now := start.Add(time.Duration(index) * time.Hour)
		clock.set(now)
		started := time.Now()
		result, _, err := manual.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}})
		if err != nil || len(result) != 1 || result[0].DisabledReason != nil {
			t.Fatalf("manual refresh was not admitted: %+v %v", result, err)
		}
		select {
		case completed := <-finished:
			refreshMs[index] = float64(completed.Sub(started)) / float64(time.Millisecond)
		case <-time.After(30 * time.Second):
			t.Fatal("manual refresh did not reach the fixture")
		}
		readerPerfNext(t, manual, now, "codex")
	}

	body, err := json.Marshal(map[string]any{
		"requestsPerHour": requests, "automaticViews": views, "manualRefreshMs": refreshMs,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(output, body, 0600); err != nil {
		t.Fatal(err)
	}
}

func readerPerfNext(t *testing.T, scheduler *RefreshScheduler, now time.Time, sources ...string) time.Time {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		var next time.Time
		scheduler.mu.Lock()
		for _, tool := range sources {
			at := scheduler.autoNext[tool]
			_, pending := scheduler.pending[tool]
			if pending || !at.After(now) {
				next = time.Time{}
				break
			}
			if next.IsZero() || at.Before(next) {
				next = at
			}
		}
		scheduler.mu.Unlock()
		if !next.IsZero() {
			return next
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("dispatches did not settle at %s", now)
	return time.Time{}
}
