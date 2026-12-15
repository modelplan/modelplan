package render

import (
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// QuotaNotice is a single factual line for the prompt hook's model context, with the one step
// advise.NoticeSteps allows (to ★ from above it, or a cheaper model as strong). It always says
// both numbers (allowance left, share of the window still to go) and what they mean.
func (s Style) QuotaNotice(n advise.QuotaNotice) string {
	q := s.qt()
	share, hasShare := noticeShare(n)
	if s.T == EN {
		label := map[string]string{"five_hour": "5-hour quota", "weekly": "Weekly quota"}[n.Window]
		if n.Kind == "reset" {
			label = map[string]string{"five_hour": "5-hour window reset", "weekly": "Weekly window reset"}[n.Window]
		}
		var x string
		switch {
		case n.Kind == "wait":
			longer := map[string]string{"weekly": "weekly", "monthly": "monthly"}[n.Longer]
			x = fmt.Sprintf("5-hour quota has %g%% left, refills in %s; %s quota is ample, no need to cut work", n.Remaining, q.Dur(n.ResetsIn), longer)
		case n.Kind == "reset" || !hasShare:
			x = fmt.Sprintf("%s: %g%% left, resets in %s", label, n.Remaining, q.Dur(n.ResetsIn))
			if n.RunsOutIn != nil {
				x += fmt.Sprintf("; at the %s rate it runs out in ~%s", map[string]string{"day": "last day's", "recent": "recent"}[n.RateOver], q.Dur(*n.RunsOutIn))
			}
		default:
			x = fmt.Sprintf("%s: %g%% left, %d%% of the window to go · ", label, n.Remaining, share)
			verdict := n.Verdict
			if n.Kind == "low" {
				verdict = "tight"
			}
			switch {
			case verdict == "surplus":
				x += fmt.Sprintf("slower than time, use it freely, step up if useful; resets in %s", q.Dur(n.ResetsIn))
			case verdict == "tight" && n.RunsOutIn != nil:
				x += fmt.Sprintf("at the %s rate it runs out in ~%s, before the reset in %s · stay at ★ or step down", map[string]string{"day": "last day's", "recent": "recent"}[n.RateOver], q.Dur(*n.RunsOutIn), q.Dur(n.ResetsIn))
			case verdict == "tight":
				x += fmt.Sprintf("faster than time · stay at ★ or step down; resets in %s", q.Dur(n.ResetsIn))
			default:
				x += fmt.Sprintf("on pace, use the ★ effort, no need to save; resets in %s", q.Dur(n.ResetsIn))
			}
		}
		x += s.otherPlan(n.Other)
		x += "."
		if d := n.Down; d != nil {
			x += fmt.Sprintf(" The effort is above ★: ★%s uses ×%.2f the quota of the current effort%s; suggest it to the user once.", d.Label, *d.CostRatio, pts(d.AbilityDelta, " (%+.1f pts)"))
		} else if c := n.Cheaper; c != nil && c.CostRatio != nil {
			x += fmt.Sprintf(" %s %s scores as well at ×%.2f the cost%s.", c.ModelName, c.Label, *c.CostRatio, pts(c.AbilityDelta, " (%+.1f pts)"))
		}
		return x
	}
	label := map[string]string{"five_hour": "5小时额度", "weekly": "每周额度"}[n.Window]
	if n.Kind == "reset" {
		label = map[string]string{"five_hour": "5小时窗口已重置", "weekly": "每周窗口已重置"}[n.Window]
	}
	var x string
	switch {
	case n.Kind == "wait":
		longer := map[string]string{"weekly": "每周", "monthly": "每月"}[n.Longer]
		x = fmt.Sprintf("5小时额度只剩 %g%%，%s后恢复；%s额度宽裕，不必削减任务", n.Remaining, q.Dur(n.ResetsIn), longer)
	case n.Kind == "reset" || !hasShare:
		x = fmt.Sprintf("%s：剩余%g%%，%s后重置", label, n.Remaining, q.Dur(n.ResetsIn))
		if n.RunsOutIn != nil {
			x += fmt.Sprintf("；按%s的用量约%s后用完", map[string]string{"day": "最近一天", "recent": "最近"}[n.RateOver], q.Dur(*n.RunsOutIn))
		}
	default:
		x = fmt.Sprintf("%s：剩 %g%%，周期剩 %d%% 时间 · ", label, n.Remaining, share)
		verdict := n.Verdict
		if n.Kind == "low" {
			verdict = "tight"
		}
		switch {
		case verdict == "surplus":
			x += fmt.Sprintf("用得比时间慢，放开用，可以升档；%s后重置", q.Dur(n.ResetsIn))
		case verdict == "tight" && n.RunsOutIn != nil:
			x += fmt.Sprintf("按%s的用量约%s后用完，早于%s后的重置 · 保持 ★ 或降一档", map[string]string{"day": "最近一天", "recent": "最近"}[n.RateOver], q.Dur(*n.RunsOutIn), q.Dur(n.ResetsIn))
		case verdict == "tight":
			x += fmt.Sprintf("用得比时间快 · 保持 ★ 或降一档；%s后重置", q.Dur(n.ResetsIn))
		default:
			x += fmt.Sprintf("节奏正常，按 ★ 推荐档用，不必节省；%s后重置", q.Dur(n.ResetsIn))
		}
	}
	x += s.otherPlan(n.Other)
	x += "。"
	if d := n.Down; d != nil {
		x += fmt.Sprintf("当前档位高于★：★%s 的额度消耗是当前档的 ×%.2f%s，可以向用户提一次。", d.Label, *d.CostRatio, pts(d.AbilityDelta, "（%+.1f 分）"))
	} else if c := n.Cheaper; c != nil && c.CostRatio != nil {
		x += fmt.Sprintf("%s %s 能力相当，成本 ×%.2f%s。", c.ModelName, c.Label, *c.CostRatio, pts(c.AbilityDelta, "（%+.1f 分）"))
	}
	return x
}

// noticeWindowMinutes are the window lengths a notice falls back to when it carries none.
var noticeWindowMinutes = map[string]int{"five_hour": 300, "weekly": 10080}

// noticeShare is the share of the window still to go, from the countdown the notice already
// carries and the window's length. Reset and wait notices have none.
func noticeShare(n advise.QuotaNotice) (int, bool) {
	length := n.WindowMinutes
	if length <= 0 {
		length = noticeWindowMinutes[n.Window]
	}
	if n.Kind == "reset" || n.Kind == "wait" || length <= 0 {
		return 0, false
	}
	return int(math.Round(math.Max(0, math.Min(100, float64(n.ResetsIn)/float64(length)*100)))), true
}

// otherPlan names another connected plan with room, after a low notice's facts.
func (s Style) otherPlan(o *advise.OtherPlan) string {
	if o == nil {
		return ""
	}
	q := s.qt()
	kind := q.Kinds[o.Window]
	if kind == "" {
		kind = q.Kinds["unknown"]
	}
	if s.T == EN {
		if k, ok := map[string]string{"five_hour": "5-hour", "weekly": "weekly", "monthly": "monthly"}[o.Window]; ok {
			kind = k
		}
		return fmt.Sprintf("; %s still has %g%% of its %s quota left, resets in %s", o.Name, o.Remaining, kind, q.Dur(o.ResetsIn))
	}
	return fmt.Sprintf("；%s %s额度还剩%g%%，%s后重置", o.Name, kind, o.Remaining, q.Dur(o.ResetsIn))
}

// SpendNotice is the warning when the main thread spawns subagents while its quota is low.
// The user gets the facts; the model also gets, when the spawn names no model (the subagent
// then runs on the thread's own), a cheaper model that scores as well. Subagents cannot pick an
// effort, so no effort step is named.
func (s Style) SpendNotice(ns []advise.QuotaNotice, cheaper *advise.Step, forModel bool) string {
	lines := make([]string, 0, len(ns))
	for _, n := range ns {
		n.Down, n.Cheaper = nil, nil
		lines = append(lines, s.QuotaNotice(n))
	}
	x := strings.Join(lines, " ")
	if s.T == EN {
		x = "Quota is tight; keep an eye on usage when spawning subagents. " + x
		if forModel && cheaper != nil && cheaper.CostRatio != nil {
			x += fmt.Sprintf(" For subagents that do not need this model, %s %s scores as well at ×%.2f the cost%s; use it if the task allows.", cheaper.ModelName, cheaper.Label, *cheaper.CostRatio, pts(cheaper.AbilityDelta, " (%+.1f pts)"))
		}
		return x
	}
	x = "额度偏紧，派子代理时可以留意一下用量。" + x
	if forModel && cheaper != nil && cheaper.CostRatio != nil {
		x += fmt.Sprintf("不需要当前模型的子代理，任务允许时可以改用 %s %s，能力相当，成本 ×%.2f%s。", cheaper.ModelName, cheaper.Label, *cheaper.CostRatio, pts(cheaper.AbilityDelta, "（%+.1f 分）"))
	}
	return x
}

// pts formats an ability difference, or nothing when it is not published.
func pts(v *float64, format string) string {
	if v == nil {
		return ""
	}
	return fmt.Sprintf(format, *v)
}

type quotaText struct {
	RecentThread                                              string // Codex model/effort read from the newest interactive thread, not necessarily this one
	Title, Observed, Stale, Reset, Remaining, Projected, None string
	StaleCodex                                                string // how to refresh an old Codex reading
	RefreshTooSoon, RefreshFailed, RefreshNotAllowed          string // what --refresh-account did
	ReadersOff, ConsentNewer                                  string // why nothing was read
	Kinds, Source, Headroom, Pace                             map[string]string
	Day, Hour, Min                                            string
	RunsOut, RunsOutShort                                     string // at the recent rate: used up in …
	Left, WeekNarrow, RunsOutNarrow                           string // status line: "剩65%", the narrow week label, "≈35分"
	Requests, Over                                            string
	Credits, Unlimited, ReadAgo, OnCredits                    string // usage credits: "点数 73,172", "不限量", "3分前读取"
}

var quotaZH = quotaText{
	RecentThread: "最近本机会话，不一定是当前对话",
	Requests:     "请求",
	Over:         "超出",
	Title:        "额度", Observed: "观测于", Stale: "读数较旧", Reset: "重置", Remaining: "剩", Projected: "按当前速度重置时用到", None: "没有可读的本机额度。",
	StaleCodex:        "（modelplan quota --refresh-account 可刷新）",
	RefreshTooSoon:    "Codex 读数刚问过，%s后才能再问；上面是已有读数。",
	RefreshFailed:     "Codex 读数没有刷新%s；上面是已有读数。",
	RefreshNotAllowed: "没有授权读取 Codex 账号，读数没有刷新。",
	ReadersOff:        "读取已关闭：MODELPLAN_READERS 设为 off，或授权记录无法读取。",
	ConsentNewer:      "授权记录由更新版本的 ModelPlan 写入，这个 CLI 读不了，所以没有读取额度。请更新插件或 CLI。",
	Kinds:             map[string]string{"five_hour": "5小时", "weekly": "每周", "monthly": "每月", "spend": "限额", "full": "完整", "unknown": "窗口"},
	Source:            map[string]string{"claude-code": "Claude Code", "codex": "Codex", "user": "手填"},
	Headroom:          map[string]string{"spend": "额度有余量：按现在的速度重置前用不完，可以升档或换更强的模型，直到用量追上时间", "normal": "额度正常：按 ★ 推荐档用，不必节省", "conserve": "额度偏紧：保持 ★ 或降一档", "exhausted": "额度已用完：等重置或换用其他套餐", "unknown": "额度未知"},
	Pace:              map[string]string{"surplus": "有余量", "on_track": "正常", "tight": "偏紧", "exhausted": "用完", "full": "已满 · 可超额", "reset_passed": "已过重置，等待读数", "unknown": "—"},
	Day:               "天", Hour: "时", Min: "分",
	RunsOut: "按最近的用量约 %s后用完", RunsOutShort: "≈%s用完",
	Left: "剩%s", WeekNarrow: "周", RunsOutNarrow: "≈%s",
	Credits: "点数", Unlimited: "不限量", ReadAgo: "%s前读取", OnCredits: "额度已用完：继续用会扣点数",
}

var quotaEN = quotaText{
	RecentThread: "latest local thread, may not be this one",
	Requests:     "requests",
	Over:         "over",
	Title:        "Quota", Observed: "observed", Stale: "old reading", Reset: "resets", Remaining: "left", Projected: "at this pace, used by reset", None: "No local quota readings.",
	StaleCodex:        "(modelplan quota --refresh-account refreshes it)",
	RefreshTooSoon:    "Codex was asked moments ago; it can be asked again in %s. Figures above are the existing reading.",
	RefreshFailed:     "The Codex reading was not refreshed%s. Figures above are the existing reading.",
	RefreshNotAllowed: "Reading the Codex account is not allowed, so nothing was refreshed.",
	ReadersOff:        "Reading is off: MODELPLAN_READERS is off, or the consent record cannot be read.",
	ConsentNewer:      "A newer ModelPlan wrote the consent record and this CLI cannot read it, so no quota was read. Update the plugin or the CLI.",
	Kinds:             map[string]string{"five_hour": "5h", "weekly": "week", "monthly": "month", "spend": "spend", "full": "full", "unknown": "window"},
	Source:            map[string]string{"claude-code": "Claude Code", "codex": "Codex", "user": "manual"},
	Headroom:          map[string]string{"spend": "Room to spare: at this pace it resets unused; step up the effort or use the stronger model until usage catches up", "normal": "On pace: use the ★ effort, no need to save", "conserve": "Tight: stay at ★ or step down", "exhausted": "Exhausted: wait for the reset or use another plan", "unknown": "Quota unknown"},
	Pace:              map[string]string{"surplus": "surplus", "on_track": "on track", "tight": "tight", "exhausted": "exhausted", "full": "full · overage allowed", "reset_passed": "reset passed; awaiting reading", "unknown": "—"},
	Day:               "d", Hour: "h", Min: "m",
	RunsOut: "at the recent rate, used up in %s", RunsOutShort: "out ~%s",
	Left: "%s left", WeekNarrow: "wk", RunsOutNarrow: "~%s",
	Credits: "credits", Unlimited: "unlimited", ReadAgo: "read %s ago", OnCredits: "Exhausted: further use draws on credits",
}

func (s Style) qt() quotaText {
	if s.T.Pts == "pts" {
		return quotaEN
	}
	return quotaZH
}

// Dur is a compact countdown: 42m, 3h12m, 3d4h.
func (q quotaText) Dur(min int) string {
	switch {
	case min < 60:
		return fmt.Sprintf("%d%s", min, q.Min)
	case min < 48*60:
		if min%60 == 0 {
			return fmt.Sprintf("%d%s", min/60, q.Hour)
		}
		return fmt.Sprintf("%d%s%d%s", min/60, q.Hour, min%60, q.Min)
	}
	d, h := min/1440, (min%1440)/60
	if h == 0 {
		return fmt.Sprintf("%d%s", d, q.Day)
	}
	return fmt.Sprintf("%d%s%d%s", d, q.Day, h, q.Hour)
}

func (s Style) paceColour(p string) string {
	switch p {
	case "surplus":
		return okc
	case "tight", "exhausted":
		return warn
	}
	return amber
}

// Quota prints every account with its windows and the headroom advice.
func (s Style) Quota(w io.Writer, r quota.Report) {
	q := s.qt()
	if len(r.Accounts) == 0 {
		fmt.Fprintln(w, s.c(dim, q.None))
		for _, x := range r.Sources {
			if x.Source == "readers" && x.Status == "off" {
				fmt.Fprintln(w, s.c(dim, map[string]string{"reader-privacy": q.ReadersOff, "consent-newer": q.ConsentNewer}[x.Reason]))
			}
		}
	}
	for i, a := range r.Accounts {
		if i > 0 {
			fmt.Fprintln(w)
		}
		head := []string{s.c(bold+";"+hi, sourceName(q, a.Source))}
		if a.Plan != "" {
			head = append(head, rows.PlanDisplayLabel(a.Source, a.Plan, a.DeclaredPlanName, s.T != EN))
		}
		if h := a.Harness; h != nil {
			if h.Model != "" {
				head = append(head, h.Model)
			}
			if h.Effort != "" {
				head = append(head, h.Effort)
			}
			if (h.FastMode != nil && *h.FastMode) || h.ServiceTier == "fast" {
				head = append(head, "⚡fast")
			}
			if h.Attribution == "recent-thread" && (h.Model != "" || h.Effort != "") {
				head = append(head, s.c(dim, "("+q.RecentThread+")"))
			}
		}
		age := ""
		if a.Stale {
			age = " " + s.c(warn, q.Stale)
			if a.Source == "codex" {
				age += " " + s.c(dim, q.StaleCodex)
			}
		}
		fmt.Fprintf(w, "%s %s%s\n", s.c(amber, "▲"), strings.Join(head, s.c(dim, " · ")), age)
		for _, x := range a.Windows {
			used, left, reset := "—", "", ""
			frac := 0.0
			if x.UsedPercent != nil {
				used = fmt.Sprintf("%.0f%%", *x.UsedPercent)
				frac = *x.UsedPercent / 100
			}
			if x.RemainingPercent != nil {
				left = fmt.Sprintf("%s %.0f%%", q.Remaining, *x.RemainingPercent)
			}
			if x.ResetsInMinutes != nil {
				reset = fmt.Sprintf("↻ %s", q.Dur(*x.ResetsInMinutes))
			}
			kind := q.Kinds[x.Kind]
			if x.Limit != "" {
				kind += " " + LimitName(a.SafeLimit(x.Limit))
			}
			var line string
			if x.Kind == "spend" && x.UsedUSD != nil && x.LimitUSD == nil && x.UsedPercent == nil {
				line = fmt.Sprintf("  %s %s", kind, s.c(hi, fmt.Sprintf("$%.2f", *x.UsedUSD)))
			} else {
				line = fmt.Sprintf("  %s %s %s  %s  %s  %s", pad(kind, 8), s.c(s.paceColour(x.Pace), bar(frac, 10)), s.c(hi, pad(used, 5)), s.c(dim, pad(left, 9)), s.c(tcyan, pad(reset, 10)), s.c(s.paceColour(x.Pace), q.Pace[x.Pace]))
			}
			if x.Stale && !a.Stale {
				line += " " + s.c(warn, q.Stale)
			}
			if x.ProjectedPercent != nil && x.Pace != "surplus" {
				line += s.c(dim, fmt.Sprintf(" · %s %.0f%%", q.Projected, *x.ProjectedPercent))
			}
			if x.RunsOutInMinutes != nil {
				line += s.c(warn, " · "+fmt.Sprintf(q.RunsOut, q.Dur(*x.RunsOutInMinutes)))
			}
			if r := x.Requests; r != nil {
				used, limit := "—", "—"
				if r.Used != nil {
					used = strconv.FormatInt(*r.Used, 10)
				}
				if r.Limit != nil {
					limit = strconv.FormatInt(*r.Limit, 10)
				}
				if r.Unlimited {
					limit = q.Unlimited
				}
				line += fmt.Sprintf(" · %s %s / %s", q.Requests, used, limit)
				if r.Over != nil && *r.Over > 0 {
					line += fmt.Sprintf(" (+%g %s)", *r.Over, q.Over)
				}
			}
			fmt.Fprintln(w, line)
		}
		for _, c := range a.Cards {
			if c.Count != nil && c.ExpiresAt != nil {
				fmt.Fprintf(w, "  %s %d × %s → %s\n", s.c(gold, "◆"), *c.Count, q.Kinds[c.Kind], c.ExpiresAt.Format("2006-01-02 15:04Z"))
			} else if c.Count != nil {
				fmt.Fprintf(w, "  %s %d × %s\n", s.c(gold, "◆"), *c.Count, q.Kinds[c.Kind])
			}
		}
		if c := a.Credits; c != nil {
			bal := q.Unlimited
			if c.Balance != nil {
				bal = Thousands(*c.Balance)
			}
			line := fmt.Sprintf("  %s %s %s", s.c(gold, "◇"), q.Credits, s.c(hi, bal))
			if c.AgeMinutes != nil && *c.AgeMinutes >= int(quota.CreditsFresh/time.Minute) {
				line += s.c(dim, " · "+fmt.Sprintf(q.ReadAgo, q.Dur(*c.AgeMinutes)))
			}
			fmt.Fprintln(w, line)
		}
		verdict := q.Headroom[a.Headroom]
		if a.Headroom == "exhausted" && a.Credits != nil {
			verdict = q.OnCredits
		}
		if a.Pool != "" {
			verdict = LimitName(a.SafeLimit(a.Pool)) + " · " + verdict // the allowance the verdict is about
		}
		fmt.Fprintf(w, "  %s %s\n", s.c(dim, "→"), s.c(s.paceColour(map[string]string{"spend": "surplus", "conserve": "tight", "exhausted": "exhausted"}[a.Headroom]), verdict))
	}
	if f := r.Refresh; f != nil {
		line := ""
		switch f.Status {
		case "too_soon":
			wait := 1
			if f.NextAt != nil && int(time.Until(*f.NextAt).Minutes()) > 0 {
				wait = int(time.Until(*f.NextAt).Minutes()) + 1
			}
			line = fmt.Sprintf(q.RefreshTooSoon, q.Dur(wait))
		case "failed":
			why := ""
			if f.Reason != "" {
				why = " (" + f.Reason + ")"
			}
			line = fmt.Sprintf(q.RefreshFailed, why)
		case "not_allowed":
			line = q.RefreshNotAllowed
		}
		if line != "" {
			fmt.Fprintln(w, s.c(warn, line))
		}
	}
}

// Thousands: a balance with digit grouping, whole units rounded down ("73,172").
func Thousands(v float64) string {
	n := int64(math.Floor(v))
	d := strconv.FormatInt(n, 10)
	var b strings.Builder
	for i, r := range d {
		if i > 0 && (len(d)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// sourceName: the harness, "manual", or another provider: "Cursor · CodexBar" when CodexBar read it,
// its plain name when a native reader did.
func sourceName(q quotaText, source string) string {
	if n, ok := q.Source[source]; ok {
		return n
	}
	if p, ok := strings.CutPrefix(source, "codexbar:"); ok {
		if x, ok := quota.CodexBarProviders[p]; ok {
			return x.Name + " · CodexBar"
		}
	}
	if p, ok := strings.CutPrefix(source, "native:"); ok {
		if x, ok := quota.CodexBarProviders[p]; ok {
			return x.Name
		}
	}
	return source
}

// QuotaSegment is the status-line part, with the advice hint after it ("↑High ×1.37") or else a
// headroom arrow. Wide: "5h ▓▓▓▓▓▓░░░░ 65% left ↻40m · week ▓▓▓▓▓▓▓░░░ 70% left"; narrow:
// "▓▓▓▓░░ 65%↻40m wk70%". The bars show what is left, coloured by it (and amber when the pace is
// tight with plenty left).
func (s Style) QuotaSegment(a *quota.Account, hint string) string {
	if a == nil || len(a.Windows) == 0 {
		return ""
	}
	q := s.qt()
	var parts []string
	for _, x := range a.Windows {
		if x.UsedPercent == nil || x.Pace == "reset_passed" || x.Kind == "unknown" {
			continue
		}
		left := math.Max(0, 100-*x.UsedPercent)
		if x.RemainingPercent != nil {
			left = *x.RemainingPercent
		}
		fresh := !a.Stale && !x.Stale
		forecast := x.RunOutForecast()
		beforeReset := forecast != nil && forecast.RunsOutAt != nil
		tone := quotaColour(left, fresh, beforeReset, s.QuotaRed, s.QuotaYellow)
		if x.Pace == "full" { // D507: may run over, so 0% left is not an alarm
			tone = okc
		}
		pct := fmt.Sprintf("%.0f%%", left)
		reset := ""
		if x.ResetsInMinutes != nil && (x.Kind == "five_hour" || *x.ResetsInMinutes < 24*60) {
			reset = "↻" + q.Dur(*x.ResetsInMinutes)
		}
		var p string
		switch {
		case s.Narrow && x.Kind == "five_hour":
			p = s.leftBar(left, 6, tone) + " " + s.c(tone, pct) + s.c(dim, reset)
		case s.Narrow:
			kind := q.Kinds[x.Kind]
			if x.Kind == "weekly" {
				kind = q.WeekNarrow
			}
			p = s.c(dim, kind) + s.c(tone, pct) + s.c(dim, reset)
		default:
			p = q.Kinds[x.Kind] + " " + s.leftBar(left, 10, tone) + " " + s.c(tone, fmt.Sprintf(q.Left, pct))
			if reset != "" {
				p += s.c(dim, " "+reset)
			}
		}
		// Only a run-out soon enough to make the window tight; a long one over a week overstates a burst.
		if fresh && x.RunsOutInMinutes != nil && *x.RunsOutInMinutes <= quota.RunsOutTight {
			f := q.RunsOutShort
			if s.Narrow {
				f = q.RunsOutNarrow
			}
			p += " " + s.c(warn, fmt.Sprintf(f, q.Dur(*x.RunsOutInMinutes)))
		}
		parts = append(parts, p)
	}
	if len(parts) == 0 {
		return ""
	}
	gap, join := "  ", s.c(dim, " · ")
	if s.Narrow {
		gap, join = " ", " "
	}
	arrow := map[string]string{"spend": s.c(okc, "↑"), "conserve": s.c(warn, "↓"), "exhausted": s.c(warn, "✕")}[a.Headroom]
	if a.Stale {
		arrow = ""
	}
	if hint != "" {
		arrow = hint
	}
	if arrow != "" {
		arrow = gap + arrow
	}
	return strings.Join(parts, join) + arrow
}

func (s Style) leftBar(left float64, cells int, tone string) string {
	full := int(math.Round(left / 100 * float64(cells)))
	return s.c(tone, strings.Repeat("▓", full)) + s.c(dim, strings.Repeat("░", cells-full))
}

// LimitName labels an allowance kept apart from the main one: Codex's GPT Reserve, else its limit id.
func LimitName(limit string) string {
	if limit == "reserve" {
		return "Reserve"
	}
	return limit
}
