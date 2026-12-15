// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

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
