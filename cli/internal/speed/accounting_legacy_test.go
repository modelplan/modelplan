// SPDX-License-Identifier: MIT
package speed

import (
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// legacyLog writes a Codex log of one finished turn with one response, at seconds after t0.
func legacyLog(t *testing.T, id string, at, out float64) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "rollout-"+id+".jsonl")
	writeLines(t, p, append([]string{cx(at, "session_meta", `{"id":"`+id+`","source":"cli"}`)}, cxTurnLines(at, high, 60, req{out, 10, 1})...)...)
	return p
}

// dropAccounting leaves the profile as an engine from before the response accounting wrote it.
func dropAccounting(t *testing.T, cache string) {
	t.Helper()
	if err := os.Remove(accountingPath(cache)); err != nil {
		t.Fatal(err)
	}
	accountingMemo.forget()
	forgetLiveCursors("") // the upgrade starts a new process
}

// usageOf is a source's observed requests and output in every view that joins timing and accounting.
func usageOf(t *testing.T, v PerfView, source string) (requests int, output int64) {
	t.Helper()
	for _, w := range v.HistoryWindows() {
		if w.Source == source {
			requests, output = w.Recent30d.ObservedRequests, w.Recent30d.ObservedOutputTokens
		}
	}
	var daily [2]int64
	for _, d := range v.Daily() {
		if d.Source == source {
			daily[0], daily[1] = daily[0]+int64(d.ObservedRequests), daily[1]+d.ObservedOutputTokens
		}
	}
	if daily != [2]int64{int64(requests), output} {
		t.Fatalf("daily %v differs from the 30-day window [%d %d]", daily, requests, output)
	}
	return requests, output
}

// Timing usage of a log that was never read for accounting stays when another log of the source is
// read; usage of a read log is counted once.
func TestAccountingKeepsLegacyUsageOutsideScannedLogs(t *testing.T) {
	utc(t)
	for _, tc := range []struct {
		name       string
		legacyAt   float64 // the legacy log's turn
		rescan     bool    // the legacy log is read for accounting after the upgrade
		requests   int
		output     int64
		todayCount int
	}{
		{"same day, legacy log gone", -3600, false, 2, 700, 2},
		{"earlier day, legacy log gone", -2 * dayS, false, 2, 700, 1},
		{"same day, legacy log read again", -3600, true, 2, 700, 2},
		{"earlier day, legacy log read again", -2 * dayS, true, 2, 700, 1},
		// The turn starts on one day and its response is accounted on the next.
		{"turn across midnight, legacy log read again", -9*3600 - 5, true, 2, 700, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			grantLocalHistory(t)
			cache, now := t.TempDir(), t0.Add(5*time.Minute)
			seedPerf(t, cache, t0.AddDate(0, 0, -5))
			legacy, current := legacyLog(t, "legacy", tc.legacyAt, 600), legacyLog(t, "current", 0, 100)
			observeCx(t, cache, now, legacy)
			dropAccounting(t, cache)
			if tc.rescan {
				observeCx(t, cache, now, legacy)
			}
			observeCx(t, cache, now, current)
			v := view(t, cache, now)
			if n, out := usageOf(t, v, "codex"); n != tc.requests || out != tc.output {
				t.Fatalf("usage = %d requests, %d output; want %d, %d", n, out, tc.requests, tc.output)
			}
			if got := v.TodayTotals()[0].Sums; got.ObservedRequests != tc.todayCount || got.EligibleRequests == 0 {
				t.Fatalf("today = %+v, want %d requests", got, tc.todayCount)
			}
			var memo PerfReadMemo
			if n, out := usageOf(t, memo.Read(cache, consent.Capture(), now), "codex"); n != tc.requests || out != tc.output {
				t.Fatalf("memoized usage = %d requests, %d output", n, out)
			}
		})
	}
}

// Two copies of one log share their responses, which are credited to one of them. The other was
// read too, so its timing usage is no legacy usage.
func TestAccountingCopiedLogIsNoLegacyUsage(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	cache, now := t.TempDir(), t0.Add(5*time.Minute)
	seedPerf(t, cache, t0.Add(-time.Hour))
	log := legacyLog(t, "copied", 0, 600)
	b, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	copied := filepath.Join(t.TempDir(), filepath.Base(log))
	if err := os.WriteFile(copied, b, 0o600); err != nil {
		t.Fatal(err)
	}
	observeCx(t, cache, now, log, copied)
	if n, out := usageOf(t, view(t, cache, now), "codex"); n != 1 || out != 600 {
		t.Fatalf("copied log = %d requests, %d output; want 1, 600", n, out)
	}
}

