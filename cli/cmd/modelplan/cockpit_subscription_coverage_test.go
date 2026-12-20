// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// F03 (audit 2026-12-14): a month of Codex history must not make Claude's range look complete when Claude history
// was granted today. Invariant: a subscription range is "measured" only when every source it counts has history
// covering the whole range under its current grant and clear boundary; otherwise it is "not-reported".
func TestD794_F03_SubscriptionUsageCoverageIsPerSource(t *testing.T) {
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	now := cockpitHistoryNow()
	grantedToday := now.Add(-2 * time.Hour) // Claude history granted 10:00 today
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		s.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: grantedToday}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch}
	row := func(back int, source, model string, out int64) speed.PerfRow {
		return speed.PerfRow{GrantEpoch: epoch, Day: now.AddDate(0, 0, -back).Format("2006-01-02"), Source: source, Model: model,
			ObservedRequests: 1, ObservedOutputTokens: out, EligibleRequests: 1, EligibleOutputTokens: out, GenMs: 1000}
	}
	cache := t.TempDir()
	ledger := speed.PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -40), Rows: []speed.PerfRow{
		row(20, "codex", "gpt-5.3", 700),
		row(1, "codex", "gpt-5.3", 300),
		row(0, "claude-code", "sonnet", 50), // the one Claude session, after the grant
	}}
	refCodex, refClaude := "0123456789abcdef", "fedcba9876543210"
	ledger.Sessions = boundFixtureSessions(ledger.Rows, map[string]string{"codex": refCodex, "claude-code": refClaude})
	writeHistoryLedger(t, cache, ledger)
	view := appserver.View{PublicModels: []digest.Model{{ID: "gpt-5.3"}, {ID: "sonnet"}}, QuotaReport: quota.Report{Accounts: []quota.Account{
		{Source: "codex", Subscription: &quota.Binding{Ref: refCodex, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}},
		{Source: "claude-code", Subscription: &quota.Binding{Ref: refClaude, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}},
	}}}
	groups := map[string][]wire.CockpitAccount{refCodex: {}, refClaude: {}}
	adm := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation},
		Scopes: []string{consent.ScopeCodexLocalHistory, consent.ScopeClaudeLocalHistory}}
	data, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, adm, groups)
	if err != nil {
		t.Fatal(err)
	}
	usage := map[string]*wire.CockpitSubscriptionUsage{}
	for _, sub := range data.Subscriptions {
		usage[sub.SubscriptionRef] = sub.Usage
	}
	codex, claude := usage[refCodex], usage[refClaude]
	if codex == nil || claude == nil {
		t.Fatalf("subscriptions = %+v", data.Subscriptions)
	}
	if codex.Recent30d.State != "measured" || codex.Recent30d.Tokens != 1000 || codex.Today.State != "measured" || codex.Today.Tokens != 0 {
		t.Fatalf("codex (covered for 40 days) = %+v", codex)
	}
	// Claude's history starts at 10:00 today: the morning, the week and the month before it are unseen.
	for name, r := range map[string]wire.CockpitRangeUsage{"today": claude.Today, "7d": claude.Recent7d, "30d": claude.Recent30d} {
		if r.State != "not-reported" {
			t.Errorf("claude %s = %+v, want not-reported (granted today; Codex coverage must not stand in)", name, r)
		}
	}
}

