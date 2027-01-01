// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"slices"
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
		{Ref: "1111111111111111", Key: "k1", Source: "codex", ProjectRef: "r1", ProjectLabel: "sample-site", ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, Title: "Fix the tape", TitleOrigin: speed.TitleNamed, LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
		{Ref: "2222222222222222", Key: "k2", Source: "codex", ProjectRef: "r2", ProjectKind: speed.KindIndependent, ProjectRule: speed.CurrentProjectRule, Title: "A chat", TitleOrigin: speed.TitleNamed, LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
		{Ref: "3333333333333333", Key: "k3", Source: "claude-code", ProjectRef: "r3", ProjectKind: speed.KindHome, ProjectRule: speed.CurrentProjectRule, LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
		{Ref: "4444444444444444", Key: "k4", Source: "gemini", ProjectRef: "r4", ProjectLabel: "hidden-source", ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, LastAt: now, FirstAt: now, Days: []speed.SessionDay{d}},
	}}}
}

// --- arch K2: the knob's comparison, from verified publication data and the personal current effort ---

func k2Digest() *digest.Digest {
	effort := func(key string, ability float64, within *float64, cost, time float64) digest.Effort {
		return digest.Effort{Effort: key, Label: key, Ability: &ability, AbilityWithinModel: within, Cost: &cost, Time: &time, Chained: true}
	}
	f := func(v float64) *float64 { return &v }
	ladder := func() []digest.Effort {
		// clientv17_test.go:55: XHigh→Max falls on the cross-model index (50.2→48.79) while the chain rises 46→47.58.
		return []digest.Effort{effort("low", 30, nil, 1, 1), effort("medium", 40, f(40), 1.5, 2), effort("high", 45, f(44), 2, 3),
			effort("xhigh", 50.2, f(46), 3, 4), effort("max", 48.79, f(47.58), 4, 8)}
	}
	return &digest.Digest{Source: digest.ComponentClient, PublicationID: "0123456789abcdef01234567", Models: []digest.Model{
		{ID: "alpha", Name: "Alpha", DeveloperID: "openai", Recommended: "high", HarnessIDs: map[string][]string{"codex": {"alpha-alias"}, "claude-code": {"alpha-cc"}}, Efforts: ladder()},
		{ID: "bravo", Name: "Bravo", DeveloperID: "openai", Recommended: "medium", HarnessIDs: map[string][]string{"codex": {"bravo-alias"}}, Efforts: ladder()},
		{ID: "charlie", Name: "Charlie", DeveloperID: "openai", Recommended: "high", HarnessIDs: map[string][]string{"codex": {"charlie-alias"}}, Efforts: ladder()},
	}}
}

// k2Tokens reads the independent cost fixture's request totals, so the ranking order rests on the shared fixture.
func k2Tokens(t *testing.T) (large, small int64) {
	t.Helper()
	raw, err := os.ReadFile("../../../testdata/cost-fixture/independent-cost.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Requests map[string]struct{ TotalTokens int64 }
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	a, b := fixture.Requests["cacheWrite"].TotalTokens, fixture.Requests["outputOnly"].TotalTokens
	if a <= 0 || b <= 0 || a == b {
		t.Fatalf("cost fixture totals: %d %d", a, b)
	}
	return max(a, b), min(a, b)
}

func k2Session(ref, source, sub, model, effort string, at time.Time, total int64) speed.PerfSession {
	status := "reported"
	if effort == "" {
		status = "unreported"
	}
	return speed.PerfSession{Ref: ref, Key: "key-" + ref, Source: source, SubscriptionRef: sub, ProjectRef: "p-" + ref, ProjectKind: speed.KindRepo,
		ProjectRule: speed.CurrentProjectRule, FirstAt: at, LastAt: at, Days: []speed.SessionDay{{Day: at.Format(time.DateOnly), Model: model,
			EffortStatus: status, Effort: effort, ObservedRequests: 1, ObservedOutputTokens: 1, Kinds: &speed.TokenKinds{TotalTokens: &total}}}}
}

// k2Live is a live record of a thread's current configuration at at.
func k2Live(ref, sub, model, effort string, at time.Time) speed.LiveRecord {
	return speed.LiveRecord{Key: "key-" + ref, Ref: ref, Source: "codex", Model: model, Effort: effort, SubscriptionRef: sub, StartedAt: at, LastAt: at}
}

func k2View(now time.Time, sessions ...speed.PerfSession) speed.PerfView {
	return speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Sessions: sessions}}
}

func k2Scope(t *testing.T, scopes []wire.CockpitComparisonScope, scope string) wire.CockpitComparisonScope {
	t.Helper()
	for _, s := range scopes {
		if s.Scope == scope {
			return s
		}
	}
	t.Fatalf("no scope %q in %+v", scope, scopes)
	return wire.CockpitComparisonScope{}
}

func k2HasScope(scopes []wire.CockpitComparisonScope, scope string) bool {
	for _, s := range scopes {
		if s.Scope == scope {
			return true
		}
	}
	return false
}

