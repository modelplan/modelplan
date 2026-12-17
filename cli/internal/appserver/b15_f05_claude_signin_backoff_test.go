// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// b15-audit1212-f05. Invariant: a failure back-off the reader state has already ended (a new
// sign-in or grant, G3-103) is not kept alive by the scheduler's own in-memory ten-minute pace.
// Trigger: an automatic Claude read failed, the user signs in again, and the reader plan allows the
// read at the five-minute floor.
func TestF05ClaudeBackoffEndsAtFreshSignIn(t *testing.T) {
	scope := consent.ScopeClaudeAccountUsageSavedLogin
	for _, signedIn := range []bool{false, true} {
		name := "same sign-in keeps the back-off"
		if signedIn {
			name = "fresh sign-in ends the back-off"
		}
		t.Run(name, func(t *testing.T) {
			now := time.Now().UTC().Truncate(time.Second)
			backend, paths, _ := refreshFixture(t, scope)
			clock := &syntheticRefreshClock{now: now}
			var fresh atomic.Bool
			var reads atomic.Int32
			s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read,
				Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
					if fresh.Load() {
						return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now.Add(5 * time.Minute), Early: true}, nil
					}
					return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
				},
				Run: func(context.Context, quota.Paths, string, time.Time) error {
					reads.Add(1)
					return errors.New("not signed in")
				}})
			t.Cleanup(s.Close)
			params := wire.RefreshRequestParams{Scopes: []string{scope}}
			if _, _, err := s.request(context.Background(), params, true); err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(5 * time.Second)
			for {
				s.mu.Lock()
				held := s.autoNext["claude"].After(now)
				_, busy := s.pending["claude"]
				s.mu.Unlock()
				if held && !busy {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("the failed read left no back-off")
				}
				time.Sleep(10 * time.Millisecond)
			}
			fresh.Store(signedIn)
			clock.set(now.Add(6 * time.Minute))
			result, _, err := s.request(context.Background(), params, true)
			if err != nil || len(result) != 1 {
				t.Fatal(result, err)
			}
			if released := result[0].DisabledReason == nil; released != signedIn {
				t.Fatalf("signedIn=%v: read released=%v (%+v)", signedIn, released, result[0])
			}
		})
	}
}
