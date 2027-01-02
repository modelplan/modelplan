package render

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/resetevents"
)

func TestThousands(t *testing.T) {
	for v, want := range map[float64]string{0: "0", 999.9: "999", 1000: "1,000", 73172.5: "73,172", 1234567: "1,234,567"} {
		if got := Thousands(v); got != want {
			t.Errorf("Thousands(%v) = %s, want %s", v, got, want)
		}
	}
}

func TestTightAnnouncedResetLines(t *testing.T) {
	now := time.Date(2026, 12, 27, 13, 0, 0, 0, time.Local)
	deadline, own := now.Add(20*time.Hour), now.Add(6*24*time.Hour)
	left, minutes := 47.0, 6*24*60
	for _, tc := range []struct {
		name    string
		outlook resetevents.Outlook
		hours   int
		zh, en  string
	}{
		{"lasts", resetevents.Lasts, 20,
			"Codex 官方预告明天 09:00 前重置，每周额度还剩 47%，可以放开用，可升到 High（如果包含你的账号）",
			"Codex announced a reset by tomorrow 09:00, weekly quota has 47% left, so spend freely, step up to High (if it covers your account)"},
		{"usual", resetevents.Usual, 17,
			"Codex 官方预告明天 09:00 前重置，按最近的用量会早约 3 小时用完，照常用，不必省到 6 天后（如果包含你的账号）",
			"Codex announced a reset by tomorrow 09:00, at the recent rate you'll run out about 3 hours early, so go on as usual, no need to save for 6 days (if it covers your account)"},
		{"heavy work", resetevents.HoldHeavy, 7,
			"Codex 官方预告明天 09:00 前重置，按最近的用量今晚 20:00 就用完，重活先放一放（如果包含你的账号）",
			"Codex announced a reset by tomorrow 09:00, at the recent rate you'll run out by tonight 20:00, so hold back heavy work until the reset (if it covers your account)"},
		{"unknown rate", resetevents.UnknownRate, 0,
			"Codex 官方预告明天 09:00 前重置，每周额度偏紧（剩 47%）（如果包含你的账号）",
			"Codex announced a reset by tomorrow 09:00, weekly quota is tight (47% left) (if it covers your account)"},
		{"used up", "", 0,
			"Codex 官方预告明天 09:00 前重置，每周额度已用完，原定 6 天后重置（如果包含你的账号）",
			"Codex announced a reset by tomorrow 09:00, weekly quota is used up, with its regular reset in 6 days (if it covers your account)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := advise.Event{Type: advise.WindowTight, Source: "codex", Window: "weekly", At: &own, InMinutes: &minutes,
				RemainingPercent: &left, AnnouncedAt: &deadline, Outlook: tc.outlook, DerivedAt: now}
			if tc.hours > 0 {
				runout := tc.hours * 60
				e.RunsOutInMinutes = &runout
			}
			if tc.outlook == resetevents.Lasts {
				lead := 20 * 60
				e.Type, e.At, e.InMinutes = advise.AnnouncedSurplus, &deadline, &lead
				e.Suggest = &advise.Step{Action: "step_up", Label: "High"}
			} else if tc.outlook == "" {
				e.Type = advise.WindowExhausted
			}
			for _, lang := range []struct {
				style Text
				want  string
			}{{ZH, tc.zh}, {EN, tc.en}} {
				if got := (Style{T: lang.style}).AdviceLine(e); got != lang.want {
					t.Errorf("got %q, want %q", got, lang.want)
				}
			}
		})
	}
}

// #4668: a date-only announcement names its day and no clock time.
func TestAnnouncedDateNamesTheDayAlone(t *testing.T) {
	now := time.Date(2026, 12, 27, 13, 0, 0, 0, time.Local)
	end, own := time.Date(2026, 12, 28, 0, 0, 0, 0, time.Local), now.Add(6*24*time.Hour)
	left, minutes, lead := 47.0, 6*24*60, 11*60
	hint := advise.Event{Type: advise.WindowTight, Source: "codex", Window: "weekly", At: &own, InMinutes: &minutes,
		RemainingPercent: &left, AnnouncedAt: &end, Outlook: resetevents.UnknownRate, DerivedAt: now, AnnouncedDate: true}
	surplus := advise.Event{Type: advise.AnnouncedSurplus, Source: "codex", Window: "weekly", At: &end, InMinutes: &lead,
		RemainingPercent: &left, Suggest: &advise.Step{Action: "step_up", Label: "High"}, AnnouncedDate: true}
	for _, tc := range []struct {
		event  advise.Event
		zh, en string
	}{
		{hint, "官方预告12月27日 前重置", "announced a reset by Dec 27,"},
		{surplus, "12月27日 前", "by Dec 27"},
	} {
		zh, en := (Style{T: ZH}).AdviceLine(tc.event), (Style{T: EN}).AdviceLine(tc.event)
		if !strings.Contains(zh, tc.zh) || !strings.Contains(en, tc.en) || strings.Contains(zh+en, "00:00") {
			t.Errorf("got %q / %q", zh, en)
		}
	}
}

