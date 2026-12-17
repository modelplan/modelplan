// SPDX-License-Identifier: MIT
package speed

// Post-merge sampling 2026-11-19, S2-S6: one regression test per finding.

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// S2/S6: usage the timing ledger recorded before accounting began stays in the recent windows.
// Accounting replaces timing usage only from the first day it fully covers.
func TestAccountingKeepsLegacyUsageOutsideCoverage(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	epoch := currentEpoch(consent.Capture(), "codex")
	if epoch == nil {
		t.Fatal("codex history not granted")
	}
	// An earlier session, observed only by the older engine three days ago, never re-read.
	legacy := PerfRow{GrantEpoch: epoch, Day: day(now.AddDate(0, 0, -3)), Source: "codex", Model: "fixture-model", EffortStatus: "unreported",
		Parser: ParserCodex, Eligibility: EligibilityV1, ObservedRequests: 4, ObservedOutputTokens: 400}
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -5).UTC(), Rows: []PerfRow{legacy}})
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	observeCx(t, cache, now, filepath.Join("testdata", "accounting", "sessions", "2026", "11", "16", "rollout-redacted.jsonl"))
	v := view(t, cache, now)
	var recent PerfSums
	for _, w := range v.HistoryWindows() {
		if w.Source == "codex" {
			recent = w.Recent7d
		}
	}
	if recent.ObservedOutputTokens != 430 || recent.ObservedRequests != 6 {
		t.Fatalf("upgrade erased never-scanned usage: want 400 legacy + 30 accounted output over 6 requests, got %+v", recent)
	}
	if today := v.TodayTotals(); len(today) != 1 || today[0].Sums.ObservedOutputTokens != 30 {
		t.Fatalf("covered day must count accounting once: %+v", today)
	}
}

// ghglm-1082-1: the app-server rows path reads through PerfReadMemo and must match the history view.
func TestPerfReadMemoKeepsLegacyUsageOutsideCoverage(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	epoch := currentEpoch(consent.Capture(), "codex")
	if epoch == nil {
		t.Fatal("codex history not granted")
	}
	// Legacy timing usage from earlier today, never re-read by accounting.
	legacy := PerfRow{GrantEpoch: epoch, Day: day(now), Source: "codex", Model: "fixture-model", EffortStatus: "unreported",
		Parser: ParserCodex, Eligibility: EligibilityV1, ObservedRequests: 4, ObservedOutputTokens: 400}
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -5).UTC(), Rows: []PerfRow{legacy}})
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	observeCx(t, cache, now, filepath.Join("testdata", "accounting", "sessions", "2026", "11", "16", "rollout-redacted.jsonl"))
	want := view(t, cache, now).TodayTotals()
	var m PerfReadMemo
	for i := 0; i < 2; i++ { // cold and memoized reads
		got := m.Read(cache, *both(), now).TodayTotals()
		if len(got) != len(want) || len(got) == 0 || got[0].Sums != want[0].Sums {
			t.Fatalf("read %d: memo today %+v differs from view %+v", i, got, want)
		}
	}
}