// AUD-03: the long ledger covers a month, but perf.json, whose rows the cost totals are summed from, has shed its
// oldest rows. A range that lost some is not reported as a complete total; a range the rows still hold is unchanged.
func TestCockpitSubscriptionUsageWithholdsATotalFromTrimmedCostRows(t *testing.T) {
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../../testdata/cost-fixture/independent-cost.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Requests map[string]struct {
			Model                                                        string
			Input, CacheRead, CacheWrite, Output, Reasoning, TotalTokens int64
		}
		Window struct {
			Days []struct {
				DayOffset int
				Requests  []string
			}
			Expected map[string]struct{ Tokens int64 }
		}
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	now, epoch := cockpitHistoryNow(), &speed.GrantEpoch{StoreEpoch: state.StoreEpoch}
	var kept []speed.PerfRow // oldest first, as perf.json keeps them
	var long []speed.Daily
	for i := len(fixture.Window.Days) - 1; i >= 0; i-- {
		d := fixture.Window.Days[i]
		for _, name := range d.Requests {
			r := fixture.Requests[name]
			total, output := r.TotalTokens, r.Output+r.Reasoning
			day := now.AddDate(0, 0, -d.DayOffset).Format("2006-01-02")
			kept = append(kept, speed.PerfRow{GrantEpoch: epoch, Day: day, Source: "codex", Model: name, ObservedRequests: 1, ObservedOutputTokens: output,
				TokenKinds: speed.TokenKinds{InputTokens: &r.Input, CacheReadTokens: &r.CacheRead, CacheWriteTokens: &r.CacheWrite, TotalTokens: &total}})
			long = append(long, speed.Daily{Day: day, Source: "codex", Model: name, ObservedRequests: 1, ObservedOutputTokens: output})
		}
	}
	ref := "0123456789abcdef"
	view := appserver.View{PublicModels: []digest.Model{{ID: "alpha", Price: &digest.Price{Input: 2, Output: 10}}}, QuotaReport: quota.Report{Accounts: []quota.Account{
		{Source: "codex", Subscription: &quota.Binding{Ref: ref, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}},
	}}}
	expected := fixture.Window.Expected
	for name, tc := range map[string]struct {
		shed               int
		today, week, month int64 // -1: not reported
		grown              bool  // the long ledger counts no more than the rows that stayed (macrevb-1866-1)
	}{
		"nothing lost in the range":   {1, expected["today"].Tokens, expected["last7d"].Tokens, expected["last30d"].Tokens, false},
		"the month lost a day":        {2, expected["today"].Tokens, expected["last7d"].Tokens, -1, false},
		"a day was cut in two":        {3, expected["today"].Tokens, -1, -1, false},
		"a day was cut and grew":      {3, expected["today"].Tokens, -1, -1, true},
		"today itself was cut in two": {5, -1, -1, -1, false},
	} {
		t.Run(name, func(t *testing.T) {
			cache := t.TempDir()
			since := now.AddDate(0, 0, -60)
			ledger, counted := speed.PerfLedger{SchemaVersion: 1, Since: since, Rows: kept[tc.shed:]}, long
			if tc.grown {
				ledger.Shed, counted = []speed.ShedDay{{Day: kept[tc.shed-1].Day, Source: "codex"}}, long[tc.shed:]
			}
			ledger.Sessions = boundFixtureSessions(ledger.Rows, map[string]string{"codex": ref})
			writeHistoryLedger(t, cache, ledger)
			b, _ := json.Marshal(speed.LongLedger{SchemaVersion: 1, Since: since, Rows: counted})
			if err := os.WriteFile(speed.LongPath(cache), b, 0o600); err != nil {
				t.Fatal(err)
			}
			data, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, queries.CockpitAdmission{
				Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory}},
				map[string][]wire.CockpitAccount{ref: {}})
			if err != nil || data.Cost == nil || len(data.Subscriptions) != 1 {
				t.Fatalf("history = %+v (%v)", data, err)
			}
			u := data.Subscriptions[0].Usage
			for _, r := range []struct {
				name string
				got  wire.CockpitRangeUsage
				want int64
			}{{"today", u.Today, tc.today}, {"7d", u.Recent7d, tc.week}, {"30d", u.Recent30d, tc.month}} {
				if r.want < 0 && r.got.State != "not-reported" || r.want >= 0 && (r.got.State != "measured" || r.got.Unit != "total" || r.got.Tokens != r.want) {
					t.Errorf("%s = %+v, want %d tokens (-1: not reported)", r.name, r.got, r.want)
				}
			}
		})
	}
}

// The other boundary: a clear of one tool's history leaves only that tool's ranges partial.
func TestCockpitSubscriptionUsageClearedSourceIsPartialUntilCovered(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.Local)
	h := usageHistory("2026-09-20", boundSub("00000000000000a1", "codex"), boundSub("00000000000000a2", "claude-code"))
	// claude-code cleared yesterday at 15:00: covered whole from today on.
	cockpitSubscriptionUsage(&h, map[string]string{"codex": "2026-09-20", "claude-code": "2026-11-04"}, nil, now)
	codex, claude := h.Subscriptions[0].Usage, h.Subscriptions[1].Usage
	if codex.Recent30d.State != "measured" || codex.Recent30d.Tokens != 0 {
		t.Fatalf("covered codex = %+v, want measured zero", codex.Recent30d)
	}
	if claude.Today.State != "measured" || claude.Recent7d.State != "not-reported" || claude.Recent30d.State != "not-reported" {
		t.Fatalf("cleared claude = %+v", claude)
	}
}

// One subscription counting two sources is measured only when both cover the range.
func TestCockpitSubscriptionUsageNeedsEveryContributingSourceCovered(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.Local)
	h := usageHistory("2026-09-20", boundSub("00000000000000a1", "codex", "opencode"))
	h.Daily = append(h.Daily, wire.CockpitSourceBucket{At: "2026-11-03", Source: "codex", Origin: "live", ObservedOutputTokens: 9})
	cockpitSubscriptionUsage(&h, map[string]string{"codex": "2026-09-20", "opencode": "2026-11-02"}, nil, now)
	u := h.Subscriptions[0].Usage
	if u.Today.State != "measured" || u.Recent7d.State != "not-reported" || u.Recent30d.State != "not-reported" {
		t.Fatalf("mixed coverage = %+v", u)
	}
	// A source with no coverage at all never reports a zero.
	none := usageHistory("2026-09-20", boundSub("00000000000000a1", "codex", "opencode"))
	cockpitSubscriptionUsage(&none, map[string]string{"codex": "2026-09-20"}, nil, now)
	if r := none.Subscriptions[0].Usage.Today; r.State != "not-reported" {
		t.Fatalf("uncovered source today = %+v", r)
	}
}
