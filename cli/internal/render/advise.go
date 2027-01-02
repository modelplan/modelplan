package render

import (
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/resetevents"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type adviceText struct {
	None, Tentative, Cards, Unknown   string
	Exhausted, Wait, UseCard          string
	OnCredits, OnUnlimited, CardToo   string
	UseCardIn                         string
	ReadingAge                        string
	Tight, TightOut, Down, Stay       string
	ModelFirst                        string
	Better, BetterSame                string
	EffortFree, WaitOffpeak           string
	Surplus, Up, UpAny, Stronger, Top string
	Announced                         string
	OrFast, FastUnstated, FastUpTo    string
	Back, BackTo, BackNone            string
	FastFirst, FastFirstThen          string
	BackFast, FastOff                 string
	Peak, Offpeak                     string
	CardsExpire                       string
	Public                            map[string]string
	PublicTail                        string
	Notice                            string
}

var adviceZH = adviceText{
	None: "现在没有需要提醒的事。", Tentative: "（待确认）", Unknown: "未知",
	Exhausted: "%s额度已用完，%s后重置", Wait: "等重置或换用其他套餐", UseCard: "有额外重置次数可用",
	OnCredits: "继续用会扣点数，剩 %s", OnUnlimited: "继续用会扣点数（不限量）", CardToo: "；另有额外重置次数可用", ReadingAge: "（%s前的读数）",
	UseCardIn: "（需在 %s 里自己使用）",
	Tight: "%s额度偏紧（剩 %s，%s后重置）", TightOut: "%s额度偏紧（剩 %s，按最近的用量约 %s后用完，%s后才重置）", Down: "降到 %s%s",
	EffortFree: "这个套餐按请求次数计，降档不省额度；重活可以留到重置后", WaitOffpeak: "这个套餐按请求次数计，降档不省额度；%s后进入低倍率时段（%s → %s），不急的活可以等", Stay: "保持当前档，重活留给强模型",
	ModelFirst: "换 %s %s%s，能力不降（这个任务确实需要当前模型的话就不换）；不换就%s",
	Better:     "%s 在用 %s %s：%s %s 更强也更省%s。按综合分，这个任务确实需要当前模型的话就不换",
	BetterSame: "%s 在用 %s %s：%s %s 能力相当、成本省得多%s。按综合分，这个任务确实需要当前模型的话就不换",
	Surplus:    "%s额度有余量（还剩 %s，%s后重置）：按现在的速度重置前用不完", OrFast: "；或开 %s（套餐额度 ×%s，%s）", FastUnstated: "提速未公布", FastUpTo: "提速最多 ×%s",
	Announced: "Codex 官方预告重置（%s）：如果包含你的账号，%s额度剩下的 %s 届时作废", Up: "可升到 %s%s", UpAny: "可以升一档或换更强的模型", Stronger: "可换 %s %s%s", Top: "已在最高档，照常用",
	Back: "%s已于 %s 重置", BackTo: "可换回 %s%s", BackNone: "额度已恢复",
	FastFirst: "先关掉 %s（额度消耗 ×%s）；", FastFirstThen: "先关掉 %s（额度消耗 ×%s）；还不够再%s",
	BackFast: "，并关掉 %s（额度消耗 ×%s）", FastOff: "可以关掉 %s 了（额度消耗 ×%s）",
	Peak: "%s %s后进入高峰：%s 额度消耗 %s → %s%s，重活可以提前做", Offpeak: "%s %s后进入优惠时段：%s 额度消耗 %s → %s%s，不急的活可以等",
	CardsExpire: "%s 有 %d 次%s额外重置 %s后过期",
	Public: map[string]string{
		"direct_reset_reported_complete": "Codex 官方刚重置了额度", "direct_reset_announced": "Codex 官方宣布将重置额度",
		"reset_credit_issued": "Codex 官方发放了额外重置次数", "": "Codex 官方有新的重置消息",
	},
	PublicTail: "，你的余量以本机读数为准",
	Notice:     "ModelPlan：",
}

