// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestDoctorUsageLedgerReaders(t *testing.T) {
	for _, source := range toolid.LedgerSources() {
		t.Run(source, func(t *testing.T) {
			grantLocalHistory(t)
			t.Setenv("MODELPLAN_HISTORY", "")
			home, _ := os.UserHomeDir()
			f := newFixture(t)
			t.Setenv("CLAUDE_CONFIG_DIR", f.claude)
			t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
			t.Setenv("MODELPLAN_ZCODE_DB", "")
			t.Setenv("MODELPLAN_OPENCODE_DB", "")
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				s.Scopes[toolid.LocalHistoryScope(source)] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			check := func() (int, []string, string) {
				return CheckUsage(context.Background(), source, home, f.home, f.now, consent.Capture())
			}
			if n, _, state := check(); n != 0 || (state != "SKIP" && state != "") {
				t.Fatalf("empty reader: %d %s", n, state)
			}
			switch source {
			case "claude-code":
				f.claudeLog("fixture.jsonl", 0)
			case "codex":
				f.codexLog("rollout-fixture.jsonl", 0)
			case "opencode":
				db := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, project_id TEXT, fork_session_id TEXT, fork_boundary TEXT);
				CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL);`)
				exec(t, db, `INSERT INTO session_v2 VALUES ('fixture-session', '/fixture-project', NULL, NULL, NULL)`)
				exec(t, db, `WITH RECURSIVE past(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM past WHERE i < ?)
					INSERT INTO session_message SELECT 'old-' || i, 'old-session', 'assistant', i,
					json_object('time', json_object('created', ?, 'completed', ?), 'model', json_object('id', 'old-model'))
					FROM past`, dbBatch, ms(f.now.AddDate(0, 0, -31)), ms(f.now.AddDate(0, 0, -31).Add(time.Second)))
				exec(t, db, `INSERT INTO session_message VALUES ('msg', 'fixture-session', 'assistant', 1, ?)`, `{"id":"msg","time":{"created":`+itoa64(ms(t0))+`,"completed":`+itoa64(ms(t0.Add(time.Second)))+`},"model":{"id":"fixture-model","providerID":"zai"},"tokens":{"input":100,"output":10}}`)
			case "zcode":
				db := sqliteDB(t, ZCodeDB(home), `CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER, input_tokens INTEGER, output_tokens INTEGER);`)
				exec(t, db, `WITH RECURSIVE past(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM past WHERE i < ?)
					INSERT INTO model_usage SELECT 'old-' || i, 'old-session', 'old-model', 'completed', ?, ?, 10, 20 FROM past`,
					dbBatch, ms(f.now.AddDate(0, 0, -31)), ms(f.now.AddDate(0, 0, -31).Add(time.Second)))
				exec(t, db, `INSERT INTO model_usage VALUES ('req', 'fixture-session', 'fixture-model', 'completed', ?, ?, 10, 20)`, ms(t0), ms(t0.Add(time.Second)))
			}
			if n, ids, state := check(); n != 1 || len(ids) != 1 || state != "" {
				t.Fatalf("sessions=%d ids=%v state=%s", n, ids, state)
			}
			// The same production open seam must surface read failures.
			switch source {
			case "claude-code", "codex":
				old := importOpen
				importOpen = func(string) (*os.File, error) { return nil, errors.New("private-fixture-path") }
				if _, _, state := check(); state != "FAIL" {
					t.Error("unreadable log:", state)
				}
				importOpen = old
			case "opencode", "zcode":
				path := OpenCodeDB(home)
				if source == "zcode" {
					path = ZCodeDB(home)
				}
				// Rename the fixture database before installing a corrupt one.
				if err := os.Rename(path, path+".fixture"); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("malformed"), 0600); err != nil {
					t.Fatal(err)
				}
				if _, _, state := check(); state != "FAIL" {
					t.Error("unreadable database:", state)
				}
			}
			t.Setenv("MODELPLAN_HISTORY", "off")
			if _, _, state := check(); state != "SKIP" {
				t.Fatal("privacy off", state)
			}
		})
	}
}

func TestDoctorUsageRevocationStopsDiscovery(t *testing.T) {
	for _, source := range []string{"claude-code", "codex"} {
		t.Run(source, func(t *testing.T) {
			grantLocalHistory(t)
			t.Setenv("MODELPLAN_HISTORY", "")
			f := newFixture(t)
			t.Setenv("CLAUDE_CONFIG_DIR", f.claude)
			f.claudeLog("fixture.jsonl", 0)
			f.codexLog("rollout-fixture.jsonl", 0)
			walk, open := importWalkDir, importOpen
			t.Cleanup(func() { importWalkDir, importOpen = walk, open })
			var revoked bool
			importWalkDir = func(root string, visit fs.WalkDirFunc) error {
				if revoked {
					t.Fatal("began reading another root after revocation")
				}
				return walk(root, func(path string, entry fs.DirEntry, err error) error {
					if path == root || err != nil {
						return visit(path, entry, err)
					}
					if revoked || !entry.IsDir() {
						t.Fatal("entered a protected directory after revocation")
					}
					if err := consent.Change(consent.Path(), func(s *consent.State) error {
						scope := toolid.LocalHistoryScope(source)
						record := s.Scopes[scope]
						record.Allowed, record.At = false, f.now
						s.Scopes[scope] = record
						return nil
					}); err != nil {
						t.Fatal(err)
					}
					revoked = true
					if err := visit(path, entry, nil); err != fs.SkipAll {
						t.Fatalf("walk callback allowed descent after revocation: %v", err)
					}
					return fs.SkipAll
				})
			}
			importOpen = func(string) (*os.File, error) {
				t.Fatal("opened a log after revocation")
				return nil, fs.ErrPermission
			}
			home, _ := os.UserHomeDir()
			if n, ids, state := CheckUsage(context.Background(), source, home, f.home, f.now, consent.Capture()); !revoked || n != 0 || len(ids) != 0 || state != "SKIP" {
				t.Fatalf("revoked=%v sessions=%d models=%v result=%s", revoked, n, ids, state)
			}
		})
	}
}

func TestDoctorUsageLogDiagnostics(t *testing.T) {
	for _, source := range []string{"claude-code", "codex"} {
		t.Run(source, func(t *testing.T) {
			grantLocalHistory(t)
			t.Setenv("MODELPLAN_HISTORY", "")
			f := newFixture(t)
			t.Setenv("CLAUDE_CONFIG_DIR", f.claude)
			home, _ := os.UserHomeDir()
			check := func() (int, []string, string) {
				return CheckUsage(context.Background(), source, home, f.home, f.now, consent.Capture())
			}
			var log string
			var unsupported string
			if source == "claude-code" {
				log = filepath.Join(f.claude, "projects", canaryPath, "first.jsonl")
				ts := t0.Format(time.RFC3339Nano)
				record := `{"type":"assistant","timestamp":"` + ts + `","sessionId":"shared-session","message":{"id":"msg_fixture","model":"fixture","usage":{"input_tokens":1,"output_tokens":2}}}`
				writeLines(t, log, record)
				writeLines(t, filepath.Join(filepath.Dir(log), "copy.jsonl"), record)
				unsupported = `{"type":"assistant","timestamp":"` + ts + `","message":{"model":"fixture","usage":{"unsupported":1}}}`
			} else {
				log = f.codexLog("rollout-fixture.jsonl", 0)
				unsupported = `{"type":"token_usage_record","timestamp":"` + t0.Format(time.RFC3339Nano) + `","payload":{"response_id":"fixture","usage":{"unsupported":1}}}`
			}
			if n, ids, state := check(); n != 1 || len(ids) != 1 || state != "" {
				t.Fatalf("sessions=%d models=%v result=%s", n, ids, state)
			}
			valid, err := os.ReadFile(log)
			if err != nil {
				t.Fatal(err)
			}
			for _, broken := range []string{"{malformed", unsupported} {
				if err := os.WriteFile(log, append(append([]byte{}, valid...), []byte(broken+"\n")...), 0o600); err != nil {
					t.Fatal(err)
				}
				if n, ids, state := check(); n != 0 || len(ids) != 0 || state != "FAIL" {
					t.Fatalf("sessions=%d models=%v result=%s", n, ids, state)
				}
			}
		})
	}
}

// #2270: a completed recent OpenCode message whose tokens object the production decoder cannot read
// fails the diagnostic. A recorded zero, or no tokens object at all, is not a decoding failure.
func TestDoctorUsageOpenCodeUnsupportedTokens(t *testing.T) {
	for _, tc := range []struct{ name, tokens, want string }{
		{"unknown fields", `,"tokens":{"unsupported":1}`, "FAIL"},
		{"counts as strings", `,"tokens":{"input":"100","output":"10"}`, "FAIL"},
		{"not an object", `,"tokens":[100,10]`, "FAIL"},
		{"recorded zero", `,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}}`, ""},
		{"no tokens", ``, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			grantLocalHistory(t)
			t.Setenv("MODELPLAN_HISTORY", "")
			home, _ := os.UserHomeDir()
			f := newFixture(t)
			t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
			t.Setenv("MODELPLAN_OPENCODE_DB", "")
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				s.Scopes[toolid.LocalHistoryScope(toolid.OpenCodeSource)] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			db := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);`)
			for id, tokens := range map[string]string{"good": `,"tokens":{"input":100,"output":10}`, "other": tc.tokens} {
				exec(t, db, `INSERT INTO session_message VALUES (?, 'fixture-session', 'assistant', ?)`, id,
					`{"id":"`+id+`","time":{"created":`+itoa64(ms(t0))+`,"completed":`+itoa64(ms(t0.Add(time.Second)))+`},"model":{"id":"fixture-model"}`+tokens+`}`)
			}
			if _, _, state := CheckUsage(context.Background(), toolid.OpenCodeSource, home, f.home, f.now, consent.Capture()); state != tc.want {
				t.Fatalf("result %q, want %q", state, tc.want)
			}
		})
	}
}