// #4078: half a minute after midnight a time rebuilt from a countdown in whole minutes, rounded up, can
// fall in the previous day. The day is named from the time the hint was derived at.
func TestAnnouncedResetDayJustAfterMidnight(t *testing.T) {
	now := time.Date(2026, 12, 27, 0, 0, 30, 0, time.Local)
	// The window's own reset and one deadline have a later second than now, so their countdowns round back past midnight.
	week := time.Date(2027, 1, 2, 7, 0, 45, 0, time.Local)
	morning := time.Date(2026, 12, 27, 10, 0, 59, 0, time.Local)
	evening := time.Date(2026, 12, 27, 20, 0, 0, 0, time.Local)
	for _, tc := range []struct {
		name    string
		through time.Time
		runout  time.Duration // zero: the recent rate is unknown
		zh, en  []string
	}{
		{"unknown rate", evening, 0, []string{"官方预告今晚 20:00 前重置"}, []string{"a reset by tonight 20:00,"}},
		{"lasts", morning, 20 * time.Hour, []string{"官方预告10:00 前重置"}, []string{"a reset by 10:00,"}},
		{"heavy work", evening, 10 * time.Hour, []string{"官方预告今晚 20:00 前重置", "按最近的用量10:00 就用完"},
			[]string{"a reset by tonight 20:00,", "run out by 10:00,"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			used := 80.0
			account := quota.Account{Source: "codex", ObservedAt: now, Windows: []quota.Window{
				{Kind: "weekly", UsedPercent: &used, ResetsAt: &week, WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: now}},
				ResetReadings: []quota.ResetReading{{Kind: "weekly", Minutes: 10080, At: now.Add(-4 * time.Hour), Reset: week},
					{Kind: "weekly", Minutes: 10080, At: now, Reset: week}}}
			quota.Evaluate(&account, now)
			if tc.runout > 0 {
				minutes := int(tc.runout.Minutes())
				account.Windows[0].RunsOutInMinutes = &minutes
			}
			d := &digest.Digest{Resets: []json.RawMessage{json.RawMessage(fmt.Sprintf(
				`{"id":"reset","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":%q,"schedule":{"through":%q}}`,
				now.Add(-2*time.Hour).Format(time.RFC3339), tc.through.Format(time.RFC3339)))}}
			var zh, en string
			for _, e := range advise.Derive(advise.Input{Report: quota.Report{Accounts: []quota.Account{account}}, Digest: d, Now: now}) {
				if e.AnnouncedAt != nil {
					zh, en = (Style{T: ZH}).AdviceLine(e), (Style{T: EN}).AdviceLine(e)
				}
			}
			for _, want := range tc.zh {
				if !strings.Contains(zh, want) {
					t.Errorf("got %q, want %q", zh, want)
				}
			}
			for _, want := range tc.en {
				if !strings.Contains(en, want) {
					t.Errorf("got %q, want %q", en, want)
				}
			}
		})
	}
}

