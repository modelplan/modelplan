// SPDX-License-Identifier: MIT
package speed

import (
	"bufio"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// The weekly job uses the production accounting decoder and reducer, with
// fixture paths supplied through an out-of-tree checkout.
func TestWeeklyReaderFixture(t *testing.T) {
	if os.Getenv("WEEKLY_READER_FILES") == "" {
		t.Skip("weekly fixture checkout required")
	}
	var paths []string
	if err := json.Unmarshal([]byte(os.Getenv("WEEKLY_READER_FILES")), &paths); err != nil {
		t.Fatal(err)
	}
	source := toolid.LedgerSource(os.Getenv("WEEKLY_READER_PROVIDER"))
	if source == "" {
		t.Fatal("unknown usage provider")
	}
	if source == "zcode" || source == "opencode" {
		weeklyDatabaseFixture(t, source, paths[0])
		return
	}
	out, err := json.Marshal(weeklyLogFixture(t, source, paths))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("WEEKLY_READER_OUTPUT"), out, 0600); err != nil {
		t.Fatal(err)
	}
}

type weeklyLogUsage struct {
	Sessions int              `json:"sessions"`
	Models   []string         `json:"models"`
	Tokens   map[string]int64 `json:"tokens"`
}

func weeklyLogFixture(t *testing.T, source string, paths []string) weeklyLogUsage {
	t.Helper()
	ledger := accountingLedger{Version: 1, Files: map[string]usageFile{}}
	for _, path := range paths {
		f, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		p := newAccountingParser(source, path)
		scan := bufio.NewScanner(f)
		scan.Buffer(make([]byte, 4096), maxLine)
		for scan.Scan() {
			p.line(0, 0, scan.Bytes())
		}
		f.Close()
		if err := scan.Err(); err != nil {
			t.Fatal(err)
		}
		p.finish()
		ledger.Files[path] = usageFile{Source: source, Session: usageHash(p.session), Parent: p.parent, Started: p.started, Ownership: ownershipRead, Records: p.records}
	}
	cache := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(accountingPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := saveAccounting(cache, ledger); err != nil {
		t.Fatal(err)
	}
	_, sources, sessions := accountingRowsBySession(cache)
	if sources == nil {
		t.Fatal("could not read fixture accounting ledger")
	}
	models := map[string]bool{}
	tokens := map[string]int64{"total": 0, "input": 0, "output": 0}
	for _, records := range sessions {
		for _, r := range records {
			models[r.Model] = true
			tokens["total"] += r.Buckets.Sum()
			tokens["input"] += r.Buckets.Input
			tokens["output"] += r.Buckets.Output
		}
	}
	ids := []string{}
	for id := range models {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return weeklyLogUsage{Sessions: len(sessions), Models: ids, Tokens: tokens}
}

func TestWeeklyReaderFixtureDeduplicatesResponses(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.jsonl")
	writeLines(t, path,
		`{"type":"assistant","timestamp":"2026-11-04T12:00:00Z","sessionId":"fixture-session","requestId":"fixture-request","message":{"id":"msg_fixture","model":"fixture-model","usage":{"input_tokens":10,"output_tokens":25}}}`,
		`{"type":"assistant","timestamp":"2026-11-04T12:00:01Z","sessionId":"fixture-session","requestId":"fixture-request","message":{"id":"msg_fixture","model":"fixture-model","usage":{"input_tokens":100,"output_tokens":250}}}`,
	)
	got := weeklyLogFixture(t, "claude-code", []string{path})
	if got.Sessions != 1 || len(got.Models) != 1 || got.Models[0] != "fixture-model" ||
		got.Tokens["input"] != 100 || got.Tokens["output"] != 250 || got.Tokens["total"] != 350 {
		t.Fatalf("weekly summary = %+v", got)
	}
}

// The upstream database fixtures are generated from literals in the reference
// tests. Extract their data fields and reconstruct only the native input schema;
// do not run the reference checkout's code in our issue-writing job.
func weeklyDatabaseFixture(t *testing.T, source, fixture string) {
	t.Helper()
	b, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	text := string(b)
	capture := func(pattern string) []string {
		match := regexp.MustCompile(pattern).FindStringSubmatch(text)
		if len(match) == 0 {
			t.Fatal("reference database fixture shape changed")
		}
		return match[1:]
	}
	number := func(raw string) int64 {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "fixture.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(statement string, args ...any) {
		if _, err := db.Exec(statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	var rows []dbRow
	switch source {
	case "zcode":
		// This is the current-schema completed-row fixture in ccusage's loader test.
		capture(`(?s)CREATE TABLE model_usage \(.*?provider_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER,\s*cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER,\s*computed_total_tokens INTEGER\s*\)`)
		values := capture(`(?s)VALUES \(\?1, 'session-1', ([0-9]+), '([A-Za-z0-9.-]+)',\s*'([A-Za-z0-9:-]+)', \?2, ([0-9]+), ([0-9]+), ([0-9]+), ([0-9]+), ([0-9]+)\)`)
		exec(`CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, started_at INTEGER, model_id TEXT, provider_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER, computed_total_tokens INTEGER)`)
		exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, version TEXT)`)
		exec(`INSERT INTO session VALUES ('session-1','/project','0.16.3')`)
		for _, status := range []string{"completed", "running"} {
			exec(`INSERT INTO model_usage VALUES (?, 'session-1', ?, ?, ?, ?, ?, ?, ?, ?, ?)`, status, number(values[0]), values[1], values[2], status, number(values[3]), number(values[4]), number(values[5]), number(values[6]), number(values[7]))
		}
		rows, err = readZCodeRows(db, "1=1", zcodeSessionID)
		if err != nil {
			t.Fatal(err)
		}
	case "opencode":
		// Tokei's v2-only session fixture, using the data from the current Python test.
		model := capture(`def v2_assistant\(self, created, input_tokens, model="([A-Za-z0-9.-]+)"`)[0]
		input := number(capture(`self.v2_assistant\(created, ([0-9]+)\)`)[0])
		counts := capture(`"tokens": \{"input": input_tokens, "output": ([0-9]+), "reasoning": ([0-9]+),\s*"cache": \{"read": ([0-9]+), "write": ([0-9]+)\}`)
		capture(`CREATE TABLE session_message \(id TEXT PRIMARY KEY, session_id TEXT, type TEXT, "\s*"seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT\)`)
		exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT)`)
		exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)`)
		exec(`CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)`)
		exec(`INSERT INTO session VALUES ('ses-1','/work/tokei')`)
		created := int64(1786909042666)
		// Tokei counts this assistant as complete and sets time_updated to created.
		// Carry that fixture timestamp into the completion field our reader uses.
		data, _ := json.Marshal(map[string]any{"type": "assistant", "model": map[string]string{"id": model, "providerID": "anthropic"}, "tokens": map[string]any{"input": input, "output": number(counts[0]), "reasoning": number(counts[1]), "cache": map[string]int64{"read": number(counts[2]), "write": number(counts[3])}}, "time": map[string]int64{"created": created, "completed": created}})
		exec(`INSERT INTO session_message VALUES ('msg-1','ses-1','user',0,?,?, '{}')`, created, created)
		exec(`INSERT INTO session_message VALUES ('msg-2','ses-1','assistant',1,?,?,?)`, created, created, string(data))
		rows, err = queryOpenCode(db, "1=1")
		if err != nil {
			t.Fatal(err)
		}
	}
	sessions := map[string]bool{}
	models := map[string]bool{}
	var total int64
	for _, row := range rows {
		if row.end <= 0 {
			continue
		}
		sessions[row.session] = true
		models[row.model] = true
		if row.TotalTokens != nil {
			total += *row.TotalTokens
		} else if source == "opencode" {
			t.Fatal("OpenCode fixture produced no token total")
		}
	}
	if source == "opencode" && len(sessions) == 0 {
		t.Fatal("OpenCode fixture produced no completed assistant row")
	}
	ids := []string{}
	for id := range models {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out, err := json.Marshal(map[string]any{"sessions": len(sessions), "models": ids, "tokens": map[string]int64{"total": total}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("WEEKLY_READER_OUTPUT"), out, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestWeeklyOpenCodeFixtureCountsCompletedAssistant(t *testing.T) {
	fixture := filepath.Join(t.TempDir(), "test_opencode_sqlite.py")
	writeLines(t, fixture,
		`def v2_assistant(self, created, input_tokens, model="claude-sonnet-4.6"):`,
		`    "tokens": {"input": input_tokens, "output": 10, "reasoning": 3, "cache": {"read": 4, "write": 5}},`,
		`    "time": {"created": created},`,
		`CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, "`,
		`"seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)`,
		`self.v2_assistant(created, 100)`,
	)
	output := filepath.Join(t.TempDir(), "output.json")
	t.Setenv("WEEKLY_READER_PROVIDER", "opencodego")
	files, err := json.Marshal([]string{fixture})
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("WEEKLY_READER_FILES", string(files))
	t.Setenv("WEEKLY_READER_OUTPUT", output)
	TestWeeklyReaderFixture(t)
	got, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"models":["claude-sonnet-4.6"],"sessions":1,"tokens":{"total":122}}`
	if string(got) != want {
		t.Fatalf("weekly summary = %s, want %s", got, want)
	}
}
