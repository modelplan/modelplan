package advise

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/lineup"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/resetevents"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

var now = time.Date(2026, 10, 14, 10, 0, 0, 0, time.UTC)

func f(v float64) *float64 { return &v }
func n(v int) *int         { return &v }
func at(d time.Duration) *time.Time {
	t := now.Add(d)
	return &t
}

func eff(key, label string, ability, cost float64) digest.Effort {
	return digest.Effort{Effort: key, Label: label, Ability: f(ability), Cost: f(cost), CostBasisID: "ref"}
}

func fixtureDigest() *digest.Digest {
	opus := digest.Model{ID: "claude-opus-5-5", Name: "Claude Opus 5.5", DeveloperID: "anthropic", Recommended: "medium",
		HarnessIDs: map[string][]string{"claude-code": {"claude-opus-5-5", "opus"}},
		Efforts:    []digest.Effort{eff("low", "Low", 60, 1), eff("medium", "Med", 70, 2), eff("high", "High", 74.8, 2.74), eff("xhigh", "XHigh", 78.5, 3.97), eff("max", "Max", 78, 7.6)}}
	sonnet := digest.Model{ID: "claude-sonnet-5-5", Name: "Claude Sonnet 5.5", DeveloperID: "anthropic", Recommended: "high",
		HarnessIDs: map[string][]string{"claude-code": {"claude-sonnet-5-5"}},
		Efforts:    []digest.Effort{eff("medium", "Med", 55, 0.8), eff("high", "High", 62, 1.1)}}
	resets := []json.RawMessage{
		json.RawMessage(`{"id":"r-fresh","provider":"openai","eventType":"direct_reset_reported_complete","status":"upstream-confirmed","publishedAt":"2026-10-14T08:00:00Z","url":"https://x.com/a"}`),
		json.RawMessage(`{"id":"r-old","provider":"openai","eventType":"direct_reset_reported_complete","status":"upstream-confirmed","publishedAt":"2026-10-12T08:00:00Z"}`),
		json.RawMessage(`{"id":"r-withdrawn","provider":"openai","eventType":"direct_reset_announced","status":"withdrawn","publishedAt":"2026-10-14T09:00:00Z"}`),
		json.RawMessage(`{"id":"r-grok","provider":"grok","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-10-14T09:00:00Z"}`),
	}
	mw := func(kind string, mult float64, prio int, from, to time.Duration) digest.MultiplierWindow {
		return digest.MultiplierWindow{Provider: "zhipu", Kind: kind, Models: []string{"GLM-5.3"}, PlanIDs: []string{"zhipu-cn-legacy"}, Multiplier: f(mult), Priority: prio,
			StartsAt: now.Add(from).Format(time.RFC3339), EndsAt: now.Add(to).Format(time.RFC3339), Status: "TENTATIVE"}
	}
	return &digest.Digest{
		Models: []digest.Model{opus, sonnet},
		Lineups: []digest.PublishedLineup{{DeveloperID: "anthropic", Lineup: lineup.Lineup{Members: []*lineup.Row{
			{ID: "claude-opus-5-5", Ability: 70, Tags: []string{"strongest"}}, {ID: "claude-sonnet-5-5", Ability: 62, Tags: []string{"best_value"}}}}}},
		Resets: resets,
		Multipliers: []digest.MultiplierWindow{
			mw("base", 1, 0, -2*time.Hour, 20*time.Hour), mw("peak", 3, 10, 30*time.Minute, 4*time.Hour),
		},
		MultiplierHorizon: &digest.MultiplierHorizon{Selection: "highest-priority-no-stacking", From: now.Add(-time.Hour).Format(time.RFC3339), To: now.Add(47 * time.Hour).Format(time.RFC3339)},
	}
}

func claude(effort string, used float64, resetIn time.Duration, windowMin int) quota.Account {
	a := quota.Account{Source: "claude-code", ObservedAt: now.Add(-time.Minute), Harness: &quota.Harness{Model: "claude-opus-5-5", Effort: effort},
		Subscription: &quota.Binding{Status: "verified", Ref: "account-a"},
		Windows:      []quota.Window{{Kind: "five_hour", UsedPercent: f(used), ResetsAt: at(resetIn), WindowMinutes: windowMin, ResetMode: "fixed", ObservedAt: now.Add(-time.Minute)}}}
	quota.Evaluate(&a, now)
	return a
}

func derive(t *testing.T, s *State, d *digest.Digest, as ...quota.Account) []Event {
	t.Helper()
	return Derive(Input{Report: quota.Report{Accounts: as}, Digest: d, State: s, Now: now})
}

// withoutPace drops the user-only pace warnings (WindowPace, WindowNear): tests of other hints
// assert that hint alone.
func withoutPace(es []Event) []Event {
	var out []Event
	for _, e := range es {
		if !IsPaceWarning(e.Type) {
			out = append(out, e)
		}
	}
	return out
}

func types(es []Event) []string {
	var out []string
	for _, e := range es {
		out = append(out, e.Type)
	}
	return out
}

func TestSurplusSoonStepsUpAndArmsSwitchBack(t *testing.T) {
	d, s := fixtureDigest(), Load(t.TempDir())
	es := derive(t, s, d, claude("medium", 30, 40*time.Minute, 300))
	if len(es) != 1 || es[0].Type != ResetSoonSurplus {
		t.Fatalf("events = %v", types(es))
	}
	st := es[0].Suggest
	if st.Action != "step_up" || st.Effort != "high" || *st.AbilityDelta != 4.8 || *st.CostRatio != 1.37 {
		t.Fatalf("suggest = %+v", st)
	}
	if len(s.Armed) != 1 || !s.Armed[0].ResetAt.Equal(now.Add(40*time.Minute)) {
		t.Fatalf("armed = %+v", s.Armed)
	}

	// 20 minutes after the reset the user is still on High: back to Med, which was ★ and in use.
	after := Derive(Input{Report: quota.Report{Accounts: []quota.Account{claudeAt("high", now.Add(60*time.Minute))}}, Digest: d, State: s, Now: now.Add(60 * time.Minute)})
	if len(after) != 1 || after[0].Type != SwitchBack || after[0].Suggest.Action != "switch_back" || after[0].Suggest.Effort != "medium" || !after[0].Suggest.Recommended {
		t.Fatalf("after reset = %+v", after)
	}
	// Already back on ★: nothing to say.
	if es := Derive(Input{Report: quota.Report{Accounts: []quota.Account{claudeAt("medium", now.Add(60*time.Minute))}}, Digest: d, State: s, Now: now.Add(60 * time.Minute)}); len(es) != 0 {
		t.Fatalf("at ★ after reset = %v", types(es))
	}
	// A day after the reset the armed window is dropped.
	s.prune(now.Add(25 * time.Hour))
	if len(s.Armed) != 0 {
		t.Fatalf("armed not pruned: %+v", s.Armed)
	}
}

// claudeAt is a fresh reading taken at t, right after the five-hour window restarted.
func claudeAt(effort string, t time.Time) quota.Account {
	r := t.Add(280 * time.Minute)
	a := quota.Account{Source: "claude-code", ObservedAt: t, Harness: &quota.Harness{Model: "claude-opus-5-5", Effort: effort},
		Subscription: &quota.Binding{Status: "verified", Ref: "account-a"},
		Windows:      []quota.Window{{Kind: "five_hour", UsedPercent: f(3), ResetsAt: &r, WindowMinutes: 300, ResetMode: "fixed", ObservedAt: t}}}
	quota.Evaluate(&a, t)
	return a
}

