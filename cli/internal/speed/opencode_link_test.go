package speed

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A02 (#1657 follow-up): a claude-agent OpenCode row that names its Claude Code session, inline or in session_part, is
// counted by the Claude transcript. Invariant: one request contributes to one source in the performance ledger, so
// the cockpit's usage totals count it once, whenever the link is written.
func TestOpenCodeLinkedClaudeAgentRowIsNotCounted(t *testing.T) {
	utc(t)
	claudeHistory(t, true)
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, OpenCodeDB(home), `
		CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL);
		CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
		CREATE TABLE session_part (message_id TEXT, data TEXT);`)
	exec(t, db, `INSERT INTO session_v2 VALUES ('ses-a', '/redacted')`)
	msg := func(id, provider, content string, at time.Time, out int) {
		data := fmt.Sprintf(`{"id":%q,"time":{"created":%d,"completed":%d},"model":{"id":"opus","providerID":%q},"content":%s,"tokens":{"input":1000,"output":%d,"reasoning":0,"cache":{"read":0,"write":0}}}`,
			id, ms(at), ms(at.Add(2*time.Second)), provider, content, out)
		exec(t, db, `INSERT INTO session_message VALUES (?, 'ses-a', 'assistant', ?)`, id, data)
	}
	msg("inline", "claude-agent", `[{"type":"text","native":{"sessionID":"claude-a"}}]`, t0, 10)
	msg("viapart", "claude-agent", `[]`, t0.Add(10*time.Second), 20)
	msg("unlinked", "claude-agent", `[]`, t0.Add(20*time.Second), 40)
	msg("plain", "openai", `[]`, t0.Add(30*time.Second), 80)
	exec(t, db, `INSERT INTO session_part VALUES ('viapart', '{"type":"text","native":{"sessionID":"claude-b"}}')`)
	for _, at := range []time.Duration{time.Minute, 2 * time.Minute} {
		if err := ObserveOpenCode(cache, home, Ingest{}, t0.Add(at)); err != nil {
			t.Fatal(err)
		}
	}
	d := view(t, cache, t0.Add(2*time.Minute)).Daily()
	var reqs int
	var out int64
	for _, r := range d {
		reqs += r.ObservedRequests
		out += r.ObservedOutputTokens
	}
	if reqs != 2 || out != 120 {
		t.Fatalf("linked rows must stay out of the performance ledger: %d requests, %d output; daily = %+v", reqs, out, d)
	}
}

// The link arrives in a part written after the request was counted: the request leaves every aggregate it was added
// to (day row, hour, session), once, and a later scan does not count it again.
func TestOpenCodeLateLinkRemovesCountedRequest(t *testing.T) {
	t.Run("shared day", func(t *testing.T) {
		checkOpenCodeLateLink(t, true)
	})
	t.Run("only request", func(t *testing.T) {
		checkOpenCodeLateLink(t, false)
	})
}

