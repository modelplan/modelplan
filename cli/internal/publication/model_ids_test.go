// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"os"
	"slices"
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
	foundGLM54 := false
	for _, record := range source.Records {
		if record.ID == "glm-5.4" {
			foundGLM54 = true
			if api := record.HarnessIDs["api"]; !slices.Equal(api, []string{"glm-5.4"}) {
				t.Errorf("GLM-5.4 API identifiers = %q, want only glm-5.4", api)
			}
		}
		models = append(models, digest.Model{ID: record.ID, HarnessIDs: record.HarnessIDs})
	}
	if !foundGLM54 {
		t.Fatal("missing GLM-5.4 record")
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
	claude := ModelIDs(models, "claude")
	for _, alias := range []string{"GLM-5.4", "glm-5-4", "glm-5.4[1m]"} {
		if !claude[alias] {
			t.Errorf("Claude harness alias rejected: %q", alias)
		}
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
