// SPDX-License-Identifier: MIT
package appserver

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestP241NoticeReplays(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	ref := "0123456789abcdef"
	scope := "codex.runtime_usage"
	settings := DesktopNoticeSettings{Enabled: true, Forecast: true, Expiring: true, Stale: true}
	expiry := now.Add(25 * time.Hour)
	account := rows.Account{SubscriptionRef: &ref, Route: rows.RouteRuntimeRPC, ValueState: rows.ValueStateCurrent,
		ObservedAt: &now, ResetCards: &rows.ResetCards{State: rows.ResetCardComplete,
			Items: []rows.ResetCardItem{{ID: "card", ExpiresAt: &expiry}}},
		Windows: []rows.Window{{ID: "weekly"}, {ID: "five_hour"}}}
	view := View{Stamp: Stamp{Epoch: "test"}, Scopes: []string{scope}, Consent: wire.ConsentFacts{
		Scopes: []wire.ConsentScope{{Scope: scope, Tool: "codex", Route: rows.RouteRuntimeRPC, State: wire.ConsentAllowed}}},
		Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, Accounts: []rows.Account{account}}}}}
	candidates := func(at time.Time) []noticeCandidate {
		// Each replay stands for a view built from a card reading taken at that moment.
		for _, a := range view.Projection.Rows[0].Accounts {
			a.ResetCards.Sources = []rows.ResetCardSource{{Source: rows.ResetCardCodexAccount, ObservedAt: at}}
		}
		return desktopNoticeCandidates(view, settings, at, nil)
	}
	marks := noticeMarks{}
	state := stepNotices(noticeState{}, marks, now, candidates(now))
	if len(state.active) != 0 || !state.next.Equal(now.Add(time.Hour)) {
		t.Fatalf("initial state = %+v", state)
	}
	leadAt := expiry.Add(-24 * time.Hour)
	beforeLead := leadAt.Add(-time.Nanosecond)
	if got := stepNotices(state, marks, beforeLead, candidates(beforeLead)); len(got.active) != 0 {
		t.Fatalf("notice before the 24-hour boundary: %+v", got.active)
	}
	if got := stepNotices(state, marks, leadAt, candidates(leadAt)); len(got.active) != 2 || got.active[0].Kind != DesktopNoticeExpiring {
		t.Fatalf("missing extra reset notice at the 24-hour boundary: %+v", got.active)
	}
	// Sleep across both moments. Both reasons still apply on wake.
	wake := now.Add(90 * time.Minute)
	state = stepNotices(state, marks, wake, candidates(wake))
	if len(state.active) != 2 || state.active[0].Kind != DesktopNoticeExpiring || state.active[1].Kind != DesktopNoticeStale ||
		state.active[0].Form != DesktopFormGlance || state.active[1].Form != DesktopFormDiagnostics ||
		state.active[0].Text.EN != "An extra reset is about to expire." || state.active[0].Text.ZH != "一次额外重置即将过期。" ||
		state.active[1].Text.EN != "Data has not been updated for one hour." || state.active[1].Text.ZH != "数据已一小时未更新。" {
		t.Fatalf("wake = %+v", state.active)
	}
	path := t.TempDir() + "/marks.json"
	if err := saveNoticeMarks(path, state.marks); err != nil {
		t.Fatal(err)
	}
	if got := stepNotices(noticeState{}, nil, wake, candidates(wake)); len(got.active) != 0 {
		t.Fatalf("first launch emitted already due notices: %+v", got.active)
	}
	restarted, err := loadNoticeMarks(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := stepNotices(noticeState{}, restarted, wake, candidates(wake)); len(got.active) != 0 {
		t.Fatalf("restart replayed notices: %+v", got.active)
	}
	if got := stepNotices(state, state.marks, expiry, candidates(expiry)); len(got.active) != 1 || got.active[0].Kind != DesktopNoticeStale {
		t.Fatalf("expiry did not cancel card: %+v", got.active)
	}
	correctedExpiry := expiry.Add(15 * time.Minute)
	card := &view.Projection.Rows[0].Accounts[0].ResetCards.Items[0]
	card.ExpiresAt = &correctedExpiry
	if got := stepNotices(state, state.marks, wake, candidates(wake)); len(got.active) != 2 || got.active[0].ID != state.active[0].ID {
		t.Fatalf("corrected expiry changed the notice for the same card: %+v", got.active)
	}
	card.ExpiresAt = &expiry
	if got := stepNotices(stepNotices(noticeState{}, nil, now, candidates(now)), nil, expiry, candidates(expiry)); len(got.active) != 1 {
		t.Fatalf("sleep past expiry = %+v", got.active)
	}
	if got := stepNotices(state, state.marks, now, candidates(now)); len(got.active) != 0 ||
		len(stepNotices(got, got.marks, wake, candidates(wake)).active) != 0 {
		t.Fatal("clock rollback replayed a notice")
	}
	settings.HiddenSubscriptions = []string{ref}
	if got := stepNotices(state, state.marks, wake, candidates(wake)); len(got.active) != 0 {
		t.Fatal("hidden account still has a notice")
	}
	settings.HiddenSubscriptions = nil
	view.Scopes = nil
	if got := stepNotices(state, state.marks, wake, candidates(wake)); len(got.active) != 0 {
		t.Fatal("withdrawn consent still has a notice")
	}
	view.Scopes = []string{scope}
	view.Projection.Rows[0].Accounts[0].ObservedAt = &wake
	if got := stepNotices(state, state.marks, wake, candidates(wake)); len(got.active) != 1 || got.active[0].Kind != DesktopNoticeExpiring {
		t.Fatal("fresh reading did not cancel stale notice")
	}
	savedAccounts := view.Projection.Rows[0].Accounts
	view.Projection.Rows[0].Accounts = nil
	if got := stepNotices(state, state.marks, wake, candidates(wake)); len(got.active) != 0 {
		t.Fatal("removed subscription still has a notice")
	}
	view.Projection.Rows[0].Accounts = savedAccounts
	settings.Enabled = false
	if got := stepNotices(state, state.marks, wake, candidates(wake)); len(got.active) != 0 {
		t.Fatal("switching off notifications did not cancel them")
	}
}

