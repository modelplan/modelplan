// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestCockpitPastQuotaWeeks(t *testing.T) {
	const ref = "0123456789abcdef"
	const source = "codex"
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	view := history.PaceView{OK: true, Recording: true, Now: now}
	for i := -1; i < 15; i++ {
		reset := now.Add(-time.Duration(i) * 7 * 24 * time.Hour)
		c := history.PaceCycle{Source: source, SubscriptionRef: ref, Plan: "plus", Kind: "weekly",
			WindowMinutes: 10080, ResetsAt: reset, FirstObservedAt: reset.Add(-6 * 24 * time.Hour),
			LastObservedAt: reset.Add(-time.Hour), Readings: 2, LastUsed: 60}
		if i < 3 {
			c.LastUsed = 99.6
		}
		if i >= 10 {
			c.LastUsed = 100
		}
		view.Ledger.Cycles = append(view.Ledger.Cycles, c)
	}
	left := 40.0
	account := rows.Account{Plan: rows.Plan{ID: "plus", Name: &rows.Name{EN: "Plus"}},
		Windows: []rows.Window{{Role: rows.RoleWeekly, PoolKey: "main", LimitKey: "main", RemainingPercent: &left}}}
	project := func(a rows.Account) *wire.CockpitPastQuotaWeeks {
		t.Helper()
		got := cockpitCycles(view.GroupsShowing(cockpitCycleScan), map[string]string{source: ref}, map[string]bool{source: true},
			map[string][]wire.CockpitAccount{ref: {{Tool: source, Account: a}}}, nil)
		if len(got) != 1 {
			t.Fatalf("groups = %+v", got)
		}
		return got[0].PastQuotaWeeks
	}
	if got := project(account); got == nil || got.State != "some_ran_out" || got.Counted != 10 ||
		got.RanOut != 3 || got.Lasted != 7 || got.AverageLeft == nil || *got.AverageLeft != 40 {
		t.Fatalf("ten newest closed weeks = %+v", got)
	}
	// Only two closed weeks belong to the new plan. The old plan has thirteen.
	for i := range view.Ledger.Cycles[:3] {
		view.Ledger.Cycles[i].Plan = "pro"
	}
	if got := project(account); got != nil {
		t.Fatalf("different plan = %+v", got)
	}
	account.Plan = rows.Plan{ID: "pro", Name: &rows.Name{EN: rows.PlanLabel(source, "pro")}}
	if got := project(account); got == nil || got.State != "insufficient" || got.Counted != 2 || got.RanOut != 2 || got.Lasted != 0 {
		t.Fatalf("new plan = %+v", got)
	}
	api := account
	api.Kind = rows.AccountKindAPI
	if got := project(api); got != nil {
		t.Fatalf("API account = %+v", got)
	}
	account.Windows[0].RemainingPercent = nil
	if got := project(account); got != nil {
		t.Fatalf("no percentage = %+v", got)
	}
	account.Windows[0].RemainingPercent = &left
	account.Windows[0].Role = rows.RoleMonthly
	if got := project(account); got != nil {
		t.Fatalf("monthly only = %+v", got)
	}
}

// historyLedger: the same synthetic ledger as the snapshot tests, stamped for the fresh store.
func historyLedger(t *testing.T, epoch string, now time.Time) speed.PerfLedger {
	i := func(n int64) *int64 { return &n }
	return speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-30 * 24 * time.Hour), Rows: []speed.PerfRow{
		{GrantEpoch: &speed.GrantEpoch{StoreEpoch: epoch}, Day: now.Add(-24 * time.Hour).Format("2006-01-02"), Source: "codex", Model: "gpt-5.3",
			TokenKinds:       speed.TokenKinds{InputTokens: i(1000), CacheReadTokens: i(4000), CacheWriteTokens: i(500)},
			ObservedRequests: 10, ObservedOutputTokens: 2000, EligibleRequests: 6, EligibleOutputTokens: 1200, GenMs: 20000},
		{GrantEpoch: &speed.GrantEpoch{StoreEpoch: epoch}, Day: now.Add(-16 * 24 * time.Hour).Format("2006-01-02"), Source: "codex", Model: "gpt-5.3",
			TokenKinds:       speed.TokenKinds{InputTokens: i(500), CacheReadTokens: i(500)},
			ObservedRequests: 5, ObservedOutputTokens: 1000, EligibleRequests: 5, EligibleOutputTokens: 1000, GenMs: 25000},
		{GrantEpoch: &speed.GrantEpoch{StoreEpoch: epoch}, Day: now.Format("2006-01-02"), Source: "claude-code", Model: "sonnet",
			TokenKinds:       speed.TokenKinds{InputTokens: i(200)},
			ObservedRequests: 4, ObservedOutputTokens: 500, EligibleRequests: 4, EligibleOutputTokens: 400, GenMs: 8000},
		{GrantEpoch: &speed.GrantEpoch{StoreEpoch: epoch}, Day: now.Add(-2 * 24 * time.Hour).Format("2006-01-02"), Source: "claude-code", Model: "opus",
			TokenKinds:       speed.TokenKinds{InputTokens: i(100), CacheReadTokens: i(900), CacheWriteTokens: i(100)},
			ObservedRequests: 3, ObservedOutputTokens: 300, EligibleRequests: 2, EligibleOutputTokens: 200, GenMs: 10000},
	}}
}

