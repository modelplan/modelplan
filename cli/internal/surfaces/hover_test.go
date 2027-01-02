// SPDX-License-Identifier: MIT
package surfaces

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// The existing headless card tests use synthetic subscriptions with their
// own IDs. They need the same finished cards as the app, even when their
// test engine only delivers a rows snapshot.
func hoverCards() map[string]*wire.SurfaceCard {
	cards := nativeCards()
	// DesignCapture3048 uses the snapshot template's "codex" window and adds "short" for Claude.
	const reset = 3*day + 5*hour + 10*time.Minute
	for _, slide := range []struct {
		tool, name string
		windows    []rows.WindowInput
	}{
		{"codex", "Codex", []rows.WindowInput{week(12, reset)}},
		{"claude", "Claude", []rows.WindowInput{week(62, reset), five(80, 2*hour)}},
		{"zcode", "ZCode", []rows.WindowInput{week(76, reset)}},
	} {
		p := project(plan(slide.tool, slide.windows...))
		p.Rows[0].Name = rows.Name{EN: slide.name, ZH: slide.name}
		renameWindows(&p.Rows[0].Accounts[0], map[rows.Role]string{rows.RoleWeekly: "codex", rows.RoleSession: "short"})
		cards["slide-"+slide.tool] = provedAt(p, now).Widget.Rows[0].Card
	}
	add := func(name string, s sub) {
		if s.tool == "" {
			s.tool = "codex"
		}
		s.plan = "pro"
		p := project(s)
		p.Rows[0].Accounts[0].Plan.Name = &rows.Name{EN: "Pro", ZH: "Pro"}
		if s.reserve != 0 {
			p.Rows[0].Name = rows.Name{EN: "Tight", ZH: "Tight"}
		}
		cards[name] = provedAt(p, now).Widget.Rows[0].Card
	}
	pair := func(name string, short, long rows.WindowInput) {
		add(name, sub{windows: []rows.WindowInput{short, long}, reserve: 1, lapses: in(30 * hour)})
	}
	session, weekly := five(9, 2*hour), week(42, 58*hour)
	early := runsOut(session, 40*time.Minute)
	add("tight", sub{age: 2 * time.Minute, windows: []rows.WindowInput{early, weekly}, reserve: 1, lapses: in(30 * hour)})
	pair("overage", full(five(0, hour)), week(100, 58*hour))
	pair("overageCapture", full(five(0, hour)), weekly)
	previewHour := project(sub{tool: "codex", windows: []rows.WindowInput{early, weekly}})
	cards["previewHour"] = provedAt(previewHour, now, func(q *Input) { q.Params.At = in(hour) }).Widget.Rows[0].Card
	pair("current", session, weekly)
	across := project(sub{tool: "codex", windows: []rows.WindowInput{five(5, 2*hour), week(20, 58*hour)}})
	cards["acrossReset"] = provedAt(across, now).Widget.Rows[0].Card
	cards["afterReset"] = provedAt(across, now, func(q *Input) { q.Params.At = in(3 * hour) }).Widget.Rows[0].Card
	clock := project(sub{tool: "codex", windows: []rows.WindowInput{week(34, hour)}, age: 20 * time.Minute, failed: "network"})
	clock.Rows[0].Accounts[0].Windows[0].Source = ptr(rows.WindowSourceRuntime)
	clock.Rows[0].Accounts[0].Windows[0].ObservedAt = in(-70 * time.Minute)
	cards["keptWindowClock"] = provedAt(clock, now).Widget.Rows[0].Card
	pair("spent", early, week(0, 58*hour))
	pair("spentUnknown", early, noReset(week(0, 58*hour)))
	pair("paidSpent", full(five(0, hour)), week(0, 58*hour))
	pair("paidSpentUnknown", full(five(0, hour)), noReset(week(0, 58*hour)))
	weeklyEarly := runsOut(week(8, 58*hour), 20*time.Minute)
	pair("paidEarly", full(five(0, hour)), weeklyEarly)
	pair("bothEarly", early, weeklyEarly)
	preview := project(sub{tool: "codex", windows: []rows.WindowInput{early, weeklyEarly}})
	cards["preview"] = provedAt(preview, now, func(q *Input) { q.Params.At = in(10 * time.Minute) }).Widget.Rows[0].Card
	pair("daysEarly", session, runsOut(week(8, 74*hour), 2*hour))
	pair("lasts", judged(session), judged(weekly))
	pair("oneLasts", judged(session), weekly)
	pair("shortSpent", five(0, 2*hour), noReset(weekly))
	pair("bothSpent", five(0, 2*hour), week(0, 58*hour))
	pair("bothSpentUnknown", five(0, 2*hour), noReset(week(0, 58*hour)))
	add("old-at-zero", sub{age: 30 * time.Minute, windows: []rows.WindowInput{week(0, 100*hour)}})
	add("keptRecent", sub{age: 30 * time.Minute, windows: []rows.WindowInput{week(63, 125*hour)}})
	add("keptOld", sub{age: 3 * hour, windows: []rows.WindowInput{week(63, 125*hour)}})
	add("expired", sub{age: 6 * hour, windows: []rows.WindowInput{five(30, -hour)}})
	add("noReset", sub{age: 2 * hour, windows: []rows.WindowInput{noReset(five(30, hour))}})
	// The producer drops an already expired item at collection. Replay a complete list
	// that was received before expiry and is still on the wire when the card is drawn.
	expired := project(sub{tool: "codex", age: 2 * time.Minute, windows: []rows.WindowInput{early, weekly}, reserve: 1, lapses: in(hour)})
	expired.Rows[0].Name = rows.Name{EN: "Tight", ZH: "Tight"}
	expiredAccount := &expired.Rows[0].Accounts[0]
	expiredAccount.Plan.Name = &rows.Name{EN: "Pro", ZH: "Pro"}
	expiredAccount.ResetCards.EarliestExpiresAt = in(-time.Minute)
	expiredAccount.ResetCards.Items[0].ExpiresAt = in(-time.Minute)
	cards["expiredReserve"] = provedAt(expired, now).Widget.Rows[0].Card
	// ReserveTruthNoWindowTests: the session has ended but the weekly value and credits remain.
	add("weeklyAfterSession", sub{age: 2 * hour, windows: []rows.WindowInput{five(42.5, -hour), week(75, day)},
		credits: credits(12.5, "credits", "")})
	add("reset-on-account", sub{windows: []rows.WindowInput{week(80, 100*hour)}})
	add("tableWeekly", sub{windows: []rows.WindowInput{judged(week(34, 102*hour))}})
	long := project(sub{tool: "claude", windows: []rows.WindowInput{runsOut(week(30, 96*hour), 12*hour), five(62, 3*hour)}})
	long.Rows[0].Name = rows.Name{EN: "Claude Code of the research group", ZH: "研究小组的 Claude Code 工具"}
	long.Rows[0].Accounts[0].Plan.Name = &rows.Name{EN: "Enterprise Business Unlimited", ZH: "企业无限订阅计划"}
	cards["long-names"] = provedAt(long, now).Widget.Rows[0].Card
	pLasts := project(sub{tool: "codex", running: true, windows: []rows.WindowInput{judged(week(64, 99*hour)), judged(five(82, 2*hour))}})
	pLasts.Rows[0].Accounts[0].Plan.Name = &rows.Name{EN: "Pro 100", ZH: "Pro 100"}
	cards["lastsCapture"] = provedAt(pLasts, now).Widget.Rows[0].Card
	add("tableMonthly", sub{windows: []rows.WindowInput{judged(month(60, 12*day))}})
	add("tableSeveral", sub{windows: []rows.WindowInput{five(0, 2*hour), week(40, 102*hour), month(50, 289*hour)}})
	for name, age := range map[string]time.Duration{"tableWallet": time.Minute, "walletTen": 10 * time.Minute, "walletOld": 25 * time.Minute, "walletFailed": 80 * time.Minute} {
		s := sub{tool: "deepseek", age: age, balance: ptr(12.50), keepUntil: in(day)}
		if name == "tableWallet" {
			s.balance = nil
			s.credits = credits(12.50, "money", "CNY")
		}
		if name == "walletFailed" {
			s.failed = "network"
		}
		add(name, s)
	}
	add("old-two-plans", sub{age: 25 * time.Minute, windows: []rows.WindowInput{week(34, 100*hour)}})
	// The native wallet test uses the same CNY reading with two starting balances.
	for _, amount := range []float64{2000, 6000} {
		wallet := credits(1234.50, "money", "CNY")
		wallet.Peak = &amount
		add(fmt.Sprintf("wallet-cny-%.0f", amount), sub{tool: "deepseek", credits: wallet})
	}
	// The reset capture labels the two synthetic windows "week" and "five".
	// Use those identifiers before projecting the cards.
	for name, windows := range map[string][]rows.WindowInput{
		"arrivalWeek": {week(80, 3*day)},
		"arrivalBoth": {week(80, 3*day), five(80, 5*hour-time.Minute)},
		"arrivalFive": {five(80, 5*hour-time.Minute)},
	} {
		p := project(plan("codex", windows...))
		renameWindows(&p.Rows[0].Accounts[0], map[rows.Role]string{rows.RoleSession: "five", rows.RoleWeekly: "week"})
		cards[name] = provedAt(p, now, func(q *Input) { q.Zone = time.FixedZone("noon", 9*3600+1800) }).Widget.Rows[0].Card
		if name == "arrivalWeek" {
			// An extra pool carries a reading but cannot stand in for the plan.
			p.Rows[0].Accounts[0].Windows[0].LimitKey = "week"
			b := &builder{in: Input{Now: now, Zone: time.UTC, Params: params(), Projection: p}}
			m := b.members()[0]
			m.window, m.Headline = nil, nil
			cards["arrivalExtra"] = b.card(m)
		}
	}
	for _, w := range []rows.WindowInput{week(0, 80*time.Minute), five(0, 80*time.Minute)} {
		if w.Kind == "weekly" {
			w.ResetsAt = in(58 * hour)
		}
		add(w.Kind+"Spent", sub{windows: []rows.WindowInput{w}})
		add(w.Kind+"Unknown", sub{windows: []rows.WindowInput{noReset(w)}})
		w.RemainingPercent, w.ResetsAt = ptr(8.0), in(2*hour)
		out := 80 * time.Minute
		if w.Kind == "weekly" {
			w.ResetsAt, out = in(3*day), day
		}
		add(w.Kind+"Early", sub{windows: []rows.WindowInput{runsOut(w, out)}})
	}
	for _, scene := range scenes() {
		switch scene.Name {
		case "glance_date_reset_today":
			account := scene.input[0]
			account.running, account.reserve = false, 0
			account.windows = []rows.WindowInput{week(80, 100*hour)}
			cards["date-reset-today"] = provedAt(project(account), now, told(scene.ResetEvents...)).Widget.Rows[0].Card
			account.windows, account.failed, account.before = nil, "login_expired", true
			badge := provedAt(project(account), now, told(scene.ResetEvents...)).Widget.Rows[0].Card
			// The host keeps the public notice independently of the failed reading, which has no quota lane.
			badge.ResetEvent = scene.Surfaces.Widget.Rows[0].Card.ResetEvent
			cards["date-reset-today-badge"] = badge
		case "system_permission", "causes":
			// #3820: the reader has lost the observation. Only the saved date
			// supplied for this member in the query can restore it.
			wall := time.Date(2039, 12, 21, 10, 40, 0, 0, time.UTC)
			for _, row := range scene.Projection.Rows {
				if scene.Name == "causes" && row.ID != "cursor" {
					continue
				}
				a := &row.Accounts[0]
				a.ObservedAt = nil
				ref := *a.SubscriptionRef
				result := provedAt(rows.Projection{Rows: []rows.Row{row}}, wall, func(q *Input) {
					q.Zone = time.UTC
					q.Params.Seen = &[]string{ref}
					q.Params.LastReads = []wire.SurfaceLastRead{{MemberID: ref, At: wall.Add(-3 * day)}}
				})
				cards["saved:"+row.ID] = result.Widget.Rows[0].Card
			}
		case "waiting":
			b := &builder{in: Input{Projection: scene.Projection, Now: now, Params: params(), Zone: time.UTC}}
			cards[scene.Name] = b.card(b.members()[0])
		case "spent_today":
			for _, row := range scene.Surfaces.Widget.Rows {
				if row.MemberID == "0000000000000001" {
					cards[scene.Name] = row.Card
				}
			}
		}
	}
	wallet := project(sub{tool: "deepseek", age: 80 * time.Minute, failed: "network", balance: ptr(18.46), keepUntil: in(day)})
	// The calendar and capture tests use the priced part of their own daily buckets.
	paid := project(sub{tool: "deepseek", key: true}, sub{tool: "deepseek", balance: ptr(18.46)})
	ref := *paid.Rows[0].Accounts[0].SubscriptionRef
	for name, week := range map[string]float64{"spent_capture": 1200, "spent_partial": 3.4} {
		cards[name] = provedAt(paid, now, func(q *Input) {
			q.SpentToday = map[string]float64{ref: 3.4}
			q.SpentSevenDays = map[string]float64{ref: week}
		}).Widget.Rows[0].Card
	}
	cards["spent_none"] = provedAt(paid, now).Widget.Rows[0].Card
	cards["kept-balance"] = provedAt(wallet, now, func(q *Input) { q.Zone = time.FixedZone("wallet capture", 7*60) }).Widget.Rows[0].Card
	flash, pro := model("Flash", 80), model("Pro", 20)
	flash.ResetsAt, pro.ResetsAt = in(58*hour), in(58*hour)
	add("models", sub{tool: "antigravity", windows: []rows.WindowInput{flash, judged(pro)}})
	add("modelsOld", sub{tool: "antigravity", age: 30 * time.Minute, windows: []rows.WindowInput{flash, pro}})
	empty := &builder{in: Input{Now: now, Zone: time.UTC, Params: params()}}
	cards["modelsNone"] = empty.card(member{name: same("Models")})
	// The menu-withdrawal fixture gives its card a distinctive sentence
	// so retained menu items can be checked after the clear.
	cards["privateMenu"] = empty.card(member{name: text("引擎行", "Engine-only row"),
		row: rows.Row{Reason: rows.Reason{Text: text("引擎原因", "Engine-only reason")}}})
	cards["expiredMenu"] = empty.card(member{name: same("Codex"),
		row: rows.Row{Reason: rows.Reason{Text: text("引擎到期原因", "Engine expiry reason")}}})
	first := project(sub{tool: "codex", windows: []rows.WindowInput{week(60, 3*day)}})
	first.Rows[0].State, first.Rows[0].Reason = rows.StatePending, rows.Reason{Code: rows.CodeNotReadYet, Text: text("还没读过", "Waiting for the first reading")}
	unread := &first.Rows[0].Accounts[0]
	unread.ValueState, unread.ObservedAt, unread.Windows, unread.QuotaDisplay = rows.ValueStateNone, nil, nil, []rows.QuotaDisplay{{State: rows.QuotaStateNone}}
	cards["loading"] = provedAt(first, now, func(q *Input) { q.Params.Seen = &[]string{*unread.SubscriptionRef} }).Widget.Rows[0].Card
	// The window has passed its reset and a banked reset its end; the credit balance stays, marked as old.
	lapsed := project(sub{tool: "codex", age: 6 * hour, windows: []rows.WindowInput{five(42.5, -hour)}, credits: credits(12.5, "credits", "")})
	lapsed.Rows[0].State, lapsed.Rows[0].Accounts[0].ValueState = rows.StateStale, rows.ValueStateRetained
	lapsed.Rows[0].Accounts[0].ResetCards = &rows.ResetCards{State: rows.ResetCardComplete, Count: ptr(1), EarliestExpiresAt: in(-hour)}
	cards["keptCredits"] = provedAt(lapsed, now).Widget.Rows[0].Card
	for name, s := range map[string]sub{
		"unknown":          {windows: []rows.WindowInput{early, weekly}},
		"paidEarlyUnknown": {windows: []rows.WindowInput{full(five(0, hour)), weeklyEarly}},
		"bothEarlyUnknown": {windows: []rows.WindowInput{early, weeklyEarly}},
	} {
		s.tool = "codex"
		p := project(s)
		b := &builder{in: Input{Projection: p, Now: now, Params: params(), Zone: time.UTC}}
		m := b.members()[0]
		for i := range m.account.Windows {
			w := &m.account.Windows[i]
			if name == "unknown" && w.Role == rows.RoleSession || name != "unknown" && w.Role == rows.RoleWeekly {
				w.ResetsAt = nil
			}
		}
		cards[name] = b.card(m)
		if name == "bothEarlyUnknown" {
			b.in.Now = *in(10 * time.Minute)
			cards["previewUnknown"] = b.card(b.previewed(m, now))
		}
	}
	pro.RemainingPercent = ptr(0.0)
	p := project(sub{tool: "antigravity", windows: []rows.WindowInput{flash, pro}})
	cards["modelsSpent"] = provedAt(p, now).Widget.Rows[0].Card
	for name, delay := range map[string]time.Duration{"modelsBefore": 57 * hour, "modelsAfter": 59 * hour} {
		cards[name] = provedAt(p, now, func(q *Input) { q.Params.At = in(delay) }).Widget.Rows[0].Card
	}
	// #4698: between two resets the preview names the model that is still short.
	sooner, later := model("Pro", 0), model("Flash", 20)
	sooner.ResetsAt, later.ResetsAt = in(2*hour), in(4*hour)
	apart := project(sub{tool: "antigravity", windows: []rows.WindowInput{later, sooner}})
	cards["modelsApart"] = provedAt(apart, now).Widget.Rows[0].Card
	for name, delay := range map[string]time.Duration{"modelsBetweenResets": 3 * hour, "modelsAfterResets": 5 * hour} {
		cards[name] = provedAt(apart, now, func(q *Input) { q.Params.At = in(delay) }).Widget.Rows[0].Card
	}
	// The legacy presenter tests supply the engine's words for each source.
	// A first failure has no subscription or quota, even when the legacy
	// snapshot has a connection locator. Never pass its diagnostic prose on.
	for _, source := range []rows.SourceState{
		{ToolID: "claude", Status: "unavailable", Reason: "parse_error"},
		{ToolID: "claude", Status: "unavailable", Reason: "timeout"},
		{ToolID: "claude", Status: "consent_required"},
		{ToolID: "grok", Status: "error", Reason: "reader_error"},
		{ToolID: "amp", Status: "unavailable", Reason: "reader_error"},
		{ToolID: "grok", Status: "stale"},
		{ToolID: "grok", Status: "unsupported_schema"},
		{ToolID: "antigravity", Status: "pending"},
		{ToolID: "minimax", Status: "pending"},
		{ToolID: "qwen", Status: "pending"},
	} {
		tool := source.ToolID
		source.Source = "native:" + tool
		in := rows.Input{Now: now, Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
			Consents: []rows.ConsentRecord{{ToolID: tool, State: rows.ConsentAllowed}}, Sources: []rows.SourceState{source}}
		if tool == "claude" && source.Status == "consent_required" {
			in.KeychainBlocks = []rows.KeychainBlock{{ToolID: tool, Blocked: true, Status: "consent_required"}}
		}
		row := rows.Build(in).Rows[0]
		switch source.Status {
		case "pending":
			row = project(sub{tool: tool, unread: true}).Rows[0]
		case "stale":
			row = project(sub{tool: tool, age: 2 * hour, windows: []rows.WindowInput{week(70, day)}}).Rows[0]
		}
		m := member{row: row, name: text(row.Name.ZH, row.Name.EN), account: rows.Account{ValueState: rows.ValueStateNone}}
		m.State = rows.QuotaStateFailed
		if row.State == rows.StatePending {
			m.State = rows.QuotaStateNone
		}
		b := &builder{in: Input{Now: now, Zone: time.UTC}}
		key := source.Reason
		if key == "" {
			key = source.Status
		}
		cards["native:"+tool+":"+key] = b.card(m)
	}
	// A full set of failure cards accompanies the shared bilingual cause list.
	// These synthetic rows have one weekly reading, just like CauseWordsTests.
	// The native cause fixture observes the week at 23:00 UTC on the previous day.
	b := &builder{in: Input{Now: time.Date(2026, 11, 16, 1, 0, 0, 0, time.UTC), Zone: time.UTC, Params: params()}}
	for _, provider := range providerdesc.All().Providers {
		seen := map[rows.Code]bool{}
		for _, code := range rows.ReaderFailures() {
			outcome, ok := rows.MapSignal(rows.SignalError, code)
			if !ok || seen[outcome.Code] || outcome.Code == rows.CodePolicyPending {
				continue
			}
			seen[outcome.Code] = true
			read := placeInput{code: code, consent: rows.ConsentAllowed, before: true, kept: hour}
			for _, apiKey := range []bool{false, true} {
				read.apiKey = apiKey
				row := placeProjection(provider.ID, read).Rows[0]
				last := row.Accounts[0].LastFailure
				if last == nil || last.Text == nil || last.NextStep == nil {
					continue
				}
				// A shared cause can name a different tool or key in its next step.
				key := "cause:" + string(last.Code) + ":" + last.Text.EN
				stepKey := key + ":" + last.NextStep.EN
				if cards[stepKey] != nil {
					continue
				}
				m := b.membersForCause(row)
				cards[stepKey] = b.card(m)
				m.left, m.window, m.Windows, m.account.Windows = nil, nil, nil, nil
				m.account.ObservedAt = nil
				cards["bare:"+stepKey] = b.card(m)
				// Generic permission, retry and missing-runtime fixtures use the default route.
				switch last.Code {
				case rows.CodeNetwork, rows.CodeTimeout, rows.CodeFileUnreadable, rows.CodeKeychainDenied, rows.CodeRuntimeMissing:
					if cards[key] == nil {
						cards[key], cards["bare:"+key] = cards[stepKey], cards["bare:"+stepKey]
					}
				}
				if last.Code == rows.CodeKeychainDenied && provider.ID == "claude" {
					m := b.membersForCause(row)
					m.row.State, m.row.Reason.Text = rows.StateNeedsKeychain, *last.Text
					m.row.Reason.Code = rows.CodeKeychainDenied
					m.row.NextStep = &rows.NextStep{Text: *last.NextStep}
					cards["claudeKeychain"] = b.card(m)
					m.row.Reason.Code = rows.CodeKeychainUnset
					cards["keychainAfterTimeout"] = b.card(m)
				}
			}
		}
	}
	for key, card := range cards {
		if card == nil {
			panic("missing test projection: " + key)
		}
	}
	return cards
}

