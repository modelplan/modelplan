// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestD702V1ManualRefreshSkipsOnlyAutomaticFailureBackoff(t *testing.T) {
	for _, scope := range []string{
		consent.ScopeZaiAccountUsageAPIKey, consent.ScopeZaiAccountUsageSavedLogin,
		consent.ScopeCodexRuntimeUsage, consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeAntigravityRuntimeUsage, consent.ScopeKiroRuntimeUsage, consent.ScopeCopilotRuntimeUsage,
	} {
		t.Run(scope, func(t *testing.T) {
			backend, paths, _ := refreshFixture(t, scope)
			definition, _ := consent.Definition(scope)
			key := definition.Tool
			start := time.Now().UTC()
			clock := &syntheticRefreshClock{now: start}
			calls := make(chan bool, 4)
			s := NewRefreshScheduler(context.Background(), RefreshConfig{
				Backend: backend, Paths: paths, Now: clock.read,
				Plan: func(_ quota.Paths, _ string, now time.Time) (quota.ScopeRefreshPlan, error) {
					return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now}, nil
				},
				Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
					calls <- quota.IsManualRefresh(ctx)
					return errors.New("fixture: local failure")
				},
			})
			defer s.Close()

			params := wire.RefreshRequestParams{Scopes: []string{scope}}
			_, _, err := s.request(context.Background(), params, true)
			if err != nil {
				t.Fatal(err)
			}
			select {
			case manual := <-calls:
				if manual {
					t.Fatal("automatic dispatch marked manual")
				}
			case <-time.After(time.Second):
				t.Fatal("automatic refresh did not run")
			}
			waitAutomaticFloor(t, s, key, start)

			result, _, err := s.Request(context.Background(), params)
			if err != nil || len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != wire.RefreshCooldown || !result[0].At.Equal(start.Add(30*time.Second)) {
				t.Fatalf("manual refresh ignored the dispatch floor: %+v %v", result, err)
			}
			clock.set(start.Add(31 * time.Second))
			signalAutomatic(s)
			select {
			case manual := <-calls:
				if !manual {
					t.Fatal("pending manual refresh lost its trigger")
				}
			case <-time.After(time.Second):
				t.Fatal("manual refresh waited out the automatic failure backoff")
			}
		})
	}
}

type countedRefreshBackend struct {
	*memoryBackend
	reads atomic.Int32
}

func (b *countedRefreshBackend) Get(ctx context.Context) (View, error) {
	b.reads.Add(1)
	return b.memoryBackend.Get(ctx)
}

func TestD702V1AutomaticPlansAllSourcesFromOneView(t *testing.T) {
	scopes := []string{
		consent.ScopeZaiAccountUsageAPIKey, consent.ScopeCodexRuntimeUsage,
		consent.ScopeClaudeAccountUsageSavedLogin, consent.ScopeAntigravityRuntimeUsage,
		consent.ScopeKiroRuntimeUsage, consent.ScopeCopilotRuntimeUsage,
	}
	base, paths, _ := refreshFixture(t, scopes[0])
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		for _, scope := range scopes {
			state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	base.view.Stamp = stampOfFence(consent.Capture().Fence())
	base.view.Scopes = scopes
	backend := &countedRefreshBackend{memoryBackend: base}
	var firstPlan sync.Map
	runs := make(chan string, len(scopes)+1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: backend, Paths: paths,
		Plan: func(_ quota.Paths, scope string, now time.Time) (quota.ScopeRefreshPlan, error) {
			firstPlan.LoadOrStore(scope, backend.reads.Load())
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, scope string, _ time.Time) error {
			select {
			case runs <- scope:
			case <-ctx.Done():
			}
			return nil
		},
	})
	defer s.Close()
	s.StartAutomatic()
	deadline := time.After(3 * time.Second)
	seen := make(map[string]bool, len(scopes))
	for range scopes {
		select {
		case scope := <-runs:
			if seen[scope] {
				t.Fatalf("duplicate dispatch of %s", scope)
			}
			seen[scope] = true
		case <-deadline:
			t.Fatalf("only dispatched %v", seen)
		}
	}
	for _, scope := range scopes {
		if !seen[scope] {
			t.Fatalf("missing dispatch of %s", scope)
		}
		if reads, ok := firstPlan.Load(scope); !ok || reads != int32(1) {
			t.Fatalf("first plan for %s used %v views", scope, reads)
		}
	}
}
