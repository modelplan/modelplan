// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"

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
	for _, tool := range []string{"cursor", "amp", "kimi", "qwen", "gemini", "grok", "copilot", "antigravity", "opencodego", "droid"} {
		t.Run(tool, func(t *testing.T) {
			ids := publication.ModelIDs(models, tool)
			if len(ids) == 0 {
				t.Fatal("no published IDs")
			}
			if tool == "opencodego" {
				// The real reader: the published cache, the SQLite projection, then the model on the row.
				path, db, a, cache := openCodeFixture(t)
				published := []any{}
				for _, m := range models {
					published = append(published, map[string]any{"id": m.ID, "name": "Synthetic", "developerId": "synthetic", "recommended": "medium", "harnessIds": m.HarnessIDs,
						"efforts": []any{map[string]any{"effort": "medium", "label": "Medium", "ability": 1, "cost": 2, "time": nil}}})
				}
				list, err := json.Marshal(published)
				if err != nil {
					t.Fatal(err)
				}
				dependency := strings.Repeat("a", 64)
				writeUsagePublication(t, cache, []byte(strings.ReplaceAll(`{"schemaVersion":1,"kind":"client","dependencies":{"models":"HASH","registry":"HASH","rules":"HASH","calendar":"HASH"},"evidence":[],"data":{"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},"models":`+string(list)+`,"lineups":[],"resets":[],"windows":[]}}`, "HASH", dependency)), dependency)
				for id := range ids {
					openCodeInsert(t, db, "message-"+id, "session-sensitive-canary", "assistant", openCodeJSON(id, 10, true), 1)
				}
				r := RefreshOpenCodeV2(context.Background(), path, cache, a, testNow)
				read := map[string]bool{}
				for _, row := range r.Rows {
					read[row.Model] = true
				}
				for id := range ids {
					if !read[id] {
						t.Errorf("published ID rejected: %q (availability %q, reason %q)", id, r.Availability, r.Reason)
					}
				}
				return
			}
			if tool == "droid" {
				// Droid has no model ID to accept: the reader takes only tokenUsage, a cumulative
				// session total, so even a published "model" stays unread and the row is Unallocated.
				for id := range ids {
					body, err := json.Marshal(map[string]any{"model": id, "tokenUsage": map[string]any{"inputTokens": 10}})
					if err != nil {
						t.Fatal(err)
					}
					got, err := decodeHistory(tool, body, false, &historyDecodeState{})
					if err != nil || len(got) != 1 || got[0].Model != "" || got[0].Unallocated != "historical_model_and_day_unavailable" || got[0].Counts.Input == nil || *got[0].Counts.Input != 10 {
						t.Errorf("droid usage for %q: %+v, %v", id, got, err)
					}
				}
				return
			}
			for id := range ids {
				var accepted bool
				switch tool {
				case "antigravity":
					accepted = agNormalizePublishedModel(id, agPublishedLabels(models)) != ""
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
	writeUsagePublication(t, cache, client, dependency)
	id := "auto:google:0bb591b009df2469"
	d, _, err := publication.LoadShared(&store.Store{Dir: cache})
	if err != nil {
		t.Fatal(err)
	}
	if !publication.ModelIDs(d.Models, "opencode")[id] {
		t.Fatal("published ID missing in cache")
	}
	openCodeInsert(t, db, "published-message", "session-sensitive-canary", "assistant", openCodeJSON(id, 10, true), 1)
	r := RefreshOpenCodeV2(context.Background(), path, cache, a, testNow)
	if len(r.Rows) != 1 || r.Rows[0].Model != id {
		t.Fatalf("published ID rejected: %+v", r.Rows)
	}
}