func TestAdviceLines(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	n := func(v int) *int { return &v }
	at := time.Date(2026, 10, 14, 10, 40, 0, 0, time.UTC)
	cases := []struct {
		e      advise.Event
		zh, en string
	}{
		{advise.Event{Type: advise.ResetSoonSurplus, Source: "claude-code", Window: "five_hour", InMinutes: n(42), RemainingPercent: f(61),
			Suggest: &advise.Step{Action: "step_up", Effort: "high", Label: "High", AbilityDelta: f(4.8), CostRatio: f(1.37)}},
			"Claude Code 5小时额度有余量（还剩 61%，42分后重置）：按现在的速度重置前用不完：可升到 High（+4.8分 ×1.37）",
			"Claude Code 5h window has room to spare (61% left, resets in 42m): at this pace it resets unused: step up to High (+4.8 pts ×1.37)"},
		{advise.Event{Type: advise.WindowTight, Source: "codex", Window: "weekly", InMinutes: n(1500), RemainingPercent: f(8),
			Suggest: &advise.Step{Action: "step_down", Label: "Med", Recommended: true, AbilityDelta: f(-4.8), CostRatio: f(0.73)}},
			"Codex 每周额度偏紧（剩 8%，25时后重置）：降到 ★Med（-4.8分 ×0.73）",
			"Codex week window is tight (8% left, resets in 25h): step down to ★Med (-4.8 pts ×0.73)"},
		{advise.Event{Type: advise.WindowTight, Source: "codex", Window: "weekly", InMinutes: n(8487), RemainingPercent: f(28),
			Suggest:     &advise.Step{Action: "step_down", Label: "Low", AbilityDelta: f(-6.4), CostRatio: f(0.59)},
			Alternative: &advise.Step{Action: "cheaper_model", ModelName: "GPT-6.1 Sol", Label: "High", AbilityDelta: f(2.4), CostRatio: f(0.25)}},
			"Codex 每周额度偏紧（剩 28%，5天21时后重置）：换 GPT-6.1 Sol High（+2.4分 ×0.25），能力不降（这个任务确实需要当前模型的话就不换）；不换就降到 Low（-6.4分 ×0.59）",
			"Codex week window is tight (28% left, resets in 5d21h): switch to GPT-6.1 Sol High (+2.4 pts ×0.25), which scores as high (unless this task needs the current model); otherwise step down to Low (-6.4 pts ×0.59)"},
		{advise.Event{Type: advise.PeakStartsSoon, Source: "user", Plan: "zhipu-cn-legacy", InMinutes: n(30), Rate: &advise.Rate{Model: "GLM-5.3", From: f(1), To: f(3), Status: "TENTATIVE"}},
			"智谱 Legacy V2 30分后进入高峰：GLM-5.3 额度消耗 ×1 → ×3（待确认），重活可以提前做",
			"智谱 Legacy V2 enters peak hours in 30m: GLM-5.3 quota rate ×1 → ×3 (tentative); do heavy work first"},
		{advise.Event{Type: advise.PublicReset, Source: "codex", Public: &advise.Public{EventType: "reset_credit_issued"}},
			"Codex 官方发放了额外重置次数，你的余量以本机读数为准", "Codex issued banked resets; your own balance is the local reading"},
		{advise.Event{Type: advise.AnnouncedSurplus, Source: "codex", Window: "weekly", At: &at, RemainingPercent: f(52), Public: &advise.Public{When: "label"},
			Suggest: &advise.Step{Action: "step_up", Effort: "high", Label: "High", AbilityDelta: f(2.6), CostRatio: f(1.39)}},
			"Codex 官方预告重置（" + fmt.Sprintf("%d月%d日 %s 前", at.Local().Month(), at.Local().Day(), at.Local().Format("15:04")) + "）：如果包含你的账号，Codex 每周额度剩下的 52% 届时作废：可升到 High（+2.6分 ×1.39）",
			"Codex announced a reset (by " + at.Local().Format("Jan 2 15:04") + "): if it covers your account, the 52% left in your Codex week window is void then: step up to High (+2.6 pts ×1.39)"},
		{advise.Event{Type: advise.SwitchBack, Source: "claude-code", Window: "five_hour", At: &at, Suggest: &advise.Step{Action: "switch_back", Label: "Med", Recommended: true, AbilityDelta: f(-4.8), CostRatio: f(0.73)}},
			"Claude Code 5小时已于 " + at.Local().Format("15:04") + " 重置：可换回 ★Med（-4.8分 ×0.73）",
			"Claude Code 5h window reset at " + at.Local().Format("15:04") + ": switch back to ★Med (-4.8 pts ×0.73)"},
		{advise.Event{Type: advise.BetterModel, Source: "claude-code", Current: &advise.Step{ModelName: "Claude Fable 5.1", Label: "Med", Recommended: true},
			Suggest: &advise.Step{Action: "better_model", ModelName: "Claude Opus 5.5", Label: "Med", Recommended: true, Kind: "stronger", AbilityDelta: f(2.5), CostRatio: f(0.52)}},
			"Claude Code 在用 Fable 5.1 ★Med：Opus 5.5 ★Med 更强也更省（+2.5分 ×0.52）。按综合分，这个任务确实需要当前模型的话就不换",
			"Claude Code is on Fable 5.1 ★Med: Opus 5.5 ★Med is stronger and cheaper (+2.5 pts ×0.52). By overall score; keep the current model if this task needs it"},
		{advise.Event{Type: advise.BetterModel, Source: "codex", Current: &advise.Step{ModelName: "GPT-6 Astra", Label: "Med", Recommended: true},
			Suggest: &advise.Step{Action: "better_model", ModelName: "GPT-6.1 Sol", Label: "Med", Recommended: true, Kind: "equivalent", AbilityDelta: f(-0.2), CostRatio: f(0.18)}},
			"Codex 在用 GPT-6 Astra ★Med：GPT-6.1 Sol ★Med 能力相当、成本省得多（-0.2分 ×0.18）。按综合分，这个任务确实需要当前模型的话就不换",
			"Codex is on GPT-6 Astra ★Med: GPT-6.1 Sol ★Med scores about the same for much less (-0.2 pts ×0.18). By overall score; keep the current model if this task needs it"},
		{advise.Event{Type: advise.WindowExhausted, Source: "codex", Window: "weekly", InMinutes: n(7500), Suggest: &advise.Step{Action: "use_card"},
			Credits: &quota.Credits{Balance: f(73172.5), AgeMinutes: n(3)}},
			"Codex 每周额度已用完，5天5时后重置：继续用会扣点数，剩 73,172；另有额外重置次数可用（需在 Codex 里自己使用）",
			"Codex week window used up, resets in 5d5h: further use draws on credits, 73,172 left; a banked reset is also available (use it in Codex)"},
		{advise.Event{Type: advise.WindowExhausted, Source: "codex", Window: "five_hour", InMinutes: n(90), Suggest: &advise.Step{Action: "wait"},
			Credits: &quota.Credits{Balance: f(980), AgeMinutes: n(40)}},
			"Codex 5小时额度已用完，1时30分后重置：继续用会扣点数，剩 980（40分前的读数）",
			"Codex 5h window used up, resets in 1h30m: further use draws on credits, 980 left (read 40m ago)"},
		{advise.Event{Type: advise.WindowExhausted, Source: "codex", Window: "weekly", InMinutes: n(7500), Suggest: &advise.Step{Action: "wait"}, Credits: &quota.Credits{Unlimited: true}},
			"Codex 每周额度已用完，5天5时后重置：继续用会扣点数（不限量）",
			"Codex week window used up, resets in 5d5h: further use draws on credits (unlimited)"},
		{advise.Event{Type: advise.WindowExhausted, Source: "codex", Window: "weekly", InMinutes: n(7500), Suggest: &advise.Step{Action: "use_card"}},
			"Codex 每周额度已用完，5天5时后重置：有额外重置次数可用（需在 Codex 里自己使用）",
			"Codex week window used up, resets in 5d5h: a banked reset is available (use it in Codex)"},
		{advise.Event{Type: advise.WindowExhausted, Source: "claude-code", Window: "weekly", InMinutes: n(7500), Suggest: &advise.Step{Action: "use_card"}},
			"Claude Code 每周额度已用完，5天5时后重置：有额外重置次数可用（需在 Claude Code 里自己使用）",
			"Claude Code week window used up, resets in 5d5h: a banked reset is available (use it in Claude Code)"},
		{advise.Event{Type: advise.WindowExhausted, Source: "claude-code", Window: "weekly", InMinutes: n(7500), Suggest: &advise.Step{Action: "use_card"}, Credits: &quota.Credits{Unlimited: true}},
			"Claude Code 每周额度已用完，5天5时后重置：继续用会扣点数（不限量）；另有额外重置次数可用（需在 Claude Code 里自己使用）",
			"Claude Code week window used up, resets in 5d5h: further use draws on credits (unlimited); a banked reset is also available (use it in Claude Code)"},
		{advise.Event{Type: advise.WindowExhausted, Source: "user", Window: "weekly", InMinutes: n(7500), Suggest: &advise.Step{Action: "use_card"}},
			"手填 每周额度已用完，5天5时后重置：有额外重置次数可用",
			"manual week window used up, resets in 5d5h: a banked reset is available"},
	}
	for _, c := range cases {
		if got := (Style{T: ZH}).AdviceLine(c.e); got != c.zh {
			t.Errorf("zh:\n got %s\nwant %s", got, c.zh)
		}
		if got := (Style{T: EN}).AdviceLine(c.e); got != c.en {
			t.Errorf("en:\n got %s\nwant %s", got, c.en)
		}
	}
	if h := (Style{T: ZH}).AdviceShort(cases[6].e); h != "↺★Med" {
		t.Errorf("short = %q", h)
	}
	if n := (Style{T: ZH, Color: true}).AdviceNotice([]advise.Event{cases[0].e, cases[6].e}); n != "ModelPlan："+cases[0].zh+"\nModelPlan："+cases[6].zh {
		t.Errorf("notice = %q", n)
	}
}