// The native tests look up a kept reading by cause and step. A shared sentence
// must still lead to each tool's own instructions, including a refused key.
func TestHoverCardsMatchEverySharedCauseAndStep(t *testing.T) {
	data, err := os.ReadFile(causesPath)
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Causes         []causeWord
		KeyRouteCauses []causeWord
	}
	if err := json.Unmarshal(data, &table); err != nil {
		t.Fatal(err)
	}
	cards := hoverCards()
	for _, word := range append(table.Causes, table.KeyRouteCauses...) {
		key := "cause:" + string(word.Code) + ":" + word.Text.EN + ":" + word.NextStep.EN
		card := cards[key]
		if cards["bare:"+key] == nil {
			t.Errorf("missing bare card for %s", key)
		}
		want := stepBeside(rows.Failure{NextStep: &word.NextStep}, word.Text)
		if card == nil || card.Cause != word.Text || card.Guidance != want {
			t.Errorf("%v %s: card %+v, want cause %+v and step %+v", word.Tools, word.Code, card, word.Text, want)
		}
	}
}

// The hover headline uses the same rounded gap as the engine's quota headline.
func TestHoverEarlyGapAndReadingAgeWords(t *testing.T) {
	for _, tc := range []struct {
		gap    time.Duration
		en, zh string
	}{
		{20 * time.Minute, "20 min", "20 分钟"},
		{5 * hour, "5 h", "5 小时"},
		{day, "1 day", "1 天"},
		{3 * day, "3 days", "3 天"},
	} {
		card := at(project(plan("codex", runsOut(week(34, 4*day), 4*day-tc.gap))), now).Widget.Rows[0].Card
		want := text("! 周额度预计早用完约 "+tc.zh, "! Weekly out ~"+tc.en+" early")
		if card.Conclusion != want {
			t.Errorf("%s: got %+v, want %+v", tc.gap, card.Conclusion, want)
		}
	}
	reset := at(project(plan("codex", runsOut(week(34, day), day))), now).Widget.Rows[0].Card
	if strings.HasPrefix(reset.Conclusion.EN, "! ") {
		t.Errorf("a run-out at reset is not early: %+v", reset.Conclusion)
	}
	old := at(project(sub{tool: "codex", age: 25 * time.Minute, windows: []rows.WindowInput{week(34, day)}}), now).Widget.Rows[0].Card
	if old.Basis != text("25 分钟前读到", "read 25 min ago") {
		t.Errorf("reading age: %+v", old.Basis)
	}
}

