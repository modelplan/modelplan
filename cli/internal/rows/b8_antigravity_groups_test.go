// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

// b8-owner-1 (build 7): Antigravity's quota summary gave two weekly windows, Gemini and Claude/GPT, both under
// limit key "other", so the widget card showed two rows headed "Weekly" and no window was plan-wide, leaving the
// ring at "--". The Gemini group is the main pool (the reader leaves its limit unnamed); Claude/GPT names itself.
func TestB8AntigravityGroupsNameTheirPoolsAndKeepARing(t *testing.T) {
	in := sampleInput()
	weekly := func(limit string, remaining float64, reset time.Duration) WindowInput {
		return WindowInput{Kind: "weekly", Limit: limit, DurationSeconds: ptr(int64(604800)), RemainingPercent: ptr(remaining), ResetMode: "fixed",
			ResetsAt: ptr(testNow.Add(reset)), ObservedAt: ptr(testNow.Add(-time.Minute))}
	}
	in.Accounts[0].Windows = []WindowInput{weekly("", 99.2, 80*time.Hour), weekly("Claude/GPT", 100, 167*time.Hour)}
	got := Build(in)
	if err := Validate(in, got); err != nil {
		t.Fatal(err)
	}
	ws := rowByID(t, got, "codex").Accounts[0].Windows
	if len(ws) != 2 {
		t.Fatalf("windows %+v", ws)
	}
	general, named := 0, 0
	for _, w := range ws {
		switch w.LimitKey {
		case "main":
			general++
			if w.Role != RoleWeekly || w.PoolKey != "main" || w.ModelScope != nil || w.Label.EN != "Weekly" {
				t.Fatalf("the Gemini pool is not a plan-wide weekly window: %+v", w)
			}
		case "claude_gpt":
			named++
			if w.Label.EN != "C/GPT" || w.Label.ZH != "C/GPT" || len([]rune(w.Label.EN)) > 6 {
				t.Fatalf("the Claude/GPT pool is not named: %+v", w.Label)
			}
		default:
			t.Fatalf("unexpected limit key %q", w.LimitKey)
		}
	}
	if general != 1 || named != 1 || ws[0].ID == ws[1].ID {
		t.Fatalf("windows %+v", ws)
	}
}
