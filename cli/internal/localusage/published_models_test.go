// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func TestUsageReaderPublishedIDs(t *testing.T) {
	raw, err := os.ReadFile("../../../data/client-harness-aliases.json")
	if err != nil {
		t.Fatal(err)
	}
	var data struct {
		Records []struct {
			ID         string              `json:"modelId"`
			HarnessIDs map[string][]string `json:"harnessIds"`
		} `json:"records"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatal(err)
	}
	models := []digest.Model{}
	for _, record := range data.Records {
		models = append(models, digest.Model{ID: record.ID, HarnessIDs: record.HarnessIDs})
	}
	for _, tool := range []string{"cursor", "amp", "kimi", "qwen", "gemini", "grok", "copilot", "antigravity", "opencodego"} {
		t.Run(tool, func(t *testing.T) {
			ids := publication.ModelIDs(models, tool)
			for id := range ids {
				var accepted bool
				switch tool {
				case "antigravity":
					accepted = agNormalizePublishedModel(id, agPublishedLabels(models)) != ""
				case "opencodego":
					accepted = ids[id] || openCodeModel.MatchString(id)
				case "copilot":
					accepted = copilotModel(id) != ""
				case "grok":
					accepted = historyGrokModel(id) != ""
				default:
					accepted = historyModel(id) != ""
				}
				if !accepted {
					t.Errorf("published ID rejected: %q", id)
				}
			}
		})
	}
}

func TestOpenCodeV2ReadsPublishedModelFromCache(t *testing.T) {
	path, db, a, cache := openCodeFixture(t)
	dependency := strings.Repeat("a", 64)
	client := []byte(strings.ReplaceAll(`{"schemaVersion":1,"kind":"client","dependencies":{"models":"HASH","registry":"HASH","rules":"HASH","calendar":"HASH"},"evidence":[],"data":{"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},"models":[{"id":"auto:google:0bb591b009df2469","name":"Synthetic Published","developerId":"google","recommended":"medium","harnessIds":{},"efforts":[{"effort":"medium","label":"Medium","ability":1,"cost":2,"time":null}]}],"lineups":[],"resets":[],"windows":[]}}`, "HASH", dependency))
	id := "auto:google:0bb591b009df2469"
	openCodeInsert(t, db, "published-message", "session-sensitive-canary", "assistant", openCodeJSON(id, 10, true), 1)
	first := RefreshOpenCodeV2(context.Background(), path, cache, a, testNow)
	if len(first.Rows) != 1 || first.Rows[0].Model != "" {
		t.Fatalf("initial: %+v", first)
	}
	writeUsagePublication(t, cache, client, dependency)
	d, _, err := publication.LoadShared(&store.Store{Dir: cache})
	if err != nil {
		t.Fatal(err)
	}
	if !publication.ModelIDs(d.Models, "opencode")[id] {
		t.Fatal("published ID missing in cache")
	}
	r := RefreshOpenCodeV2(context.Background(), path, cache, a, testNow.Add(time.Hour))
	if len(r.Rows) != 1 || r.Rows[0].Model != id {
		t.Fatalf("published ID rejected: %+v", r.Rows)
	}
}
