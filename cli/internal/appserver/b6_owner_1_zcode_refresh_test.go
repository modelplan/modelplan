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

func TestB6Owner1RefreshOfUnavailableZCodeCardDispatchesTheSelectedSource(t *testing.T) {
	const scope = consent.ScopeZaiAccountUsageAPIKey
	const ref = "0123456789abcdef"
	backend, paths, _ := refreshFixture(t, scope)
	t.Setenv("Z_AI_API_KEY", "fixture-key")
	backend.view.Projection.Rows = []rows.Row{{ID: "zai", State: rows.StateFailed, Accounts: []rows.Account{{Route: rows.RouteUnknown, SubscriptionRef: ptrString(ref), ValueState: rows.ValueStateNone}}}}
	ran := make(chan string, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error {
			ran <- scope
			return nil
		}})
	t.Cleanup(s.Close)
	got, _, err := s.RequestMember(context.Background(), wire.RefreshMember{RowID: "zai", Route: rows.RouteUnknown, SubscriptionRef: ref})
	if err != nil || got.Outcome != wire.MemberRefreshStarted {
		t.Fatalf("unavailable card retry: %+v, %v", got, err)
	}
	select {
	case got := <-ran:
		if got != scope {
			t.Fatalf("wrong scope: %s", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("refresh was queued without dispatching the source")
	}
}

func TestB6Owner1UnavailableZCodeRetryRequiresTheCurrentSingleton(t *testing.T) {
	const scope = consent.ScopeZaiAccountUsageAPIKey
	backend, paths, _ := refreshFixture(t, scope)
	t.Setenv("Z_AI_API_KEY", "fixture-key")
	unavailable := rows.Account{Route: rows.RouteUnknown, ValueState: rows.ValueStateNone}
	backend.view.Projection.Rows = []rows.Row{{ID: "zai", State: rows.StateFailed, Accounts: []rows.Account{unavailable, unavailable}}}
	ran := make(chan string, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error {
			ran <- scope
			return nil
		}})
	t.Cleanup(s.Close)
	request := wire.RefreshMember{RowID: "zai", Route: rows.RouteUnknown}
	if got, _, err := s.RequestMember(context.Background(), request); err != nil || got.Outcome != wire.MemberRefreshDeferred {
		t.Fatalf("ambiguous reference-free retry: %+v, %v", got, err)
	}
	backend.view.Projection.Rows[0].Accounts = []rows.Account{unavailable}
	stale := request
	stale.SubscriptionRef = "0123456789abcdef"
	if got, _, err := s.RequestMember(context.Background(), stale); err != nil || got.Outcome != wire.MemberRefreshDeferred {
		t.Fatalf("obsolete reference retry: %+v, %v", got, err)
	}
	if got, _, err := s.RequestMember(context.Background(), request); err != nil || got.Outcome != wire.MemberRefreshStarted {
		t.Fatalf("reference-free singleton retry: %+v, %v", got, err)
	}
	select {
	case got := <-ran:
		if got != scope {
			t.Fatalf("wrong scope: %s", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("reference-free retry did not dispatch")
	}
}