func k2Model(scope wire.CockpitComparisonScope, id string) *wire.CockpitComparisonModel {
	for i := range scope.Models {
		if scope.Models[i].Model == id {
			return &scope.Models[i]
		}
	}
	return nil
}

func k2Current(t *testing.T, scope wire.CockpitComparisonScope, id, effort, basis string) {
	t.Helper()
	m := k2Model(scope, id)
	if m == nil {
		t.Fatalf("scope %s lacks %s: %+v", scope.Scope, id, scope.Models)
	}
	if effort == "" {
		if m.Current != nil {
			t.Fatalf("scope %s %s: want no current effort, got %+v", scope.Scope, id, *m.Current)
		}
		return
	}
	if m.Current == nil || m.Current.Effort != effort || m.Current.Basis != basis {
		t.Fatalf("scope %s %s: want %s (%s), got %+v", scope.Scope, id, effort, basis, m.Current)
	}
}

func k2Order(t *testing.T, scope wire.CockpitComparisonScope, ids ...string) {
	t.Helper()
	got := []string{}
	for _, m := range scope.Models {
		got = append(got, m.Model)
	}
	if strings.Join(got, ",") != strings.Join(ids, ",") {
		t.Fatalf("scope %s order %v, want %v", scope.Scope, got, ids)
	}
}

const k2X, k2Y, k2Hidden = "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"

var k2Sources = map[string]bool{"codex": true, "claude-code": true}
var k2Verified = map[string]bool{k2X: true, k2Y: true}

func TestK2ComparisonValuesComeFromK1AndTheVerifiedPublication(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, _ := k2Tokens(t)
	v := k2View(now, k2Session("1000000000000001", "codex", k2X, "alpha-alias", "xhigh", now.Add(-time.Hour), large))
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000001", k2X, "alpha-alias", "xhigh", now.Add(-30*time.Minute))}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	if got == nil || got.PublicationID != "0123456789abcdef01234567" {
		t.Fatalf("comparison: %+v", got)
	}
	k2Current(t, k2Scope(t, got.Today, k2X), "alpha", "xhigh", "live")
	if len(got.Ladders) != 1 || got.Ladders[0].Model != "alpha" || got.Ladders[0].Current != "xhigh" ||
		strings.Join(got.Ladders[0].Efforts, ",") != "low,medium,high,xhigh,max" || len(got.Ladders[0].Targets) != 5 {
		t.Fatalf("ladder: %+v", got.Ladders)
	}
	targets := got.Ladders[0].Targets
	max, same, low := targets[4], targets[3], targets[0]
	if max.Effort != "max" || max.AbilityPercent == nil || *max.AbilityPercent != 3 || math.Abs(*max.AbilityDelta-1.58) > 1e-9 ||
		*max.AbilityBaseline != 46 || *max.AbilityTarget != 47.58 {
		t.Fatalf("XHigh→Max must read the chain (+3%%, +1.58), never the falling index: %+v", max)
	}
	if *max.CostRatio != 4.0/3 || *max.SpeedRatio != 0.5 {
		t.Fatalf("cost target/current and speed current/target: %+v", max)
	}
	if same.AbilityPercent == nil || *same.AbilityPercent != 0 || *same.CostRatio != 1 {
		t.Fatalf("same effort: %+v", same)
	}
	if low.AbilityDelta != nil || low.AbilityPercent != nil || low.CostRatio == nil {
		t.Fatalf("a missing bridge empties only the ability values: %+v", low)
	}
	// The values are personal: they never enter the public publication fields.
	b, err := json.Marshal(wire.CockpitDetails{EffortComparisons: got})
	if err != nil || !strings.Contains(string(b), `"effortComparisons"`) || strings.Contains(string(b), `"publishedModels"`) {
		t.Fatalf("encoded: %s %v", b, err)
	}
	if cockpitComparisons(k2View(now), &digest.Digest{Source: "server"}, k2Sources, k2Verified, nil) != nil ||
		cockpitComparisons(k2View(now), nil, k2Sources, k2Verified, nil) != nil {
		t.Fatal("a comparison without the verified client publication")
	}
}

func TestK2SameThreadAcrossSourcesCountsOnceAndLiveRefinesTheEffort(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	v := k2View(now,
		k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-2*time.Hour), small),
		k2Session("1000000000000002", "codex", k2X, "bravo-alias", "medium", now.Add(-3*time.Hour), large))
	// The same thread is also a live record (newer, at xhigh) and the same model arrives from Claude Code's alias.
	v.Ledger.Live = []speed.LiveRecord{
		{Key: "key-1000000000000001", Ref: "1000000000000001", Source: "codex", Model: "alpha-alias", Effort: "xhigh", SubscriptionRef: k2X, StartedAt: now.Add(-3 * time.Hour), LastAt: now.Add(-time.Minute)},
		// A live record of a model with no recorded usage in the range refines nothing and adds no model.
		{Key: "key-1000000000000009", Ref: "1000000000000009", Source: "codex", Model: "charlie-alias", Effort: "low", SubscriptionRef: k2X, StartedAt: now.Add(-time.Hour), LastAt: now.Add(-time.Minute)},
	}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	for _, scope := range []wire.CockpitComparisonScope{k2Scope(t, got.Today, k2X), k2Scope(t, got.Today, "all")} {
		k2Order(t, scope, "bravo", "alpha")
		if m := k2Model(scope, "alpha"); m.Tokens != small {
			t.Fatalf("the thread's tokens count once: %+v", m)
		}
		k2Current(t, scope, "alpha", "xhigh", "live")
		// Bravo has recorded history only: it ranks, with no baseline.
		k2Current(t, scope, "bravo", "", "")
	}
}

