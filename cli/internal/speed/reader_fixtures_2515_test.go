// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// ccusage counts a response's usage whether or not the record names its type (run: ccusage 20.1.4).
// A record that states another type is not a response, and one without an id or model names none.
func TestClaudeUsageWithoutRecordType(t *testing.T) {
	line := func(head, id, model string, in, out int) string {
		return fmt.Sprintf(`{%s"timestamp":"2026-11-04T12:00:00Z","sessionId":"fixture-session","requestId":"fixture-request","message":{"id":%q,"model":%q,"usage":{"input_tokens":%d,"output_tokens":%d}}}`, head, id, model, in, out)
	}
	for _, tc := range []struct {
		name          string
		lines         []string
		input, output int64
	}{
		{"most complete copy wins", []string{line("", "msg_a", "claude-fixture", 10, 25), line("", "msg_a", "claude-fixture", 100, 250)}, 100, 250},
		{"typed and untyped copies are one response", []string{line(`"type":"assistant",`, "msg_a", "claude-fixture", 10, 25), line("", "msg_a", "claude-fixture", 100, 250)}, 100, 250},
		{"another type", []string{line(`"type":"user",`, "msg_a", "claude-fixture", 100, 250)}, 0, 0},
		{"no response id", []string{line("", "", "claude-fixture", 100, 250)}, 0, 0},
		{"no model", []string{line("", "msg_a", "", 100, 250)}, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "history.jsonl")
			writeLines(t, path, tc.lines...)
			got := weeklyLogFixture(t, "claude-code", []string{path})
			if got.Tokens["input"] != tc.input || got.Tokens["output"] != tc.output || (tc.input > 0) != (got.Sessions == 1) {
				t.Fatalf("summary = %+v, want input %d and output %d", got, tc.input, tc.output)
			}
		})
	}
}

const zcodeNoCompletionTime = `CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, started_at INTEGER, model_id TEXT,
	provider_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_creation_input_tokens INTEGER,
	cache_read_input_tokens INTEGER, computed_total_tokens INTEGER);`

// ccusage takes completion from status and the day from started_at, so a database without
// completed_at still has usage. It has no duration: no speed may come out of it.
func TestZCodeUsageWithoutCompletionTime(t *testing.T) {
	utc(t)
	f := newFixture(t)
	start := f.now.Add(-time.Minute)
	db := sqliteDB(t, ZCodeDB(f.home), zcodeNoCompletionTime)
	for _, status := range []string{"completed", "running", "failed"} {
		exec(t, db, `INSERT INTO model_usage VALUES (?, 's', ?, 'GLM-5.3', 'builtin:zai-coding-plan', ?, 100, 10, 0, 20, 110)`, status, start.UnixMilli(), status)
	}
	check := func(name string, rows []PerfRow) {
		t.Helper()
		if len(rows) != 1 {
			t.Fatalf("%s: rows = %+v", name, rows)
		}
		r := rows[0]
		if r.Day != day(start) || r.ObservedRequests != 1 || r.ObservedOutputTokens != 10 || r.TotalTokens == nil || *r.TotalTokens != 110 {
			t.Fatalf("%s: usage = %+v", name, r)
		}
		if r.EligibleRequests != 0 || r.EndToEndRequests != 0 || r.Turns != 0 || r.GenMs != 0 || r.EndToEndMs != 0 {
			t.Fatalf("%s: speed without a recorded duration: %+v", name, r)
		}
	}
	live := PerfLedger{Since: start.Add(-time.Hour)}
	if !live.scanDB(ZCodeDB(f.home), "zcode", ParserZCode, zcodeAnchor, zcodePostClear, f.now, readZCode(zcodeFolders)) {
		t.Fatal("live scan refused the database")
	}
	check("live", live.Rows)

	job := &importJob{source: "zcode", parser: ParserZCode, db: true, root: &ImportRoot{Dir: ZCodeDB(f.home)}, now: f.now,
		ranges: []span{{start.Add(-time.Hour), f.now}}}
	if err := job.readDB(func() error { return nil }, &importProgress{}); err != nil || job.unreadable {
		t.Fatalf("import: unreadable %v, %v", job.unreadable, err)
	}
	check("import", job.rows)
}

// Without a completion time or a status nothing says a request finished: still refused.
func TestZCodeWithoutAnyCompletionEvidenceIsRefused(t *testing.T) {
	db := sqliteDB(t, filepath.Join(t.TempDir(), "db.sqlite"), `CREATE TABLE model_usage (id TEXT, session_id TEXT, model_id TEXT, started_at INTEGER, output_tokens INTEGER);
		INSERT INTO model_usage VALUES ('a', 's', 'GLM-5.3', 1000, 10);`)
	if rows, err := readZCode(zcodeFolders)(db, 0, nil); err == nil {
		t.Fatalf("read %+v from a database that records no completion", rows)
	}
}

func TestWeeklyZCodeFixtureCountsCompletedRow(t *testing.T) {
	fixture, output := filepath.Join(t.TempDir(), "loader.rs"), filepath.Join(t.TempDir(), "output.json")
	writeLines(t, fixture,
		`CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, started_at INTEGER, model_id TEXT,`,
		`provider_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER,`,
		`cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER,`,
		`computed_total_tokens INTEGER)`,
		`VALUES (?1, 'session-1', 1793793600000, 'GLM-5.3',`,
		`'builtin:zai-coding-plan', ?2, 100, 10, 0, 20, 110)`)
	files, _ := json.Marshal([]string{fixture})
	t.Setenv("WEEKLY_READER_PROVIDER", "zai")
	t.Setenv("WEEKLY_READER_FILES", string(files))
	t.Setenv("WEEKLY_READER_OUTPUT", output)
	TestWeeklyReaderFixture(t)
	const want = `{"models":["GLM-5.3"],"sessions":1,"tokens":{"total":110}}`
	if got, err := os.ReadFile(output); err != nil || string(got) != want {
		t.Fatalf("weekly summary = %s, %v, want %s", got, err, want)
	}
}
