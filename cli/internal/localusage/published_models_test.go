// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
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

// openCodeReplayFixture has one row with a published-only model in the first recovery batch.
func openCodeReplayFixture(t *testing.T) (path string, a HistoryAccess, cache, id string, publish, withdraw func()) {
	t.Helper()
	path, db, a, cache := openCodeFixture(t)
	dependency := strings.Repeat("a", 64)
	client := []byte(strings.ReplaceAll(`{"schemaVersion":1,"kind":"client","dependencies":{"models":"HASH","registry":"HASH","rules":"HASH","calendar":"HASH"},"evidence":[],"data":{"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},"models":[{"id":"auto:google:0bb591b009df2469","name":"Synthetic Published","developerId":"google","recommended":"medium","harnessIds":{},"efforts":[{"effort":"medium","label":"Medium","ability":1,"cost":2,"time":null}]}],"lineups":[],"resets":[],"windows":[]}}`, "HASH", dependency))
	id = "auto:google:0bb591b009df2469"
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= openCodeBatch+7; i++ {
		model := "opencode-test"
		if i == 1 {
			model = id
		}
		if _, err = tx.Exec(`INSERT INTO session_message(id,session_id,type,time_updated,data) VALUES(?,'session-sensitive-canary','assistant',?,?)`, fmt.Sprint(i), i, openCodeJSON(model, 1, true)); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	publish = func() { writeUsagePublication(t, cache, client, dependency) }
	withdraw = func() {
		if err := os.Remove((&store.Store{Dir: cache}).StatePath()); err != nil {
			t.Fatal(err)
		}
	}
	return path, a, cache, id, publish, withdraw
}

func openCodeModels(r OpenCodeV2Result) map[string]int64 {
	out := map[string]int64{}
	for _, row := range r.Rows {
		out[row.Model] += *row.Input
	}
	return out
}

func TestOpenCodeV2ReplayRejectionInEarlierBatch(t *testing.T) {
	path, a, cache, id, publish, withdraw := openCodeReplayFixture(t)
	pass := 0
	step := func(name, availability string, want map[string]int64) {
		t.Helper()
		r := RefreshOpenCodeV2(context.Background(), path, cache, a, testNow.Add(time.Duration(pass)*2*time.Hour))
		pass++
		if got := openCodeModels(r); r.Availability != availability || !maps.Equal(got, want) {
			t.Fatalf("%s: availability %q models %v, want %q %v", name, r.Availability, got, availability, want)
		}
	}
	published := map[string]int64{id: 1, "opencode-test": openCodeBatch + 6}
	withdrawn := map[string]int64{"": 1, "opencode-test": openCodeBatch + 6}
	publish()
	step("first batch", "partial", map[string]int64{})
	step("published", "ok", published)
	withdraw()
	step("first replay batch", "partial", published)
	step("last replay batch", "partial", withdrawn)
}

func TestOpenCodeV2SourceLostDropsRejectedModelName(t *testing.T) {
	for name, batches := range map[string]int{"before the replay": 0, "during the replay": 1} {
		t.Run(name, func(t *testing.T) {
			path, a, cache, id, publish, withdraw := openCodeReplayFixture(t)
			pass := 0
			refresh := func() OpenCodeV2Result {
				pass++
				return RefreshOpenCodeV2(context.Background(), path, cache, a, testNow.Add(time.Duration(pass)*2*time.Hour))
			}
			publish()
			refresh()
			refresh()
			withdraw()
			for range batches {
				refresh()
			}
			if err := os.Rename(path, path+".away"); err != nil {
				t.Fatal(err)
			}
			r := refresh()
			want := map[string]int64{"": 1, "opencode-test": openCodeBatch + 6}
			if got := openCodeModels(r); r.Availability != "not_detected" || !maps.Equal(got, want) {
				t.Fatalf("source gone kept %q: %q %v", id, r.Availability, got)
			}
			// The source and the old publication return: the dropped name is read again.
			if err := os.Rename(path+".away", path); err != nil {
				t.Fatal(err)
			}
			publish()
			refresh()
			want = map[string]int64{id: 1, "opencode-test": openCodeBatch + 6}
			if got := openCodeModels(refresh()); !maps.Equal(got, want) {
				t.Fatal("name not restored", got)
			}
		})
	}
}
