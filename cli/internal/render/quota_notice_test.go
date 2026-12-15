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
	for _, c := range []struct {
		name   string
		n      advise.QuotaNotice
		en, zh string
	}{
		{"runs out before the reset (weekly, last day)", advise.QuotaNotice{Kind: "low", Window: "weekly", Remaining: 4, ResetsIn: 8 * 60, RunsOutIn: n(180), RateOver: "day", RatePerHour: f(1.3)},
			"Weekly quota: at the last day's rate, runs out in about 3h, 5h before the reset (4% left now, resets in 8h).",
			"每周额度：按最近一天的速度，约 3 小时后用完，比重置早 5 小时（现在剩 4%，8 小时后重置）。"},
		{"runs out before the reset (5-hour, recent)", advise.QuotaNotice{Kind: "low", Window: "five_hour", Remaining: 60, ResetsIn: 180, RunsOutIn: n(50), RateOver: "recent", RatePerHour: f(72)},
			"5-hour quota: at the recent rate, runs out in about 50m, 2h10m before the reset (60% left now, resets in 3h).",
			"5小时额度：按最近的速度，约 50 分后用完，比重置早 2 小时 10 分（现在剩 60%，3 小时后重置）。"},
		{"lasts until the reset", advise.QuotaNotice{Kind: "pace", Verdict: "tight", Window: "weekly", Remaining: 2, ResetsIn: 41, RateOver: "day", RatePerHour: f(1.5)},
			"Weekly quota: at the last day's rate, about 1% will be left at the reset (2% left now, resets in 41m).",
			"每周额度：按最近一天的速度，到重置时还剩约 1%（现在剩 2%，41 分后重置）。"},
		{"plenty left says the same thing", advise.QuotaNotice{Kind: "pace", Verdict: "surplus", Window: "five_hour", Remaining: 60, ResetsIn: 180, RateOver: "recent", RatePerHour: f(10)},
			"5-hour quota: at the recent rate, about 30% will be left at the reset (60% left now, resets in 3h).",
			"5小时额度：按最近的速度，到重置时还剩约 30%（现在剩 60%，3 小时后重置）。"},
		{"no usable rate", advise.QuotaNotice{Kind: "pace", Verdict: "on_track", Window: "weekly", Remaining: 45, ResetsIn: 3024, WindowMinutes: 10080},
			"Weekly quota: 45% left, 30% of the window still to go, resets in 2d2h.",
			"每周额度：剩 45%，本周期还剩 30% 的时间，2 天 2 小时后重置。"},
		{"a projection under 1% is not stated", advise.QuotaNotice{Kind: "low", Window: "weekly", Remaining: 2, ResetsIn: 600, WindowMinutes: 10080, RateOver: "day", RatePerHour: f(0.2)},
			"Weekly quota: 2% left, 6% of the window still to go, resets in 10h.",
			"每周额度：剩 2%，本周期还剩 6% 的时间，10 小时后重置。"},
		{"a run-out without the rate's name is not projected", advise.QuotaNotice{Kind: "low", Window: "five_hour", Remaining: 18, ResetsIn: 120, RunsOutIn: n(30)},
			"5-hour quota: 18% left, 40% of the window still to go, resets in 2h.",
			"5小时额度：剩 18%，本周期还剩 40% 的时间，2 小时后重置。"},
		{"wait names the longer window's figures", advise.QuotaNotice{Kind: "wait", Window: "five_hour", Remaining: 8, ResetsIn: 42, Longer: "weekly", LongerRemaining: f(90), LongerResetsIn: 3 * 1440},
			"5-hour quota: 8% left, 14% of the window still to go, resets in 42m; weekly quota 90% left, resets in 3d.",
			"5小时额度：剩 8%，本周期还剩 14% 的时间，42 分后重置；每周额度剩 90%，3 天后重置。"},
		{"wait without the longer window's reading", advise.QuotaNotice{Kind: "wait", Window: "five_hour", Remaining: 8, ResetsIn: 42, Longer: "weekly"},
			"5-hour quota: 8% left, 14% of the window still to go, resets in 42m.",
			"5小时额度：剩 8%，本周期还剩 14% 的时间，42 分后重置。"},
		{"reset", advise.QuotaNotice{Kind: "reset", Window: "five_hour", Remaining: 96, ResetsIn: 300},
			"5-hour window reset: 96% left, resets in 5h.",
			"5小时窗口已重置：剩 96%，5 小时后重置。"},
	} {
		en, zh := (Style{T: EN}).QuotaNotice(c.n), (Style{T: ZH}).QuotaNotice(c.n)
		if en != c.en {
			t.Errorf("%s en:\ngot  %s\nwant %s", c.name, en, c.en)
		}
		if zh != c.zh {
			t.Errorf("%s zh:\ngot  %s\nwant %s", c.name, zh, c.zh)
		}
		// The line is information only: no instruction, no judgement, no model suggestion.
		for _, word := range []string{"放开用", "升档", "降一档", "不必", "保持", "建议", "可以向用户", "★", "use it", "step up", "step down", "stay at", "no need", "suggest", "scores as well", "能力相当"} {
			if strings.Contains(en, word) || strings.Contains(zh, word) {
				t.Errorf("%s: advice word %q in %q / %q", c.name, word, en, zh)
			}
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
	n := []advise.QuotaNotice{{Kind: "low", Window: "weekly", Remaining: 8, ResetsIn: 180, Other: other}}
	for _, c := range []struct {
		s                 Style
		user, model, line string
	}{
		{Style{T: EN},
			"Quota is tight; keep an eye on usage when spawning subagents. Weekly quota: 8% left, 2% of the window still to go, resets in 3h; Codex still has 60% of its weekly quota left, resets in 2d.",
			"Quota is tight; keep an eye on usage when spawning subagents. Weekly quota: 8% left, 2% of the window still to go, resets in 3h; Codex still has 60% of its weekly quota left, resets in 2d. For subagents that do not need this model, Claude Sonnet 5.5 High scores as well at ×0.55 the cost (+0.3 pts); use it if the task allows.",
			"Weekly quota: 8% left, 2% of the window still to go, resets in 3h; Codex still has 60% of its weekly quota left, resets in 2d."},
		{Style{T: ZH},
			"额度偏紧，派子代理时可以留意一下用量。每周额度：剩 8%，本周期还剩 2% 的时间，3 小时后重置；Codex 每周额度还剩60%，2天后重置。",
			"额度偏紧，派子代理时可以留意一下用量。每周额度：剩 8%，本周期还剩 2% 的时间，3 小时后重置；Codex 每周额度还剩60%，2天后重置。不需要当前模型的子代理，任务允许时可以改用 Claude Sonnet 5.5 High，能力相当，成本 ×0.55（+0.3 分）。",
			"每周额度：剩 8%，本周期还剩 2% 的时间，3 小时后重置；Codex 每周额度还剩60%，2天后重置。"},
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
