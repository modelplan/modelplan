// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func readPerfFile(t *testing.T, cache string) PerfLedger {
	t.Helper()
	var l PerfLedger
	b, err := os.ReadFile(PerfPath(cache))
	if err != nil || json.Unmarshal(b, &l) != nil {
		t.Fatal(err)
	}
	return l
}

func writePerfFile(t *testing.T, cache string, l PerfLedger) {
	t.Helper()
	b, _ := json.Marshal(l)
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func schemaOf(t *testing.T, path string) int {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		SchemaVersion int `json:"schemaVersion"`
	}
	if json.Unmarshal(b, &v) != nil {
		t.Fatal("unreadable", path)
	}
	return v.SchemaVersion
}

// A build that migrates (splits ZCode input once) writes schema 2 into perf.json
// and daily-long.json. An older CLI refuses anything but 1 (its loader returns not-ok, so it neither
// reads nor writes the file), so it cannot append unsplit rows to the migrated ledger.
func TestMigratedLedgersAreSchema2SoAnOlderCLIRefusesThem(t *testing.T) {
	utc(t)
	writeSchema(t, 2) // after the flip; until then the ledgers stay schema 1 (ledger_mixed_version_test.go)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute)) // a v1 ledger
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	if err := ObserveZCode(cache, home, Ingest{}, t0.Add(10*time.Second)); err != nil {
		t.Fatal(err)
	}
	if v := schemaOf(t, PerfPath(cache)); v != 2 {
		t.Fatalf("perf.json schemaVersion %d, want 2", v)
	}
	if v := schemaOf(t, LongPath(cache)); v != 2 {
		t.Fatalf("daily-long.json schemaVersion %d, want 2", v)
	}
}

// The v1 to v2 migration splits ZCode input exactly once: a v1 ledger is split on load; a v2 ledger is never
// split again, whatever its rows are stamped (a stray /1 row cannot be split a second time).
func TestZCodeSplitRunsOnlyForSchema1(t *testing.T) {
	utc(t)
	writeSchema(t, 2) // after the flip: the stray /1 row below sits in a schema 2 file
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	ObserveZCode(cache, home, Ingest{}, now)
	downgradeZCode(t, cache) // schema 1, parser /1, input back to 1000
	if r := view(t, cache, now).Ledger.Rows[0]; *r.InputTokens != 10 {
		t.Fatalf("v1 ledger not split once on load: %+v", r.TokenKinds)
	}
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	if schemaOf(t, PerfPath(cache)) != 2 {
		t.Fatal("not migrated to schema 2")
	}
	// The same build later, and a stale /1 row inside the schema 2 file: neither is split again.
	l := readPerfFile(t, cache)
	l.Rows[0].Parser = parserZCodeV1
	writePerfFile(t, cache, l)
	for i := 0; i < 3; i++ {
		ObserveZCode(cache, home, Ingest{}, now.Add(time.Duration(i+2)*time.Hour))
		if r := view(t, cache, now).Ledger.Rows[0]; *r.InputTokens != 10 {
			t.Fatalf("run %d: input %d split again", i, *r.InputTokens)
		}
	}
	lb, _ := os.ReadFile(LongPath(cache))
	var long LongLedger
	json.Unmarshal(lb, &long)
	long.ZCodeSplit = 0 // a rewrite by an older CLI that does not know the field, kept at schema 2 by the guard
	lb, _ = json.Marshal(long)
	os.WriteFile(LongPath(cache), lb, 0o600)
	if got, _ := LoadLong(cache); len(got.Rows) != 1 || *got.Rows[0].InputTokens != 10 {
		t.Fatalf("long ledger split again: %+v", got.Rows)
	}
}

// A ledger of a schema this build does not know is neither read nor overwritten.
func TestNewerSchemaLedgersAreNotOverwritten(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	ObserveZCode(cache, home, Ingest{}, now)
	l := readPerfFile(t, cache)
	l.SchemaVersion = 3
	writePerfFile(t, cache, l)
	lb, _ := os.ReadFile(LongPath(cache))
	var long LongLedger
	json.Unmarshal(lb, &long)
	long.SchemaVersion = 3
	lb, _ = json.Marshal(long)
	os.WriteFile(LongPath(cache), lb, 0o600)
	perfBefore, _ := os.ReadFile(PerfPath(cache))
	longBefore, _ := os.ReadFile(LongPath(cache))
	exec(t, db, `INSERT INTO model_usage VALUES ('b','s','glm-5.4',?,?,?,?,?,?)`, ms(t0.Add(time.Minute)), ms(t0.Add(time.Minute+time.Second)), 50, 1000, 990, 0)
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	if _, ok := LoadPerf(cache); ok {
		t.Fatal("a newer perf.json was read")
	}
	if _, ok := LoadLong(cache); ok {
		t.Fatal("a newer daily-long.json was read")
	}
	if after, _ := os.ReadFile(PerfPath(cache)); string(after) != string(perfBefore) {
		t.Fatal("a newer perf.json was overwritten")
	}
	if after, _ := os.ReadFile(LongPath(cache)); string(after) != string(longBefore) {
		t.Fatal("a newer daily-long.json was overwritten")
	}
}

// speed.json and cleared.json of a newer schema are not reset by a write of this build.
func TestNewerSchemaSpeedAndClearedAreNotReset(t *testing.T) {
	utc(t)
	cache, dir := t.TempDir(), t.TempDir()
	os.MkdirAll(cache+"/observed", 0o700)
	newer := []byte(`{"schemaVersion":2,"rows":[],"tools":{"claude":"2026-10-17T09:00:00Z"},"future":true}` + "\n")
	os.WriteFile(Path(cache), newer, 0o600)
	os.WriteFile(ClearedPath(cache), newer, 0o600)
	if !Load(cache).Newer || !LoadCleared(cache).Newer {
		t.Fatal("a newer schema was not recognised")
	}
	p := dir + "/rollout-a.jsonl"
	writeLines(t, p, cxTurnLines(0, high, 90, req{600, 10, 2})...)
	observeCx(t, cache, t0.Add(5*time.Minute), p)
	if err := MarkCleared(cache, "claude", t0); err == nil {
		t.Fatal("a clear boundary was written over a newer file")
	}
	if err := MarkClearedDB(cache, dir, "zai"); err == nil {
		t.Fatal("a clear row was written over a newer file")
	}
	for _, f := range []string{Path(cache), ClearedPath(cache)} {
		if got, _ := os.ReadFile(f); string(got) != string(newer) {
			t.Fatalf("%s overwritten: %s", f, got)
		}
	}
}