var adviceEN = adviceText{
	None: "Nothing to flag right now.", Tentative: " (tentative)", Unknown: "unknown",
	Exhausted: "%s used up, resets in %s", Wait: "wait for the reset or use another plan", UseCard: "a banked reset is available",
	OnCredits: "further use draws on credits, %s left", OnUnlimited: "further use draws on credits (unlimited)", CardToo: "; a banked reset is also available", ReadingAge: " (read %s ago)",
	UseCardIn: " (use it in %s)",
	Tight: "%s is tight (%s left, resets in %s)", TightOut: "%s is tight (%s left; at the recent rate it runs out in %s, before the reset in %s)", Down: "step down to %s%s",
	EffortFree: "this plan counts requests, so a lower effort saves no quota; save heavy work for after the reset", WaitOffpeak: "this plan counts requests, so a lower effort saves no quota; the rate drops in %s (%s → %s), so work that can wait is cheaper then", Stay: "stay at this effort and keep the strong model for the hard parts",
	ModelFirst: "switch to %s %s%s, which scores as high (unless this task needs the current model); otherwise %s",
	Better:     "%s is on %s %s: %s %s is stronger and cheaper%s. By overall score; keep the current model if this task needs it",
	BetterSame: "%s is on %s %s: %s %s scores about the same for much less%s. By overall score; keep the current model if this task needs it",
	Surplus:    "%s has room to spare (%s left, resets in %s): at this pace it resets unused", OrFast: "; or turn on %s (plan quota ×%s, %s)", FastUnstated: "speed-up not stated", FastUpTo: "up to ×%s faster",
	Announced: "Codex announced a reset (%s): if it covers your account, the %s left in your %s is void then", Up: "step up to %s%s", UpAny: "worth a higher effort or a stronger model", Stronger: "switch to %s %s%s", Top: "already at the top effort",
	Back: "%s reset at %s", BackTo: "switch back to %s%s", BackNone: "the allowance is back",
	FastFirst: "turn %s off first (it draws quota ×%s); ", FastFirstThen: "turn %s off first (it draws quota ×%s); if that is not enough, %s",
	BackFast: " and turn %s off (it draws quota ×%s)", FastOff: "turn %s off now (it draws quota ×%s)",
	Peak: "%s enters peak hours in %s: %s quota rate %s → %s%s; do heavy work first", Offpeak: "%s enters off-peak in %s: %s quota rate %s → %s%s; work that can wait is cheaper then",
	CardsExpire: "%s: %d %s banked reset(s) expire in %s",
	Public: map[string]string{
		"direct_reset_reported_complete": "Codex just reset usage limits", "direct_reset_announced": "Codex announced a usage reset",
		"reset_credit_issued": "Codex issued banked resets", "": "New Codex reset news",
	},
	PublicTail: "; your own balance is the local reading",
	Notice:     "ModelPlan: ",
}

func (s Style) at() adviceText {
	if s.T.Pts == "pts" {
		return adviceEN
	}
	return adviceZH
}

func (s Style) who(e advise.Event) string {
	q := s.qt()
	src := q.Source[e.Source]
	if (e.Source == "user" || e.Basis != "") && e.Plan != "" {
		src = rows.PlanDisplayLabel(e.Source, e.Plan, e.DeclaredPlanName, s.T != EN)
	}
	kind := q.Kinds[e.Window]
	if kind == "" {
		return src
	}
	if e.Limit != "" {
		kind += " " + LimitName(e.Limit)
	}
	if s.T.Pts == "pts" {
		return src + " " + kind + " window"
	}
	return src + " " + kind
}

func (s Style) stepTail(st *advise.Step) string {
	if st == nil || st.AbilityDelta == nil || st.CostRatio == nil {
		return ""
	}
	if s.T.Pts == "pts" {
		return fmt.Sprintf(" (%+.1f pts ×%.2f)", *st.AbilityDelta, *st.CostRatio)
	}
	return fmt.Sprintf("（%+.1f%s ×%.2f）", *st.AbilityDelta, s.T.Pts, *st.CostRatio)
}

func label(st *advise.Step) string {
	if st.Recommended {
		return "★" + st.Label
	}
	return st.Label
}

// backLabel: the configuration a switch-back returns to, with the model when it is another one.
func backLabel(st *advise.Step) string {
	if st.ModelChange && st.ModelName != "" {
		return Short(st.ModelName) + " " + label(st)
	}
	return label(st)
}

func pct(v *float64) string {
	if v == nil {
		return "—"
	}
	return fmt.Sprintf("%.0f%%", *v)
}

func (s Style) dur(m *int) string {
	if m == nil {
		return "—"
	}
	if *m < 1 {
		return s.qt().Dur(1)
	}
	return s.qt().Dur(*m)
}

func rateX(v *float64, unknown string) string {
	if v == nil {
		return unknown
	}
	return "×" + strings.TrimRight(strings.TrimRight(fmt.Sprintf("%.2f", *v), "0"), ".")
}