// boundFixtureSessions supplies the session identity underlying synthetic source rows.
func boundFixtureSessions(rows []speed.PerfRow, refs map[string]string) []speed.PerfSession {
	var sessions []speed.PerfSession
	for i, row := range rows {
		ref := refs[row.Source]
		if ref == "" || row.Origin == speed.OriginImport {
			continue
		}
		at, _ := time.ParseInLocation(time.DateOnly, row.Day, time.Local)
		kinds := row.TokenKinds
		sessions = append(sessions, speed.PerfSession{GrantEpoch: row.GrantEpoch, Ref: fmt.Sprintf("%016x", i+1), Key: fmt.Sprint(i), Source: row.Source, SubscriptionRef: ref, FirstAt: at, LastAt: at, Days: []speed.SessionDay{{Day: row.Day, Model: row.Model, Kinds: &kinds, ObservedRequests: row.ObservedRequests, ObservedOutputTokens: row.ObservedOutputTokens}}})
	}
	return sessions
}

func writeHistoryLedger(t *testing.T, cache string, ledger speed.PerfLedger) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0o700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestCockpitHistoryBindsWindowsAndRanks(t *testing.T) {
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := cockpitHistoryNow()
	cache := t.TempDir()
	writeHistoryLedger(t, cache, historyLedger(t, state.StoreEpoch, now))
	refA, refB := "0123456789abcdef", "fedcba9876543210"
	view := appserver.View{PublicModels: []digest.Model{{ID: "gpt-5.3"}, {ID: "sonnet"}, {ID: "opus"}}, QuotaReport: quota.Report{Accounts: []quota.Account{
		{Source: "codex", Subscription: &quota.Binding{Ref: refA, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}},
		{Source: "claude-code", Subscription: &quota.Binding{Ref: refB, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}},
	}}}
	stamp := appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}
	admission := queries.CockpitAdmission{Stamp: stamp, Scopes: []string{consent.ScopeClaudeLocalHistory, consent.ScopeCodexLocalHistory}}
	groups := map[string][]wire.CockpitAccount{refA: {}, refB: {}}
	data, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, admission, groups)
	if err != nil {
		t.Fatal(err)
	}
	if data.Version != 1 || data.Coverage != "local-history" || !strings.Contains(strings.Join(data.Sources, ","), "local-history") {
		t.Fatalf("header: %+v", data)
	}
	if len(data.Subscriptions) != 2 || data.Subscriptions[0].SubscriptionRef != refA || len(data.Subscriptions[0].Sources) != 1 {
		t.Fatalf("subscriptions: %+v", data.Subscriptions)
	}
	codex := data.Subscriptions[0].Sources[0]
	if codex.Source != "codex" || codex.BindingBasis != "session-binding" {
		t.Fatalf("binding basis: %+v", codex)
	}
	if codex.Recent30d.OutputTokens != 0 {
		t.Fatal("sessionless source history assigned to subscription")
	}
	// Source timing is still available on the original source view, without account attribution.
	sourceView := speed.PerfView{Ledger: historyLedger(t, state.StoreEpoch, now), OK: true, Now: now}
	windows := sourceView.HistoryWindows()
	w7, w30 := windows[1].Recent7d, windows[1].Recent30d
	ratio7 := float64(*w7.CacheReadTokens) / float64(*w7.CacheReadTokens+*w7.InputTokens)
	ratio30 := float64(*w30.CacheReadTokens) / float64(*w30.CacheReadTokens+*w30.InputTokens)
	if *w7.InputTokens != 1000 || *w7.CacheReadTokens != 4000 || w7.ObservedOutputTokens != 2000 || ratio7 != 0.8 || float64(w7.EligibleOutputTokens)/(float64(w7.GenMs)/1000) != 60 {
		t.Fatalf("codex 7d: %+v", w7)
	}
	if w30.CacheWriteTokens != nil || *w30.CacheReadTokens != 4500 || ratio30 != 0.75 || math.Round(float64(w30.EligibleOutputTokens)/(float64(w30.GenMs)/1000)*10)/10 != 48.9 {
		t.Fatalf("codex 30d keeps unknown cache write: %+v", w30)
	}
	// claude-code's unknown cache sums stay null on the wire, never zero.
	b, _ := json.Marshal(data.Subscriptions[1].Sources[0].Recent7d)
	if !strings.Contains(string(b), `"cacheReadTokens":null`) || !strings.Contains(string(b), `"cacheHitRatio":null`) || strings.Contains(string(b), `"cacheReadTokens":0`) {
		t.Fatalf("claude-code 7d: %s", b)
	}
	if data.Models.Recent7d.Entities != 3 || data.Models.Recent7d.Top[0].Name != "gpt-5.3" || data.Models.Recent7d.Top[0].ObservedOutputTokens != 2000 {
		t.Fatalf("model ranking: %+v", data.Models.Recent7d)
	}
	if data.Tools.Recent7d.Entities != 2 || data.Tools.Recent7d.Top[0].Name != "codex" || data.Tools.Recent7d.Top[0].Share != 0.714 {
		t.Fatalf("tool ranking: %+v", data.Tools.Recent7d)
	}

	// An ambiguous binding withholds the subscription windows; rankings stay unattributed.
	view.QuotaReport.Accounts = append(view.QuotaReport.Accounts, quota.Account{Source: "claude-code",
		Subscription: &quota.Binding{Ref: "1111111111111111", Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}})
	data, err = (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, admission, groups)
	if err != nil || len(data.Subscriptions) != 1 || len(data.Subscriptions[0].Sources) != 1 || data.Subscriptions[0].Sources[0].Source != "codex" {
		t.Fatalf("ambiguous source attributed: %+v, %v", data.Subscriptions, err)
	}
	// A source whose scope the client did not grant contributes nowhere.
	data, err = (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, queries.CockpitAdmission{Stamp: stamp, Scopes: []string{consent.ScopeCodexLocalHistory}}, groups)
	if err != nil || len(data.Subscriptions) != 1 || data.Tools.Recent7d.Entities != 1 || data.Tools.Recent7d.Top[0].Name != "codex" {
		t.Fatalf("unconsented source leaked: %+v, %v", data.Tools, err)
	}
	// The stale fence is rejected.
	stale := admission
	stale.Stamp.Generation++
	if _, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, stale, groups); err == nil {
		t.Fatal("stale fence accepted")
	}
}

