// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
)

func b8Catalog(t *testing.T) []digest.Model {
	t.Helper()
	b, err := os.ReadFile("../../internal/modelid/testdata/catalog.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Models []digest.Model `json:"models"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	return f.Models
}

// b8-owner-16 (build 7): a ZCode session on GLM-5.3 Flash read as an unlisted "Glm 5.3 …" card while the published
// GLM-5.3-Flash card read unused. The session's raw id resolves to the published model, so no unlisted name is made.
func TestB8ZCodeFlashSessionIsThePublishedModel(t *testing.T) {
	models := b8Catalog(t)
	for _, raw := range []string{"GLM-5.3-Flash", "zai/glm-5.3-flash", "glm-5.3-flash"} {
		if got := cockpitModelID(raw, "zcode", models); got != "glm-5.3-flash" {
			t.Errorf("cockpitModelID(%q, zcode) = %q, want glm-5.3-flash", raw, got)
		}
		if d := cockpitUnlistedModelDisplay(cockpitModelID(raw, "zcode", models), raw); d != nil {
			t.Errorf("%q got an unlisted name %q", raw, *d)
		}
	}
	if got := cockpitModelID("glm-5.3", "zcode", models); got != "glm" {
		t.Errorf("glm-5.3 = %q, want glm", got)
	}
}

// b8-owner-15 (build 7): Antigravity's own model list (picker labels) names Gemini 4 Hydrogen; it maps to the published
// model, and an unresolved model enum adds nothing.
func TestB8AntigravityReportedModelsResolve(t *testing.T) {
	models := b8Catalog(t)
	d := &digest.Digest{Source: digest.ComponentClient, Models: models}
	var published []wire.CockpitPublicationModel
	for _, m := range models {
		published = append(published, wire.CockpitPublicationModel{ID: m.ID})
	}
	got := reportedPublishedModels(d, reportedHarnessKey("native:antigravity"), []string{"MODEL_PLACEHOLDER_M501", "gemini-4-hydrogen", "gemini-3.8-flash", "claude-opus-5.5"}, published)
	want := map[string]bool{"auto:google:735e7f7bbe790ec7": true, "auto:google:0bb591b009df2469": true, "opus": true}
	if len(got) != len(want) {
		t.Fatalf("reported = %v, want the three published models", got)
	}
	for _, id := range got {
		if !want[id] {
			t.Fatalf("reported = %v: %q was not reported", got, id)
		}
	}
}

// macrevb-1352-6: the slug of a reviewed Antigravity enum (no picker label) reaches the published roster; an unknown
// enum adds nothing.
func TestB8AntigravityReviewedEnumReachesTheRoster(t *testing.T) {
	models := b8Catalog(t)
	d := &digest.Digest{Source: digest.ComponentClient, Models: models}
	var published []wire.CockpitPublicationModel
	for _, m := range models {
		published = append(published, wire.CockpitPublicationModel{ID: m.ID})
	}
	got := reportedPublishedModels(d, reportedHarnessKey("native:antigravity"), []string{"MODEL_PLACEHOLDER_M318", "gemini-3.8-flash-high", "MODEL_PLACEHOLDER_M999"}, published)
	if len(got) != 1 || got[0] != "auto:google:0bb591b009df2469" {
		t.Fatalf("reported = %v, want Gemini 3.8 Flash only", got)
	}
	if reportedPublishedModels(d, reportedHarnessKey("native:antigravity"), []string{"MODEL_PLACEHOLDER_M999"}, published) != nil {
		t.Fatal("an unknown enum produced a roster entry")
	}
}

// macrevb-1352-3: the unattributed history ranking never picks an identity by harness map order: an alias two
// harnesses give to different models drops the row on every run.
func TestB8UnattributedRankingConflictDropsTheRow(t *testing.T) {
	models := []digest.Model{
		{ID: "a", HarnessIDs: map[string][]string{"codex": {"shared-alias"}}},
		{ID: "b", HarnessIDs: map[string][]string{"claude-code": {"shared-alias"}}},
	}
	for i := 0; i < 50; i++ {
		r := wire.CockpitEntityRanking{Recent7d: wire.CockpitEntityWindow{Top: []wire.CockpitRankedEntity{{Name: "shared-alias"}}}}
		if got := cockpitPublishedModels(r, models).Recent7d.Top; len(got) != 0 {
			t.Fatalf("run %d: conflicting aliases ranked as %q", i, got[0].Name)
		}
	}
}