// An import reads a log only up to the live ledger's start: the log's live turns, recorded before
// the accounting existed, are not covered by it.
func TestAccountingImportDoesNotCoverLiveTurns(t *testing.T) {
	f := newFixture(t)
	grantLocalHistory(t)
	a := consent.Capture()
	path := f.codexLog("rollout-both.jsonl", -2, 1)
	seedPerf(t, f.cache, t0)
	observeCx(t, f.cache, f.now, path)
	dropAccounting(t, f.cache)
	f.run(30, &a)
	merged := func() PerfView {
		imp, _ := LoadImported(f.cache)
		v := view(t, f.cache, f.now).Admitted(a)
		return v.WithImported(v.ImportedRows(imp, a))
	}
	for _, w := range merged().HistoryWindows() {
		if w.Recent30d.ObservedRequests != 2 || w.Recent30d.ObservedOutputTokens != 600 {
			t.Fatalf("imported and live turn = %+v, want 2 requests, 600 output", w.Recent30d)
		}
	}
	observeCx(t, f.cache, f.now, path) // now the live turn is read for usage as well
	for _, w := range merged().HistoryWindows() {
		if w.Recent30d.ObservedRequests != 2 || w.Recent30d.ObservedOutputTokens != 600 {
			t.Fatalf("after the live scan = %+v, want 2 requests, 600 output", w.Recent30d)
		}
	}
}

// Rows imported before the accounting existed stay while only live logs were read for usage.
func TestAccountingKeepsRowsImportedWithoutUsage(t *testing.T) {
	f := newFixture(t)
	grantLocalHistory(t)
	a := consent.Capture()
	f.codexLog("rollout-imported.jsonl", -2)
	seedPerf(t, f.cache, t0)
	f.run(30, &a)
	dropAccounting(t, f.cache)
	observeCx(t, f.cache, f.now, f.codexLog("rollout-live.jsonl", 1))
	imp, _ := LoadImported(f.cache)
	v := view(t, f.cache, f.now).Admitted(a)
	w := v.WithImported(v.ImportedRows(imp, a)).HistoryWindows()
	if len(w) != 1 || w[0].Recent30d.ObservedRequests != 2 || w[0].Recent30d.ObservedOutputTokens != 600 {
		t.Fatalf("imported rows lost: %+v", w)
	}
}

// One configuration's row can mix read and unread logs. Only the unread part stays, and a token
// kind it does not know leaves the sum unknown, never zero.
func TestAccountingLegacyPartOfMixedRow(t *testing.T) {
	now := t0.Add(time.Hour)
	session := func(key string, requests int, output int64, kinds *TokenKinds) PerfSession {
		return PerfSession{Key: key, Source: "codex", LastAt: now, Days: []SessionDay{{Day: day(now), Model: "m", EffortStatus: "unreported",
			ObservedRequests: requests, ObservedOutputTokens: output, Kinds: kinds}}}
	}
	known := func(input int64) *TokenKinds {
		return &TokenKinds{InputTokens: i64(input), CacheReadTokens: i64(0), CacheWriteTokens: i64(0)}
	}
	read := usageBuckets{Input: 10, Output: 5}
	for _, tc := range []struct {
		name         string
		unread       *TokenKinds
		row          TokenKinds
		input, total *int64
		noSession    bool // the unread log's session was pruned
		accountedDay time.Time
		requests     int
		outputs      int64
	}{
		{"known kinds", known(7), *known(17), i64(17), i64(42), false, now, 3, 25},
		{"unknown kinds", nil, TokenKinds{}, nil, nil, false, now, 3, 25},
		{"no session on a day with accounting", known(7), *known(17), i64(10), i64(15), true, now, 1, 5},
		{"no session on a day without accounting", known(7), *known(17), i64(17), i64(42), true, now.AddDate(0, 0, -1), 3, 25},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v := PerfView{OK: true, Now: now, Ledger: PerfLedger{
				Rows:       []PerfRow{{Day: day(now), Source: "codex", Model: "m", EffortStatus: "unreported", TokenKinds: tc.row, ObservedRequests: 3, ObservedOutputTokens: 25, EligibleRequests: 3}},
				UsageRows:  []PerfRow{{Day: day(tc.accountedDay), Source: "codex", Model: "m", TokenKinds: usageKinds(read), ObservedRequests: 1, ObservedOutputTokens: 5}},
				usageScans: &usageScans{live: map[string]string{"read": "codex"}},
				Sessions:   []PerfSession{session("read", 1, 5, known(10))},
			}}
			if !tc.noSession {
				v.Ledger.Sessions = append(v.Ledger.Sessions, session("unread", 2, 20, tc.unread))
			}
			got := v.HistoryWindows()[0].Recent30d
			if got.ObservedRequests != tc.requests || got.ObservedOutputTokens != tc.outputs || got.EligibleRequests != 3 {
				t.Fatalf("sums = %+v, want %d requests, %d output", got, tc.requests, tc.outputs)
			}
			if (got.InputTokens == nil) != (tc.input == nil) || tc.input != nil && *got.InputTokens != *tc.input {
				t.Fatalf("input = %v, want %v", got.InputTokens, tc.input)
			}
			if (got.TotalTokens == nil) != (tc.total == nil) || tc.total != nil && *got.TotalTokens != *tc.total {
				t.Fatalf("total = %v, want %v", got.TotalTokens, tc.total)
			}
			if v.Ledger.Rows[0].ObservedRequests != 3 || v.Ledger.Rows[0].TotalTokens != nil {
				t.Fatal("the ledger's own row changed")
			}
		})
	}
}

