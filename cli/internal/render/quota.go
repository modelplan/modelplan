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

// QuotaNotice is the one factual line a thread gets (D889). The 5-hour window says when it runs
// out at the recent rate, or that it is used up; the weekly window states what is used, the days
// begun against the even share, and when it runs out at the recent or cycle-average pace. No advice, no
// step, no bare percentage left.
//
//	5-hour quota: at the current pace it runs out in about 50 minutes, 2 hours 20 minutes before the reset (resets in 3 hours 10 minutes).
//	Weekly quota: 32% used, day 1 of 7 begun (even share 14%); at the average pace so far it runs out in about 2 days 3 hours (resets in 6 days 5 hours).
//	Weekly quota is used up; it resets in 8 hours.
func (s Style) QuotaNotice(n advise.QuotaNotice) string {
	if n.Kind == "fast" || n.Kind == "near" {
		return s.weeklyNotice(n)
	}
	if s.T == EN {
		label := map[string]string{"five_hour": "5-hour quota", "weekly": "Weekly quota"}[n.Window]
		if n.Kind == "out" || n.RunsOutIn == nil || *n.RunsOutIn >= n.ResetsIn {
			return fmt.Sprintf("%s is used up; it resets in %s.", label, s.noticeDur(n.ResetsIn))
		}
		return fmt.Sprintf("%s: at the current pace it runs out in about %s, %s before the reset (resets in %s).", label, s.noticeDur(*n.RunsOutIn), s.noticeDur(n.ResetsIn-*n.RunsOutIn), s.noticeDur(n.ResetsIn))
	}
	label := map[string]string{"five_hour": "5小时额度", "weekly": "每周额度"}[n.Window]
	if n.Kind == "out" || n.RunsOutIn == nil || *n.RunsOutIn >= n.ResetsIn {
		return fmt.Sprintf("%s已用完，%s后重置。", label, s.noticeDur(n.ResetsIn))
	}
	return fmt.Sprintf("%s：按现在的速度，约 %s后用完，比重置早 %s（%s后重置）。", label, s.noticeDur(*n.RunsOutIn), s.noticeDur(n.ResetsIn-*n.RunsOutIn), s.noticeDur(n.ResetsIn))
}

// weeklyNotice states a weekly window's used share against the even share of the days begun.
// The run-out clause is included when the notice forecasts depletion before reset.
func (s Style) weeklyNotice(n advise.QuotaNotice) string {
	runs := n.RunsOutIn != nil && *n.RunsOutIn < n.ResetsIn
	if s.T == EN {
		head := fmt.Sprintf("Weekly quota: %.0f%% used, day %d of %d begun (even share %.0f%%)", math.Round(n.Used), n.DaysBegun, n.DaysTotal, math.Round(n.EvenShare))
		if runs {
			return fmt.Sprintf("%s; %s it runs out in about %s (resets in %s).", head, s.weeklyPaceLabel(n.RecentPace), s.noticeDur(*n.RunsOutIn), s.noticeDur(n.ResetsIn))
		}
		return fmt.Sprintf("%s; resets in %s.", head, s.noticeDur(n.ResetsIn))
	}
	head := fmt.Sprintf("每周额度：已用 %.0f%%，已进入第 %d 天（共 %d 天，均匀份额 %.0f%%）", math.Round(n.Used), n.DaysBegun, n.DaysTotal, math.Round(n.EvenShare))
	if runs {
		return fmt.Sprintf("%s；%s，约 %s后用完（%s后重置）。", head, s.weeklyPaceLabel(n.RecentPace), s.noticeDur(*n.RunsOutIn), s.noticeDur(n.ResetsIn))
	}
	return fmt.Sprintf("%s；%s后重置。", head, s.noticeDur(n.ResetsIn))
}

