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
	return append(list, nativeJourneyCases()...)
}

// Native journeys use the same window IDs, values and observation times as their rows.
func nativeJourneyCases() []nativeCase {
	winter := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	summer := time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)
	deadline := time.Date(2028, 12, 1, 0, 0, 0, 0, time.UTC)
	century := time.Date(2099, 1, 1, 0, 0, 0, 0, time.UTC)
	fiveAt := func(value float64, reset time.Time) rows.WindowInput {
		w := five(value, 0)
		w.ResetsAt = &reset
		return w
	}
	weekAt := func(value float64, reset time.Time) rows.WindowInput {
		w := week(value, 0)
		w.ResetsAt = &reset
		return w
	}
	account := func(at time.Time, left float64) sub {
		return sub{tool: "codex", age: at.Sub(winter.Add(-day)), windows: []rows.WindowInput{
			fiveAt(42.5, winter.Add(30*day)), weekAt(left, deadline),
		}}
	}
	cases := []nativeCase{
		{name: "native-expired-five", now: now, subs: []sub{{tool: "codex", age: 5 * time.Minute, windows: []rows.WindowInput{five(30, -hour)}}}},
		{name: "native-no-reading", now: now, subs: []sub{plan("codex", week(60, day))},
			state: func(p *rows.Projection) {
				a := &p.Rows[0].Accounts[0]
				a.ValueState, a.ObservedAt, a.Windows = rows.ValueStateNone, nil, nil
				a.QuotaDisplay = []rows.QuotaDisplay{{State: rows.QuotaStateNone}}
			}, query: func(q *Input) { q.Params.Seen = &[]string{"0000000000000001"} }},
		{name: "native-carry", now: now, ids: map[rows.Role]string{rows.RoleWeekly: "codex"}, subs: []sub{
			plan("codex", week(12, 77*hour+10*time.Minute)), plan("claude", week(62, 77*hour+10*time.Minute)), plan("zcode", week(76, 77*hour+10*time.Minute)),
		}},
		{name: "native-deadline", now: summer, subs: []sub{account(summer, 75), account(summer, 33)}},
		{name: "native-replaced", now: summer, subs: []sub{account(summer, 66), account(summer, 22)}},
		{name: "native-legacy", now: winter, subs: []sub{account(winter, 55)}},
	}
	for _, value := range []float64{10, 11, 15, 16, 20, 21, 25, 26, 30, 31, 40, 41, 50, 51} {
		cases = append(cases, nativeCase{name: "native-band-" + strconv.Itoa(int(value)), now: winter, subs: []sub{account(winter, value)}})
	}
	after := deadline.AddDate(1, 0, 0)
	recovered := nativeCase{name: "native-recovered", now: deadline, subs: []sub{account(deadline, 55), account(deadline, 11)}}
	for _, s := range recovered.subs {
		s.windows[1].ResetsAt = &after
	}
	cases = append(cases, recovered)
	for _, name := range []string{"native-hours", "native-no-time"} {
		cases = append(cases, nativeCase{name: name, now: now, subs: []sub{plan("codex", week(75, hour))},
			state: func(p *rows.Projection) {
				a := &p.Rows[0].Accounts[0]
				a.ObservedAt = in(-2 * hour)
				if name == "native-no-time" {
					a.ObservedAt = nil
				}
				a.Windows[0].Source, a.Windows[0].ObservedAt = nil, in(-15*time.Second)
			}})
	}
	return append(cases, nativeMemberCases(winter, century)...)
}

func nativeMemberCases(winter, century time.Time) []nativeCase {
	member := func(value float64) sub {
		w := five(value, 0)
		w.ResetsAt = &century
		return plan("codex", w)
	}
	ids := map[rows.Role]string{rows.RoleSession: "codex"}
	members := nativeCase{name: "native-members", now: now, ids: ids, subs: []sub{member(42.5), member(42.5)},
		state: func(p *rows.Projection) {
			p.Rows[0].Name = rows.Name{EN: "synthetic", ZH: "synthetic"}
			for i := range p.Rows[0].Accounts {
				p.Rows[0].Accounts[i].Plan.Name = &p.Rows[0].Name
			}
		}}
	members.subs[0].credits = credits(42.5, "credits", "")
	members.subs[1].credits = credits(7, "credits", "")
	aliased := members
	aliased.name = "native-members-aliased"
	aliased.query = func(q *Input) {
		q.Params.Aliases = []wire.SurfaceAlias{{MemberID: "0000000000000002", Alias: "Work"}}
	}
	collisions := nativeCase{name: "native-collisions", now: now, ids: map[rows.Role]string{rows.RoleSession: "quota"},
		subs: []sub{member(70), member(20), member(30), member(40)},
		state: func(p *rows.Projection) {
			a := p.Rows[0].Accounts
			a[1].SubscriptionRef, a[2].SubscriptionRef, a[3].SubscriptionRef = nil, nil, nil
			a[3].Route = rows.RouteRuntimeRPC
		}}
	session := five(9, 0)
	session.ResetsAt = ptr(winter.Add(30 * day))
	session.Source, session.ObservedAt = rows.WindowSourceLocalHistory, ptr(winter.Add(-37*time.Minute))
	weekly := week(75, 0)
	weekly.ResetsAt = ptr(time.Date(2028, 12, 1, 0, 0, 0, 0, time.UTC))
	weekly.Source, weekly.ObservedAt = rows.WindowSourceRuntime, ptr(winter.Add(-11*time.Minute))
	distinct := nativeCase{name: "native-distinct", now: winter, subs: []sub{
		{tool: "codex", age: day, windows: []rows.WindowInput{session, weekly}},
	}}
	restricted := session
	restricted.Limit, restricted.Pool, restricted.RemainingPercent = "code_review", "code_review", ptr(38.0)
	weekly.RemainingPercent = ptr(55.0)
	session.Source, weekly.Source = "", ""
	provenance := nativeCase{name: "native-provenance", now: winter, subs: []sub{
		{tool: "codex", age: day, windows: []rows.WindowInput{restricted}},
		{tool: "codex", age: 23 * time.Minute, windows: []rows.WindowInput{session, weekly}},
	}, state: func(p *rows.Projection) {
		renameWindows(&p.Rows[0].Accounts[0], map[rows.Role]string{rows.RoleSession: "restricted-runtime"})
	}}
	roles := nativeCase{name: "native-roles", now: now, ids: map[rows.Role]string{
		rows.RoleSession: "five", rows.RoleWeekly: "weekly", rows.RoleMonthly: "month", rows.RoleOther: "extra",
	}, subs: []sub{member(63)}}
	w, m, x := week(24, 0), month(12, 0), window("other", time.Minute, 1, 0)
	w.ResetsAt, m.ResetsAt, x.ResetsAt = &century, &century, &century
	roles.subs[0].windows = append(roles.subs[0].windows, w, m, x)
	return []nativeCase{members, aliased, collisions, distinct, provenance, roles}
}
