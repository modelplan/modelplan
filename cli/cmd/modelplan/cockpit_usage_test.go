// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

func usageFixture(now time.Time) speed.PerfView {
	total := int64(1500)
	in, read, write := int64(300), int64(1000), int64(100)
	d := speed.SessionDay{Day: now.Local().Format("2006-01-02"), Model: "synthetic-alias", EffortStatus: "reported", Effort: "high", ObservedRequests: 1, ObservedOutputTokens: 100,
		Kinds: &speed.TokenKinds{TotalTokens: &total, InputTokens: &in, CacheReadTokens: &read, CacheWriteTokens: &write}}
	return speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Sessions: []speed.PerfSession{
		{Ref: "1111111111111111", Key: "k1", Source: "codex", ProjectRef: "r1", ProjectLabel: "sample-site", ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, Title: "Fix the tape", LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
		{Ref: "2222222222222222", Key: "k2", Source: "codex", ProjectRef: "r2", ProjectKind: speed.KindIndependent, ProjectRule: speed.CurrentProjectRule, Title: "A chat", LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
		{Ref: "3333333333333333", Key: "k3", Source: "claude-code", ProjectRef: "r3", ProjectKind: speed.KindHome, ProjectRule: speed.CurrentProjectRule, LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
		{Ref: "4444444444444444", Key: "k4", Source: "gemini", ProjectRef: "r4", ProjectLabel: "hidden-source", ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
	}}}
}

func TestCockpitUnlistedModelNamesStayInAdmittedSessions(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	view := usageFixture(now)
	ref := "aaaaaaaaaaaaaaaa"
	names := []string{"Unscored Nova", "key-do-not-display", "Unbound Nova", "Denied Nova"}
	for i, name := range names {
		view.Ledger.Sessions[i].Days = append([]speed.SessionDay(nil), view.Ledger.Sessions[i].Days...)
		view.Ledger.Sessions[i].Days[0].Model = name
		if i < 2 {
			view.Ledger.Sessions[i].SubscriptionRef = ref
		}
	}
	allowed := map[string]bool{"codex": true, "claude-code": true}
	got := cockpitUsage(view, allowed, map[string][]wire.CockpitAccount{ref: {}}, false, nil, nil).Recent30d
	displays := map[string]string{}
	for _, row := range got.Sessions {
		if row.ModelDisplay != nil {
			if row.Model != nil {
				t.Fatalf("unlisted model claimed a published ID: %+v", row)
			}
			displays[row.SessionRef] = *row.ModelDisplay
		}
	}
	if len(displays) != 2 || displays["1111111111111111"] != names[0] || displays["3333333333333333"] != names[2] {
		t.Fatalf("ranked session names: %+v", displays)
	}
	if got.SubscriptionProjects == nil || len(*got.SubscriptionProjects) != 1 {
		t.Fatalf("verified subscription scopes: %+v", got.SubscriptionProjects)
	}
	scope := (*got.SubscriptionProjects)[0]
	if scope.Models == nil || len(*scope.Models) != 1 || (*scope.Models)[0].Model != "unknown" ||
		(*scope.Models)[0].ModelDisplay == nil || *(*scope.Models)[0].ModelDisplay != names[0] {
		t.Fatalf("scoped observations: %+v", scope.Models)
	}
	// The unbound model remains in the aggregate even when every listed session binds to an account.
	capped := view.UsageCappedWithProjectScopes(nil, 1, func(key string) bool { return key == ref }).Recent30d
	if len(capped.SessionRows) != 1 || capped.SessionRows[0].SubscriptionRef == nil || len(got.UnboundModels) != 1 ||
		got.UnboundModels[0].ModelDisplay == nil || *got.UnboundModels[0].ModelDisplay != names[2] {
		t.Fatalf("unbound observations: %+v", got.UnboundModels)
	}
	recent := cockpitRecentSessions(view.Ledger.Sessions, allowed, map[string]string{"codex": "codex", "claude-code": "claude-code"},
		map[string]*wire.CockpitSubscriptionDetails{ref: {}}, false, nil, now)
	if len(recent) != 3 || recent[0].ModelDisplay == nil || *recent[0].ModelDisplay != names[0] ||
		recent[1].ModelDisplay != nil || recent[2].ModelDisplay == nil || *recent[2].ModelDisplay != names[2] {
		t.Fatalf("recent session names: %+v", recent)
	}
}

func TestCockpitUsageWireShapeAndLabelSwitch(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	models := []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}, "claude-code": {"synthetic-alias"}}}}
	allowed := map[string]bool{"codex": true, "claude-code": true}
	on := cockpitUsage(usageFixture(now), allowed, nil, true, models, nil)
	w := on.Today
	if on.Measure != "total-tokens" || w.SessionCount != 3 || w.Tokens.Total != 4500 || len(w.Sessions) != 3 || len(w.Projects) != 3 {
		t.Fatalf("%+v", w)
	}
	byRef := map[string]wire.CockpitUsageSession{}
	for _, s := range w.Sessions {
		byRef[s.SessionRef] = s
	}
	repo, indep, home := byRef["1111111111111111"], byRef["2222222222222222"], byRef["3333333333333333"]
	if repo.ProjectState != wire.ProjectNamed || repo.ProjectLabel == nil || *repo.ProjectLabel != "sample-site" || repo.Title == nil || *repo.Title != "Fix the tape" || repo.Model == nil || *repo.Model != "public-model" {
		t.Fatalf("%+v", repo)
	}
	// Buckets are "no project" with their kind and no label; a cost nobody can price is null, never zero.
	if indep.ProjectState != wire.ProjectNone || indep.ProjectLabel != nil || indep.ProjectKind != wire.ProjectKindIndependent || home.ProjectKind != wire.ProjectKindHome || home.ProjectLabel != nil {
		t.Fatalf("%+v %+v", indep, home)
	}
	if repo.CostUsd != nil || repo.CostState != wire.CostStateUnpriced || repo.Share < 0.33 || repo.Share > 0.34 {
		t.Fatalf("%+v", repo)
	}
	if w.BackgroundReview != nil {
		t.Fatal("no review runs")
	}
	// Labels off: no label and no title cross; kinds and references stay.
	off := cockpitUsage(usageFixture(now), allowed, nil, false, models, nil)
	b, _ := json.Marshal(off)
	for _, leak := range []string{"sample-site", "Fix the tape", "A chat", "hidden-source"} {
		if strings.Contains(string(b), leak) {
			t.Fatalf("%q with labels off: %s", leak, b)
		}
	}
	if s := off.Today.Sessions[0]; s.ProjectState != wire.ProjectHidden && s.ProjectState != wire.ProjectNone {
		t.Fatalf("%+v", s)
	}
}