func TestSwitchBackAndFastLines(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	n := func(v int) *int { return &v }
	at := time.Date(2026, 10, 14, 10, 40, 0, 0, time.UTC)
	when := at.Local().Format("15:04")
	fast := &advise.Speed{Tier: "fast", Label: "Fast", QuotaRatio: 2.5}
	cases := []struct {
		e             advise.Event
		zh, en, short string
	}{
		{advise.Event{Type: advise.SwitchBack, Source: "claude-code", Window: "five_hour", At: &at, Suggest: &advise.Step{Action: "switch_back", Label: "High", AbilityDelta: f(-3.7), CostRatio: f(0.69)}},
			"Claude Code 5小时已于 " + when + " 重置：可换回 High（-3.7分 ×0.69）",
			"Claude Code 5h window reset at " + when + ": switch back to High (-3.7 pts ×0.69)", "↺High"},
		{advise.Event{Type: advise.SwitchBack, Source: "claude-code", Window: "weekly", At: &at, Suggest: &advise.Step{Action: "switch_back", ModelName: "Claude Opus 5.5", ModelChange: true, Label: "Med", Recommended: true, AbilityDelta: f(8), CostRatio: f(1.82)}},
			"Claude Code 每周已于 " + when + " 重置：可换回 Opus 5.5 ★Med（+8.0分 ×1.82）",
			"Claude Code week window reset at " + when + ": switch back to Opus 5.5 ★Med (+8.0 pts ×1.82)", "↺Opus 5.5 ★Med"},
		{advise.Event{Type: advise.SwitchBack, Source: "codex", Window: "five_hour", At: &at, Fast: fast, FastOff: true, Suggest: &advise.Step{Action: "none"}},
			"Codex 5小时已于 " + when + " 重置：可以关掉 Fast 了（额度消耗 ×2.5）",
			"Codex 5h window reset at " + when + ": turn Fast off now (it draws quota ×2.5)", "↺"},
		{advise.Event{Type: advise.SwitchBack, Source: "codex", Window: "five_hour", At: &at, Fast: fast, FastOff: true, Suggest: &advise.Step{Action: "switch_back", Label: "Med", Recommended: true, AbilityDelta: f(-3), CostRatio: f(0.83)}},
			"Codex 5小时已于 " + when + " 重置：可换回 ★Med（-3.0分 ×0.83），并关掉 Fast（额度消耗 ×2.5）",
			"Codex 5h window reset at " + when + ": switch back to ★Med (-3.0 pts ×0.83) and turn Fast off (it draws quota ×2.5)", "↺★Med"},
		{advise.Event{Type: advise.WindowTight, Source: "codex", Window: "five_hour", InMinutes: n(90), RemainingPercent: f(7), Fast: fast, Suggest: &advise.Step{Action: "step_down", Label: "Med", Recommended: true, AbilityDelta: f(-3), CostRatio: f(0.83)}},
			"Codex 5小时额度偏紧（剩 7%，1时30分后重置）：先关掉 Fast（额度消耗 ×2.5）；还不够再降到 ★Med（-3.0分 ×0.83）",
			"Codex 5h window is tight (7% left, resets in 1h30m): turn Fast off first (it draws quota ×2.5); if that is not enough, step down to ★Med (-3.0 pts ×0.83)", ""},
		{advise.Event{Type: advise.WindowTight, Source: "claude-code", Window: "five_hour", InMinutes: n(200), RemainingPercent: f(70), RunsOutInMinutes: n(140), Suggest: &advise.Step{Action: "step_down", Label: "Med", Recommended: true, AbilityDelta: f(-4.8), CostRatio: f(0.73)}},
			"Claude Code 5小时额度偏紧（剩 70%，按最近的用量约 2时20分后用完，3时20分后才重置）：降到 ★Med（-4.8分 ×0.73）",
			"Claude Code 5h window is tight (70% left; at the recent rate it runs out in 2h20m, before the reset in 3h20m): step down to ★Med (-4.8 pts ×0.73)", "↓★Med ×0.73"},
	}
	for _, c := range cases {
		if got := (Style{T: ZH}).AdviceLine(c.e); got != c.zh {
			t.Errorf("zh:\n got %s\nwant %s", got, c.zh)
		}
		if got := (Style{T: EN}).AdviceLine(c.e); got != c.en {
			t.Errorf("en:\n got %s\nwant %s", got, c.en)
		}
		if got := (Style{T: ZH}).AdviceShort(c.e); c.short != "" && got != c.short {
			t.Errorf("short = %q, want %q", got, c.short)
		}
	}
}

