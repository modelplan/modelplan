// SPDX-License-Identifier: MIT
package speed

import (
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
