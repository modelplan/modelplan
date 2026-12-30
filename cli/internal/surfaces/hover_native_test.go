// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"strconv"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// nativeCase is one fixture of the native card tests, read at that test's own clock. The test asks for the engine's card
// by the name, so the subscriptions, windows, readings and times here are the ones its rows state.
type nativeCase struct {
	name string
	now  time.Time
	subs []sub
	// ids are the window IDs of the native rows, where they are not the engine's.
	ids map[rows.Role]string
	// state changes what the rows say beside the readings; query is what the client asks.
	state func(*rows.Projection)
	query func(*Input)
}

// nativeCards are the cards of those fixtures. The second and later subscriptions of a fixture are "name:2", "name:3".
func nativeCards() map[string]*wire.SurfaceCard {
	cards := map[string]*wire.SurfaceCard{}
	for _, c := range nativeCases() {
		p := projectAt(c.now, c.subs...)
		for i := range p.Rows {
			for j := range p.Rows[i].Accounts {
				renameWindows(&p.Rows[i].Accounts[j], c.ids)
			}
		}
		if c.state != nil {
			c.state(&p)
		}
		query := func(*Input) {}
		if c.query != nil {
			query = c.query
		}
		for i, row := range provedAt(p, c.now, query).Widget.Rows {
			key := c.name
			if i > 0 {
				key += ":" + strconv.Itoa(i+1)
			}
			cards[key] = row.Card
		}
	}
	return cards
}

// renameWindows gives the windows of a role another ID wherever the account names them.
func renameWindows(a *rows.Account, ids map[rows.Role]string) {
	for i := range a.Windows {
		w := &a.Windows[i]
		id, ok := ids[w.Role]
		if !ok {
			continue
		}
		old := w.ID
		w.ID = id
		for n := range a.QuotaDisplay {
			d := &a.QuotaDisplay[n]
			d.Windows = slices.Clone(d.Windows)
			d.Cells = slices.Clone(d.Cells)
			names := []*string{&d.LimitingWindowID, &d.TightestWindowID}
			for j := range d.Windows {
				names = append(names, &d.Windows[j].ID)
			}
			for j := range d.Cells {
				names = append(names, &d.Cells[j].WindowID, &d.Cells[j].PlanWindowID)
			}
			for _, name := range names {
				if *name == old {
					*name = id
				}
			}
		}
	}
}

