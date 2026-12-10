package speed

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// b11-owner-16: the 去向 sessions view lost the title and project of sessions the session strip still had. Both read
// the same stored sessions; a session recorded before titles existed, or read from the tail of a long rollout, kept
// neither because nothing asked the tool's own store again. One test per tool.

func codexThreads(t *testing.T, home string) *sql.DB {
	return sqliteDB(t, filepath.Join(home, ".codex", "state_5.sqlite"),
		`CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, cwd TEXT, name TEXT, title TEXT);`)
}

const (
	cxThreadA = "00000000-0000-4000-8000-0000000000a1"
	cxThreadB = "00000000-0000-4000-8000-0000000000b2"
)

func observeCodexLabels(t *testing.T, cache string, now time.Time, labels bool, rollouts ...string) {
	t.Helper()
	if err := ObserveCodex(cache, rollouts, func(string) bool { return false }, Ingest{Labels: labels}, now); err != nil {
		t.Fatal(err)
	}
}

// A Codex session recorded with no title and no folder (its rollout was read from the tail): the thread store names
// both, by the rollout path, although its rollout is not among the recent ones now.
func TestCodexSessionOutsideTheRecentRolloutsIsTitledFromTheThreadStore(t *testing.T) {
	home := d470Home(t)
	utc(t)
	cache, dir := t.TempDir(), t.TempDir()
	repo := d470Repo(t, filepath.Join(home, "code", "ping"), "")
	seedPerf(t, cache, t0.Add(-time.Minute))
	old := filepath.Join(dir, "rollout-2026-11-23T10-15-00-"+cxThreadA+".jsonl")
	recent := filepath.Join(dir, "rollout-2026-12-09T10-15-00-"+cxThreadB+".jsonl")
	writeLines(t, old, cxSession("", 0, 700)...)
	writeLines(t, recent, cxSession("", 100, 700)...)
	observeCodexLabels(t, cache, t0.Add(5*time.Minute), true, old, recent)
	l, _ := LoadPerf(cache)
	if len(l.Sessions) != 2 || l.Sessions[0].Title != "" || l.Sessions[0].ProjectRef != "" {
		t.Fatalf("the fixture sessions start with no title or project: %+v", l.Sessions)
	}
	db := codexThreads(t, home)
	exec(t, db, `INSERT INTO threads VALUES (?, ?, ?, 'Fix the tape', 'FIRST MESSAGE')`, cxThreadA, old, repo)
	exec(t, db, `INSERT INTO threads VALUES (?, ?, '', '', 'Read the brief
and fix it')`, cxThreadB, recent)
	// Only the recent rollout is listed now.
	observeCodexLabels(t, cache, t0.Add(6*time.Minute), true, recent)
	l, _ = LoadPerf(cache)
	byTitle := map[string]PerfSession{}
	for _, s := range l.Sessions {
		byTitle[s.Title] = s
	}
	if s, ok := byTitle["Fix the tape"]; !ok || s.ProjectKind != KindRepo || s.ProjectLabel != "ping" {
		t.Fatalf("the older thread has its name and its folder: %+v", l.Sessions)
	}
	if _, ok := byTitle["Read the brief and fix it"]; !ok {
		t.Fatalf("an unnamed thread is titled by its first message: %+v", l.Sessions)
	}
	// The usage view and the recent-session projection carry the same title and project.
	v := view(t, cache, t0.Add(6*time.Minute))
	rows := v.Usage(fixedPricer()).Recent7d.SessionRows
	got := map[string]string{}
	for _, r := range rows {
		if r.Title != nil && r.Label != nil {
			got[*r.Title] = *r.Label
		} else if r.Title != nil {
			got[*r.Title] = ""
		}
	}
	if got["Fix the tape"] != "ping" || len(got) != 2 {
		t.Fatalf("destinations rows: %v", got)
	}
}

// The thread is found by the id in the rollout's file name when the store has no rollout path (the new history store
// keeps its own copy of the text), and the name is never read for a session while labels are off.
func TestCodexSessionIsTitledByThreadIDWithoutARolloutPath(t *testing.T) {
	home := d470Home(t)
	utc(t)
	cache, dir := t.TempDir(), t.TempDir()
	repo := d470Repo(t, filepath.Join(home, "code", "ping"), "")
	seedPerf(t, cache, t0.Add(-time.Minute))
	p := filepath.Join(dir, "rollout-2026-11-23T10-15-00-"+cxThreadA+".jsonl")
	writeLines(t, p, cxSession("", 0, 700)...)
	observeCodexLabels(t, cache, t0.Add(5*time.Minute), true, p)
	db := codexThreads(t, home)
	exec(t, db, `INSERT INTO threads VALUES (?, '', ?, 'Fix the tape', '')`, cxThreadA, repo)
	observeCodexLabels(t, cache, t0.Add(6*time.Minute), false, p)
	if l, _ := LoadPerf(cache); l.Sessions[0].Title != "" {
		t.Fatalf("labels off, no title: %+v", l.Sessions[0])
	}
	observeCodexLabels(t, cache, t0.Add(7*time.Minute), true, p)
	l, _ := LoadPerf(cache)
	if s := l.Sessions[0]; s.Title != "Fix the tape" || s.ProjectLabel != "ping" || s.ProjectKind != KindRepo {
		t.Fatalf("%+v", s)
	}
}