func TestHoverPreviewKeepsLiveReadingTime(t *testing.T) {
	p := project(sub{tool: "codex", age: time.Minute, windows: []rows.WindowInput{runsOut(five(9, 2*hour), 40*time.Minute)}})
	card := provedAt(p, now, func(q *Input) {
		q.Params.At = in(hour)
		q.Zone = time.FixedZone("local", -3*3600) // The preview crosses midnight.
	}).Widget.Rows[0].Card
	if want := text("1 分钟前更新", "Updated 1 min ago"); card.HeaderAge != want {
		t.Errorf("header: got %+v, want %+v", card.HeaderAge, want)
	}
	if want := text("上次成功 23:29", "last ok 23:29"); card.LastOK != want {
		t.Errorf("last read: got %+v, want %+v", card.LastOK, want)
	}
	if want := text("5时额已用完，1时后恢复", "5-hour used up, back in 1h"); card.Conclusion != want {
		t.Errorf("preview: got %+v, want %+v", card.Conclusion, want)
	}
}

func TestHoverKeepsDuplicateNamesAndTheAccountsOwnReadingTime(t *testing.T) {
	p := project(
		sub{tool: "codex", age: 37 * time.Minute, windows: []rows.WindowInput{week(75, day)}},
		sub{tool: "codex", age: 23 * time.Minute, windows: []rows.WindowInput{week(55, day)}},
	)
	row := &p.Rows[0]
	row.Name = rows.Name{ZH: "工具", EN: "Tool"}
	row.Accounts[0].Windows[0].Source = ptr(rows.WindowSourceRuntime)
	row.Accounts[0].Windows[0].ObservedAt = in(-11 * time.Minute)
	row.Accounts[1].Windows[0].Source = nil
	row.Accounts[1].Windows[0].ObservedAt = in(-37 * time.Minute)
	s := provedAt(p, now, func(q *Input) {
		q.Params.Aliases = []wire.SurfaceAlias{{MemberID: *row.Accounts[1].SubscriptionRef, Alias: " Work "}}
	})
	first, second := s.Widget.Rows[0].Card, s.Widget.Rows[1].Card
	if first.Name != text("工具", "Tool") || second.Name != text("工具 · Work", "Tool · Work") ||
		first.Basis != text("11 分钟前读到", "read 11 min ago") || second.Basis != text("23 分钟前读到", "read 23 min ago") {
		t.Fatalf("first %+v, second %+v", first, second)
	}
}

