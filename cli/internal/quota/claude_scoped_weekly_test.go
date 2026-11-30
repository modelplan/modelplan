// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Reference: CodexBar a26ca57b5 ClaudeOAuthUsageFetcher.swift:295-297 (scoped "limits" list) and
// Token Monitor windows.js:56 (seven_day_overage_included is the Fable weekly bucket). Synthetic data.
// Invariant: a model-scoped weekly window is an extra row named by its model and never the primary pool.
func TestClaudeScopedWeeklyShapes(t *testing.T) {
	const reset = "2099-01-01T00:00:00Z"
	cases := []struct {
		name, body string
		want       []string // kind/limit/models
	}{
		{"flat overage bucket", `{"five_hour":{"utilization":2},"seven_day":{"utilization":92},"seven_day_overage_included":{"utilization":1,"resets_at":"`+reset+`"}}`,
			[]string{"five_hour//", "weekly//", "weekly/Fable/fable"}},
		{"limits list", `{"seven_day":{"utilization":92},"limits":[{"kind":"weekly_scoped","group":"weekly","percent":1,"resets_at":"`+reset+`","scope":{"model":{"id":"m-1","display_name":"Fable"}}},{"kind":"weekly","group":"weekly","percent":92,"scope":{"model":{"display_name":"All models"}}}]}`,
			[]string{"weekly//", "weekly/Fable/fable"}},
		{"limits and flat do not duplicate", `{"seven_day":{"utilization":9},"seven_day_overage_included":{"utilization":1},"limits":[{"kind":"weekly_scoped","group":"weekly","percent":1,"scope":{"model":{"display_name":"Fable"}}}]}`,
			[]string{"weekly//", "weekly/Fable/fable"}},
		{"unknown future scope surfaces by name", `{"seven_day":{"utilization":9},"limits":[{"kind":"weekly_scoped","group":"weekly","percent":30,"scope":{"model":{"display_name":"Zephyr 9"}}},{"kind":"weekly_scoped","group":"weekly","percent":"bad","scope":{"model":{"display_name":"Broken"}}}]}`,
			[]string{"weekly//", "weekly/Zephyr 9/unknown"}},
		{"unknown flat bucket surfaces by name", `{"seven_day":{"utilization":9},"seven_day_haiku_x":{"utilization":3}}`,
			[]string{"weekly//", "weekly/Haiku x/unknown"}},
		{"opus in limits", `{"seven_day":{"utilization":9},"limits":[{"group":"weekly","kind":"weekly_scoped","percent":5,"scope":{"model":{"display_name":"Opus"}}}]}`,
			[]string{"weekly//", "weekly/Opus/opus"}},
	}
	for _, c := range cases {
		var raw map[string]json.RawMessage
		if err := json.Unmarshal([]byte(c.body), &raw); err != nil {
			t.Fatal(err)
		}
		ws, ok := parseClaudeUsage(raw, claudeTestNow)
		if !ok {
			t.Errorf("%s: rejected", c.name)
			continue
		}
		var got []string
		for _, w := range ws {
			got = append(got, w.Kind+"/"+w.Limit+"/"+strings.Join(w.ModelIDs, ","))
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %v want %v", c.name, got, c.want)
		}
		for _, w := range ws {
			if w.Limit != "" && (w.ModelIDs == nil || !w.ScopeKnown) && w.Kind == "weekly" && w.Limit != "OAuth apps" && w.Limit != "Cowork" {
				t.Errorf("%s: %q must be model-scoped, not plan-wide: %+v", c.name, w.Limit, w)
			}
		}
	}
}

// The scoped window reaches the rows (cockpit extras and widget card) as a named extra, not the main weekly.
func TestClaudeFableWindowReachesRows(t *testing.T) {
	if ids := rows.SanitizeModelIDs([]string{"fable"}); !reflect.DeepEqual(ids, []string{"fable"}) {
		t.Fatalf("fable is a reviewed scope: %v", ids)
	}
	if ids := rows.SanitizeModelIDs([]string{"zephyr 9"}); !reflect.DeepEqual(ids, []string{"unknown"}) {
		t.Fatalf("unreviewed scope: %v", ids)
	}
}