// now is the time the hint was derived at, carried by the event: a saved hint renders its local
// day and time without consulting a second clock. A countdown in whole minutes cannot give it back.
func (s Style) announcedClock(now, at time.Time) string {
	now, at = now.Local(), at.Local()
	clock := at.Format("15:04")
	today := now.Format(time.DateOnly)
	tomorrow := now.AddDate(0, 0, 1).Format(time.DateOnly)
	switch at.Format(time.DateOnly) {
	case tomorrow:
		if s.T == EN {
			return "tomorrow " + clock
		}
		return "明天 " + clock
	case today:
		if at.Hour() >= 18 {
			if s.T == EN {
				return "tonight " + clock
			}
			return "今晚 " + clock
		}
	}
	return clock
}

// announcedDay names an announcement without a clock time by its day alone (#4668); end is the end of that day.
func (s Style) announcedDay(end time.Time) string {
	day := end.AddDate(0, 0, -1).Local()
	if s.T == EN {
		return day.Format("Jan 2")
	}
	return fmt.Sprintf("%d月%d日", day.Month(), day.Day())
}

func (s Style) announcedQuota(e advise.Event, action string) string {
	now := e.DerivedAt
	when := s.announcedClock(now, *e.AnnouncedAt)
	if e.AnnouncedDate {
		when = s.announcedDay(*e.AnnouncedAt)
	}
	kind := s.qt().Kinds[e.Window]
	if s.T == EN && (e.Window == "weekly" || e.Window == "monthly") {
		kind = e.Window
	}
	if e.Limit != "" {
		kind += " " + LimitName(e.Limit)
	}
	tool := s.qt().Source[e.Source]
	var zh, en string
	switch e.Outlook {
	case resetevents.Lasts:
		zh = fmt.Sprintf("%s额度还剩 %s，可以放开用", kind, pct(e.RemainingPercent))
		en = fmt.Sprintf("%s quota has %s left, so spend freely", kind, pct(e.RemainingPercent))
		if action != "" {
			zh += "，" + action
			en += ", " + action
		}
	case resetevents.Usual:
		runout := now.Add(time.Duration(*e.RunsOutInMinutes) * time.Minute)
		early := s.noticeDur(int(e.AnnouncedAt.Sub(runout).Round(time.Minute).Minutes()))
		own := s.noticeDur(*e.InMinutes)
		zh = fmt.Sprintf("按最近的用量会早约 %s用完，照常用，不必省到 %s后", early, own)
		en = fmt.Sprintf("at the recent rate you'll run out about %s early, so go on as usual, no need to save for %s", early, own)
	case resetevents.HoldHeavy:
		runout := s.announcedClock(now, now.Add(time.Duration(*e.RunsOutInMinutes)*time.Minute))
		zh = fmt.Sprintf("按最近的用量%s 就用完，重活先放一放", runout)
		en = fmt.Sprintf("at the recent rate you'll run out by %s, so hold back heavy work until the reset", runout)
	case resetevents.UnknownRate:
		zh = fmt.Sprintf("%s额度偏紧（剩 %s）", kind, pct(e.RemainingPercent))
		en = fmt.Sprintf("%s quota is tight (%s left)", kind, pct(e.RemainingPercent))
	default:
		own := s.noticeDur(*e.InMinutes)
		zh = fmt.Sprintf("%s额度已用完，原定 %s后重置", kind, own)
		en = fmt.Sprintf("%s quota is used up, with its regular reset in %s", kind, own)
	}
	if s.T == EN {
		return fmt.Sprintf("%s announced a reset by %s, %s (if it covers your account)", tool, when, en)
	}
	return fmt.Sprintf("%s 官方预告%s 前重置，%s（如果包含你的账号）", tool, when, zh)
}