// PromptNotices are the lines a prompt's notices become. A notice whose window this session used
// the most of keeps its full line and says so on a second one; all notices about windows another
// session used the most of share one line. With the use per session unknown the notice is
// QuotaNotice as it is. No session is named by title, path or id, only by its first recorded turn.
func (s Style) PromptNotices(ns []advise.QuotaNotice) []string {
	var lines, other []string
	for _, n := range ns {
		line := s.QuotaNotice(n)
		switch n.Most {
		case advise.MostThis:
			lines = append(lines, line+"\n"+s.mostThis())
		case advise.MostOther:
			other = append(other, line+s.mostOther(n.MostFirstAt))
		default:
			lines = append(lines, line)
		}
	}
	if len(other) > 0 {
		sep := ""
		if s.T == EN {
			sep = " "
		}
		lines = append(lines, strings.Join(other, sep))
	}
	return lines
}

func (s Style) mostThis() string {
	if s.T == EN {
		return "Of the sessions recorded on this computer, this one used the most tokens since the window began (subagents not counted)."
	}
	return "在本机记录的会话中，本会话自该窗口开始以来用的 token 最多（不含子代理）。"
}

func (s Style) mostOther(first time.Time) string {
	at := ""
	if !first.IsZero() {
		at = first.Local().Format("2006-01-02 15:04")
	}
	if s.T == EN {
		if at != "" {
			at = ", first recorded " + at + ","
		}
		return " Another session on this computer" + at + " used the most tokens since the window began (subagents not counted)."
	}
	if at != "" {
		at = "（首次记录于 " + at + "）"
	}
	return "自该窗口开始以来，本机用 token 最多的是另一个会话" + at + "，不含子代理。"
}

func (s Style) weeklyPaceLabel(recent bool) string {
	if s.T == EN {
		if recent {
			return "at the recent pace"
		}
		return "at the average pace so far"
	}
	if recent {
		return "按近期速度"
	}
	return "按目前的平均速度"
}

// paceKey describes a cycle's average pace in the pulled view. A recent
// burst still has its own countdown, even when it made the engine pace tight.
func paceKey(x quota.Window) string {
	if x.Pace != "on_track" && (x.Pace != "tight" || x.ResetsAt == nil || x.RunsOutInMinutes == nil) {
		return x.Pace
	}
	switch lasts, known := x.LastsToReset(); {
	case !known:
		return "on_track_unclear"
	case !lasts:
		if x.Pace == "tight" {
			return "tight"
		}
		return "on_track_over"
	}
	return "on_track"
}

// headroomKey uses the same average-pace verdict as the deciding window.
func headroomKey(a quota.Account) string {
	enginePace := map[string]string{"normal": "on_track", "conserve": "tight"}[a.Headroom]
	if enginePace == "" {
		return a.Headroom
	}
	for i := range a.Windows {
		x := &a.Windows[i]
		if x.Kind == a.Deciding && a.InPool(x) && x.Pace == enginePace {
			switch paceKey(*x) {
			case "on_track":
				return "normal"
			case "on_track_unclear":
				return "normal_unclear"
			case "on_track_over":
				return "normal_over"
			}
			break
		}
	}
	return a.Headroom
}

// noticeDur is a countdown for a sentence: "41 分", "3 小时", "2 天 4 小时" (English: 41 minutes,
// 3 hours, 2 days 4 hours).
func (s Style) noticeDur(min int) string {
	if s.T == EN {
		unit := func(n int, one string) string {
			if n == 1 {
				return fmt.Sprintf("%d %s", n, one)
			}
			return fmt.Sprintf("%d %ss", n, one)
		}
		switch {
		case min < 60:
			return unit(min, "minute")
		case min < 48*60:
			if min%60 == 0 {
				return unit(min/60, "hour")
			}
			return unit(min/60, "hour") + " " + unit(min%60, "minute")
		}
		d, h := min/1440, (min%1440)/60
		if h > 0 {
			return unit(d, "day") + " " + unit(h, "hour")
		}
		return unit(d, "day")
	}
	switch {
	case min < 60:
		return fmt.Sprintf("%d 分", min)
	case min < 48*60:
		if min%60 == 0 {
			return fmt.Sprintf("%d 小时", min/60)
		}
		return fmt.Sprintf("%d 小时 %d 分", min/60, min%60)
	}
	d, h := min/1440, (min%1440)/60
	if h > 0 {
		return fmt.Sprintf("%d 天 %d 小时", d, h)
	}
	return fmt.Sprintf("%d 天", d)
}