func TestSurplusAtTopEffortSuggestsNothingOrStrongerModel(t *testing.T) {
	d := fixtureDigest()
	// XHigh is the best-scoring effort (Max scores lower): nothing above it.
	es := derive(t, nil, d, claude("xhigh", 30, 40*time.Minute, 300))
	if es[0].Suggest.Action != "none" {
		t.Fatalf("xhigh: %+v", es[0].Suggest)
	}
	// On Sonnet's top effort the developer's strongest model is suggested.
	a := claude("high", 30, 40*time.Minute, 300)
	a.Harness.Model = "claude-sonnet-5-5"
	es = derive(t, nil, d, a)
	if st := es[0].Suggest; st.Action != "stronger_model" || st.Model != "claude-opus-5-5" || st.Effort != "medium" || *st.CostRatio != 1.82 {
		t.Fatalf("sonnet: %+v", st)
	}
}

func TestSurplusAnywhereInTheCycleSpendsAndOnPaceIsQuiet(t *testing.T) {
	// Usage far behind time (80% left, 47% of the window to go): room to spare, wherever the reset is.
	if es := derive(t, nil, fixtureDigest(), claude("medium", 20, 140*time.Minute, 300)); len(es) != 1 || es[0].Type != ResetSoonSurplus {
		t.Fatalf("slower than time = %v", types(es))
	}
	// On pace (45% left, 47% to go): nothing to say.
	if es := derive(t, nil, fixtureDigest(), claude("medium", 55, 140*time.Minute, 300)); len(es) != 0 {
		t.Fatalf("on pace = %v", types(es))
	}
}

func TestTightStepsDown(t *testing.T) {
	d := fixtureDigest()
	es := derive(t, nil, d, claude("high", 92, 2*time.Hour, 300))
	if len(es) != 1 || es[0].Type != WindowTight || es[0].Suggest.Effort != "medium" || *es[0].Suggest.CostRatio != 0.73 {
		t.Fatalf("high: %+v", es)
	}
	es = derive(t, nil, d, claude("medium", 92, 2*time.Hour, 300))
	if es[0].Suggest.Effort != "low" || *es[0].Suggest.AbilityDelta != -10 {
		t.Fatalf("medium: %+v", es[0].Suggest)
	}
}

func TestClaudeResetAdviceFreshness(t *testing.T) {
	a := claude("medium", 100, 3*time.Hour, 300)
	a.Via = "native"
	a.ObservedAt = now
	a.Cards = []quota.Card{{Kind: "full", Count: n(1), ExpiresAt: at(48 * time.Hour)}}
	a.ResetCards = &rows.ResetCards{
		State: rows.ResetCardComplete, Count: a.Cards[0].Count,
		Items:   []rows.ResetCardItem{{ID: strings.Repeat("a", 64), ExpiresAt: a.Cards[0].ExpiresAt}},
		Sources: []rows.ResetCardSource{{Source: rows.ResetCardClaudeAccount, ObservedAt: now}},
	}
	report := quota.Report{Accounts: []quota.Account{a}}
	check := func(attempt time.Time, wantCards bool) {
		t.Helper()
		report.EvaluatedAt = attempt
		in := rows.Input{
			Now:       attempt,
			Catalogue: []rows.CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
			Consents:  []rows.ConsentRecord{{ToolID: "claude", State: rows.ConsentAllowed}},
		}
		quota.AppendReportRows(&in, report, false)
		row := rows.Build(in).Rows[0].Accounts[0]
		wantState := rows.ResetCardUnknown
		if wantCards {
			wantState = rows.ResetCardComplete
		}
		if row.ResetCards.State != wantState {
			t.Fatalf("%s: row reset state %s", attempt, row.ResetCards.State)
		}
		es := Derive(Input{Report: report, Now: attempt})
		if len(es) == 0 || es[0].Type != WindowExhausted || es[0].Stale != report.Accounts[0].Stale {
			t.Fatalf("%s: lost exhausted window or stale marker: %+v", attempt, es)
		}
		var expiring, useCard bool
		for _, e := range es {
			expiring = expiring || e.Type == CardsExpiring
			useCard = useCard || e.Suggest != nil && e.Suggest.Action == "use_card"
		}
		if expiring != wantCards || useCard != wantCards {
			t.Errorf("%s: cards_expiring=%v use_card=%v, want both %v", attempt, expiring, useCard, wantCards)
		}
	}
	check(now, true)
	// The failed attempt retains the original inventory and observation.
	report.Sources = []quota.SourceStatus{{Source: "native:claude", ErrorCode: "http_5xx"}}
	report.Accounts[0].Stale = true
	check(now.Add(5*time.Minute), false)
	// A successful retry confirms the same grant.
	recovered := now.Add(20 * time.Minute)
	report.Sources = nil
	report.Accounts[0].ObservedAt = recovered
	report.Accounts[0].ResetCards.Sources[0].ObservedAt = recovered
	quota.Evaluate(&report.Accounts[0], recovered)
	check(recovered, true)
	deadline := recovered.Add(quota.ObservationFreshness)
	boundaries := Boundaries(Input{Report: report, Now: recovered})
	if len(boundaries) == 0 || !boundaries[0].Equal(deadline) {
		t.Fatalf("missing reset freshness deadline %s in %v", deadline, boundaries)
	}
	check(deadline, false)
}

func TestExhaustedSuggestsCardThenAllowanceBack(t *testing.T) {
	s := Load(t.TempDir())
	a := quota.Account{Source: "user", Plan: "zhipu-cn-pro", ObservedAt: now.Add(-time.Minute),
		Subscription: &quota.Binding{Status: "verified", Ref: "account-a"},
		Windows:      []quota.Window{{Kind: "five_hour", UsedPercent: f(100), ResetsAt: at(time.Hour), ResetMode: "fixed", ObservedAt: now.Add(-time.Minute)}},
		Cards:        []quota.Card{{Kind: "five_hour", Count: n(2), ExpiresAt: at(30 * time.Hour)}}}
	quota.Evaluate(&a, now)
	es := derive(t, s, nil, a)
	if types(es)[0] != WindowExhausted || es[0].Suggest.Action != "use_card" || es[1].Type != CardsExpiring {
		t.Fatalf("events = %+v", es)
	}
	later := now.Add(70 * time.Minute)
	quota.Evaluate(&a, later) // the old reading: pace reset_passed
	es = Derive(Input{Report: quota.Report{Accounts: []quota.Account{a}}, State: s, Now: later})
	if len(es) == 0 || es[0].Type != SwitchBack || es[0].Suggest.Action != "none" {
		t.Fatalf("after reset = %+v", es)
	}
}

func TestRateBoundaryWithinTheHour(t *testing.T) {
	a := quota.Account{Source: "user", Plan: "zhipu-cn-legacy", Windows: []quota.Window{}}
	quota.Evaluate(&a, now)
	es := derive(t, nil, fixtureDigest(), a)
	if len(es) != 1 || es[0].Type != PeakStartsSoon || *es[0].Rate.From != 1 || *es[0].Rate.To != 3 || *es[0].InMinutes != 30 || es[0].Rate.Status != "TENTATIVE" {
		t.Fatalf("events = %+v", es)
	}
	// Inside the peak, its end is an off-peak boundary.
	es = Derive(Input{Report: quota.Report{Accounts: []quota.Account{a}}, Digest: fixtureDigest(), Now: now.Add(4*time.Hour - 20*time.Minute)})
	if len(es) != 1 || es[0].Type != OffpeakStartsSoon || *es[0].Rate.To != 1 {
		t.Fatalf("in peak = %+v", es)
	}
	// Another plan sees nothing.
	b := quota.Account{Source: "user", Plan: "zhipu-cn-pro", Windows: []quota.Window{}}
	if es := derive(t, nil, fixtureDigest(), b); len(es) != 0 {
		t.Fatalf("other plan = %v", types(es))
	}
}