func TestK2SameModelOnTwoAccountsKeepsEachBaseline(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	v := k2View(now,
		k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-time.Hour), large),
		k2Session("1000000000000002", "codex", k2Y, "alpha-alias", "low", now.Add(-2*time.Hour), small))
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000002", k2Y, "alpha-alias", "low", now.Add(-2*time.Hour)),
		k2Live("1000000000000001", k2X, "alpha-alias", "high", now.Add(-time.Hour))}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	k2Current(t, k2Scope(t, got.Today, k2X), "alpha", "high", "live")
	k2Current(t, k2Scope(t, got.Today, k2Y), "alpha", "low", "live")
	all := k2Scope(t, got.Today, "all")
	k2Current(t, all, "alpha", "high", "live")
	if m := k2Model(all, "alpha"); m.Tokens != large+small {
		t.Fatalf("all sums both accounts: %+v", m)
	}
	if k2Model(k2Scope(t, got.Today, k2Y), "alpha").Tokens != small {
		t.Fatal("one account's usage leaked into the other")
	}
}

func TestK2HiddenMemberAndUnboundSessions(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	v := k2View(now,
		k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-time.Hour), small),
		k2Session("1000000000000002", "codex", k2Hidden, "charlie-alias", "max", now.Add(-time.Hour), 100*large),
		k2Session("1000000000000003", "codex", "", "bravo-alias", "low", now.Add(-time.Hour), large),
		k2Session("1000000000000004", "gemini", "", "charlie-alias", "max", now.Add(-time.Hour), 100*large))
	// The hidden member's live record reaches no scope either.
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000003", "", "bravo-alias", "low", now.Add(-time.Hour)),
		k2Live("1000000000000002", k2Hidden, "alpha-alias", "max", now.Add(-time.Minute))}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	if k2HasScope(got.Today, k2Hidden) {
		t.Fatal("an unverified subscription has a scope")
	}
	k2Order(t, k2Scope(t, got.Today, "all"), "bravo", "alpha")
	k2Current(t, k2Scope(t, got.Today, "all"), "bravo", "low", "live")
	k2Current(t, k2Scope(t, got.Today, "all"), "alpha", "", "")
	k2Order(t, k2Scope(t, got.Today, k2X), "alpha")
	k2Current(t, k2Scope(t, got.Today, k2X), "alpha", "", "")
	if got.Today[0].Scope != "all" {
		t.Fatalf("all comes first: %+v", got.Today)
	}
}

func TestK2RanksModelsBelowTheSessionCap(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	sessions := []speed.PerfSession{}
	for i := 0; i < speed.RankCap+5; i++ {
		sessions = append(sessions, k2Session(fmt.Sprintf("%016x", 0x2000+i), "claude-code", k2Y, "alpha-cc", "high", now.Add(-time.Hour), 1_000*large))
	}
	sessions = append(sessions, k2Session("1000000000000001", "codex", k2X, "bravo-alias", "xhigh", now.Add(-time.Hour), small))
	v := k2View(now, sessions...)
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000001", k2X, "bravo-alias", "xhigh", now.Add(-time.Hour))}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	k2Order(t, k2Scope(t, got.Today, k2X), "bravo")
	k2Current(t, k2Scope(t, got.Today, k2X), "bravo", "xhigh", "live")
	all := k2Scope(t, got.Today, "all")
	k2Order(t, all, "alpha", "bravo")
	if k2Model(all, "alpha").Tokens != int64(speed.RankCap+5)*1_000*large || k2Model(all, "bravo").Tokens != small {
		t.Fatalf("tokens: %+v", all.Models)
	}
}