func TestUnverifiedMembersHaveCardsWithoutFigures(t *testing.T) {
	p := project(
		sub{tool: "codex", windows: []rows.WindowInput{week(70, day)}},
		sub{tool: "codex", windows: []rows.WindowInput{week(20, day)}, credits: credits(15, "credits", "")},
		sub{tool: "codex", windows: []rows.WindowInput{week(30, day)}, reserve: 1},
		sub{tool: "codex", windows: []rows.WindowInput{week(40, day)}},
	)
	a := p.Rows[0].Accounts
	a[1].SubscriptionRef, a[2].SubscriptionRef, a[3].SubscriptionRef = nil, nil, nil
	a[3].Route = rows.RouteRuntimeRPC
	s := provedAt(p, now)
	for i, tile := range s.Widget.Rows {
		c := tile.Card
		if i == 0 || i == 3 {
			if c == nil || len(c.Windows) != 1 {
				t.Fatalf("member %d lost its own reading: %+v", i, c)
			}
			continue
		}
		if c == nil || len(c.Windows) != 0 || c.MainWindowID != "" || c.HoverReserve != nil || c.Reserve != nil ||
			c.Balance != (rows.Text{}) || c.LastOK != (rows.Text{}) || c.Basis != (rows.Text{}) ||
			c.Conclusion != text("还没有额度读数", "No quota reading") || strings.Contains(c.MenuLine.EN, "%") {
			t.Fatalf("member %d: %+v", i, c)
		}
	}
}