// AdviceLine is the full sentence for one event.
func (s Style) AdviceLine(e advise.Event) string {
	t := s.at()
	sep := "："
	if s.T.Pts == "pts" {
		sep = ": "
	}
	st := e.Suggest
	if st == nil {
		st = &advise.Step{Action: "none"}
	}
	tail := s.stepTail(st)
	switch e.Type {
	case advise.WindowPace, advise.WindowNear:
		tool := s.qt().Source[e.Source]
		if tool == "" {
			tool = rows.PlanDisplayLabel(e.Source, e.Plan, e.DeclaredPlanName, s.T != EN)
		}
		kind := s.qt().Kinds[e.Window]
		if s.T == EN {
			if e.Window == "weekly" {
				kind = "weekly"
			}
			if e.Window == "monthly" {
				kind = "monthly"
			}
			if e.Limit != "" {
				kind += " " + LimitName(e.Limit)
			}
			if e.UsedPercent != nil {
				line := fmt.Sprintf("%s %s quota: %.0f%% used, day %d of %d begun (even share %.0f%%)", tool, kind, *e.UsedPercent, e.DaysBegun, e.DaysTotal, 100*float64(e.DaysBegun)/float64(e.DaysTotal))
				if e.RunsOutInMinutes != nil && e.InMinutes != nil && *e.RunsOutInMinutes < *e.InMinutes {
					line += fmt.Sprintf("; %s it runs out in ~%s", s.weeklyPaceLabel(e.RecentPace), s.dur(e.RunsOutInMinutes))
				}
				return line + fmt.Sprintf("; resets in %s", s.dur(e.InMinutes))
			}
			return fmt.Sprintf("%s %s quota runs out in ~%s at the recent rate, %s before its reset in %s", tool, kind, s.dur(e.RunsOutInMinutes), s.dur(minus(e.InMinutes, e.RunsOutInMinutes)), s.dur(e.InMinutes))
		}
		if e.Limit != "" {
			kind += " " + LimitName(e.Limit)
		}
		if e.UsedPercent != nil {
			line := fmt.Sprintf("%s%s额度：已用 %.0f%%，已进入第 %d 天（共 %d 天，均匀份额 %.0f%%）", tool, kind, *e.UsedPercent, e.DaysBegun, e.DaysTotal, 100*float64(e.DaysBegun)/float64(e.DaysTotal))
			if e.RunsOutInMinutes != nil && e.InMinutes != nil && *e.RunsOutInMinutes < *e.InMinutes {
				line += fmt.Sprintf("；%s约 %s 后用完", s.weeklyPaceLabel(e.RecentPace), s.dur(e.RunsOutInMinutes))
			}
			return line + fmt.Sprintf("；%s 后重置", s.dur(e.InMinutes))
		}
		return fmt.Sprintf("按最近的速度，%s%s额度约 %s 后用完，比 %s 后的重置早 %s", tool, kind, s.dur(e.RunsOutInMinutes), s.dur(e.InMinutes), s.dur(minus(e.InMinutes, e.RunsOutInMinutes)))
	case advise.WindowExhausted:
		if e.AnnouncedAt != nil {
			return s.announcedQuota(e, "")
		}
		act := t.Wait
		if c := e.Credits; c != nil {
			if c.Balance != nil {
				act = fmt.Sprintf(t.OnCredits, Thousands(*c.Balance))
			} else {
				act = t.OnUnlimited
			}
			if c.AgeMinutes != nil && *c.AgeMinutes >= int(quota.CreditsFresh/time.Minute) {
				act += fmt.Sprintf(t.ReadingAge, s.dur(c.AgeMinutes))
			}
		}
		if st.Action == "use_card" {
			if e.Credits == nil {
				act = t.UseCard
			} else {
				act += t.CardToo
			}
			switch e.Source {
			case toolid.Codex, toolid.ClaudeCodeSource:
				act += fmt.Sprintf(t.UseCardIn, s.qt().Source[e.Source])
			}
		}
		return fmt.Sprintf(t.Exhausted, s.who(e), s.dur(e.InMinutes)) + sep + act
	case advise.WindowTight:
		if e.AnnouncedAt != nil {
			return s.announcedQuota(e, "")
		}
		act := t.Stay
		switch {
		case st.Action == "step_down" && st.Label != "":
			act = fmt.Sprintf(t.Down, label(st), tail)
		case st.Action == "effort_free":
			act = t.EffortFree
		case st.Action == "wait_offpeak":
			act = fmt.Sprintf(t.WaitOffpeak, s.dur(st.InMinutes), rateX(st.RateFrom, t.Unknown), rateX(st.RateTo, t.Unknown))
		}
		if fs := e.Fast; fs != nil {
			if st.Action == "step_down" && st.Label != "" {
				act = fmt.Sprintf(t.FastFirstThen, fs.Label, g(fs.QuotaRatio), act)
			} else {
				act = fmt.Sprintf(t.FastFirst, fs.Label, g(fs.QuotaRatio)) + act
			}
		}
		// Another model that keeps the ability comes first: it saves quota without losing anything.
		if alt := e.Alternative; alt != nil && alt.Label != "" {
			act = fmt.Sprintf(t.ModelFirst, Short(alt.ModelName), label(alt), s.stepTail(alt), act)
		}
		if e.RunsOutInMinutes != nil {
			return fmt.Sprintf(t.TightOut, s.who(e), pct(e.RemainingPercent), s.dur(e.RunsOutInMinutes), s.dur(e.InMinutes)) + sep + act
		}
		return fmt.Sprintf(t.Tight, s.who(e), pct(e.RemainingPercent), s.dur(e.InMinutes)) + sep + act
	case advise.BetterModel:
		cur, f := e.Current, t.Better
		if st.Kind == "equivalent" {
			f = t.BetterSame
		}
		if cur == nil {
			cur = &advise.Step{ModelName: e.Model, Label: e.Effort}
		}
		return fmt.Sprintf(f, s.who(e), Short(cur.ModelName), label(cur), Short(st.ModelName), label(st), tail)
	case advise.ResetSoonSurplus, advise.AnnouncedSurplus:
		act := t.Top
		switch {
		case st.Action == "step_up" && st.Label != "":
			act = fmt.Sprintf(t.Up, label(st), tail)
		case st.Action == "step_up":
			act = t.UpAny
		case st.Action == "stronger_model":
			act = fmt.Sprintf(t.Stronger, Short(st.ModelName), label(st), tail)
		}
		if sp := e.Speed; sp != nil {
			speed := t.FastUnstated
			if sp.SpeedRatio != nil {
				speed = fmt.Sprintf(t.FastUpTo, g(*sp.SpeedRatio))
			}
			act += fmt.Sprintf(t.OrFast, sp.Label, g(sp.QuotaRatio), speed)
		}
		if e.Type == advise.AnnouncedSurplus {
			if e.AnnouncedAt != nil {
				if st.Action == "none" || st.Action == "step_up" && st.Label == "" {
					act = ""
				}
				return s.announcedQuota(e, act)
			}
			// The announcement's own time, in the user's zone; its label is in the publication's language.
			at := e.At.Local()
			english, chinese := "by "+at.Format("Jan 2 15:04"), fmt.Sprintf("%d月%d日 %s 前", at.Month(), at.Day(), at.Format("15:04"))
			if e.AnnouncedDate {
				end := *e.At
				english, chinese = "by "+s.announcedDay(end), s.announcedDay(end)+" 前"
			}
			if s.T.Pts == "pts" {
				return fmt.Sprintf(t.Announced, english, pct(e.RemainingPercent), s.who(e)) + sep + act
			}
			return fmt.Sprintf(t.Announced, chinese, s.who(e), pct(e.RemainingPercent)) + sep + act
		}
		return fmt.Sprintf(t.Surplus, s.who(e), pct(e.RemainingPercent), s.dur(e.InMinutes)) + sep + act
	case advise.SwitchBack:
		act := t.BackNone
		switch {
		case st.Action == "switch_back" && st.Label != "":
			act = strings.TrimSpace(fmt.Sprintf(t.BackTo, backLabel(st), tail))
		case st.Action == "switch_back":
			act = strings.TrimSpace(fmt.Sprintf(t.BackTo, "★", ""))
		}
		if fs := e.Fast; e.FastOff && fs != nil {
			if st.Action == "switch_back" {
				act += fmt.Sprintf(t.BackFast, fs.Label, g(fs.QuotaRatio))
			} else {
				act = fmt.Sprintf(t.FastOff, fs.Label, g(fs.QuotaRatio))
			}
		}
		when := "—"
		if e.At != nil {
			when = e.At.Local().Format("15:04")
		}
		return fmt.Sprintf(t.Back, s.who(e), when) + sep + act
	case advise.PeakStartsSoon, advise.OffpeakStartsSoon:
		r := e.Rate
		tent := ""
		if r.Status != "CONFIRMED" {
			tent = t.Tentative
		}
		f := t.Peak
		if e.Type == advise.OffpeakStartsSoon {
			f = t.Offpeak
		}
		return fmt.Sprintf(f, rows.PlanDisplayLabel(e.Source, e.Plan, e.DeclaredPlanName, s.T != EN), s.dur(e.InMinutes), r.Model, rateX(r.From, t.Unknown), rateX(r.To, t.Unknown), tent)
	case advise.CardsExpiring:
		n := 0
		if e.Count != nil {
			n = *e.Count
		}
		return fmt.Sprintf(t.CardsExpire, rows.PlanDisplayLabel(e.Source, e.Plan, e.DeclaredPlanName, s.T != EN), n, s.qt().Kinds[e.Window], s.dur(e.InMinutes))
	case advise.PublicReset:
		msg, ok := t.Public[e.Public.EventType]
		if !ok {
			msg = t.Public[""]
		}
		return msg + t.PublicTail
	}
	return e.Type
}

