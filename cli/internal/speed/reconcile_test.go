// SPDX-License-Identifier: MIT
package speed

import (
	"context"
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
func TestOpenCodeOldAccountingIsReplacedFromSourceRows(t *testing.T) {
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
			if h.ObservedOutputTokens != 12 {
				t.Fatalf("%s: hourly %+v", label, h)
			}
		}
		for _, s := range l.Sessions {
			for _, d := range s.Days {
				if d.ObservedOutputTokens != 12 {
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
	l.Reconciled, l.SchemaVersion = nil, 1 // written before the schema bump
	for i := range l.Rows {
		l.Rows[i].Parser = parserZCodeV1
	}
	writePerfFile(t, cache, l)
	var long LongLedger
	if lb, err := os.ReadFile(LongPath(cache)); err == nil && json.Unmarshal(lb, &long) == nil {
		long.SchemaVersion, long.ZCodeSplit = 1, 0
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

// AUD-05: imported history the intermediate writer saved is reconciled as well.
func TestZCodeImportedIntermediateRowsAreReconciled(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	db := sqliteDB(t, ZCodeDB(home), zcodeSchema)
	for _, id := range []string{"a", "b"} {
		exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
			VALUES (?, 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, id, ms(t0.Add(-48*time.Hour)), ms(t0.Add(-48*time.Hour+time.Second)))
	}
	seedPerf(t, f.cache, t0)
	adm := admitted(consent.ScopeZaiLocalHistory)
	if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm}); err != nil {
		t.Fatal(err)
	}
	var led ImportLedger
	b, _ := os.ReadFile(ImportPath(f.cache))
	json.Unmarshal(b, &led)
	for i := range led.Rows {
		led.Rows[i].Parser = parserZCodeV1 // the intermediate writer: already split, still /1
	}
	b, _ = json.Marshal(led)
	os.WriteFile(ImportPath(f.cache), b, 0o600)
	if err := ObserveZCode(f.cache, home, Ingest{}, f.now); err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(f.cache)
	if len(l.Rows) != 1 || l.Rows[0].Parser != ParserZCode || l.Rows[0].ObservedRequests != 2 || *l.Rows[0].InputTokens != 20 {
		t.Fatalf("%+v", l.Rows)
	}
}

// AUD-06: a database that was absent, or had no usage table, at the first import does not make its
// span covered: the same range is read again once the database is readable.
func TestImportZCodeUnreadableDatabaseStaysOwed(t *testing.T) {
	for name, prep := range map[string]func(home string){
		"absent": func(string) {},
		"no usage table": func(home string) {
			sqliteDB(t, ZCodeDB(home), `CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT)`)
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			home := t.TempDir()
			seedPerf(t, f.cache, t0)
			prep(home)
			adm := admitted(consent.ScopeZaiLocalHistory)
			imp := func() ImportResult {
				res, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm})
				if err != nil {
					t.Fatal(err)
				}
				return res
			}
			if res := imp(); zcStatus(res) != StatusNothing {
				t.Fatalf("unreadable: %+v", res)
			}
			if _, _, ok := ImportedCoverage(f.cache, "zcode"); ok {
				t.Fatal("an unreadable database was recorded as imported")
			}
			os.Remove(ZCodeDB(home))
			db := sqliteDB(t, ZCodeDB(home), zcodeSchema)
			exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
				VALUES ('a', 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, ms(t0.Add(-48*time.Hour)), ms(t0.Add(-48*time.Hour+time.Second)))
			if res := imp(); zcStatus(res) != StatusImported {
				t.Fatalf("readable: %+v", res)
			}
			l, _ := LoadImported(f.cache)
			if len(l.Rows) != 1 || l.Rows[0].ObservedRequests != 1 {
				t.Fatalf("history missing after the database came back: %+v", l.Rows)
			}
		})
	}
}

// AUD-06: a readable usage table with no rows in the span is still a finished import.
func TestImportZCodeReadableEmptyDatabaseIsCovered(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	seedPerf(t, f.cache, t0)
	sqliteDB(t, ZCodeDB(home), zcodeSchema)
	adm := admitted(consent.ScopeZaiLocalHistory)
	if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm}); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := ImportedCoverage(f.cache, "zcode"); !ok {
		t.Fatal("an empty but readable database was not recorded as imported")
	}
}
