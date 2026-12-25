// SPDX-License-Identifier: MIT
package surfaces

import (
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// model is one weekly quota of one model, as Antigravity's route reports it.
func model(name string, left float64) rows.WindowInput {
	w := week(left, 3*day)
	w.Limit, w.Pool, w.ModelIDs, w.ScopeName, w.OtherModel = "other", "other", []string{"unknown"}, name, false
	return w
}

// #3206: with one quota per model and none of the plan, the sentence and the spoken row carry the engine's headline.
func TestPerModelQuotasAreNotSaidToHaveNoReading(t *testing.T) {
	s := at(project(sub{tool: "antigravity", plan: "pro", windows: []rows.WindowInput{model("Flash", 80), model("Pro", 20)}}), now)
	if s.Glance.Sentence != text("Pro剩 20%", "Pro 20% left") {
		t.Errorf("sentence %+v", s.Glance.Sentence)
	}
	spoken := s.Glance.Rows[0].Spoken
	if !strings.Contains(spoken.EN, "Pro 20% left") || strings.Contains(spoken.EN, "no reading") {
		t.Errorf("spoken %+v", spoken)
	}
}

// A kept reading after a failed read is not the sentence: nothing can be read, and the spoken row says why.
func TestPerModelQuotasAfterAFailedReadSayThatNothingCanBeRead(t *testing.T) {
	s := at(project(sub{tool: "antigravity", plan: "pro", failed: string(rows.CodeNetwork), windows: []rows.WindowInput{model("Flash", 80), model("Pro", 20)}}), now)
	if s.Glance.Sentence != text("现在都读不到", "Nothing can be read right now") || s.Glance.Note != text("点它那一行看原因", "click its row for the reason") {
		t.Errorf("sentence %+v, note %+v", s.Glance.Sentence, s.Glance.Note)
	}
	spoken, why := s.Glance.Rows[0].Spoken, rows.Describe(rows.CodeNetwork).Text
	if !strings.Contains(spoken.EN, why.EN) || !strings.Contains(spoken.ZH, why.ZH) {
		t.Errorf("spoken %+v lacks the cause %+v", spoken, why)
	}
}