func TestK2OutOfOrderAndMissingEfforts(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	// Newest first in the ledger and out of order in the live records; the newest live record decides.
	v := k2View(now,
		k2Session("1000000000000003", "codex", k2X, "alpha-alias", "max", now.Add(-time.Hour), small),
		k2Session("1000000000000001", "codex", k2X, "alpha-alias", "low", now.Add(-3*time.Hour), small),
		k2Session("1000000000000002", "codex", k2X, "alpha-alias", "medium", now.Add(-2*time.Hour), small),
		// Bravo and Charlie have recorded history only (Bravo's newest unreported, Charlie's not on its ladder).
		k2Session("1000000000000005", "codex", k2X, "bravo-alias", "", now.Add(-time.Hour), large),
		k2Session("1000000000000004", "codex", k2X, "bravo-alias", "high", now.Add(-2*time.Hour), large),
		// Charlie reports an effort its published ladder lacks.
		k2Session("1000000000000006", "codex", k2X, "charlie-alias", "ultra", now.Add(-time.Hour), small))
	v.Ledger.Live = []speed.LiveRecord{
		{Key: "a", Ref: "1000000000000001", Source: "codex", Model: "alpha-alias", Effort: "low", SubscriptionRef: k2X, LastAt: now.Add(-50 * time.Minute)},
		{Key: "b", Ref: "1000000000000003", Source: "codex", Model: "alpha-alias", Effort: "high", SubscriptionRef: k2X, LastAt: now.Add(-30 * time.Minute)},
	}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	x := k2Scope(t, got.Today, k2X)
	k2Current(t, x, "alpha", "high", "live")
	k2Current(t, x, "bravo", "", "")
	k2Current(t, x, "charlie", "", "")
	if k2Model(x, "bravo").Tokens != 2*large || k2Model(x, "charlie").Tokens != small {
		t.Fatalf("a model without a reliable current effort is still listed with its usage: %+v", x.Models)
	}
	for _, l := range got.Ladders {
		if l.Model != "alpha" || l.Current != "high" {
			t.Fatalf("a ladder without a reported current effort (no ★ fallback): %+v", l)
		}
	}
}

func TestK2RangesAndScopesNeverShareABaseline(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	yesterday := now.Add(-23 * time.Hour) // still a live record, but before today's midnight
	large, small := k2Tokens(t)
	v := k2View(now,
		k2Session("1000000000000001", "codex", k2X, "alpha-alias", "low", now.Add(-time.Hour), small),
		k2Session("1000000000000002", "codex", k2Y, "alpha-alias", "max", yesterday, large),
		k2Session("1000000000000003", "codex", k2X, "bravo-alias", "xhigh", now.AddDate(0, 0, -10), large))
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000002", k2Y, "alpha-alias", "max", yesterday),
		k2Live("1000000000000001", k2X, "alpha-alias", "low", now.Add(-time.Hour))}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	k2Order(t, k2Scope(t, got.Today, "all"), "alpha")
	k2Current(t, k2Scope(t, got.Today, "all"), "alpha", "low", "live")
	if k2HasScope(got.Today, k2Y) {
		t.Fatal("today has no usage on Y")
	}
	k2Current(t, k2Scope(t, got.Recent7d, "all"), "alpha", "low", "live")
	k2Current(t, k2Scope(t, got.Recent7d, k2Y), "alpha", "max", "live")
	k2Order(t, k2Scope(t, got.Recent7d, k2X), "alpha")
	k2Order(t, k2Scope(t, got.Recent30d, k2X), "bravo", "alpha")
	k2Current(t, k2Scope(t, got.Recent30d, k2X), "bravo", "", "")
	k2Order(t, k2Scope(t, got.Recent30d, "all"), "alpha", "bravo")
	ladders := map[string]bool{}
	for _, l := range got.Ladders {
		ladders[l.Model+"/"+l.Current] = true
	}
	if len(ladders) != 2 || !ladders["alpha/low"] || !ladders["alpha/max"] {
		t.Fatalf("one ladder per model and baseline: %v", ladders)
	}
}

func TestK2NoApproximateOrUnlistedBaseline(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	got := cockpitComparisons(k2View(now,
		// A Codex thread under no named model would show the dated fallback model (≈); it never becomes a model here.
		k2Session("1000000000000001", "codex", k2X, "unknown", "high", now.Add(-time.Hour), large),
		k2Session("1000000000000002", "codex", k2X, "Unscored Nova", "high", now.Add(-time.Hour), small)),
		k2Digest(), k2Sources, k2Verified, nil)
	x := k2Scope(t, got.Today, k2X)
	if len(x.Models) != 1 || x.Models[0].Model != "unknown" || x.Models[0].ModelDisplay == nil || *x.Models[0].ModelDisplay != "Unscored Nova" || x.Models[0].Current != nil {
		t.Fatalf("an unlisted model is listed by name without a baseline: %+v", x.Models)
	}
	if len(got.Ladders) != 0 {
		t.Fatalf("ladders: %+v", got.Ladders)
	}
}

