// SPDX-License-Identifier: MIT
package appserver

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestP2_48_WidgetRefillFollowsObservedCycle(t *testing.T) {
	reset := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
	before, after, weekly := reset.Add(-time.Minute), reset.Add(time.Minute), reset.Add(7*24*time.Hour)
	stamp := Stamp{Epoch: "test"}
	view := func(id, ref string, at, until time.Time, left float64, estimated bool) rows.Projection {
		reason := rows.CodeOK
		if estimated {
			reason = rows.CodeEstimated
		}
		return rows.Projection{Rows: []rows.Row{{ID: "codex", State: rows.StateFresh, Reason: rows.Reason{Code: reason},
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent,
				QuotaDisplay: []rows.QuotaDisplay{{LimitingWindowID: id}},
				Windows:      []rows.Window{{ID: id, Current: true, RemainingPercent: &left, ObservedAt: &at, ResetsAt: &until, ValidUntil: &until}}}},
		}}}
	}
	for _, tc := range []struct {
		name, window, account                         string
		read, deadline                                time.Time
		estimate, baseline, gap, changedConsent, want bool
	}{
		{"confirmed", "week", "one", after, weekly, false, true, false, false, true},
		{"clock gap", "week", "one", after, weekly, false, true, true, false, true},
		{"estimate", "week", "one", after, weekly, true, true, false, false, false},
		{"jitter", "week", "one", after, reset.Add(90 * time.Second), false, true, false, false, false},
		{"different window", "five-hour", "one", after, weekly, false, true, false, false, false},
		{"different account", "week", "two", after, weekly, false, true, false, false, false},
		{"clock only", "week", "one", before, reset, false, true, false, false, false},
		{"first observation or restart", "week", "one", after, weekly, false, false, false, false, false},
		{"consent change", "week", "one", after, weekly, false, true, false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var tracker widgetRefills
			old := view("week", "one", before, reset, 5, false)
			if tc.baseline {
				tracker.apply(&old, stamp, before)
			}
			if tc.gap {
				gap := view("week", "one", before, reset, 5, false)
				gap.Rows[0].State = rows.StateStale
				account := &gap.Rows[0].Accounts[0]
				account.ValueState, account.Windows, account.QuotaDisplay = rows.ValueStateNone, nil, nil
				tracker.apply(&gap, stamp, reset)
				if account.WidgetRefill != nil {
					t.Fatal("a clock-only gap emitted a refill")
				}
			}
			currentStamp := stamp
			if tc.changedConsent {
				currentStamp.Generation++
			}
			fresh := view(tc.window, tc.account, tc.read, tc.deadline, 92, tc.estimate)
			tracker.apply(&fresh, currentStamp, after)
			check := func(got *rows.WidgetRefill) {
				t.Helper()
				if (got != nil) != tc.want || (got != nil && (got.WindowID != tc.window || !got.At.Equal(after))) {
					t.Fatalf("refill = %+v, want cue %t", got, tc.want)
				}
			}
			check(fresh.Rows[0].Accounts[0].WidgetRefill)
			repeated := view(tc.window, tc.account, tc.read, tc.deadline, 92, tc.estimate)
			tracker.apply(&repeated, currentStamp, after)
			check(repeated.Rows[0].Accounts[0].WidgetRefill)
			if wire.Project(fresh).Rows[0].Accounts[0].WidgetRefill != nil {
				t.Fatal("unnegotiated rows carried a widget refill")
			}
			negotiated := wire.ProjectWithEvents(fresh, nil, false, false, false, false, false, false, false, false, false, false, true)
			check(negotiated.Rows[0].Accounts[0].WidgetRefill)
		})
	}
}