func TestCockpitHistoryWithoutLedgerOrRecording(t *testing.T) {
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := cockpitHistoryNow()
	stamp := appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}
	admission := queries.CockpitAdmission{Stamp: stamp, Scopes: []string{consent.ScopeCodexLocalHistory}}
	missing, err := (sharedCockpit{cache: t.TempDir()}).cockpitHistory(context.Background(), appserver.View{}, admission, nil)
	if err != nil || missing.Coverage != "unavailable" || len(missing.Subscriptions) != 0 || missing.Models.Recent7d.Entities != 0 {
		t.Fatalf("missing ledger: %+v, %v", missing, err)
	}
	cache := t.TempDir()
	writeHistoryLedger(t, cache, speed.PerfLedger{SchemaVersion: 1, Rows: []speed.PerfRow{}})
	unstarted, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), appserver.View{}, admission, nil)
	if err != nil || unstarted.Coverage != "unavailable" {
		t.Fatalf("ledger without since: %+v, %v", unstarted, err)
	}
	writeHistoryLedger(t, cache, speed.PerfLedger{SchemaVersion: 1, Since: now, Rows: []speed.PerfRow{}})
	empty, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), appserver.View{}, admission, nil)
	if err != nil || empty.Coverage != "local-history" || len(empty.Subscriptions) != 0 || len(empty.Sources) != 1 {
		t.Fatalf("empty ledger: %+v, %v", empty, err)
	}
}

func TestCockpitHistoryRecordingOff(t *testing.T) {
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "off")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := cockpitHistoryNow()
	cache := t.TempDir()
	writeHistoryLedger(t, cache, historyLedger(t, state.StoreEpoch, now))
	admission := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory}}
	data, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), appserver.View{}, admission, nil)
	if err != nil || data.Coverage != "recording-off" || len(data.Subscriptions) != 0 || data.Models.Recent7d.Entities != 0 || data.Tools.Recent7d.Entities != 0 {
		t.Fatalf("recording off: %+v, %v", data, err)
	}
}

