// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Mixed versions on one profile (audit A02): the app bundles the v0.5.82 engine
// (desktop/native/consent-cli-pin.json) and shares perf.json and daily-long.json with a newer standalone CLI.
// Until every pin names an engine that reads schema 2, this build must leave both files readable by v0.5.82.

// v0582LoadPerf and v0582LoadLong are the loaders of v0.5.82, copied from cli/internal/speed/perf.go
// (loadPerfUpTo) and daily.go (LoadLong) at tag v0.5.82 (splitZCodeV1 and splitZCodeDaily are unchanged since).
// They accept schema 1 only; ok false means that engine neither reads nor updates the profile's history.
func v0582LoadPerf(b []byte) (l PerfLedger, ok bool) {
	if json.Unmarshal(b, &l) != nil || l.SchemaVersion != 1 || l.Since.IsZero() {
		return PerfLedger{}, false
	}
	l.zsplit = l.splitZCodeV1()
	return l, true
}

func v0582LoadLong(b []byte) (l LongLedger, ok bool) {
	if json.Unmarshal(b, &l) != nil || l.SchemaVersion != 1 || l.Since.IsZero() {
		return LongLedger{}, false
	}
	if l.ZCodeSplit < 2 {
		l.splitZCodeDaily()
		l.ZCodeSplit, l.zsplit = 2, true
	}
	return l, true
}

// writeSchema sets the schema this build writes for one test (ledgerWriteSchema).
func writeSchema(t *testing.T, v int) {
	t.Helper()
	old := ledgerWriteSchema
	ledgerWriteSchema = v
	t.Cleanup(func() { ledgerWriteSchema = old })
}

// zcodeInput sums the stored ZCode input of the live rows and of the long ledger's days.
func zcodeInput(perf PerfLedger, long LongLedger) (live, daily int64) {
	for _, r := range perf.Rows {
		if r.Source == "zcode" && r.InputTokens != nil {
			live += *r.InputTokens
		}
	}
	for _, r := range long.Rows {
		if r.Source == "zcode" && r.InputTokens != nil {
			daily += *r.InputTokens
		}
	}
	return live, daily
}

// assertV0582Reads opens the profile's ledgers with the v0.5.82 loaders: both must be accepted and neither split
// again (the saved ZCode input stays wantInput in both).
func assertV0582Reads(t *testing.T, cache string, wantInput int64) {
	t.Helper()
	pb, err := os.ReadFile(PerfPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	lb, err := os.ReadFile(LongPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	perf, ok := v0582LoadPerf(pb)
	if !ok {
		t.Fatalf("v0.5.82 refuses perf.json (schemaVersion %d): the app stops reading and updating this history", schemaOf(t, PerfPath(cache)))
	}
	long, ok := v0582LoadLong(lb)
	if !ok {
		t.Fatalf("v0.5.82 refuses daily-long.json (schemaVersion %d)", schemaOf(t, LongPath(cache)))
	}
	if perf.zsplit || long.zsplit {
		t.Fatalf("v0.5.82 would split saved ZCode usage again (perf %v, long %v)", perf.zsplit, long.zsplit)
	}
	if live, daily := zcodeInput(perf, long); live != wantInput || daily != wantInput {
		t.Fatalf("ZCode input as v0.5.82 reads it: live %d, daily %d, want %d", live, daily, wantInput)
	}
}

// seedV0582 copies the ledgers v0.5.82 itself wrote (testdata/ledger-v0.5.82: one ZCode request, 1000 input of which
// 990 cache read, saved split as 10) into a fresh profile.
func seedV0582(t *testing.T, cache string) {
	t.Helper()
	os.MkdirAll(filepath.Join(cache, "observed"), 0o700)
	for _, p := range []string{PerfPath(cache), LongPath(cache)} {
		b, err := os.ReadFile(filepath.Join("testdata", "ledger-v0.5.82", filepath.Base(p)))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// The audit scenario: the profile holds what the app's v0.5.82 engine wrote; this build (the newer standalone CLI)
// observes more ZCode usage into it; the v0.5.82 engine must still read the result, without splitting anything again.
func TestV0582EngineReadsLedgersAfterThisWriter(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedV0582(t, cache)
	assertV0582Reads(t, cache, 10) // the fixture as written
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('b','s','glm-5.4',?,?,?,?,?,?)`, ms(t0.Add(time.Minute)), ms(t0.Add(time.Minute+time.Second)), 50, 1000, 990, 0)
	if err := ObserveZCode(cache, home, Ingest{}, t0.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if v := schemaOf(t, PerfPath(cache)); v != 1 {
		t.Fatalf("perf.json written as schema %d while the pinned engine reads only 1", v)
	}
	assertV0582Reads(t, cache, 20) // 10 saved + 10 new, nothing split twice
	// And this build still reads what it wrote, without a second split.
	perf, ok := LoadPerf(cache)
	long, lok := LoadLong(cache)
	if !ok || !lok {
		t.Fatal("this build refuses its own ledgers")
	}
	if live, daily := zcodeInput(perf, long); live != 20 || daily != 20 {
		t.Fatalf("this build reads live %d, daily %d, want 20", live, daily)
	}
}

// A profile a main build between #1577 and this change already stamped schema 2 is written back as 1 on the next
// observation, so the app's v0.5.82 engine reads it again; its ZCode usage is not split a second time.
func TestSchema2LedgersAreRestampedForTheV0582Engine(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedV0582(t, cache)
	for _, p := range []string{PerfPath(cache), LongPath(cache)} {
		b, _ := os.ReadFile(p)
		var m map[string]any
		if json.Unmarshal(b, &m) != nil {
			t.Fatal("fixture unreadable")
		}
		m["schemaVersion"] = 2
		b, _ = json.Marshal(m)
		os.WriteFile(p, b, 0o600)
	}
	if _, ok := v0582LoadPerf(mustRead(t, PerfPath(cache))); ok {
		t.Fatal("setup: v0.5.82 should refuse a schema 2 perf.json")
	}
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('b','s','glm-5.4',?,?,?,?,?,?)`, ms(t0.Add(time.Minute)), ms(t0.Add(time.Minute+time.Second)), 50, 1000, 990, 0)
	if err := ObserveZCode(cache, home, Ingest{}, t0.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	assertV0582Reads(t, cache, 20)
}

// After the flip (ledgerWriteSchema 2, a later release) the same profile is written as schema 2, which v0.5.82
// refuses by design: that release must wait until no supported pin names an engine older than v0.5.83.
func TestAfterTheFlipV0582RefusesTheLedgers(t *testing.T) {
	utc(t)
	writeSchema(t, 2)
	cache, home := t.TempDir(), t.TempDir()
	seedV0582(t, cache)
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('b','s','glm-5.4',?,?,?,?,?,?)`, ms(t0.Add(time.Minute)), ms(t0.Add(time.Minute+time.Second)), 50, 1000, 990, 0)
	if err := ObserveZCode(cache, home, Ingest{}, t0.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if _, ok := v0582LoadPerf(mustRead(t, PerfPath(cache))); ok {
		t.Fatal("v0.5.82 reads a schema 2 perf.json")
	}
	if _, ok := v0582LoadLong(mustRead(t, LongPath(cache))); ok {
		t.Fatal("v0.5.82 reads a schema 2 daily-long.json")
	}
	perf, _ := LoadPerf(cache)
	long, _ := LoadLong(cache)
	if live, daily := zcodeInput(perf, long); live != 20 || daily != 20 {
		t.Fatalf("migration to schema 2 split again: live %d, daily %d, want 20", live, daily)
	}
}

func mustRead(t *testing.T, p string) []byte {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
