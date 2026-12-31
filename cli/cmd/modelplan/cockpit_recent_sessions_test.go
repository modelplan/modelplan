// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// D63: the 7-day time view's sessions come from the recorded ledger, bounded to seven days and 200 rows, newest
// first, with only a last sighting, the last day's model and dated effort, a project label while labels are on and a
// verified subscription.
func TestCockpitRecentSessionsKeepsSevenBoundedDaysOfLastSightings(t *testing.T) {
	now := time.Date(2026, 11, 8, 12, 0, 0, 0, time.UTC)
	day := func(model, effort, status string) []speed.SessionDay {
		return []speed.SessionDay{{Day: "2026-11-01", Model: "other", Effort: "low", EffortStatus: "reported"}, {Day: "2026-11-02", Model: model, Effort: effort, EffortStatus: status}}
	}
	sessions := []speed.PerfSession{
		{Ref: "1111111111111111", Source: "codex", ProjectRef: "p1", ProjectLabel: "Synthetic project", SubscriptionRef: "aaaaaaaaaaaaaaaa", LastAt: now.Add(-2 * time.Hour), Days: day("synthetic-alias", "high", "reported"),
			LastRequests: []speed.SessionRequest{{Model: "synthetic-alias", Effort: "high", At: time.Date(2026, 11, 2, 12, 0, 0, 0, time.Local), Exact: true}}},
		{Ref: "2222222222222222", Source: "codex", SubscriptionRef: "bbbbbbbbbbbbbbbb", LastAt: now.Add(-6 * 24 * time.Hour), Days: day("unknown-secret", "secret", "reported")},
		{Ref: "3333333333333333", Source: "codex", LastAt: now.Add(-8 * 24 * time.Hour), Days: day("synthetic-alias", "high", "reported")},
		{Ref: "4444444444444444", Source: "claude-code", LastAt: now.Add(-time.Hour), Days: day("synthetic-alias", "high", "reported")},
		{Ref: "not-a-reference", Source: "codex", LastAt: now.Add(-time.Hour)},
		{Ref: "5555555555555555", Source: "codex", LastAt: now.Add(time.Hour)},
		{Ref: "6666666666666666", Source: "codex", LastAt: now.Add(-time.Minute), Days: day("synthetic-alias", "medium", "unreported")},
	}
	allowed := map[string]bool{consent.ScopeCodexLocalHistory: true}
	scopes := map[string]string{"codex": consent.ScopeCodexLocalHistory, "claude-code": consent.ScopeClaudeLocalHistory}
	verified := map[string]*wire.CockpitSubscriptionDetails{"aaaaaaaaaaaaaaaa": {}}
	models := []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}}
	got := cockpitWindowSessions(sessions, allowed, scopes, verified, true, models, now)
	if len(got) != 3 || got[0].SessionRef != "6666666666666666" || got[1].SessionRef != "1111111111111111" || got[2].SessionRef != "2222222222222222" {
		t.Fatalf("seven admitted days, newest first, references only: %+v", got)
	}
	first := got[1]
	if first.Model != "public-model" || first.Effort == nil || *first.Effort != "high" || first.ProjectLabel == nil || *first.ProjectLabel != "Synthetic project" ||
		first.SubscriptionRef == nil || *first.SubscriptionRef != "aaaaaaaaaaaaaaaa" || !first.LastObservedAt.Equal(now.Add(-2*time.Hour)) {
		t.Fatalf("last day and verified binding: %+v", first)
	}
	if got[2].Model != "unknown" || got[2].Effort != nil || got[2].SubscriptionRef != nil {
		t.Fatalf("untrusted fields and unverified bindings stay out: %+v", got[2])
	}
	if got[0].Effort != nil {
		t.Fatalf("an unreported effort stays unknown: %+v", got[0])
	}
	hidden := cockpitWindowSessions(sessions, allowed, scopes, verified, false, models, now)
	if hidden[1].ProjectLabel != nil {
		t.Fatalf("project labels off: %+v", hidden[1])
	}
	// glm-909-1: the wire row says whether a session has a project, so a hidden name never reads "No project".
	if first.ProjectState != wire.ProjectNamed || got[2].ProjectState != wire.ProjectNone {
		t.Fatalf("project state with labels on: %q / %q", first.ProjectState, got[2].ProjectState)
	}
	if hidden[1].ProjectState != wire.ProjectHidden || hidden[2].ProjectState != wire.ProjectNone {
		t.Fatalf("project state with labels off: %q / %q", hidden[1].ProjectState, hidden[2].ProjectState)
	}
	unnamed := cockpitWindowSessions([]speed.PerfSession{{Ref: "8888888888888888", Source: "codex", ProjectRef: "p2", LastAt: now.Add(-time.Hour)}}, allowed, scopes, verified, true, models, now)
	if len(unnamed) != 1 || unnamed[0].ProjectState != wire.ProjectUnnamed || unnamed[0].ProjectLabel == nil || *unnamed[0].ProjectLabel != "Unnamed project" {
		t.Fatalf("a project with no stored name: %+v", unnamed)
	}
	many := make([]speed.PerfSession, 0, 260)
	for i := 0; i < 260; i++ {
		many = append(many, speed.PerfSession{Ref: "7777777777777" + string(rune('a'+i%6)) + string(rune('a'+(i/6)%6)) + string(rune('a'+(i/36)%6)), Source: "codex", LastAt: now.Add(-time.Duration(i) * time.Minute)})
	}
	if window := cockpitWindowSessions(many, allowed, scopes, verified, true, models, now); len(window) != len(many) || !window[0].LastObservedAt.Equal(now) {
		t.Fatalf("full window before the tape limit: %d", len(window))
	}
}

