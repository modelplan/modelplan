// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

const zcodeSchema = `
	CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, model_id TEXT, started_at INTEGER,
		completed_at INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
		cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, agent TEXT, mode TEXT);
	CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT, title TEXT, project_id TEXT);`

// The ZCode tab was empty for a database full of requests: the live reader counts only requests
// that start after the ledger does, and the importer read Claude Code and Codex only.
func TestAuditMalformedZCodePage(t *testing.T) {
	f := newFixture(t)
	path := ZCodeDB(t.TempDir())
	db := sqliteDB(t, path, zcodeSchema)
	exec(t, db, `WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n < ?)
		INSERT INTO model_usage(id, model_id, started_at, completed_at, output_tokens)
		SELECT n, 'glm', ?, ?, CASE WHEN n = 1 THEN 'invalid' ELSE 10 END FROM ids`,
		dbBatch+1, ms(t0), ms(t0.Add(time.Second)))
	_, err := Import(context.Background(), f.cache, ImportOptions{
		Now: f.now, ZCode: &ImportRoot{Dir: path}, Admission: admitted(consent.ScopeZaiLocalHistory),
	})
	if err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(f.cache)
	if n, _ := total(l, "zcode"); n != dbBatch {
		t.Fatalf("got %d requests, want %d", n, dbBatch)
	}
}

func TestImportReadsZCodeDatabaseBeforeTheLiveLedger(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	db := sqliteDB(t, ZCodeDB(home), zcodeSchema)
	exec(t, db, `INSERT INTO session VALUES ('z-secret-id', '/work/secret-dir', '', 'Secret title', 'prj-1')`)
	row := func(id string, at time.Time, done bool, out int, model string) {
		var end any
		if done {
			end = ms(at.Add(5 * time.Second))
		}
		exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
			VALUES (?, 'z-secret-id', 't', ?, ?, ?, 9000, ?, 7000)`, id, model, ms(at), end, out)
	}
	day := func(n float64) time.Time { return t0.Add(time.Duration(n * dayS * float64(time.Second))) }
	row("a", day(-3), true, 300, "glm-5.3")
	row("b", day(-2), true, 200, "glm-5.3-flash")
	row("running", day(-1), false, 0, "glm-5.3")
	row("ancient", day(-90), true, 999, "glm-5.3")
	row("after-ledger", day(1), true, 888, "glm-5.3") // the live reader's, not the importer's
	seedPerf(t, f.cache, day(0))

	run := func(adm *consent.Admission, root *ImportRoot) ImportResult {
		t.Helper()
		res, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: root, Now: f.now, Admission: adm})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	zc := func(res ImportResult) SourceResult {
		t.Helper()
		for _, s := range res.Sources {
			if s.Source == "zcode" {
				return s
			}
		}
		t.Fatalf("no zcode result: %+v", res)
		return SourceResult{}
	}
	root := &ImportRoot{Dir: ZCodeDB(home)}
	// Without the grant nothing is read.
	if res := run(admitted(), root); zc(res).Status != StatusNoConsent {
		t.Fatalf("no consent: %+v", res)
	}
	if l, _ := LoadImported(f.cache); len(l.Rows) != 0 {
		t.Fatalf("rows without a grant: %+v", l.Rows)
	}
	adm := admitted(consent.ScopeZaiLocalHistory)
	res := run(adm, root)
	if s := zc(res); s.Status != StatusImported || s.Turns != 2 {
		t.Fatalf("result: %+v", res)
	}
	l, _ := LoadImported(f.cache)
	if r, o := total(l, "zcode"); r != 2 || o != 500 {
		t.Fatalf("zcode %d/%d: %+v", r, o, l.Rows)
	}
	for _, r := range l.Rows {
		if r.Origin != OriginImport || r.GrantEpoch == nil || r.Parser != ParserZCode {
			t.Fatalf("untagged row %+v", r)
		}
	}
	// The cockpit's 7/30-day view counts them.
	v := PerfView{Ledger: PerfLedger{Since: day(0)}, OK: true, Recording: true, Now: f.now}
	if rows := v.ImportedRows(l, *adm); len(rows) != 2 {
		t.Fatalf("view rows: %+v", rows)
	}
	// A second import adds nothing; coverage is kept.
	first, _ := os.ReadFile(ImportPath(f.cache))
	run(adm, root)
	if again, _ := os.ReadFile(ImportPath(f.cache)); string(again) != string(first) {
		t.Fatal("a second import changed the ledger")
	}
	if _, rows, ok := ImportedCoverage(f.cache, "zcode"); !ok || rows != 2 {
		t.Fatalf("coverage: %v %d", ok, rows)
	}
	for _, leak := range []string{"Secret title", "z-secret-id", "secret-dir", home} {
		if strings.Contains(string(first), leak) {
			t.Fatalf("ledger holds %q", leak)
		}
	}
}

// A missing database, or one without the usage table, is an honest nothing, not an error.
func TestImportZCodeWithoutUsageTable(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	seedPerf(t, f.cache, t0)
	adm := admitted(consent.ScopeZaiLocalHistory)
	imp := func() ImportResult {
		res, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	if res := imp(); zcStatus(res) != StatusNothing {
		t.Fatalf("missing db: %+v", res)
	}
	os.Remove(ImportPath(f.cache))
	sqliteDB(t, filepath.Join(home, ".zcode", "cli", "db", "db.sqlite"), `CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT)`)
	if res := imp(); zcStatus(res) != StatusNothing {
		t.Fatalf("no usage table: %+v", res)
	}
}

func zcStatus(res ImportResult) string {
	for _, s := range res.Sources {
		if s.Source == "zcode" {
			return s.Status
		}
	}
	return ""
}
