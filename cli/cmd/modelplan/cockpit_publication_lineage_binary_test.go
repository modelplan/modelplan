// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"
)

// #4062: the Models page reads the line and the earlier score of a model from the cockpit data, so what the
// publication says about them has to arrive there, and nothing the publication does not say may.
func TestAppServerCockpitCarriesLineageAndEarlierScore(t *testing.T) {
	home, _ := freshAppHome(t)
	seedAppCodexReading(t, home)
	score := func(effort any) map[string]any {
		return map[string]any{"version": "v1", "asOf": "2026-10-01", "ability": 41, "effort": effort}
	}
	f := newPublicationFixture(t, func(doc map[string]json.RawMessage) {
		var data map[string]json.RawMessage
		if err := json.Unmarshal(doc["data"], &data); err != nil {
			t.Fatal(err)
		}
		model := func(id string, line map[string]any) map[string]any {
			m := map[string]any{"id": id, "name": "Synthetic " + id, "developerId": "openai", "recommended": "",
				"harnessIds": map[string]any{}, "efforts": []any{}}
			for key, value := range line {
				m[key] = value
			}
			return m
		}
		data["models"] = publicationJSON(t, []any{
			model("openai-1", map[string]any{"lineageId": "synthetic:line", "lineageStatus": "older", "defaultSelected": false}),
			model("openai-2", map[string]any{"lineageId": "synthetic:line", "lineageStatus": "current", "defaultSelected": true}),
			model("openai-3", map[string]any{"lineageId": nil, "lineageStatus": nil, "defaultSelected": nil}),
		})
		data["lineups"] = json.RawMessage(`[]`)
		data["earlierScores"] = publicationJSON(t, map[string]any{"openai-1": score("high"), "openai-3": score(nil)})
		doc["data"] = publicationJSON(t, data)
	})
	_, srv := newAppPublicationHost(t, f, false)
	t.Setenv("MODELPLAN_BASE", srv.URL)
	p := startQueryBinaryCaps(t, buildAppBinary(t), []string{"rows", "cockpit", "cockpitDetailsV1", "cockpitModelsV1"})
	if reply := p.call("rows/subscribe", map[string]any{}); reply["error"] != nil {
		t.Fatalf("rows/subscribe: %s", reply["error"])
	}
	// Decoded as plain JSON: these are the keys the page reads.
	type details struct {
		Publication *struct {
			Models []map[string]any `json:"models"`
		} `json:"publication"`
		PublishedModels []map[string]any `json:"publishedModels"`
	}
	var got details
	deadline := time.Now().Add(10 * time.Second)
	for got.Publication == nil {
		if time.Now().After(deadline) {
			t.Fatal("the publication never reached the cockpit")
		}
		reply := p.call("cockpit/query", map[string]any{})
		var envelope struct {
			Data struct {
				Details details `json:"details"`
			} `json:"data"`
		}
		if err := json.Unmarshal(reply["result"], &envelope); err != nil {
			t.Fatalf("cockpit: %s %s %v", reply["result"], reply["error"], err)
		}
		got = envelope.Data.Details
		time.Sleep(20 * time.Millisecond)
	}
	earlier := func(effort any) map[string]any {
		return map[string]any{"version": "v1", "asOf": "2026-10-01", "ability": float64(41), "effort": effort}
	}
	want := map[string]map[string]any{
		"openai-1": {"lineageId": "synthetic:line", "lineageStatus": "older", "defaultSelected": false, "earlierScore": earlier("high")},
		"openai-2": {"lineageId": "synthetic:line", "lineageStatus": "current", "defaultSelected": true},
		"openai-3": {"earlierScore": earlier(nil)},
	}
	for name, models := range map[string][]map[string]any{"publication.models": got.Publication.Models, "publishedModels": got.PublishedModels} {
		if len(models) != len(want) {
			t.Fatalf("%s: %v", name, models)
		}
		for _, m := range models {
			id, _ := m["id"].(string)
			carried := map[string]any{}
			for _, key := range []string{"lineageId", "lineageStatus", "defaultSelected", "earlierScore"} {
				if value, ok := m[key]; ok {
					carried[key] = value
				}
			}
			if !reflect.DeepEqual(carried, want[id]) {
				t.Errorf("%s %s: carried %v, want %v", name, id, carried, want[id])
			}
		}
	}
}