func TestTaskBriefSaysWhenToSpeak(t *testing.T) {
	d, r := 4.8, 1.37
	b := &advise.Brief{Model: "GPT-6.1 Sol", Effort: "Med", AtRec: true, EffortKnown: true, Headroom: "normal", AtDefault: true, DefaultReason: "best_value",
		Default: &advise.BriefModel{Name: "GPT-6.1 Sol", Rec: "Med", Tags: []string{"strongest", "best_value"}},
		Models:  []advise.BriefModel{{Name: "GPT-6.1 Sol", Rec: "Med", Ability: 51.2, CostRelative: 1.4, Tags: []string{"strongest"}}, {Name: "GPT-6 Astra", Rec: "Med", Ability: 44, CostRelative: 1.6, Skip: true}},
		Ladder:  []advise.BriefStep{{Label: "Med", Recommended: true, Current: true}, {Label: "High", AbilityDelta: &d, CostRatio: &r}}}
	got := TaskBrief(b)
	for _, gone := range []string{"low-quota notice", "with its step", "do not hold back", "room to spare"} {
		if strings.Contains(got, gone) {
			t.Errorf("the brief still carries %q:\n%s", gone, got)
		}
	}
	for _, want := range []string{"Now: GPT-6.1 Sol · Med (★ recommended)", "GPT-6.1 Sol ★Med 51.2 pts ×1.40 (strongest)", "★Med (current) · High +4.8 pts ×1.37", "Say nothing about models or efforts unless", "Default for ordinary tasks: GPT-6.1 Sol ★Med; the thread is on it.", "back to the default after", "never say you changed them", "never a promised saving"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "Astra") {
		t.Errorf("a skipped option the thread is not on is left out:\n%s", got)
	}
	if len(got) > 1200 {
		t.Errorf("brief is %d bytes; it rides on every thread's first prompt:\n%s", len(got), got)
	}
	if u := TaskBriefUpdate(b); u != "ModelPlan: the thread is now on GPT-6.1 Sol. GPT-6.1 Sol efforts against the current one: ★Med (current) · High +4.8 pts ×1.37. The task-start brief's rules still apply." {
		t.Errorf("update = %q", u)
	}
	if got := TaskBrief(&advise.Brief{Headroom: "unknown", Models: b.Models}); !strings.Contains(got, "go by the model your own instructions name") {
		t.Errorf("unknown model:\n%s", got)
	}
	b.Harness = "claude-code"
	got = TaskBrief(b)
	for _, want := range []string{"model (/model), effort (/effort) and fast mode (/fast) in Claude Code", "the session is on it."} {
		if !strings.Contains(got, want) {
			t.Errorf("claude-code brief: missing %q in:\n%s", want, got)
		}
	}
	if TaskBrief(nil) != "" {
		t.Error("nil brief")
	}
}

