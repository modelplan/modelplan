// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// shownAccount is an account whose verdict shows every window it has.
func shownAccount(ref string, windows ...rows.Window) rows.Account {
	display := rows.QuotaDisplay{State: rows.QuotaStateNormal}
	for _, w := range windows {
		display.Windows = append(display.Windows, rows.QuotaWindowDisplay{ID: w.ID, State: rows.QuotaStateNormal})
	}
	return rows.Account{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: windows, QuotaDisplay: []rows.QuotaDisplay{display}}
}

func planWindow(id string, role rows.Role, left float64, reset time.Time, length int64) rows.Window {
	return rows.Window{ID: id, Role: role, LimitKey: "main", PoolKey: "main", RemainingPercent: &left, ResetsAt: &reset, DurationSeconds: &length}
}

// #4253: the used figure of the present cycle comes from the present reading for every tool; a value per day only for
// Codex and Claude Code, under their local history scope and with recording on.
func TestCockpitQuotaDays(t *testing.T) {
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
	if err := os.MkdirAll(filepath.Dir(history.PacePath(cache)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(history.PacePath(cache), []byte(`{"schemaVersion":1,"since":"2026-11-01T00:00:00Z","cycles":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	codex, claude, cursor, kimi := "0123456789abcdef", "1123456789abcdef", "2123456789abcdef", "3123456789abcdef"
	reset := time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC)
	week := int64(7 * 24 * 3600)
	for _, r := range []struct {
		at   time.Time
		used float64
	}{{now.Add(-27 * time.Hour), 5}, {now.Add(-24 * time.Hour), 9}, {now.Add(-23 * time.Hour), 9}, {now.Add(-11*time.Hour - 30*time.Minute), 10}, {now.Add(-10 * time.Hour), 11},
		{now.Add(-5 * time.Hour), 12}, {now.Add(-time.Hour), 14}} {
		window := quota.Window{Kind: "weekly", WindowMinutes: int(week / 60), UsedPercent: &r.used, ResetsAt: &reset, ObservedAt: r.at}
		err := history.Observe(cache, quota.Report{Accounts: []quota.Account{{Source: "codex", Windows: []quota.Window{window},
			Subscription: &quota.Binding{Ref: codex, Status: "verified", ObservedAt: r.at}}}}, r.at)
		if err != nil {
			t.Fatal(err)
		}
	}
	spark := planWindow("spark", rows.RoleWeekly, 1, reset, week)
	spark.ModelScope = &rows.ModelScope{Models: []string{"unknown"}}
	view := appserver.View{Projection: rows.Projection{Rows: []rows.Row{
		{ID: "codex", Accounts: []rows.Account{shownAccount(codex, planWindow("s", rows.RoleSession, 50, now.Add(time.Hour), 18_000), planWindow("w", rows.RoleWeekly, 86, reset, week), spark)}},
		{ID: "claude", Accounts: []rows.Account{shownAccount(claude, planWindow("cw", rows.RoleWeekly, 70, reset, week))}},
		{ID: "cursor", Accounts: []rows.Account{shownAccount(cursor, planWindow("m", rows.RoleMonthly, 40.04, now.Add(240*time.Hour), 30*86_400))}},
		{ID: "kimi", Accounts: []rows.Account{shownAccount(kimi, planWindow("k", rows.RoleSession, 40, now.Add(time.Hour), 18_000))}},
	}}}
	groups := map[string][]wire.CockpitAccount{}
	for _, row := range view.Projection.Rows {
		ref := *row.Accounts[0].SubscriptionRef
		groups[ref] = []wire.CockpitAccount{{Tool: row.ID, Account: row.Accounts[0]}}
	}
	admission := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory}}
	read := func(ctx context.Context) []wire.CockpitQuotaDays {
		t.Helper()
		data, err := (sharedCockpit{cache: cache}).cockpitHistory(ctx, view, admission, groups)
		if err != nil {
			t.Fatal(err)
		}
		return data.QuotaDays
	}
	if got := read(context.Background()); got != nil {
		t.Fatalf("not negotiated: %+v", got)
	}
	ctx := appserver.WithCockpitQuotaDaysForTest(context.Background())
	got := read(ctx)
	if len(got) != 3 {
		t.Fatalf("one entry per subscription with a weekly or monthly quota: %+v", got)
	}
	four := 4.0
	nine := now.Add(-27 * time.Hour)
	wantDays := []wire.CockpitQuotaDay{
		{Day: "2026-11-01", State: wire.CockpitQuotaDayNoReading},
		{Day: "2026-11-02", State: wire.CockpitQuotaDayNoReading},
		{Day: "2026-11-03", State: wire.CockpitQuotaDayNoReading},
		{Day: "2026-11-04", State: wire.CockpitQuotaDaySince, UsedPercent: &four, Since: &nine},
		{Day: "2026-11-05", Today: true, State: wire.CockpitQuotaDayComplete, UsedPercent: &four},
	}
	if first := got[0]; first.SubscriptionRef != codex || first.Kind != wire.CockpitQuotaWeekly || first.WindowID != "w" ||
		first.UsedPercent != 14 || !reflect.DeepEqual(first.Days, wantDays) {
		t.Fatalf("codex: %+v", first)
	}
	// No local history scope for Claude Code: its figure of the cycle, no days.
	if second := got[1]; second.SubscriptionRef != claude || second.UsedPercent != 30 || len(second.Days) != 0 {
		t.Fatalf("claude without its scope: %+v", second)
	}
	// Another tool gets no daily value, and a monthly quota counts where there is no weekly one.
	if third := got[2]; third.SubscriptionRef != cursor || third.Kind != wire.CockpitQuotaMonthly || third.UsedPercent != 60 || third.Days == nil || len(third.Days) != 0 {
		t.Fatalf("monthly only, other tool: %+v", third)
	}
	// A failed read keeps today's figure only for the same observed window and with local history.
	account := &view.Projection.Rows[0].Accounts[0]
	account.ValueState = rows.ValueStateRetained
	account.LastFailure = &rows.Failure{Code: rows.CodeHTTP401, At: now}
	account.QuotaDisplay[0].State = rows.QuotaStateFailed
	account.QuotaDisplay[0].Cells = []rows.QuotaCell{{WindowID: "s"}, {WindowID: "w"}}
	account.QuotaDisplay[0].Windows[1].State = rows.QuotaStateFailed
	observed := now.Add(-time.Hour)
	account.ObservedAt = &observed
	account.Windows[1].ObservedAt = &observed
	groups[codex][0].Account = *account
	if got := read(ctx); len(got) != 3 || !reflect.DeepEqual(got[0].Days, wantDays[len(wantDays)-1:]) {
		t.Fatalf("today's last reading: %+v", got)
	}
	account.QuotaDisplay[0].Cells[1] = rows.QuotaCell{WindowID: "spark", Scoped: true, PlanWindowID: "w"}
	if got := read(ctx); len(got) != 3 || got[0].WindowID != "w" || !reflect.DeepEqual(got[0].Days, wantDays[len(wantDays)-1:]) {
		t.Fatalf("the retained plan behind a scoped cell: %+v", got)
	}
	account.QuotaDisplay[0].Windows[1].State = rows.QuotaStateStale
	account.QuotaDisplay[0].State = rows.QuotaStateStale
	if got := read(ctx); len(got) != 3 || !reflect.DeepEqual(got[0].Days, wantDays[len(wantDays)-1:]) {
		t.Fatalf("a kept reading after a quiet failure: %+v", got)
	}
	account.QuotaDisplay[0].Windows[1].State = rows.QuotaStateFailed
	account.QuotaDisplay[0].State = rows.QuotaStateFailed
	account.QuotaDisplay[0].Cells[1] = rows.QuotaCell{}
	if got := read(ctx); len(got) != 2 {
		t.Fatalf("no figure after the long window leaves the display: %+v", got)
	}
	account.QuotaDisplay[0].Cells[1] = rows.QuotaCell{WindowID: "w"}
	observed = now.Add(-2 * time.Hour)
	if got := read(ctx); len(got) != 2 {
		t.Fatalf("the ledger ends at a different reading: %+v", got)
	}
	observed = now.Add(-time.Hour)
	t.Setenv("MODELPLAN_HISTORY", "off")
	if got := read(ctx); len(got) != 2 {
		t.Fatalf("no retained figure with recording off: %+v", got)
	}
	account.ValueState = rows.ValueStateCurrent
	account.LastFailure = nil
	account.QuotaDisplay[0].State = rows.QuotaStateNormal
	account.QuotaDisplay[0].Windows[1].State = rows.QuotaStateNormal
	groups[codex][0].Account = *account
	if got := read(ctx); len(got) != 3 || len(got[0].Days) != 0 {
		t.Fatalf("recording off: %+v", got)
	}
}
