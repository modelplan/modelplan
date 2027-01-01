// SPDX-License-Identifier: MIT
package surfaces

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/catalogue"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Format each language with the corresponding values, including translated window names.
func message(m catalogue.Message) rows.Text {
	return localized(m, m)
}

func phrase(makeMessage func(string) catalogue.Message, value rows.Text) rows.Text {
	return localized(makeMessage(value.ZH), makeMessage(value.EN))
}

func sentence(makeMessage func(string, string) catalogue.Message, a, b rows.Text) rows.Text {
	return localized(makeMessage(a.ZH, b.ZH), makeMessage(a.EN, b.EN))
}

func localized(zh, en catalogue.Message) rows.Text {
	chinese, _ := zh.Text("zh-CN")
	english, _ := en.Text("en")
	return text(chinese, english)
}

func text(zh, en string) rows.Text { return rows.Text{EN: en, ZH: zh} }
func same(s string) rows.Text      { return rows.Text{EN: s, ZH: s} }

// wordf fills both languages of a pattern. Every argument is a Text; %s takes its own language.
func wordf(zh, en string, args ...rows.Text) rows.Text {
	inZH, inEN := make([]any, len(args)), make([]any, len(args))
	for i, a := range args {
		inZH[i], inEN[i] = a.ZH, a.EN
	}
	return text(fmt.Sprintf(zh, inZH...), fmt.Sprintf(en, inEN...))
}

func plus(parts ...rows.Text) rows.Text {
	out := rows.Text{}
	for _, p := range parts {
		out.ZH, out.EN = out.ZH+p.ZH, out.EN+p.EN
	}
	return out
}

var unknownTime = text("时间未知", "time unknown")

// unknownReturn stands under "used up", where the word "time" is already said by the column (#3050).
var unknownReturn = text("恢复时间未知", "unknown")

// usedBack is the small text of a used-up quota.
func (b *builder) usedBack(to *time.Time) rows.Text {
	if to == nil || !to.After(b.in.Now) {
		return unknownReturn
	}
	return b.back(to)
}

var weekdaysZH = []string{"日", "一", "二", "三", "四", "五", "六"}

// daysSince counts the calendar days from at to today in the user's zone, negative while at is ahead. What is written
// with it changes at the next midnight.
func (b *builder) daysSince(at time.Time) int {
	day := func(t time.Time) time.Time {
		y, m, d := t.In(b.in.Zone).Date()
		return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	}
	y, m, d := b.in.Now.In(b.in.Zone).Date()
	b.wake(time.Date(y, m, d+1, 0, 0, 0, 0, b.in.Zone))
	return int(day(b.in.Now).Sub(day(at)).Hours() / 24)
}

// when is an instant ahead in the user's zone, as the web page writes it: today the time alone, within six days its
// weekday (五 15:30 / Fri 15:30), further out the date. A forecast is rounded down to the quarter hour (D759).
func (b *builder) when(at time.Time, forecast bool) rows.Text {
	if forecast {
		at = at.Truncate(15 * time.Minute)
	}
	local := at.In(b.in.Zone)
	hhmm := local.Format("15:04")
	switch days := -b.daysSince(at); {
	case days == 0:
		return same(hhmm)
	case days >= -6 && days <= 6:
		return text(weekdaysZH[local.Weekday()]+" "+hhmm, local.Format("Mon")+" "+hhmm)
	}
	return text(local.Format("1月2日 ")+hhmm, local.Format("Jan 2 ")+hhmm)
}

// minutesLeft is the whole minutes a countdown shows, rounded up. From a day on only the hour is shown, so the instant of
// the next change is further away.
func (b *builder) glanceTime(at time.Time, forecast bool) rows.Text {
	when := b.when(at, forecast)
	if days := -b.daysSince(at); days > 0 && days <= 6 {
		when.ZH = "周" + when.ZH
	}
	return when
}

func (b *builder) minutesLeft(to time.Time) int {
	minutes := int(math.Ceil(to.Sub(b.in.Now).Minutes()))
	next := minutes - 1
	if minutes >= 1440 {
		minutes = minutes / 60 * 60
		next = minutes - 1
	}
	b.wake(to.Add(-time.Duration(next) * time.Minute))
	return minutes
}

// span is the Deck's duration: 1天2时 / 1d 2h, 2时11分 / 2h 11m, 5分 / 5m. An unknown time is never "0".
func (b *builder) span(to *time.Time) rows.Text {
	if to == nil || !to.After(b.in.Now) {
		return unknownTime
	}
	minutes := b.minutesLeft(*to)
	write := func(d, h, m, gap string) string {
		parts := []string{}
		add := func(n int, unit string) {
			if n > 0 {
				parts = append(parts, strconv.Itoa(n)+unit)
			}
		}
		add(minutes/1440, d)
		add(minutes/60%24, h)
		add(minutes%60, m)
		return strings.Join(parts, gap)
	}
	return text(write("天", "时", "分", ""), write("d", "h", "m", " "))
}

