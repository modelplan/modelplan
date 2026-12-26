// SPDX-License-Identifier: MIT
package surfaces

import (
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestGlanceSpentPlanBesideFailedWallet(t *testing.T) {
	plan := sub{tool: "codex", windows: []rows.WindowInput{noReset(week(0, hour))}}
	failed := wallet
	failed.failed = string(rows.CodeNetwork)
	got := at(project(plan, failed), now).Glance
	if got.Sentence != text("现在都用不了", "Nothing usable right now") {
		t.Errorf("a failed wallet read cannot establish that everything is spent: %+v", got.Sentence)
	}
}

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

// The widget's spoken parts hold the same reading, with the percentage apart from the rest so that it can be left out.
func TestPerModelQuotasKeepTheirReadingInStructuredSpeech(t *testing.T) {
	forecast := runsOut(model("Pro", 20), 30*time.Minute)
	for _, tc := range []struct {
		name string
		age  time.Duration
		pro  rows.WindowInput
		want wire.SurfaceSpeech
	}{
		{"left", 0, model("Pro", 20), wire.SurfaceSpeech{Value: same("20%"), State: text("剩", "left"), Timing: text("3天后重置", "resets in 3d")}},
		{"runs out", 0, forecast, wire.SurfaceSpeech{Value: same("20%"), State: text("剩", "left"), Timing: text("预计 30分后用完", "runs out in 30m")}},
		{"used up", 0, model("Pro", 0), wire.SurfaceSpeech{State: text("用完", "used up"), Timing: text("3天后恢复", "back in 3d")}},
		{"old", 20 * time.Minute, model("Pro", 20), wire.SurfaceSpeech{Value: same("20%"), State: text("剩", "left"), LastRead: text("20 分钟前读到", "read 20 min ago")}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := at(project(sub{tool: "antigravity", plan: "pro", age: tc.age, windows: []rows.WindowInput{model("Flash", 80), tc.pro}}), now).Widget.Rows[0]
			if row.Speech == nil {
				t.Fatalf("row = %+v", row)
			}
			got := *row.Speech
			tc.want.Name, tc.want.Window = row.Name, same("Pro")
			if got != tc.want {
				t.Errorf("speech = %+v, want %+v", got, tc.want)
			}
		})
	}
}

// A kept reading after a failed read is not the sentence: nothing can be read. When the cause needs the user (D943),
// the spoken row says it too, not the kept number.
func TestPerModelQuotasAfterAFailedReadSayThatNothingCanBeRead(t *testing.T) {
	for _, code := range []rows.Code{rows.CodeNetwork, rows.CodeLoginExpired} {
		s := at(project(sub{tool: "antigravity", plan: "pro", failed: string(code), windows: []rows.WindowInput{model("Flash", 80), model("Pro", 20)}}), now)
		if s.Glance.Sentence != text("现在都读不到", "Nothing can be read now") || s.Glance.Note != (rows.Text{}) {
			t.Errorf("%s: sentence %+v, note %+v", code, s.Glance.Sentence, s.Glance.Note)
		}
		spoken := s.Glance.Rows[0].Spoken
		if code == rows.CodeLoginExpired && (!strings.Contains(spoken.EN, "Sign-in expired") || !strings.Contains(spoken.ZH, "登录过期") || strings.Contains(spoken.EN, "was 20%")) {
			t.Errorf("%s: spoken %+v", code, spoken)
		}
	}
}
