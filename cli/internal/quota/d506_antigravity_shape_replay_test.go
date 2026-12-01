// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/shapecapture"
)

// D506 (#914): a doctor-shapes capture of RetrieveUserQuotaSummary is taken at the decoder
// boundary, so replaying it through the reader's own parser keeps group identity. The literals are
// reviewed synthetic ones (vendor group names, a weekly-only group as Antigravity 2.34 sends it).
func TestAntigravitySummaryShapeReplays(t *testing.T) {
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	raw := `{"response":{"groups":[
		{"displayName":"Claude and GPT models","buckets":[{"bucketId":"claude-gpt-weekly","window":"weekly","remainingFraction":0.37,"resetTime":"2026-12-03T00:00:00Z"}]},
		{"displayName":"Gemini 4 Argon","buckets":[{"window":"weekly","remaining":{"case":"remainingFraction","value":0.8}}]},
		{"displayName":"Gemini","buckets":[{"window":"5h","remainingFraction":0.9},{"window":"weekly","remainingFraction":0.6}]}]},
		"account":{"email":"alice@example.com"}}`
	var v any
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		t.Fatal(err)
	}
	var allow shapecapture.Allow
	for _, tl := range shapecapture.Tools() {
		for _, s := range tl.Sources {
			if s.Live == "RetrieveUserQuotaSummary" {
				allow = s.Allow
			}
		}
	}
	if allow == nil {
		t.Fatal("no quota-summary source")
	}
	shaped, err := json.Marshal(shapecapture.NewRedactor(allow, now).Shape(v))
	if err != nil {
		t.Fatal(err)
	}
	if shapecapture.Verify(shaped) != nil {
		t.Fatalf("guard: %s", shaped)
	}
	e := parseAntigravitySummary(shaped, now)
	if e.Status != "ok" {
		t.Fatalf("replay failed: %+v from %s", e, shaped)
	}
	got := map[string]int{}
	for _, w := range e.Windows {
		got[w.Limit+"/"+w.Kind]++
	}
	// b8-owner-1 (#1348): the Gemini group is the account's primary pool, so its windows carry no limit name.
	for _, want := range []string{"Claude/GPT/weekly", "Gemini 4 Argon/weekly", "/five_hour", "/weekly"} {
		if got[want] != 1 {
			t.Errorf("replay lost %s: %v", want, got)
		}
	}
}
