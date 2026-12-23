// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
)

func TestAccountingPublishedModelIDs(t *testing.T) {
	b, err := os.ReadFile("../../../data/client-harness-aliases.json")
	if err != nil {
		t.Fatal(err)
	}
	var data struct {
		Records []struct {
			ID         string              `json:"modelId"`
			HarnessIDs map[string][]string `json:"harnessIds"`
		} `json:"records"`
	}
	if err := json.Unmarshal(b, &data); err != nil {
		t.Fatal(err)
	}
	models := []digest.Model{}
	for _, record := range data.Records {
		models = append(models, digest.Model{ID: record.ID, HarnessIDs: record.HarnessIDs})
	}
	for _, source := range []string{"claude-code", "codex", "opencode", "zcode"} {
		t.Run(source, func(t *testing.T) {
			ids := publication.ModelIDs(models, source)
			if len(ids) == 0 {
				t.Fatal("no published IDs")
			}
			if source == "opencode" || source == "zcode" {
				read := observedPublishedModels(t, source, ids)
				for id := range ids {
					if !read[id] {
						t.Errorf("published model rejected: %q", id)
					}
				}
				return
			}
			for id := range ids {
				if clip(id) != id {
					t.Errorf("published model rejected: %q", id)
				}
				p := newAccountingParser(source, "synthetic")
				switch source {
				case "claude-code":
					p.line(0, 0, []byte(fmt.Sprintf(`{"type":"assistant","timestamp":"2026-01-05T15:00:00Z","message":{"id":"msg_1","model":%q,"usage":{"input_tokens":1,"output_tokens":1}}}`, id)))
				case "codex":
					p.line(0, 0, []byte(fmt.Sprintf(`{"type":"turn_context","payload":{"model":%q}}`, id)))
					p.line(0, 0, []byte(`{"type":"event_msg","timestamp":"2026-01-05T15:00:00Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2},"total_token_usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}}`))
				default:
					t.Fatalf("no reader for %q", source)
				}
				if len(p.records) != 1 || p.records[0].Model != id {
					t.Errorf("published model rejected: %q", id)
				}
			}
		})
	}
}

// observedPublishedModels writes one finished request per ID to the source's SQLite database and
// returns the models on the ledger rows its reader recorded.
func observedPublishedModels(t *testing.T, source string, ids map[string]bool) map[string]bool {
	t.Helper()
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	start, end := ms(t0), ms(t0.Add(time.Second))
	observe := ObserveOpenCode
	if source == "opencode" {
		t.Setenv("MODELPLAN_OPENCODE_DB", filepath.Join(home, "opencode.db"))
		db := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`)
		for id := range ids {
			exec(t, db, `INSERT INTO session_message VALUES ('session-a','assistant',?)`, fmt.Sprintf(
				`{"id":%q,"time":{"created":%d,"completed":%d},"model":{"id":%q},"tokens":{"input":1,"output":1}}`, "message-"+id, start, end, id))
		}
	} else {
		observe = ObserveZCode
		t.Setenv("MODELPLAN_ZCODE_DB", filepath.Join(home, "zcode.sqlite"))
		db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
		for id := range ids {
			exec(t, db, `INSERT INTO model_usage VALUES (?,'session-a',?,?,?,1,1,0,0)`, "request-"+id, id, start, end)
		}
	}
	if err := observe(cache, home, Ingest{}, t0.Add(10*time.Second)); err != nil {
		t.Fatal(err)
	}
	read := map[string]bool{}
	for _, row := range readPerfFile(t, cache).Rows {
		if row.Source == source {
			read[row.Model] = true
		}
	}
	return read
}