// Two independent sessions of one minute and model share nothing but that. The older one, whose log
// was never read for accounting, keeps its usage and cost although the newer response would fit into
// its totals.
func TestAccountingKeepsIndependentSameMinuteSession(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	cache, now := t.TempDir(), t0.Add(5*time.Minute)
	seedPerf(t, cache, t0.Add(-time.Hour))
	older, newer := legacyLog(t, "older", 0, 600), legacyLog(t, "newer", 20, 100)
	observeCx(t, cache, now, older)
	dropAccounting(t, cache)
	observeCx(t, cache, now, newer)
	v := view(t, cache, now)
	if s := v.Ledger.Sessions; len(s) != 2 || !s[0].FirstAt.Equal(s[1].FirstAt) {
		t.Fatalf("fixture: want two sessions of one start minute, got %+v", s)
	}
	if n, out := usageOf(t, v, "codex"); n != 2 || out != 700 {
		t.Fatalf("usage = %d requests, %d output; want 2, 700", n, out)
	}
	usage := v.Usage(flatPricer{}).Recent30d
	if usage.Total.Output != 700 {
		t.Fatalf("usage window = %+v, want 700 output", usage.Total)
	}
	costs, want := costUSD(v.Costs(flatPricer{})), usage.Cost.USD
	if want == nil || math.Abs(costs-*want) > 1e-9 {
		t.Fatalf("estimated cost = %v, want %v", costs, want)
	}
}

func costUSD(rows []CostRow) (usd float64) {
	for _, r := range rows {
		usd += r.USD
	}
	return usd
}

// The Usage windows and the history totals count the same imported rows of a source with accounted
// responses: those no accounted response repeats.
func TestAccountingUsageWindowCountsImportedRowsAsHistory(t *testing.T) {
	unfinished := cxTurnLines(600, `{"model":"codex-fixture","effort":"high"}`, 30, req{out: 100, gen: 10, ttft: 1})[:4]
	for _, tc := range []struct {
		name     string
		prepare  func(t *testing.T, f *fixture, a consent.Admission)
		requests int
		output   int64
	}{
		{"rows imported without usage", func(t *testing.T, f *fixture, a consent.Admission) {
			f.codexLog("rollout-imported.jsonl", -2)
			seedPerf(t, f.cache, t0)
			f.run(30, &a)
			dropAccounting(t, f.cache)
			observeCx(t, f.cache, f.now, f.codexLog("rollout-live.jsonl", 1))
		}, 2, 600},
		{"import read usage", func(t *testing.T, f *fixture, a consent.Admission) {
			path := f.codexLog("rollout-both.jsonl", -2, 1)
			seedPerf(t, f.cache, t0)
			observeCx(t, f.cache, f.now, path)
			dropAccounting(t, f.cache)
			f.run(30, &a)
			observeCx(t, f.cache, f.now, path)
		}, 2, 600},
		{"imported day partly read again", func(t *testing.T, f *fixture, a consent.Admission) {
			path := f.codexLog("rollout-imported.jsonl", -0.05)
			seedPerf(t, f.cache, t0)
			f.run(30, &a)
			dropAccounting(t, f.cache)
			writeLines(t, path, unfinished...)
			observeCx(t, f.cache, f.now, path)
		}, 2, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			grantLocalHistory(t)
			a := consent.Capture()
			tc.prepare(t, f, a)
			imp, _ := LoadImported(f.cache)
			v := view(t, f.cache, f.now).Admitted(a)
			v = v.WithImported(v.ImportedRows(imp, a))
			history := v.HistoryWindows()
			if len(history) != 1 || history[0].Recent30d.ObservedRequests != tc.requests || history[0].Recent30d.ObservedOutputTokens != tc.output {
				t.Fatalf("history = %+v, want %d requests, %d output", history, tc.requests, tc.output)
			}
			usage := v.Usage(flatPricer{}).Recent30d
			total := history[0].Recent30d.TotalTokens
			// A total the history leaves unknown is one the window marks incomplete.
			if usage.Total.Output != tc.output || usage.Total.Complete != (total != nil) || total != nil && usage.Total.Total != *total {
				t.Fatalf("usage window = %+v, history = %d output, %v total", usage.Total, tc.output, total)
			}
			if costs := costUSD(v.Costs(flatPricer{})); usage.Cost.USD == nil || math.Abs(costs-*usage.Cost.USD) > 1e-9 {
				t.Fatalf("usage window cost = %v, history cost = %v", usage.Cost.USD, costs)
			}
		})
	}
}
