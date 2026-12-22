// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
)

func TestClaudeSessionPublishedIDs(t *testing.T) {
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
	ids := publication.ModelIDs(models, "claude")
	for id := range ids {
		body, err := json.Marshal(map[string]any{"message": map[string]string{"model": id}})
		if err != nil {
			t.Fatal(err)
		}
		if got := parseClaudeSessionFieldsPublished(body, func(model string) bool { return ids[model] }).Model; got != id {
			t.Errorf("published ID %q rejected: %q", id, got)
		}
	}
}