func checkOpenCodeLateLink(t *testing.T, shared bool) {
	t.Helper()
	utc(t)
	claudeHistory(t, true)
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, OpenCodeDB(home), `
		CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL);
		CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
		CREATE TABLE session_part (message_id TEXT, data TEXT);`)
	exec(t, db, `INSERT INTO session_v2 VALUES ('ses-a', '/redacted')`)
	msg := func(id, provider string, at time.Time, out int) {
		data := fmt.Sprintf(`{"id":%q,"time":{"created":%d,"completed":%d},"model":{"id":"opus","providerID":%q},"content":[],"tokens":{"input":1000,"output":%d,"reasoning":0,"cache":{"read":0,"write":0}}}`,
			id, ms(at), ms(at.Add(2*time.Second)), provider, out)
		exec(t, db, `INSERT INTO session_message VALUES (?, 'ses-a', 'assistant', ?)`, id, data)
	}
	msg("agent", "claude-agent", t0, 20)
	wantRequests, wantOutput := 0, int64(0)
	if shared {
		msg("plain", "openai", t0.Add(10*time.Second), 80)
		wantRequests, wantOutput = 1, 80
	}
	if err := ObserveOpenCode(cache, home, Ingest{}, t0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if d := view(t, cache, t0.Add(time.Minute)).Daily(); len(d) != 1 || d[0].ObservedRequests != wantRequests+1 {
		t.Fatalf("before the link: %+v", d)
	}
	exec(t, db, `INSERT INTO session_part VALUES ('agent', '{"type":"text","native":{"sessionID":"claude-late"}}')`)
	var v PerfView
	for _, at := range []time.Duration{2 * time.Minute, 3 * time.Minute} {
		if err := ObserveOpenCode(cache, home, Ingest{}, t0.Add(at)); err != nil {
			t.Fatal(err)
		}
		// Reload both ledgers from disk as on restart.
		v = view(t, cache, t0.Add(at))
		v.Long, v.LongOK = LoadLong(cache)
		if !v.OK || !v.LongOK {
			t.Fatal("reloading the ledgers after the late link")
		}
		for name, rows := range map[string][]Daily{"stored": v.Long.Rows, "exported": v.DailyLong()} {
			if len(rows) != wantRequests || shared && (rows[0].Day != day(t0) || rows[0].ObservedRequests != 1 ||
				rows[0].ObservedOutputTokens != 80 || rows[0].InputTokens == nil || *rows[0].InputTokens != 1000) {
				t.Errorf("%s long day at %s after the late link: %+v", name, at, rows)
			}
		}
	}
	var reqs int
	var out int64
	for _, r := range v.Daily() {
		reqs += r.ObservedRequests
		out += r.ObservedOutputTokens
	}
	if reqs != wantRequests || out != wantOutput {
		t.Fatalf("day rows after the late link: %d requests %d output", reqs, out)
	}
	var hreqs int
	for _, h := range v.Ledger.Hourly {
		hreqs += h.ObservedRequests
	}
	if hreqs != wantRequests {
		t.Fatalf("hourly rows after the late link: %+v", v.Ledger.Hourly)
	}
	for _, r := range v.Ledger.Rows {
		if len(r.Slots) != wantRequests || shared && r.Slots[0].Output != 80 {
			t.Fatalf("the linked request must leave its time slot too: %+v", r.Slots)
		}
	}
	var sreqs int
	var sout int64
	for _, s := range v.Ledger.Sessions {
		for _, day := range s.Days {
			sreqs += day.ObservedRequests
			sout += day.ObservedOutputTokens
		}
	}
	if sreqs != wantRequests || sout != wantOutput {
		t.Fatalf("session days after the late link: %d requests %d output", sreqs, sout)
	}
	if shared {
		// A later write prunes the detail rows. The corrected day must survive on its own.
		later := t0.Add(PerfKeep + 24*time.Hour)
		if err := observePerf(cache, later, Ingest{}, func(*PerfLedger) bool { return true }); err != nil {
			t.Fatal(err)
		}
		v = view(t, cache, later)
		v.Long, v.LongOK = LoadLong(cache)
		if d := v.DailyLong(); !v.OK || !v.LongOK || len(v.Ledger.Rows) != 0 || len(d) != 1 ||
			d[0].Day != day(t0) || d[0].ObservedRequests != 1 || d[0].ObservedOutputTokens != 80 {
			t.Fatalf("after pruning: detail %+v, long %+v", v.Ledger.Rows, d)
		}
	}
}

// A09: with project labels off the title column is not selected at all, so a session title is never read into memory.
func TestOpenCodeSessionsQueryOmitsTitleWhileLabelsAreOff(t *testing.T) {
	cache, home := t.TempDir(), t.TempDir()
	_ = cache
	db := sqliteDB(t, filepath.Join(home, "opencode.db"), `
		CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT, project_id TEXT);`)
	exec(t, db, `INSERT INTO session_v2 VALUES ('ses-a', '/redacted', 'secret title', NULL)`)
	off, err := openCodeSessions(db, false)
	if err != nil || len(off) != 1 || off[0].name != "" || off[0].cwd != "/redacted" {
		t.Fatalf("labels off: %+v %v", off, err)
	}
	if q := openCodeSessionsQuery(db, "session_v2", false); strings.Contains(q, "title") {
		t.Fatalf("labels off must not select the title column: %s", q)
	}
	on, err := openCodeSessions(db, true)
	if err != nil || len(on) != 1 || on[0].name != "secret title" {
		t.Fatalf("labels on: %+v %v", on, err)
	}
}