func TestConflictingTopPriorityRateIsUnknown(t *testing.T) {
	d := fixtureDigest()
	extra := d.Multipliers[1]
	extra.Multiplier = f(2)
	d.Multipliers = append(d.Multipliers, extra)
	r, status := rateAt(d.Multipliers, func(w *digest.MultiplierWindow) bool {
		return contains(w.PlanIDs, "zhipu-cn-legacy") && contains(w.Models, "GLM-5.3")
	}, now.Add(time.Hour))
	if r != nil || status != "unknown" {
		t.Fatalf("rate = %v %s", r, status)
	}
}

func TestPublicResetOnlyFreshAndForCodexUsers(t *testing.T) {
	d := fixtureDigest()
	codex := quota.Account{Source: "codex", ObservedAt: now.Add(-time.Minute), Windows: []quota.Window{}}
	quota.Evaluate(&codex, now)
	es := derive(t, nil, d, codex)
	if len(es) != 1 || es[0].Type != PublicReset || es[0].Public.ID != "r-fresh" || es[0].Source != "codex" {
		t.Fatalf("codex = %+v", es)
	}
	if es := derive(t, nil, d, claude("medium", 40, 3*time.Hour, 300)); len(es) != 0 {
		t.Fatalf("claude only = %v", types(es))
	}
}

func TestOldHarnessReadingIsQuiet(t *testing.T) {
	a := claude("medium", 100, 40*time.Minute, 300)
	a.ObservedAt = now.Add(-7 * time.Hour)
	if es := derive(t, nil, fixtureDigest(), a); len(es) != 0 {
		t.Fatalf("events = %v", types(es))
	}
}

func TestStateSeenAndMerge(t *testing.T) {
	dir := t.TempDir()
	es := derive(t, nil, fixtureDigest(), claude("high", 92, 2*time.Hour, 300))
	a := Load(dir)
	if len(a.Unseen(es)) != 1 {
		t.Fatal("fresh state should see the event as new")
	}
	a.MarkSeen(es, now)
	// Another process armed a window meanwhile; saving must keep both.
	b := Load(dir)
	b.arm([]Event{{Type: WindowTight, Key: "other", Source: "codex", Window: "weekly", At: at(time.Hour), subscriptionRef: "account-a"}})
	if err := b.Save(dir, now); err != nil {
		t.Fatal(err)
	}
	if err := a.Save(dir, now); err != nil {
		t.Fatal(err)
	}
	c := Load(dir)
	if len(c.Unseen(es)) != 0 || len(c.Armed) != 1 || c.Armed[0].Key != "other" {
		t.Fatalf("merged = %+v", c)
	}
}

func TestFiveHourSurplusWhileWeekDecidesSpend(t *testing.T) {
	a := claude("medium", 35, 40*time.Minute, 300)
	a.Windows = append(a.Windows, quota.Window{Kind: "weekly", UsedPercent: f(30), ResetsAt: at(72 * time.Hour), WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: now})
	quota.Evaluate(&a, now)
	if a.Headroom != "spend" || a.Deciding != "weekly" {
		t.Fatalf("headroom %s/%s", a.Headroom, a.Deciding)
	}
	es := derive(t, nil, fixtureDigest(), a)
	if len(es) != 1 || es[0].Type != ResetSoonSurplus || es[0].Window != "five_hour" {
		t.Fatalf("events = %+v", es)
	}
}

func TestCodexSurplusMentionsFastClaudeNever(t *testing.T) {
	d := fixtureDigest()
	astra := digest.Model{ID: "astra", Name: "GPT-6 Astra", DeveloperID: "openai", Recommended: "medium",
		HarnessIDs: map[string][]string{"codex": {"gpt-6-astra"}},
		Efforts:    []digest.Effort{eff("medium", "Med", 51, 3.4), eff("high", "High", 54, 4.1)}}
	d.Models = append(d.Models, astra)
	id, opus := "astra", "opus-id"
	d.Models[0].ID = opus
	tier := func(id, harness, billsTo string, model *string) digest.SpeedTier {
		t := digest.SpeedTier{ID: id, Harness: harness, Tier: "fast", Label: "Fast",
			Billing: []digest.SpeedBilling{{Account: "subscription", BillsTo: billsTo, Ratio: 2.5}}}
		m := digest.SpeedTierModel{ModelID: model}
		m.Speed.Qualifier = "unstated"
		t.Models = []digest.SpeedTierModel{m}
		return t
	}
	d.Speed = []digest.SpeedTier{tier("codex-fast", "codex", "plan-quota", &id), tier("claude-code-fast", "claude-code", "usage-credits", &opus)}
	codex := quota.Account{Source: "codex", ObservedAt: now.Add(-time.Minute), Harness: &quota.Harness{Model: "gpt-6-astra", Effort: "medium"},
		Windows: []quota.Window{{Kind: "five_hour", UsedPercent: f(20), ResetsAt: at(50 * time.Minute), WindowMinutes: 300, ResetMode: "fixed", ObservedAt: now}}}
	quota.Evaluate(&codex, now)
	es := derive(t, nil, d, codex)
	if len(es) == 0 || es[0].Speed == nil || es[0].Speed.QuotaRatio != 2.5 || es[0].Suggest.Effort != "high" {
		t.Fatalf("codex = %+v", es)
	}
	es = derive(t, nil, d, claude("medium", 30, 40*time.Minute, 300))
	if len(es) != 1 || es[0].Speed != nil {
		t.Fatalf("claude = %+v", es[0])
	}
}

func TestSwitchBackOncePerWindow(t *testing.T) {
	s := Load(t.TempDir())
	r1, r2 := now.Add(-30*time.Minute), now.Add(-10*time.Minute)
	s.arm([]Event{
		{Type: ResetSoonSurplus, Key: "a", Source: "claude-code", Window: "five_hour", At: &r1, subscriptionRef: "account-a"},
		{Type: WindowTight, Key: "b", Source: "claude-code", Window: "five_hour", At: &r2, subscriptionRef: "account-a"},
		{Type: ResetSoonSurplus, Key: "c", Source: "claude-code", Window: "five_hour", At: &r2, subscriptionRef: "account-a"},
	})
	es := s.switchBack(quota.Report{Accounts: []quota.Account{claudeAt("high", now)}}, fixtureDigest(), now, nil)
	if len(es) != 1 || !es[0].At.Equal(r2) || es[0].Suggest.Effort != "medium" {
		t.Fatalf("events = %+v", es)
	}
}

func announcedDigest(rs ...json.RawMessage) *digest.Digest {
	d := fixtureDigest()
	d.Models = append(d.Models, digest.Model{ID: "astra", Name: "GPT-6 Astra", DeveloperID: "openai", Recommended: "medium",
		HarnessIDs: map[string][]string{"codex": {"gpt-6-astra"}},
		Efforts:    []digest.Effort{eff("low", "Low", 48, 2.1), eff("medium", "Med", 51, 3.4), eff("high", "High", 54, 4.1)}})
	d.Resets = rs
	return d
}

func announcedAccount(effort string, observed time.Time, weekUsed float64, weekResets time.Time) quota.Account {
	a := quota.Account{Source: "codex", Subscription: &quota.Binding{Status: "verified", Ref: "account-a"}, ObservedAt: observed, Harness: &quota.Harness{Model: "gpt-6-astra", Effort: effort},
		Windows: []quota.Window{
			{Kind: "five_hour", UsedPercent: f(10), ResetsAt: at(3 * time.Hour), WindowMinutes: 300, ResetMode: "fixed", ObservedAt: observed},
			{Kind: "weekly", UsedPercent: f(weekUsed), ResetsAt: &weekResets, WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: observed}}}
	a.ResetReadings = []quota.ResetReading{
		{Kind: "weekly", Minutes: 10080, At: now.Add(-4 * time.Hour), Reset: now.Add(6 * 24 * time.Hour)},
		{Kind: "weekly", Minutes: 10080, At: observed, Reset: weekResets},
	}
	quota.Evaluate(&a, observed)
	return a
}

