// SPDX-License-Identifier: MIT
package surfaces

import (
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3206: with one quota per model and none of the plan, the sentence and the spoken row carry the engine's headline.
func TestPerModelQuotasAreNotSaidToHaveNoReading(t *testing.T) {
	model := func(name string, left float64) rows.WindowInput {
		w := week(left, 3*day)
		w.Limit, w.Pool, w.ModelIDs, w.ScopeName, w.OtherModel = "other", "other", []string{"unknown"}, name, false
		return w
	}
	s := at(project(sub{tool: "antigravity", plan: "pro", windows: []rows.WindowInput{model("Flash", 80), model("Pro", 20)}}), now)
	if s.Glance.Sentence != text("Pro剩 20%", "Pro 20% left") {
		t.Errorf("sentence %+v", s.Glance.Sentence)
	}
	spoken := s.Glance.Rows[0].Spoken
	if !strings.Contains(spoken.EN, "Pro 20% left") || strings.Contains(spoken.EN, "no reading") {
		t.Errorf("spoken %+v", spoken)
	}
}