func TestTwoAccountsOfOneToolKeepTheirOwnReasonInBothLanguages(t *testing.T) {
	p := project(
		sub{tool: "codex", age: 2 * hour, windows: []rows.WindowInput{week(34, day)}, failed: "network"},
		sub{tool: "codex", age: 2 * hour, windows: []rows.WindowInput{week(84, day)}, failed: "login_expired"},
	)
	if len(p.Rows) != 1 || len(p.Rows[0].Accounts) != 2 {
		t.Fatal("expected one provider with two accounts")
	}
	s := at(p, now, func(q *Input) {
		q.Params.Basis = wire.SurfaceBasisUsed
		q.Params.Order = []string{*p.Rows[0].Accounts[1].SubscriptionRef, *p.Rows[0].Accounts[0].SubscriptionRef}
	})
	for i, tile := range s.Widget.Rows {
		account := p.Rows[0].Accounts[1-i]
		want := *account.LastFailure.Text
		other := *p.Rows[0].Accounts[i].LastFailure.Text
		glance := s.Glance.Rows[i]
		c := tile.Card
		if tile.MemberID != *account.SubscriptionRef || glance.MemberID != tile.MemberID ||
			tile.Reason == nil || *tile.Reason != want || glance.Reason == nil || *glance.Reason != want ||
			c == nil || c.Reason != want || c.Cause != want || !strings.Contains(c.MenuLine.EN, want.EN) ||
			!strings.Contains(c.MenuLine.ZH, want.ZH) || strings.Contains(c.MenuLine.EN, other.EN) || strings.Contains(c.MenuLine.ZH, other.ZH) {
			t.Fatalf("%s: Deck %+v, widget %+v, Glance %+v", tile.MemberID, want, tile, glance)
		}
	}
}

