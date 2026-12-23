// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/digest"
)

func TestPublishedUsageModelIDs(t *testing.T) {
	data, err := os.ReadFile("../../../data/client-harness-aliases.json")
	if err != nil {
		t.Fatal(err)
	}
	var source struct {
		Records []struct {
			ID         string              `json:"modelId"`
			HarnessIDs map[string][]string `json:"harnessIds"`
		} `json:"records"`
	}
	if err := json.Unmarshal(data, &source); err != nil {
		t.Fatal(err)
	}
	models := []digest.Model{}
	for _, record := range source.Records {
		models = append(models, digest.Model{ID: record.ID, HarnessIDs: record.HarnessIDs})
	}
	for _, tool := range []string{"claude", "codex", "cursor", "copilot", "gemini", "grok", "kimi", "zai", "qwen", "opencodego", "amp", "droid", "antigravity"} {
		t.Run(tool, func(t *testing.T) {
			ids := ModelIDs(models, tool)
			if len(ids) == 0 {
				t.Fatal("missing published IDs")
			}
			for _, m := range models {
				if !ids[m.ID] {
					t.Errorf("published ID rejected: %q", m.ID)
				}
			}
		})
	}
	if !ModelIDs(models, "claude")["glm-5.4[1m]"] {
		t.Fatal("Claude harness alias rejected")
	}
	if ModelIDs(models, "codex")["glm-5.4[1m]"] {
		t.Fatal("foreign harness alias admitted")
	}
}

// Only LoadModelIDs tells "no publication could be read" apart; CachedModelIDs answers nil as before.
func TestLoadModelIDsReportsAnUnreadablePublication(t *testing.T) {
	cache := t.TempDir()
	if ids, err := LoadModelIDs(cache, "qwen"); err == nil || ids != nil {
		t.Fatal(ids, err)
	}
	if ids := CachedModelIDs(cache, "qwen"); ids != nil {
		t.Fatal(ids)
	}
}