// glm-737-1: the newest day by date wins even when the days were read out of order.
func TestCockpitRecentSessionsTakeTheNewestDayByDate(t *testing.T) {
	now := time.Date(2026, 11, 8, 12, 0, 0, 0, time.UTC)
	sessions := []speed.PerfSession{{Ref: "1111111111111111", Source: "codex", LastAt: now.Add(-time.Hour), Days: []speed.SessionDay{
		{Day: "2026-11-05", Model: "synthetic-alias", Effort: "high", EffortStatus: "reported"},
		{Day: "2026-11-02", Model: "other", Effort: "low", EffortStatus: "reported"}},
		LastRequests: []speed.SessionRequest{
			{Model: "synthetic-alias", Effort: "high", At: time.Date(2026, 11, 5, 12, 0, 0, 0, time.Local), Exact: true},
			{Model: "other", Effort: "low", At: time.Date(2026, 11, 2, 12, 0, 0, 0, time.Local), Exact: true},
		}}}
	models := []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}}
	got := cockpitWindowSessions(sessions, map[string]bool{consent.ScopeCodexLocalHistory: true}, map[string]string{"codex": consent.ScopeCodexLocalHistory}, nil, true, models, now)
	if len(got) != 1 || got[0].Model != "public-model" || got[0].Effort == nil || *got[0].Effort != "high" {
		t.Fatalf("newest day by date: %+v", got)
	}
}