func TestP241_D889_SharedForecastReplay(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	reset, runout := now.Add(4*time.Hour), now.Add(2*time.Hour)
	ref, scope := "0123456789abcdef", "codex.runtime_usage"
	settings := DesktopNoticeSettings{Enabled: true, Forecast: true}
	remaining := 30.0
	window := rows.Window{ID: "weekly", ResetsAt: &reset, Current: true, ValidUntil: &runout, RemainingPercent: &remaining}
	short := window
	short.ID = "five_hour"
	view := View{Stamp: Stamp{Epoch: "test"}, Scopes: []string{scope}, Consent: wire.ConsentFacts{
		Scopes: []wire.ConsentScope{{Scope: scope, Tool: "codex", Route: rows.RouteRuntimeRPC, State: wire.ConsentAllowed}}},
		Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, State: rows.StateFresh, Accounts: []rows.Account{{
			Route: rows.RouteRuntimeRPC, SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{window, short}, QuotaDisplay: noticeTestDisplay(window, short),
		}}}}}}
	rule := func(_ quota.Report, _ rows.Row, _ rows.Account, w rows.Window, clock time.Time) []DesktopPaceFact {
		if !clock.After(now) || w.ID == "five_hour" && clock.After(now.Add(time.Second)) {
			return nil
		}
		return []DesktopPaceFact{{Key: DesktopPaceTooFast, UsedPercent: 70, DaysBegun: 2, RunsOutAt: &runout, ValidUntil: runout}}
	}
	state := stepNotices(noticeState{}, nil, now, desktopNoticeCandidates(view, settings, now, rule))
	tick := now.Add(time.Second)
	state = stepNotices(state, state.marks, tick, desktopNoticeCandidates(view, settings, tick, rule))
	if len(state.active) != 1 || state.active[0].WindowID == "" || state.active[0].UsedPercent == nil ||
		state.active[0].Text.EN == "" || state.active[0].Text.ZH == "" {
		t.Fatalf("shared forecast = %+v", state.active)
	}
	shifted := reset.Add(time.Minute)
	view.Projection.Rows[0].Accounts[0].Windows[0].ResetsAt = &shifted
	view.Projection.Rows[0].Accounts[0].Windows[1].ResetsAt = &shifted
	later := tick.Add(time.Second)
	if got := stepNotices(state, state.marks, tick, desktopNoticeCandidates(view, settings, tick, rule)); len(got.active) != 1 ||
		got.active[0].ID != state.active[0].ID {
		t.Fatalf("reset estimate changed the episode: %+v", got.active)
	}
	if got := stepNotices(state, state.marks, later, desktopNoticeCandidates(view, settings, later, nil)); len(got.active) != 0 {
		t.Fatal("forecast survived withdrawal of shared rule")
	}
	if got := stepNotices(state, state.marks, shifted, desktopNoticeCandidates(view, settings, shifted, rule)); len(got.active) != 0 {
		t.Fatal("forecast survived its reset")
	}
}

