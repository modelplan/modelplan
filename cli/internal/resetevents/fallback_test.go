// SPDX-License-Identifier: MIT
package resetevents

import (
	"testing"
	"time"
)

func TestMergeFallbackNeverOverridesPublication(t *testing.T) {
	pubAt := time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC)
	published := []Event{{ID: "a", PublishedAt: pubAt.Add(-time.Hour), Status: "announced", Source: Source{Kind: "publication"}}}
	fallback := []Event{
		{ID: "a", PublishedAt: pubAt.Add(time.Hour), Status: "confirmed", Source: Source{Kind: SourceKindFallback}}, // same id: publication wins
		{ID: "old", PublishedAt: pubAt.Add(-time.Minute), Source: Source{Kind: SourceKindFallback}},                 // older than the publication
		{ID: "new", PublishedAt: pubAt.Add(time.Minute), Source: Source{Kind: SourceKindFallback}},                  // newer: shown
	}
	got := MergeFallback(published, fallback, pubAt)
	if len(got) != 2 || got[0].ID != "a" || got[0].Status != "announced" || got[1].ID != "new" {
		t.Fatalf("merged = %+v", got)
	}
	if got := MergeFallback(nil, fallback, time.Time{}); len(got) != 3 {
		t.Fatalf("without a publication all fallback events show, got %d", len(got))
	}
}
