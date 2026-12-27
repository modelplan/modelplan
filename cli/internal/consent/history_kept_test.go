// SPDX-License-Identifier: MIT
package consent

import (
	"testing"
	"time"
)

// #3621: the Remove sheet says local usage history is kept only where there is some. A stop that
// keeps it says so; a path never read, or one whose history was erased since, does not.
func TestHistoryKeptFollowsTheSavedUsage(t *testing.T) {
	r := newPartialRig(t, nil)
	// A first run that has decided nothing: nothing is read until it is allowed.
	if _, err := Reset(Path()); err != nil {
		t.Fatal(err)
	}
	history := ScopeCodexLocalHistory
	step := 0
	apply := func(g Grant) {
		t.Helper()
		step++
		g.RequestID = "step-" + string(rune('a'+step))
		if receipt, err := r.apply(g); err != nil || !receipt.Committed {
			t.Fatalf("%+v: %+v, %v", g, receipt, err)
		}
	}
	want := func(kept bool, when string) {
		t.Helper()
		for _, fact := range Capture().ScopeFacts(map[string]bool{"codex": true}) {
			if fact.Scope == history {
				if fact.HistoryKept != kept {
					t.Fatalf("%s: historyKept %v, state %s", when, fact.HistoryKept, fact.State)
				}
				return
			}
		}
		t.Fatalf("%s: no history fact", when)
	}
	stop := Grant{StopHistory: []string{history}}
	allow := Grant{Allow: []string{history}}

	apply(stop)
	want(false, "removed with a history path that was never allowed")
	apply(allow)
	want(false, "history read")
	apply(stop)
	want(true, "removed")
	apply(stop)
	want(true, "removed again")
	apply(Grant{Allow: []string{ScopeCodexRuntimeUsage}})
	want(true, "quota reconnected, history still stopped")
	apply(Grant{Deny: []string{history}})
	want(false, "history turned off and erased")
	apply(stop)
	want(false, "removed after the erase")

	apply(allow)
	apply(stop)
	apply(Grant{Forget: []string{history}})
	want(false, "history forgotten")

	apply(allow)
	apply(stop)
	if err := Change(Path(), func(s *State) error { return Set(s, "codex", false, "native:codex", "native", time.Now()) }); err != nil {
		t.Fatal(err)
	}
	want(false, "whole tool disconnected")
}