// SpendNotice is the line when the main thread spawns subagents while a window will not last
// to its reset: the same facts as the prompt's notice, nothing added.
func (s Style) SpendNotice(ns []advise.QuotaNotice) string {
	lines := make([]string, 0, len(ns))
	for _, n := range ns {
		lines = append(lines, s.QuotaNotice(n))
	}
	return strings.Join(lines, " ")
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
	OneTime, Expires                                          string // a grant that never refills, and when it lapses
	RunsOut, RunsOutShort                                     string // at the recent rate: used up in …
	Left, WeekNarrow, RunsOutNarrow                           string // status line: "剩65%", the narrow week label, "≈35分"
	Requests, Over                                            string
	Credits, Unlimited, ReadAgo, OnCredits                    string // usage credits: "点数 73,172", "不限量", "3分前读取"
}

var quotaZH = quotaText{
	RecentThread: "最近本机会话，不一定是当前对话",
	Requests:     "请求",
	Over:         "超出",
	Title:        "额度", Observed: "观测于", Stale: "读数较旧", Reset: "重置", Remaining: "剩", Projected: "按目前的平均速度重置时用到", None: "没有可读的本机额度。",
	StaleCodex:        "（modelplan quota --refresh-account 可刷新）",
	RefreshTooSoon:    "Codex 读数刚问过，%s后才能再问；上面是已有读数。",
	RefreshFailed:     "Codex 读数没有刷新%s；上面是已有读数。",
	RefreshNotAllowed: "没有授权读取 Codex 账号，读数没有刷新。",
	ReadersOff:        "读取已关闭：MODELPLAN_READERS 设为 off，或授权记录无法读取。",
	ConsentNewer:      "授权记录由更新版本的 ModelPlan 写入，这个 CLI 读不了，所以没有读取额度。请更新插件或 CLI。",
	Kinds:             map[string]string{"five_hour": "5小时", "weekly": "每周", "monthly": "每月", "spend": "限额", "full": "完整", "unknown": "窗口"},
	Source:            map[string]string{"claude-code": "Claude Code", "codex": "Codex", "user": "手填"},
	Headroom:          map[string]string{"spend": "额度有余量：按现在的速度重置前用不完，可以升档或换更强的模型，直到用量追上时间", "normal": "额度正常：按 ★ 推荐档用，不必节省", "conserve": "额度偏紧：保持 ★ 或降一档", "exhausted": "额度已用完：等重置或换用其他套餐", "unknown": "额度未知", "normal_unclear": "额度速度未明：窗口刚开始，还无法判断能否撑到重置", "normal_over": "按目前的平均速度，额度可能撑不到重置"},
	Pace:              map[string]string{"surplus": "有余量", "on_track": "正常", "on_track_unclear": "速度未明", "on_track_over": "可能撑不到重置", "tight": "偏紧", "exhausted": "用完", "full": "已满 · 可超额", "reset_passed": "已过重置，等待读数", "unknown": "—"},
	Day:               "天", Hour: "时", Min: "分",
	OneTime: "一次性", Expires: "%s后到期",
	RunsOut: "按最近的用量约 %s后用完", RunsOutShort: "≈%s用完",
	Left: "剩%s", WeekNarrow: "周", RunsOutNarrow: "≈%s",
	Credits: "点数", Unlimited: "不限量", ReadAgo: "%s前读取", OnCredits: "额度已用完：继续用会扣点数",
}

