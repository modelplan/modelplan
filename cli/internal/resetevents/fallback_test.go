// SPDX-License-Identifier: MIT
package resetevents

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestMergeFallbackNeverOverridesPublication(t *testing.T) {
	pubAt := time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC)
	published := []Event{{ID: "a", PublishedAt: pubAt.Add(-time.Hour), Status: "announced", Source: Source{Kind: "publication"}}}
	fallback := []Event{
		{ID: "a", PublishedAt: pubAt.Add(time.Hour), Status: "confirmed", Source: Source{Kind: SourceKindFallback}}, // same id: publication wins
		{ID: "old", PublishedAt: pubAt.Add(-time.Minute), Source: Source{Kind: SourceKindFallback}},                 // older than the publication
		{ID: "new", PublishedAt: pubAt.Add(time.Minute), Source: Source{Kind: SourceKindFallback}},                  // newer: shown
	}
	got := MergeFallback(Reports{Events: published}, Reports{Events: fallback}, pubAt).Events
	if len(got) != 2 || got[0].ID != "a" || got[0].Status != "announced" || got[1].ID != "new" {
		t.Fatalf("merged = %+v", got)
	}
	if got := MergeFallback(Reports{}, Reports{Events: fallback}, time.Time{}).Events; len(got) != 3 {
		t.Fatalf("without a publication all fallback events show, got %d", len(got))
	}
}

// macrev2-1484-2: a merge in which every candidate was filtered out is an empty array on the
// wire, never null.
func TestMergeFallbackWithNothingLeftIsAnEmptyArray(t *testing.T) {
	pubAt := time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC)
	for _, got := range [][]Event{
		MergeFallback(Reports{}, Reports{Events: []Event{{ID: "old", PublishedAt: pubAt.Add(-time.Minute), Source: Source{Kind: SourceKindFallback}}}}, pubAt).Events,
		MergeFallback(Reports{}, Reports{}, time.Time{}).Events,
		MergeFallback(Reports{Events: []Event{}}, Reports{Events: []Event{}}, pubAt).Events,
	} {
		if b, _ := json.Marshal(got); string(b) != "[]" {
			t.Fatalf("merged = %s, want []", b)
		}
	}
}

// macrev2-1484-5: an AIhot event shown as a fallback keeps its identity when the verified
// publication takes it over, also when the publication carries an admitted instant (`at`)
// that would otherwise give it the provider/time/URL hash identity.
func TestPublicationTakeoverKeepsTheAIhotIdentity(t *testing.T) {
	now := time.Date(2026, 12, 3, 6, 0, 0, 0, time.UTC)
	proj := rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool}}}
	rec := map[string]any{"id": "codex-reset-1", "provider": "openai", "eventType": "direct_reset_announced", "status": "upstream-announced",
		"publishedAt": now.Add(-time.Hour), "observationUrl": "https://aihot.news/codex-reset", "url": "https://x.com/OpenAI/status/2127987172976529572", "scope": nil}
	raw, _ := json.Marshal(rec)
	fallback := ProjectFallback([]json.RawMessage{raw}, proj, now, NewMemo())
	if len(fallback) != 1 || fallback[0].Source.Kind != SourceKindFallback {
		t.Fatalf("fallback = %+v", fallback)
	}
	// A separate, publication-shaped record of the same AIhot event, with `at` populated.
	rec["at"] = now.Add(-30 * time.Minute)
	pubRaw, _ := json.Marshal(rec)
	d := &digest.Digest{PublicationID: "0123456789abcdef01234567", PublishedAt: now.Add(-10 * time.Minute).Format(time.RFC3339), Resets: []json.RawMessage{pubRaw}}
	published, _ := ProjectWithMemo(d, proj, now, NewMemo())
	if len(published) != 1 || published[0].ID != fallback[0].ID {
		t.Fatalf("publication id %+v, fallback id %q: the notification identity changed on takeover", published, fallback[0].ID)
	}
	merged := MergeFallback(Reports{Events: published}, Reports{Events: fallback}, now.Add(-2*time.Hour)).Events // a publication older than the report: the id rule alone dedupes
	if len(merged) != 1 || merged[0].ID != fallback[0].ID || merged[0].Source.Kind != "publication" {
		t.Fatalf("after takeover = %+v, want one publication event with id %q", merged, fallback[0].ID)
	}
	// Control: a record not observed on AIhot keeps the hash identity it always had.
	rec["observationUrl"] = "https://x.com/OpenAI/status/2127987172976529572"
	other, _ := json.Marshal(rec)
	d.Resets = []json.RawMessage{other}
	if got, _ := ProjectWithMemo(d, proj, now, NewMemo()); len(got) != 1 || len(got[0].ID) != 64 {
		t.Fatalf("non-AIhot record identity = %+v, want the 64-hex hash", got)
	}
}