// after, back: "X后" / "in X", "X后恢复" / "back in X". An unknown time is said alone and is no return.
func (b *builder) after(to *time.Time) rows.Text {
	if to == nil || !to.After(b.in.Now) {
		return unknownTime
	}
	return phrase(catalogue.HoverResetIn, b.span(to))
}

func (b *builder) back(to *time.Time) rows.Text {
	if to == nil || !to.After(b.in.Now) {
		return unknownTime
	}
	return phrase(catalogue.TimeBack, b.span(to))
}

// expires is the end of a one-time grant: "X后到期" / "expires in X". It never says that anything comes back.
func (b *builder) expires(to *time.Time) rows.Text {
	if to == nil || !to.After(b.in.Now) {
		return unknownTime
	}
	return phrase(catalogue.HoverReserveExpiry, b.span(to))
}

// compact is the widget's return time: always rounded up, never earlier than true (D26 8). Minutes below an hour, whole
// hours to 100, then days with one decimal: 140 h is 5.9 days.
func (b *builder) compact(to *time.Time) (value, unit rows.Text) {
	from := b.in.Now
	if to == nil || !to.After(from) {
		return same("—"), rows.Text{}
	}
	const tenth = 144 * time.Minute // a tenth of a day
	left := to.Sub(from)
	steps := func(step time.Duration) int { return int((left + step - 1) / step) }
	switch {
	case left <= 59*time.Minute:
		n := steps(time.Minute)
		b.wake(to.Add(-time.Duration(n-1) * time.Minute))
		return same(strconv.Itoa(n)), text("分", "m")
	case left <= 100*time.Hour:
		n := steps(time.Hour)
		b.wake(to.Add(-max(time.Duration(n-1)*time.Hour, 59*time.Minute)))
		return same(strconv.Itoa(n)), text("时", "h")
	default:
		n := steps(tenth)
		b.wake(to.Add(-max(time.Duration(n-1)*tenth, 100*time.Hour)))
		return same(strings.TrimSuffix(fmt.Sprintf("%d.%d", n/10, n%10), ".0")), text("天", "d")
	}
}

// windowWords name a window: short for the column (周 / 7d), long inside a sentence (周 / weekly).
func windowWords(w rows.Window) (short, long rows.Text) {
	if monthlyQuota(w) {
		return text("月", "mo"), text("月", "monthly")
	}
	if w.DurationSeconds == nil || *w.DurationSeconds <= 0 {
		return w.Label, w.Label
	}
	hours := int(math.Round(float64(*w.DurationSeconds) / 3600))
	days := int(math.Round(float64(*w.DurationSeconds) / 86_400))
	switch {
	case hours < 48:
		n := strconv.Itoa(hours)
		return message(catalogue.TimeHours(n)), message(catalogue.TimeHourPeriod(n))
	case days == 7:
		return text("周", "7d"), text("周", "weekly")
	}
	n := strconv.Itoa(days)
	return message(catalogue.TimeDays(n)), message(catalogue.TimeDayPeriod(n))
}

// quotaNamed matches a Chinese window name that needs no 额度 after it.
var quotaNamed = regexp.MustCompile(`额度( \d+)?$| \d+$`)

// forecastQuota is the quota a run-out sentence names: in Chinese a week reads 每周额度 and never 周额 (#3192).
func forecastQuota(window rows.Text) rows.Text {
	zh := window.ZH
	if zh == "周" {
		zh = "每周"
	}
	if zh = strings.TrimSuffix(zh, "额"); !quotaNamed.MatchString(zh) {
		zh += "额度"
	}
	if quotaNamed.MatchString(zh) && zh[len(zh)-1] >= '0' && zh[len(zh)-1] <= '9' {
		zh += " "
	}
	return text(zh, window.EN)
}

// words are windowWords inside this subscription: two monthly quotas (Kiro) keep the names that tell them apart.
func (m member) words(w rows.Window) (short, long rows.Text) {
	short, long = windowWords(w)
	months := 0
	for _, other := range m.account.Windows {
		if monthlyQuota(other) && rows.PlanWide(other) {
			months++
		}
	}
	if monthlyQuota(w) && months > 1 {
		long = w.Label
	}
	return short, long
}

// joined writes the parts that say something with gap between them.
func joined(gap string, parts ...rows.Text) rows.Text {
	out := rows.Text{}
	for _, part := range parts {
		if part == (rows.Text{}) {
			continue
		}
		if out != (rows.Text{}) {
			out = plus(out, same(gap))
		}
		out = plus(out, part)
	}
	return out
}

// widgetWords name a window on a widget tile: the Glance's names, but a week is "wk" and a month "mo" in English.
func widgetWords(w rows.Window) rows.Text {
	short, _ := windowWords(w)
	if w.DurationSeconds != nil && *w.DurationSeconds > 0 {
		days := int(math.Round(float64(*w.DurationSeconds) / 86_400))
		switch {
		case days == 7:
			short.EN = "wk"
		case days >= 28 && days <= 31:
			short.EN = "mo"
		}
	}
	return short
}