// Audit 2026-12-14 F02: one thread spends 200 tokens on A and 100 on B, and its live record names B. A session feed
// (here the live record; Go reads no recent-session totals at all) must neither credit the thread total to B nor
// reorder the scoped ranking: A 200 stays ahead of B 100.
func TestK2F02SessionFeedsNeverOverrideScopedRanking(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	a, b := int64(200), int64(100)
	s := k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-2*time.Hour), a)
	s.LastAt = now.Add(-time.Hour)
	s.Days = append(s.Days, speed.SessionDay{Day: now.Format(time.DateOnly), Model: "bravo-alias", EffortStatus: "reported", Effort: "low",
		ObservedRequests: 1, ObservedOutputTokens: 1, Kinds: &speed.TokenKinds{TotalTokens: &b}})
	v := k2View(now, s)
	v.Ledger.Live = []speed.LiveRecord{{Key: s.Key, Ref: s.Ref, Source: "codex", Model: "bravo-alias", Effort: "medium", SubscriptionRef: k2X, LastAt: now.Add(-time.Minute)}}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	for _, scope := range []wire.CockpitComparisonScope{k2Scope(t, got.Today, k2X), k2Scope(t, got.Today, "all")} {
		k2Order(t, scope, "alpha", "bravo")
		if k2Model(scope, "alpha").Tokens != a || k2Model(scope, "bravo").Tokens != b {
			t.Fatalf("scoped aggregates own the tokens: %+v", scope.Models)
		}
		k2Current(t, scope, "bravo", "medium", "live")
		k2Current(t, scope, "alpha", "", "")
	}
}

// Scope cut (#1803, R11): recorded history only ranks. Reported efforts in the day rollups and no live record: every
// model is listed with its tokens, none has a baseline, and there is no ladder.
func TestK2HistoryOnlyHasNoBaseline(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	got := cockpitComparisons(k2View(now,
		k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-time.Hour), large),
		k2Session("1000000000000002", "codex", "", "bravo-alias", "xhigh", now.Add(-2*time.Hour), small)),
		k2Digest(), k2Sources, k2Verified, nil)
	for _, scopes := range [][]wire.CockpitComparisonScope{got.Today, got.Recent7d, got.Recent30d} {
		for _, scope := range scopes {
			for _, m := range scope.Models {
				if m.Current != nil {
					t.Fatalf("history supplied a baseline: %s %+v", scope.Scope, m)
				}
			}
		}
	}
	k2Order(t, k2Scope(t, got.Today, "all"), "alpha", "bravo")
	if len(got.Ladders) != 0 {
		t.Fatalf("ladders: %+v", got.Ladders)
	}
}

// AUD-05: "all" ranks, and takes its baselines from, the subscriptions the App shows. A hidden one keeps its own scope,
// sessions bound to none stay, and the result names the hidden references that were applied (the verified ones).
func TestK3AllLeavesOutTheHiddenSubscriptions(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	v := k2View(now,
		k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-time.Hour), small),
		k2Session("1000000000000002", "codex", k2Y, "alpha-alias", "max", now.Add(-time.Hour), 10*large),
		k2Session("1000000000000003", "codex", k2Y, "charlie-alias", "max", now.Add(-time.Hour), 10*large),
		k2Session("1000000000000004", "codex", "", "bravo-alias", "medium", now.Add(-time.Hour), large))
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000001", k2X, "alpha-alias", "high", now.Add(-2*time.Minute)),
		k2Live("1000000000000002", k2Y, "alpha-alias", "max", now.Add(-time.Minute))}

	shown := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	k2Order(t, k2Scope(t, shown.Today, "all"), "alpha", "charlie", "bravo")
	k2Current(t, k2Scope(t, shown.Today, "all"), "alpha", "max", "live")
	if b, _ := json.Marshal(shown); strings.Contains(string(b), "hiddenSubscriptions") {
		t.Fatalf("nothing was hidden: %s", b)
	}

	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, []string{k2Hidden, k2Y})
	if !slices.Equal(got.HiddenSubscriptions, []string{k2Y}) {
		t.Fatalf("applied %v, want only the verified reference", got.HiddenSubscriptions)
	}
	for _, scopes := range [][]wire.CockpitComparisonScope{got.Today, got.Recent7d, got.Recent30d} {
		all := k2Scope(t, scopes, "all")
		k2Order(t, all, "bravo", "alpha")
		k2Current(t, all, "alpha", "high", "live")
		if k2Model(all, "alpha").Tokens != small {
			t.Fatalf("all counts a hidden subscription: %+v", all.Models)
		}
		k2Current(t, k2Scope(t, scopes, k2Y), "alpha", "max", "live")
	}

	// Only hidden subscriptions have usage: "all" is there and empty, so a client does not read it as unknown.
	v.Ledger.Sessions = v.Ledger.Sessions[1:3]
	if all := k2Scope(t, cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, []string{k2Y}).Today, "all"); len(all.Models) != 0 || all.OtherModels != 0 {
		t.Fatalf("all: %+v", all)
	}
}

