// SPDX-License-Identifier: MIT
package quota_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// subscriptionFeed is one Codex account on plan pro with a single weekly reading.
type subscriptionFeed struct {
	ref  string
	used float64
	at   time.Time
	feed string // saved_login | runtime
}

// recordSubscriptions lets this build record the feeds, plus the Claude row an older build advances.
func recordSubscriptions(t *testing.T, feeds ...subscriptionFeed) string {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	// Keep the runtime grant explicit when withdrawing the saved-login extension.
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeCodexRuntimeUsage] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	report := quota.Report{Accounts: []quota.Account{{Source: "claude-code", Plan: "max", Windows: []quota.Window{a01Window("weekly", 5, a01Now, "")}}}}
	for _, f := range feeds {
		w := a01Window("weekly", f.used, f.at, "runtime")
		if f.feed == "saved_login" {
			w = quota.SavedLoginWindowForTest(a01Window("weekly", f.used, f.at, ""))
		}
		report.Accounts = append(report.Accounts, quota.Account{Source: "codex", Plan: "pro",
			Subscription: &quota.Binding{Ref: f.ref, Status: "verified"}, Windows: []quota.Window{w}})
	}
	if err := history.Observe(cache, report, a01Now); err != nil {
		t.Fatal(err)
	}
	return cache
}

func rewriteForClaude(t *testing.T, cache string) {
	t.Helper()
	legacyObserve(t, cache, func(source, _, _ string) bool { return source == "claude-code" }, a01Now.Add(20*time.Minute))
}

// shownCodexPace: lastUsed of the Codex pace cycles shown once saved-login access is denied.
func shownCodexPace(t *testing.T, cache string) string {
	t.Helper()
	l, ok := history.LoadPace(cache)
	if !ok {
		t.Fatal("pace history unreadable")
	}
	got := []float64{}
	for _, c := range l.Cycles {
		if c.Source == "codex" {
			got = append(got, c.LastUsed)
		}
	}
	return fmt.Sprint(got)
}

// storedCodexPace: lastUsed of the Codex pace cycles on disk.
func storedCodexPace(t *testing.T, cache string) string {
	t.Helper()
	got := []float64{}
	for _, r := range ledgerRowsAt(t, history.PacePath(cache)) {
		if r.Source == "codex" {
			got = append(got, r.LastUsed)
		}
	}
	return fmt.Sprint(got)
}

// #3428: an older build's rewrite strips subscriptionRef with the feeds. Each stripped row still
// finds its own account's provenance: the runtime-only cycle stays, the saved-login one goes.
func TestPaceProvenanceSurvivesLegacyRewriteOfSubscriptionRef(t *testing.T) {
	for _, observed := range []bool{false, true} { // also after this build's next write
		t.Run(fmt.Sprint("observed again ", observed), func(t *testing.T) {
			cache := recordSubscriptions(t, subscriptionFeed{"account-a", 10, a01Now, "saved_login"}, subscriptionFeed{"account-b", 90, a01Now, "runtime"})
			rewriteForClaude(t, cache)
			if observed {
				at := a01Now.Add(30 * time.Minute)
				r := quota.Report{Accounts: []quota.Account{{Source: "claude-code", Plan: "max", Windows: []quota.Window{a01Window("weekly", 20, at, "")}}}}
				if err := history.Observe(cache, r, at); err != nil {
					t.Fatal(err)
				}
			}
			withdrawSavedLogin(t, cache, false)
			if got := shownCodexPace(t, cache); got != "[90]" {
				t.Errorf("shown without saved-login access = %s, want [90]", got)
			}
			forgetSavedLogin(t, cache)
			if got := storedCodexPace(t, cache); got != "[90]" {
				t.Errorf("kept by the saved-login Forget = %s, want [90]", got)
			}
		})
	}
}

// Two accounts whose stripped rows read the same cannot be told apart. Neither takes the other's
// provenance when it differs: both count as untracked, so no saved-login reading stays.
func TestPaceLegacyRewriteNeverMergesAccountProvenance(t *testing.T) {
	for _, feeds := range [][2]string{{"saved_login", "runtime"}, {"runtime", "saved_login"}} {
		t.Run(feeds[0]+" first", func(t *testing.T) {
			cache := recordSubscriptions(t, subscriptionFeed{"account-a", 50, a01Now, feeds[0]}, subscriptionFeed{"account-b", 50, a01Now, feeds[1]})
			withdrawSavedLogin(t, cache, false)
			if got := shownCodexPace(t, cache); got != "[50]" {
				t.Fatalf("shown before the rewrite = %s, want [50]", got)
			}
			rewriteForClaude(t, cache)
			if got := shownCodexPace(t, cache); got != "[]" {
				t.Errorf("shown without saved-login access = %s, want []", got)
			}
			forgetSavedLogin(t, cache)
			if got := storedCodexPace(t, cache); got != "[]" {
				t.Errorf("kept by the saved-login Forget = %s, want []", got)
			}
		})
	}
	t.Run("same provenance", func(t *testing.T) {
		cache := recordSubscriptions(t, subscriptionFeed{"account-a", 50, a01Now, "runtime"}, subscriptionFeed{"account-b", 50, a01Now, "runtime"})
		rewriteForClaude(t, cache)
		forgetSavedLogin(t, cache)
		if got := storedCodexPace(t, cache); got != "[50 50]" {
			t.Errorf("kept by the saved-login Forget = %s, want both", got)
		}
	})
}

// An older build does not tell the accounts apart, so it can file account B's reading under account
// A's row, which then reads as B's. The one entry of B must not vouch for both rows.
func TestPaceLegacyAdvanceOntoAnotherAccountIsUntracked(t *testing.T) {
	later := a01Now.Add(10 * time.Minute)
	cache := recordSubscriptions(t, subscriptionFeed{"account-a", 10, a01Now, "saved_login"}, subscriptionFeed{"account-b", 40, later, "runtime"})
	// Account B's row needs the readings count that A's row has after the older build's advance.
	at := later.Add(10 * time.Minute)
	b := quota.Report{Accounts: []quota.Account{{Source: "codex", Plan: "pro", Subscription: &quota.Binding{Ref: "account-b", Status: "verified"},
		Windows: []quota.Window{a01Window("weekly", 50, at, "runtime")}}}}
	if err := history.Observe(cache, b, at); err != nil {
		t.Fatal(err)
	}
	reset := a01Now.Add(24 * time.Hour)
	if _, pace := legacyRead(t, cache, "codex", "pro", "weekly", 10080, reset, 50, at); !pace {
		t.Fatal("the older build did not take the reading; the test proves nothing")
	}
	if got := storedCodexPace(t, cache); got != "[50 50]" {
		t.Fatalf("stored after the older build's reading = %s, want [50 50]", got)
	}
	withdrawSavedLogin(t, cache, false)
	if got := shownCodexPace(t, cache); got != "[]" {
		t.Errorf("shown without saved-login access = %s, want []", got)
	}
	forgetSavedLogin(t, cache)
	if got := storedCodexPace(t, cache); got != "[]" {
		t.Errorf("kept by the saved-login Forget = %s, want []", got)
	}
}
