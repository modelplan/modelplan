// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestD721KiroNamedMonthlyPoolsWithoutDisplayNames(t *testing.T) {
	d := lcKiro(t)
	bin, _ := fakeKiro(t, `{"success":true,"data":{"billingCycleReset":"2026-11-01","usageBreakdowns":[
		{"resourceType":"AGENTIC_REQUEST","displayName":"Monthly","used":2,"limit":10},
		{"resourceType":"CREDIT","used":5,"limit":10}]}}`)
	t.Setenv("MODELPLAN_KIRO", bin)
	p := lcPaths(t.TempDir())
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeKiroRuntimeUsage, d.at); err != nil {
		t.Fatal(err)
	}
	o := lcObserveAt(p, "kiro", d.source, d.at)
	if o.account == nil || o.row == nil || len(o.row.Accounts) != 1 || len(o.account.Windows) != 2 {
		t.Fatalf("expected two Kiro pools: %+v", o.sources)
	}
	byName := map[string]float64{}
	for _, w := range o.account.Windows {
		byName[w.Limit] = *w.UsedPercent
	}
	if byName["Credits"] != 50 || byName["Agentic requests"] != 20 {
		t.Errorf("the runtime resource types must name the pools: %v", byName)
	}
	keys := map[string]bool{}
	for _, w := range o.row.Accounts[0].Windows {
		keys[w.LimitKey] = true
	}
	if len(keys) != 2 || !keys["kiro_credits"] || !keys["kiro_agentic_requests"] {
		t.Errorf("both monthly limits must have distinct card labels: %v", keys)
	}
}

func TestD721CopilotQuotaFailureIsTransient(t *testing.T) {
	d := lcCopilot(t)
	cache := t.TempDir()
	p := lcPaths(cache)
	if err := d.refresh(p, d.at); err != nil {
		t.Fatal(err)
	}
	d.fault(lcRPCError)
	failedAt := d.at.Add(NativeEvery)
	if err := d.refresh(p, failedAt); err != nil {
		t.Fatal(err)
	}
	r := ReadPermitted(p, failedAt)
	got := replayAccount(r, d.source)
	if got == nil || !got.Stale || !got.ObservedAt.Equal(d.at) || len(got.Windows) != 2 {
		t.Fatal("the failed quota call must keep the old card")
	}
	if state := loadCopilotState(cache); state.ErrorCode != "rpc_error" {
		t.Errorf("quota call error code = %q, want rpc_error", state.ErrorCode)
	}
}

func TestD721DisplayExpiryFollowsEachWindowsOwnClock(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	previous := displayReading{lastGoodAt: now.Add(-time.Hour), windows: []Window{
		{Kind: "weekly", Limit: "one day old", UsedPercent: ptr(float64(10)), ObservedAt: now.Add(-24 * time.Hour), ResetsAt: readerTime(now.Add(72 * time.Hour))},
		{Kind: "weekly", Limit: "still live", UsedPercent: ptr(float64(20)), ObservedAt: now.Add(-23 * time.Hour), ResetsAt: readerTime(now.Add(time.Minute))},
		{Kind: "five_hour", UsedPercent: ptr(float64(30)), ObservedAt: now.Add(-time.Hour), ResetsAt: readerTime(now)},
	}}
	if count := diagnosticWindows(previous.windows, previous.lastGoodAt, now); count != 1 {
		t.Errorf("doctor counted %d windows, want 1", count)
	}
	got := decideDisplay(previous, displayAttempt{}, now, displayBoundary{})
	if len(got.windows) != 1 || got.windows[0].Limit != "still live" || !got.stale {
		t.Fatalf("want only the unreset window observed less than 24 h ago, got %+v", got.windows)
	}
}

func TestD721NativeAndCodexShareTheRetentionCeiling(t *testing.T) {
	t.Run("native", func(t *testing.T) {
		d := lcKiro(t)
		p := lcPaths(t.TempDir())
		if err := d.refresh(p, d.at); err != nil {
			t.Fatal(err)
		}
		for _, elapsed := range []time.Duration{7 * time.Hour, 24 * time.Hour} {
			report := ReadPermitted(p, d.at.Add(elapsed))
			a := replayAccount(report, d.source)
			if elapsed == 24*time.Hour {
				var got string
				for _, s := range report.Sources {
					if s.Source == d.source {
						got = s.Reason
					}
				}
				if got != "last reading older than 24 hours" {
					t.Errorf("stale reason = %q, want the shared 24-hour ceiling", got)
				}
			}
			if elapsed < 24*time.Hour && (a == nil || !a.Stale || len(a.Windows) != 2) || elapsed == 24*time.Hour && a != nil {
				t.Errorf("wrong native retention after %s: %+v", elapsed, a)
			}
		}
	})
	t.Run("codex", func(t *testing.T) {
		isolateHome(t)
		cache := t.TempDir()
		goodAccount(t, cache, acctNow)
		_ = RefreshCodexAccount(context.Background(), cache, failingCodex(t), acctNow.Add(10*time.Minute))
		for _, elapsed := range []time.Duration{7 * time.Hour, 24 * time.Hour} {
			var r Report
			applyAccount(&r, cache, acctNow.Add(elapsed))
			if elapsed < 24*time.Hour && (len(r.Accounts) != 1 || len(r.Accounts[0].Windows) != 1 || r.Accounts[0].Windows[0].Kind != "weekly") || elapsed == 24*time.Hour && len(r.Accounts) != 0 {
				t.Errorf("wrong Codex retention after %s: %d accounts", elapsed, len(r.Accounts))
			}
		}
	})
}

func TestD721PartialRefreshDoesNotRenewLegacyWindow(t *testing.T) {
	firstAt := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	refreshAt := firstAt.Add(23 * time.Hour)
	before := displayReading{lastGoodAt: firstAt, windows: []Window{
		{Kind: "weekly", UsedPercent: ptr(float64(10))},
	}}
	refresh := displayAttempt{ok: true, observedAt: refreshAt, windows: []Window{
		{Kind: "five_hour", UsedPercent: ptr(float64(20)), ObservedAt: refreshAt},
	}}
	after := decideDisplay(before, refresh, refreshAt, displayBoundary{})
	got := decideDisplay(after, displayAttempt{}, firstAt.Add(24*time.Hour), displayBoundary{})
	if len(got.windows) != 1 || got.windows[0].Kind != "five_hour" {
		t.Fatalf("a partial refresh renewed the legacy weekly window: %d windows", len(got.windows))
	}
}