func TestCockpitProjectStateByKind(t *testing.T) {
	ref, label := "r", "sample-site"
	for _, c := range []struct {
		kind   wire.CockpitProjectKind
		labels bool
		want   wire.CockpitProjectState
	}{
		{wire.ProjectKindRepo, true, wire.ProjectNamed}, {wire.ProjectKindRepo, false, wire.ProjectHidden}, {wire.ProjectKindWorkspace, true, wire.ProjectNamed},
		{wire.ProjectKindHome, true, wire.ProjectNone}, {wire.ProjectKindIndependent, true, wire.ProjectNone}, {wire.ProjectKindNone, false, wire.ProjectNone}, {"", true, wire.ProjectNamed},
	} {
		if got, _ := cockpitProjectState(&ref, &label, c.kind, c.labels); got != c.want {
			t.Errorf("%q labels=%v: %q, want %q", c.kind, c.labels, got, c.want)
		}
	}
	if got, _ := cockpitProjectState(nil, nil, wire.ProjectKindRepo, true); got != wire.ProjectNone {
		t.Error("no reference is no project")
	}
}

func TestEnrichRecentSessionsAddsTotalsAndNeverZero(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	v := usageFixture(now)
	v.Ledger.Sessions[0].Days = append(v.Ledger.Sessions[0].Days, speed.SessionDay{Day: "2026-11-20", Model: "m", ObservedOutputTokens: 5}) // before token kinds
	out := []wire.CockpitRecentSession{{SessionRef: "1111111111111111"}, {SessionRef: "2222222222222222"}, {SessionRef: "9999999999999999"}}
	enrichRecentSessions(out, v, nil)
	if out[0].TotalTokens != nil || out[1].TotalTokens == nil || *out[1].TotalTokens != 1500 || out[2].TotalTokens != nil || out[1].CostUsd != nil {
		t.Fatalf("%+v", out)
	}
}

