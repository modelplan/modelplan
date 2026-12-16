// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func emptyAdmission() consent.Admission {
	return consent.NewAdmission(consent.Empty(), consent.Automatic)
}

func TestWholeDayFromStartsAfterAPartialDay(t *testing.T) {
	oldLocal := time.Local
	time.Local = time.FixedZone("UTC-8", -8*3600)
	t.Cleanup(func() { time.Local = oldLocal })
	for _, c := range []struct {
		at   time.Time
		want string
	}{
		{time.Time{}, ""},
		{time.Date(2026, 11, 5, 8, 0, 0, 0, time.UTC), "2026-11-05"},  // local midnight: the day is whole
		{time.Date(2026, 11, 5, 18, 0, 0, 0, time.UTC), "2026-11-06"}, // 10:00 local: that day is partial
		{time.Date(2026, 11, 5, 7, 59, 0, 0, time.UTC), "2026-11-05"}, // 23:59 local on the 4th
	} {
		if got := wholeDayFrom(c.at); got != c.want {
			t.Errorf("wholeDayFrom(%v) = %q, want %q", c.at, got, c.want)
		}
	}
}

func TestSourceCoverageFromIsPerSource(t *testing.T) {
	oldLocal := time.Local
	time.Local = time.UTC
	t.Cleanup(func() { time.Local = oldLocal })
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	since := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	live := PerfView{OK: true, Now: now, Ledger: PerfLedger{Since: since}}
	state := consent.Empty()
	state.StoreEpoch = "e1"
	if state.Scopes == nil {
		state.Scopes = map[string]consent.Record{}
	}
	state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	state.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: now.Add(-2 * time.Hour)}
	adm := consent.NewAdmission(state, consent.Automatic)
	epoch := currentEpoch(adm, "codex")
	if epoch == nil {
		t.Fatal("fixture admission has no current epoch")
	}
	imp := ImportLedger{Coverage: map[string]Span{
		"codex":       {From: time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC), Through: since, Epoch: epoch},
		"claude-code": {From: time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC), Through: since, Epoch: epoch},
	}}
	// Live only, no grant time: the ledger start.
	if got := SourceCoverageFrom(live, ImportLedger{}, adm, Cleared{}, "codex"); got != "2026-10-01" {
		t.Fatalf("codex live only = %q", got)
	}
	// A contiguous import reaches back further.
	if got := SourceCoverageFrom(live, imp, adm, Cleared{}, "codex"); got != "2026-08-01" {
		t.Fatalf("codex with import = %q", got)
	}
	// Claude granted today at 10:00: its import ended at the ledger's Since, a month before the grant, so it does not
	// count; today is partial, so coverage starts tomorrow, whatever codex has.
	if got := SourceCoverageFrom(live, imp, adm, Cleared{}, "claude-code"); got != "2026-11-06" {
		t.Fatalf("claude-code granted today = %q", got)
	}
	// A span from another grant does not count.
	stale := ImportLedger{Coverage: map[string]Span{"codex": {From: time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC), Through: since, Epoch: &GrantEpoch{StoreEpoch: "old"}}}}
	if got := SourceCoverageFrom(live, stale, adm, Cleared{}, "codex"); got != "2026-10-01" {
		t.Fatalf("codex with an old grant's import = %q", got)
	}
	// Cleared on 11-01 at 15:00: neither live nor imported days count before 11-02.
	c := Cleared{Tools: map[string]time.Time{"codex": time.Date(2026, 11, 1, 15, 0, 0, 0, time.UTC)}}
	if got := SourceCoverageFrom(live, imp, adm, c, "codex"); got != "2026-11-02" {
		t.Fatalf("cleared codex = %q", got)
	}
	// A ledger started at 10:00 today leaves today partial.
	late := PerfView{OK: true, Now: now, Ledger: PerfLedger{Since: now.Add(-2 * time.Hour)}}
	if got := SourceCoverageFrom(late, ImportLedger{}, adm, Cleared{}, "codex"); got != "2026-11-06" {
		t.Fatalf("10:00 ledger start = %q", got)
	}
	// An import ending at a 10:00 live start does not bridge: the boundary day is partial once its imported rows
	// give way to the live ones, so coverage begins tomorrow.
	midday := ImportLedger{Coverage: map[string]Span{"codex": {From: time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC), Through: now.Add(-2 * time.Hour), Epoch: epoch}}}
	if got := SourceCoverageFrom(late, midday, adm, Cleared{}, "codex"); got != "2026-11-06" {
		t.Fatalf("import bridging to a 10:00 live start = %q", got)
	}
	// No live ledger: nothing is covered.
	if got := SourceCoverageFrom(PerfView{}, imp, adm, Cleared{}, "codex"); got != "" {
		t.Fatalf("no ledger = %q", got)
	}
}