func TestTightAnnouncedReset(t *testing.T) {
	d := announcedDigest(json.RawMessage(`{"id":"reset","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-10-14T09:00:00Z","schedule":{"precision":"window","from":"2026-10-14T22:00:00Z","through":"2026-10-15T06:00:00Z"}}`))
	for _, tc := range []struct {
		name        string
		left        float64
		runout      *int
		outlook     resetevents.Outlook
		typ, action string
	}{
		{"lasts", 47, n(20 * 60), resetevents.Lasts, AnnouncedSurplus, "step_up"},
		{"three hours early", 47, n(17 * 60), resetevents.Usual, WindowTight, ""},
		{"quarter early", 47, n(15 * 60), resetevents.Usual, WindowTight, ""},
		{"more than a quarter early", 47, n(15*60 - 1), resetevents.HoldHeavy, WindowTight, ""},
		{"much earlier", 47, n(9 * 60), resetevents.HoldHeavy, WindowTight, ""},
		{"unknown rate", 47, nil, resetevents.UnknownRate, WindowTight, "step_down"},
		{"used up", 0, nil, "", WindowExhausted, "wait"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := announcedAccount("medium", now, 100-tc.left, now.Add(6*24*time.Hour))
			a.Windows[1].RunsOutInMinutes = tc.runout
			es := derive(t, nil, d, a)
			if len(es) != 1 || es[0].Type != tc.typ || es[0].Public == nil || es[0].Public.ID != "reset" {
				t.Fatalf("events = %+v", es)
			}
			e := es[0]
			if e.Outlook != tc.outlook || e.AnnouncedAt == nil || !e.AnnouncedAt.Equal(now.Add(20*time.Hour)) {
				t.Fatalf("deadline or outlook: %+v", e)
			}
			if e.Alternative != nil || (tc.action == "" && e.Suggest != nil) || (tc.action != "" && (e.Suggest == nil || e.Suggest.Action != tc.action)) {
				t.Fatalf("suggestion = %+v, alternative = %+v", e.Suggest, e.Alternative)
			}
			if e.Type == AnnouncedSurplus && (e.Suggest.Effort != "high" || !e.At.Equal(now.Add(20*time.Hour))) {
				t.Fatalf("surplus = %+v", e)
			}
			if e.Type != AnnouncedSurplus && !e.At.Equal(*a.Windows[1].ResetsAt) {
				t.Fatalf("times = %+v", e)
			}
		})
	}
	a := announcedAccount("medium", now, 53, now.Add(6*24*time.Hour))
	a.Windows[1].RunsOutInMinutes = n(17 * 60)
	for name, raw := range map[string]json.RawMessage{
		"missing":   nil,
		"expired":   json.RawMessage(`{"id":"past","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-10-14T08:00:00Z","schedule":{"precision":"deadline","through":"2026-10-14T09:00:00Z"}}`),
		"withdrawn": json.RawMessage(`{"id":"gone","provider":"openai","eventType":"direct_reset_announced","status":"withdrawn","publishedAt":"2026-10-14T09:00:00Z","schedule":{"precision":"deadline","through":"2026-10-15T06:00:00Z"}}`),
		"arrived":   json.RawMessage(`{"id":"reset","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-10-14T09:00:00Z","schedule":{"precision":"deadline","through":"2026-10-15T06:00:00Z"}}`),
	} {
		t.Run(name, func(t *testing.T) {
			account := a
			if name == "arrived" {
				account = announcedAccount("medium", now, 53, now.Add(7*24*time.Hour-30*time.Minute))
				account.Windows[1].RunsOutInMinutes = n(17 * 60)
				if resetevents.Assess([]json.RawMessage{raw}, &account, now)["reset"].State != resetevents.Arrived {
					t.Fatal("fixture must show the reset arrived")
				}
			}
			want := derive(t, nil, announcedDigest(), account)
			if got := derive(t, nil, announcedDigest(raw), account); !reflect.DeepEqual(got, want) {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		})
	}
}

func TestAnnouncedResetSpendsAheadAndSwitchesBackOnlyOnProof(t *testing.T) {
	ann := func(id, status string, through time.Duration) json.RawMessage {
		return json.RawMessage(`{"id":"` + id + `","provider":"openai","eventType":"direct_reset_announced","status":"` + status +
			`","publishedAt":"` + now.Add(-time.Hour).Format(time.RFC3339) + `","url":"https://x.com/r","schedule":{"precision":"deadline","from":"` +
			now.Add(through).Format(time.RFC3339) + `","through":"` + now.Add(through).Format(time.RFC3339) + `","label":"before 16:00"}}`)
	}
	weekReset := now.Add(6 * 24 * time.Hour)
	d, s := announcedDigest(ann("r-ann", "upstream-announced", 6*time.Hour)), Load(t.TempDir())
	es := withoutPace(derive(t, s, d, announcedAccount("medium", now.Add(-time.Minute), 48, weekReset)))
	if len(es) != 1 || es[0].Type != AnnouncedSurplus || es[0].Window != "weekly" || *es[0].RemainingPercent != 52 ||
		es[0].Suggest.Effort != "high" || es[0].Public.ID != "r-ann" || es[0].Public.When != "before 16:00" || *es[0].InMinutes != 360 {
		t.Fatalf("events = %+v", es)
	}
	if len(s.Armed) != 1 || !s.Armed[0].ResetAt.Equal(now.Add(6*time.Hour)) || !s.Armed[0].WindowResetAt.Equal(weekReset) {
		t.Fatalf("armed = %+v", s.Armed)
	}

	// After the announced time the week still shows its old reset: not proof, so no switch back.
	// Having spent ahead, 70% used with most of the week to go is now tight, and says so.
	later := now.Add(7 * time.Hour)
	same := withoutPace(Derive(Input{Report: quota.Report{Accounts: []quota.Account{announcedAccount("high", later, 70, weekReset)}}, Digest: d, State: s, Now: later}))
	if len(same) != 1 || same[0].Type != WindowTight {
		t.Fatalf("unproven reset = %v", types(same))
	}
	// A reading after it with a restarted week: the reset reached this account, back to ★.
	fresh := Derive(Input{Report: quota.Report{Accounts: []quota.Account{announcedAccount("high", later, 0, later.Add(7*24*time.Hour))}}, Digest: d, State: s, Now: later})
	if len(fresh) != 1 || fresh[0].Type != SwitchBack || fresh[0].Suggest.Effort != "medium" || !fresh[0].Suggest.Recommended {
		t.Fatalf("after proven reset = %+v", fresh)
	}

	for name, c := range map[string]struct {
		d *digest.Digest
		a quota.Account
	}{
		"little left":           {d, announcedAccount("medium", now.Add(-time.Minute), 85, weekReset)},
		"week resets first":     {d, announcedAccount("medium", now.Add(-time.Minute), 48, now.Add(5*time.Hour))},
		"beyond a day":          {announcedDigest(ann("r-far", "upstream-announced", 30*time.Hour)), announcedAccount("medium", now.Add(-time.Minute), 48, weekReset)},
		"withdrawn":             {announcedDigest(ann("r-w", "withdrawn", 6*time.Hour)), announcedAccount("medium", now.Add(-time.Minute), 48, weekReset)},
		"announced time passed": {announcedDigest(ann("r-past", "upstream-announced", -time.Hour)), announcedAccount("medium", now.Add(-time.Minute), 48, weekReset)},
		// D166: banked resets issued are redeemable credits, not a window restart; never spend ahead for them.
		"reset credit": {announcedDigest(json.RawMessage(`{"id":"r-card","provider":"openai","eventType":"reset_credit_issued","status":"upstream-announced","publishedAt":"` +
			now.Add(-time.Hour).Format(time.RFC3339) + `","url":"https://x.com/r","schedule":{"precision":"window","from":"` + now.Add(time.Hour).Format(time.RFC3339) +
			`","through":"` + now.Add(6*time.Hour).Format(time.RFC3339) + `","label":"today"}}`)), announcedAccount("medium", now.Add(-time.Minute), 48, weekReset)},
	} {
		for _, e := range derive(t, nil, c.d, c.a) {
			if e.Type == AnnouncedSurplus {
				t.Errorf("%s: %+v", name, e)
			}
		}
	}
	// The same announcement for a Claude Code user is not theirs.
	if es := derive(t, nil, d, claude("medium", 40, 3*time.Hour, 300)); len(es) != 0 {
		t.Fatalf("claude = %v", types(es))
	}
}