// Master spec §7.1: a project row's hover shows its first active, the earliest first turn among its sessions.
func TestCockpitUsageProjectFirstObservedAt(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	total := int64(100)
	d := speed.SessionDay{Day: "2026-11-26", Model: "synthetic-alias", EffortStatus: "unreported", ObservedRequests: 1, ObservedOutputTokens: 10, Kinds: &speed.TokenKinds{TotalTokens: &total}}
	early, late := now.Add(-5*time.Hour), now.Add(-time.Hour)
	v := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Sessions: []speed.PerfSession{
		{Ref: "1111111111111111", Key: "k1", Source: "codex", ProjectRef: "r1", ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, FirstAt: late, LastAt: now, Days: []speed.SessionDay{d}},
		{Ref: "2222222222222222", Key: "k2", Source: "codex", ProjectRef: "r1", ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, FirstAt: early, LastAt: late, Days: []speed.SessionDay{d}},
	}}}
	u := cockpitUsage(v, map[string]bool{"codex": true}, nil, true, nil, nil)
	if len(u.Today.Projects) != 1 || !u.Today.Projects[0].FirstObservedAt.Equal(early) || !u.Today.Projects[0].LastObservedAt.Equal(now) {
		t.Fatalf("%+v", u.Today.Projects)
	}
}

