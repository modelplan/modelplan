// SPDX-License-Identifier: MIT
package appserver

import (
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type widgetRefillAccount struct {
	tool, subscription, locator string
	route                       rows.Route
}

type widgetRefillReading struct {
	window   string
	observed time.Time
	reset    *time.Time
	left     float64
	refill   *rows.WidgetRefill
	// awaiting is the window the bar showed when its reset passed: the display moves on at once, the reading that
	// confirms the reset comes later.
	awaiting *widgetRefillReading
}

// widgetRefills is scoped to one backend and consent stamp. Repeated snapshots
// carry the same cue, so readers can consume it once even if the engine rebuilds.
type widgetRefills struct {
	mu    sync.Mutex
	stamp Stamp
	at    time.Time
	last  map[widgetRefillAccount]widgetRefillReading
}

func (r *widgetRefills) apply(projection *rows.Projection, stamp Stamp, now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if now.Before(r.at) || (stamp.Epoch == r.stamp.Epoch && stamp.Generation < r.stamp.Generation) {
		return
	}
	if stamp != r.stamp {
		r.last = nil
	}
	r.stamp, r.at = stamp, now
	next := make(map[widgetRefillAccount]widgetRefillReading)
	for i := range projection.Rows {
		row := &projection.Rows[i]
		for j := range row.Accounts {
			account := &row.Accounts[j]
			key := widgetRefillAccount{tool: row.ID, route: account.Route}
			if account.SubscriptionRef != nil {
				key.subscription = *account.SubscriptionRef
			}
			if account.AccountLocator != nil {
				key.locator = *account.AccountLocator
			}
			if account.Kind == rows.AccountKindAPI || (key.subscription == "" && key.locator == "") ||
				(row.State != rows.StateFresh && row.State != rows.StateStale) || row.Reason.Code == rows.CodeEstimated {
				continue
			}
			// An unnamed saved login can change accounts at the same Kimi profile.
			// The locator identifies the path, so it cannot prove a refill.
			if row.ID == toolid.Kimi && account.Route == rows.RouteSavedLoginAPI && key.subscription == "" {
				continue
			}
			previous := r.last[key]
			// A stale row can hold a current account beside a retained one; the observation checks this account's own age.
			reading := widgetRefillObservation(account, now)
			if reading.window == "" {
				// Await a new reading through a brief clock-only gap at reset.
				if previous.reset != nil && now.Before(previous.reset.Add(rows.StaleHintAfter)) {
					next[key] = previous
				}
				continue
			}
			if reading.window == previous.window {
				switch {
				case reading.observed.Before(previous.observed):
					next[key] = previous
					continue
				case reading.observed.Equal(previous.observed):
					if reading.left == previous.left && reading.reset.Equal(*previous.reset) {
						reading.refill = previous.refill
					}
				case reading.left > previous.left && quota.ObservedCycleReset(previous.reset, reading.reset, reading.observed):
					reading.refill = &rows.WidgetRefill{WindowID: reading.window, At: reading.observed}
				}
			}
			// The window shown before: the one still awaited, else the previous one if the display has moved.
			shown := previous.awaiting
			if shown == nil && previous.window != "" && previous.window != reading.window {
				shown = &previous
			}
			if shown != nil {
				confirm := widgetRefillReadingOf(account, shown.window, now)
				switch {
				case confirm.window != "" && confirm.observed.After(shown.observed) && confirm.left > shown.left &&
					quota.ObservedCycleReset(shown.reset, confirm.reset, confirm.observed):
					reading.refill = &rows.WidgetRefill{WindowID: reading.window, At: confirm.observed, FromEmpty: true}
				case !now.Before(*shown.reset) && now.Before(shown.reset.Add(rows.StaleHintAfter)) &&
					(confirm.window == "" || confirm.observed.Before(*shown.reset)):
					// A switch before the reset is not this case: a window no longer shown may reset unseen.
					base := *shown
					base.refill, base.awaiting = nil, nil
					reading.awaiting = &base
				}
			}
			account.WidgetRefill = reading.refill
			next[key] = reading
		}
	}
	r.last = next
}

func widgetRefillObservation(account *rows.Account, now time.Time) widgetRefillReading {
	if account.ValueState != rows.ValueStateCurrent || len(account.QuotaDisplay) == 0 {
		return widgetRefillReading{}
	}
	return widgetRefillReadingOf(account, account.QuotaDisplay[0].LimitingWindowID, now)
}

// widgetRefillReadingOf is the current reading of one window of the account; empty when there is none.
func widgetRefillReadingOf(account *rows.Account, id string, now time.Time) widgetRefillReading {
	if account.ValueState != rows.ValueStateCurrent {
		return widgetRefillReading{}
	}
	for _, window := range account.Windows {
		if window.ID != id || !window.Current || window.RemainingPercent == nil || window.ObservedAt == nil ||
			window.ObservedAt.After(now) || !now.Before(window.ObservedAt.Add(rows.StaleHintAfter)) ||
			window.ValidUntil == nil || !now.Before(*window.ValidUntil) || window.ResetsAt == nil || !now.Before(*window.ResetsAt) {
			continue
		}
		return widgetRefillReading{window: window.ID, observed: *window.ObservedAt, reset: window.ResetsAt, left: *window.RemainingPercent}
	}
	return widgetRefillReading{}
}