var quotaEN = quotaText{
	RecentThread: "latest local thread, may not be this one",
	Requests:     "requests",
	Over:         "over",
	Title:        "Quota", Observed: "observed", Stale: "old reading", Reset: "resets", Remaining: "left", Projected: "at the average pace so far, used by reset", None: "No local quota readings.",
	StaleCodex:        "(modelplan quota --refresh-account refreshes it)",
	RefreshTooSoon:    "Codex was asked moments ago; it can be asked again in %s. Figures above are the existing reading.",
	RefreshFailed:     "The Codex reading was not refreshed%s. Figures above are the existing reading.",
	RefreshNotAllowed: "Reading the Codex account is not allowed, so nothing was refreshed.",
	ReadersOff:        "Reading is off: MODELPLAN_READERS is off, or the consent record cannot be read.",
	ConsentNewer:      "A newer ModelPlan wrote the consent record and this CLI cannot read it, so no quota was read. Update the plugin or the CLI.",
	Kinds:             map[string]string{"five_hour": "5h", "weekly": "week", "monthly": "month", "spend": "spend", "full": "full", "unknown": "window"},
	Source:            map[string]string{"claude-code": "Claude Code", "codex": "Codex", "user": "manual"},
	Headroom:          map[string]string{"spend": "Room to spare: at this pace it resets unused; step up the effort or use the stronger model until usage catches up", "normal": "On pace: use the ★ effort, no need to save", "conserve": "Tight: stay at ★ or step down", "exhausted": "Exhausted: wait for the reset or use another plan", "unknown": "Quota unknown", "normal_unclear": "Pace unclear: too early in the window to tell whether it lasts to the reset", "normal_over": "At the average pace so far the window may not last to the reset"},
	Pace:              map[string]string{"surplus": "surplus", "on_track": "on track", "on_track_unclear": "pace unclear", "on_track_over": "may not last", "tight": "tight", "exhausted": "exhausted", "full": "full · overage allowed", "reset_passed": "reset passed; awaiting reading", "unknown": "—"},
	Day:               "d", Hour: "h", Min: "m",
	OneTime: "one-time", Expires: "expires in %s",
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
			if h.IsFast() {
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
				used = fmt.Sprintf("%.0f%%", math.Round(*x.UsedPercent))
				frac = *x.UsedPercent / 100
			}
			if remaining := x.RemainingForDisplay(); remaining != nil {
				left = fmt.Sprintf("%s %.0f%%", q.Remaining, math.Round(*remaining))
			}
			if x.ResetsInMinutes != nil {
				reset = fmt.Sprintf("↻ %s", q.Dur(*x.ResetsInMinutes))
			}
			if x.ExpiresInMinutes != nil {
				reset = fmt.Sprintf(q.Expires, q.Dur(*x.ExpiresInMinutes))
			}
			kind := q.windowKind(x)
			creditAmount := x.Kind == "monthly" && x.Limit == "credits" && x.UsedUSD != nil && x.LimitUSD == nil && x.UsedPercent == nil
			if creditAmount {
				kind += " " + q.Credits
			} else if member, ok := rows.PoolMember(x.Limit, x.ScopeName); ok {
				kind += " " + member
			} else if x.Limit != "" {
				kind += " " + LimitName(a.SafeLimit(x.Limit))
			}
			var line string
			if creditAmount || x.Kind == "spend" && x.UsedUSD != nil && x.LimitUSD == nil && x.UsedPercent == nil {
				amount := fmt.Sprintf("$%.2f", *x.UsedUSD)
				if creditAmount {
					amount = strconv.FormatFloat(*x.UsedUSD, 'f', -1, 64)
				}
				line = fmt.Sprintf("  %s %s", kind, s.c(hi, amount))
			} else {
				pace := paceKey(x)
				line = fmt.Sprintf("  %s %s %s  %s  %s  %s", pad(kind, 8), s.c(s.paceColour(pace), bar(frac, 10)), s.c(hi, pad(used, 5)), s.c(dim, pad(left, 9)), s.c(tcyan, pad(reset, 10)), s.c(s.paceColour(pace), q.Pace[pace]))
			}
			if x.Stale && !a.Stale {
				line += " " + s.c(warn, q.Stale)
			}
			if x.ProjectedPercent != nil && x.Pace != "surplus" {
				line += s.c(dim, fmt.Sprintf(" · %s %.0f%%", q.Projected, math.Round(*x.ProjectedPercent)))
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
			label := q.Credits + " "
			if c.Unit == "money" {
				label = ""
				if c.Balance != nil {
					bal = rows.Money(rows.Credits{Balance: c.Balance, Currency: c.Currency}, false)
				}
			} else if c.Balance != nil {
				bal = Thousands(*c.Balance)
			}
			line := fmt.Sprintf("  %s %s%s", s.c(gold, "◇"), label, s.c(hi, bal))
			if c.AgeMinutes != nil && *c.AgeMinutes >= int(quota.CreditsFresh/time.Minute) {
				line += s.c(dim, " · "+fmt.Sprintf(q.ReadAgo, q.Dur(*c.AgeMinutes)))
			}
			fmt.Fprintln(w, line)
		}
		headroom := headroomKey(a)
		verdict := q.Headroom[headroom]
		if a.Headroom == "exhausted" && a.Credits != nil {
			verdict = q.OnCredits
		}
		if a.Pool != "" {
			verdict = LimitName(a.SafeLimit(a.Pool)) + " · " + verdict // the allowance the verdict is about
		}
		fmt.Fprintf(w, "  %s %s\n", s.c(dim, "→"), s.c(s.paceColour(map[string]string{"spend": "surplus", "conserve": "tight", "exhausted": "exhausted"}[headroom]), verdict))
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

// windowKind names the window's period; a one-time grant has none, whatever kind it is stored under.
func (q quotaText) windowKind(x quota.Window) string {
	if x.OneTime() {
		return q.OneTime
	}
	return q.Kinds[x.Kind]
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
		if remaining := x.RemainingForDisplay(); remaining != nil {
			left = *remaining
		}
		fresh := !a.Stale && !x.Stale
		forecast := x.RunOutForecast()
		beforeReset := forecast != nil && forecast.RunsOutAt != nil
		tone := quotaColour(left, fresh, beforeReset, s.QuotaRed, s.QuotaYellow)
		if x.Pace == "full" { // D507: may run over, so 0% left is not an alarm
			tone = okc
		}
		pct := fmt.Sprintf("%.0f%%", math.Round(left))
		reset := ""
		if x.ResetsInMinutes != nil && (x.Kind == "five_hour" || *x.ResetsInMinutes < 24*60) {
			reset = "↻" + q.Dur(*x.ResetsInMinutes)
		}
		if x.ExpiresInMinutes != nil && *x.ExpiresInMinutes < 24*60 {
			reset = " " + fmt.Sprintf(q.Expires, q.Dur(*x.ExpiresInMinutes))
		}
		var p string
		switch {
		case s.Narrow && x.Kind == "five_hour":
			p = s.leftBar(left, 6, tone) + " " + s.c(tone, pct) + s.c(dim, reset)
		case s.Narrow:
			kind := q.windowKind(x)
			if x.Kind == "weekly" {
				kind = q.WeekNarrow
			}
			p = s.c(dim, kind) + s.c(tone, pct) + s.c(dim, reset)
		default:
			p = q.windowKind(x) + " " + s.leftBar(left, 10, tone) + " " + s.c(tone, fmt.Sprintf(q.Left, pct))
			if reset != "" {
				p += s.c(dim, " "+strings.TrimSpace(reset))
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