// AUD-03: what perf.json's own size limit sheds is found by comparing with the long ledger, through the writer's real
// rollup and prune. Another source whose rows were shed with it has its own last lost day.
func TestCostCoverageFromFollowsPerfPrune(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.Local)
	dayAt := func(back int) string { return now.AddDate(0, 0, -back).Format("2006-01-02") }
	l := PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -60)}
	add := func(back, n int, source string) {
		for i := range n {
			l.Rows = append(l.Rows, PerfRow{Day: dayAt(back), Source: source, Model: fmt.Sprintf("m%d", i), ObservedRequests: 1, ObservedOutputTokens: 1})
		}
	}
	add(20, 1, "opencode")
	add(10, 10, "kimi")
	add(5, maxRows-5, "kimi")
	add(0, 2, "opencode")
	long := LongLedger{SchemaVersion: 1, Since: l.Since}
	long.merge(rollup(l.Rows, ""))
	whole := PerfView{Ledger: l, Long: long, LongOK: true, OK: true, Now: now}
	for _, source := range []string{"kimi", "opencode"} {
		if got := CostCoverageFrom(whole, source); got != "" {
			t.Fatalf("%s before any trim = %q, want none lost", source, got)
		}
	}
	if l.prune(now) == nil {
		t.Fatal("nothing written")
	}
	if len(l.Rows) != maxRows || l.Rows[0].Day != dayAt(10) {
		t.Fatalf("fixture: %d rows from %s", len(l.Rows), l.Rows[0].Day)
	}
	v := PerfView{Ledger: l, Long: long, LongOK: true, OK: true, Now: now}
	if got := CostCoverageFrom(v, "kimi"); got != dayAt(9) { // part of day 10 is left
		t.Fatalf("kimi = %q, want %s", got, dayAt(9))
	}
	if got := CostCoverageFrom(v, "opencode"); got != dayAt(19) { // its only lost day is 20
		t.Fatalf("opencode = %q, want %s", got, dayAt(19))
	}
	v.Ledger.UsageRows = []PerfRow{{Day: dayAt(0), Source: "kimi"}}
	if got := CostCoverageFrom(v, "kimi"); got != "" {
		t.Fatalf("a source priced from its responses = %q, want none lost", got)
	}
}

// AUD-03 (macrevb-1866-1): the rows a day keeps can grow past the rows it lost, and the next roll-up then counts as much
// as they hold. The day stays incomplete, through a save and a load, until it leaves the ledger.
func TestCostCoverageFromKeepsALostDayAfterItGrows(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.Local)
	today := now.Format("2006-01-02")
	l := PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -60)}
	row := func(model, effort string, n int) PerfRow {
		return PerfRow{Day: today, Source: "codex", Model: model, Effort: effort, ObservedRequests: n, ObservedOutputTokens: int64(n)}
	}
	l.Rows = append(l.Rows, row("m", "low", 5), row("m", "high", 1))
	for i := range maxRows - 1 {
		l.Rows = append(l.Rows, row(fmt.Sprintf("other%d", i), "high", 1))
	}
	long := LongLedger{SchemaVersion: 1, Since: l.Since}
	save := func() PerfView {
		t.Helper()
		long.merge(rollup(l.Rows, ""))
		b := l.prune(now)
		l = PerfLedger{}
		if err := json.Unmarshal(b, &l); err != nil {
			t.Fatal(err)
		}
		return PerfView{Ledger: l, Long: long, LongOK: true, OK: true, Now: now}
	}
	if got := CostCoverageFrom(save(), "codex"); got != nextDay(today) || len(l.Rows) != maxRows || l.Rows[0].Effort != "high" {
		t.Fatalf("after the trim = %q, %d rows from %+v", got, len(l.Rows), l.Rows[0])
	}
	l.Rows[0].ObservedRequests, l.Rows[0].ObservedOutputTokens = 9, 9 // more than the 6 the day held
	v := save()
	if got := CostCoverageFrom(v, "codex"); got != nextDay(today) {
		t.Fatalf("after the rest of the day grew = %q, want %s", got, nextDay(today))
	}
	if got := CostCoverageFrom(v, "kimi"); got != "" {
		t.Fatalf("a source that lost nothing = %q", got)
	}
	now = now.AddDate(0, 0, 40)
	if got := CostCoverageFrom(save(), "codex"); got != nextDay(today) || len(l.Shed) != 0 {
		t.Fatalf("a day older than the ledger keeps = %q, %+v", got, l.Shed)
	}
}

func TestSourceCoverageFromTrimmedLedgerNeedsImportToReachRetainedStart(t *testing.T) {
	oldLocal := time.Local
	time.Local = time.UTC
	t.Cleanup(func() { time.Local = oldLocal })
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	since := time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC)
	live := PerfView{OK: true, Now: now, Ledger: PerfLedger{Since: since}, LongOK: true,
		Long: LongLedger{Since: since, TrimmedFrom: "2026-12-12"}}
	state := consent.Empty()
	state.StoreEpoch = "e1"
	state.Scopes = map[string]consent.Record{consent.ScopeCodexLocalHistory: {Allowed: true, ConsentTextVersion: consent.TextVersion}}
	adm := consent.NewAdmission(state, consent.Automatic)
	epoch := currentEpoch(adm, "codex")
	if epoch == nil {
		t.Fatal("fixture admission has no current epoch")
	}
	from := time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC)
	// Import up to 11-20, live ledger trimmed to 12-12: 11-20..12-11 is in neither, so no 7d/30d range is measured.
	gap := ImportLedger{Coverage: map[string]Span{"codex": {From: from, Through: since, Epoch: epoch}}}
	if got := SourceCoverageFrom(live, gap, adm, Cleared{}, "codex"); got != "2026-12-12" {
		t.Fatalf("import ending before the retained start = %q, want 2026-12-12", got)
	}
	// An import reaching the retained start bridges again.
	bridged := ImportLedger{Coverage: map[string]Span{"codex": {From: from, Through: time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC), Epoch: epoch}}}
	if got := SourceCoverageFrom(live, bridged, adm, Cleared{}, "codex"); got != "2026-08-01" {
		t.Fatalf("import reaching the retained start = %q, want 2026-08-01", got)
	}
}
