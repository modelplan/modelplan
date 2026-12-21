// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

func TestD661QuotaWindowHold(t *testing.T) {
	row, account := expiryTestAccount()
	account.SubscriptionRef = ptr("0123456789abcdef")
	var engine QuotaWindowHolds
	display := func(h *QuotaWindowHolds, at time.Duration) Account {
		account.ObservedAt = expiryTestAt(at)
		for i := range account.Windows {
			account.Windows[i].ObservedAt = expiryTestAt(at)
		}
		row.Accounts = []Account{account}
		p := Projection{Rows: []Row{row}}
		h.Apply(&p, "test-epoch", 1, expiryTestNow.Add(at))
		return p.Rows[0].Accounts[0]
	}
	check := func(at time.Duration, want string) Account {
		t.Helper()
		got := display(&engine, at)
		if id := got.QuotaDisplay[0].LimitingWindowID; id != want {
			t.Fatalf("at %s: window %q, want %q", at, id, want)
		}
		return got
	}

	check(0, "s")
	account.Windows[1].RemainingPercent = ptr(45.0)
	held := check(time.Minute, "s")
	deadline := expiryTestNow.Add(10 * time.Minute)
	if held.NextChangeAt == nil || !held.NextChangeAt.Equal(deadline) ||
		len(held.QuotaDisplay) < 2 || !held.QuotaDisplay[1].From.Equal(deadline) ||
		held.QuotaDisplay[1].LimitingWindowID != "w" {
		t.Fatalf("the expiry must expose the eligible switch even without a new reading: %+v", held)
	}
	check(10*time.Minute-time.Millisecond, "s")
	check(10*time.Minute, "w")

	account.Windows[0].RemainingPercent = ptr(37.0)
	check(20*time.Minute, "w") // Eight points is ordinary fluctuation.
	account.Windows[0].RemainingPercent = ptr(35.0)
	check(21*time.Minute, "s") // The threshold is inclusive.
	account.Windows[1].Forecast = expiryTestForecast(50 * time.Minute)
	check(30*time.Minute, "s")
	check(31*time.Minute, "w") // Trusted run-out needs no ten-point gap.

	// A new engine chooses from the reading at startup, with its own hold.
	account.Windows[1].Forecast = nil
	var restarted QuotaWindowHolds
	if got := display(&restarted, 32*time.Minute).QuotaDisplay[0].LimitingWindowID; got != "s" {
		t.Fatalf("a restarted engine inherited the old hold: %q", got)
	}
	check(32*time.Minute, "w")
}

func TestD661WindowResetReleasesHold(t *testing.T) {
	row, account := expiryTestAccount()
	account.SubscriptionRef = ptr("0123456789abcdef")
	account.Windows[0].ResetsAt = expiryTestAt(3 * time.Minute)
	account.Windows[0].DisplayUntil = expiryTestAt(3 * time.Minute)
	var engine QuotaWindowHolds
	var timeline []QuotaDisplay
	display := func(at time.Duration) string {
		row.Accounts = []Account{account}
		p := Projection{Rows: []Row{row}}
		engine.Apply(&p, "test-epoch", 1, expiryTestNow.Add(at))
		timeline = p.Rows[0].Accounts[0].QuotaDisplay
		return timeline[0].LimitingWindowID
	}
	if got := display(0); got != "s" {
		t.Fatalf("initial window %q", got)
	}
	at := 3 * time.Minute
	account.Windows[0].ResetsAt, account.Windows[0].DisplayUntil = expiryTestAt(5*time.Hour), expiryTestAt(5*time.Hour)
	account.Windows[0].RemainingPercent = ptr(100.0)
	if got := display(at - time.Millisecond); got != "s" {
		t.Fatalf("window switched before the reset: %q", got)
	}
	if len(timeline) < 2 || !timeline[1].From.Equal(expiryTestNow.Add(at)) || timeline[1].LimitingWindowID != "w" {
		t.Fatalf("the pre-reset timeline must schedule the release at the original reset: %+v", timeline)
	}
	if got := display(at); got != "w" {
		t.Fatalf("the early refill must release the hold at the original reset: %q", got)
	}

	// A reading for the same ID confirms the refill at the old reset boundary.
	// Also cover the transition without a pre-reset preview of the refill.
	engine = QuotaWindowHolds{}
	account.Windows[0].ResetsAt, account.Windows[0].DisplayUntil = expiryTestAt(at), expiryTestAt(5*time.Hour)
	account.Windows[0].RemainingPercent = ptr(60.0)
	if got := display(0); got != "s" {
		t.Fatalf("initial window with later display deadline %q", got)
	}
	account.Windows[0].ResetsAt, account.Windows[0].DisplayUntil = expiryTestAt(5*time.Hour), expiryTestAt(5*time.Hour)
	account.Windows[0].RemainingPercent = ptr(100.0)
	if got := display(at); got != "w" {
		t.Fatalf("a reset must release immediately: %q", got)
	}
}

func TestD661OutOfOrderQuotaProjectionPreservesHeldWindow(t *testing.T) {
	row, account := expiryTestAccount()
	account.SubscriptionRef = ptr("0123456789abcdef")
	var engine QuotaWindowHolds
	project := func(at time.Duration) string {
		row.Accounts = []Account{account}
		projection := Projection{Rows: []Row{row}}
		attachQuotaDisplays(projection.Rows, expiryTestNow.Add(at))
		engine.Apply(&projection, "test-epoch", 1, expiryTestNow.Add(at))
		return projection.Rows[0].Accounts[0].QuotaDisplay[0].LimitingWindowID
	}
	if id := project(0); id != "s" {
		t.Fatalf("initial view: window=%q", id)
	}
	account.Windows[1].RemainingPercent = ptr(45.0)
	if id := project(2 * time.Minute); id != "s" {
		t.Fatalf("newer view: window=%q", id)
	}
	if id := project(time.Minute); id != "s" {
		t.Fatalf("older view lost the held window: %q", id)
	}
	if id := project(10 * time.Minute); id != "w" {
		t.Fatalf("hold deadline: window=%q", id)
	}
	if id := project(9 * time.Minute); id != "s" {
		t.Fatalf("older view inherited a future selection: %q", id)
	}
}