// AUD-05: a hidden subscription's recorded requests date no effort in "all" and its live-only models are not listed there.
func TestK3AllLeavesOutHiddenHistoryAndLiveOnlyModels(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	request := func(s *speed.PerfSession, effort string, at time.Time) {
		s.LastRequests = []speed.SessionRequest{{Model: "alpha-alias", Effort: effort, At: at, Exact: true}}
	}
	shown := k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-time.Hour), small)
	hidden := k2Session("1000000000000002", "codex", k2Y, "alpha-alias", "max", now.Add(-time.Minute), large)
	request(&shown, "high", now.Add(-time.Hour))
	request(&hidden, "max", now.Add(-time.Minute))
	v := k2View(now, shown, hidden)
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000003", k2Y, "charlie-alias", "max", now.Add(-time.Minute))}
	for _, tc := range []struct {
		hidden []string
		effort string
		live   int
	}{{nil, "max", 1}, {[]string{k2Y}, "high", 0}} {
		got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, tc.hidden)
		all := k2Scope(t, got.Today, "all")
		k2Current(t, all, "alpha", tc.effort, "history")
		if len(all.LiveModels) != tc.live {
			t.Fatalf("hidden %v: all lists live models %+v, want %d", tc.hidden, all.LiveModels, tc.live)
		}
		if own := k2Scope(t, got.Today, k2Y); len(own.LiveModels) != 1 {
			t.Fatalf("hidden %v: its own scope lost its live model: %+v", tc.hidden, own)
		}
	}
	// Only a live record, of a hidden subscription: "all" is there and empty.
	v.Ledger.Sessions = nil
	if all := k2Scope(t, cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, []string{k2Y}).Today, "all"); len(all.Models) != 0 || len(all.LiveModels) != 0 {
		t.Fatalf("all: %+v", all)
	}
}

// A live record and the history disagree at the same instant: the live record is the baseline.
func TestK2LiveWinsOverHistoryAtTheSameInstant(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, _ := k2Tokens(t)
	at := now.Add(-time.Hour)
	v := k2View(now, k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", at, large))
	v.Ledger.Live = []speed.LiveRecord{k2Live("1000000000000001", k2X, "alpha-alias", "low", at)}
	got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
	for _, scope := range []wire.CockpitComparisonScope{k2Scope(t, got.Today, k2X), k2Scope(t, got.Today, "all")} {
		k2Current(t, scope, "alpha", "low", "live")
		if !k2Model(scope, "alpha").Current.ObservedAt.Equal(at) {
			t.Fatalf("observedAt: %+v", k2Model(scope, "alpha").Current)
		}
	}
	// Two live records at the same instant with different efforts establish none.
	v.Ledger.Live = append(v.Ledger.Live, speed.LiveRecord{Key: "other", Ref: "1000000000000002", Source: "codex", Model: "alpha-alias", Effort: "max", SubscriptionRef: k2X, LastAt: at})
	k2Current(t, k2Scope(t, cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil).Today, k2X), "alpha", "", "")
}

// Review of #1803 (P1, macrevb's boundary case): Alpha at low at 09:00 and Bravo at 11:00 in one thread, Alpha at
// high at 10:00 in another, no live record. The old code reported Alpha low at 11:00; now there is no baseline.
func TestK2ReviewBoundaryHasNoBaseline(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	at := func(h int) time.Time { return time.Date(2026, 12, 14, h, 0, 0, 0, time.Local) }
	large, small := k2Tokens(t)
	one := k2Session("1000000000000001", "codex", k2X, "alpha-alias", "low", at(9), large)
	bravo := int64(small)
	one.LastAt = at(11)
	one.Days = append(one.Days, speed.SessionDay{Day: at(11).Format(time.DateOnly), Model: "bravo-alias", EffortStatus: "reported", Effort: "medium",
		ObservedRequests: 1, ObservedOutputTokens: 1, Kinds: &speed.TokenKinds{TotalTokens: &bravo}})
	two := k2Session("1000000000000002", "codex", k2X, "alpha-alias", "high", at(10), small)
	got := cockpitComparisons(k2View(now, one, two), k2Digest(), k2Sources, k2Verified, nil)
	for _, scope := range []wire.CockpitComparisonScope{k2Scope(t, got.Today, k2X), k2Scope(t, got.Today, "all")} {
		k2Order(t, scope, "alpha", "bravo")
		k2Current(t, scope, "alpha", "", "")
		k2Current(t, scope, "bravo", "", "")
	}
}

// Review of #1803 (Codex P1): one day of one thread used Alpha at high, then a smaller unreported-effort request. The
// day's leading configuration is not its newest, so there is no baseline once no live record covers it.
func TestK2ReviewMixedEffortsOnOneDayHaveNoBaseline(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	s := k2Session("1000000000000001", "codex", k2X, "alpha-alias", "high", now.Add(-time.Hour), large)
	s.FirstAt = now.Add(-3 * time.Hour)
	s.Days = append(s.Days, speed.SessionDay{Day: s.Days[0].Day, Model: "alpha-alias", EffortStatus: "unreported",
		ObservedRequests: 1, ObservedOutputTokens: 1, Kinds: &speed.TokenKinds{TotalTokens: &small}})
	older := k2Session("1000000000000002", "codex", k2X, "alpha-alias", "medium", now.Add(-5*time.Hour), small)
	got := cockpitComparisons(k2View(now, s, older), k2Digest(), k2Sources, k2Verified, nil)
	x := k2Scope(t, got.Today, k2X)
	k2Current(t, x, "alpha", "", "")
	if k2Model(x, "alpha").Tokens != large+2*small {
		t.Fatalf("tokens still rank: %+v", x.Models)
	}
	if len(got.Ladders) != 0 {
		t.Fatalf("ladders: %+v", got.Ladders)
	}
}

