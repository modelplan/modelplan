// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Reference: ccusage@2228f95 rust/adapters/zcode/src/parser.rs row_to_entry (input minus cache) and
// ccusage@58866ba6 rust/adapters/opencode (tokens kept apart from the reported total). Our own
// stored-ledger migration: the references only fix the row semantics.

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

// AUD-04: OpenCode usage saved by the writer before #1433 counted the part of a reported total the
// buckets leave unexplained as generated output. Rows whose source rows are still in the database are
// replaced by the current accounting; a row the database no longer holds keeps the old figure and
// its old parser, nothing is fabricated for it; nothing is counted twice.
func TestReview1577DerivedRecordedTotal(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`)
	msg := func(id string, at time.Time, tokens string) {
		data := fmt.Sprintf(`{"id":"%s","time":{"created":%d,"completed":%d},"model":{"id":"m"},"tokens":%s}`, id, ms(at), ms(at.Add(time.Second)), tokens)
		exec(t, db, `INSERT INTO session_message VALUES ('s','assistant',?)`, data)
	}
	// 340 tokens of the reported total of 500 are unexplained: the old accounting made them output.
	msg("a", t0, `{"input":100,"output":10,"cache":{"read":50,"write":0},"total":500}`)
	msg("b", t0.Add(time.Minute), `{"input":1,"output":2,"total":3}`)
	if err := ObserveOpenCode(cache, home, Ingest{}, t0.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Rewrite what the writer before the fix saved: parser /1, unexplained tokens inside output, no total.
	const old = "opencode-db/1"
	l := readPerfFile(t, cache)
	l.Reconciled = nil
	for i := range l.Rows {
		l.Rows[i].Parser, l.Rows[i].ObservedOutputTokens, l.Rows[i].TotalTokens = old, l.Rows[i].ObservedOutputTokens+340, nil
	}
	for i := range l.Hourly {
		l.Hourly[i].ObservedOutputTokens, l.Hourly[i].TotalTokens = l.Hourly[i].ObservedOutputTokens+340, nil
	}
	for i := range l.Sessions {
		for j := range l.Sessions[i].Days {
			l.Sessions[i].Days[j].ObservedOutputTokens += 340
			l.Sessions[i].Days[j].Kinds.TotalTokens = nil
		}
	}
	// A request the database no longer holds, saved by the old writer.
	gone := l.Rows[0]
	gone.Model, gone.ObservedRequests, gone.ObservedOutputTokens, gone.TotalTokens = "gone", 1, 77, nil
	l.Rows = append(l.Rows, gone)
	writePerfFile(t, cache, l)
	if lb, err := os.ReadFile(LongPath(cache)); err == nil {
		var long LongLedger
		if json.Unmarshal(lb, &long) != nil {
			t.Fatal("long ledger")
		}
		for i := range long.Rows {
			long.Rows[i].ObservedOutputTokens += 340
		}
		lb, _ = json.Marshal(long)
		os.WriteFile(LongPath(cache), lb, 0o600)
	}

	check := func(label string) {
		t.Helper()
		l := readPerfFile(t, cache)
		var m, g []PerfRow
		for _, r := range l.Rows {
			if r.Model == "m" {
				m = append(m, r)
			} else {
				g = append(g, r)
			}
		}
		if len(m) != 1 || m[0].Parser != ParserOpenCode || m[0].ObservedRequests != 2 || m[0].ObservedOutputTokens != 12 || m[0].TotalTokens == nil || *m[0].TotalTokens != 503 {
			t.Fatalf("%s: replaced row %+v", label, m)
		}
		if ParserOpenCode == old {
			t.Fatalf("%s: the accounting change was not versioned", label)
		}
		if len(g) != 1 || g[0].Parser != old || g[0].ObservedOutputTokens != 77 || g[0].ObservedRequests != 1 {
			t.Fatalf("%s: unavailable row %+v", label, g)
		}
		for _, h := range l.Hourly {
			if h.ObservedOutputTokens != 12 || h.TotalTokens == nil || *h.TotalTokens != 503 {
				t.Fatalf("%s: hourly %+v", label, h)
			}
		}
		for _, s := range l.Sessions {
			for _, d := range s.Days {
				if d.ObservedOutputTokens != 12 || d.Kinds.TotalTokens == nil || *d.Kinds.TotalTokens != 503 {
					t.Fatalf("%s: session day %+v", label, d)
				}
			}
		}
		long, _ := LoadLong(cache)
		for _, d := range long.Rows {
			if d.Model == "m" && d.ObservedOutputTokens != 12 {
				t.Fatalf("%s: long ledger %+v", label, d)
			}
		}
	}
	if err := ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	check("first run")
	first, _ := os.ReadFile(PerfPath(cache))
	for i := 2; i <= 3; i++ {
		ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Duration(i)*time.Hour))
		check(fmt.Sprintf("run %d", i))
	}
	if again, _ := os.ReadFile(PerfPath(cache)); string(again) != string(first) {
		t.Fatal("a later run changed the ledger")
	}
}

// AUD-04: a bucket that matches neither accounting (a day the upgrade split) keeps its old parser.
func TestOpenCodeAmbiguousBucketKeepsItsParser(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`)
	data := fmt.Sprintf(`{"id":"a","time":{"created":%d,"completed":%d},"model":{"id":"m"},"tokens":{"input":100,"output":10,"total":500}}`, ms(t0), ms(t0.Add(time.Second)))
	exec(t, db, `INSERT INTO session_message VALUES ('s','assistant',?)`, data)
	ObserveOpenCode(cache, home, Ingest{}, t0.Add(5*time.Minute))
	l := readPerfFile(t, cache)
	l.Reconciled = nil
	l.Rows[0].Parser, l.Rows[0].ObservedOutputTokens = "opencode-db/1", 123 // neither 10 nor 400
	writePerfFile(t, cache, l)
	ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Hour))
	if r := readPerfFile(t, cache).Rows[0]; r.Parser != "opencode-db/1" || r.ObservedOutputTokens != 123 {
		t.Fatalf("%+v", r)
	}
}