func TestTaskBriefCarriesNoQuota(t *testing.T) {
	left, in := 39.0, 8520
	b := &advise.Brief{Model: "GPT-6.1 Sol", Effort: "Med", AtRec: true, EffortKnown: true, Window: "weekly", Remaining: &left, ResetsIn: &in, Headroom: "conserve",
		Default: &advise.BriefModel{Name: "GPT-6.1 Sol", Rec: "Med"}, Models: []advise.BriefModel{{Name: "GPT-6.1 Sol", Rec: "Med", Ability: 51.2, CostRelative: 1.4}}}
	tight := TaskBrief(b)
	for _, leak := range []string{"39", "left", "resets", "tight", "High or XHigh"} {
		if strings.Contains(tight, leak) {
			t.Errorf("a tight brief holds %q:\n%s", leak, tight)
		}
	}
	for _, want := range []string{"Now: GPT-6.1 Sol · Med (★ recommended).", "one step below the default for a small, bounded change).", "run `modelplan quota` or `modelplan advise` for current figures"} {
		if !strings.Contains(tight, want) {
			t.Errorf("missing %q in:\n%s", want, tight)
		}
	}
	for _, h := range []string{"exhausted", "conserve"} {
		b.Headroom = h
		if strings.Contains(TaskBrief(b), "High or XHigh") {
			t.Errorf("%s: a step up is offered", h)
		}
	}
	for _, h := range []string{"spend", "normal", "unknown", ""} {
		b.Headroom = h
		got := TaskBrief(b)
		if strings.Contains(got, "39") {
			t.Errorf("%s: brief carries quota:\n%s", h, got)
		}
		step := "High or XHigh of the default for a complex, cross-module task, back to the default after"
		if h == "spend" {
			step = "High or XHigh of the default, or the stronger model, for real work, and more subagents for independent parts)"
		}
		if !strings.Contains(got, step) {
			t.Errorf("%s: missing %q:\n%s", h, step, got)
		}
		// Pace-led: nothing steers below the default unless quota is unknown.
		if below := strings.Contains(got, "one step below the default"); below != (h == "unknown" || h == "") {
			t.Errorf("%s: step below offered = %v", h, below)
		}
	}
}

