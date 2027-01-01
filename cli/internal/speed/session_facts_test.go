// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// #4252: what a session says about itself: where its title comes from, its share of the tokens and its last model.

func TestTitleOriginIsWhatTheToolStates(t *testing.T) {
	for source, want := range map[string]TitleOrigin{
		"claude-code": TitleNamed, "codex": TitleNamed, "opencode": TitleUnknown, "zcode": TitleUnknown, "gemini": TitleUnknown, "": TitleUnknown,
	} {
		if got := titleOriginOf(source); got != want {
			t.Errorf("%q: %q, want %q", source, got, want)
		}
	}
	type said struct {
		title  string
		origin TitleOrigin
	}
	for _, c := range []struct {
		name   string
		said   []said
		title  string
		origin TitleOrigin
	}{
		{"nothing", nil, "", TitleUnknown},
		{"named", []said{{"Fix the tape", TitleNamed}}, "Fix the tape", TitleNamed},
		{"a blank name", []said{{" \n", TitleNamed}}, "", TitleUnknown},
		{"renamed", []said{{"One", TitleNamed}, {"Two", TitleNamed}}, "Two", TitleNamed},
		{"first message", []said{{"my own words", TitleFirstMessage}}, "", TitleFirstMessage},
		{"unknown", []said{{"maybe my own words", TitleUnknown}}, "", TitleUnknown},
		{"named after a first message", []said{{"", TitleFirstMessage}, {"One", TitleNamed}}, "One", TitleNamed},
		{"a first message never replaces a name", []said{{"One", TitleNamed}, {"my own words", TitleFirstMessage}}, "One", TitleNamed},
		{"nor does an unknown one", []said{{"One", TitleNamed}, {"maybe my own words", TitleUnknown}}, "One", TitleNamed},
	} {
		var s PerfSession
		for _, x := range c.said {
			s.noteTitle(x.title, x.origin)
		}
		if s.Title != c.title || s.StatedTitle() != c.title || s.Origin() != c.origin {
			t.Errorf("%s: title %q, stated %q, origin %q", c.name, s.Title, s.StatedTitle(), s.Origin())
		}
	}
}

