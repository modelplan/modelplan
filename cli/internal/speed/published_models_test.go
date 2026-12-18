// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"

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
			for id := range publication.ModelIDs(models, source) {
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
					continue
				}
				if len(p.records) != 1 || p.records[0].Model != id {
					t.Errorf("published model rejected: %q", id)
				}
			}
		})
	}
}