func TestPlanAwareWording(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	n := func(v int) *int { return &v }
	e := advise.Event{Type: advise.WindowTight, Source: "claude-code", Plan: "zhipu-global-pro", Basis: "per-request", Window: "five_hour", InMinutes: n(120), RemainingPercent: f(12),
		Suggest: &advise.Step{Action: "wait_offpeak", InMinutes: n(60), RateFrom: f(3), RateTo: f(1)}}
	if got := (Style{T: ZH}).AdviceLine(e); got != "Z.ai Coding Pro 5小时额度偏紧（剩 12%，2时后重置）：这个套餐按请求次数计，降档不省额度；1时后进入低倍率时段（×3 → ×1），不急的活可以等" {
		t.Errorf("zh: %s", got)
	}
	e.Suggest = &advise.Step{Action: "effort_free"}
	if got := (Style{T: EN}).AdviceLine(e); !strings.Contains(got, "Z.ai Coding Pro 5h window is tight") || !strings.Contains(got, "a lower effort saves no quota") {
		t.Errorf("en: %s", got)
	}
	p := &advise.Plan{ID: "zhipu-global-pro", Generation: "legacy-v2", Basis: "per-request", Unit: "requests"}
	line := planLine(p, []advise.PlanRate{{Model: "GLM-5.3", Multiplier: f(1), Now: f(3)}})
	if line != "Plan paying for this session: Z.ai Coding Pro (legacy-v2), declared by the user; it counts requests: a prompt costs the same at any effort, so a lower effort saves no quota and the cost column below does not apply (GLM-5.3 ×1 per request, ×3 now)." {
		t.Errorf("plan line: %s", line)
	}
	p.Basis, p.Unit, p.Generation = "token-tariff", "credits", "credits-2026"
	if line := planLine(p, []advise.PlanRate{{Model: "GLM-5.3", UnitsPerUSD: f(627.911), Now: f(0.5)}}); !strings.Contains(line, "counts credits per API dollar, per model (GLM-5.3 627.91 credits per API USD, ×0.5 now)") {
		t.Errorf("tariff line: %s", line)
	}
}

func TestStatuslineHintNeverSaysStepDownOnAPerRequestPlan(t *testing.T) {
	n := func(v int) *int { return &v }
	s := Style{T: EN}
	if got := s.AdviceShort(advise.Event{Type: advise.WindowTight, Suggest: &advise.Step{Action: "effort_free"}}); got != "!" {
		t.Errorf("effort_free = %q", got)
	}
	if got := s.AdviceShort(advise.Event{Type: advise.WindowTight, Suggest: &advise.Step{Action: "wait_offpeak", InMinutes: n(45)}}); got != "◷45m" {
		t.Errorf("wait_offpeak = %q", got)
	}
}

func TestQuotaSegmentShowsASoonRunOut(t *testing.T) {
	used, in, out := 30.0, 200, 140
	a := &quota.Account{Windows: []quota.Window{{Kind: "five_hour", UsedPercent: &used, ResetsInMinutes: &in, RunsOutInMinutes: &out, Pace: "tight"}}, Headroom: "conserve"}
	if got := (Style{T: ZH}).QuotaSegment(a, ""); got != "5小时 ▓▓▓▓▓▓▓░░░ 剩70% ↻3时20分 ≈2时20分用完  ↓" {
		t.Errorf("zh = %q", got)
	}
	if got := (Style{T: EN}).QuotaSegment(a, ""); got != "5h ▓▓▓▓▓▓▓░░░ 70% left ↻3h20m out ~2h20m  ↓" {
		t.Errorf("en = %q", got)
	}
	if got := (Style{T: ZH, Narrow: true}).QuotaSegment(a, ""); got != "▓▓▓▓░░ 70%↻3时20分 ≈2时20分 ↓" {
		t.Errorf("narrow = %q", got)
	}
	far := 200
	a.Windows[0].RunsOutInMinutes = &far // later than three hours: the segment leaves it out
	if got := (Style{T: EN}).QuotaSegment(a, ""); strings.Contains(got, "out ~") {
		t.Errorf("far run-out shown: %q", got)
	}
}