func nativeCases() []nativeCase {
	date := func(year int, month time.Month, d, h, m int) time.Time {
		return time.Date(year, month, d, h, m, 0, 0, time.UTC)
	}
	winter, afternoon, summer := date(2026, 12, 2, 0, 0), date(2026, 12, 2, 16, 0), date(2027, 6, 1, 0, 0)
	newYear, far, century := date(2027, 1, 1, 0, 0), date(2028, 12, 1, 0, 0), date(2099, 1, 1, 0, 0)
	until := func(w rows.WindowInput, when time.Time) rows.WindowInput {
		w.ResetsAt = &when
		return w
	}
	pair := func(short, long float64, reset time.Time) []rows.WindowInput {
		return []rows.WindowInput{until(five(short, 0), newYear), until(week(long, 0), reset)}
	}
	credits := func(amount float64, unit string) *rows.CreditsInput {
		return &rows.CreditsInput{Balance: &amount, Unit: unit, ObservedAt: ptr(date(2026, 1, 1, 0, 0))}
	}
	named := func(p *rows.Projection, name, plan rows.Name) {
		p.Rows[0].Name = name
		for i := range p.Rows[0].Accounts {
			p.Rows[0].Accounts[i].Plan.Name = &plan
		}
	}
	account := func(p *rows.Projection) {
		named(p, rows.Name{EN: "Synthetic account", ZH: "合成账户"}, rows.Name{EN: "synthetic", ZH: "synthetic"})
	}
	resets := func(count int, expires time.Time) func(*rows.Projection) {
		return func(p *rows.Projection) {
			account(p)
			p.Rows[0].Accounts[0].ResetCards = &rows.ResetCards{State: rows.ResetCardComplete, Count: &count, EarliestExpiresAt: &expires}
		}
	}
	banked := resets(1, date(2026, 10, 29, 12, 0))
	kept := func(p *rows.Projection) {
		resets(1, afternoon.Add(12*time.Minute))(p)
		a := &p.Rows[0].Accounts[0]
		a.ResetCards.State, a.ResetCards.Truncated, a.ValueState = rows.ResetCardPartial, true, rows.ValueStateRetained
	}
	one := func(name string, now time.Time, state func(*rows.Projection), s sub) nativeCase {
		s.tool = "codex"
		return nativeCase{name: name, now: now, state: state, subs: []sub{s}}
	}
	week75 := sub{windows: pair(42.5, 75, far)}
	with := func(c *rows.CreditsInput) sub {
		s := week75
		s.credits = c
		return s
	}
	extra := one("native-extra", winter, banked, sub{windows: append(pair(42.5, 75, far), until(window("other", time.Minute, 1, 0), far))})
	extra.ids = map[rows.Role]string{rows.RoleOther: "extra"}
	dated := sub{windows: pair(42.5, 75, afternoon.Add(3*day))}
	short := map[rows.Role]string{rows.RoleSession: "five", rows.RoleWeekly: "weekly"}
	hundred := sub{windows: []rows.WindowInput{until(five(40, 0), century), until(week(25, 0), century)}}
	remaining := one("native-remaining", now, nil, hundred)
	remaining.ids = short
	half := func(unit string) sub {
		return sub{tool: "codex", age: 330 * day, windows: []rows.WindowInput{until(five(50, 0), century)}, credits: credits(12.5, unit)}
	}
	used := func(left float64) sub {
		return sub{tool: "codex", windows: []rows.WindowInput{five(left, 198*time.Minute), week(76, 5*day)}}
	}
	list := []nativeCase{
		{name: "native-values", now: summer, state: account, subs: []sub{
			{tool: "codex", age: 182 * day, windows: pair(42.5, 75, far)}, {tool: "codex", age: 182 * day, windows: pair(42.5, 55, far)}}},
		one("native-compact", winter, banked, sub{windows: pair(42.5, 75, winter.Add(2*hour+14*time.Minute))}),
		one("native-money", winter, banked, with(credits(14_207.8550653333, "money"))),
		one("native-units", winter, banked, with(credits(19_613.9573653333, "unknown"))),
		one("native-credits", winter, banked, with(credits(19_613.9573653333, "credits"))),
		extra,
		one("native-resets-two", afternoon, resets(2, afternoon.Add(30*hour)), dated),
		one("native-resets-kept", afternoon, kept, sub{age: 40 * hour, windows: dated.windows}),
		one("native-resets-expired", afternoon, resets(1, afternoon.Add(-time.Minute)), sub{age: 5 * time.Second, windows: pair(42.5, 75, afternoon.Add(7*day-30*time.Second))}),
		one("native-reserve", newYear, nil, sub{age: 2 * time.Minute, windows: []rows.WindowInput{until(five(42, 0), newYear.Add(hour))}, credits: credits(123.45, "unknown")}),
		remaining,
		{name: "native-language", now: now, ids: map[rows.Role]string{rows.RoleSession: "quota"}, subs: []sub{half("money"), half("other"), half("credits")},
			state: func(p *rows.Projection) {
				named(p, rows.Name{EN: "Tool", ZH: "合成工具"}, rows.Name{EN: "Standard plan", ZH: "标准方案"})
				// These rows call their reading current whatever its age, with every deadline far ahead.
				p.Rows[0].State, p.Rows[0].ExpiresAt = rows.StateFresh, &century
				for i := range p.Rows[0].Accounts {
					a := &p.Rows[0].Accounts[i]
					a.ValueState, a.FreshUntil = rows.ValueStateCurrent, &century
					for n := range a.Windows {
						a.Windows[n].Current, a.Windows[n].ValidUntil = true, &century
					}
				}
			}},
		one("native-paid", winter, account, sub{age: time.Second, windows: []rows.WindowInput{full(until(week(0, 0), winter.Add(hour)))}}),
	}
	for name, left := range map[string]float64{"native-empty": 0, "native-one": 1} {
		c := one(name, now, nil, used(left))
		c.ids = map[rows.Role]string{rows.RoleSession: "short", rows.RoleWeekly: "week"}
		list = append(list, c)
	}
	// The instants after the first are the engine's later answers for the same rows.
	for name, passed := range map[string]time.Duration{"native-expiry": 0, "native-expiry-3m": 3 * time.Minute, "native-expiry-12m": 12 * time.Minute} {
		c := one(name, afternoon.Add(passed), resets(1, afternoon.Add(12*time.Minute)), dated)
		c.subs[0].age = time.Minute + passed
		list = append(list, c)
	}
	for name, left := range map[string]time.Duration{"native-in-45m": 45 * time.Minute, "native-in-3h": 198 * time.Minute, "native-in-3d": 77 * hour} {
		c := one(name, century.Add(-left), nil, hundred)
		c.ids = short
		list = append(list, c)
	}
	forecast := sub{age: 2 * time.Minute, windows: []rows.WindowInput{five(9, 2*hour), runsOut(week(42, 58*hour), 40*time.Minute)}, reserve: 1, lapses: in(30 * hour)}
	for name, ahead := range map[string]time.Duration{"native-forecast": 0, "native-forecast-20m": 20 * time.Minute, "native-forecast-60m": hour} {
		c := one(name, now, nil, forecast)
		if ahead > 0 {
			c.query = func(q *Input) { q.Params.At = in(ahead) }
		}
		list = append(list, c)
	}
	return list
}