// AdviceShort is the status-line hint, or "" when the quota segment already says it.
func (s Style) AdviceShort(e advise.Event) string {
	if advise.IsPaceWarning(e.Type) {
		return s.c(warn, s.AdviceLine(e))
	}
	st := e.Suggest
	if st == nil {
		return ""
	}
	ratio := ""
	if st.CostRatio != nil {
		ratio = fmt.Sprintf(" ×%.2f", *st.CostRatio)
	}
	switch {
	case e.Type == advise.BetterModel && st.Label != "":
		return s.c(okc, "→"+Short(st.ModelName)+" "+label(st)) + s.c(dim, ratio)
	case e.Type == advise.WindowTight && e.Alternative != nil && e.Alternative.Label != "":
		alt, r := e.Alternative, ""
		if alt.CostRatio != nil {
			r = fmt.Sprintf(" ×%.2f", *alt.CostRatio)
		}
		return s.c(warn, "→"+Short(alt.ModelName)+" "+label(alt)) + s.c(dim, r)
	case (e.Type == advise.ResetSoonSurplus || e.Type == advise.AnnouncedSurplus) && st.Action == "step_up" && st.Label != "":
		return s.c(okc, "↑"+label(st)) + s.c(dim, ratio)
	case (e.Type == advise.ResetSoonSurplus || e.Type == advise.AnnouncedSurplus) && st.Action == "stronger_model":
		return s.c(okc, "↑"+Short(st.ModelName)) + s.c(dim, ratio)
	case e.Type == advise.WindowTight && st.Action == "step_down" && st.Label != "":
		return s.c(warn, "↓"+label(st)) + s.c(dim, ratio)
	case e.Type == advise.WindowTight && st.Action == "wait_offpeak":
		return s.c(amber, "◷"+s.dur(st.InMinutes))
	case e.Type == advise.WindowTight && st.Action == "effort_free":
		return s.c(warn, "!") // tight, but a lower effort would not help: no ↓
	case e.Type == advise.SwitchBack && st.Action == "switch_back" && st.Label != "":
		return s.c(gold, "↺"+backLabel(st))
	case e.Type == advise.SwitchBack && st.Action == "switch_back":
		return s.c(gold, "↺★")
	case e.Type == advise.SwitchBack:
		return s.c(okc, "↺")
	}
	return ""
}

