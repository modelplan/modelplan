// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestAuditSpeedUnreadableAndTooLarge(t *testing.T) {
	cache := t.TempDir()
	seedPerf(t, cache, t0)
	save := func(l *Ledger) bool {
		l.Files["file"] = Cursor{Seen: day(t0)}
		return true
	}
	for _, bad := range []string{"{", strings.Repeat(" ", maxFile+1)} {
		if err := os.WriteFile(Path(cache), []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		observe(cache, t0, save)
		if string(mustRead(t, Path(cache))) != bad {
			t.Error("overwrote unreadable speed history")
		}
	}
	if err := os.Remove(Path(cache)); err != nil {
		t.Fatal(err)
	}
	if err := observe(cache, t0, save); err != nil {
		t.Fatal(err)
	}
	before := mustRead(t, Path(cache))
	observe(cache, t0, func(l *Ledger) bool {
		l.Files[strings.Repeat("x", maxFile)] = Cursor{Seen: day(t0)}
		return true
	})
	if string(mustRead(t, Path(cache))) != string(before) {
		t.Error("wrote an unreadably large ledger")
	}
}

func TestClearDBLegacyPerformanceWatermark(t *testing.T) {
	cache := t.TempDir()
	seedPerf(t, cache, t0)
	path := PerfPath(cache)
	legacy := `{"schemaVersion":1,"stores":{"zcode:a":{"rowid":42},"opencode:b":{"rowid":70}}}`
	if err := os.WriteFile(path, []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	if _, ok := LoadPerf(cache); ok {
		t.Fatal("a ledger without a start time is not live history")
	}
	if err := MarkClearedDB(cache, "zai"); err != nil {
		t.Fatal(err)
	}
	if got := LoadCleared(cache).DBRows; len(got) != 1 || got["zai"] != 42 {
		t.Fatalf("wrong clear watermark: %v", got)
	}
	before := mustRead(t, ClearedPath(cache))
	for _, broken := range []string{
		`{`, `{"schemaVersion":1,"stores":{"zcode:a":{"rowid":"bad"}}}`,
		`{"schemaVersion":1,"stores":{"zcode:a":{"rowid":-1}}}`,
		`{"schemaVersion":2}`, `{"schemaVersion":99,"since":"2026-01-01T00:00:00Z"}`,
	} {
		if err := os.WriteFile(path, []byte(broken), 0600); err != nil {
			t.Fatal(err)
		}
		if err := MarkClearedDB(cache, "zai"); err == nil || string(mustRead(t, ClearedPath(cache))) != string(before) {
			t.Errorf("accepted broken ledger or changed boundary: %s", broken)
		}
	}
}

func TestAuditInvalidBoundary(t *testing.T) {
	for _, bad := range []string{"{", `{"schemaVersion":1,"tools":{"codex":"bad"}}`, "directory"} {
		f := newFixture(t)
		f.codexLog("rollout-a.jsonl", -1)
		seedPerf(t, f.cache, t0)
		path := ClearedPath(f.cache)
		var err error
		if bad == "directory" {
			err = os.Mkdir(path, 0700)
		} else {
			err = os.WriteFile(path, []byte(bad), 0600)
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Import(context.Background(), f.cache, ImportOptions{Codex: &ImportRoot{Dir: f.home}, Now: f.now, Admission: both()}); err == nil {
			t.Errorf("accepted invalid boundary %q", bad)
		}
		if l, _ := LoadImported(f.cache); len(l.Rows) != 0 || len(l.Coverage) != 0 {
			t.Errorf("imported through %q", bad)
		}
		if MarkCleared(f.cache, "claude", t0) == nil || MarkClearedDB(f.cache, "zai") == nil {
			t.Errorf("updated invalid boundary %q", bad)
		}
		if bad != "directory" && string(mustRead(t, path)) != bad {
			t.Error("invalid boundary changed on disk")
		}
	}
}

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

// A build that migrates (splits ZCode input once) writes its own schema into perf.json
// and daily-long.json. An older CLI refuses anything but 1 (its loader returns not-ok, so it neither
// reads nor writes the file), so it cannot append unsplit rows to the migrated ledger.
func TestMigratedLedgersCarryThisSchemaSoAnOlderCLIRefusesThem(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute)) // a v1 ledger
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	if err := ObserveZCode(cache, home, Ingest{}, t0.Add(10*time.Second)); err != nil {
		t.Fatal(err)
	}
	if v := schemaOf(t, PerfPath(cache)); v != LedgerSchema {
		t.Fatalf("perf.json schemaVersion %d, want %d", v, LedgerSchema)
	}
	if v := schemaOf(t, LongPath(cache)); v != LedgerSchema {
		t.Fatalf("daily-long.json schemaVersion %d, want %d", v, LedgerSchema)
	}
}

