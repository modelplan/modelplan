package render

import (
	"bytes"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestQuotaNoticeLines(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	n := func(v int) *int { return &v }
	down := &advise.Step{Action: "step_down", Effort: "medium", Label: "Med", Recommended: true, AbilityDelta: f(-4.4), CostRatio: f(0.72)}
	cheaper := &advise.Step{Action: "cheaper_model", ModelName: "Claude Sonnet 5.5", Effort: "high", Label: "High", AbilityDelta: f(0.3), CostRatio: f(0.55)}
	for _, c := range []struct {
		n      advise.QuotaNotice
		en, zh string
	}{
		{advise.QuotaNotice{Kind: "low", Window: "weekly", Remaining: 4, ResetsIn: 26*60 + 27, RunsOutIn: n(180), RateOver: "day"},
			"Weekly quota: 4% left, 16% of the window to go · at the last day's rate it runs out in ~3h, before the reset in 26h27m · stay at ★ or step down.",
			"每周额度：剩 4%，周期剩 16% 时间 · 按最近一天的用量约3时后用完，早于26时27分后的重置 · 保持 ★ 或降一档。"},
		{advise.QuotaNotice{Kind: "low", Window: "five_hour", Remaining: 18, ResetsIn: 120, Down: down},
			"5-hour quota: 18% left, 40% of the window to go · faster than time · stay at ★ or step down; resets in 2h. The effort is above ★: ★Med uses ×0.72 the quota of the current effort (-4.4 pts); suggest it to the user once.",
			"5小时额度：剩 18%，周期剩 40% 时间 · 用得比时间快 · 保持 ★ 或降一档；2时后重置。当前档位高于★：★Med 的额度消耗是当前档的 ×0.72（-4.4 分），可以向用户提一次。"},
		{advise.QuotaNotice{Kind: "low", Window: "five_hour", Remaining: 60, ResetsIn: 180, RunsOutIn: n(50), RateOver: "recent", Cheaper: cheaper},
			"5-hour quota: 60% left, 60% of the window to go · at the recent rate it runs out in ~50m, before the reset in 3h · stay at ★ or step down. Claude Sonnet 5.5 High scores as well at ×0.55 the cost (+0.3 pts).",
			"5小时额度：剩 60%，周期剩 60% 时间 · 按最近的用量约50分后用完，早于3时后的重置 · 保持 ★ 或降一档。Claude Sonnet 5.5 High 能力相当，成本 ×0.55（+0.3 分）。"},
		{advise.QuotaNotice{Kind: "pace", Verdict: "surplus", Window: "weekly", Remaining: 20, ResetsIn: 19*60 + 49, WindowMinutes: 10080},
			"Weekly quota: 20% left, 12% of the window to go · slower than time, use it freely, step up if useful; resets in 19h49m.",
			"每周额度：剩 20%，周期剩 12% 时间 · 用得比时间慢，放开用，可以升档；19时49分后重置。"},
		{advise.QuotaNotice{Kind: "pace", Verdict: "on_track", Window: "five_hour", Remaining: 45, ResetsIn: 150},
			"5-hour quota: 45% left, 50% of the window to go · on pace, use the ★ effort, no need to save; resets in 2h30m.",
			"5小时额度：剩 45%，周期剩 50% 时间 · 节奏正常，按 ★ 推荐档用，不必节省；2时30分后重置。"},
		{advise.QuotaNotice{Kind: "wait", Window: "five_hour", Remaining: 8, ResetsIn: 42, Longer: "weekly"},
			"5-hour quota has 8% left, refills in 42m; weekly quota is ample, no need to cut work.",
			"5小时额度只剩 8%，42分后恢复；每周额度宽裕，不必削减任务。"},
		{advise.QuotaNotice{Kind: "reset", Window: "five_hour", Remaining: 96, ResetsIn: 300},
			"5-hour window reset: 96% left, resets in 5h.",
			"5小时窗口已重置：剩余96%，5时后重置。"},
	} {
		if got := (Style{T: EN}).QuotaNotice(c.n); got != c.en {
			t.Errorf("en:\ngot  %s\nwant %s", got, c.en)
		}
		if got := (Style{T: ZH}).QuotaNotice(c.n); got != c.zh {
			t.Errorf("zh:\ngot  %s\nwant %s", got, c.zh)
		}
	}
}

func TestQuotaSaysWhyNothingWasRead(t *testing.T) {
	for reason, want := range map[string]string{"reader-privacy": "MODELPLAN_READERS", "consent-newer": "Update the plugin or the CLI"} {
		var out bytes.Buffer
		Style{T: EN}.Quota(&out, quota.Report{Sources: []quota.SourceStatus{{Source: "readers", Status: "off", Reason: reason}}})
		if !strings.Contains(out.String(), "No local quota readings.") || !strings.Contains(out.String(), want) {
			t.Fatalf("%s: %q", reason, out.String())
		}
	}
}

func TestSpendNoticeAndOtherPlan(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	cheaper := &advise.Step{Action: "cheaper_model", ModelName: "Claude Sonnet 5.5", Label: "High", AbilityDelta: f(0.3), CostRatio: f(0.55)}
	other := &advise.OtherPlan{Name: "Codex", Window: "weekly", Remaining: 60, ResetsIn: 48 * 60}
	n := []advise.QuotaNotice{{Kind: "low", Window: "weekly", Remaining: 8, ResetsIn: 180, Other: other, Cheaper: cheaper}}
	for _, c := range []struct {
		s                 Style
		user, model, line string
	}{
		{Style{T: EN},
			"Quota is tight; keep an eye on usage when spawning subagents. Weekly quota: 8% left, 2% of the window to go · faster than time · stay at ★ or step down; resets in 3h; Codex still has 60% of its weekly quota left, resets in 2d.",
			"Quota is tight; keep an eye on usage when spawning subagents. Weekly quota: 8% left, 2% of the window to go · faster than time · stay at ★ or step down; resets in 3h; Codex still has 60% of its weekly quota left, resets in 2d. For subagents that do not need this model, Claude Sonnet 5.5 High scores as well at ×0.55 the cost (+0.3 pts); use it if the task allows.",
			"Weekly quota: 8% left, 2% of the window to go · faster than time · stay at ★ or step down; resets in 3h; Codex still has 60% of its weekly quota left, resets in 2d. Claude Sonnet 5.5 High scores as well at ×0.55 the cost (+0.3 pts)."},
		{Style{T: ZH},
			"额度偏紧，派子代理时可以留意一下用量。每周额度：剩 8%，周期剩 2% 时间 · 用得比时间快 · 保持 ★ 或降一档；3时后重置；Codex 每周额度还剩60%，2天后重置。",
			"额度偏紧，派子代理时可以留意一下用量。每周额度：剩 8%，周期剩 2% 时间 · 用得比时间快 · 保持 ★ 或降一档；3时后重置；Codex 每周额度还剩60%，2天后重置。不需要当前模型的子代理，任务允许时可以改用 Claude Sonnet 5.5 High，能力相当，成本 ×0.55（+0.3 分）。",
			"每周额度：剩 8%，周期剩 2% 时间 · 用得比时间快 · 保持 ★ 或降一档；3时后重置；Codex 每周额度还剩60%，2天后重置。Claude Sonnet 5.5 High 能力相当，成本 ×0.55（+0.3 分）。"},
	} {
		if got := c.s.SpendNotice(n, nil, false); got != c.user {
			t.Errorf("user:\ngot  %s\nwant %s", got, c.user)
		}
		if got := c.s.SpendNotice(n, cheaper, true); got != c.model {
			t.Errorf("model:\ngot  %s\nwant %s", got, c.model)
		}
		if got := c.s.QuotaNotice(n[0]); got != c.line {
			t.Errorf("prompt notice:\ngot  %s\nwant %s", got, c.line)
		}
	}
}
