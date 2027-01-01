// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// #4252: what the engine says about each session, so that no surface computes or classifies any of it.

var sessionFactsNow = time.Date(2026, 11, 26, 12, 0, 30, 0, time.UTC)

const (
	factsSubOne = "aaaaaaaaaaaaaaaa"
	factsSubTwo = "bbbbbbbbbbbbbbbb"
)

// factsSession is a session of i's own project with total tokens today, first recorded i minutes before now.
func factsSession(i int, sub string, total int64) speed.PerfSession {
	in, none := total, int64(0)
	return speed.PerfSession{Ref: fmt.Sprintf("%016x", i), Key: fmt.Sprintf("key-%d", i), Source: "claude-code", SubscriptionRef: sub,
		ProjectRef: fmt.Sprintf("%032x", i), ProjectLabel: fmt.Sprintf("project-%d", i), ProjectKind: speed.KindRepo, ProjectRule: speed.CurrentProjectRule,
		FirstAt: sessionFactsNow.Add(-time.Duration(i) * time.Minute), LastAt: sessionFactsNow,
		Days: []speed.SessionDay{{Day: sessionFactsNow.Local().Format(time.DateOnly), Model: "alias", EffortStatus: "reported", Effort: "high", ObservedRequests: 1,
			Kinds: &speed.TokenKinds{TotalTokens: &total, InputTokens: &in, CacheReadTokens: &none, CacheWriteTokens: &none}}}}
}

func factsUsage(labels bool, models []digest.Model, sessions ...speed.PerfSession) *wire.CockpitUsage {
	v := speed.PerfView{OK: true, Recording: true, Now: sessionFactsNow, Ledger: speed.PerfLedger{Sessions: sessions}}
	return factsView(v, labels, models)
}

func factsView(v speed.PerfView, labels bool, models []digest.Model) *wire.CockpitUsage {
	groups := map[string][]wire.CockpitAccount{factsSubOne: {}, factsSubTwo: {}}
	return cockpitUsage(v, map[string]bool{"codex": true, "claude-code": true}, groups, labels, models, nil)
}

func factsRow(t *testing.T, w wire.CockpitUsageWindow, i int) wire.CockpitUsageSession {
	t.Helper()
	for _, s := range w.Sessions {
		if s.SessionRef == fmt.Sprintf("%016x", i) {
			return s
		}
	}
	t.Fatalf("session %d is not listed", i)
	return wire.CockpitUsageSession{}
}

// factsShare reads a share as "state" or "state percent"; "" when the base has no entry.
func factsShare(s wire.CockpitUsageSession, base wire.CockpitShareBase) string {
	for _, share := range s.TokenShares {
		if share.Base != base {
			continue
		}
		if share.Percent == nil {
			return string(share.State)
		}
		return fmt.Sprintf("%s %d", share.State, *share.Percent)
	}
	return ""
}