func TestP241_D889_ProductionForecastEpisode(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	validUntil := now.Add(40 * time.Minute)
	weeklyReset := now.Add(5*24*time.Hour + time.Hour)
	shortReset, runout := now.Add(3*time.Hour), now.Add(2*time.Hour)
	weeklyDuration, shortDuration := int64(7*24*3600), int64(5*3600)
	weeklyLeft, shortLeft := 80.0, 80.0
	window := rows.Window{ID: "weekly", Role: rows.RoleWeekly, PoolKey: "main", ResetMode: rows.ResetModeFixed, Current: true,
		DurationSeconds: &weeklyDuration, RemainingPercent: &weeklyLeft, ResetsAt: &weeklyReset, ObservedAt: &now, ValidUntil: &validUntil}
	short := rows.Window{ID: "five_hour", Role: rows.RoleSession, PoolKey: "main", ResetMode: rows.ResetModeFixed, Current: true,
		DurationSeconds: &shortDuration, RemainingPercent: &shortLeft, ResetsAt: &shortReset, ObservedAt: &now, ValidUntil: &validUntil,
		Forecast: &rows.WindowForecast{Basis: "recent-rate", RunsOutAt: &runout}}
	ref, scope := "0123456789abcdef", "codex.runtime_usage"
	settings := DesktopNoticeSettings{Enabled: true, Forecast: true}
	view := View{Stamp: Stamp{Epoch: "test"}, Scopes: []string{scope}, Consent: wire.ConsentFacts{
		Scopes: []wire.ConsentScope{{Scope: scope, Tool: "codex", Route: rows.RouteRuntimeRPC, State: wire.ConsentAllowed}}},
		Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, State: rows.StateFresh, Accounts: []rows.Account{{
			Route: rows.RouteRuntimeRPC, SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{window, short}, QuotaDisplay: noticeTestDisplay(window, short),
		}}}}}}
	tick := func(state noticeState, at time.Time) noticeState {
		t.Helper()
		return stepNotices(state, state.marks, at, desktopNoticeCandidates(view, settings, at, DesktopQuotaPace))
	}
	state := tick(noticeState{}, now)
	if len(state.active) != 0 {
		t.Fatal("ordinary pace was not quiet")
	}
	at := now.Add(time.Minute)
	if got := DesktopQuotaPace(quota.Report{}, rows.Row{}, rows.Account{}, short, at); len(got) != 0 {
		t.Fatal("a five-hour window below half used produced a forecast")
	}
	shortLeft = 50
	if got := DesktopQuotaPace(quota.Report{}, rows.Row{}, rows.Account{}, short, at); len(got) != 1 ||
		got[0].Key != DesktopPaceFiveHour || !got[0].RunsOutAt.Equal(runout) {
		t.Fatalf("five-hour forecast at the 60-minute boundary = %+v", got)
	}
	runout = runout.Add(time.Second)
	if got := DesktopQuotaPace(quota.Report{}, rows.Row{}, rows.Account{}, short, at); len(got) != 0 {
		t.Fatal("a run-out less than an hour early produced a forecast")
	}
	weeklyLeft = 30
	state = tick(state, at)
	if len(state.active) != 1 || state.active[0].Form != DesktopFormDeck ||
		state.active[0].TextKey != DesktopPaceTooFast || state.active[0].DaysBegun == nil || *state.active[0].DaysBegun != 2 ||
		state.active[0].RunsOutAt == nil || state.active[0].Text.EN == "" || state.active[0].Text.ZH == "" {
		t.Fatalf("weekly forecast = %+v", state.active)
	}
	if got := tick(state, now.Add(rows.StaleHintAfter)); len(got.active) != 0 {
		t.Fatal("forecast survived the freshness boundary")
	}
	if got := tick(noticeState{}, at); len(got.active) != 0 {
		t.Fatal("first start replayed the forecast")
	}
}