// intermediateZCode rewrites the saved ledgers as the writer between #1382 and #1561 left them: the
// input already split from the cache (10 of 1000), still stamped zcode-db/1, no stamp on the long ledger.
func intermediateZCode(t *testing.T, cache string) {
	t.Helper()
	l := readPerfFile(t, cache)
	l.Reconciled = nil
	for i := range l.Rows {
		l.Rows[i].Parser = parserZCodeV1
	}
	writePerfFile(t, cache, l)
	var long LongLedger
	if lb, err := os.ReadFile(LongPath(cache)); err == nil && json.Unmarshal(lb, &long) == nil {
		long.ZCodeSplit = 0
		lb, _ = json.Marshal(long)
		os.WriteFile(LongPath(cache), lb, 0o600)
	}
}

// AUD-05: usage the intermediate writer already split is not split again by the migration: the
// buckets the database vouches for are reconciled in every saved view; a bucket it cannot vouch for
// is left as the migration made it.
func TestZCodeIntermediateWriterRowsAreReconciledFromSourceRows(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	for _, id := range []string{"a", "b"} {
		exec(t, db, `INSERT INTO model_usage VALUES (?,'s','glm-5.4',?,?,?,?,?,?)`, id, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	}
	exec(t, db, `INSERT INTO model_usage VALUES ('c','s','glm-odd',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	if err := ObserveZCode(cache, home, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	intermediateZCode(t, cache)
	// The odd bucket claims three requests where the database has one: nothing vouches for it.
	l := readPerfFile(t, cache)
	for i := range l.Rows {
		if l.Rows[i].Model == "glm-odd" {
			l.Rows[i].ObservedRequests = 3
		}
	}
	writePerfFile(t, cache, l)
	check := func(label string, at time.Time) {
		t.Helper()
		v := view(t, cache, at)
		long, _ := LoadLong(cache)
		var got, odd *PerfRow
		for i := range v.Ledger.Rows {
			switch v.Ledger.Rows[i].Model {
			case "glm-5.4":
				got = &v.Ledger.Rows[i]
			case "glm-odd":
				odd = &v.Ledger.Rows[i]
			}
		}
		if got == nil || got.Parser != ParserZCode || got.ObservedRequests != 2 || *got.InputTokens != 20 || zcodeTotal(got.TokenKinds, got.ObservedOutputTokens) != 2100 {
			t.Fatalf("%s: live row %+v", label, got)
		}
		if odd == nil || odd.ObservedRequests != 3 || *odd.InputTokens != 0 {
			t.Fatalf("%s: unvouched bucket %+v", label, odd)
		}
		for _, d := range long.Rows {
			if d.Model == "glm-5.4" && *d.InputTokens != 20 {
				t.Fatalf("%s: long ledger %+v", label, d)
			}
		}
		for _, h := range v.Ledger.Hourly {
			if h.Model == "glm-5.4" && *h.InputTokens != 20 {
				t.Fatalf("%s: hourly input %d", label, *h.InputTokens)
			}
		}
		for _, s := range v.Ledger.Sessions {
			for _, d := range s.Days {
				if d.Model == "glm-5.4" && *d.Kinds.InputTokens != 20 {
					t.Fatalf("%s: session input %d", label, *d.Kinds.InputTokens)
				}
			}
		}
	}
	if err := ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	check("first run", now.Add(time.Hour))
	first, _ := os.ReadFile(PerfPath(cache))
	for i := 2; i <= 3; i++ {
		ObserveZCode(cache, home, Ingest{}, now.Add(time.Duration(i)*time.Hour))
		check(fmt.Sprintf("run %d", i), now.Add(time.Duration(i)*time.Hour))
	}
	if again, _ := os.ReadFile(PerfPath(cache)); string(again) != string(first) {
		t.Fatal("a later run changed the ledger")
	}
}

// AUD-05: a ledger #1561 already migrated twice (stamped zcode-db/2 with the cache taken out again) is
// repaired the same way.
func TestZCodeAlreadyDoubleSplitRowsAreRepaired(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	ObserveZCode(cache, home, Ingest{}, now)
	l := readPerfFile(t, cache)
	l.Reconciled = nil
	zero := int64(0)
	l.Rows[0].InputTokens = &zero
	writePerfFile(t, cache, l)
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	if r := readPerfFile(t, cache).Rows[0]; *r.InputTokens != 10 {
		t.Fatalf("%+v", r)
	}
}

// opencodeLedgerOfTheOldWriter: a database of two requests, counted by the current writer, then rewritten
// as the writer before #1433 saved it (parser /1, 340 unexplained tokens inside output, no total) in the
// live, hourly, session and long ledgers.
func opencodeLedgerOfTheOldWriter(t *testing.T) (cache, home string, db *sql.DB) {
	t.Helper()
	utc(t)
	cache, home = t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	db = sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`)
	opencodeMsg(t, db, "a", t0, `{"input":100,"output":10,"cache":{"read":50,"write":0},"total":500}`)
	opencodeMsg(t, db, "b", t0.Add(time.Minute), `{"input":1,"output":2,"total":3}`)
	if err := ObserveOpenCode(cache, home, Ingest{}, t0.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	l := readPerfFile(t, cache)
	l.Reconciled = nil
	for i := range l.Rows {
		l.Rows[i].Parser, l.Rows[i].ObservedOutputTokens, l.Rows[i].TotalTokens = parserOpenCodeV1, l.Rows[i].ObservedOutputTokens+340, nil
	}
	for i := range l.Hourly {
		l.Hourly[i].ObservedOutputTokens, l.Hourly[i].TotalTokens = l.Hourly[i].ObservedOutputTokens+340, nil
	}
	for i := range l.Sessions {
		for j := range l.Sessions[i].Days {
			l.Sessions[i].Days[j].ObservedOutputTokens += 340
			l.Sessions[i].Days[j].Kinds.TotalTokens = nil
		}
	}
	writePerfFile(t, cache, l)
	var long LongLedger
	lb, err := os.ReadFile(LongPath(cache))
	if err != nil || json.Unmarshal(lb, &long) != nil {
		t.Fatal("long ledger", err)
	}
	for i := range long.Rows {
		long.Rows[i].ObservedOutputTokens += 340
	}
	lb, _ = json.Marshal(long)
	os.WriteFile(LongPath(cache), lb, 0o600)
	return cache, home, db
}

func opencodeMsg(t *testing.T, db *sql.DB, id string, at time.Time, tokens string) {
	t.Helper()
	data := fmt.Sprintf(`{"id":"%s","time":{"created":%d,"completed":%d},"model":{"id":"m"},"tokens":%s}`, id, ms(at), ms(at.Add(time.Second)), tokens)
	exec(t, db, `INSERT INTO session_message VALUES ('s','assistant',?)`, data)
}

func opencodeOut(t *testing.T, cache string) (live, long int64, parser string) {
	t.Helper()
	l := readPerfFile(t, cache)
	for _, r := range l.Rows {
		if r.Model == "m" {
			live, parser = r.ObservedOutputTokens, r.Parser
		}
	}
	var lg LongLedger
	lb, _ := os.ReadFile(LongPath(cache))
	json.Unmarshal(lb, &lg)
	for _, d := range lg.Rows {
		if d.Model == "m" {
			long = d.ObservedOutputTokens
		}
	}
	return
}

// macrev2-1577-3: an aggregate that does not hold exactly the replaced requests gets no recorded total.
func TestReview1577IncompleteEvidenceLeavesTheTotalUnknown(t *testing.T) {
	cache, home, _ := opencodeLedgerOfTheOldWriter(t)
	l := readPerfFile(t, cache)
	for i := range l.Hourly {
		l.Hourly[i].ObservedRequests++ // an hour that also holds a request the database does not
		l.Hourly[i].ObservedOutputTokens += 7
	}
	writePerfFile(t, cache, l)
	if err := ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	for _, h := range readPerfFile(t, cache).Hourly {
		if h.TotalTokens != nil || h.ObservedOutputTokens != 19 {
			t.Fatalf("hourly %+v", h)
		}
	}
}

// macrev2-1577-1: a database replaced after the usage was saved, whose rows happen to match the old
// bucket's day, model, count and stale sum, is not the database that was read: nothing is overwritten.
func TestReview1577ReplacementDB(t *testing.T) {
	cache, home, db := opencodeLedgerOfTheOldWriter(t)
	db.Close()
	os.Remove(OpenCodeDB(home))
	db = sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`)
	opencodeMsg(t, db, "x", t0, `{"input":100,"output":10,"cache":{"read":50,"write":0},"total":500}`)
	opencodeMsg(t, db, "y", t0.Add(time.Minute), `{"input":1,"output":2,"total":3}`)
	ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Hour))
	ObserveOpenCode(cache, home, Ingest{}, t0.Add(2*time.Hour))
	l := readPerfFile(t, cache)
	var old *PerfRow
	for i := range l.Rows {
		if l.Rows[i].Parser == parserOpenCodeV1 {
			old = &l.Rows[i]
		}
	}
	if old == nil || old.ObservedOutputTokens != 352 || old.ObservedRequests != 2 {
		t.Fatalf("saved live row overwritten: %+v", old)
	}
	var lg LongLedger
	lb, _ := os.ReadFile(LongPath(cache))
	json.Unmarshal(lb, &lg)
	for _, d := range lg.Rows {
		if d.ObservedOutputTokens < 352 {
			t.Fatalf("long ledger overwritten: %+v", d)
		}
	}
}

// macrev2-1577-2: the long ledger cannot be read at first: nothing is repaired or counted meanwhile; once it can
// be, the repair completes once, and a request that arrived in between is counted once.
func TestReview1577LongRepairLostOnReadFailure(t *testing.T) {
	cache, home, db := opencodeLedgerOfTheOldWriter(t)
	if err := os.Chmod(LongPath(cache), 0); err != nil {
		t.Fatal(err)
	}
	opencodeMsg(t, db, "c", t0.Add(2*time.Minute), `{"input":1,"output":4,"total":5}`)
	ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Hour))
	if live, _, p := opencodeOut(t, cache); live != 352 || p != parserOpenCodeV1 {
		t.Fatalf("repaired or counted while the long ledger was unreadable: %d %s", live, p)
	}
	if readPerfFile(t, cache).Reconciled[reconStampOpenCode] {
		t.Fatal("stamped before the long ledger was repaired")
	}
	os.Chmod(LongPath(cache), 0o600)
	var first string
	for i := 0; i < 3; i++ {
		ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Duration(2+i)*time.Hour))
		live, long, _ := opencodeOut(t, cache)
		if live != 16 || long != 16 { // 10+2 repaired, +4 from c counted once
			t.Fatalf("run %d: live %d long %d, want 16 and 16", i, live, long)
		}
		l := readPerfFile(t, cache)
		n := 0
		for _, r := range l.Rows {
			n += r.ObservedRequests
		}
		if n != 3 {
			t.Fatalf("run %d: %d requests, want 3", i, n)
		}
		if b, _ := os.ReadFile(PerfPath(cache)); i == 0 {
			first = string(b)
		} else if string(b) != first {
			t.Fatalf("run %d changed a settled ledger", i)
		}
	}
}

func zcodeImportFixture(t *testing.T) (f *fixture, home string, db *sql.DB) {
	f = newFixture(t)
	home = t.TempDir()
	db = sqliteDB(t, ZCodeDB(home), zcodeSchema)
	insert := func(id string, at time.Time) {
		exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
			VALUES (?, 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, id, ms(at), ms(at.Add(time.Second)))
	}
	insert("a", t0.Add(-48*time.Hour))
	insert("b", t0.Add(-48*time.Hour))
	insert("live", t0.Add(time.Minute))
	seedPerf(t, f.cache, t0)
	if err := ObserveZCode(f.cache, home, Ingest{}, t0.Add(time.Hour)); err != nil { // the live reader's cursor
		t.Fatal(err)
	}
	if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: admitted(consent.ScopeZaiLocalHistory)}); err != nil {
		t.Fatal(err)
	}
	if err := ObserveZCode(f.cache, home, Ingest{}, t0.Add(2*time.Hour)); err != nil { // the live repair settles
		t.Fatal(err)
	}
	return f, home, db
}

// legacyImport rewrites the imported history as the intermediate writer saved it: already split, stamped /1, no repair stamp.
func legacyImport(t *testing.T, cache string) {
	t.Helper()
	var led ImportLedger
	b, _ := os.ReadFile(ImportPath(cache))
	json.Unmarshal(b, &led)
	led.Reconciled = nil
	for i := range led.Rows {
		led.Rows[i].Parser = parserZCodeV1
	}
	b, _ = json.Marshal(led)
	os.WriteFile(ImportPath(cache), b, 0o600)
}

func importedInput(t *testing.T, cache string) int64 {
	t.Helper()
	l, _ := LoadImported(cache)
	if len(l.Rows) != 1 || l.Rows[0].ObservedRequests != 2 {
		t.Fatalf("%+v", l.Rows)
	}
	return *l.Rows[0].InputTokens
}

// AUD-05: imported history the intermediate writer saved is repaired when the database is the one that was read.
func TestZCodeImportedIntermediateRowsAreReconciled(t *testing.T) {
	f, home, _ := zcodeImportFixture(t)
	legacyImport(t, f.cache)
	if err := ObserveZCode(f.cache, home, Ingest{}, f.now); err != nil {
		t.Fatal(err)
	}
	if got := importedInput(t, f.cache); got != 20 {
		t.Fatalf("input %d, want 20", got)
	}
}

// macrev2-1577-1: the same legacy import against a replaced database whose rows coincide: not repaired.
func TestReview1577ReplacementZCodeImport(t *testing.T) {
	f, home, db := zcodeImportFixture(t)
	legacyImport(t, f.cache)
	db.Close()
	os.Remove(ZCodeDB(home))
	db = sqliteDB(t, ZCodeDB(home), zcodeSchema)
	for _, id := range []string{"p", "q"} {
		exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
			VALUES (?, 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, id, ms(t0.Add(-48*time.Hour)), ms(t0.Add(-48*time.Hour+time.Second)))
	}
	exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
		VALUES ('other', 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, ms(t0.Add(time.Minute)), ms(t0.Add(time.Minute+time.Second)))
	ObserveZCode(f.cache, home, Ingest{}, f.now)
	ObserveZCode(f.cache, home, Ingest{}, f.now.Add(time.Hour))
	if got := importedInput(t, f.cache); got != 0 { // as the load left it: the migration's figure, not the replacement rows'
		t.Fatalf("imported input %d: repaired from a replaced database", got)
	}
}

// macrev2-1577-2: a legacy import written after the live ledger was already repaired is repaired once, and stays.
func TestReview1577LegacyImportAfterReconcileStamp(t *testing.T) {
	f, home, _ := zcodeImportFixture(t)
	if !readPerfFile(t, f.cache).Reconciled[reconStampZCode] {
		t.Fatal("the live repair did not run first")
	}
	legacyImport(t, f.cache)
	var first string
	for i := 0; i < 3; i++ {
		ObserveZCode(f.cache, home, Ingest{}, f.now.Add(time.Duration(i)*time.Hour))
		if got := importedInput(t, f.cache); got != 20 {
			t.Fatalf("run %d: input %d, want 20", i, got)
		}
		if b, _ := os.ReadFile(ImportPath(f.cache)); i == 0 {
			first = string(b)
		} else if string(b) != first {
			t.Fatalf("run %d changed a settled imported ledger", i)
		}
	}
}

// macrev2-1577-2: an imported ledger that cannot be read is repaired once it can be, without holding back the live ledger.
func TestReview1577ImportedRepairRetriesAfterReadFailure(t *testing.T) {
	f, home, _ := zcodeImportFixture(t)
	legacyImport(t, f.cache)
	if err := os.Chmod(ImportPath(f.cache), 0); err != nil {
		t.Fatal(err)
	}
	ObserveZCode(f.cache, home, Ingest{}, f.now)
	os.Chmod(ImportPath(f.cache), 0o600)
	ObserveZCode(f.cache, home, Ingest{}, f.now.Add(time.Hour))
	if got := importedInput(t, f.cache); got != 20 {
		t.Fatalf("input %d, want 20", got)
	}
}