// The share is of the same total Usage shows for the range: background reviews and use under no session count in it,
// and the share is taken before the list is cut.
func TestSessionShareUsesTheTotalOfUsage(t *testing.T) {
	sessions := []speed.PerfSession{factsSession(1, factsSubOne, 3000), factsSession(2, factsSubTwo, 1000), factsSession(3, "", 1000)}
	for i := 4; i < 4+speed.RankCap; i++ { // 200 sessions of 5 tokens: the list is cut, the total is not
		sessions = append(sessions, factsSession(i, factsSubTwo, 5))
	}
	response := func(model string, tokens int64) speed.SessionResponse {
		return speed.SessionResponse{Source: "codex", Model: model, Response: speed.Response{At: sessionFactsNow.Add(-time.Hour), Tier: "standard", Buckets: tokenacct.Buckets{Input: tokens}}}
	}
	v := speed.PerfView{OK: true, Recording: true, Now: sessionFactsNow, Ledger: speed.PerfLedger{Sessions: sessions,
		UsageRows: []speed.PerfRow{{Source: "codex", Day: sessionFactsNow.Format(time.DateOnly)}},
		UsageSessions: map[string][]speed.SessionResponse{
			"review":     {response("codex-auto-review", 3000)},
			"unassigned": {response("some-model", 1000)},
		}}}
	u := factsView(v, true, nil)
	for name, w := range map[string]wire.CockpitUsageWindow{"today": u.Today, "7 days": u.Recent7d, "30 days": u.Recent30d} {
		if w.Tokens.Total != 10000 || !w.Tokens.Complete || w.BackgroundReview == nil || w.BackgroundReview.Tokens.Total != 3000 || w.OtherSessions.Count == 0 {
			t.Fatalf("%s: the fixture's total: %+v, review %+v, %d other", name, w.Tokens, w.BackgroundReview, w.OtherSessions.Count)
		}
		var bound int64
		for _, b := range *w.Bindings {
			bound += b.Tokens.Total
		}
		if bound != w.Tokens.Total {
			t.Fatalf("%s: the bindings count %d of %d", name, bound, w.Tokens.Total)
		}
		for i, want := range map[int][2]string{1: {"known 30", "known 100"}, 2: {"known 10", "known 50"}, 3: {"account-unknown", ""}} {
			row := factsRow(t, w, i)
			if got := [2]string{factsShare(row, wire.ShareBaseAll), factsShare(row, wire.ShareBaseSubscription)}; got != want {
				t.Errorf("%s, session %d: %v, want %v", name, i, got, want)
			}
		}
	}
}

func TestSessionShareStates(t *testing.T) {
	partial := factsSession(9, factsSubTwo, 0)
	partial.Days[0].Kinds, partial.Days[0].ObservedOutputTokens = nil, 40 // recorded before token kinds: its total is not known
	for _, c := range []struct {
		name     string
		sessions []speed.PerfSession
		all, sub string
	}{
		{"known", []speed.PerfSession{factsSession(1, factsSubOne, 250), factsSession(2, factsSubOne, 250), factsSession(3, factsSubTwo, 500)}, "known 25", "known 50"},
		{"the only session", []speed.PerfSession{factsSession(1, factsSubOne, 250)}, "known 100", "known 100"},
		{"under one percent", []speed.PerfSession{factsSession(1, factsSubOne, 9), factsSession(2, factsSubOne, 991)}, "under-one-percent", "under-one-percent"},
		{"total incomplete", []speed.PerfSession{factsSession(1, factsSubOne, 250), partial}, "total-incomplete", "known 100"},
		{"account unknown", []speed.PerfSession{factsSession(1, "", 250)}, "account-unknown", ""},
		{"account unknown and total incomplete", []speed.PerfSession{factsSession(1, "", 250), partial}, "account-unknown", ""},
	} {
		row := factsRow(t, factsUsage(true, nil, c.sessions...).Today, 1)
		if all, sub := factsShare(row, wire.ShareBaseAll), factsShare(row, wire.ShareBaseSubscription); all != c.all || sub != c.sub {
			t.Errorf("%s: all %q, subscription %q; want %q, %q", c.name, all, sub, c.all, c.sub)
		}
		if row.Tokens.Total != 250 && row.Tokens.Total != 9 {
			t.Errorf("%s: the session keeps its tokens without a share: %+v", c.name, row.Tokens)
		}
	}
}

// Eight sessions with an account and one without are nine in the list.
func TestSessionCountHoldsTheOneWithoutAnAccount(t *testing.T) {
	var sessions []speed.PerfSession
	for i := 1; i <= 8; i++ {
		sessions = append(sessions, factsSession(i, factsSubOne, 100))
	}
	w := factsUsage(true, nil, append(sessions, factsSession(9, "", 100))...).Today
	bound, unbound := 0, 0
	for _, b := range *w.Bindings {
		if b.SubscriptionRef != nil {
			bound += b.Sessions
		} else {
			unbound += b.Sessions
		}
	}
	if w.SessionCount != 9 || len(w.Sessions) != 9 || bound != 8 || unbound != 1 {
		t.Fatalf("%d sessions, %d listed: %d with an account, %d without", w.SessionCount, len(w.Sessions), bound, unbound)
	}
}