// whole is the widget's size L return time: one whole unit, rounded up so it is never earlier than true. Minutes below
// an hour, hours below a day, then days; 59 min 30 s is 1 hour and 23 h 30 min is 1 day (the carry).
func (b *builder) whole(to time.Time) (value, unit rows.Text) {
	left := to.Sub(b.in.Now)
	steps := func(step time.Duration) int { return int((left + step - 1) / step) }
	switch {
	case left <= 0:
		return rows.Text{}, rows.Text{}
	case steps(time.Minute) < 60:
		n := steps(time.Minute)
		b.wake(to.Add(-time.Duration(n-1) * time.Minute))
		return same(strconv.Itoa(n)), text("分", "m")
	case steps(time.Hour) < 24:
		n := steps(time.Hour)
		b.wake(to.Add(-max(time.Duration(n-1)*time.Hour, 59*time.Minute)))
		return same(strconv.Itoa(n)), text("时", "h")
	}
	n := steps(24 * time.Hour)
	b.wake(to.Add(-max(time.Duration(n-1)*24*time.Hour, 23*time.Hour)))
	return same(strconv.Itoa(n)), text("天", "d")
}

// clock is a past instant in the user's zone: 09:20, 昨天 09:20 / yesterday 09:20, 3 天前 09:20 / 3d ago 09:20.
func (b *builder) clock(at time.Time) rows.Text {
	hhmm := same(at.In(b.in.Zone).Format("15:04"))
	switch days := b.daysSince(at); {
	case days <= 0:
		return hhmm
	case days == 1:
		return phrase(catalogue.TimeYesterdayAt, hhmm)
	default:
		return plus(message(catalogue.TimeDaysAgo(strconv.Itoa(days))), hhmm)
	}
}

// readTime is when the kept reading of a row was read: the account's, or the drawn window's while only that one is kept.
func (m member) readTime() *time.Time {
	if !m.keptAfterFailure() && m.State != rows.QuotaStateFailed && m.windowState == rows.QuotaStateStale {
		return m.window.ObservedAt
	}
	return m.account.ObservedAt
}

// keptAt gives the age label's time and, on a current row, the kept window that supplied it.
func (b *builder) keptAt(m member) (*time.Time, *rows.Window) {
	if m.old() {
		if at := m.readTime(); at != nil && !at.After(b.in.Now) {
			return at, nil
		}
		return nil, nil
	}
	if !m.quotas() {
		return nil, nil
	}
	var oldest *rows.Window
	for _, w := range []*rows.Window{m.short, m.long} {
		if w == nil || w.ObservedAt == nil || w.ObservedAt.After(b.in.Now) || m.display(w).State != rows.QuotaStateStale {
			continue
		}
		if oldest == nil || w.ObservedAt.Before(*oldest.ObservedAt) {
			oldest = w
		}
	}
	if oldest == nil {
		return nil, nil
	}
	return oldest.ObservedAt, oldest
}

// readStamp gives the time alone today, and the date and time on subsequent days.
func (b *builder) readStamp(at time.Time) rows.Text {
	layout := "15:04"
	if b.daysSince(at) > 0 {
		layout = "1/2 15:04"
	}
	return same(at.In(b.in.Zone).Format(layout))
}

// readAt says how old a reading is: short for the plan line, long for VoiceOver.
func (b *builder) readAt(m member) (short, long rows.Text) {
	// #2592: the verdict keeps a reading as old although the last read failed, so it says that the read failed.
	unread := m.keptAfterFailure()
	at := m.readTime()
	if at == nil || at.After(b.in.Now) {
		if m.State == rows.QuotaStateFailed {
			return text("读不到", "failed"), text("读不到", "can't read")
		}
		unknown := message(catalogue.HoverUnknownReadTime())
		return unknown, unknown
	}
	var when rows.Text
	if b.fixedReadTimes {
		when = b.readStamp(*at)
	} else {
		when = b.clock(*at)
	}
	if m.State == rows.QuotaStateFailed || unread {
		return phrase(catalogue.TimeFailedAt, when), phrase(catalogue.TimeFailedRead, when)
	}
	if age := b.in.Now.Sub(*at); !b.fixedReadTimes && age < time.Hour {
		minutes := int(age / time.Minute)
		b.wake(at.Add(time.Duration(minutes+1) * time.Minute))
		n := same(strconv.Itoa(max(1, minutes)))
		return phrase(catalogue.TimeMinutesAgo, n), phrase(catalogue.HoverReadMinutes, n)
	}
	return phrase(catalogue.HoverLastAt, when), phrase(catalogue.TimeLastRead, when)
}

func joinNames(members []member, zh, en string) rows.Text {
	names := []rows.Text{}
	for _, m := range members {
		names = append(names, m.name)
	}
	return joinTexts(names, zh, en)
}

func joinTexts(parts []rows.Text, zh, en string) rows.Text {
	var inZH, inEN []string
	for _, part := range parts {
		inZH, inEN = append(inZH, part.ZH), append(inEN, part.EN)
	}
	return text(strings.Join(inZH, zh), strings.Join(inEN, en))
}
