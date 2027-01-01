// SPDX-License-Identifier: MIT

// Package surfaces writes the finished content of the native Glance and widget from the rows projection: which
// subscriptions, in which order, with which words and marks. Every rule of the two forms lives here (D791); the quota
// verdict itself is rows.QuotaDisplay (Q2), which this package reads and never repeats.
package surfaces

import (
	"cmp"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// activityLimit is how long one activity record keeps the running lamp on; a finished turn holds it two seconds.
const (
	activityLimit = 10 * time.Minute
	finishedHold  = 2 * time.Second
)

// Input is one snapshot and the instant it is drawn at. Peaks are the published peak windows of the cockpit query.
type Input struct {
	Projection rows.Projection
	Peaks      []wire.CockpitPeak
	// ResetEvents are the official reset announcements and confirmations the client opted into.
	ResetEvents []rows.ResetEvent
	// Unread are the records of the unread ledger at Now; the tucked-away strip says how many are still open.
	Unread []wire.UnreadRecord
	// SpentToday is today's estimated spend in US dollars by subscription reference, only where usage has a public price.
	SpentToday map[string]float64
	// SpentSevenDays covers today and the six preceding local dates, by the same subscription reference.
	SpentSevenDays map[string]float64
	Params         wire.SurfacesQueryParams
	Zone           *time.Location
	Now            time.Time
}

// member is one subscription as every row, the sentence and the spoken text read it, so they cannot disagree.
type member struct {
	id      string
	reading bool // an allowed tool whose first read runs; it has no subscription yet
	waiting bool // a first run's sign-in that waits for permission; the Glance alone lists it
	seat    int  // the row's place in the projection
	name    rows.Text
	row     rows.Row
	account rows.Account
	rows.QuotaDisplay
	// window is the one drawn: the limiting one, or the first with a value when none limits. left is what remains of it.
	window      *rows.Window
	windowState rows.QuotaState
	left        *float64
	// short and long are the two Glance columns: a day or less, and the week or the month.
	short, long *rows.Window
	// countOnly: the reading holds ZCode's MCP call count and no quota of the plan, so nothing is known about the plan.
	countOnly bool
	// blocker is the exhausted plan-wide window that clears last. If any blocker has no future reset, there is no
	// known return (D26 7.4). The displayed window can differ from the blocker during a hold.
	blocker      *rows.Window
	returnsAt    *time.Time
	forecast     *rows.Window
	runsOutAt    *time.Time
	runningUntil *time.Time
	peak         bool
}

func (m member) api() bool { return m.account.Kind == rows.AccountKindAPI }

// hasExpiredNotice: the engine withdrew this subscription's reading because it is out of date.
func (m member) hasExpiredNotice() bool {
	return m.AvailabilityNotice != nil && m.AvailabilityNotice.ShowWithAvailable
}

func (m member) displayUsedUp() bool { return m.left != nil && *m.left <= 0 && !m.window.Full }

// known: the reading, fresh or old, still says something (prototype known26).
func (m member) known() bool {
	return !m.waiting && m.State != rows.QuotaStateFailed && m.State != rows.QuotaStateNone
}

// risk is a trusted early run-out of the limiting window. A failed, old or waiting subscription never has one.
func (m member) risk() bool { return m.State == rows.QuotaStateRunsOut && m.runsOutAt != nil }

func (b *builder) members() []member {
	candidates := []member{}
	counts := map[string]int{}
	dock := func(row rows.Row) bool { return slices.Contains(row.Surfaces, rows.SurfaceDock) }
	for _, row := range b.in.Projection.Rows {
		if !dock(row) {
			continue
		}
		for _, a := range row.Accounts {
			if a.SubscriptionRef == nil {
				counts[row.ID+"#"+string(a.Route)]++
			}
		}
	}
	// The identity rule of the Deck and of Settings: the verified reference, else row and route, numbered when shared.
	positions, taken := map[string]int{}, map[string]bool{}
	// consent-first-run of the Glance state table: no tool is allowed yet. A sign-in the user refused is not listed.
	firstRun := b.in.Projection.RowsSummary.State == rows.SummaryStateNoConsent
	for seat, row := range b.in.Projection.Rows {
		if firstRun && row.Kind == rows.KindTool && row.State == rows.StateNeedsConsent && row.Consent != rows.ConsentDenied && len(row.Accounts) == 0 {
			candidates = append(candidates, member{id: "consent:" + row.ID, waiting: true, seat: seat, row: row, account: rows.Account{ValueState: rows.ValueStateNone}, QuotaDisplay: b.verdict(row.QuotaDisplay)})
			continue
		}
		if !dock(row) {
			if row.State == rows.StateFailed {
				for _, a := range row.Accounts {
					if a.SubscriptionRef != nil && slices.Contains(b.in.Params.Hidden, *a.SubscriptionRef) {
						b.hidden = true
					} else {
						b.withoutReading = true
					}
				}
			}
			if firstRead(row) {
				candidates = append(candidates, member{reading: true, seat: seat, row: row, account: rows.Account{ValueState: rows.ValueStateNone}, QuotaDisplay: rows.QuotaDisplay{State: rows.QuotaStateNone}})
			}
			continue
		}
		for _, a := range row.Accounts {
			base := row.ID + "#" + string(a.Route)
			id := base
			if a.SubscriptionRef != nil {
				id = *a.SubscriptionRef
			} else if positions[base]++; counts[base] > 1 {
				id = base + "#" + strconv.Itoa(positions[base])
			}
			if taken[id] {
				continue
			}
			taken[id] = true
			candidates = append(candidates, member{id: id, seat: seat, row: row, account: a, QuotaDisplay: b.verdict(a.QuotaDisplay)})
		}
	}
	// Subscriptions that share a name are numbered before any is left out, so a number never moves to another one.
	sharing := map[rows.Name]int{}
	out := []member{}
	for _, m := range candidates {
		m.name = rows.Text{EN: m.row.Name.EN, ZH: m.row.Name.ZH}
		if sharing[m.row.Name]++; sharing[m.row.Name] > 1 {
			tag := " · " + strconv.Itoa(sharing[m.row.Name])
			m.name.EN, m.name.ZH = m.name.EN+tag, m.name.ZH+tag
		}
		for _, alias := range b.in.Params.Aliases {
			if text := strings.TrimSpace(alias.Alias); alias.MemberID == m.id && text != "" {
				m.name = same(text)
			}
		}
		if !b.shows(m) {
			if m.account.LastFailure != nil && !slices.Contains(b.in.Params.Hidden, m.id) {
				b.withoutReading = true
			}
			continue
		}
		if slices.Contains(b.in.Params.Hidden, m.id) {
			b.hidden = b.hidden || !m.reading && !m.waiting
			continue
		}
		out = append(out, b.facts(m))
	}
	// A first read has no slot beside a subscription that was read before, readable now or not (D76, D943).
	if slices.ContainsFunc(out, func(m member) bool { return !m.reading }) {
		out = slices.DeleteFunc(out, func(m member) bool { return m.reading })
	}
	rank := func(m member) int {
		if i := slices.Index(b.in.Params.Order, m.id); i >= 0 {
			return i
		}
		return len(b.in.Params.Order)
	}
	slices.SortStableFunc(out, func(a, b member) int { return cmp.Or(rank(a)-rank(b), a.seat-b.seat) })
	b.monthly = len(out) > 0 && !slices.ContainsFunc(out, func(m member) bool { return !m.monthlyOnly() })
	return out
}

// firstRead: an allowed tool that is being read for the first time. It is what a first run has to show. A tool that failed
// is in Settings only, or has the engine's place with "?" (D943).
func firstRead(row rows.Row) bool {
	allowed := row.Consent == rows.ConsentAllowed || row.Consent == rows.ConsentImplicit || row.Consent == rows.ConsentNotRequired
	return row.Kind == rows.KindTool && allowed && row.State == rows.StatePending
}

// shows is the membership the widget and the Deck already share (D76, D474, D943): no slot before the first good reading, none
// for a failed read without a valid reading or a tool without permission (the first run apart), and a "?" in the slot of a subscription that was read before and needs the user.
func (b *builder) shows(m member) bool {
	if m.reading || m.waiting {
		return true
	}
	reading := m.account.ValueState == rows.ValueStateCurrent || m.account.ValueState == rows.ValueStateRetained
	switch {
	case m.State == rows.QuotaStateFailed && !reading: // D943: the engine's placeholder. The cause decides who gets one; nothing here knows a tool.
		return true
	case m.State == rows.QuotaStateConsent, m.row.State == rows.StateUnsupported,
		m.row.State == rows.StateOff && !(m.row.Reason.Code == rows.CodeOK && reading),
		m.State == rows.QuotaStateNone && m.account.LastFailure != nil: // no value, or its last kept one has just run out
		return false
	}
	return b.in.Params.Seen == nil || slices.Contains(*b.in.Params.Seen, m.id) || reading || m.hasExpiredNotice()
}

// verdict is the entry of Go's own timeline that holds now; the next one is a reason to ask again.
func (b *builder) verdict(timeline []rows.QuotaDisplay) rows.QuotaDisplay {
	out := rows.QuotaDisplay{State: rows.QuotaStateNone}
	for _, entry := range timeline {
		if entry.From != nil && entry.From.After(b.in.Now) {
			b.wake(*entry.From)
			break
		}
		out = entry
	}
	return out
}

func (b *builder) facts(m member) member {
	plan := m.plan()
	b.leaveOutCount(&m, plan)
	for _, w := range plan {
		d := m.display(w)
		if d.State == rows.QuotaStateRunsOut && d.RunsOutAt != nil &&
			(m.runsOutAt == nil || d.RunsOutAt.Before(*m.runsOutAt)) {
			m.forecast, m.runsOutAt = w, d.RunsOutAt
		}
		if *w.RemainingPercent <= 0 && !w.Full {
			reset := w.ResetsAt
			if reset != nil && !reset.After(b.in.Now) {
				reset = nil
			}
			if m.blocker == nil || m.returnsAt != nil && (reset == nil || reset.After(*m.returnsAt)) {
				m.blocker, m.returnsAt = w, reset
			}
		}
		switch {
		case m.window == nil, w.ID == m.LimitingWindowID:
			m.window = w
			m.windowState = d.State
		}
		column := &m.long
		if shortWindow(*w) {
			column = &m.short
		}
		if *column == nil || b.stopsFirst(m, w, *column) < 0 {
			*column = w
		}
	}
	switch {
	case m.window == nil:
		m.window, m.windowState = m.grant()
		m.long = m.window
	case shortWindow(*m.window):
		m.short = m.window
	case m.window != m.long:
		// The week and the month share one column, and the one that blocks first is written there (#2607). The hold of the
		// displayed window (P2-52) is for the change between columns, so the main number never differs from its own column.
		m.window, m.windowState = m.long, m.display(m.long).State
	}
	if m.window != nil {
		m.left = m.window.RemainingPercent
	}
	m.runningUntil = b.running(m)
	if m.runningUntil != nil {
		b.wake(*m.runningUntil)
	}
	for _, p := range b.in.Peaks {
		if p.RowID != m.row.ID {
			continue
		}
		b.wake(p.StartsAt)
		if p.EndsAt != nil {
			b.wake(*p.EndsAt)
		}
		m.peak = m.peak || !p.StartsAt.After(b.in.Now) && (p.EndsAt == nil || p.EndsAt.After(b.in.Now))
	}
	return m
}

// monthlyQuota and mcpCount tell the two monthly windows apart (#2644): a quota of the subscription, and ZCode's count of
// MCP calls, which is never the main number and never stops the subscription.
func monthlyQuota(w rows.Window) bool { return w.Role == rows.RoleMonthly && w.LimitKey != "mcp" }
func mcpCount(w rows.Window) bool     { return w.Role == rows.RoleMonthly && w.LimitKey == "mcp" }

// planWindow: a quota of the whole plan, not one of a model or a pool and not the MCP count.
func planWindow(w rows.Window) bool { return rows.PlanWide(w) && !mcpCount(w) }

// shortWindow: the first column takes what lasts a day or less, as rows.QuotaDisplay.Cells does.
func shortWindow(w rows.Window) bool {
	return w.Role == rows.RoleSession || w.Role == rows.RoleDaily ||
		w.Role == rows.RoleOther && w.DurationSeconds != nil && *w.DurationSeconds <= 86_400
}

// display is the verdict's entry for one window; nil while the window is not shown.
func (m member) display(w *rows.Window) *rows.QuotaWindowDisplay {
	if i := slices.IndexFunc(m.Windows, func(d rows.QuotaWindowDisplay) bool { return d.ID == w.ID }); i >= 0 {
		return &m.Windows[i]
	}
	return nil
}

// headline is the engine's sentence for a subscription these forms have no quota to draw of (#3206): they draw the
// plan's and a one-time grant, so it stands only without either. The MCP count stays unnamed here (#2967). A failed
// subscription (D943: the cause needs the user) says that it can't be read, and why (#2592).
func (m member) headline() *rows.QuotaHeadline {
	said := m.Headline
	if said == nil || m.window != nil || m.State == rows.QuotaStateFailed || slices.ContainsFunc(m.account.Windows, func(w rows.Window) bool {
		return w.ID == said.WindowID && mcpCount(w)
	}) {
		return nil
	}
	return said
}

// headlined is the member as its headline reads: with the one quota that the sentence names, and its verdict.
func (m member) headlined(said *rows.QuotaHeadline) member {
	for i := range m.account.Windows {
		w := &m.account.Windows[i]
		if w.ID != said.WindowID || w.RemainingPercent == nil {
			continue
		}
		m.window, m.windowState, m.State, m.left = w, said.State, said.State, w.RemainingPercent
		m.blocker, m.returnsAt = w, w.ResetsAt
		if said.State == rows.QuotaStateRunsOut && w.Forecast != nil {
			m.forecast, m.runsOutAt = w, w.Forecast.RunsOutAt
		}
	}
	return m
}

// headlineRoom: such a subscription's reading still counts and its window with the least left is not used up.
func (m member) headlineRoom() bool {
	said := m.headline()
	return said != nil && m.ReadingUsable && said.State != rows.QuotaStateUsedUp
}

// plan lists the plan's quotas that are shown with a value.
func (m member) plan() (out []*rows.Window) {
	for i := range m.account.Windows {
		if w := &m.account.Windows[i]; w.RemainingPercent != nil && planWindow(*w) && m.display(w) != nil {
			out = append(out, w)
		}
	}
	return out
}

// monthlyOnly: the plan has monthly quotas and no other, so seven days would show nothing of it.
func (m member) monthlyOnly() bool {
	plan := m.plan()
	return m.known() && len(plan) > 0 && !slices.ContainsFunc(plan, func(w *rows.Window) bool { return !monthlyQuota(*w) })
}

// stopsFirst orders two shown windows as the engine's verdict does: a limit before an overage, then the one that stops the
// user first, then the least left; of two used-up ones the last to come back, an unknown reset being later than any other.
func (b *builder) stopsFirst(m member, x, y *rows.Window) int {
	full := func(w *rows.Window) int {
		if w.Full {
			return 1
		}
		return 0
	}
	horizon := func(w *rows.Window) int64 {
		d := m.display(w)
		switch {
		case *w.RemainingPercent <= 0:
			return 0
		case d.State == rows.QuotaStateRunsOut && d.RunsOutAt != nil:
			return d.RunsOutAt.UnixMilli()
		}
		return math.MaxInt64
	}
	back := func(w *rows.Window) int64 {
		if *w.RemainingPercent > 0 {
			return 0
		}
		if w.ResetsAt == nil || !w.ResetsAt.After(b.in.Now) {
			return math.MaxInt64
		}
		return w.ResetsAt.UnixMilli()
	}
	return cmp.Or(full(x)-full(y), cmp.Compare(horizon(x), horizon(y)), cmp.Compare(*x.RemainingPercent, *y.RemainingPercent), cmp.Compare(back(y), back(x)))
}

// leaveOutCount takes ZCode's MCP count out of the verdict. The engine counts it as one more limit of the plan; on these
// forms, as on the web page, it neither is the limiting window nor makes the subscription used up (#2644).
func (b *builder) leaveOutCount(m *member, plan []*rows.Window) {
	limited := false
	counted := slices.ContainsFunc(m.account.Windows, func(w rows.Window) bool {
		shown := mcpCount(w) && m.display(&w) != nil
		limited = limited || shown && w.ID == m.LimitingWindowID
		return shown
	})
	if !counted || !m.known() || m.api() {
		return
	}
	if len(plan) == 0 {
		// A count alone says nothing about the plan: neither available nor used up.
		m.countOnly, m.LimitingWindowID, m.Available, m.ReadingUsable = true, "", false, false
		if m.State == rows.QuotaStateUsedUp || m.State == rows.QuotaStateRunsOut {
			m.State = rows.QuotaStateNormal
		}
		return
	}
	first := slices.MinFunc(plan, func(x, y *rows.Window) int { return b.stopsFirst(*m, x, y) })
	if limited {
		m.LimitingWindowID = ""
		if !first.Full {
			m.LimitingWindowID = first.ID
		}
	}
	state := m.display(first).State
	if first.Full && m.State != rows.QuotaStateStale {
		state = rows.QuotaStateNormal
	}
	m.State = state
	spent := slices.ContainsFunc(plan, func(w *rows.Window) bool { return !w.Full && *w.RemainingPercent <= 0 })
	if !m.Available && m.ReadingUsable && !spent {
		m.Available, m.AvailabilityNotice = true, nil
	}
}

// grant is the one-time grant that stands in while no plan-wide window has a value: the one that lapses first among
// those with quota left. Beside a plan reading it stays out, because it never limits the plan.
func (m member) grant() (best *rows.Window, state rows.QuotaState) {
	for i := range m.account.Windows {
		w := &m.account.Windows[i]
		shown := slices.IndexFunc(m.Windows, func(d rows.QuotaWindowDisplay) bool { return d.ID == w.ID })
		if !w.OneTime || shown < 0 || w.RemainingPercent == nil || *w.RemainingPercent <= 0 {
			continue
		}
		if best == nil || w.ExpiresAt != nil && (best.ExpiresAt == nil || w.ExpiresAt.Before(*best.ExpiresAt)) {
			best, state = w, m.Windows[shown].State
		}
	}
	return best, state
}

// running is the widget's lamp rule: this account's own verified activity, only while its reading is fresh.
func (b *builder) running(m member) *time.Time {
	if m.State == rows.QuotaStateFailed || m.State == rows.QuotaStateStale || m.account.SubscriptionRef == nil ||
		m.account.ValueState != rows.ValueStateCurrent || m.row.State != rows.StateFresh {
		return nil
	}
	var until *time.Time
	for _, a := range m.account.Activity {
		if !a.BindingVerified || a.SubscriptionRef != *m.account.SubscriptionRef || a.RecordAt.After(b.in.Now) {
			continue
		}
		record := a.RecordAt
		if a.SubagentAt != nil {
			record = *a.SubagentAt
		}
		end := earliest(a.ExpiresAt, record.Add(activityLimit))
		if a.Phase == rows.ActivityPhaseFinished {
			end = earliest(end, a.RecordAt.Add(finishedHold))
		}
		for _, limit := range []*time.Time{m.row.ExpiresAt, m.account.FreshUntil} {
			if limit != nil {
				end = earliest(end, *limit)
			}
		}
		if end.After(b.in.Now) && (until == nil || end.After(*until)) {
			until = &end
		}
	}
	return until
}

func earliest(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}