// Every title origin, with labels on and off. Only a given title is text on the wire, and a row without a title or
// without any of the new facts is still a row.
func TestSessionTitleOriginOnTheWire(t *testing.T) {
	titled := func(i int, title string, origin speed.TitleOrigin) speed.PerfSession {
		s := factsSession(i, factsSubOne, 100)
		s.Title, s.TitleOrigin = title, origin
		return s
	}
	// The ledger never holds these texts beside such an origin; the projection refuses them even so.
	sessions := []speed.PerfSession{titled(1, "Fix the tape", speed.TitleNamed), titled(2, "SECRET first", speed.TitleFirstMessage),
		titled(3, "SECRET unknown", speed.TitleUnknown), titled(4, "SECRET stored", ""), titled(5, "", ""), titled(6, "SECRET\nlines", speed.TitleNamed)}
	want := map[int]wire.CockpitTitleOrigin{1: wire.TitleOriginNamed, 2: wire.TitleOriginFirstMessage, 3: wire.TitleOriginUnknown, 4: wire.TitleOriginUnknown, 5: wire.TitleOriginUnknown, 6: wire.TitleOriginUnknown}
	for _, labels := range []bool{true, false} {
		u := factsUsage(labels, nil, sessions...)
		for i, origin := range want {
			row := factsRow(t, u.Today, i)
			if !labels {
				if row.Title != nil || row.TitleOrigin != "" || row.ProjectLabel != nil || row.ProjectState != wire.ProjectHidden {
					t.Errorf("labels off, session %d: title %v, origin %q, project %v %q", i, row.Title, row.TitleOrigin, row.ProjectLabel, row.ProjectState)
				}
				continue
			}
			if row.TitleOrigin != origin || (row.Title != nil) != (origin == wire.TitleOriginNamed) || row.Title != nil && *row.Title != "Fix the tape" {
				t.Errorf("session %d: title %v, origin %q, want %q", i, row.Title, row.TitleOrigin, origin)
			}
			if row.ProjectState != wire.ProjectNamed || row.ProjectLabel == nil || *row.ProjectLabel != fmt.Sprintf("project-%d", i) {
				t.Errorf("session %d: project %v %q", i, row.ProjectLabel, row.ProjectState)
			}
		}
		b, err := json.Marshal(u)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), "SECRET") || strings.Contains(string(b), `"title":""`) || !labels && strings.Contains(string(b), "Fix the tape") {
			t.Errorf("labels %v: %s", labels, b)
		}
	}
}

func TestSessionPriceStates(t *testing.T) {
	models := []digest.Model{{ID: "priced", HarnessIDs: map[string][]string{"claude-code": {"alias"}}, Price: &digest.Price{Input: 2, Output: 10, AsOf: "2026-11-19"}}}
	mixed, free := factsSession(2, factsSubOne, 1_000_000), factsSession(3, factsSubOne, 1_000_000)
	other := factsSession(2, factsSubOne, 1_000_000).Days[0]
	other.Model = "not-published"
	mixed.Days = append(mixed.Days, other)
	free.Days[0].Model = "not-published"
	w := factsUsage(true, models, factsSession(1, factsSubOne, 1_000_000), mixed, free).Today
	for i, want := range map[int]struct {
		state wire.CockpitCostState
		usd   float64
	}{1: {wire.CostStatePriced, 2}, 2: {wire.CostStatePartial, 2}, 3: {wire.CostStateUnpriced, 0}} {
		row := factsRow(t, w, i)
		if row.CostState != want.state || (row.CostUsd != nil) != (want.usd != 0) || row.CostUsd != nil && *row.CostUsd != want.usd {
			t.Errorf("session %d: %v %q, want %v %q", i, row.CostUsd, row.CostState, want.usd, want.state)
		}
	}
}