func TestReadCockpitOmitsHistoryWithoutNegotiation(t *testing.T) {
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := cockpitHistoryNow()
	cache := t.TempDir()
	writeHistoryLedger(t, cache, historyLedger(t, state.StoreEpoch, now))
	ref := "0123456789abcdef"
	view := appserver.View{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory},
		QuotaReport: quota.Report{Accounts: []quota.Account{{Source: "codex", Subscription: &quota.Binding{Ref: ref, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}}}}}
	source := sharedCockpit{backend: cockpitViewBackend{view: view}, cache: cache}
	admission, err := source.AdmitCockpit(context.Background(), view.Stamp)
	if err != nil {
		t.Fatal(err)
	}
	data, err := source.ReadCockpit(context.Background(), admission)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(data)
	if strings.Contains(string(b), `"history"`) {
		t.Fatal("client without cockpitHistoryV1 received history")
	}
}

// #2271: the notice belongs to the tool row. An account without a bound subscription, and a row with
// no account yet, explain their empty history too, and neither gains subscription history (#2375).
func TestReadCockpitExplainsEmptyHistoryWithoutBoundSubscription(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	ref := "0123456789abcdef"
	view := appserver.View{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory},
		Projection: rows.Projection{RowsVersion: rows.Version, Rows: []rows.Row{
			{ID: "copilot", Accounts: []rows.Account{{}}},
			{ID: "grok", Accounts: []rows.Account{{SubscriptionRef: &ref}, {}}},
			{ID: "kimi"},
			{ID: "codex", Accounts: []rows.Account{{}}}, // no local-history reader, so no notice
		}}}
	source := sharedCockpit{backend: cockpitViewBackend{view: view}, cache: t.TempDir()}
	ctx := appserver.WithCockpitHistoryForTest(context.Background())
	admission, err := source.AdmitCockpit(ctx, view.Stamp)
	if err != nil {
		t.Fatal(err)
	}
	data, err := source.ReadCockpit(ctx, admission)
	if err != nil {
		t.Fatal(err)
	}
	want := []wire.CockpitProviderHistory{{Tool: "copilot", Availability: "consent_required"},
		{Tool: "grok", Availability: "consent_required"}, {Tool: "kimi", Availability: "consent_required"}}
	if data.History == nil || !slices.Equal(data.History.ProviderHistory, want) {
		t.Fatalf("history notices: %+v", data.History)
	}
	if len(data.History.Subscriptions) != 0 {
		t.Fatalf("unbound history gained a subscription: %+v", data.History.Subscriptions)
	}
}

func TestCockpitProviderHistoryRequiresIndependentConsent(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	toolRows := []rows.Row{{ID: "antigravity"}}
	statuses := cockpitProviderHistory(t.TempDir(), toolRows, []string{consent.ScopeAntigravityRuntimeUsage}, consent.Capture(), time.Now())
	if len(statuses) != 1 || statuses[0].Tool != "antigravity" || statuses[0].Availability != "consent_required" {
		t.Fatalf("history status: %+v", statuses)
	}
}

// #2991: the cockpit says what the reader found: no reader, a read store without a record, or records that the usage
// totals leave out, because those sum the history ledgers and this tool's records are not in one.
func TestCockpitProviderHistoryNamesReadAndUncountedRecords(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("GROK_HOME", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeGrokLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	now, cache := time.Now(), t.TempDir()
	session := filepath.Join(home, ".grok", "sessions", "project", "session")
	if err := os.MkdirAll(session, 0o700); err != nil {
		t.Fatal(err)
	}
	stamp := now.Add(-time.Hour).UTC().Format(time.RFC3339)
	for name, body := range map[string]string{
		"summary.json": `{"info":{},"created_at":"` + stamp + `","num_messages":1}`,
		"usage.json":   `{"turns":[{"turnNumber":1,"endedAt":"` + stamp + `","modelUsage":{"grok-test":{"inputTokens":10,"outputTokens":2}}}]}`,
	} {
		if err := os.WriteFile(filepath.Join(session, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if r := localusage.ProductionHistory(home, cache, "grok", false, now); r.Availability != "ok" || len(r.Rows) == 0 {
		t.Fatalf("grok read: %+v", r)
	}
	toolRows := []rows.Row{{ID: "kiro"}, {ID: "grok"}, {ID: "codex"}}
	statuses := func(at time.Time) []wire.CockpitProviderHistory {
		return cockpitProviderHistory(cache, toolRows, []string{consent.ScopeGrokLocalHistory}, consent.Capture(), at)
	}
	want := []wire.CockpitProviderHistory{{Tool: "grok", Availability: "not_counted"}, {Tool: "kiro", Availability: "not_offered"}}
	if got := statuses(now); !slices.Equal(got, want) {
		t.Fatalf("records exist: %+v", got)
	}
	want[0].Availability = "empty"
	if got := statuses(now.AddDate(0, 0, 32)); !slices.Equal(got, want) {
		t.Fatalf("no record in the range: %+v", got)
	}
}