func TestCockpitUsageMP07AndD698ScopeProjectsAndModelsBeforeCappingSessions(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	const codex, claude, unverified = "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"
	v := usageFixture(now)
	v.Ledger.Sessions = nil
	add := func(ref, source, project, label string, amount int64) {
		i := len(v.Ledger.Sessions) + 1
		v.Ledger.Sessions = append(v.Ledger.Sessions, speed.PerfSession{
			Ref: fmt.Sprintf("%016x", i), Key: fmt.Sprint(i), Source: source, SubscriptionRef: ref,
			ProjectRef: project, ProjectLabel: label, ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule,
			FirstAt: now.Add(-time.Hour), LastAt: now, Days: []speed.SessionDay{{Day: now.Local().Format("2006-01-02"),
				ObservedRequests: 1, ObservedOutputTokens: 1, Kinds: &speed.TokenKinds{TotalTokens: &amount}}},
		})
	}
	for i := 0; i < speed.RankCap+5; i++ {
		add(claude, "claude-code", "shared", "Shared workshop", 2_000)
	}
	for i := 0; i < 8; i++ {
		add(codex, "codex", "shared", "Shared workshop", 1_500)
	}
	add(codex, "codex", "small", "Capped session project", 250)
	add(unverified, "codex", "unverified", "Unverified project", 100)
	add(codex, "gemini", "shared", "Denied project", 100_000)
	for i := range v.Ledger.Sessions {
		s := &v.Ledger.Sessions[i]
		if s.Source != "codex" {
			s.Days[0].Model = "other-alias"
			continue
		}
		s.Days[0].Model, s.Days[0].EffortStatus, s.Days[0].Effort = "alpha-alias", "reported", "high"
		if s.ProjectRef == "small" {
			s.Days[0].Model, s.Days[0].Effort = "beta-alias", "low"
		}
	}
	models := []digest.Model{
		{ID: "public-alpha", HarnessIDs: map[string][]string{"codex": {"alpha-alias"}}},
		{ID: "public-beta", HarnessIDs: map[string][]string{"codex": {"beta-alias"}}},
		{ID: "public-other", HarnessIDs: map[string][]string{"claude-code": {"other-alias"}, "gemini": {"other-alias"}}},
	}
	allowed := map[string]bool{"codex": true, "claude-code": true}
	groups := map[string][]wire.CockpitAccount{codex: {}, claude: {}}
	u := cockpitUsage(v, allowed, groups, true, models, nil)
	for _, w := range []wire.CockpitUsageWindow{u.Today, u.Recent7d, u.Recent30d} {
		if len(w.Sessions) >= w.SessionCount || len(w.Sessions) == 0 {
			t.Fatal("expected a nonempty capped session ranking")
		}
		for _, session := range w.Sessions {
			if session.SubscriptionRef != nil && *session.SubscriptionRef == codex {
				t.Fatal("fixture must put every Codex session below the cap")
			}
		}
		encoded, err := json.Marshal(w)
		if err != nil {
			t.Fatal(err)
		}
		var decoded wire.CockpitUsageWindow
		if err := json.Unmarshal(encoded, &decoded); err != nil {
			t.Fatal(err)
		}
		if decoded.SubscriptionProjects == nil || len(*decoded.SubscriptionProjects) != 2 {
			t.Fatalf("want two verified subscription scopes, got %+v", decoded.SubscriptionProjects)
		}
		scope := (*decoded.SubscriptionProjects)[0]
		if scope.SubscriptionRef != codex || scope.SessionCount != 9 || len(scope.Projects) != 2 {
			t.Fatalf("wrong Codex scope: %+v", scope)
		}
		shared, small := scope.Projects[0], scope.Projects[1]
		if shared.Label == nil || *shared.Label != "Shared workshop" || shared.Tokens != 12_000 || shared.Sessions != 8 ||
			small.Label == nil || *small.Label != "Capped session project" || small.Tokens != 250 || small.Sessions != 1 {
			t.Fatalf("wrong project totals: %+v", scope.Projects)
		}
		var scopeJSON struct {
			Models []struct {
				Model  string
				Tokens int64
				Effort string
			}
		}
		record, err := json.Marshal(scope)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(record, &scopeJSON); err != nil {
			t.Fatal(err)
		}
		if got := scopeJSON.Models; len(got) != 2 ||
			got[0].Model != "public-alpha" || got[0].Tokens != 12_000 || got[0].Effort != "high" ||
			got[1].Model != "public-beta" || got[1].Tokens != 250 || got[1].Effort != "low" {
			t.Fatalf("capped model scope lost or included another subscription's model: %+v", got)
		}
	}
	off := cockpitUsage(v, allowed, groups, false, nil, nil)
	for _, scope := range *off.Today.SubscriptionProjects {
		for _, project := range scope.Projects {
			if project.Label != nil {
				t.Fatalf("project label crossed with names disabled: %+v", project)
			}
		}
	}
}

