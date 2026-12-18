// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"errors"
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
				exec(t, db, `INSERT INTO session_message VALUES ('msg', 'fixture-session', 'assistant', 1, ?)`, `{"id":"msg","time":{"created":`+itoa64(ms(t0))+`,"completed":`+itoa64(ms(t0.Add(time.Second)))+`},"model":{"id":"fixture-model","providerID":"zai"},"tokens":{"input":100,"output":10}}`)
			case "zcode":
				db := sqliteDB(t, ZCodeDB(home), `CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER, input_tokens INTEGER, output_tokens INTEGER);`)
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