func TestCockpitRecentSessionsLastRequestEffort(t *testing.T) {
	now := time.Date(2026, 11, 8, 12, 0, 0, 0, time.Local)
	day := now.Format(time.DateOnly)
	ref := "aaaaaaaaaaaaaaaa"
	models := []digest.Model{{ID: "public-model", Recommended: "low", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}}
	// Low, high, low produces two groups. Only the last request dates the return to low.
	session := speed.PerfSession{
		Ref: "1111111111111111", Source: "codex", SubscriptionRef: ref, LastAt: now,
		Days: []speed.SessionDay{
			{Day: day, Model: "synthetic-alias", Effort: "low", EffortStatus: "reported", ObservedRequests: 2},
			{Day: day, Model: "synthetic-alias", Effort: "high", EffortStatus: "reported", ObservedRequests: 1},
		},
	}
	low := speed.SessionRequest{Model: "synthetic-alias", Effort: "low", At: now, Exact: true}
	for _, tc := range []struct {
		name     string
		requests []speed.SessionRequest
		want     string
	}{
		{"returned to low", []speed.SessionRequest{low}, "low"},
		{"old ledger", nil, ""},
		{"missing time", []speed.SessionRequest{{Model: low.Model, Effort: "high"}}, ""},
		{"older day", []speed.SessionRequest{{Model: low.Model, Effort: "high", At: now.Add(-24 * time.Hour)}}, ""},
		{"unreported", []speed.SessionRequest{{Model: low.Model, At: now, Exact: true}}, ""},
		{"newer than rounded minute", []speed.SessionRequest{low, {Model: low.Model, Effort: "high", At: now.Add(-time.Minute)}}, "low"},
		{"overlapping minute", []speed.SessionRequest{low, {Model: low.Model, Effort: "high", At: now}}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			session.LastRequests = tc.requests
			verified := map[string]*wire.CockpitSubscriptionDetails{ref: {}}
			got := cockpitWindowSessions([]speed.PerfSession{session}, map[string]bool{consent.ScopeCodexLocalHistory: true},
				map[string]string{"codex": consent.ScopeCodexLocalHistory}, verified, false, models, now)
			if len(got) != 1 || got[0].Model != models[0].ID {
				t.Fatalf("recent sessions: %+v", got)
			}
			tokens := int64(100)
			got[0].TotalTokens = &tokens
			cockpitMainModels(got, verified, models)
			main := verified[ref].MainModel
			if main == nil || main.Model != models[0].ID {
				t.Fatalf("main model: %+v", main)
			}
			if main.Recommended != (tc.want == models[0].Recommended) {
				t.Errorf("main model: %+v", main)
			}
			for name, effort := range map[string]*string{"session": got[0].Effort, "main model": main.Effort} {
				if effort == nil {
					if tc.want != "" {
						t.Errorf("%s effort missing, want %q", name, tc.want)
					}
				} else if tc.want == "" || *effort != tc.want {
					t.Errorf("%s effort = %q, want %q", name, *effort, tc.want)
				}
			}
		})
	}
}

// The field crosses the app-server only for a client that negotiated cockpitSessionsV1.
func TestCockpitRecentSessionsNeedTheNegotiatedCapability(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: 0}
	cache := t.TempDir()
	ledger := speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-48 * time.Hour), Rows: []speed.PerfRow{}, Live: []speed.LiveRecord{},
		Sessions: []speed.PerfSession{{Ref: "1111111111111111", Source: "codex", LastAt: now.Add(-24 * time.Hour), GrantEpoch: epoch}}}
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0600); err != nil {
		t.Fatal(err)
	}
	admission := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory}}
	got, err := (sharedCockpit{cache: cache}).cockpitDetails(context.Background(), appserver.View{}, admission, nil)
	if err != nil || got.RecentSessions != nil {
		t.Fatalf("without the capability the field is omitted: %+v, %v", got.RecentSessions, err)
	}
	got, err = (sharedCockpit{cache: cache}).cockpitDetails(appserver.WithCockpitSessionsForTest(context.Background()), appserver.View{}, admission, nil)
	if err != nil || len(got.RecentSessions) != 1 || got.RecentSessions[0].SessionRef != "1111111111111111" {
		t.Fatalf("negotiated, the admitted recorded session crosses: %+v, %v", got.RecentSessions, err)
	}
}

// macrevb-1299-9: a Codex session under no named model is exported as the dated fallback model with the
// approximation flag; an observed model never carries the flag.
func TestCockpitRecentSessionsMarkTheDatedFallbackModel(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	fallback := speed.FallbackModel("2026-11-26")
	models := []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}, {ID: fallback}}
	sessions := []speed.PerfSession{
		{Ref: "1111111111111111", Source: "codex", LastAt: now.Add(-time.Hour), Days: []speed.SessionDay{{Day: "2026-11-26", Model: "synthetic-alias", EffortStatus: "unreported"}}},
		{Ref: "2222222222222222", Source: "codex", LastAt: now.Add(-2 * time.Hour)},
		{Ref: "3333333333333333", Source: "codex", LastAt: now.Add(-3 * time.Hour), Days: []speed.SessionDay{{Day: "2026-11-26", Model: "codex-auto-review", EffortStatus: "unreported"}}},
	}
	allowed := map[string]bool{consent.ScopeCodexLocalHistory: true}
	scopes := map[string]string{"codex": consent.ScopeCodexLocalHistory}
	got := cockpitWindowSessions(sessions, allowed, scopes, nil, true, models, now)
	if len(got) != 3 {
		t.Fatalf("%+v", got)
	}
	if got[0].Model != "public-model" || got[0].ModelApprox {
		t.Fatalf("an observed model: %+v", got[0])
	}
	for _, s := range got[1:] {
		if s.Model != fallback || !s.ModelApprox {
			t.Fatalf("no named model: %+v, want %s approximated", s, fallback)
		}
	}
	// A fallback the publication does not list stays unknown, never flagged.
	if got := cockpitWindowSessions(sessions[1:2], allowed, scopes, nil, true, models[:1], now); got[0].Model != "unknown" || got[0].ModelApprox {
		t.Fatalf("an unlisted fallback: %+v", got[0])
	}
}