func TestCockpitUsageD698RanksCappedModelObservations(t *testing.T) {
	raw, err := os.ReadFile("../../../testdata/cost-fixture/independent-cost.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Requests map[string]struct {
			TotalTokens int64
			Output      int64
		}
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.Local)
	yesterday := now.AddDate(0, 0, -1)
	const codex, claude = "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"
	models := []digest.Model{
		{ID: "alpha", HarnessIDs: map[string][]string{"codex": {"alpha-alias"}}},
		{ID: "bravo", HarnessIDs: map[string][]string{"codex": {"bravo-alias"}}},
	}
	allowed := map[string]bool{"codex": true, "claude-code": true}
	groups := map[string][]wire.CockpitAccount{codex: {}, claude: {}}
	day := func(at time.Time, model, effort string, output int64, total *int64) speed.SessionDay {
		d := speed.SessionDay{Day: at.Format("2006-01-02"), Model: model, EffortStatus: "reported",
			Effort: effort, ObservedRequests: 1, ObservedOutputTokens: output}
		if total != nil {
			d.Kinds = &speed.TokenKinds{TotalTokens: total}
		}
		return d
	}
	run := func(responses []speed.SessionResponse, days ...speed.SessionDay) *wire.CockpitUsage {
		v := usageFixture(now)
		v.Ledger.Sessions = nil
		large := int64(1_000_000)
		for i := 0; i < speed.RankCap+1; i++ {
			v.Ledger.Sessions = append(v.Ledger.Sessions, speed.PerfSession{
				Ref: fmt.Sprintf("%016x", i), Source: "claude-code", SubscriptionRef: claude,
				FirstAt: now, LastAt: now, Days: []speed.SessionDay{day(now, "unknown", "", 1, &large)},
			})
		}
		v.Ledger.Sessions = append(v.Ledger.Sessions, speed.PerfSession{
			Ref: "cccccccccccccccc", Key: "scoped-thread", Source: "codex", SubscriptionRef: codex, FirstAt: yesterday, LastAt: now,
			ProjectRef: "codex-project", ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, Days: days,
		})
		v.Ledger.UsageSessions = map[string][]speed.SessionResponse{"scoped-thread": responses}
		return cockpitUsage(v, allowed, groups, true, models, nil)
	}
	scope := func(t *testing.T, w wire.CockpitUsageWindow) wire.CockpitUsageProjectScope {
		t.Helper()
		if len(w.Sessions) == 0 || w.OtherSessions.Count == 0 {
			t.Fatal("expected populated and capped shared session list")
		}
		for _, s := range w.Sessions {
			if s.SubscriptionRef != nil && *s.SubscriptionRef == codex {
				t.Fatal("the Codex session must be below the shared cap")
			}
		}
		for _, s := range *w.SubscriptionProjects {
			if s.SubscriptionRef == codex {
				return s
			}
		}
		t.Fatal("capped verified Codex subscription has no model scope")
		return wire.CockpitUsageProjectScope{}
	}
	checkModel := func(t *testing.T, got wire.CockpitUsageScopedModel, id, effort string, tokens int64) {
		t.Helper()
		if got.Model != id || got.Tokens != tokens || got.Effort == nil || *got.Effort != effort {
			t.Fatalf("want %s %s with %d tokens, got %+v", id, effort, tokens, got)
		}
	}
	t.Run("D698-2 credits each model its own range usage", func(t *testing.T) {
		alpha, bravo := fixture.Requests["outputOnly"], fixture.Requests["cacheWrite"]
		u := run(nil, day(yesterday, "bravo-alias", "high", bravo.Output, &bravo.TotalTokens),
			day(now, "alpha-alias", "low", alpha.Output, &alpha.TotalTokens))
		today := scope(t, u.Today)
		if today.Models == nil || len(*today.Models) != 1 {
			t.Fatalf("today must include only the model used today: %+v", today)
		}
		checkModel(t, (*today.Models)[0], "alpha", "low", alpha.TotalTokens)

		for _, w := range []wire.CockpitUsageWindow{u.Recent7d, u.Recent30d} {
			s := scope(t, w)
			if s.Models == nil || len(*s.Models) != 2 {
				t.Fatalf("expected both models from one capped session: %+v", s.Models)
			}
			checkModel(t, (*s.Models)[0], "bravo", "high", bravo.TotalTokens)
			checkModel(t, (*s.Models)[1], "alpha", "low", alpha.TotalTokens)
			if !(*s.Models)[0].LastObservedAt.Before((*s.Models)[1].LastObservedAt) {
				t.Fatal("the earlier model must carry the observation date for its own configuration")
			}
			if s.SessionCount != 1 || len(s.Projects) != 1 || s.Projects[0].Sessions != 1 ||
				s.Projects[0].Tokens != alpha.TotalTokens+bravo.TotalTokens {
				t.Fatalf("model ranking changed the scoped project totals: %+v", s)
			}
		}
	})
	t.Run("D698-3 preserves observations without attributing unmeasured tokens", func(t *testing.T) {
		observed := fixture.Requests["outputOnly"].Output
		u := run(nil, day(now, "alpha-alias", "low", observed, nil))
		for _, w := range []wire.CockpitUsageWindow{u.Today, u.Recent7d, u.Recent30d} {
			s := scope(t, w)
			if s.Models == nil || len(*s.Models) != 1 {
				t.Fatalf("an output-only observation must retain its model key: %+v", s.Models)
			}
			checkModel(t, (*s.Models)[0], "alpha", "low", 0)
			if s.SessionCount != 0 || len(s.Projects) != 0 || s.OtherProjects != 0 {
				t.Fatalf("model-only observations must not enter scoped project counts: %+v", s)
			}
			if w.Tokens.Complete || w.Tokens.Output != observed+speed.RankCap+1 || w.Tokens.Total != 1_000_000*(speed.RankCap+1) {
				t.Fatalf("known output must not be treated as a complete token total: %+v", w.Tokens)
			}
		}
	})
	t.Run("accounting responses recover only their observed model", func(t *testing.T) {
		bravo := fixture.Requests["cacheWrite"]
		alpha := fixture.Requests["outputOnly"]
		responses := []speed.SessionResponse{
			{Source: "codex", Model: "bravo-alias", Response: speed.Response{At: now,
				Buckets: tokenacct.Buckets{Output: bravo.Output, Input: bravo.TotalTokens - bravo.Output}}},
		}
		u := run(responses, day(now, "bravo-alias", "high", bravo.Output, nil),
			day(now, "alpha-alias", "low", alpha.Output, &alpha.TotalTokens))
		s := scope(t, u.Today)
		if s.Models == nil || len(*s.Models) != 2 {
			t.Fatalf("expected both recorded configurations, got %+v", s.Models)
		}
		checkModel(t, (*s.Models)[0], "bravo", "high", bravo.TotalTokens)
		checkModel(t, (*s.Models)[1], "alpha", "low", alpha.TotalTokens)
	})
}