func (b *builder) membersForCause(row rows.Row) member {
	w := week(34, day)
	w.ResetsAt = ptr(b.in.Now.Add(day))
	p := projectAt(b.in.Now, sub{tool: "codex", windows: []rows.WindowInput{w}, age: 2 * hour, failed: "network"})
	b.in.Projection = p
	m := b.members()[0]
	m.account.LastFailure = row.Accounts[0].LastFailure
	m.row, m.State = row, rows.QuotaStateFailed
	m.name = text(row.Name.ZH, row.Name.EN)
	return m
}

func TestOverflowCardsKeepTheirOwnMenuAndWindow(t *testing.T) {
	var members []sub
	for i := 1; i <= 12; i++ {
		members = append(members, sub{tool: "codex", ref: fmt.Sprintf("%016x", i), windows: []rows.WindowInput{week(float64(i), day)}})
	}
	p := project(members...)
	widget := at(p, now).Widget
	if len(widget.Rows) != MaxSlots || widget.Rows[MaxSlots-1].Kind != wire.SurfaceRowRest || len(widget.RestRows) != 5 {
		t.Fatalf("visible %d, behind +N %d", len(widget.Rows), len(widget.RestRows))
	}
	for i, row := range widget.RestRows {
		n := i + MaxSlots
		if row.MemberID != members[n-1].ref || row.Card == nil || !strings.Contains(row.Card.MenuLine.EN, fmt.Sprintf("%d%%", n)) ||
			len(row.Card.Windows) != 1 || *row.Card.Windows[0].RemainingFraction != float64(n)/100 {
			t.Fatalf("row %d: %+v", n, row)
		}
	}
}