func TestP241_NearlyOutWeeklyEpisode(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	validUntil := now.Add(40 * time.Minute)
	reset := now.Add(3*24*time.Hour + time.Hour)
	duration, left := int64(7*24*3600), 15.0
	window := rows.Window{ID: "weekly", Role: rows.RoleWeekly, PoolKey: "main", ResetMode: rows.ResetModeFixed, Current: true,
		DurationSeconds: &duration, RemainingPercent: &left, ResetsAt: &reset, ObservedAt: &now, ValidUntil: &validUntil}
	ref, scope := "0123456789abcdef", "codex.runtime_usage"
	settings := DesktopNoticeSettings{Enabled: true, Forecast: true}
	view := View{Stamp: Stamp{Epoch: "test"}, Scopes: []string{scope}, Consent: wire.ConsentFacts{
		Scopes: []wire.ConsentScope{{Scope: scope, Tool: "codex", Route: rows.RouteRuntimeRPC, State: wire.ConsentAllowed}}},
		Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, State: rows.StateFresh, Accounts: []rows.Account{{
			Route: rows.RouteRuntimeRPC, SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{window}, QuotaDisplay: noticeTestDisplay(window),
		}}}}}}
	tick := func(state noticeState, at time.Time) noticeState {
		t.Helper()
		return stepNotices(state, state.marks, at, desktopNoticeCandidates(view, settings, at, DesktopQuotaPace))
	}
	at := now.Add(time.Minute)
	view.Projection.Rows[0].Accounts[0].Windows[0].RemainingPercent = func() *float64 { v := 15.5; return &v }()
	state := tick(noticeState{}, now)
	if len(state.active) != 0 {
		t.Fatalf("more than 15%% left gave a nearly-out notice: %+v", state.active)
	}
	view.Projection.Rows[0].Accounts[0].Windows[0].RemainingPercent = &left
	state = tick(state, at)
	if len(state.active) != 1 || state.active[0].TextKey != DesktopPaceNearlyOut || state.active[0].Kind != DesktopNoticeForecast ||
		state.active[0].Form != DesktopFormDeck || state.active[0].WindowID != "weekly" {
		t.Fatalf("15%% left with more than a day to the reset = %+v", state.active)
	}
	if got := tick(state, reset.Add(-24*time.Hour)); len(got.active) != 0 {
		t.Fatalf("a reset 24 hours away kept the nearly-out notice: %+v", got.active)
	}
}

func TestP241_StaleAndOtherKindsAreOffUnlessTheClientTurnsThemOn(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	ref, scope := "0123456789abcdef", "codex.runtime_usage"
	expiry := now.Add(25 * time.Hour)
	account := rows.Account{SubscriptionRef: &ref, Route: rows.RouteRuntimeRPC, ValueState: rows.ValueStateCurrent, ObservedAt: &now,
		ResetCards: &rows.ResetCards{State: rows.ResetCardComplete, Items: []rows.ResetCardItem{{ID: "card", ExpiresAt: &expiry}},
			Sources: []rows.ResetCardSource{{Source: rows.ResetCardCodexAccount, ObservedAt: now}}}}
	view := View{Stamp: Stamp{Epoch: "test"}, Scopes: []string{scope}, Consent: wire.ConsentFacts{
		Scopes: []wire.ConsentScope{{Scope: scope, Tool: "codex", Route: rows.RouteRuntimeRPC, State: wire.ConsentAllowed}}},
		Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, Accounts: []rows.Account{account}}}}}
	later := now.Add(2 * time.Hour)
	at := func(settings DesktopNoticeSettings) []DesktopNotice {
		account.ResetCards.Sources[0].ObservedAt = now
		first := stepNotices(noticeState{}, nil, now, desktopNoticeCandidates(view, settings, now, DesktopQuotaPace))
		account.ResetCards.Sources[0].ObservedAt = later // the cards were read again, the quota was not
		return stepNotices(first, nil, later, desktopNoticeCandidates(view, settings, later, DesktopQuotaPace)).active
	}
	if got := at(DesktopNoticeSettings{Enabled: true}); len(got) != 0 {
		t.Fatalf("a client that sent no kind got notices: %+v", got)
	}
	if got := at(DesktopNoticeSettings{Expiring: true, Stale: true}); len(got) != 0 {
		t.Fatalf("the master switch off still delivered: %+v", got)
	}
	got := at(DesktopNoticeSettings{Enabled: true, Expiring: true})
	if len(got) != 1 || got[0].Kind != DesktopNoticeExpiring {
		t.Fatalf("stale arrived without its own switch: %+v", got)
	}
}