// macrevb-1303-4: at the full cap (200 projects and 200 sessions in every range) with long Unicode names and titles,
// the usage ranking stays within its share of the 1 MiB cockpit message; fewer rows are listed, the rest are summed
// into "other", and the totals stay exact.
func TestCockpitUsageStaysWithinItsMessageBudget(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	label := strings.Repeat("<", 60)    // near the label bound, expands when JSON escaped
	title := strings.Repeat("会话标题", 24) // 96 runes, the title bound
	var sessions []speed.PerfSession
	for i := 0; i < 2*speed.RankCap; i++ {
		total, in := int64(1000+i), int64(500)
		d := speed.SessionDay{Day: "2026-11-26", Model: "synthetic-alias", EffortStatus: "reported", Effort: "high", ObservedRequests: 1, ObservedOutputTokens: 10,
			Kinds: &speed.TokenKinds{TotalTokens: &total, InputTokens: &in}}
		sessions = append(sessions, speed.PerfSession{Ref: fmt.Sprintf("%016x", i+1), Key: fmt.Sprint(i), Source: "codex", ProjectRef: fmt.Sprintf("%032x", i),
			ProjectLabel: fmt.Sprintf("%s%d", label, i), ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, Title: title,
			SubscriptionRef: "aaaaaaaaaaaaaaaa", FirstAt: now.Add(-time.Hour), LastAt: now, Days: []speed.SessionDay{d}})
	}
	v := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Sessions: sessions}}
	models := []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}}
	groups := map[string][]wire.CockpitAccount{"aaaaaaaaaaaaaaaa": {}}
	u := cockpitUsage(v, map[string]bool{"codex": true}, groups, true, models, nil)
	b, err := json.Marshal(u)
	if err != nil {
		t.Fatal(err)
	}
	if len(b) > cockpitUsageBudget {
		t.Fatalf("usage takes %d bytes, budget %d", len(b), cockpitUsageBudget)
	}
	for _, w := range []wire.CockpitUsageWindow{u.Today, u.Recent7d, u.Recent30d} {
		if w.SessionCount != 2*speed.RankCap || w.OtherSessions.Count == 0 || len(w.Sessions)+w.OtherSessions.Count != w.SessionCount {
			t.Fatalf("sessions %d listed + %d other, of %d", len(w.Sessions), w.OtherSessions.Count, w.SessionCount)
		}
		if len(w.Projects)+w.OtherProjects.Count != w.ProjectCount {
			t.Fatalf("projects %d listed + %d other, of %d", len(w.Projects), w.OtherProjects.Count, w.ProjectCount)
		}
		if w.SubscriptionProjects == nil || len(*w.SubscriptionProjects) != 1 {
			t.Fatal("expected exact scoped project counts in the bounded response")
		}
		scope := (*w.SubscriptionProjects)[0]
		if scope.SessionCount != 2*speed.RankCap || len(scope.Projects) == 0 ||
			len(scope.Projects)+scope.OtherProjects != scope.SessionCount || scope.Projects[0].Tokens != 1000+2*speed.RankCap-1 {
			t.Fatalf("unexpected scoped project ranking after capping: %+v", scope)
		}
		sum := w.OtherSessions.Tokens.Total
		for _, s := range w.Sessions {
			sum += s.Tokens.Total
		}
		if sum != w.Tokens.Total {
			t.Fatalf("listed + other = %d, total %d", sum, w.Tokens.Total)
		}
	}
	// A small ledger keeps every row.
	small := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Sessions: sessions[:20]}}
	if w := cockpitUsage(small, map[string]bool{"codex": true}, groups, true, models, nil).Today; len(w.Sessions) != 20 || w.OtherSessions.Count != 0 {
		t.Fatalf("a small ledger was cut: %d listed, %d other", len(w.Sessions), w.OtherSessions.Count)
	}
	// The aggregate extension stays within the same budget even when every scope has separate project rows.
	manyGroups := map[string][]wire.CockpitAccount{}
	for i := range sessions {
		ref := fmt.Sprintf("%016x", i%128+1)
		sessions[i].SubscriptionRef = ref
		manyGroups[ref] = nil
	}
	many := cockpitUsage(v, map[string]bool{"codex": true}, manyGroups, true, models, nil)
	b, err = json.Marshal(many)
	if err != nil || len(b) > cockpitUsageBudget {
		t.Fatalf("128 scopes take %d bytes, budget %d: %v", len(b), cockpitUsageBudget, err)
	}
	scopes := *many.Today.SubscriptionProjects
	if len(scopes) != len(manyGroups) {
		t.Fatalf("got %d subscription scopes, want %d", len(scopes), len(manyGroups))
	}
	for _, scope := range scopes {
		if scope.SessionCount != len(scope.Projects)+scope.OtherProjects {
			t.Fatalf("scoped project counts drifted under the wire budget: %+v", scope)
		}
		if scope.Models == nil || len(*scope.Models) != 1 || (*scope.Models)[0].Model != "public-model" ||
			(*scope.Models)[0].Effort == nil || *(*scope.Models)[0].Effort != "high" {
			t.Fatalf("the leading observed model was lost under the wire budget: %+v", scope.Models)
		}
	}
}