// S3: a user fork replays parent usage A, compaction B, then C. The replayed prefix runs across
// the compaction record (deduplicated by its response identity), so C is not counted again.
func TestAccountingForkPrefixSpansCompaction(t *testing.T) {
	utc(t)
	cache := t.TempDir()
	at := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	rec := func(key string, minute int, input int64, response bool) usageRecord {
		return usageRecord{Key: key, At: at.Add(time.Duration(minute) * time.Minute), Model: "m", usageBuckets: usageBuckets{Input: input, Output: 1}, Response: response}
	}
	parent := usageFile{Source: "codex", Session: "parent-session", Records: []usageRecord{rec("a", 0, 10, false), rec("response:b", 1, 20, true), rec("c", 2, 30, false)}}
	fork := usageFile{Source: "codex", Session: "child-session", Parent: "parent-session", Started: at.Add(time.Hour),
		Records: []usageRecord{rec("child-a", 0, 10, false), rec("response:b", 1, 20, true), rec("child-c", 2, 30, false), rec("child-d", 70, 40, false)}}
	l := accountingLedger{Version: 1, Files: map[string]usageFile{"parent": parent, "fork": fork}}
	if err := os.MkdirAll(filepath.Dir(accountingPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := saveAccounting(cache, l); err != nil {
		t.Fatal(err)
	}
	rows, _ := accountingRows(cache)
	requests, total := 0, int64(0)
	for _, r := range rows {
		requests += r.ObservedRequests
		total += *r.TotalTokens
	}
	if requests != 4 || total != 104 {
		t.Fatalf("fork replay after a compaction counted again: want A, B, C, D = 4 requests, 104 tokens; got %d, %d", requests, total)
	}
}

// S4: an imported Codex background thread spends tokens exactly as a live-observed one does.
// Its turns stay out of the timing samples.
func TestAccountingImportCountsBackgroundThreads(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-background.jsonl", -1)
	seedPerf(t, f.cache, t0)
	if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 7, Codex: &ImportRoot{Dir: f.home, Background: func(string) bool { return true }}, Now: f.now, Admission: both()}); err != nil {
		t.Fatal(err)
	}
	if got := accountingImportedOutput(t, f, "codex"); got != 300 {
		t.Fatalf("imported background thread counted %d output tokens, live observation counts 300", got)
	}
	imp, _ := LoadImported(f.cache)
	if reqs, _ := total(imp, "codex"); reqs != 0 {
		t.Fatalf("background turns became timing samples: %d", reqs)
	}
}

// macrevd-1082-1: accounting-only usage (a background thread the timing reader skips) stays in
// both the accounting windows and the usage views, also on a day a timing row keeps.
func TestAccountingKeepsAccountingOnlyUsageBeforeCoverage(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	epoch := currentEpoch(consent.Capture(), "codex")
	if epoch == nil {
		t.Fatal("codex history not granted")
	}
	legacy := PerfRow{GrantEpoch: epoch, Day: day(now), Source: "codex", Model: "fixture-model", EffortStatus: "unreported",
		Parser: ParserCodex, Eligibility: EligibilityV1, ObservedRequests: 4, ObservedOutputTokens: 400}
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -1).UTC(), Rows: []PerfRow{legacy}})
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join("testdata", "accounting", "sessions", "2026", "11", "16", "rollout-redacted.jsonl")
	if err := ObserveCodex(cache, []string{path}, func(string) bool { return true }, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	v := view(t, cache, now)
	if got := v.AccountingWindows()["codex"].Today.Total; got != 3030 {
		t.Fatalf("accounting-only total lost the background response: %d, want 3030", got)
	}
	if today := v.TodayTotals(); len(today) != 1 || today[0].Sums.ObservedOutputTokens != 430 {
		t.Fatalf("want 400 timing + 30 background output, got %+v", today)
	}
}

// macrevd-1082-2: the accounting re-read of an older import replaces only the days it read
// again; a day whose log is gone keeps its earlier rows.
func TestAccountingReimportKeepsDaysWhoseLogsAreGone(t *testing.T) {
	f := newFixture(t)
	gone := f.codexLog("rollout-gone.jsonl", -3)
	f.codexLog("rollout-kept.jsonl", -1)
	seedPerf(t, f.cache, t0)
	f.run(7, both())
	before, _ := LoadImported(f.cache)
	if _, out := total(before, "codex"); out != 600 {
		t.Fatalf("setup: imported output %d, want 600", out)
	}
	if err := os.Remove(gone); err != nil {
		t.Fatal(err)
	}
	span := before.Coverage["codex"]
	span.AccountingVersion = 0
	before.Coverage["codex"] = span
	if err := writeImported(f.cache, before); err != nil {
		t.Fatal(err)
	}
	f.run(7, both())
	after, _ := LoadImported(f.cache)
	if _, out := total(after, "codex"); out != 600 {
		t.Fatalf("re-read erased the day whose log is gone or double-counted the other: output %d, want 600", out)
	}
}

