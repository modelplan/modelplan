// SPDX-License-Identifier: MIT
package tokenacct

import (
	"testing"
	"time"
)

func TestD507GeminiReportedTotalDoesNotBecomeOutput(t *testing.T) {
	utc(t)
	b := []byte(`{"type":"gemini","id":"only-total","timestamp":"2026-11-16T09:00:00Z","model":"gemini-3-pro","tokens":{"total":654}}
{"type":"gemini","id":"known-parts","timestamp":"2026-11-16T10:00:00Z","model":"gemini-3-pro","tokens":{"input":100,"output":20,"thoughts":30,"total":160}}
{"type":"gemini","id":"short-total","timestamp":"2026-11-16T11:00:00Z","model":"gemini-3-pro","tokens":{"input":5,"output":2,"thoughts":3,"total":8}}`)
	got := Summarize(Gemini(b, true, now), now)
	if got.Entries != 3 || got.Today.Output != 22 || got.Today.Reasoning != 33 || got.Today.Total != 824 {
		t.Fatalf("Gemini usage inferred output or lost recorded totals: %+v", got)
	}
}

// AUD-04: a total above the inclusive subtotal (130) and below the exclusive one (190) proves the
// prompt count included the cache reads, with 10 tokens the record does not explain.
func TestGeminiCachedOverlapWithUnclassifiedRemainder(t *testing.T) {
	utc(t)
	b := []byte(`{"type":"gemini","id":"remainder","timestamp":"2026-11-16T09:00:00Z","model":"gemini-3-pro","tokens":{"input":100,"cached":60,"output":20,"thoughts":10,"total":140}}`)
	got := Gemini(b, true, now)
	if len(got) != 1 {
		t.Fatalf("entries: %+v", got)
	}
	e := got[0]
	if e.Input != 40 || e.CacheRead != 60 || e.Output != 20 || e.Reasoning != 10 || e.Unclassified != 10 || e.Total != 140 {
		t.Fatalf("cached overlap double-counted or remainder lost: %+v", e)
	}
	// Exclusive total (cache reads additional) keeps the reported input.
	b = []byte(`{"type":"gemini","id":"exclusive","timestamp":"2026-11-16T09:00:00Z","model":"gemini-3-pro","tokens":{"input":100,"cached":60,"output":20,"thoughts":10,"total":190}}`)
	if e := Gemini(b, true, now)[0]; e.Input != 100 || e.CacheRead != 60 || e.Unclassified != 0 {
		t.Fatalf("exclusive total was reinterpreted: %+v", e)
	}
}

func TestD507GeminiJSONLDoesNotDateUsageByModificationTime(t *testing.T) {
	b := []byte(`{"type":"gemini","id":"undated","model":"gemini-3-pro","tokens":{"input":2,"output":1}}
{"type":"gemini","id":"dated","timestamp":"2026-11-16T09:00:00Z","model":"gemini-3-pro","tokens":{"input":4,"output":2}}`)
	got := Gemini(b, true, now.Add(time.Hour))
	if len(got) != 1 || got[0].Input != 4 {
		t.Fatalf("file revision time dated an undated JSONL record: %+v", got)
	}
}