// A reset can land before the announcement says, before we see the post, or just before the post:
// then the restored allowance is not spent ahead.
func TestAnnouncedResetThatAlreadyLandedIsNotSpentAhead(t *testing.T) {
	ann := func(published, through time.Duration) *digest.Digest {
		d := fixtureDigest()
		d.Models = append(d.Models, digest.Model{ID: "astra", Name: "GPT-6 Astra", DeveloperID: "openai", Recommended: "medium",
			HarnessIDs: map[string][]string{"codex": {"gpt-6-astra"}},
			Efforts:    []digest.Effort{eff("medium", "Med", 51, 3.4), eff("high", "High", 54, 4.1)}})
		d.Resets = []json.RawMessage{json.RawMessage(`{"id":"r-ann","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"` +
			now.Add(published).Format(time.RFC3339) + `","url":"https://x.com/r","schedule":{"precision":"deadline","from":"` + now.Add(through).Format(time.RFC3339) +
			`","through":"` + now.Add(through).Format(time.RFC3339) + `","label":"before 16:00"}}`)}
		return d
	}
	codex := func(effort string, observed time.Time, weekUsed float64, weekResets time.Time) quota.Account {
		a := quota.Account{Source: "codex", Subscription: &quota.Binding{Status: "verified", Ref: "account-a"}, ObservedAt: observed, Harness: &quota.Harness{Model: "gpt-6-astra", Effort: effort},
			Windows: []quota.Window{{Kind: "weekly", UsedPercent: f(weekUsed), ResetsAt: &weekResets, WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: observed}}}
		a.ResetReadings = []quota.ResetReading{
			{Kind: "weekly", Minutes: 10080, At: now.Add(-4 * time.Hour), Reset: now.Add(6 * 24 * time.Hour)},
			{Kind: "weekly", Minutes: 10080, At: observed, Reset: weekResets},
		}
		quota.Evaluate(&a, observed)
		return a
	}
	spends := func(es []Event) bool {
		for _, e := range es {
			if e.Type == AnnouncedSurplus {
				return true
			}
		}
		return false
	}
	week := 7 * 24 * time.Hour
	d := ann(-time.Hour, 6*time.Hour)
	for name, a := range map[string]quota.Account{
		// The week began after the post: the reset came before we saw the announcement.
		"restarted after the post": codex("medium", now.Add(-time.Minute), 3, now.Add(-30*time.Minute).Add(week)),
		// The post trails the reset by a couple of hours.
		"restarted just before the post": codex("medium", now.Add(-time.Minute), 5, now.Add(-3*time.Hour).Add(week)),
		// The last reading predates the post: it cannot tell, so wait for the next one.
		"reading older than the post": codex("medium", now.Add(-2*time.Hour), 48, now.Add(6*24*time.Hour)),
	} {
		es := derive(t, nil, d, a)
		if spends(es) {
			t.Errorf("%s: %+v", name, es)
		}
		// Once the reading shows the reset arrived, "Codex announced a reset" is not news either.
		if landed := name != "reading older than the post"; landed == (len(es) != 0) {
			t.Errorf("%s: news = %v", name, types(es))
		}
	}

	// Advised, then the reset lands hours before the stated time: the hint stops and the user is
	// pointed back to the configuration from before, without waiting for the stated time.
	s := Load(t.TempDir())
	weekReset := now.Add(6 * 24 * time.Hour)
	if es := derive(t, s, d, codex("medium", now.Add(-time.Minute), 48, weekReset)); !spends(es) {
		t.Fatalf("advised = %v", types(es))
	}
	landed := now.Add(2 * time.Hour)
	es := Derive(Input{Report: quota.Report{Accounts: []quota.Account{codex("high", landed, 1, landed.Add(week))}}, Digest: d, State: s, Now: landed})
	if len(es) != 1 || es[0].Type != SwitchBack || es[0].Suggest.Effort != "medium" {
		t.Fatalf("landed early = %+v", es)
	}

	// A balance correction with the same deadline cannot prove a restart.
	s = Load(t.TempDir())
	derive(t, s, d, codex("medium", now.Add(-time.Minute), 48, weekReset))
	es = Derive(Input{Report: quota.Report{Accounts: []quota.Account{codex("high", landed, 2, weekReset)}}, Digest: d, State: s, Now: landed})
	if !spends(es) {
		t.Fatalf("same deadline = %v", types(es))
	}
	for _, e := range es {
		if e.Type == SwitchBack {
			t.Fatal("a balance correction triggered switch-back")
		}
	}
	// Spending more in the same week is not a reset.
	s = Load(t.TempDir())
	derive(t, s, d, codex("medium", now.Add(-time.Minute), 48, weekReset))
	es = Derive(Input{Report: quota.Report{Accounts: []quota.Account{codex("high", landed, 49, weekReset)}}, Digest: d, State: s, Now: landed})
	if !spends(es) {
		t.Fatalf("still before the reset = %v", types(es))
	}
}

func TestCodexFullResetCreditsCountForEveryWindow(t *testing.T) {
	one, exp := 1, now.Add(30*time.Hour)
	codex := quota.Account{Source: "codex", Plan: "pro", ObservedAt: now.Add(-time.Minute),
		Windows: []quota.Window{{Kind: "weekly", UsedPercent: f(100), ResetsAt: at(50 * time.Hour), WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: now}},
		Cards:   []quota.Card{{Kind: "full", Count: &one, ExpiresAt: &exp}}}
	quota.Evaluate(&codex, now)
	es := derive(t, nil, &digest.Digest{}, codex)
	if len(es) != 2 || es[0].Type != WindowExhausted || es[0].Suggest.Action != "use_card" || es[1].Type != CardsExpiring || es[1].Window != "full" {
		t.Fatalf("events = %+v", es)
	}
}

func TestTaskStartBriefListsOptionsAndTheCurrentLadder(t *testing.T) {
	b := TaskStart(func() *quota.Account { a := claude("high", 30, 3*time.Hour, 300); return &a }(), quota.Report{}, fixtureDigest(), now)
	if b == nil || b.Model != "Claude Opus 5.5" || b.Effort != "High" || b.AtRec || len(b.Models) != 2 || b.Models[0].Name != "Claude Opus 5.5" {
		t.Fatalf("brief = %+v", b)
	}
	var med *BriefStep
	for i := range b.Ladder {
		if b.Ladder[i].Label == "Med" {
			med = &b.Ladder[i]
		}
	}
	if med == nil || !med.Recommended || *med.AbilityDelta != -4.8 || *med.CostRatio != 0.73 {
		t.Fatalf("ladder = %+v", b.Ladder)
	}
	if TaskStart(&quota.Account{Source: "user"}, quota.Report{}, fixtureDigest(), now) != nil {
		t.Fatal("no brief for a manual plan")
	}
	s := Load(t.TempDir())
	if !s.Once("task_start|t1", now) || s.Once("task_start|t1", now) {
		t.Fatal("once per thread")
	}
}

