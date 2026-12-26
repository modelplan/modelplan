// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/netproxy"
)

func TestFirstReadPauseAfterTimeouts(t *testing.T) {
	p := claudeTestPaths(t)
	productionConsent(t, "claude", true)
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	calls := 0
	client := nativeClient
	t.Cleanup(func() { nativeClient = client })
	nativeClient = &http.Client{Transport: readerFixtureRoundTripper(func(*http.Request) (*http.Response, error) {
		calls++
		return nil, context.DeadlineExceeded
	})}
	read := func(at time.Time) {
		t.Helper()
		if err := ExecuteScopeRefresh(context.Background(), p, scope, at); err != nil {
			t.Fatal(err)
		}
	}
	at := claudeTestNow
	for i := range FirstReadLimit {
		read(at)
		if calls != i+1 || loadFirstRead(p.Cache, "claude").Failures != i+1 {
			t.Fatalf("attempt %d: %d requests, record %+v", i+1, calls, loadFirstRead(p.Cache, "claude"))
		}
		if i+1 < FirstReadLimit {
			at = at.Add(time.Hour)
		}
	}
	if !FirstReadPaused(p, "claude") {
		t.Fatal("five timeouts did not pause automatic reading")
	}
	// The public publication check received a complete 304 after the fifth timeout.
	ctx := netproxy.WithAnswerObserver(context.Background(), func() {
		p.NetworkAnsweredAt = at.Add(time.Second)
	})
	netproxy.ObserveResponse(ctx, &http.Response{StatusCode: http.StatusNotModified})
	floor := at.Add(readerFloor)
	plan, err := PlanScopeRefresh(p, scope, floor)
	if err != nil || !plan.Early || !plan.Paused || NativeDue(p, floor) {
		t.Errorf("public answer: plan %+v, error %v, due %v", plan, err, NativeDue(p, floor))
	}
	read(floor)
	if calls != FirstReadLimit {
		t.Fatalf("public answer led to %d requests, want %d", calls, FirstReadLimit)
	}

	p.NetworkReturnedAt = floor.Add(time.Second)
	plan, err = PlanScopeRefresh(p, scope, p.NetworkReturnedAt)
	if err != nil || plan.Paused || !NativeDue(p, p.NetworkReturnedAt) {
		t.Fatalf("system return: plan %+v, error %v, due %v", plan, err, NativeDue(p, p.NetworkReturnedAt))
	}
	read(p.NetworkReturnedAt)
	if calls != FirstReadLimit+1 {
		t.Fatalf("system return led to %d requests, want %d", calls, FirstReadLimit+1)
	}
	later := floor.Add(2 * time.Hour)
	plan, err = PlanScopeRefresh(p, scope, later)
	if err != nil || !plan.Paused || NativeDue(p, later) {
		t.Fatalf("after retry: plan %+v, error %v, due %v", plan, err, NativeDue(p, later))
	}
	read(later)
	if calls != FirstReadLimit+1 {
		t.Fatalf("reused system return led to %d requests", calls)
	}
}