func TestHoverAndMenuUseTheSameSubscriptionAsTheTileGlanceAndDeck(t *testing.T) {
	restricted := five(38, hour)
	restricted.Limit, restricted.Pool = "code_review", "code_review"
	count := mcp(5, hour)
	count.MCPRemaining = ptr(int64(3))
	// The Deck reads the row and the account's verdict. The two compact
	// faces may draw a number instead of the sentence, but the reason and
	// the two languages must still belong to that same account.
	for _, tc := range []struct {
		name  string
		sub   sub
		state rows.QuotaState
		tile  wire.SurfaceTile
	}{
		{"current", plan("codex", week(34, day)), rows.QuotaStateNormal, wire.SurfaceTileNormal},
		{"judged to last", lasting("codex"), rows.QuotaStateNormal, wire.SurfaceTileNormal},
		{"restricted pool", plan("codex", restricted), rows.QuotaStateNormal, wire.SurfaceTileNothing},
		{"kept restricted pool", sub{tool: "codex", age: hour, windows: []rows.WindowInput{restricted}}, rows.QuotaStateStale, wire.SurfaceTileNothing},
		{"kept without reset", sub{tool: "codex", age: hour, windows: []rows.WindowInput{noReset(five(30, hour))}}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"kept beside unproved window", sub{tool: "codex", age: hour, windows: []rows.WindowInput{noReset(five(30, hour)), week(60, day)}}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"MCP calls only", plan("zai", count), rows.QuotaStateNormal, wire.SurfaceTileNothing},
		{"MCP calls beside quota", plan("zai", count, week(60, day)), rows.QuotaStateNormal, wire.SurfaceTileNormal},
		{"expired recent reading", sub{tool: "codex", age: 5 * time.Minute, windows: []rows.WindowInput{five(30, -hour)}}, rows.QuotaStateNone, wire.SurfaceTileNothing},
		{"kept credits", sub{tool: "codex", age: hour, windows: []rows.WindowInput{week(34, day)}, credits: credits(12.5, "credits", "")}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"kept model", sub{tool: "antigravity", age: hour, windows: []rows.WindowInput{model("Flash", 80), model("Pro", 20)}}, rows.QuotaStateStale, wire.SurfaceTileNothing},
		{"early", plan("codex", runsOut(week(34, day), hour)), rows.QuotaStateRunsOut, wire.SurfaceTileNormal},
		{"spent", plan("codex", week(0, day)), rows.QuotaStateUsedUp, wire.SurfaceTileUsedUp},
		{"overage", plan("codex", full(week(0, day))), rows.QuotaStateNormal, wire.SurfaceTilePaidUse},
		{"stale", sub{tool: "codex", windows: []rows.WindowInput{week(34, day)}, age: 2 * hour}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"kept", sub{tool: "codex", windows: []rows.WindowInput{week(34, day)}, age: 2 * hour, failed: "network"}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"action", sub{tool: "codex", windows: []rows.WindowInput{week(34, day)}, age: 2 * hour, failed: "login_expired"}, rows.QuotaStateFailed, wire.SurfaceTileKept},
		{"unreadable", sub{tool: "codex", before: true, failed: "login_expired"}, rows.QuotaStateFailed, wire.SurfaceTileUnreadable},
		{"unreadable permission", sub{tool: "codex", before: true, failed: "file_unreadable"}, rows.QuotaStateFailed, wire.SurfaceTileUnreadable},
		{"keychain", sub{tool: "claude", before: true, failed: "keychain_denied"}, rows.QuotaStateFailed, wire.SurfaceTileUnreadable},
		{"no reset", plan("codex", noReset(week(0, day))), rows.QuotaStateUsedUp, wire.SurfaceTileUsedUp},
		{"daily", plan("codex", window("daily", day, 60, hour)), rows.QuotaStateNormal, wire.SurfaceTileNormal},
		{"monthly", plan("cursor", month(30, 3*day)), rows.QuotaStateNormal, wire.SurfaceTileNormal},
		{"weekly and session", codexOut, rows.QuotaStateUsedUp, wire.SurfaceTileUsedUp},
		{"model only", plan("antigravity", model("Flash", 80), model("Pro", 20)), rows.QuotaStateNormal, wire.SurfaceTileNothing},
		{"model spent", plan("antigravity", model("Flash", 80), model("Pro", 0)), rows.QuotaStateNormal, wire.SurfaceTileNothing},
		{"MCP only", plan("zai", mcp(0, 3*day)), rows.QuotaStateNormal, wire.SurfaceTileNothing},
		{"MCP count remaining", plan("zai", mcp(40, 3*day)), rows.QuotaStateNormal, wire.SurfaceTileNothing},
		{"MCP failed", sub{tool: "zai", windows: []rows.WindowInput{mcp(40, 3*day)}, failed: "login_expired"}, rows.QuotaStateFailed, wire.SurfaceTileUnreadable},
		{"MCP expired", sub{tool: "zai", windows: []rows.WindowInput{mcp(40, 3*day)}, age: 2 * hour}, rows.QuotaStateStale, wire.SurfaceTileNothing},
		{"spare reset only", sub{tool: "codex", reserve: 1, lapses: in(day)}, rows.QuotaStateNone, wire.SurfaceTileNothing},
		{"credits only", sub{tool: "codex", credits: credits(20, "credits", "")}, rows.QuotaStateNormal, wire.SurfaceTileNothing},
		{"MCP beside quota", plan("zai", mcp(0, 3*day), week(60, day)), rows.QuotaStateNormal, wire.SurfaceTileNormal},
		{"wallet", wallet, rows.QuotaStateNormal, wire.SurfaceTileAmount},
		{"empty wallet", sub{tool: "deepseek", balance: ptr(0.0)}, rows.QuotaStateUsedUp, wire.SurfaceTileAmount},
		{"old wallet", sub{tool: "deepseek", age: 2 * hour, balance: ptr(18.46), keepUntil: in(day)}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"kept wallet", sub{tool: "deepseek", age: 2 * hour, balance: ptr(18.46), keepUntil: in(day), failed: "network"}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"expired window", sub{tool: "codex", age: 6 * hour, windows: []rows.WindowInput{five(30, -hour)}}, rows.QuotaStateNone, wire.SurfaceTileNothing},
		{"expired wallet", sub{tool: "deepseek", age: 2 * hour, balance: ptr(18.46), keepUntil: in(-hour)}, rows.QuotaStateNone, wire.SurfaceTileNothing},
		{"pay as you go", sub{tool: "deepseek", key: true}, rows.QuotaStateNone, wire.SurfaceTileNothing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := project(tc.sub)
			s := at(p, now)
			row := p.Rows[0]
			if tc.name == "pay as you go" {
				// This existing scene has today's spend beside another
				// account of the same provider that has a wallet.
				scene := sceneNamed(t, "spent_today")
				s = scene.Surfaces
				row = scene.Projection.Rows[slices.IndexFunc(scene.Projection.Rows, func(r rows.Row) bool {
					return r.ID == tc.sub.tool
				})]
			}
			account := row.Accounts[0]
			deck := account.QuotaDisplay[0]
			find := func(form string, list []wire.SurfaceRow) wire.SurfaceRow {
				i := slices.IndexFunc(list, func(r wire.SurfaceRow) bool { return r.MemberID == *account.SubscriptionRef })
				if i < 0 {
					t.Fatalf("%s: missing %s", form, *account.SubscriptionRef)
				}
				return list[i]
			}
			tile, glance := find("widget", s.Widget.Rows), find("Glance", s.Glance.Rows)
			c := tile.Card
			if deck.State != tc.state || tile.Tile != tc.tile || c == nil || tile.MemberID != glance.MemberID || tile.MemberID != *account.SubscriptionRef {
				t.Fatalf("Deck %+v, widget %+v, Glance %+v", deck, tile, glance)
			}
			main := deck.LimitingWindowID
			if tc.tile == wire.SurfaceTilePaidUse {
				main = deck.Cells[1].WindowID
			}
			if deck.Headline != nil {
				main = deck.Headline.WindowID
			}
			// The card omits unproved windows and a kept model's headline stands alone.
			if tc.name == "kept model" || tc.name == "kept restricted pool" || tc.name == "kept without reset" {
				main = ""
			}
			if tc.name == "kept beside unproved window" {
				main = "weekly:604800:main:main"
			}
			if c.MainWindowID != main || c.Conclusion.EN == "" || c.Conclusion.ZH == "" {
				t.Fatalf("card %+v, Deck %+v", c, deck)
			}
			reason := row.Reason.Text
			if tc.sub.failed != "" {
				reason = *account.LastFailure.Text
				if c.Cause != reason || tile.Speech.NextStep != c.NextStep || glance.Tooltip == nil ||
					!strings.Contains(glance.Tooltip.EN, reason.EN) || !strings.Contains(glance.Tooltip.ZH, reason.ZH) ||
					(c.Balance == (rows.Text{}) && (!strings.Contains(c.Conclusion.EN+c.Basis.EN, reason.EN) || !strings.Contains(c.Conclusion.ZH+c.Basis.ZH, reason.ZH))) {
					t.Fatalf("failure %+v, card %+v, tooltip %+v", reason, c, glance.Tooltip)
				}
			}
			if tile.Reason == nil || glance.Reason == nil || *tile.Reason != reason || *glance.Reason != reason || c.Reason != reason {
				t.Fatalf("Deck %+v, widget %+v, Glance %+v, hover %+v", reason, tile.Reason, glance.Reason, c.Reason)
			}
			for _, line := range []rows.Text{c.MenuLine, c.UsedMenuLine} {
				if !strings.Contains(line.EN, reason.EN) || !strings.Contains(line.ZH, reason.ZH) {
					t.Fatalf("menu %+v, reason %+v", line, reason)
				}
			}
		})
	}
	// A missing subscription has no menu or card. The first-run Glance can
	// still explain the consent request, but it has no account to open.
	for _, tc := range []struct {
		name    string
		deck    rows.QuotaState
		tile    wire.SurfaceTile
		glance  wire.SurfaceState
		waiting bool
	}{
		{"waiting", rows.QuotaStateConsent, wire.SurfaceTileAdd, wire.SurfaceConsent, true},
		{"loading", rows.QuotaStateNone, wire.SurfaceTileReading, wire.SurfaceLoading, false},
		{"nothing_to_show", rows.QuotaStateNone, wire.SurfaceTileAdd, wire.SurfaceEmpty, false},
		{"all_hidden", rows.QuotaStateNormal, wire.SurfaceTileAdd, wire.SurfaceEmpty, false},
		{"empty", "", wire.SurfaceTileAdd, wire.SurfaceEmpty, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scene := sceneNamed(t, tc.name)
			s := scene.Surfaces
			if s.Glance.State != tc.glance || len(s.Widget.Rows) != 1 || s.Widget.Rows[0].Tile != tc.tile ||
				s.Widget.Rows[0].Card != nil || len(s.Widget.RestRows) != 0 {
				t.Fatalf("widget %+v, Glance %+v", s.Widget, s.Glance)
			}
			for _, row := range scene.Projection.Rows {
				timeline := row.QuotaDisplay
				if len(row.Accounts) != 0 {
					timeline = row.Accounts[0].QuotaDisplay
				}
				if len(timeline) == 0 || timeline[0].State != tc.deck {
					t.Fatalf("%s: Deck %+v", row.ID, timeline)
				}
				i := slices.IndexFunc(s.Glance.Rows, func(r wire.SurfaceRow) bool { return r.RowID == row.ID })
				if tc.waiting {
					if i < 0 || s.Glance.Rows[i].Reason == nil || *s.Glance.Rows[i].Reason != row.Reason.Text {
						t.Fatalf("%s: Deck %+v, Glance %+v", row.ID, row.Reason, s.Glance.Rows)
					}
				} else if i >= 0 {
					t.Fatalf("%s: unexpected Glance row", row.ID)
				}
			}
		})
	}
}

