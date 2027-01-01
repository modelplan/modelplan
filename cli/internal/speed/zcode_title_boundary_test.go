// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"context"
	"database/sql/driver"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"modernc.org/sqlite"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// F07 (audit 2026-12-14, P2-02). Invariant: while project labels are off, no read of ZCode's database
// selects a session title (D470), and the reads that only need usage (the regional-price backfill and
// the history import) select no session folder or project either. Nothing from those columns reaches
// the ledger or any file under the cache.

const (
	f07Title  = "F07 sensitive session title"
	f07Folder = "/work/f07-sensitive-folder"
)

var (
	f07Once  sync.Once
	f07Mu    sync.Mutex
	f07Reads = map[string]int{}
)

// f07DB creates a ZCode database whose session table is a view: each value read from its folder,
// project or title column passes through mp_f07_read, which counts it. SQLite computes a view column
// only when a query selects it, so a count above zero means some query selected that column.
func f07DB(t *testing.T, path string) {
	t.Helper()
	f07Once.Do(func() {
		sqlite.MustRegisterScalarFunction("mp_f07_read", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
			f07Mu.Lock()
			defer f07Mu.Unlock()
			switch col := args[0].(type) {
			case string:
				f07Reads[col]++
			case []byte:
				f07Reads[string(col)]++
			}
			return args[1], nil
		})
	})
	db := sqliteDB(t, path, `
		CREATE TABLE model_usage (
			id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, started_at INTEGER, completed_at INTEGER,
			output_tokens INTEGER, input_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
			provider_id TEXT
		);
		CREATE TABLE session_rows (id TEXT PRIMARY KEY, directory TEXT, project_id TEXT, title TEXT);
		CREATE VIEW session AS SELECT id,
			mp_f07_read('directory', directory) AS directory,
			mp_f07_read('project_id', project_id) AS project_id,
			mp_f07_read('title', title) AS title
			FROM session_rows;`)
	exec(t, db, "INSERT INTO session_rows VALUES ('session-one', ?, 'prj-f07', ?)", f07Folder, f07Title)
	for i, provider := range []string{"account:zai-individual-coding-plan", "account:bigmodel-individual-coding-plan", "custom-host"} {
		at := t0.Add(time.Duration(i) * time.Minute)
		exec(t, db, "INSERT INTO model_usage VALUES (?, 'session-one', 'glm-test', ?, ?, 17, 1000, 30, 5, ?)",
			i, ms(at), ms(at.Add(time.Second)), provider)
	}
	f07Reset()
}

func f07Reset() {
	f07Mu.Lock()
	defer f07Mu.Unlock()
	clear(f07Reads)
}

// f07Selected: how many values each guarded column gave since the last reset.
func f07Selected() map[string]int {
	f07Mu.Lock()
	defer f07Mu.Unlock()
	out := map[string]int{}
	for k, v := range f07Reads {
		out[k] = v
	}
	return out
}

// f07NotWritten fails when any file under dir holds the title or folder.
func f07NotWritten(t *testing.T, dir string) {
	t.Helper()
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		b, _ := os.ReadFile(p)
		for _, s := range []string{f07Title, f07Folder} {
			if bytes.Contains(b, []byte(s)) {
				t.Errorf("%s holds %q", p, s)
			}
		}
		return nil
	})
}

func f07Env(t *testing.T) {
	utc(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_ZCODE_DB", "")
}

func TestF07_D470_LabelsOffZCodeReadsSelectNoTitle(t *testing.T) {
	f07Env(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-48*time.Hour))
	path := ZCodeDB(home)
	f07DB(t, path)
	now := t0.Add(4 * time.Hour)

	// The live scan with labels off: the folder and project make the session's project reference,
	// the title is never selected.
	if err := ObserveZCode(cache, home, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	if got := f07Selected(); got["title"] != 0 {
		t.Errorf("scan with labels off selected titles: %v", got)
	}
	l, ok := loadPerf(cache)
	if !ok || len(l.Sessions) != 1 || l.Sessions[0].ProjectRef == "" || l.Sessions[0].Title != "" {
		t.Fatalf("scan did not record the session with a project and no title: %+v", l.Sessions)
	}

	// The ledger an older release left: no regional prices yet, and sessions under an older project rule
	// so the session table is read again.
	if err := observePerf(cache, now, Ingest{}, func(l *PerfLedger) bool {
		for i := range l.Rows {
			l.Rows[i].Slots = nil
		}
		for i := range l.Sessions {
			l.Sessions[i].ProjectRule = 0
			for j := range l.Sessions[i].Days {
				l.Sessions[i].Days[j].EndpointBuckets = nil
			}
		}
		for k, c := range l.Stores {
			c.ZCodeEndpoints, c.ZCodeSessionEndpoints = false, false
			l.Stores[k] = c
		}
		return true
	}); err != nil {
		t.Fatal(err)
	}

	// The price backfill matches usage to sessions by id alone.
	f07Reset()
	if err := observePerf(cache, now.Add(time.Minute), Ingest{}, func(l *PerfLedger) bool {
		return l.backfillZCodeEndpoints(path, now.Add(time.Minute))
	}); err != nil {
		t.Fatal(err)
	}
	if got := f07Selected(); got["title"] != 0 || got["directory"] != 0 || got["project_id"] != 0 {
		t.Errorf("price backfill selected session fields beyond the id: %v", got)
	}
	l, _ = loadPerf(cache)
	if len(l.Rows) != 1 || len(l.Rows[0].Slots) != 2 || len(l.Sessions[0].Days[0].EndpointBuckets) != 2 {
		t.Fatalf("backfill did not recover the regional prices: %+v %+v", l.Rows, l.Sessions)
	}

	// The project re-attribution reads the session table again: still no title.
	f07Reset()
	if err := ObserveZCode(cache, home, Ingest{}, now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if got := f07Selected(); got["title"] != 0 || got["directory"] == 0 {
		t.Errorf("re-attribution with labels off: want folders and no titles, selected %v", got)
	}
	f07NotWritten(t, cache)
}

// With labels on the title is read as a guard for the project label only (a label that repeats it is refused). Nothing
// states its origin, so it is not kept (#4252).
func TestF07_D470_LabelsOnZCodeKeepsNoTitle(t *testing.T) {
	f07Env(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-48*time.Hour))
	f07DB(t, ZCodeDB(home))
	if err := ObserveZCode(cache, home, Ingest{Labels: true}, t0.Add(4*time.Hour)); err != nil {
		t.Fatal(err)
	}
	l, ok := loadPerf(cache)
	if !ok || len(l.Sessions) != 1 || l.Sessions[0].Title != "" || l.Sessions[0].Origin() != TitleUnknown {
		t.Fatalf("labels on: a title of unknown origin was kept: %+v", l.Sessions)
	}
	f07NotWritten(t, cache)
}

// The history import counts usage only: it selects no session field at all.
func TestF07_D470_ZCodeImportSelectsNoSessionFields(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	f07DB(t, ZCodeDB(home))
	seedPerf(t, f.cache, t0.Add(24*time.Hour))
	res, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: admitted(consent.ScopeZaiLocalHistory)})
	if err != nil {
		t.Fatal(err)
	}
	imported := false
	for _, s := range res.Sources {
		imported = imported || s.Source == "zcode" && s.Status == StatusImported && s.Turns == 3
	}
	if !imported {
		t.Fatalf("import did not read the three requests: %+v", res)
	}
	if got := f07Selected(); got["title"] != 0 || got["directory"] != 0 || got["project_id"] != 0 {
		t.Errorf("import selected session fields: %v", got)
	}
	f07NotWritten(t, f.cache)
}