// Review of #1803 (P2): 128 subscriptions, each with its own published five-effort model at a reported effort, do not
// fit at one model per scope. Subscription scopes are dropped from the end ("all" stays), the result says so, and
// every listed baseline keeps its ladder.
func TestK2LadderHeavyStaysWithinItsBudget(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	d := k2Digest()
	base := d.Models[0]
	d.Models = nil
	sessions := []speed.PerfSession{}
	verified := map[string]bool{}
	for i := 0; i < 128; i++ {
		m := base
		m.ID, m.Name = fmt.Sprintf("model-%03d", i), fmt.Sprintf("Model %03d", i)
		m.HarnessIDs = map[string][]string{"codex": {fmt.Sprintf("alias-%03d", i)}}
		d.Models = append(d.Models, m)
		ref := fmt.Sprintf("%016x", 0x100+i)
		verified[ref] = true
		sessions = append(sessions, k2Session(fmt.Sprintf("%016x", 0x10000+i), "codex", ref, fmt.Sprintf("alias-%03d", i),
			[]string{"low", "medium", "high", "xhigh", "max"}[i%5], now.Add(-time.Hour), int64(1000+i)))
	}
	v := k2View(now, sessions...)
	for _, s := range sessions {
		// Running, so the live view keeps every record (it keeps only the newest LiveIdleMax idle ones).
		r := k2Live(s.Ref, s.SubscriptionRef, s.Days[0].Model, s.Days[0].Effort, now.Add(-time.Minute))
		r.Running = true
		v.Ledger.Live = append(v.Ledger.Live, r)
	}
	got := cockpitComparisons(v, d, k2Sources, verified, nil)
	if got == nil {
		t.Fatal("withheld")
	}
	b, err := json.Marshal(got)
	if err != nil || len(b) > cockpitComparisonBudget {
		t.Fatalf("%d bytes, budget %d: %v", len(b), cockpitComparisonBudget, err)
	}
	if !got.Truncated {
		t.Fatal("dropped scopes are not marked")
	}
	ladders := map[string]bool{}
	for _, l := range got.Ladders {
		ladders[l.Model+"/"+l.Current] = true
	}
	used := map[string]bool{}
	for _, scopes := range [][]wire.CockpitComparisonScope{got.Today, got.Recent7d, got.Recent30d} {
		if len(scopes) == 0 || scopes[0].Scope != "all" || len(scopes) == 129 {
			t.Fatalf("scopes: %d", len(scopes))
		}
		for i, scope := range scopes {
			if i > 0 && scope.Scope <= scopes[i-1].Scope && i > 1 {
				t.Fatalf("kept scopes are not the leading references: %s after %s", scope.Scope, scopes[i-1].Scope)
			}
			for _, m := range scope.Models {
				if m.Current != nil {
					key := m.Model + "/" + m.Current.Effort
					if !ladders[key] {
						t.Fatalf("baseline without a ladder: %s", key)
					}
					used[key] = true
				}
			}
		}
	}
	if len(used) != len(ladders) {
		t.Fatalf("ladders not referenced by a listed baseline: %d of %d", len(used), len(ladders))
	}
	// The same payload fits untouched when it is small.
	sv := k2View(now, sessions[:4]...)
	sv.Ledger.Live = v.Ledger.Live[:4]
	small := cockpitComparisons(sv, d, k2Sources, verified, nil)
	if small.Truncated || len(small.Today) != 5 {
		t.Fatalf("a small result was truncated: %+v", small.Today)
	}
}