// A session that already has a title or a named project keeps it; the backfill only fills.
func TestBackfillNeverReplacesATitle(t *testing.T) {
	d470Home(t)
	l := PerfLedger{titles: true, Sessions: []PerfSession{{Key: "k", Source: "codex", ProjectRule: projectRule, ProjectRef: "r", ProjectKind: KindRepo, Title: "Mine"}}}
	if l.backfillByKey("codex", map[string]sessionHint{"k": {title: "Theirs", cwd: "/x"}}) || l.Sessions[0].Title != "Mine" {
		t.Fatalf("%+v", l.Sessions[0])
	}
}

func TestZCodeSessionIsTitledAndPlacedAfterTheFact(t *testing.T) {
	d470Home(t)
	utc(t)
	cache, home, root := t.TempDir(), t.TempDir(), t.TempDir()
	repo := d470Repo(t, filepath.Join(root, "sample-repo"), "")
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), `
		CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, model_id TEXT, started_at INTEGER,
			completed_at INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
			cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, agent TEXT, mode TEXT);
		CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT, title TEXT, project_id TEXT);`)
	exec(t, db, `INSERT INTO session VALUES ('z-1', '', '', '', '')`)
	exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, reasoning_tokens)
		VALUES ('r1', 'z-1', 't', 'GLM-5.2', ?, ?, 9000, 300, 40)`, ms(t0), ms(t0.Add(20*time.Second)))
	if err := ObserveZCode(cache, home, Ingest{Labels: true}, t0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if l, _ := LoadPerf(cache); l.Sessions[0].Title != "" || l.Sessions[0].ProjectKind == KindRepo {
		t.Fatalf("%+v", l.Sessions[0])
	}
	exec(t, db, `UPDATE session SET title = 'Capacity review', directory = ? WHERE id = 'z-1'`, repo)
	if err := ObserveZCode(cache, home, Ingest{Labels: true}, t0.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if l, _ := LoadPerf(cache); l.Sessions[0].Title != "Capacity review" || l.Sessions[0].ProjectKind != KindRepo || l.Sessions[0].ProjectLabel != "sample-repo" {
		t.Fatalf("%+v", l.Sessions[0])
	}
}

func TestOpenCodeSessionTitleIsReadAndPlaceholdersAreNot(t *testing.T) {
	d470Home(t)
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (id TEXT PRIMARY KEY,session_id TEXT,type TEXT,data TEXT);
		CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT);`)
	raw := func(n int) string {
		return fmt.Sprintf(`{"id":"m%d","model":{"id":"m"},"time":{"created":%d,"completed":%d},"tokens":{"output":100}}`, n, ms(t0), ms(t0.Add(time.Second)))
	}
	exec(t, db, `INSERT INTO session VALUES ('s1', '/work/one', 'New session - 2026-12-09T10:00:00.000Z'), ('s2', '/work/two', 'Port the reader')`)
	exec(t, db, `INSERT INTO session_message VALUES ('row1','s1','assistant',?), ('row2','s2','assistant',?)`, raw(1), raw(2))
	for i := 1; i <= 2; i++ { // the session table is asked on the observation after the one that first records a session
		if err := ObserveOpenCode(cache, home, Ingest{Labels: true}, t0.Add(time.Duration(10*i)*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	l, _ := LoadPerf(cache)
	titles := map[string]bool{}
	for _, s := range l.Sessions {
		titles[s.Title] = true
	}
	if len(l.Sessions) != 2 || !titles["Port the reader"] || !titles[""] || titles["New session - 2026-12-09T10:00:00.000Z"] {
		t.Fatalf("%+v", l.Sessions)
	}
}

// Claude: a title written after the last finished turn still reaches the session.
func TestClaudeTitleWrittenAfterTheLastTurnReachesTheSession(t *testing.T) {
	home := d470Home(t)
	utc(t)
	cache, dir := t.TempDir(), t.TempDir()
	repo := d470Repo(t, filepath.Join(home, "code", "ping"), "")
	seedPerf(t, cache, t0.Add(-time.Minute))
	p := filepath.Join(dir, "s.jsonl")
	prompt := strings.Replace(ccPrompt(0), `"type":"user"`, fmt.Sprintf(`"cwd":%q,"type":"user"`, repo), 1)
	writeLines(t, p, prompt, ccReply(10, "r1", "claude-fixture", "high", "", 900, 0, "end_turn", false))
	if err := ObserveClaude(cache, p, false, Ingest{Labels: true}, t0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if l, _ := LoadPerf(cache); len(l.Sessions) != 1 || l.Sessions[0].Title != "" {
		t.Fatalf("%+v", l.Sessions)
	}
	writeLines(t, p, `{"type":"custom-title","customTitle":"Renamed later","sessionId":"s"}`)
	if err := ObserveClaude(cache, p, false, Ingest{Labels: true}, t0.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if l, _ := LoadPerf(cache); l.Sessions[0].Title != "Renamed later" {
		t.Fatalf("%+v", l.Sessions[0])
	}
	_ = os.Remove
}
