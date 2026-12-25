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

// A kept reading after a failed read is not the sentence: nothing can be read. When the cause needs the user (D943),
// the spoken row says it too, not the kept number.
func TestPerModelQuotasAfterAFailedReadSayThatNothingCanBeRead(t *testing.T) {
	for _, code := range []rows.Code{rows.CodeNetwork, rows.CodeLoginExpired} {
		s := at(project(sub{tool: "antigravity", plan: "pro", failed: string(code), windows: []rows.WindowInput{model("Flash", 80), model("Pro", 20)}}), now)
		if s.Glance.Sentence != text("现在都读不到", "Nothing can be read now") || s.Glance.Note != text("点它那一行看原因", "click its row for the reason") {
			t.Errorf("%s: sentence %+v, note %+v", code, s.Glance.Sentence, s.Glance.Note)
		}
		spoken := s.Glance.Rows[0].Spoken
		if code == rows.CodeLoginExpired && (!strings.Contains(spoken.EN, "Sign-in expired") || !strings.Contains(spoken.ZH, "登录过期") || strings.Contains(spoken.EN, "was 20%")) {
			t.Errorf("%s: spoken %+v", code, spoken)
		}
	}
}
