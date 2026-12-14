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
	live := PerfView{OK: true, Now: now, Ledger: PerfLedger{Since: now.AddDate(0, 0, -40)}}
	c := Cleared{Tools: map[string]time.Time{"claude": time.Date(2026, 11, 1, 15, 0, 0, 0, time.UTC)}}
	imported := []PerfRow{{Source: "codex", Day: "2026-08-01"}, {Source: "claude-code", Day: "2026-10-20"}}
	ledgerFrom := *live.LongCoverage().From
	// No grant time (implicit first grant): the ledger start.
	if got := SourceCoverageFrom(live, nil, emptyAdmission(), Cleared{}, "codex"); got != ledgerFrom {
		t.Fatalf("codex live only = %q, want %q", got, ledgerFrom)
	}
	// Granted today at 10:00: today is partial, so the live ledger covers claude-code from tomorrow, whatever
	// codex has.
	granted := consent.Empty()
	if granted.Scopes == nil {
		granted.Scopes = map[string]consent.Record{}
	}
	granted.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: true, At: now.Add(-2 * time.Hour)}
	if got := SourceCoverageFrom(live, nil, consent.NewAdmission(granted, consent.Automatic), Cleared{}, "claude-code"); got != "2026-11-06" {
		t.Fatalf("claude-code granted today = %q", got)
	}
	if got := SourceCoverageFrom(live, nil, consent.NewAdmission(granted, consent.Automatic), Cleared{}, "codex"); got != ledgerFrom {
		t.Fatalf("codex beside a fresh claude grant = %q", got)
	}
	// Imported codex rows reach back further; another source's import does not move claude-code.
	if got := SourceCoverageFrom(live, imported, emptyAdmission(), Cleared{}, "codex"); got != "2026-08-01" {
		t.Fatalf("codex with import = %q", got)
	}
	// claude-code was cleared on 11-01 at 15:00: neither its live nor its imported days count before 11-02.
	if got := SourceCoverageFrom(live, imported, emptyAdmission(), c, "claude-code"); got != "2026-11-02" {
		t.Fatalf("cleared claude-code = %q", got)
	}
	// No ledger and no import for the source: nothing is covered.
	if got := SourceCoverageFrom(PerfView{}, imported, emptyAdmission(), Cleared{}, "zcode"); got != "" {
		t.Fatalf("zcode = %q", got)
	}
}
