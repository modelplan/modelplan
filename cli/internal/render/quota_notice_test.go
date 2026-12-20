package render

import (
	"bytes"
	"regexp"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestQuotaNoticeLines(t *testing.T) {
	n := func(v int) *int { return &v }
	for _, c := range []struct {
		name   string
		n      advise.QuotaNotice
		en, zh string
	}{
		{"weekly runs out first", advise.QuotaNotice{Kind: "runout", Window: "weekly", ResetsIn: 8 * 60, RunsOutIn: n(180)},
			"Weekly quota: at the current pace it runs out in about 3 hours, 5 hours before the reset (resets in 8 hours).",
			"每周额度：按现在的速度，约 3 小时后用完，比重置早 5 小时（8 小时后重置）。"},
		{"5-hour runs out first", advise.QuotaNotice{Kind: "runout", Window: "five_hour", ResetsIn: 190, RunsOutIn: n(50)},
			"5-hour quota: at the current pace it runs out in about 50 minutes, 2 hours 20 minutes before the reset (resets in 3 hours 10 minutes).",
			"5小时额度：按现在的速度，约 50 分后用完，比重置早 2 小时 20 分（3 小时 10 分后重置）。"},
		{"days and singular units", advise.QuotaNotice{Kind: "runout", Window: "weekly", ResetsIn: 3*1440 + 4*60, RunsOutIn: n(61)},
			"Weekly quota: at the current pace it runs out in about 1 hour 1 minute, 3 days 2 hours before the reset (resets in 3 days 4 hours).",
			"每周额度：按现在的速度，约 1 小时 1 分后用完，比重置早 3 天 2 小时（3 天 4 小时后重置）。"},
		{"weekly too fast, runs out before the reset", advise.QuotaNotice{Kind: "fast", Window: "weekly", ResetsIn: 9480, RunsOutIn: n(3*60 + 20), Used: 35, EvenShare: 100.0 / 7, DaysBegun: 1, DaysTotal: 7},
			"Weekly quota: 35% used, day 1 of 7 begun (even share 14%); at the average pace so far it runs out in about 3 hours 20 minutes (resets in 6 days 14 hours).",
			"每周额度：已用 35%，已进入第 1 天（共 7 天，均匀份额 14%）；按目前的平均速度，约 3 小时 20 分后用完（6 天 14 小时后重置）。"},
		{"weekly nearly out, the average pace lasts", advise.QuotaNotice{Kind: "near", Window: "weekly", ResetsIn: 2 * 1440, RunsOutIn: n(3 * 1440), Used: 86, EvenShare: 500.0 / 7, DaysBegun: 5, DaysTotal: 7},
			"Weekly quota: 86% used, day 5 of 7 begun (even share 71%); resets in 2 days.",
			"每周额度：已用 86%，已进入第 5 天（共 7 天，均匀份额 71%）；2 天后重置。"},
		{"already used up", advise.QuotaNotice{Kind: "out", Window: "weekly", ResetsIn: 41},
			"Weekly quota is used up; it resets in 41 minutes.",
			"每周额度已用完，41 分后重置。"},
		{"used up, 5-hour", advise.QuotaNotice{Kind: "out", Window: "five_hour", ResetsIn: 60},
			"5-hour quota is used up; it resets in 1 hour.",
			"5小时额度已用完，1 小时后重置。"},
		{"a run-out that is not before the reset is stated as nothing more than the reset", advise.QuotaNotice{Kind: "runout", Window: "weekly", ResetsIn: 30, RunsOutIn: n(30)},
			"Weekly quota is used up; it resets in 30 minutes.",
			"每周额度已用完，30 分后重置。"},
	} {
		en, zh := (Style{T: EN}).QuotaNotice(c.n), (Style{T: ZH}).QuotaNotice(c.n)
		if en != c.en {
			t.Errorf("%s en:\ngot  %s\nwant %s", c.name, en, c.en)
		}
		if zh != c.zh {
			t.Errorf("%s zh:\ngot  %s\nwant %s", c.name, zh, c.zh)
		}
		// Information only: no advice, no model or step, and no bare percentage left.
		for _, word := range []string{"放开用", "升档", "降一档", "不必", "保持", "建议", "可以向用户", "★", "use it", "step up", "step down", "stay at", "no need", "suggest", "scores as well", "能力相当", "slow", "节省", "留意"} {
			if strings.Contains(en, word) || strings.Contains(zh, word) {
				t.Errorf("%s: advice word %q in %q / %q", c.name, word, en, zh)
			}
		}
		if (c.n.Kind != "fast" && c.n.Kind != "near") && regexp.MustCompile("%").MatchString(en+zh) {
			t.Errorf("%s: a percentage in %q / %q", c.name, en, zh)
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

func TestSpendNoticeIsTheSameFactsWithNothingAdded(t *testing.T) {
	n := func(v int) *int { return &v }
	ns := []advise.QuotaNotice{
		{Kind: "runout", Window: "five_hour", ResetsIn: 190, RunsOutIn: n(50)},
		{Kind: "out", Window: "weekly", ResetsIn: 41},
	}
	for _, c := range []struct {
		s    Style
		want string
	}{
		{Style{T: EN}, "5-hour quota: at the current pace it runs out in about 50 minutes, 2 hours 20 minutes before the reset (resets in 3 hours 10 minutes). Weekly quota is used up; it resets in 41 minutes."},
		{Style{T: ZH}, "5小时额度：按现在的速度，约 50 分后用完，比重置早 2 小时 20 分（3 小时 10 分后重置）。 每周额度已用完，41 分后重置。"},
	} {
		if got := c.s.SpendNotice(ns); got != c.want {
			t.Errorf("got  %s\nwant %s", got, c.want)
		}
	}
}