// macrevb-1299-4: a session still recorded under the older project rule is published in the usage rankings with
// a valid kind and without the older rule's grouping.
func TestCockpitUsageOlderRuleSessionHasAPublishedKind(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	total := int64(100)
	d := speed.SessionDay{Day: "2026-11-26", Model: "synthetic-alias", EffortStatus: "unreported", ObservedRequests: 1, ObservedOutputTokens: 10,
		Kinds: &speed.TokenKinds{TotalTokens: &total}}
	v := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Sessions: []speed.PerfSession{
		{Ref: "1111111111111111", Key: "k1", Source: "codex", ProjectRef: "old-guess", ProjectLabel: "old-label", ProjectRule: 1, LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
	}}}
	u := cockpitUsage(v, map[string]bool{"codex": true}, nil, true, nil, nil)
	for _, p := range u.Today.Projects {
		if p.Kind != wire.ProjectKindNone || p.Label != nil {
			t.Fatalf("project row: %+v", p)
		}
	}
	for _, s := range u.Today.Sessions {
		if s.ProjectKind != wire.ProjectKindNone || s.ProjectRef != nil || s.ProjectLabel != nil {
			t.Fatalf("session row: %+v", s)
		}
	}
}

// The widget result must include a subscription whose sessions all fall outside the tape.
func TestCockpitMainModelRanksBeyondRecentSessionLimit(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch}
	refs := []string{"aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"}
	ledger := speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-8 * 24 * time.Hour)}
	tokens := int64(100)
	for i := 0; i < 405; i++ {
		ref, model := refs[0], "new-model"
		if i >= 200 {
			model = "old-model"
		}
		if i >= 401 {
			ref = refs[1]
		}
		ledger.Sessions = append(ledger.Sessions, speed.PerfSession{
			Ref: fmt.Sprintf("%016x", i+1), Key: fmt.Sprintf("synthetic-%d", i), Source: "codex", SubscriptionRef: ref,
			GrantEpoch: epoch, LastAt: now.Add(-time.Duration(i+1) * time.Minute),
			Days: []speed.SessionDay{{Day: now.Format("2006-01-02"), Model: model, Effort: "high", EffortStatus: "reported", Kinds: &speed.TokenKinds{TotalTokens: &tokens}}},
		})
	}
	cache := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0600); err != nil {
		t.Fatal(err)
	}
	admission := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory}}
	view := appserver.View{PublicModels: []digest.Model{{ID: "new-model", Name: "New model"}, {ID: "old-model", Name: "Old model", Recommended: "high"}}}
	groups := map[string][]wire.CockpitAccount{refs[0]: {}, refs[1]: {}}
	got, err := (sharedCockpit{cache: cache}).cockpitDetails(appserver.WithCockpitSessionsForTest(context.Background()), view, admission, groups)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.RecentSessions) != 200 || !got.RecentSessions[0].LastObservedAt.Equal(ledger.Sessions[0].LastAt) ||
		!got.RecentSessions[199].LastObservedAt.Equal(ledger.Sessions[199].LastAt) {
		t.Fatalf("recent tape should contain the newest 200 sessions, got %d", len(got.RecentSessions))
	}
	for i, sub := range got.Subscriptions {
		raw, err := json.Marshal(sub)
		if err != nil {
			t.Fatal(err)
		}
		var decoded struct {
			MainModel *struct {
				Model              string
				SessionCount       int
				TotalTokens        int64
				WindowSessionCount int
				TokenSessionCount  int
				Basis              string
				Coverage           string
			}
		}
		if err := json.Unmarshal(raw, &decoded); err != nil {
			t.Fatal(err)
		}
		counts := []int{201, 4}
		windowCounts := []int{401, 4}
		m := decoded.MainModel
		if m == nil || m.Model != "old-model" || m.SessionCount != counts[i] || m.TotalTokens != int64(counts[i])*tokens || m.WindowSessionCount != windowCounts[i] || m.TokenSessionCount != windowCounts[i] || m.Basis != "total-tokens" {
			t.Fatalf("subscription %d main model = %+v", i, m)
		}
	}
}

