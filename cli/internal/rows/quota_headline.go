// SPDX-License-Identifier: MIT
package rows

import (
	"cmp"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// The headline of a card with no window of the plan to name (#3206): one quota per model, or pools. It is chosen and
// written here alone; the widget card, the Deck, the Glance and the native rows draw it. The card adds, as on every
// used-up quota, when this one is back.

// headlineNameRunes is the longest name the headline writes whole.
const headlineNameRunes = 16

// namedPlanWindow: the plan's own five hours, week or month. A card that shows one speaks of it.
func namedPlanWindow(w Window) bool {
	if !PlanWide(w) {
		return false
	}
	switch w.Role {
	case RoleSession:
		return w.LimitKey == "main" || w.LimitKey == "five_hour"
	case RoleWeekly:
		return w.LimitKey == "main" || w.LimitKey == "weekly"
	case RoleMonthly:
		return w.LimitKey == "main" || w.LimitKey == "monthly"
	}
	return false
}

// quotaHeadline speaks of the shown window with the least share left; of equal ones the first in the order of the rows.
// An overage and a one-time grant stop nobody, so they speak only when nothing else is shown. ZCode's MCP count never
// speaks (#3278): it is a detail that says nothing about the plan, so the ordinary availability notice stands.
func quotaHeadline(windows []judged, current bool, at time.Time) *QuotaHeadline {
	after := func(w *judged) int {
		if w.Full || w.OneTime {
			return 1
		}
		return 0
	}
	var least *judged
	for i := range windows {
		w := &windows[i]
		if !w.shown || w.Role == RoleMonthly && w.LimitKey == "mcp" {
			continue
		}
		if namedPlanWindow(w.Window) {
			return nil
		}
		if least == nil || cmp.Or(after(w)-after(least), cmp.Compare(*w.RemainingPercent, *least.RemainingPercent)) < 0 {
			least = w
		}
	}
	if least == nil {
		return nil
	}
	name := Text{EN: cutMiddle(least.Label.EN), ZH: cutMiddle(least.Label.ZH)}
	left := strconv.Itoa(int(math.Floor(*least.RemainingPercent + 0.5)))
	var text Text
	switch {
	case least.state == QuotaStateStale || least.state == QuotaStateFailed:
		text = Text{EN: name.EN + " was " + left + "%", ZH: name.ZH + "上次剩 " + left + "%"}
	// An overage with nothing left is never used_up as a state (D507), but what the plan included is used up.
	case least.state == QuotaStateUsedUp || least.Full && *least.RemainingPercent <= 0:
		text = Text{EN: name.EN + " used up", ZH: name.ZH + "已用完"}
	case least.state == QuotaStateRunsOut:
		gap := EarlyGap(least.ResetsAt.Sub(*least.Forecast.RunsOutAt))
		text = Text{EN: "! " + name.EN + " out ~" + gap.EN + " early", ZH: "! " + name.ZH + "预计早用完约 " + gap.ZH}
	case current && lastsToReset(least.Window, at):
		text = Text{EN: name.EN + " lasts to its reset", ZH: name.ZH + "够用到下次重置"}
	default:
		text = Text{EN: name.EN + " " + left + "% left", ZH: name.ZH + "剩 " + left + "%"}
	}
	return &QuotaHeadline{WindowID: least.ID, State: least.state, Text: text}
}

// HeadlineOf is the headline over these shown windows of the account alone, for a surface that may not list every one.
func HeadlineOf(a Account, shown []QuotaWindowDisplay, at time.Time) *QuotaHeadline {
	windows := make([]judged, 0, len(shown))
	for _, w := range a.Windows {
		for _, d := range shown {
			if d.ID == w.ID && w.RemainingPercent != nil {
				windows = append(windows, judged{Window: w, shown: true, state: d.State})
			}
		}
	}
	return quotaHeadline(windows, a.ValueState == ValueStateCurrent, at)
}

// lastsToReset: the forecast judged the pace safe up to a reset that is ahead. No judgement is no evidence.
func lastsToReset(w Window, at time.Time) bool {
	f := w.Forecast
	return f != nil && f.RunsOutAt == nil && (f.Pace == "on_track" || f.Pace == "surplus" || f.Pace == "full") &&
		validTime(w.ResetsAt) && w.ResetsAt.After(at)
}

// EarlyGap is how far before its reset a window runs out, in the largest whole unit.
func EarlyGap(gap time.Duration) Text {
	minutes := max(1, int(math.Round(gap.Minutes())))
	hours := int(math.Round(gap.Hours()))
	switch {
	case minutes < 60:
		n := strconv.Itoa(minutes)
		return Text{EN: n + " min", ZH: n + " 分钟"}
	case hours < 24:
		n := strconv.Itoa(hours)
		return Text{EN: n + " h", ZH: n + " 小时"}
	}
	days := int(math.Round(gap.Hours() / 24))
	unit := " days"
	if days == 1 {
		unit = " day"
	}
	return Text{EN: strconv.Itoa(days) + unit, ZH: strconv.Itoa(days) + " 天"}
}

// cutMiddle shortens a long name as a model key does: the middle goes and a trailing version stays.
func cutMiddle(name string) string {
	runes := []rune(name)
	if len(runes) <= headlineNameRunes {
		return name
	}
	tail := string(runes[len(runes)-5:])
	if i := strings.LastIndexByte(name, ' '); i > 0 {
		if version := name[i:]; len([]rune(version)) <= 8 && strings.ContainsFunc(version, unicode.IsDigit) {
			tail = version
		}
	}
	head := string(runes[:headlineNameRunes-1-len([]rune(tail))])
	return strings.TrimRight(head, " ") + "…" + tail
}