// #2894: a completed recent OpenCode record with a token field that is no number is unreadable and
// fails the diagnostic; the valid record after it is still read and counted.
func TestDoctorUsageOpenCodeBrokenTokenFieldThenValid(t *testing.T) {
	for _, tc := range []struct{ name, tokens string }{
		{"input", `{"input":"invalid","output":10}`},
		{"output", `{"input":100,"output":"invalid"}`},
		{"reasoning", `{"input":100,"reasoning":"invalid"}`},
		{"total", `{"input":100,"total":"invalid"}`},
		{"cache read", `{"input":100,"cache":{"read":"invalid","write":0}}`},
		{"cache write", `{"input":100,"cache":{"read":0,"write":{}}}`},
		{"fraction the reader cannot scan", `{"input":1.5,"output":10}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			grantLocalHistory(t)
			t.Setenv("MODELPLAN_HISTORY", "")
			home, _ := os.UserHomeDir()
			f := newFixture(t)
			t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
			t.Setenv("MODELPLAN_OPENCODE_DB", "")
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				s.Scopes[toolid.LocalHistoryScope(toolid.OpenCodeSource)] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			db := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);`)
			insert := func(id, tokens string) {
				exec(t, db, `INSERT INTO session_message VALUES (?, ?, 'assistant', ?)`, id, id+"-session",
					`{"id":"`+id+`","time":{"created":`+itoa64(ms(t0))+`,"completed":`+itoa64(ms(t0.Add(time.Second)))+`},"model":{"id":"`+id+`-model"},"tokens":`+tokens+`}`)
			}
			insert("broken", tc.tokens)
			insert("valid", `{"input":100,"output":10}`)
			n, ids, state := CheckUsage(context.Background(), toolid.OpenCodeSource, home, f.home, f.now, consent.Capture())
			if state != "FAIL" || n != 1 || len(ids) != 1 || ids[0] != "valid-model" {
				t.Fatalf("sessions=%d ids=%v state=%q, want 1 [valid-model] FAIL", n, ids, state)
			}
		})
	}
}