// The default floor is 3 lineup ties: 3 points on the old scale (tie 1), 2.445 on the 0.4 display scale (#781).
func TestDefaultFloorFollowsPublicationScale(t *testing.T) {
	for _, c := range []struct {
		tie, gap float64
		want     string
	}{{0.815, 2.4, "best_value"}, {0.815, 2.5, "strongest"}, {1, 2.9, "best_value"}, {1, 3.1, "strongest"}} {
		d := fixtureDigest()
		sonnet := claude("high", 30, 3*time.Hour, 300)
		sonnet.Harness.Model = "claude-sonnet-5-5"
		d.Lineups[0].Tie = c.tie
		d.Lineups[0].Members[1].Ability = d.Lineups[0].Members[0].Ability - c.gap
		if b := TaskStart(&sonnet, quota.Report{}, d, now); b.DefaultReason != c.want {
			t.Fatalf("tie %v gap %v: default = %s, want %s", c.tie, c.gap, b.DefaultReason, c.want)
		}
	}
}

// A published gap of exactly 2.445 (21.960 - 19.515, which floating point gives as 2.4450000000000003) is on the
// floor, so the best value keeps the default; 2.446 switches to the strongest.
func TestDefaultFloorBoundaryIgnoresFloatingPointNoise(t *testing.T) {
	for _, c := range []struct {
		strong, best float64
		want         string
	}{{21.960, 19.515, "best_value"}, {21.961, 19.515, "strongest"}} {
		d := fixtureDigest()
		sonnet := claude("high", 30, 3*time.Hour, 300)
		sonnet.Harness.Model = "claude-sonnet-5-5"
		d.Lineups[0].Tie = 0.815
		d.Lineups[0].Members[0].Ability = c.strong
		d.Lineups[0].Members[1].Ability = c.best
		if b := TaskStart(&sonnet, quota.Report{}, d, now); b.DefaultReason != c.want {
			t.Fatalf("%v vs %v: default = %s, want %s", c.strong, c.best, b.DefaultReason, c.want)
		}
	}
}

func TestDefaultIsBestValueUnlessItIsMuchWeaker(t *testing.T) {
	d := fixtureDigest()
	sonnet := func() *quota.Account {
		a := claude("high", 30, 3*time.Hour, 300)
		a.Harness.Model = "claude-sonnet-5-5"
		return &a
	}
	// Sonnet (best value) scores 8 below Opus (strongest): the default is Opus ★Med.
	b := TaskStart(sonnet(), quota.Report{}, d, now)
	if b.Default == nil || b.Default.Name != "Claude Opus 5.5" || b.DefaultReason != "strongest" || b.AtDefault || len(b.DefaultLadder) != 5 {
		t.Fatalf("default = %+v / %s", b.Default, b.DefaultReason)
	}
	// Within 3 points, the best value wins.
	d.Lineups[0].Members[1].Ability = 68
	b = TaskStart(sonnet(), quota.Report{}, d, now)
	if b.Default.Name != "Claude Sonnet 5.5" || b.DefaultReason != "best_value" || !b.AtDefault || b.DefaultLadder != nil {
		t.Fatalf("default = %+v / %s at=%v", b.Default, b.DefaultReason, b.AtDefault)
	}
}

// Codex's report: Astra Med, weekly 72% used with 15.8% of the week gone (about six days to
// go). That is tight, not on track, and besides stepping Astra down it names the cheaper model
// that scores at least as high, leaving the choice to the user.
func TestEarlyHeavyUseIsTightAndOffersACheaperModelThatKeepsAbility(t *testing.T) {
	d := fixtureDigest()
	d.Models = append(d.Models,
		digest.Model{ID: "astra", Name: "GPT-6 Astra", DeveloperID: "openai", Recommended: "medium", HarnessIDs: map[string][]string{"codex": {"gpt-6-astra"}},
			Efforts: []digest.Effort{eff("low", "Low", 45, 12), eff("medium", "Med", 51.4, 20.3), eff("high", "High", 53, 26)}},
		digest.Model{ID: "sol", Name: "GPT-6.1 Sol", DeveloperID: "openai", Recommended: "medium", HarnessIDs: map[string][]string{"codex": {"gpt-6.1-sol"}},
			Efforts: []digest.Effort{eff("low", "Low", 42.4, 2.5), eff("medium", "Med", 51.2, 3.65), eff("high", "High", 53.8, 5.07), eff("xhigh", "XHigh", 56.1, 6)}},
		digest.Model{ID: "api-only", Name: "API Only", DeveloperID: "openai", Efforts: []digest.Effort{eff("medium", "Med", 60, 1)}})
	d.Lineups = append(d.Lineups, digest.PublishedLineup{DeveloperID: "openai", Lineup: lineup.Lineup{Members: []*lineup.Row{
		{ID: "astra", Ability: 51.4}, {ID: "sol", Ability: 51.2, Tags: []string{"strongest", "best_value"}}, {ID: "api-only", Ability: 60}}}})
	weekReset := now.Add(8487 * time.Minute) // 15.8% of the week gone
	a := quota.Account{Source: "codex", ObservedAt: now, Harness: &quota.Harness{Model: "gpt-6-astra", Effort: "medium"},
		Windows: []quota.Window{{Kind: "weekly", UsedPercent: f(72), ResetsAt: &weekReset, WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: now}}}
	quota.Evaluate(&a, now)
	if a.Headroom != "conserve" || a.Windows[0].Pace != "tight" {
		t.Fatalf("headroom %s, pace %s", a.Headroom, a.Windows[0].Pace)
	}
	d.Resets = nil
	es := withoutPace(derive(t, Load(t.TempDir()), d, a))
	if len(es) != 1 || es[0].Type != WindowTight || es[0].Suggest.Label != "Low" {
		t.Fatalf("events = %v", types(es))
	}
	alt := es[0].Alternative
	if alt == nil || alt.Action != "cheaper_model" || alt.Model != "sol" || alt.Label != "Med" && alt.Label != "High" {
		t.Fatalf("alternative = %+v", alt)
	}
	// Sol Med is the cheapest Sol effort within the lineup's tie (1 point) of Astra Med's 51.4:
	// 51.2 counts as equivalent; not the API-only model (no Codex id).
	if alt.Label != "Med" || alt.Kind != "equivalent" || *alt.AbilityDelta != -0.2 || *alt.CostRatio != 0.18 {
		t.Fatalf("alternative = %s %+v ×%v", alt.Label, *alt.AbilityDelta, *alt.CostRatio)
	}
	// Early and still light: the projection alone does not decide before a fifth of the window.
	b := a
	b.Windows = []quota.Window{{Kind: "weekly", UsedPercent: f(30), ResetsAt: &weekReset, WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: now}}
	quota.Evaluate(&b, now)
	if b.Headroom == "conserve" {
		t.Fatal("30% used early should not be tight yet")
	}
}

// Codex review: a tight hint given to a Sol thread kept an Astra thread from hearing its own
// advice. Configuration advice is now remembered per model and effort (not per thread, so ten
// threads on one configuration do not repeat it), and once more when it gets critical.
func TestConfigAdviceIsRememberedPerModelAndEffort(t *testing.T) {
	tight := func(model, effort string, left float64) Event {
		return Event{Type: WindowTight, Key: "window_tight|codex||weekly||x", Model: model, Effort: effort, RemainingPercent: &left}
	}
	s := Load(t.TempDir())
	first := []Event{tight("gpt-6.1-sol", "medium", 28)}
	for i := range first {
		first[i].Key = ConfigKey(first[i])
	}
	s.MarkSeen(first, now)
	for _, c := range []struct {
		e    Event
		seen bool
	}{
		{tight("gpt-6.1-sol", "medium", 25), true},  // same configuration, any thread
		{tight("gpt-6-astra", "medium", 25), false}, // another model hears its own
		{tight("gpt-6.1-sol", "high", 25), false},   // another effort too
		{tight("gpt-6.1-sol", "medium", 8), false},  // critical: once more
	} {
		c.e.Key = ConfigKey(c.e)
		if got := len(s.Unseen([]Event{c.e})) == 0; got != c.seen {
			t.Errorf("%s %s %.0f%%: seen %v, want %v", c.e.Model, c.e.Effort, *c.e.RemainingPercent, got, c.seen)
		}
	}
	pub := Event{Type: PublicReset, Key: "public_reset|x", Model: "a"}
	if ConfigKey(pub) != pub.Key {
		t.Error("public news is not per configuration")
	}
}