// Advice prints every event, one per line.
func (s Style) Advice(w io.Writer, es []advise.Event) {
	if len(es) == 0 {
		fmt.Fprintln(w, s.c(dim, s.at().None))
		return
	}
	for _, e := range es {
		mark := s.c(okc, "↑")
		switch {
		case e.Severity == "warn":
			mark = s.c(warn, "!")
		case e.Type == advise.SwitchBack:
			mark = s.c(gold, "↺")
		case e.Type == advise.BetterModel:
			mark = s.c(okc, "→")
		case e.Type == advise.PublicReset:
			mark = s.c(tcyan, "◆")
		case e.Type == advise.PeakStartsSoon || e.Type == advise.OffpeakStartsSoon || e.Type == advise.CardsExpiring:
			mark = s.c(amber, "◷")
		}
		line := s.AdviceLine(e)
		if e.Stale {
			line += s.c(dim, " · "+s.qt().Stale)
		}
		fmt.Fprintf(w, "%s %s\n", mark, line)
	}
}

// AdviceNotice is what a hook shows the user (its systemMessage), one line per event. It never
// reaches the model: the user decides, and the model's answer stays about the task.
func (s Style) AdviceNotice(es []advise.Event) string {
	plain := Style{T: s.T}
	var lines []string
	for _, e := range es {
		lines = append(lines, plain.at().Notice+plain.AdviceLine(e))
	}
	return strings.Join(lines, "\n")
}