// P2-48: a cue needs a current reading of the window the display object names; a
// reading that is missing, retained, undisplayed or a different window never fires.
func TestP2_48_WidgetRefillNeverFiresWithoutADisplayedCurrentReading(t *testing.T) {
	reset := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
	before, after, weekly := reset.Add(-time.Minute), reset.Add(time.Minute), reset.Add(7*24*time.Hour)
	stamp, ref := Stamp{Epoch: "test"}, "one"
	window := func(id string, at, until time.Time, left float64) rows.Window {
		return rows.Window{ID: id, Current: true, RemainingPercent: &left, ObservedAt: &at, ResetsAt: &until, ValidUntil: &until}
	}
	view := func(displayed string, windows ...rows.Window) rows.Projection {
		account := rows.Account{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: windows}
		if displayed != "" {
			account.QuotaDisplay = []rows.QuotaDisplay{{LimitingWindowID: displayed}}
		}
		return rows.Projection{Rows: []rows.Row{{ID: "codex", State: rows.StateFresh, Reason: rows.Reason{Code: rows.CodeOK}, Accounts: []rows.Account{account}}}}
	}
	baseline := func() (*widgetRefills, time.Time) {
		var tracker widgetRefills
		old := view("week", window("week", before, reset, 5), window("five-hour", before, reset.Add(time.Hour), 40))
		tracker.apply(&old, stamp, before)
		return &tracker, before
	}
	for _, tc := range []struct {
		name string
		now  time.Time
		next func() rows.Projection
		want bool
	}{
		{"displayed window refills", after, func() rows.Projection {
			return view("week", window("week", after, weekly, 92), window("five-hour", before, reset.Add(time.Hour), 40))
		}, true},
		{"only an undisplayed window resets", after, func() rows.Projection {
			return view("five-hour", window("week", before, reset, 5), window("five-hour", after, weekly, 92))
		}, false},
		{"displayed window moved to the other one at the reset", after, func() rows.Projection {
			return view("five-hour", window("week", after, weekly, 92), window("five-hour", after, weekly, 92))
		}, true},
		{"display moved with no reset of the shown window", after, func() rows.Projection {
			return view("five-hour", window("week", after, reset, 5), window("five-hour", after, reset.Add(time.Hour), 40))
		}, false},
		{"another account's retained reading marks the row stale", after, func() rows.Projection {
			p := view("week", window("week", after, weekly, 92))
			p.Rows[0].State, p.Rows[0].Reason.Code = rows.StateStale, rows.CodeStaleReading
			return p
		}, true},
		{"reading is retained", after, func() rows.Projection {
			p := view("week", window("week", after, weekly, 92))
			p.Rows[0].Accounts[0].ValueState = rows.ValueStateRetained
			return p
		}, false},
		{"no display object", after, func() rows.Projection {
			return view("", window("week", after, weekly, 92))
		}, false},
		{"reading missing", after, func() rows.Projection {
			p := view("week")
			p.Rows[0].Accounts[0].ValueState = rows.ValueStateNone
			return p
		}, false},
		{"reading carried from the future", after, func() rows.Projection {
			return view("week", window("week", after.Add(time.Hour), weekly, 92))
		}, false},
		{"reading no fuller than before", after, func() rows.Projection {
			return view("week", window("week", after, weekly, 5))
		}, false},
		{"reading older than the baseline", after, func() rows.Projection {
			return view("week", window("week", before.Add(-time.Minute), weekly, 92))
		}, false},
		{"countdown reached with no new reading", reset.Add(time.Second), func() rows.Projection {
			return view("week", window("week", before, reset, 5))
		}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tracker, _ := baseline()
			next := tc.next()
			tracker.apply(&next, stamp, tc.now)
			if got := next.Rows[0].Accounts[0].WidgetRefill; (got != nil) != tc.want {
				t.Fatalf("refill = %+v, want cue %t", got, tc.want)
			}
		})
	}

	t.Run("a long gap makes the next reading a first reading", func(t *testing.T) {
		tracker, _ := baseline()
		gap := view("week")
		gap.Rows[0].State = rows.StateStale
		gap.Rows[0].Accounts[0].ValueState = rows.ValueStateNone
		tracker.apply(&gap, stamp, reset.Add(rows.StaleHintAfter+time.Second))
		late := reset.Add(rows.StaleHintAfter + 2*time.Second)
		next := view("week", window("week", late, weekly, 92))
		tracker.apply(&next, stamp, late)
		if got := next.Rows[0].Accounts[0].WidgetRefill; got != nil {
			t.Fatalf("a reading after a long gap fired %+v", got)
		}
	})
}