func TestCockpitMainModelCoverageAndEffort(t *testing.T) {
	ref := "aaaaaaaaaaaaaaaa"
	tokens := int64(10)
	high := "high"
	models := []digest.Model{{ID: "a", Name: "A", Recommended: high}, {ID: "b", Name: "B"}}
	sessions := []wire.CockpitRecentSession{
		{SessionRef: "1111111111111111", SubscriptionRef: &ref, Model: "a", Effort: &high},
		{SessionRef: "2222222222222222", SubscriptionRef: &ref, Model: "a", TotalTokens: &tokens},
		{SessionRef: "3333333333333333", SubscriptionRef: &ref, Model: "b", TotalTokens: &tokens},
		{SessionRef: "4444444444444444", SubscriptionRef: &ref, Model: "b", TotalTokens: &tokens, ModelApprox: true},
		{SessionRef: "5555555555555555", Model: "b", TotalTokens: &tokens},
	}
	verified := map[string]*wire.CockpitSubscriptionDetails{ref: {}}
	cockpitMainModels(sessions, verified, models)
	got := verified[ref].MainModel
	if got == nil || got.Model != "a" || got.Coverage != "partial" || got.WindowSessionCount != 4 || got.TokenSessionCount != 2 || got.TotalTokens != 10 || got.SessionCount != 1 || got.Effort == nil || *got.Effort != high || !got.Recommended {
		t.Fatalf("rank, coverage and latest effort: %+v", got)
	}
}

// The widget keeps one reply while the cockpit is closed, so the ranking says when its winner stops holding.
func TestCockpitMainModelValidUntilTheWinnerChanges(t *testing.T) {
	ref := "aaaaaaaaaaaaaaaa"
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	day := 24 * time.Hour
	session := func(id int, model string, age time.Duration, tokens int64) wire.CockpitRecentSession {
		return wire.CockpitRecentSession{SessionRef: fmt.Sprintf("%016x", id), SubscriptionRef: &ref, Model: model, TotalTokens: &tokens, LastObservedAt: now.Add(-age)}
	}
	models := []digest.Model{{ID: "a", Name: "A"}, {ID: "b", Name: "B"}}
	for _, c := range []struct {
		name     string
		sessions []wire.CockpitRecentSession
		want     time.Duration // age of the session whose leaving changes the winner
	}{
		// a: 60 -> 50 (still first) -> 20 when the five-day-old session leaves.
		{"overtaken", []wire.CockpitRecentSession{session(1, "a", 6*day, 10), session(2, "a", 5*day, 30), session(3, "a", day, 20), session(4, "b", 2*day, 40)}, 5 * day},
		// A tie goes to the lower model id, so a keeps first place at equal totals.
		{"tie holds", []wire.CockpitRecentSession{session(1, "a", 6*day, 10), session(2, "a", day, 20), session(3, "b", 2*day, 20)}, day},
		{"last session leaves", []wire.CockpitRecentSession{session(1, "a", 3*day, 10), session(2, "a", day, 20)}, day},
		{"same instant leaves together", []wire.CockpitRecentSession{session(1, "a", 4*day, 30), session(2, "b", 4*day, 25), session(3, "a", day, 5), session(4, "b", day, 1)}, day},
	} {
		verified := map[string]*wire.CockpitSubscriptionDetails{ref: {}}
		cockpitMainModels(c.sessions, verified, models)
		raw, err := json.Marshal(verified[ref].MainModel)
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Model      string
			ValidUntil time.Time
		}
		if err := json.Unmarshal(raw, &got); err != nil {
			t.Fatal(err)
		}
		if want := now.Add(-c.want).Add(7 * day); got.Model != "a" || !got.ValidUntil.Equal(want) {
			t.Errorf("%s: model %q valid until %v, want a until %v", c.name, got.Model, got.ValidUntil, want)
		}
	}
}