func TestK2StaysWithinItsBudget(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	digest := k2Digest()
	sessions := []speed.PerfSession{}
	verified := map[string]bool{}
	for i := 0; i < 128; i++ {
		ref := fmt.Sprintf("%016x", 0x100+i)
		verified[ref] = true
		for j := 0; j < 40; j++ {
			sessions = append(sessions, k2Session(fmt.Sprintf("%016x", 0x10000+i*64+j), "codex", ref, fmt.Sprintf("Unlisted Model %02d", j), "high", now.Add(-time.Hour), int64(1000+j)))
		}
		sessions = append(sessions, k2Session(fmt.Sprintf("%016x", 0x90000+i), "codex", ref, "alpha-alias", []string{"low", "medium", "high", "xhigh", "max"}[i%5], now.Add(-time.Hour), 1))
	}
	got := cockpitComparisons(k2View(now, sessions...), digest, k2Sources, verified, nil)
	b, err := json.Marshal(got)
	if err != nil || len(b) > cockpitComparisonBudget {
		t.Fatalf("%d bytes, budget %d: %v", len(b), cockpitComparisonBudget, err)
	}
	for _, scope := range got.Today {
		if len(scope.Models) == 0 || len(scope.Models)+scope.OtherModels != 41 && scope.Scope != "all" {
			t.Fatalf("scope %s lists %d + %d other", scope.Scope, len(scope.Models), scope.OtherModels)
		}
	}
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
	recent := cockpitWindowSessions(view.Ledger.Sessions, allowed, map[string]string{"codex": "codex", "claude-code": "claude-code"},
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

func TestApplyRecentSessionTotalsAddsTotalsAndNeverZero(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	v := usageFixture(now)
	v.Ledger.Sessions[0].Days = append(v.Ledger.Sessions[0].Days, speed.SessionDay{Day: "2026-11-20", Model: "m", ObservedOutputTokens: 5}) // before token kinds
	out := []wire.CockpitRecentSession{{SessionRef: "1111111111111111"}, {SessionRef: "2222222222222222"}, {SessionRef: "9999999999999999"}}
	applyRecentSessionTotals(out, v.SessionTotals(nil))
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
			ProjectLabel: fmt.Sprintf("%s%d", label, i), ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule, Title: title, TitleOrigin: speed.TitleNamed,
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

func TestCockpitUsageSignedOutSessionMatchesUnconfirmedBinding(t *testing.T) {
	const current = "bbbbbbbbbbbbbbbb"
	view := usageFixture(time.Date(2026, 12, 17, 12, 0, 0, 0, time.Local))
	old, active := &view.Ledger.Sessions[0], &view.Ledger.Sessions[1]
	old.SubscriptionRef = "aaaaaaaaaaaaaaaa"
	active.SubscriptionRef = current
	groups := map[string][]wire.CockpitAccount{current: nil}
	usage := cockpitUsage(view, map[string]bool{"codex": true}, groups, true, nil, nil)
	for _, w := range []wire.CockpitUsageWindow{usage.Today, usage.Recent7d, usage.Recent30d} {
		if len(w.Sessions) != 2 || w.OtherSessions.Count != 0 {
			t.Fatalf("expected both sessions without a cut: %+v", w)
		}
		unconfirmed := 0
		for _, binding := range *w.Bindings {
			if binding.SubscriptionRef == nil {
				unconfirmed += binding.Sessions
			}
		}
		if unconfirmed != 1 {
			t.Fatalf("unconfirmed count: %d", unconfirmed)
		}
		byRef := map[string]wire.CockpitUsageSession{}
		for _, session := range w.Sessions {
			byRef[session.SessionRef] = session
		}
		if session, ok := byRef[old.Ref]; !ok || session.SubscriptionRef != nil {
			t.Fatalf("expected the old session without an account: %+v", session)
		}
		if ref := byRef[active.Ref].SubscriptionRef; ref == nil || *ref != current {
			t.Fatal("current session lost its account")
		}
		for _, project := range w.Projects {
			if slices.Contains(project.SubscriptionRefs, old.SubscriptionRef) {
				t.Fatal("project still refers to the signed-out account")
			}
		}
	}
}

func TestCockpitUsageBindingSlots(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.Local)
	view := usageFixture(now)
	const ref = "aaaaaaaaaaaaaaaa"
	sessions := view.Ledger.Sessions
	sessions[0].SubscriptionRef = ref
	sessions[1].BindingReason = speed.TwoAccounts
	sessions[1].Days = slices.Clone(sessions[1].Days)
	sessions[1].Days[0].Day = now.AddDate(0, 0, -29).Format(time.DateOnly)
	sessions[2].Source = "codex"
	sessions[2].BindingReason = speed.BeforeCutoff
	sessions[3].Source = "codex"
	sessions[3].BindingReason = speed.SignedOutAtRead
	view.Ledger.Rows = []speed.PerfRow{{Source: "codex", Day: now.AddDate(0, 0, -7).Format(time.DateOnly), Origin: speed.OriginImport, ObservedRequests: 1, ObservedOutputTokens: 50}}
	usage := cockpitUsage(view, map[string]bool{"codex": true}, map[string][]wire.CockpitAccount{ref: nil}, false, nil, nil)
	want := map[speed.BindingReason]int{"": 4, speed.BeforeCutoff: 4, speed.SignedOutAtRead: 4, speed.TwoAccounts: 0, speed.ImportedWithoutSession: 3}
	for _, b := range *usage.Recent30d.Bindings {
		reason := speed.BindingReason(b.Reason)
		index, ok := want[reason]
		if !ok || len(b.Slots) != 5 || b.Slots[index] == 0 || (b.SubscriptionRef != nil) != (reason == "") {
			t.Fatalf("unexpected partition: %+v", b)
		}
		if reason == speed.ImportedWithoutSession && b.Sessions != 0 {
			t.Fatal("import counted as a session")
		}
		delete(want, reason)
	}
	if len(want) != 0 {
		t.Fatalf("missing reasons: %v", want)
	}
	for _, b := range *usage.Today.Bindings {
		if len(b.Slots) != 0 {
			t.Fatal("day-only record gained an hour")
		}
	}
	for _, b := range *usage.Recent7d.Bindings {
		if len(b.Slots) != 7 || b.Slots[6] != 1500 {
			t.Fatalf("wrong week: %+v", b)
		}
	}
}