// P2-48 follow-up: the displayed window resets and the display moves to another window of the account. Both orders
// pass through the backend's own settle step (window hold, then refill).
func TestP2_48_WidgetRefillFollowsADisplayThatMovesAtTheReset(t *testing.T) {
	reset := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
	before, after := reset.Add(-time.Minute), reset.Add(time.Minute)
	nextFive, weekly := reset.Add(5*time.Hour), reset.Add(3*24*time.Hour)
	ref := "one"
	window := func(id string, seconds int64, at, until time.Time, left float64) rows.Window {
		return rows.Window{ID: id, PoolKey: "main", LimitKey: "main", DurationSeconds: &seconds, Current: true,
			RemainingPercent: &left, ObservedAt: &at, ResetsAt: &until, ValidUntil: &until, DisplayUntil: &until}
	}
	get := func(b *SharedBackend, now, observed time.Time, windows ...rows.Window) (string, *rows.WidgetRefill) {
		fresh := observed.Add(time.Hour)
		view := View{Stamp: Stamp{Epoch: "test"}, quotaProjectedAt: now, Projection: rows.Projection{Rows: []rows.Row{{
			ID: "codex", State: rows.StateFresh, Reason: rows.Reason{Code: rows.CodeOK}, Consent: rows.ConsentAllowed,
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, ObservedAt: &observed,
				FreshUntil: &fresh, Windows: windows}},
		}}}}
		b.settleDisplay(&view)
		account := view.Projection.Rows[0].Accounts[0]
		return account.QuotaDisplay[0].LimitingWindowID, account.WidgetRefill
	}
	old := []rows.Window{window("five-hour", 18_000, before, reset, 0), window("week", 604_800, before, weekly, 40)}
	refilled := []rows.Window{window("five-hour", 18_000, after, nextFive, 100), window("week", 604_800, after, weekly, 40)}
	for _, gap := range []bool{false, true} {
		b := &SharedBackend{}
		if shown, cue := get(b, before, before, old...); shown != "five-hour" || cue != nil {
			t.Fatalf("baseline shows %s with %+v", shown, cue)
		}
		if gap {
			// The reset has passed and nothing new is read: the display moves on, with no cue yet.
			if shown, cue := get(b, reset.Add(time.Second), before, old...); shown != "week" || cue != nil {
				t.Fatalf("in the gap %s shows with %+v", shown, cue)
			}
		}
		for range 2 {
			shown, cue := get(b, after, after, refilled...)
			want := rows.WidgetRefill{WindowID: "week", At: after, FromEmpty: true}
			if shown != "week" || cue == nil || *cue != want {
				t.Fatalf("gap %t: %s shows with %+v, want %+v", gap, shown, cue, want)
			}
		}
	}
	t.Run("a window that was not shown resets", func(t *testing.T) {
		b := &SharedBackend{}
		get(b, before, before, window("five-hour", 18_000, before, weekly, 30), window("week", 604_800, before, reset, 60))
		if shown, cue := get(b, after, after, window("five-hour", 18_000, after, weekly, 30), window("week", 604_800, after, weekly, 100)); shown != "five-hour" || cue != nil {
			t.Fatalf("%s shows with %+v", shown, cue)
		}
	})
	t.Run("the display moves by hysteresis, with no reset", func(t *testing.T) {
		b := &SharedBackend{}
		later := before.Add(11 * time.Minute)
		far := reset.Add(time.Hour)
		get(b, before, before, window("five-hour", 18_000, before, far, 30), window("week", 604_800, before, weekly, 60))
		if shown, cue := get(b, later, later, window("five-hour", 18_000, later, far, 30), window("week", 604_800, later, weekly, 5)); shown != "week" || cue != nil {
			t.Fatalf("%s shows with %+v", shown, cue)
		}
	})
}

func TestKimiRefillRequiresAccountContinuity(t *testing.T) {
	reset := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
	locator, ref := "0123456789abcdef", "fedcba9876543210"
	for _, tc := range []struct {
		name         string
		subscription *string
		want         bool
	}{
		{"different unnamed logins", nil, false},
		{"same verified subscription", &ref, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var tracker widgetRefills
			observe := func(at, until time.Time, left float64) *rows.WidgetRefill {
				in := rows.Input{Now: at,
					Catalogue: []rows.CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}},
					Consents:  []rows.ConsentRecord{{ToolID: "kimi", State: rows.ConsentAllowed}},
					Profiles: []rows.ProfileState{{ToolID: "kimi", ProfileKey: "same-path", AccountLocator: &locator,
						LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &at, WithinFreshness: true, FreshUntil: &until}},
					Accounts: []rows.AccountInput{{ToolID: "kimi", ProfileKey: "same-path", Route: rows.RouteSavedLoginAPI,
						SubscriptionRef: tc.subscription, Windows: []rows.WindowInput{{Kind: "week", RemainingPercent: &left,
							ResetMode: "fixed", ObservedAt: &at, ResetsAt: &until}}}},
				}
				projection := rows.Build(in)
				account := &projection.Rows[0].Accounts[0]
				if len(account.QuotaDisplay) == 0 || account.AccountLocator == nil {
					t.Fatal("missing displayed quota or profile locator")
				}
				tracker.apply(&projection, Stamp{Epoch: "test"}, at)
				return account.WidgetRefill
			}
			observe(reset.Add(-time.Minute), reset, 5)
			if got := observe(reset.Add(time.Minute), reset.Add(7*24*time.Hour), 92); (got != nil) != tc.want {
				t.Fatalf("refill = %+v, want cue %t", got, tc.want)
			}
		})
	}
}
