// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestAuditStoppedToolPreserved(t *testing.T) {
	grantLocalHistory(t)
	cache := t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Hour))
	path := filepath.Join(t.TempDir(), "session.jsonl")
	writeLines(t, path, sampling1122Line(t0.Format(time.RFC3339), "kept", 100))
	if err := observeAccounting(cache, "claude-code", "", []string{path}, t0); err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{RequestID: "stop-claude", ExpectStoreEpoch: consent.Capture().State().StoreEpoch,
		StopHistory: []string{consent.ScopeClaudeLocalHistory}}
	if _, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{}); err != nil {
		t.Fatal(err)
	}
	if !consent.Capture().State().HistoryStopped(consent.ScopeClaudeLocalHistory) {
		t.Fatal("fixture did not stop and keep history")
	}
	rollout := filepath.Join(t.TempDir(), "rollout-a.jsonl")
	writeLines(t, rollout, cxTurnLines(0, high, 90, req{600, 10, 2})...)
	if err := observeAccounting(cache, "codex", "", []string{rollout}, t0.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	l, _ := loadAccounting(cache)
	if len(l.Files[fileKey(path)].Records) != 1 || len(l.Files[fileKey(rollout)].Records) == 0 {
		t.Fatal("expected new Codex usage and stopped Claude history")
	}
}

func TestAuditAccountingRetry(t *testing.T) {
	grantLocalHistory(t)
	cache := t.TempDir()
	seedPerf(t, cache, t0)
	path := filepath.Join(t.TempDir(), "session.jsonl")
	writeLines(t, path, sampling1122Line(t0.Format(time.RFC3339), "retry", 100))
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		t.Fatal("could not hold perf lock")
	}
	err := ObserveClaude(cache, path, false, Ingest{}, t0)
	unlock()
	if err == nil {
		t.Error("skipped observation reported success to the memo")
	}
	t.Cleanup(func() { importOpen = os.Open })
	importOpen = func(string) (*os.File, error) { return nil, os.ErrPermission }
	if err := observeAccounting(cache, "claude-code", "", []string{path}, t0); err == nil {
		t.Error("failed log read reported success to the memo")
	}
	importOpen = os.Open
	if err := ObserveClaude(cache, path, false, Ingest{}, t0); err != nil {
		t.Fatal(err)
	}
	l, _ := loadAccounting(cache)
	if len(l.Files[fileKey(path)].Records) != 1 {
		t.Fatal("retry did not record the response")
	}
}

// Post-merge sampling 11-22 over #1146: recorded usage survives a clock correction, an empty
// scan cannot hide eligible usage after a time-zone change, and old logs stop reparsing.

func sampling1122Line(at, id string, in int) string {
	return fmt.Sprintf(`{"type":"assistant","timestamp":%q,"sessionId":"synthetic","requestId":"req-%s","message":{"id":"msg_%s","model":"claude-sonnet-4-5-20250929","role":"assistant","content":[],"usage":{"input_tokens":%d,"output_tokens":10}}}`+"\n", at, id, id, in)
}