func TestBriefOncePerThreadAndModel(t *testing.T) {
	s := Load(t.TempDir())
	steps := []struct {
		model, due string
	}{
		{"", BriefFull},      // first prompt, model not read yet
		{"sol", BriefSwitch}, // model read later: its ladder
		{"sol", ""},
		{"astra", BriefSwitch}, // another model
		{"", ""},               // model unreadable this time: not a change
		{"sol", ""},            // back to a model this thread was briefed on (Codex review)
		{"astra", ""},
	}
	for i, st := range steps {
		if got := s.BriefDue("thread-1", st.model, now.Add(time.Duration(i)*time.Minute)); got != st.due {
			t.Errorf("step %d %+v: due %q", i, st, got)
		}
	}
	if s.BriefDue("thread-2", "sol", now) != BriefFull {
		t.Error("each thread gets its own first brief")
	}
	if s.BriefDue("thread-2", "sol", now.Add(48*time.Hour)) != "" {
		t.Error("a day later is no reason to brief again")
	}
}

// A provisional ability is valid within its own model's ladder only: it is never offered as
// another model's alternative, and a provisional current configuration is not compared at all.
func TestProvisionalConfigurationsStayOutOfCrossModelAlternatives(t *testing.T) {
	setup := func(edit func(astra, sol *digest.Model)) *Event {
		d := fixtureDigest()
		astra := digest.Model{ID: "astra", Name: "GPT-6 Astra", DeveloperID: "openai", Recommended: "medium", HarnessIDs: map[string][]string{"codex": {"gpt-6-astra"}},
			Efforts: []digest.Effort{eff("low", "Low", 45, 12), eff("medium", "Med", 51.4, 20.3), eff("high", "High", 53, 26)}}
		sol := digest.Model{ID: "sol", Name: "GPT-6.1 Sol", DeveloperID: "openai", Recommended: "medium", HarnessIDs: map[string][]string{"codex": {"gpt-6.1-sol"}},
			Efforts: []digest.Effort{eff("low", "Low", 42.4, 2.5), eff("medium", "Med", 51.2, 3.65), eff("high", "High", 53.8, 5.07)}}
		edit(&astra, &sol)
		d.Models = append(d.Models, astra, sol)
		d.Lineups = append(d.Lineups, digest.PublishedLineup{DeveloperID: "openai", Lineup: lineup.Lineup{Members: []*lineup.Row{
			{ID: "astra", Ability: 51.4}, {ID: "sol", Ability: 51.2, Tags: []string{"strongest", "best_value"}}}}})
		d.Resets = nil
		weekReset := now.Add(8487 * time.Minute)
		a := quota.Account{Source: "codex", ObservedAt: now, Harness: &quota.Harness{Model: "gpt-6-astra", Effort: "medium"},
			Windows: []quota.Window{{Kind: "weekly", UsedPercent: f(72), ResetsAt: &weekReset, WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: now}}}
		quota.Evaluate(&a, now)
		es := withoutPace(derive(t, Load(t.TempDir()), d, a))
		if len(es) != 1 || es[0].Type != WindowTight {
			t.Fatalf("events = %v", types(es))
		}
		return &es[0]
	}
	if alt := setup(func(_, sol *digest.Model) { sol.Efforts[1].Provisional = true }).Alternative; alt == nil || alt.Model != "sol" || alt.Label != "High" {
		t.Fatalf("provisional Sol Med must be skipped for Sol High: %+v", alt)
	}
	if alt := setup(func(astra, _ *digest.Model) { astra.Efforts[1].Provisional = true }).Alternative; alt != nil {
		t.Fatalf("a provisional current configuration is not compared across models: %+v", alt)
	}
}

func TestAnnouncedResetTwoPostsOneRestart(t *testing.T) {
	base := time.Date(2026, 12, 26, 23, 0, 0, 0, time.UTC)
	post := func(id string, published, deadline time.Time) json.RawMessage {
		return json.RawMessage(`{"id":"` + id + `","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"` + published.Format(time.RFC3339) + `","schedule":{"precision":"deadline","through":"` + deadline.Format(time.RFC3339) + `"}}`)
	}
	d := fixtureDigest()
	d.Resets = []json.RawMessage{post("second", base.Add(-10*time.Minute), base.Add(12*time.Hour)), post("first", base.Add(-23*time.Hour), base.Add(-time.Hour))}
	for _, began := range []time.Time{base.Add(-90 * time.Minute), base.Add(-20 * time.Minute)} {
		reset := began.Add(7 * 24 * time.Hour)
		a := quota.Account{Source: "codex", ObservedAt: base, Windows: []quota.Window{{Kind: "weekly", ResetMode: "fixed", WindowMinutes: 10080, UsedPercent: f(48), ResetsAt: &reset, ObservedAt: base}}}
		quota.Evaluate(&a, base)
		a.ResetReadings = []quota.ResetReading{{Kind: "weekly", Minutes: 10080, At: base.Add(-2 * time.Hour), Reset: base.Add(3 * 24 * time.Hour)}, {Kind: "weekly", Minutes: 10080, At: base, Reset: reset}}
		input := Input{Report: quota.Report{Accounts: []quota.Account{a}}, Digest: d, Now: base}
		es := withoutPace(Derive(input))
		if len(es) != 1 || es[0].Type != AnnouncedSurplus || es[0].Public.ID != "second" {
			t.Fatalf("%s: %v", began, types(es))
		}
		input.Report.Accounts[0].Windows[0].UsedPercent = f(90)
		quota.Evaluate(&input.Report.Accounts[0], base)
		found := false
		for _, e := range Derive(input) {
			if e.Type == WindowTight && e.Public != nil && e.Public.ID == "second" &&
				e.Outlook == resetevents.UnknownRate && e.AnnouncedAt != nil && e.AnnouncedAt.Equal(base.Add(12*time.Hour)) {
				found = true
			}
		}
		if !found {
			t.Fatal("second post missing from the tight hint")
		}
	}
}

func TestAnnouncedResetFirstReadingAfterRestart(t *testing.T) {
	post := time.Date(2026, 12, 26, 20, 0, 0, 0, time.UTC)
	now := post.Add(20 * time.Minute)
	reset := post.Add(10*time.Minute + 7*24*time.Hour)
	d := fixtureDigest()
	d.Resets = []json.RawMessage{json.RawMessage(`{"id":"first","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-12-26T20:00:00Z","schedule":{"precision":"deadline","through":"2026-12-27T06:00:00Z"}}`)}
	a := quota.Account{Source: "codex", ObservedAt: now, Windows: []quota.Window{
		{Kind: "weekly", WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: now, ResetsAt: &reset, UsedPercent: f(48)},
	}, ResetReadings: []quota.ResetReading{
		{Kind: "weekly", Minutes: 10080, At: post.Add(15 * time.Minute), Reset: reset},
		{Kind: "weekly", Minutes: 10080, At: now, Reset: reset},
	}}
	quota.Evaluate(&a, now)
	es := Derive(Input{Report: quota.Report{Accounts: []quota.Account{a}}, Digest: d, Now: now})
	for _, e := range es {
		if e.Type == AnnouncedSurplus {
			t.Fatal("spend-ahead advice without a pre-reset reading")
		}
	}
}