// The v1 to v2 migration splits ZCode input exactly once: a v1 ledger is split on load; a v2 ledger is never
// split again, whatever its rows are stamped (a stray /1 row cannot be split a second time).
func TestZCodeSplitRunsOnlyForSchema1(t *testing.T) {
	utc(t)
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
	if schemaOf(t, PerfPath(cache)) != LedgerSchema {
		t.Fatal("not migrated to this schema")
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
	l.SchemaVersion = LedgerSchema + 1
	writePerfFile(t, cache, l)
	lb, _ := os.ReadFile(LongPath(cache))
	var long LongLedger
	json.Unmarshal(lb, &long)
	long.SchemaVersion = LedgerSchema + 1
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
	if err := MarkClearedDB(cache, "zai"); err == nil {
		t.Fatal("a clear row was written over a newer file")
	}
	for _, f := range []string{Path(cache), ClearedPath(cache)} {
		if got, _ := os.ReadFile(f); string(got) != string(newer) {
			t.Fatalf("%s overwritten: %s", f, got)
		}
	}
}

func TestLegacyPerformanceWatermarkObservation(t *testing.T) {
	cache := t.TempDir()
	seedPerf(t, cache, t0)
	path := PerfPath(cache)
	for _, invalid := range []string{
		`{"schemaVersion":1,"stores":{"zcode:a":{"rowid":-1}}}`,
		`{"schemaVersion":1,"stores":{"zcode:a":{"rowid":42,"held":{"future":"account"}}}}`,
		`{"schemaVersion":1,"stores":{},"held":{"future":"account"}}`,
		`{"schemaVersion":1,"stores":{},"sessions":[{"source":"codex","held":{"future":"account"}}]}`,
		`{"schemaVersion":4,"since":"2026-01-01T00:00:00Z","sessions":[{"source":"codex","held":{"future":"account"}}]}`,
	} {
		if err := os.WriteFile(path, []byte(invalid), 0600); err != nil {
			t.Fatal(err)
		}
		if err := observePerf(cache, t0, Ingest{}, func(*PerfLedger) bool { return true }); err != nil {
			t.Fatal(err)
		}
		if string(mustRead(t, path)) != invalid {
			t.Fatalf("overwrote unrecognized history: %s", invalid)
		}
	}
	legacy := `{"schemaVersion":1,"stores":{"zcode:a":{"rowid":42},"opencode:b":{"rowid":70}}}`
	if err := os.WriteFile(path, []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	before, ok := loadPerfForWrite(cache)
	if !ok || !before.Since.IsZero() || before.Stores["zcode:a"].RowID != 42 || before.Stores["opencode:b"].RowID != 70 {
		t.Fatal("writer did not load the stored watermarks")
	}
	if err := observePerf(cache, t0, Ingest{}, func(*PerfLedger) bool { return false }); err != nil {
		t.Fatal(err)
	}
	l, ok := LoadPerf(cache)
	if !ok || !l.Since.Equal(t0) {
		t.Fatal("observation did not start a live ledger")
	}
}
