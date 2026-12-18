// SPDX-License-Identifier: MIT
package surfaces

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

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

// minutesLeft is the whole minutes a countdown shows, rounded up. From a day on only the hour is shown, so the instant of
// the next change is further away.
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
	return wordf("%s后", "in %s", b.span(to))
}

func (b *builder) back(to *time.Time) rows.Text {
	if to == nil || !to.After(b.in.Now) {
		return unknownTime
	}
	return wordf("%s后恢复", "back in %s", b.span(to))
}

// compact is the widget's return time: always rounded up, never earlier than true (D26 8). Minutes below an hour, whole
// hours to 100, then days with one decimal: 140 h is 5.9 days.
func (b *builder) compact(to *time.Time) (value, unit rows.Text) {
	if to == nil || !to.After(b.in.Now) {
		return same("—"), rows.Text{}
	}
	const tenth = 144 * time.Minute // a tenth of a day
	left := to.Sub(b.in.Now)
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
	if w.DurationSeconds == nil || *w.DurationSeconds <= 0 {
		return w.Label, w.Label
	}
	hours := int(math.Round(float64(*w.DurationSeconds) / 3600))
	days := int(math.Round(float64(*w.DurationSeconds) / 86_400))
	switch {
	case hours < 48:
		return text(fmt.Sprintf("%d时", hours), fmt.Sprintf("%dh", hours)), text(fmt.Sprintf("%d时", hours), fmt.Sprintf("%d-hour", hours))
	case days == 7:
		return text("周", "7d"), text("周", "weekly")
	}
	return text(fmt.Sprintf("%d天", days), fmt.Sprintf("%dd", days)), text(fmt.Sprintf("%d天", days), fmt.Sprintf("%d-day", days))
}

func widgetWindowCaption(w rows.Window, used bool) rows.Text {
	short, _ := windowWords(w)
	if short == text("周", "7d") {
		short.EN = "wk"
	}
	if used {
		return wordf("%s已用", "%s used", short)
	}
	return wordf("%s余", "%s", short)
}

// clock is a past instant in the user's zone: 09:20, 昨天 09:20 / yesterday 09:20, 3 天前 09:20 / 3d ago 09:20.
func (b *builder) clock(at time.Time) rows.Text {
	day := func(t time.Time) time.Time {
		y, m, d := t.In(b.in.Zone).Date()
		return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	}
	y, mo, d := b.in.Now.In(b.in.Zone).Date()
	b.wake(time.Date(y, mo, d+1, 0, 0, 0, 0, b.in.Zone))
	hhmm := same(at.In(b.in.Zone).Format("15:04"))
	switch days := int(day(b.in.Now).Sub(day(at)).Hours() / 24); {
	case days <= 0:
		return hhmm
	case days == 1:
		return plus(text("昨天 ", "yesterday "), hhmm)
	default:
		return plus(text(fmt.Sprintf("%d 天前 ", days), fmt.Sprintf("%dd ago ", days)), hhmm)
	}
}

// readAt says how old a reading is: short for the plan line, long for VoiceOver.
func (b *builder) readAt(m member) (short, long rows.Text) {
	at := m.account.ObservedAt
	if at == nil || at.After(b.in.Now) {
		if m.State == rows.QuotaStateFailed {
			return text("读不到", "failed"), text("读不到", "can't read")
		}
		return text("读取时间未知", "read time unknown"), text("读取时间未知", "read time unknown")
	}
	if m.State == rows.QuotaStateFailed {
		when := b.clock(*at)
		return wordf("读不到 · %s", "failed %s", when), wordf("读不到，上次成功 %s", "can't read, last read %s", when)
	}
	if age := b.in.Now.Sub(*at); age < time.Hour {
		minutes := int(age / time.Minute)
		b.wake(at.Add(time.Duration(minutes+1) * time.Minute))
		n := same(strconv.Itoa(max(1, minutes)))
		return wordf("%s 分钟前", "%sm ago", n), wordf("%s 分钟前读到", "read %s min ago", n)
	}
	when := b.clock(*at)
	return wordf("上次 %s", "last %s", when), wordf("上次成功 %s", "last read %s", when)
}

// money is a wallet balance; short is at most five characters for a widget tile and never more than there is.
func money(c rows.Credits, short bool) string {
	sign, ok := map[string]string{"USD": "$", "CNY": "¥", "": ""}[c.Currency]
	if !ok {
		sign = c.Currency + " "
	}
	v := *c.Balance
	switch {
	case !short:
		return sign + strconv.FormatFloat(v, 'f', 2, 64)
	case v < 100:
		return sign + strconv.FormatFloat(math.Floor(v*10)/10, 'f', 1, 64)
	case v < 1000:
		return sign + strconv.FormatFloat(math.Floor(v), 'f', 0, 64)
	}
	return sign + strconv.FormatFloat(math.Floor(v/1000), 'f', 0, 64) + "k"
}

func joinNames(members []member, zh, en string) rows.Text {
	var inZH, inEN []string
	for _, m := range members {
		inZH, inEN = append(inZH, m.name.ZH), append(inEN, m.name.EN)
	}
	return text(strings.Join(inZH, zh), strings.Join(inEN, en))
}