func TestQuotaSegmentBarsAndNarrowWeek(t *testing.T) {
	u5, u7, in5, in7 := 93.0, 30.0, 40, 5000
	a := &quota.Account{Headroom: "conserve", Windows: []quota.Window{
		{Kind: "five_hour", UsedPercent: &u5, ResetsInMinutes: &in5, Pace: "tight"},
		{Kind: "weekly", UsedPercent: &u7, ResetsInMinutes: &in7, Pace: "on_track"}}}
	if got := (Style{T: ZH}).QuotaSegment(a, "↓★Med ×0.73"); got != "5小时 ▓░░░░░░░░░ 剩7% ↻40分 · 每周 ▓▓▓▓▓▓▓░░░ 剩70%  ↓★Med ×0.73" {
		t.Errorf("wide = %q", got)
	}
	if got := (Style{T: EN, Narrow: true}).QuotaSegment(a, "↓★Med ×0.73"); got != "░░░░░░ 7%↻40m wk70% ↓★Med ×0.73" {
		t.Errorf("narrow = %q", got)
	}
	if c := (Style{Color: true}).QuotaSegment(a, ""); !strings.Contains(c, "\x1b[38;5;203m▓\x1b[0m") || !strings.Contains(c, "\x1b[38;5;120m▓▓▓▓▓▓▓\x1b[0m") {
		t.Errorf("7%% left is red, 70%% green: %q", c)
	}
}

func TestShortHintsForAnotherModel(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	st := Style{T: ZH}
	opus := &advise.Step{Action: "better_model", ModelName: "Claude Opus 5.5", Label: "Med", Recommended: true, Kind: "stronger", AbilityDelta: f(2.5), CostRatio: f(0.52)}
	if got := st.AdviceShort(advise.Event{Type: advise.BetterModel, Suggest: opus}); got != "→Opus 5.5 ★Med ×0.52" {
		t.Errorf("better = %q", got)
	}
	tight := advise.Event{Type: advise.WindowTight, Suggest: &advise.Step{Action: "step_down", Label: "Low", CostRatio: f(0.42)}, Alternative: opus}
	if got := st.AdviceShort(tight); got != "→Opus 5.5 ★Med ×0.52" {
		t.Errorf("tight with a model that keeps the ability = %q", got)
	}
}

func TestPaceWarningUserCopy(t *testing.T) {
	n := func(v int) *int { return &v }
	e := advise.Event{Type: advise.WindowPace, Source: "claude-code", Window: "weekly", RunsOutInMinutes: n(120), InMinutes: n(360)}
	for _, tc := range []struct {
		s    Style
		want string
	}{
		{Style{T: EN}, "Claude Code weekly quota runs out in ~2h at the recent rate, 4h before its reset in 6h"},
		{Style{T: ZH}, "按最近的速度，Claude Code每周额度约 2时 后用完，比 6时 后的重置早 4时"},
	} {
		if got := tc.s.AdviceLine(e); got != tc.want {
			t.Fatalf("got %q want %q", got, tc.want)
		}
		if got := tc.s.AdviceShort(e); !strings.Contains(got, tc.want) {
			t.Fatal("status line lost pace facts", got)
		}
	}
}

func TestD539StatusLineUsesThresholdsAndForecast(t *testing.T) {
	now := time.Date(2026, 12, 2, 20, 38, 0, 0, time.UTC)
	reset := now.Add(160 * time.Hour)
	for _, tc := range []struct {
		left            float64
		yellow          int
		forecast, stale bool
		want            string
	}{
		{26, 50, false, false, above}, {60, 50, true, false, above},
		{24, 50, true, false, warn}, {45, 40, false, false, okc},
		{45, 50, false, false, above}, {24, 50, true, true, ""},
	} {
		used, hourly, minutes := 100-tc.left, 20.0, 180
		w := quota.Window{Kind: "weekly", UsedPercent: &used, ObservedAt: now, ResetsAt: &reset}
		if tc.forecast {
			w.Pace, w.RecentPercentPerHour, w.RunsOutInMinutes = "tight", &hourly, &minutes
		}
		a := &quota.Account{Stale: tc.stale, Windows: []quota.Window{w}}
		out := (Style{Color: true, T: EN, QuotaYellow: tc.yellow}).QuotaSegment(a, "")
		for _, ink := range []string{above, warn, okc} {
			if got := strings.Contains(out, "\x1b["+ink+"m▓"); got != (ink == tc.want) {
				t.Errorf("%+v: quota ink %q present=%v in %q", tc, ink, got, out)
			}
		}
	}
}
