// SPDX-License-Identifier: MIT
package aihotfallback

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// A05: an idle engine is woken at the staleness transition and at each feed's next eligible
// request; these are the deadlines it is woken for.
func TestStaleAtIsTheFirstInstantTheFallbackIsNeeded(t *testing.T) {
	checked := now0.Add(-time.Hour)
	st := store.State{CheckedAt: checked}
	at, ok := StaleAt(st)
	if !ok || Stale(st, at.Add(-time.Nanosecond)) || !Stale(st, at) {
		t.Fatalf("StaleAt = %v, %v", at, ok)
	}
	if _, ok := StaleAt(store.State{}); ok {
		t.Fatal("a never-synced state has no staleness transition")
	}
	if _, ok := StaleAt(store.State{CheckedAt: checked, Failures: 1}); ok {
		t.Fatal("a failing state is already stale")
	}
}

// MP-09: the wake follows the feeds Records asks about. A feed whose tool row is gone keeps its old (earliest)
// deadline, which must not stall the retry of a feed that is still shown.
func TestNextDueIgnoresAFeedWithoutAToolRow(t *testing.T) {
	now := now0
	f := New("modelplan-test")
	f.Now = func() time.Time { return now }
	codex, claude := Feeds[0], Feeds[2]
	f.feeds[codex.Path] = &feedState{nextAt: now0.Add(15 * time.Minute)}
	f.feeds[claude.Path] = &feedState{nextAt: now0.Add(40 * time.Minute)}
	f.Records(true, func(row string) bool { return row == claude.Row })
	at, ok := f.NextDue()
	if !ok || !at.Equal(now0.Add(40*time.Minute)) {
		t.Fatalf("NextDue = %v %v, want the claude deadline (the codex feed has no row)", at, ok)
	}
	f.Records(true, func(row string) bool { return row == codex.Row })
	if at, ok := f.NextDue(); !ok || !at.Equal(now0.Add(15*time.Minute)) {
		t.Fatalf("a feed shown again counts again: %v %v", at, ok)
	}
	f.Records(true, func(string) bool { return false })
	if _, ok := f.NextDue(); ok {
		t.Fatal("no feed is active, so nothing is due")
	}
}

func TestNextDueFollowsTheFeedDeadlines(t *testing.T) {
	now := now0
	fs := newFeedServer(t, serveFeeds)
	f := newFallback(fs, &now)
	if at, ok := f.NextDue(); !ok || !at.IsZero() {
		t.Fatalf("before any request the fallback is due at once: %v %v", at, ok)
	}
	f.Records(true, all)
	settle(t, f)
	at, ok := f.NextDue()
	if !ok || !at.Equal(now0.Add(MinInterval)) {
		t.Fatalf("NextDue = %v %v, want one interval after the fetch", at, ok)
	}
}

// A05 end to end without a view rebuild: the deadline NextDue reports is when Records fetches again.
func TestFetchHappensAtTheReportedDeadline(t *testing.T) {
	now := now0
	fs := newFeedServer(t, serveFeeds)
	f := newFallback(fs, &now)
	f.Records(true, all)
	settle(t, f)
	hits := fs.total()
	at, _ := f.NextDue()
	now = at.Add(-time.Second)
	f.Records(true, all)
	settle(t, f)
	if fs.total() != hits {
		t.Fatal("fetched before the reported deadline")
	}
	now = at
	f.Records(true, all)
	settle(t, f)
	if fs.total() == hits {
		t.Fatal("did not fetch at the reported deadline")
	}
}

// A09: a failure another source wrote into the shared displayed LastError is not this source's.
func TestOtherSourcesSharedFailureDoesNotCallForTheFallback(t *testing.T) {
	const mine, other = "https://modelplan.ai", "https://mirror.example"
	fresh := now0.Add(-time.Minute)
	d := &digest.Digest{}
	// Another source failed beside the displayed (this app's) healthy one, then recovered
	// without changing the publication: the shared diagnostic still reads as a failure.
	shared := store.State{Base: mine, CheckedAt: fresh, VerifiedAt: fresh, PublicationID: "p", LastError: "mirror: timeout"}
	if Needed(d, OwnState(shared, mine), nil, now0) {
		t.Fatal("another source's shared LastError kept the fallback active")
	}
	// This source's own failure still calls for it, displayed or not.
	own := shared
	own.Failures, own.LastError = 1, "boom"
	if !Needed(d, OwnState(own, mine), nil, now0) {
		t.Fatal("the configured source's own failure did not call for the fallback")
	}
	beside := store.State{Base: other, CheckedAt: fresh, VerifiedAt: fresh, PublicationID: "q",
		Sources: map[string]store.State{mine: {Base: mine, CheckedAt: fresh, Failures: 2, LastError: "down"}}}
	if !Needed(d, OwnState(beside, mine), nil, now0) {
		t.Fatal("this source failing while another is displayed did not call for the fallback")
	}
	healthy := store.State{Base: other, CheckedAt: fresh, VerifiedAt: fresh, PublicationID: "q", LastError: "x",
		Sources: map[string]store.State{mine: {Base: mine, CheckedAt: fresh}}}
	if Needed(d, OwnState(healthy, mine), nil, now0) {
		t.Fatal("the displayed other source's failure called for the fallback of a healthy configured source")
	}
	stale := store.State{Base: mine, CheckedAt: now0.Add(-3 * time.Hour), PublicationID: "p"}
	if !Needed(d, OwnState(stale, mine), nil, now0) {
		t.Fatal("a stale configured source did not call for the fallback")
	}
}