// A synthetic projection supplies the shared display's per-window verdicts.
func noticeTestDisplay(windows ...rows.Window) []rows.QuotaDisplay {
	var display rows.QuotaDisplay
	for _, w := range windows {
		display.Windows = append(display.Windows, rows.QuotaWindowDisplay{ID: w.ID, State: rows.QuotaStateNormal})
	}
	return []rows.QuotaDisplay{display}
}

// D889: the days begun grow with the clock, so the weekly pace can end while the reading is still fresh.
func TestP241_D889_WeeklyPaceEndsAtTheNextDayBegun(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	reset := now.Add(6*24*time.Hour + 5*time.Minute)
	duration, left := int64(7*24*3600), 60.0
	window := rows.Window{ID: "weekly", Role: rows.RoleWeekly, PoolKey: "main", ResetMode: rows.ResetModeFixed,
		DurationSeconds: &duration, RemainingPercent: &left, ResetsAt: &reset, ObservedAt: &now}
	// One day has begun until a full minute past the first day of the cycle: six minutes from now.
	boundary := now.Add(6 * time.Minute)
	before := DesktopQuotaPace(quota.Report{}, rows.Row{}, rows.Account{}, window, boundary.Add(-time.Second))
	if len(before) != 1 || before[0].Key != DesktopPaceTooFast || before[0].DaysBegun != 1 || !before[0].ValidUntil.Equal(boundary) {
		t.Fatalf("forecast before the second day = %+v", before)
	}
	if got := DesktopQuotaPace(quota.Report{}, rows.Row{}, rows.Account{}, window, boundary); len(got) != 0 {
		t.Fatalf("40%% used with two days begun is not too fast: %+v", got)
	}
}

// A reset card is unknown an hour after its source observed it, however fresh the account's quota is.
func TestP241_ExtraResetNoticeEndsWithItsCardSources(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	ref, scope := "0123456789abcdef", "codex.runtime_usage"
	settings := DesktopNoticeSettings{Enabled: true, Expiring: true}
	expiry, fresh := now.Add(24*time.Hour+30*time.Second), now.Add(time.Hour)
	older := rows.ResetCardSource{Source: rows.ResetCardCodexBar, ObservedAt: now.Add(-59 * time.Minute)}
	newer := rows.ResetCardSource{Source: rows.ResetCardCodexAccount, ObservedAt: now}
	cards := &rows.ResetCards{State: rows.ResetCardComplete, Items: []rows.ResetCardItem{{ID: "card", ExpiresAt: &expiry}},
		Sources: []rows.ResetCardSource{newer, older}}
	view := View{Stamp: Stamp{Epoch: "test"}, Scopes: []string{scope}, Consent: wire.ConsentFacts{
		Scopes: []wire.ConsentScope{{Scope: scope, Tool: "codex", Route: rows.RouteRuntimeRPC, State: wire.ConsentAllowed}}},
		Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, Accounts: []rows.Account{{
			SubscriptionRef: &ref, Route: rows.RouteRuntimeRPC, FreshUntil: &fresh, ResetCards: cards}}}}}}
	tick := func(state noticeState, at time.Time) noticeState {
		return stepNotices(state, state.marks, at, desktopNoticeCandidates(view, settings, at, nil))
	}
	due, stale := now.Add(30*time.Second), now.Add(time.Minute)
	state := tick(tick(noticeState{}, now), due)
	if len(state.active) != 1 || !state.active[0].ExpiresAt.Equal(stale) || !state.next.Equal(stale) {
		t.Fatalf("notice at the 24-hour boundary = %+v, next %v", state.active, state.next)
	}
	if got := tick(state, stale); len(got.active) != 0 {
		t.Fatalf("the notice outlived its oldest card source: %+v", got.active)
	}
	cards.Sources = nil
	if got := tick(tick(noticeState{}, now), due); len(got.active) != 0 {
		t.Fatalf("cards without a source gave a notice: %+v", got.active)
	}
}