func announcedReport(ref, effort string, restarted bool) Input {
	d := announcedDigest(json.RawMessage(`{"id":"reset","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-10-14T09:00:00Z","schedule":{"precision":"deadline","through":"2026-10-14T16:00:00Z"}}`))
	reset := now.Add(6 * 24 * time.Hour)
	used := 48.0
	if restarted {
		reset = now.Add(7*24*time.Hour - 30*time.Minute)
		used = 0
	}
	a := announcedAccount(effort, now, used, reset)
	a.Plan = "pro"
	a.Subscription.Ref = ref
	return Input{Digest: d, Report: quota.Report{Accounts: []quota.Account{a}}, Now: now}
}

func TestTightAnnouncedSwitchBackWaitsForArrival(t *testing.T) {
	first := announcedReport("account-a", "medium", false)
	first.State = Load(t.TempDir())
	a := &first.Report.Accounts[0]
	a.Windows[1].UsedPercent = f(53)
	quota.Evaluate(a, now)
	a.Windows[1].RunsOutInMinutes = n(6 * 60)
	if es := Derive(first); len(es) != 1 || es[0].Type != AnnouncedSurplus {
		t.Fatalf("initial advice: %+v", es)
	}
	first.Now = now.Add(6 * time.Hour)
	for _, e := range Derive(first) {
		if e.Type == SwitchBack {
			t.Fatal("the deadline alone cannot prove arrival")
		}
	}
	next := announcedReport("account-a", "high", true)
	next.Now, next.State = first.Now, first.State
	restarted := &next.Report.Accounts[0]
	restarted.ObservedAt = next.Now
	restarted.Windows[1].ObservedAt = next.Now
	restarted.Windows[1].ResetsAt = at(7*24*time.Hour + 5*time.Hour)
	restarted.ResetReadings[1].At = next.Now
	restarted.ResetReadings[1].Reset = *restarted.Windows[1].ResetsAt
	quota.Evaluate(restarted, next.Now)
	if es := Derive(next); len(es) != 1 || es[0].Type != SwitchBack || es[0].Suggest.Effort != "medium" {
		t.Fatalf("after arrival: %+v", es)
	}
}

func TestAnnouncedSwitchBackStaysWithItsAccount(t *testing.T) {
	cache := t.TempDir()
	first := announcedReport("account-a", "medium", false)
	first.State = Load(cache)
	if es := withoutPace(Derive(first)); len(es) != 1 || es[0].Type != AnnouncedSurplus || es[0].Suggest.Effort != "high" {
		t.Fatalf("initial advice: %+v", es)
	}
	if err := first.State.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	other := announcedReport("account-b", "high", true)
	other.State = Load(cache)
	if es := Derive(other); len(es) != 0 {
		t.Fatalf("other account: %+v", es)
	}
	original := announcedReport("account-a", "high", true)
	original.State = other.State
	if es := Derive(original); len(es) != 1 || es[0].Type != SwitchBack || es[0].Suggest.Effort != "medium" {
		t.Fatalf("original account: %+v", es)
	}
}

func TestAnnouncedSwitchBackNeedsAReference(t *testing.T) {
	for _, tc := range []struct {
		name           string
		saved, current *quota.Binding
	}{
		{"missing", nil, nil},
		{"empty", &quota.Binding{Status: "verified"}, &quota.Binding{Status: "verified"}},
		{"unverified", &quota.Binding{Ref: "account-a"}, &quota.Binding{Status: "verified", Ref: "account-a"}},
		{"unverified now", &quota.Binding{Status: "verified", Ref: "account-a"}, &quota.Binding{Ref: "account-a"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			first := announcedReport("account-a", "medium", false)
			first.Report.Accounts[0].Subscription = tc.saved
			first.State = Load(t.TempDir())
			Derive(first)
			next := announcedReport("account-a", "high", true)
			next.Report.Accounts[0].Subscription = tc.current
			next.State = first.State
			if es := Derive(next); len(es) != 0 {
				t.Fatalf("switch-back without verified reference: %+v", es)
			}
		})
	}
	legacy := announcedReport("account-a", "high", true)
	legacy.State = Load(t.TempDir())
	legacy.State.Armed = []Armed{{
		Key: AnnouncedSurplus + "|codex|pro|weekly|reset", Type: AnnouncedSurplus,
		Source: "codex", Plan: "pro", Window: "weekly", ResetAt: now.Add(6 * time.Hour),
		From: &Config{Model: "gpt-6-astra", Effort: "medium"},
	}}
	if es := Derive(legacy); len(es) != 0 {
		t.Fatalf("legacy switch-back: %+v", es)
	}
}

func TestAnnouncedHintIsSavedPerAccount(t *testing.T) {
	cache := t.TempDir()
	for _, ref := range []string{"account-a", "account-b", "account-a"} {
		in := announcedReport(ref, "medium", false)
		if ref == "account-b" {
			in.Report.Accounts[0].Harness.Effort = "low"
		}
		in.State = Load(cache)
		Derive(in)
		if err := in.State.Save(cache, now); err != nil {
			t.Fatal(err)
		}
	}
	s := Load(cache)
	if len(s.Armed) != 2 || s.Armed[0].From.Effort != "medium" || s.Armed[1].From.Effort != "low" {
		t.Fatalf("saved hints: %+v", s.Armed)
	}
	both := announcedReport("account-a", "high", true)
	both.Report.Accounts = append(both.Report.Accounts, announcedReport("account-b", "high", true).Report.Accounts[0])
	both.State = s
	if es := Derive(both); len(es) != 2 || es[0].Key == es[1].Key {
		t.Fatalf("simultaneous switch-backs: %+v", es)
	}
	for ref, want := range map[string]string{"account-a": "medium", "account-b": "low"} {
		in := announcedReport(ref, "high", true)
		in.State = s
		if es := Derive(in); len(es) != 1 || es[0].Type != SwitchBack || es[0].Suggest.Effort != want {
			t.Fatalf("%s: %+v", ref, es)
		}
	}
}

// #4078: the weekly window decides that there is room to spend. A fresh five-hour reading beside an
// old weekly one does not show that there still is.
func TestSpendNeedsAFreshDecidingWindow(t *testing.T) {
	read := func(account, week time.Time, retained bool) quota.Account {
		a := quota.Account{Source: "claude-code", Subscription: &quota.Binding{Status: "verified", Ref: "account-a"}, ObservedAt: account,
			Windows: []quota.Window{
				{Kind: "five_hour", UsedPercent: f(5), ResetsAt: at(time.Hour), WindowMinutes: 300, ResetMode: "fixed", ObservedAt: now},
				{Kind: "weekly", UsedPercent: f(10), ResetsAt: at(72 * time.Hour), WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: week}}}
		quota.Evaluate(&a, now)
		a.Stale = a.Stale || retained
		if a.Headroom != "spend" || a.Deciding != "weekly" {
			t.Fatalf("fixture: headroom %q by %q", a.Headroom, a.Deciding)
		}
		return a
	}
	old := now.Add(-quota.ObservationFreshness - time.Minute)
	for _, tc := range []struct {
		name string
		a    quota.Account
		want string // the window the hint names
		// brief: the task-start brief's verdict. With an old or kept account reading it stays as the
		// windows give it.
		brief string
	}{
		{"both fresh", read(now, now, false), "five_hour", "spend"},
		{"old week", read(now, old, false), "", "unknown"},
		{"old account reading", read(old, now, false), "", "spend"},
		{"kept account reading", read(now, now, true), "", "spend"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if b := TaskStart(&tc.a, quota.Report{}, fixtureDigest(), now); b == nil || b.Headroom != tc.brief {
				t.Fatalf("brief headroom, want %q: %+v", tc.brief, b)
			}
			es := derive(t, nil, fixtureDigest(), tc.a)
			got := ""
			for _, e := range es {
				if e.Type == ResetSoonSurplus {
					got = e.Window
				}
			}
			if got != tc.want {
				t.Fatalf("surplus hint for %q, want %q: %+v", got, tc.want, es)
			}
		})
	}
}