func steps(ss []advise.BriefStep, base string) string {
	var out []string
	for _, s := range ss {
		l := s.Label
		if s.Recommended {
			l = "★" + l
		}
		switch {
		case s.Current && base == "★":
			out = append(out, l)
		case s.Current:
			out = append(out, l+" (current)")
		case s.AbilityDelta != nil && s.CostRatio != nil:
			out = append(out, fmt.Sprintf("%s %+.1f pts ×%.2f", l, *s.AbilityDelta, *s.CostRatio))
		default:
			out = append(out, l+" (no comparable data)")
		}
	}
	return strings.Join(out, " · ")
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

// planLine: which declared plan pays for the session and how it counts use, in one line.
func planLine(p *advise.Plan, rates []advise.PlanRate) string {
	id := rows.PlanDisplayLabel("user", p.ID, p.DeclaredPlanName, false)
	if p.Generation != "" {
		id += " (" + p.Generation + ")"
	}
	now := func(r advise.PlanRate) string {
		if r.Now == nil {
			return ", time-of-day rate now not published"
		}
		if *r.Now == 1 && (r.Status == "" || r.Status == "CONFIRMED") {
			return ""
		}
		suffix := ""
		if r.Status != "" && r.Status != "CONFIRMED" {
			suffix = " (unverified)"
		}
		return ", " + rateX(r.Now, "") + " now" + suffix
	}
	var rs []string
	for _, r := range rates {
		switch {
		case p.Basis == "per-request" && r.Multiplier != nil:
			rs = append(rs, r.Model+" ×"+g(*r.Multiplier)+" per request"+now(r))
		case p.Basis == "token-tariff" && r.UnitsPerUSD != nil:
			rs = append(rs, fmt.Sprintf("%s %s %s per API USD%s", r.Model, g(*r.UnitsPerUSD), p.Unit, now(r)))
		case p.Basis == "relative-multiplier" && r.Multiplier != nil:
			rs = append(rs, r.Model+" ×"+g(*r.Multiplier)+now(r))
		case p.Basis == "per-model-pool" && r.Amount != nil:
			rs = append(rs, fmt.Sprintf("%s its own %s %s pool%s", r.Model, g(*r.Amount), p.Unit, now(r)))
		}
	}
	how := map[string]string{
		"api-proportional":    "counts usage in step with the API price",
		"token-tariff":        "counts " + p.Unit + " per API dollar, per model",
		"relative-multiplier": "multiplies each model's API price",
		"per-request":         "counts requests: a prompt costs the same at any effort, so a lower effort saves no quota and the cost column below does not apply",
		"per-model-pool":      "gives each model its own allowance: another model draws on its own pool, not this one",
		"opaque":              "does not publish per-model rates, so the costs below are API prices only, not quota",
	}[p.Basis]
	if how == "" {
		how = "counts usage in a way the data does not describe"
	}
	line := "Plan paying for this session: " + id + ", declared by the user; it " + how
	if len(rs) > 0 {
		line += " (" + strings.Join(rs, "; ") + ")"
	}
	return line + "."
}

// AgentSurplus uses the reset instant, never a balance or a countdown.
func (s Style) AgentSurplus(n advise.AgentSurplus) string {
	at := n.At.Local().Format("2006-01-02 15:04 MST")
	kind := s.qt().Kinds[n.Window]
	if s.T == EN {
		if n.Window == "five_hour" {
			kind = "5-hour"
		} else if n.Window == "weekly" {
			kind = "Weekly"
		}
		head := kind + " quota has room to spare and resets at " + at + "."
		switch {
		case n.Announced:
			head = kind + " quota has room to spare. A public announcement says it will reset by " + at + " if this account is covered. Only this account’s own reading can confirm the reset."
		case n.Fresh:
			head = kind + " quota reset at " + at + " and has room to spare."
		}
		return head + " You may suggest a stronger model or higher effort (the user switches) and send independent work to more subagents."
	}
	head := kind + "额度有余量，将于 " + at + " 重置。"
	switch {
	case n.Announced:
		head = kind + "额度有余量。公开公告称，若本账号在适用范围内，额度将在 " + at + " 前重置。只有本账号的读数才能确认重置。"
	case n.Fresh:
		head = kind + "额度已于 " + at + " 重置，目前有余量。"
	}
	return head + "可以建议使用更强的模型或更高的档位（由用户切换），也可以把独立任务分给更多子代理。"
}

// TaskBrief is the start-of-task context a hook hands to the model, once per thread: the closed
// set of published options and their arithmetic, plus when (not) to speak. English, for the
// model; it answers in the user's language. Kept short: it rides on every thread's first prompt.
func TaskBrief(b *advise.Brief) string {
	if b == nil {
		return ""
	}
	where, thread := "model, effort and Fast in Codex", "thread"
	if b.Harness == "claude-code" {
		where, thread = "model (/model), effort (/effort) and fast mode (/fast) in Claude Code", "session"
	}
	lines := []string{"ModelPlan task-start brief (advice only: the user switches " + where + "; never say you changed them)."}
	now := "Now: the plugin could not read the current model; go by the model your own instructions name"
	if b.Model != "" {
		now = "Now: " + b.Model + " · " + b.Effort
		switch {
		case !b.EffortKnown:
			now = "Now: " + b.Model + " (effort not known)"
		case b.AtRec:
			now += " (★ recommended)"
		}
	}
	// No quota figures: the user sees them in the hook's hints; figures handed to the model go stale
	// within the thread and invite it to repeat them.
	lines = append(lines, now+".")
	lines = append(lines, BillingBrief(b.BillingContext))
	if p := b.Plan; p != nil {
		lines = append(lines, planLine(p, b.PlanRates))
	}
	// Options a better one beats are left out, unless the thread is on one.
	var ms []string
	for _, m := range b.Models {
		if m.Skip && m.Name != b.Model {
			continue
		}
		x := fmt.Sprintf("%s ★%s %.1f pts ×%.2f", m.Name, m.Rec, m.Ability, m.CostRelative)
		var tags []string
		for _, t := range m.Tags {
			if t == "strongest" || t == "best_value" || t == "cheapest" {
				tags = append(tags, strings.ReplaceAll(t, "_", " "))
			}
		}
		if m.Skip {
			tags = append(tags, "skip: a better option costs the same or less")
		}
		if len(tags) > 0 {
			x += " (" + strings.Join(tags, ", ") + ")"
		}
		ms = append(ms, x)
	}
	lines = append(lines, "Models at their ★ effort (ability; × is the API cost of a reference task against the cheapest, a guide to quota within one model, never a promised saving across models): "+strings.Join(ms, "; ")+".")
	if df := b.Default; df != nil {
		at := ""
		if b.AtDefault {
			at = "; the " + thread + " is on it"
		}
		lines = append(lines, fmt.Sprintf("Default for ordinary tasks: %s ★%s%s.", df.Name, df.Rec, at))
	}
	if l := ladderLine(b); l != "" {
		lines = append(lines, l)
	}
	if len(b.DefaultLadder) > 0 {
		lines = append(lines, b.Default.Name+" efforts against its ★: "+steps(b.DefaultLadder, "★")+".")
	}
	// With little quota left, no step up is offered: it would contradict the quota hint.
	// Pace-led: a step below the default is suggested only when quota is unknown or tight, never
	// when usage runs slower than time.
	below, up := "one step below the default for a small, bounded change", "; High or XHigh of the default for a complex, cross-module task, back to the default after"
	switch b.Headroom {
	case "conserve", "exhausted":
		up = ""
	case "normal":
		below = ""
		up = "High or XHigh of the default for a complex, cross-module task, back to the default after"
	case "spend":
		below = ""
		up = "High or XHigh of the default, or the stronger model, for real work, and more subagents for independent parts"
	}
	lines = append(lines, "Say nothing about models or efforts unless the setting clearly does not fit this task; then suggest one configuration from these lines in one sentence with its multiplier and carry on ("+below+up+"). If the user asks about quota or a ModelPlan hint, run `modelplan quota` or `modelplan advise` for current figures.")
	return strings.Join(lines, "\n")
}

// TaskBriefUpdate is the one line a thread gets when it moves to a model it has no brief for:
// that model's ladder. The first brief's options and rules still stand.
func TaskBriefUpdate(b *advise.Brief) string {
	if b == nil || b.Model == "" {
		return ""
	}
	l := ladderLine(b)
	if l == "" {
		return ""
	}
	return "ModelPlan: the " + map[bool]string{true: "session", false: "thread"}[b.Harness == "claude-code"] + " is now on " + b.Model + ". " + l + " The task-start brief's rules still apply."
}

func ladderLine(b *advise.Brief) string {
	switch {
	case len(b.Ladder) == 0:
		return ""
	case b.EffortKnown:
		return b.Model + " efforts against the current one: " + steps(b.Ladder, "current") + "."
	}
	return b.Model + " efforts against its ★: " + steps(b.Ladder, "★") + "."
}

// minus is a - b in minutes for a countdown; nil when either is unknown.
func minus(a, b *int) *int {
	if a == nil || b == nil {
		return nil
	}
	d := max(*a-*b, 0)
	return &d
}
