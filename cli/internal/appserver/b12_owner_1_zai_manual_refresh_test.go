// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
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
	var tried atomic.Bool
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: func() time.Time { return now },
		Plan: func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error) {
			manual := now
			if tried.Load() {
				manual = now.Add(30 * time.Second)
			}
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now.Add(30 * time.Minute), ManualAt: &manual}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
			tried.Store(true)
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

// Audit 2026-12-10 MP-01. Invariant: the deadline the engine publishes for a ZCode / Z.ai member is when the
// desktop action may be sent, so the Dock and cockpit do not hold a user's click behind the planner cooldown.
func TestZaiMemberDeadlineDoesNotHoldTheDesktopAction(t *testing.T) {
	_, paths, cache := refreshFixture(t, consent.ScopeZaiAccountUsageAPIKey)
	if err := quota.SetManualKey(cache, "zai", "0123456789abcdef0123456789abcdef.abcdefghijklmnop", "global"); err != nil {
		t.Fatal(err)
	}
	admission := consent.Capture()
	ref := "0123456789abcdef"
	path := filepath.Join(cache, "observed", "reader-attempts", "zai.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	failedAt := time.Now().UTC().Add(-time.Minute).Truncate(time.Second)
	next := failedAt.Add(30 * time.Minute).Format(time.RFC3339)
	native := filepath.Join(cache, "observed", "native.json")
	if err := os.WriteFile(native, []byte(`{"schemaVersion":1,"providers":[{"provider":"zai","status":"error","errorCode":"http_5xx","observedAt":"`+failedAt.Format(time.RFC3339)+`"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"schemaVersion":1,"nextAttemptAt":"`+next+`"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	projection := rows.Projection{Rows: []rows.Row{{ID: "zai", State: rows.StateFresh, Accounts: []rows.Account{{Route: rows.RouteAPIKeyAPI, SubscriptionRef: &ref}}}}}
	backend := &SharedBackend{}
	backend.populateRefreshDeadlines(&projection, paths(admission), admission, []string{consent.ScopeZaiAccountUsageAPIKey}, time.Now())
	account := projection.Rows[0].Accounts[0]
	if account.RefreshNotBefore == nil || *account.RefreshNotBefore == nil || !(**account.RefreshNotBefore).Equal(failedAt.Add(30*time.Second)) {
		t.Fatalf("the published deadline holds the desktop action behind the cooldown: %+v", account.RefreshNotBefore)
	}
}

// MP-01, scheduler side. A queued automatic job for the scope gives way to the user's member refresh, and a
// second push inside the spacing is told to wait the spacing, not the cooldown.
func TestZaiMemberRefreshPassesAQueuedAutomaticJobAndSpacesTheNextPush(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	ran := make(chan bool, 4)
	s, backend, _ := zaiPlannerFixture(t, now, ran)
	ref := "0123456789abcdef"
	backend.view.Projection.Rows = []rows.Row{{ID: "zai", State: rows.StateFresh, Accounts: []rows.Account{{Route: rows.RouteAPIKeyAPI, SubscriptionRef: &ref}}}}
	member := wire.RefreshMember{RowID: "zai", Route: rows.RouteAPIKeyAPI, SubscriptionRef: ref}
	// The automatic pass queued the read for its deadline.
	if _, _, err := s.request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeZaiAccountUsageAPIKey}}, true); err != nil {
		t.Fatal(err)
	}
	result, _, err := s.RequestMember(context.Background(), member)
	if err != nil || result.Outcome != wire.MemberRefreshStarted {
		t.Fatalf("member refresh behind a queued automatic job: %+v %v", result, err)
	}
	select {
	case <-ran:
	case <-time.After(5 * time.Second):
		t.Fatal("the member refresh did not run")
	}
	time.Sleep(300 * time.Millisecond)
	result, _, err = s.RequestMember(context.Background(), member)
	if err != nil || result.Outcome == wire.MemberRefreshStarted || result.NotBefore == nil || result.NotBefore.After(now.Add(30*time.Second)) {
		t.Fatalf("second push inside the spacing: %+v %v", result, err)
	}
}

// Review macrev2-1677-1. Invariant: a user's member refresh of ZCode / Z.ai is never held by the
// scheduler's automatic back-off; only the 30 s spacing and the consent / generation checks apply.
// Trigger: an automatic read failed (ten-minute autoNext) while the planner is already due again.
func TestZaiMemberRefreshAfterAFailedAutomaticReadIsNotHeldByTheBackoff(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	ran := make(chan bool, 4)
	backend, paths, _ := refreshFixture(t, consent.ScopeZaiAccountUsageAPIKey)
	var reads atomic.Int32
	clock := &syntheticRefreshClock{now: now}
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read,
		Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
			manual := at
			if reads.Load() > 1 {
				manual = now.Add(time.Minute)
			}
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at.Add(-time.Minute), ManualAt: &manual}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
			n := reads.Add(1)
			ran <- quota.IsManualRefresh(ctx)
			if n == 1 {
				return errors.New("transport")
			}
			return nil
		}})
	t.Cleanup(s.Close)
	ref := "0123456789abcdef"
	backend.view.Projection.Rows = []rows.Row{{ID: "zai", State: rows.StateFresh, Accounts: []rows.Account{{Route: rows.RouteAPIKeyAPI, SubscriptionRef: &ref}}}}
	member := wire.RefreshMember{RowID: "zai", Route: rows.RouteAPIKeyAPI, SubscriptionRef: ref}

	// The automatic read fails and the scheduler keeps its failure back-off.
	if _, _, err := s.request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeZaiAccountUsageAPIKey}}, true); err != nil {
		t.Fatal(err)
	}
	select {
	case manual := <-ran:
		if manual {
			t.Fatal("the automatic read carried the manual mark")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the automatic read did not run")
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		s.mu.Lock()
		held := s.autoNext["zai"].After(now)
		_, busy := s.pending["zai"]
		s.mu.Unlock()
		if held && !busy {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the failed automatic read left no back-off")
		}
		time.Sleep(10 * time.Millisecond)
	}

	clock.set(now.Add(30 * time.Second))
	result, _, err := s.RequestMember(context.Background(), member)
	if err != nil || result.Outcome != wire.MemberRefreshStarted {
		t.Fatalf("member refresh held by the automatic back-off: %+v %v", result, err)
	}
	select {
	case manual := <-ran:
		if !manual {
			t.Fatal("the read did not carry the manual mark")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the member refresh did not run")
	}

	// The successful manual read restores the ordinary refresh floor.
	time.Sleep(300 * time.Millisecond)
	result, _, err = s.RequestMember(context.Background(), member)
	if err != nil || result.Outcome == wire.MemberRefreshStarted || result.NotBefore == nil || !result.NotBefore.Equal(now.Add(5*time.Minute+30*time.Second)) {
		t.Fatalf("second push inside the spacing: %+v %v", result, err)
	}
}
