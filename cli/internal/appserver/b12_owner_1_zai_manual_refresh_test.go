// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// b12-owner-1 (test build 12, P0): the ZCode refresh button was answered with the planner's cooldown for
// the whole failure back-off, so a user could not recover a card that said "can't read".
// Invariant: a refresh the user asks for goes through the cooldown of a ZCode / Z.ai read, at most once
// per 30 seconds; automatic rounds keep the schedule.

func zaiPlannerFixture(t *testing.T, now time.Time, ran chan bool) (*RefreshScheduler, *memoryBackend, func(consent.Admission) quota.Paths) {
	backend, paths, _ := refreshFixture(t, consent.ScopeZaiAccountUsageAPIKey)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: func() time.Time { return now },
		Plan: func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now.Add(30 * time.Minute)}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
			ran <- quota.IsManualRefresh(ctx)
			return nil
		}})
	t.Cleanup(s.Close)
	return s, backend, paths
}

func TestZaiUserRefreshGoesThroughTheCooldownOncePer30Seconds(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	ran := make(chan bool, 4)
	s, _, _ := zaiPlannerFixture(t, now, ran)
	params := wire.RefreshRequestParams{Scopes: []string{consent.ScopeZaiAccountUsageAPIKey}}

	// An automatic round keeps the schedule: cooldown, nothing runs.
	got, _, err := s.request(context.Background(), params, true)
	if err != nil || len(got) != 1 || got[0].DisabledReason == nil || *got[0].DisabledReason != wire.RefreshCooldown {
		t.Fatalf("automatic round: %+v %v", got, err)
	}
	select {
	case <-ran:
		t.Fatal("an automatic round read inside the cooldown")
	case <-time.After(300 * time.Millisecond):
	}

	// The user's refresh goes through, marked manual.
	got, _, err = s.Request(context.Background(), params)
	if err != nil || len(got) != 1 || got[0].DisabledReason != nil {
		t.Fatalf("the user's refresh was answered with the cooldown: %+v %v", got, err)
	}
	select {
	case manual := <-ran:
		if !manual {
			t.Fatal("the read did not carry the manual mark")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the user's refresh did not run")
	}

	// A second push inside 30 seconds is rate limited.
	time.Sleep(200 * time.Millisecond)
	got, _, err = s.Request(context.Background(), params)
	if err != nil || len(got) != 1 || got[0].DisabledReason == nil || *got[0].DisabledReason != wire.RefreshCooldown {
		t.Fatalf("second push inside 30 s: %+v %v", got, err)
	}
}

func TestZaiMemberRefreshGoesThroughTheCooldown(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	ran := make(chan bool, 4)
	s, backend, _ := zaiPlannerFixture(t, now, ran)
	ref := "0123456789abcdef"
	backend.view.Projection.Rows = []rows.Row{{ID: "zai", State: rows.StateFresh, Accounts: []rows.Account{{Route: rows.RouteAPIKeyAPI, SubscriptionRef: &ref}}}}
	result, _, err := s.RequestMember(context.Background(), wire.RefreshMember{RowID: "zai", Route: rows.RouteAPIKeyAPI, SubscriptionRef: ref})
	if err != nil || result.Outcome != wire.MemberRefreshStarted {
		t.Fatalf("member refresh inside the cooldown: %+v %v", result, err)
	}
	select {
	case manual := <-ran:
		if !manual {
			t.Fatal("the read did not carry the manual mark")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the member refresh did not run")
	}
}