// First record, last activity and the last model with its effort and mode, each whatever its largest configuration is.
func TestSessionFirstRecordLastActivityAndLastModel(t *testing.T) {
	models := []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"claude-code": {"alias"}}}}
	at := sessionFactsNow.Add(-10 * time.Minute)
	last := func(i int, r speed.SessionRequest) speed.PerfSession {
		s := factsSession(i, factsSubOne, 100)
		r.At = at
		s.LastRequests = []speed.SessionRequest{r}
		return s
	}
	first := last(1, speed.SessionRequest{Model: "alias", Effort: "max", Speed: "fast"})
	first.FirstAt, first.LastAt = sessionFactsNow.AddDate(0, 0, -40), at
	u := factsUsage(true, models, first, last(2, speed.SessionRequest{Model: "alias"}), last(3, speed.SessionRequest{Model: "Local-Llama-3", Effort: "odd"}),
		func() speed.PerfSession { s := factsSession(4, factsSubOne, 100); s.Days[0].Model = ""; return s }())
	row := factsRow(t, u.Today, 1)
	if !row.FirstObservedAt.Equal(first.FirstAt) || !row.LastObservedAt.Equal(at) || *row.Effort != "high" {
		t.Errorf("first record %v, last activity %v, largest effort %v", row.FirstObservedAt, row.LastObservedAt, *row.Effort)
	}
	for i, want := range map[int]string{
		1: `{"model":"public-model","effort":"max","fast":true}`,
		2: `{"model":"public-model"}`,
		3: `{"modelDisplay":"Local-Llama-3"}`,
		4: `null`,
	} {
		b, err := json.Marshal(factsRow(t, u.Today, i).LastModel)
		if err != nil || string(b) != want {
			t.Errorf("session %d: %s, want %s (%v)", i, b, want, err)
		}
	}
}

// Sessions that would read the same get a number, the same in every range and however far the list is cut.
func TestSameMinuteNumber(t *testing.T) {
	minute := sessionFactsNow.Truncate(time.Minute)
	in := func(i int, project string, first time.Time) speed.PerfSession {
		s := factsSession(i, factsSubOne, int64(1000*i))
		s.FirstAt, s.ProjectLabel = first, project
		s.ProjectRef = strings.Repeat("0", 31) + fmt.Sprint(len(project)%10)
		return s
	}
	sessions := []speed.PerfSession{in(1, "ping", minute), in(2, "ping", minute.Add(29*time.Second)), in(3, "ping", minute.Add(-time.Second)),
		in(4, "sample", minute), in(5, "ping", minute.AddDate(0, 0, -3))}
	old := in(6, "ping", minute.AddDate(0, 0, -3)) // last used three days ago: not in today's list
	old.LastAt = old.FirstAt
	old.Days[0].Day = old.FirstAt.Local().Format(time.DateOnly)
	sessions = append(sessions, old)
	number := func(w wire.CockpitUsageWindow) map[int]int {
		out := map[int]int{}
		for i := 1; i <= 6; i++ {
			for _, s := range w.Sessions {
				if s.SessionRef == fmt.Sprintf("%016x", i) {
					out[i] = s.SameMinuteNumber
				}
			}
		}
		return out
	}
	check := func(name string, got map[int]int, want map[int]int) {
		t.Helper()
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%s: %v, want %v", name, got, want)
		}
	}
	on := factsUsage(true, nil, sessions...)
	check("today", number(on.Today), map[int]int{1: 1, 2: 2, 3: 0, 4: 0, 5: 1})
	check("30 days", number(on.Recent30d), map[int]int{1: 1, 2: 2, 3: 0, 4: 0, 5: 1, 6: 2})
	// With names hidden the sessions of all projects read alike.
	check("labels off", number(factsUsage(false, nil, sessions...).Recent30d), map[int]int{1: 1, 2: 2, 3: 0, 4: 3, 5: 1, 6: 2})
	// Cut: session 1 is the smallest and drops out, session 2 keeps its number.
	for i := 10; i < 10+speed.RankCap; i++ {
		s := factsSession(i, factsSubOne, 1500)
		s.FirstAt = s.FirstAt.Add(-time.Hour)
		sessions = append(sessions, s)
	}
	cut := number(factsUsage(true, nil, sessions...).Recent30d)
	if _, listed := cut[1]; listed || cut[2] != 2 {
		t.Errorf("after the cut: %v", cut)
	}
}