// A1: a clock correction (the wall clock set back) must not delete a response the ledger
// already recorded live under the current grant; a response dated ahead is still admitted once
// the clock passes it.
func TestSampling1122ClockRollbackKeepsRecordedUsage(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	base := time.Date(2026, 11, 17, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	seedPerf(t, cache, base.Add(-24*time.Hour))
	path := filepath.Join(t.TempDir(), "session.jsonl")
	body := sampling1122Line("2026-11-17T11:59:00Z", "early", 100) + "\n" +
		sampling1122Line("2026-11-17T12:10:00Z", "ahead", 200) + "\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	records := func() map[string]int {
		t.Helper()
		l, ok := loadAccounting(cache)
		if !ok {
			t.Fatal("no accounting ledger")
		}
		seen := map[string]int{}
		for _, file := range l.Files {
			for _, r := range file.Records {
				if !r.Imported {
					seen[r.Key]++
				}
			}
		}
		return seen
	}
	// 12:00: the 11:59 response is recorded; 12:10 is ahead of the clock.
	if err := ObserveClaude(cache, path, false, Ingest{}, base); err != nil {
		t.Fatal(err)
	}
	if seen := records(); len(seen) != 1 {
		t.Fatalf("fixture: want one recorded response, got %+v", seen)
	}
	// The clock is corrected back to 11:58: the recorded response must survive.
	if err := ObserveClaude(cache, path, false, Ingest{}, base.Add(-2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if seen := records(); len(seen) != 1 {
		t.Fatalf("a clock correction deleted already recorded usage: %+v", seen)
	}
	// The clock catches up: the ahead response appears exactly once, the early one stays.
	if err := ObserveClaude(cache, path, false, Ingest{}, base.Add(15*time.Minute)); err != nil {
		t.Fatal(err)
	}
	seen := records()
	if len(seen) != 2 {
		t.Fatalf("want both responses recorded, got %+v", seen)
	}
	for key, count := range seen {
		if count != 1 {
			t.Fatalf("response %s recorded %d times", key, count)
		}
	}
}

// A2: an empty scan is cached with the recording-day cutoff it was taken under. After a
// time-zone change moves that cutoff, the unchanged file is scanned again and the now eligible
// response counts exactly once.
func TestSampling1122ZoneChangeRescansAnEmptyCachedScan(t *testing.T) {
	grantLocalHistory(t)
	zone := func(name string) {
		t.Helper()
		loc, err := time.LoadLocation(name)
		if err != nil {
			t.Fatal(err)
		}
		old := time.Local
		time.Local = loc
		t.Cleanup(func() { time.Local = old })
	}
	path := filepath.Join(t.TempDir(), "session.jsonl")
	body := sampling1122Line("2026-11-16T18:00:00Z", "early", 100) + "\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	seedPerf(t, cache, time.Date(2026, 11, 17, 6, 0, 0, 0, time.UTC))
	now := time.Date(2026, 11, 17, 7, 0, 0, 0, time.UTC)

	zone("America/New_York")
	if err := ObserveClaude(cache, path, false, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	if l, _ := loadAccounting(cache); countRecords(l) != 0 {
		t.Fatalf("fixture: the response must be outside the New York recording day: %+v", l.Files)
	}
	zone("America/Los_Angeles")
	if err := ObserveClaude(cache, path, false, Ingest{}, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	l, _ := loadAccounting(cache)
	if countRecords(l) != 1 {
		t.Fatalf("an empty cached scan hid eligible usage after the zone change: %+v", l.Files)
	}
}

func TestSampling1122ZoneChangeRescansAFileWithExistingUsage(t *testing.T) {
	grantLocalHistory(t)
	oldLocal := time.Local
	t.Cleanup(func() { time.Local = oldLocal })
	newYork, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	losAngeles, err := time.LoadLocation("America/Los_Angeles")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "session.jsonl")
	body := sampling1122Line("2026-11-16T18:00:00Z", "early", 100) + sampling1122Line("2026-11-17T06:30:00Z", "later", 200)
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	seedPerf(t, cache, time.Date(2026, 11, 17, 6, 0, 0, 0, time.UTC))
	now := time.Date(2026, 11, 17, 7, 0, 0, 0, time.UTC)
	time.Local = newYork
	if err := ObserveClaude(cache, path, false, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	if l, _ := loadAccounting(cache); countRecords(l) != 1 {
		t.Fatal("fixture must initially record only one response")
	}
	time.Local = losAngeles
	if err := ObserveClaude(cache, path, false, Ingest{}, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if l, _ := loadAccounting(cache); countRecords(l) != 2 {
		t.Fatal("time-zone change hid the newly eligible response")
	}
}

// A3: an old log (mtime and responses past the retention window) selected by the observer is
// parsed once; the scheduled passes after it neither reparse it nor rewrite the ledger.
func TestSampling1122OldLogIsNotReparsedEveryPass(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	seedPerf(t, cache, now.Add(-12*time.Hour))
	old := now.Add(-40 * 24 * time.Hour)
	body := sampling1122Line(old.Format(time.RFC3339Nano), "archived", 100) + "\n"
	path := filepath.Join(t.TempDir(), "archived.jsonl")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	ledger := filepath.Join(cache, "observed", "accounting.json.gz")
	if err := ObserveClaude(cache, path, false, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	first, err := os.Stat(ledger)
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 3; i++ {
		if err := ObserveClaude(cache, path, false, Ingest{}, now.Add(time.Duration(i)*30*time.Second)); err != nil {
			t.Fatal(err)
		}
		again, err := os.Stat(ledger)
		if err != nil {
			t.Fatal(err)
		}
		if !os.SameFile(first, again) || !again.ModTime().Equal(first.ModTime()) {
			t.Fatalf("observation %d rewrote the usage ledger for an unchanged old log", i)
		}
	}
	if l, _ := loadAccounting(cache); countRecords(l) != 0 {
		t.Fatalf("history outside the retention window became live usage: %+v", l.Files)
	}
	// A change to the old log is still read.
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(f, "%s", sampling1122Line(now.Add(-2*time.Minute).Format(time.RFC3339Nano), "fresh", 300))
	f.Close()
	if err := os.Chtimes(path, now, now); err != nil {
		t.Fatal(err)
	}
	if err := ObserveClaude(cache, path, false, Ingest{}, now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if l, _ := loadAccounting(cache); countRecords(l) != 1 {
		t.Fatalf("a changed old log was not read: %+v", l.Files)
	}
}

// A remembered old scan must be reconsidered if the wall clock moves far enough back to
// bring a response into the retention window, even though the file itself is unchanged.
func TestSampling1122OldScanReconsideredAfterClockRollback(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	old := now.Add(-40 * 24 * time.Hour)
	cache := t.TempDir()
	seedPerf(t, cache, old.Add(-24*time.Hour))
	path := filepath.Join(t.TempDir(), "archived.jsonl")
	if err := os.WriteFile(path, []byte(sampling1122Line(old.Format(time.RFC3339Nano), "archived", 100)), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	if err := ObserveClaude(cache, path, false, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	if l, _ := loadAccounting(cache); countRecords(l) != 0 {
		t.Fatal("fixture must start outside retention")
	}
	if err := ObserveClaude(cache, path, false, Ingest{}, now.Add(-10*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if l, _ := loadAccounting(cache); countRecords(l) != 1 {
		t.Fatal("clock rollback made the response eligible but the old scan hid it")
	}
}

// macrev2-1180-1: a partially retained file must be rescanned after a clock rollback.
func TestSampling1122RetentionRollbackWithRetainedFile(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	cache := t.TempDir()
	seedPerf(t, cache, t0.Add(-24*time.Hour))
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	writeLines(t, path,
		cx(0, "session_meta", `{"id":"synthetic","source":"cli"}`),
		cx(0, "event_msg", `{"type":"token_count","info":{"total_token_usage":{"output_tokens":100}}}`),
		cx(7*24*60*60, "event_msg", `{"type":"token_count","info":{"total_token_usage":{"output_tokens":300}}}`),
	)
	mtime := t0.Add(7 * 24 * time.Hour)
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
	for i, step := range []struct{ day, want int }{{27, 300}, {35, 200}, {27, 300}} {
		now := t0.Add(time.Duration(step.day) * 24 * time.Hour)
		observeCx(t, cache, now, path)
		got := view(t, cache, now).AccountingWindows()["codex"].Last30d.Output
		if got != int64(step.want) {
			t.Fatalf("observation %d (day %d): 30-day output = %d, want %d", i+1, step.day, got, step.want)
		}
	}
}