// macrevd-1082-1 (two logs): a log the timing reader scanned that counted no turn on a day adds
// its accounting usage there, even when another log left a timing row on that day.
func TestAccountingNoticeOnlyLogKeptNextToOtherLogsTimingRow(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	logDay := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	epoch := currentEpoch(consent.Capture(), "codex")
	if epoch == nil {
		t.Fatal("codex history not granted")
	}
	legacy := PerfRow{GrantEpoch: epoch, Day: day(logDay), Source: "codex", Model: "fixture-model", EffortStatus: "unreported",
		Parser: ParserCodex, Eligibility: EligibilityV1, ObservedRequests: 4, ObservedOutputTokens: 400}
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(PerfLedger{SchemaVersion: 1, Since: logDay.AddDate(0, 0, -1).UTC(), Rows: []PerfRow{legacy}})
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join("testdata", "accounting", "sessions", "2026", "11", "16", "rollout-redacted.jsonl")
	// Observed two days later: the log's day lies before live coverage, so only the per-log
	// timing days decide what overlaps.
	now := logDay.AddDate(0, 0, 2)
	if err := ObserveCodex(cache, []string{path}, func(string) bool { return false }, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	v := view(t, cache, logDay.Add(time.Hour))
	if today := v.TodayTotals(); len(today) != 1 || today[0].Sums.ObservedOutputTokens != 430 {
		t.Fatalf("notice-only log hidden by another log's timing row: want 430, got %+v", today)
	}
}

// macrevd-1082-2: a day whose 300-token foreground log is gone keeps its imported rows when only
// a background log is still readable, however often the day is re-imported.
func TestAccountingReimportKeepsRowsBesideBackgroundLog(t *testing.T) {
	f := newFixture(t)
	gone := f.codexLog("rollout-foreground.jsonl", -1)
	seedPerf(t, f.cache, t0)
	f.run(7, both())
	if got := mergedImportedOutput(t, f); got != 300 {
		t.Fatalf("setup: %d, want 300", got)
	}
	if err := os.Remove(gone); err != nil {
		t.Fatal(err)
	}
	// A legacy import: its rows exist, but no accounting records were stored for the log.
	acct, ok := loadAccounting(f.cache)
	if !ok {
		t.Fatal("accounting unreadable")
	}
	acct.Files = map[string]usageFile{}
	if err := saveAccounting(f.cache, acct); err != nil {
		t.Fatal(err)
	}
	f.codexLog("rollout-background.jsonl", -1)
	for i := 0; i < 2; i++ {
		l, _ := LoadImported(f.cache)
		span := l.Coverage["codex"]
		span.AccountingVersion = 0
		l.Coverage["codex"] = span
		if err := writeImported(f.cache, l); err != nil {
			t.Fatal(err)
		}
		bg := func(p string) bool { return strings.Contains(p, "background") }
		if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 7, Codex: &ImportRoot{Dir: f.home, Background: bg}, Now: f.now, Admission: both()}); err != nil {
			t.Fatal(err)
		}
		if got := mergedImportedOutput(t, f); got != 600 {
			t.Fatalf("re-import %d: want 300 retained + 300 background = 600, got %d", i+1, got)
		}
	}
}

// mergedImportedOutput: the 30-day output the history view shows once imported rows and
// accounting usage are merged, as the app reads them.
func mergedImportedOutput(t *testing.T, f *fixture) int64 {
	t.Helper()
	l, ok := LoadPerf(f.cache)
	if !ok {
		t.Fatal("unreadable perf")
	}
	imp, _ := LoadImported(f.cache)
	adm := *both()
	v := (PerfView{Ledger: l, OK: true, Recording: true, Now: f.now}).Admitted(adm)
	v = v.WithImported(v.ImportedRows(imp, adm))
	for _, w := range v.HistoryWindows() {
		if w.Source == "codex" {
			return w.Recent30d.ObservedOutputTokens
		}
	}
	return 0
}