// A title stored before origins were recorded counts as unknown: no reader sees it, and the next write takes it off the
// disk even when that write has nothing else to store.
func TestStoredTitleWithoutAnOriginIsDroppedAndErased(t *testing.T) {
	utc(t)
	d470Home(t)
	cache := t.TempDir()
	stored := func(key, title string, origin TitleOrigin) PerfSession {
		return PerfSession{Key: key, Ref: strings.Repeat(key, 16), Source: "claude-code", ProjectRule: projectRule, Title: title, TitleOrigin: origin, FirstAt: t0, LastAt: t0,
			Days: []SessionDay{{Day: day(t0), Model: "m", ObservedRequests: 1}}}
	}
	seedPerf(t, cache, t0)
	b, err := os.ReadFile(PerfPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	var file map[string]any
	if err := json.Unmarshal(b, &file); err != nil {
		t.Fatal(err)
	}
	file["sessions"] = []PerfSession{stored("a", "OLD WORDS", ""), stored("b", "FIRST WORDS", TitleFirstMessage), stored("c", "Given name", TitleNamed)}
	if b, err = json.Marshal(file); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	l, ok := LoadPerf(cache)
	if !ok || len(l.Sessions) != 3 {
		t.Fatalf("%v %+v", ok, l.Sessions)
	}
	for i, want := range []struct {
		title  string
		origin TitleOrigin
	}{{"", TitleUnknown}, {"", TitleFirstMessage}, {"Given name", TitleNamed}} {
		if s := l.Sessions[i]; s.Title != want.title || s.Origin() != want.origin {
			t.Errorf("session %d: title %q, origin %q", i, s.Title, s.Origin())
		}
	}
	if err := observePerf(cache, t0.Add(time.Minute), Ingest{Labels: true}, func(*PerfLedger) bool { return false }); err != nil {
		t.Fatal(err)
	}
	b, err = os.ReadFile(PerfPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "WORDS") || !strings.Contains(string(b), "Given name") {
		t.Fatalf("the ledger on disk: %s", b)
	}
}

func TestTokenShareStates(t *testing.T) {
	sum := func(total int64, complete bool) TokenSums { return TokenSums{Total: total, Complete: complete} }
	for _, c := range []struct {
		name         string
		tokens, base TokenSums
		want         TokenShare
	}{
		{"all of it", sum(500, true), sum(500, true), TokenShare{ShareKnown, 100}},
		{"nearly all is not all", sum(9999, true), sum(10000, true), TokenShare{ShareKnown, 99}},
		{"rounded", sum(125, true), sum(1000, true), TokenShare{ShareKnown, 13}},
		{"exactly one percent", sum(10, true), sum(1000, true), TokenShare{ShareKnown, 1}},
		{"just under", sum(9, true), sum(1000, true), TokenShare{ShareUnderOnePercent, 0}},
		{"none of it", sum(0, true), sum(1000, true), TokenShare{ShareUnderOnePercent, 0}},
		{"total incomplete", sum(500, true), sum(1000, false), TokenShare{ShareTotalIncomplete, 0}},
		{"own tokens incomplete", sum(500, false), sum(1000, true), TokenShare{ShareTotalIncomplete, 0}},
		{"nothing counted", sum(0, true), sum(0, true), TokenShare{ShareTotalIncomplete, 0}},
	} {
		if got := tokenShare(c.tokens, c.base); got != c.want {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
	// An incomplete subscription takes its own share away and leaves the others. An unknown account has no share, also
	// when the total is incomplete.
	one, two := "sub-1", "sub-2"
	rows := []UsageRow{{SubscriptionRef: &one, Tokens: sum(100, true)}, {SubscriptionRef: &two, Tokens: sum(300, true)}, {Tokens: sum(100, true)}}
	bindings := []UsageBinding{
		{Source: "codex", SubscriptionRef: one, Tokens: sum(100, true)}, {Source: "opencode", SubscriptionRef: one, Tokens: sum(300, true)},
		{Source: "codex", SubscriptionRef: two, Tokens: sum(300, false)}, {Source: "codex", Tokens: sum(200, true)},
	}
	for _, complete := range []bool{true, false} {
		stateShares(rows, sum(1000, complete), bindings)
		first, second := TokenShare{ShareKnown, 10}, TokenShare{ShareKnown, 30}
		if !complete {
			first, second = TokenShare{State: ShareTotalIncomplete}, TokenShare{State: ShareTotalIncomplete}
		}
		if rows[0].ShareOfAll != first || *rows[0].ShareOfSubscription != (TokenShare{ShareKnown, 25}) {
			t.Errorf("complete %v, first: %+v %+v", complete, rows[0].ShareOfAll, rows[0].ShareOfSubscription)
		}
		if rows[1].ShareOfAll != second || *rows[1].ShareOfSubscription != (TokenShare{State: ShareTotalIncomplete}) {
			t.Errorf("complete %v, second: %+v %+v", complete, rows[1].ShareOfAll, rows[1].ShareOfSubscription)
		}
		if rows[2].ShareOfAll != (TokenShare{State: ShareAccountUnknown}) || rows[2].ShareOfSubscription != nil {
			t.Errorf("complete %v, no account: %+v %+v", complete, rows[2].ShareOfAll, rows[2].ShareOfSubscription)
		}
	}
}

func TestLastUseNamesTheNewestRequest(t *testing.T) {
	utc(t)
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	today, before := day(now), day(now.AddDate(0, 0, -1))
	at := func(minutes int) time.Time { return now.Add(time.Duration(minutes) * time.Minute) }
	days := []SessionDay{{Day: before, Model: "old", Effort: "low"}, {Day: today, Model: "big", Effort: "low"}, {Day: today, Model: "listed-last", Effort: "max"}}
	for _, c := range []struct {
		name     string
		days     []SessionDay
		requests []SessionRequest
		want     LastUse
	}{
		{"nothing recorded", nil, nil, LastUse{}},
		{"no dated request: a day dates no effort", days, nil, LastUse{Model: "listed-last"}},
		{"the newest, not the first listed", days, []SessionRequest{{At: at(-5), Model: "big", Effort: "high"}, {At: at(-60), Model: "listed-last", Effort: "max"}}, LastUse{Model: "big", Effort: "high"}},
		{"fast", days, []SessionRequest{{At: at(-5), Model: "big", Effort: "high", Speed: "fast"}}, LastUse{Model: "big", Effort: "high", Fast: true}},
		{"no effort reported", days, []SessionRequest{{At: at(-5), Model: "big", Speed: "standard"}}, LastUse{Model: "big"}},
		{"a request from before the last day dates nothing", days, []SessionRequest{{At: at(-24 * 60), Model: "old", Effort: "low"}}, LastUse{Model: "listed-last"}},
		{"a request from the future is ignored", days, []SessionRequest{{At: at(5), Model: "big"}}, LastUse{Model: "listed-last"}},
		{"mode not kept, always fast", []SessionDay{{Day: today, Model: "big", Speed: "fast"}}, []SessionRequest{{At: at(-5), Model: "big"}}, LastUse{Model: "big", Fast: true}},
		{"mode not kept, sometimes fast", []SessionDay{{Day: today, Model: "big", Speed: "fast"}, {Day: today, Model: "big"}}, []SessionRequest{{At: at(-5), Model: "big"}}, LastUse{Model: "big"}},
		// An older engine rounded a request's end down to its minute (no Exact), so it may have ended after an exact one of
		// that minute: what the two disagree on is not known.
		{"a rounded minute leaves the model open", days, []SessionRequest{{At: at(-5), Model: "big", Effort: "high"}, {At: at(-5).Add(20 * time.Second), Model: "listed-last", Effort: "high", Exact: true}}, LastUse{}},
		{"it leaves the effort open", days, []SessionRequest{{At: at(-5), Model: "big", Effort: "high"}, {At: at(-5).Add(20 * time.Second), Model: "big", Effort: "low", Exact: true}}, LastUse{Model: "big"}},
		{"it leaves the mode open", days, []SessionRequest{{At: at(-5).Add(20 * time.Second), Model: "big", Effort: "high", Speed: "fast", Exact: true}, {At: at(-5), Model: "big", Effort: "high"}}, LastUse{Model: "big", Effort: "high"}},
		{"what the two agree on stays", days, []SessionRequest{{At: at(-5), Model: "big", Effort: "high"}, {At: at(-5).Add(20 * time.Second), Model: "big", Effort: "high", Exact: true}}, LastUse{Model: "big", Effort: "high"}},
		{"two rounded to one minute", days, []SessionRequest{{At: at(-5), Model: "big"}, {At: at(-5), Model: "listed-last"}}, LastUse{}},
		{"an exact time past the rounded minute is newer", days, []SessionRequest{{At: at(-5), Model: "big", Effort: "high"}, {At: at(-4), Model: "listed-last", Effort: "max", Exact: true}}, LastUse{Model: "listed-last", Effort: "max"}},
		{"an exact time before it is older", days, []SessionRequest{{At: at(-5), Model: "big", Effort: "high"}, {At: at(-5).Add(-time.Second), Model: "listed-last", Effort: "max", Exact: true}}, LastUse{Model: "big", Effort: "high"}},
	} {
		s := PerfSession{Source: "claude-code", Days: c.days, LastRequests: c.requests}
		if got := s.LastUse(now); got != c.want {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
}