// #4697: an old month keeps its own reading time also where no quota is left above it. A card that is old as a whole
// greys and dates the amount in its headline instead.
func TestOldMonthlyAmountWithoutAQuotaAboveIt(t *testing.T) {
	month := rows.WindowInput{Kind: "monthly", Limit: "credits", UsedCredits: ptr(12.5), ResetsAt: in(12 * day), ObservedAt: in(-25 * time.Minute)}
	card := func(s sub) wire.SurfaceCard {
		t.Helper()
		return *cardOf(t, at(project(s), now))
	}
	// The account is read now, and its week has reset since: nothing dates the month but its own line.
	read := card(sub{tool: "codex", windows: []rows.WindowInput{week(70, -10*time.Minute), month}})
	if len(read.Windows) != 0 || read.Dimmed || read.OldMonthly == nil || read.OldMonthly.Text.EN != "Monthly use was 12.5 credits; read 25 min ago" {
		t.Fatalf("a month below no quota: %+v %+v", read, read.OldMonthly)
	}
	old := card(sub{tool: "codex", age: 25 * time.Minute, windows: []rows.WindowInput{week(70, -10*time.Minute), month}})
	if !old.Dimmed || old.OldMonthly != nil {
		t.Fatalf("a card old as a whole: %+v %+v", old, old.OldMonthly)
	}
}

// #4697: a card that is old as a whole is dated by the account's last reading. An amount read before that reading keeps
// its own line and time, so the card never dates it by the later one.
func TestOldMonthlyAmountReadBeforeTheAccount(t *testing.T) {
	month := rows.WindowInput{Kind: "monthly", Limit: "credits", UsedCredits: ptr(12.5), ResetsAt: in(12 * day), ObservedAt: in(-40 * time.Minute)}
	// A reply 15 minutes ago carried the week only, and the week has reset since. The plan may have no other window at all.
	for _, windows := range [][]rows.WindowInput{{week(70, -10*time.Minute), month}, {month}} {
		for _, failed := range []string{"", "network"} {
			got := *cardOf(t, at(project(sub{tool: "codex", age: 15 * time.Minute, failed: failed, windows: windows}), now))
			if len(got.Windows) != 0 || !got.Dimmed {
				t.Fatalf("%d windows, %q: not an old card without a quota: %+v", len(windows), failed, got)
			}
			if got.OldMonthly == nil || got.OldMonthly.Text != text("本月上次已用 12.5 点数；40 分钟前读到", "Monthly use was 12.5 credits; read 40 min ago") ||
				got.OldMonthly.Read != text("40 分钟前读到", "read 40 min ago") {
				t.Fatalf("%d windows, %q: %+v %+v", len(windows), failed, got.Conclusion, got.OldMonthly)
			}
			for _, said := range []rows.Text{got.Conclusion, got.Basis} {
				if strings.Contains(said.EN, "12.5") || strings.Contains(said.ZH, "12.5") {
					t.Fatalf("%d windows, %q: the amount under the account's time: %+v %+v", len(windows), failed, got.Conclusion, got.Basis)
				}
			}
		}
	}
}

func cardOf(t *testing.T, s wire.Surfaces) *wire.SurfaceCard {
	t.Helper()
	for _, row := range s.Widget.Rows {
		if row.Card != nil {
			return row.Card
		}
	}
	t.Fatalf("no card: %+v", s.Widget.Rows)
	return nil
}
