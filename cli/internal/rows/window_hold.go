// SPDX-License-Identifier: MIT
package rows

import (
	"slices"
	"sync"
	"time"
)

const quotaHoldDuration = 10 * time.Minute

type windowHold struct {
	id       string
	since    time.Time
	resetsAt time.Time
}

type windowHoldChange struct {
	at   time.Time
	hold windowHold
}

func (h *windowHold) selectWindow(now time.Time, windows []judged, best *judged) string {
	if best == nil {
		*h = windowHold{}
		return ""
	}
	for i := range windows {
		w := &windows[i]
		if w.ID != h.id || !w.planWide || !w.usable() {
			continue
		}
		reset := windowReset(w)
		refilled := !h.resetsAt.IsZero() && !now.Before(h.resetsAt) && !h.resetsAt.Equal(reset)
		canSwitch := !now.Before(h.since.Add(quotaHoldDuration)) &&
			(bindingTier(w) != bindingTier(best) || *best.RemainingPercent <= *w.RemainingPercent-10)
		if !refilled && (best.ID == h.id || !canSwitch) {
			// A reading can start advertising the next reset just before this one.
			if h.resetsAt.IsZero() || !now.Before(h.resetsAt) || !reset.After(h.resetsAt) {
				h.resetsAt = reset
			}
			return h.id
		}
		break
	}
	*h = windowHold{id: best.ID, since: now, resetsAt: windowReset(best)}
	return h.id
}

func windowReset(w *judged) time.Time {
	if w.ResetsAt != nil {
		return *w.ResetsAt
	}
	return time.Time{}
}

func bindingTier(w *judged) QuotaState {
	if *w.RemainingPercent <= 0 {
		return QuotaStateUsedUp
	}
	if w.state == QuotaStateRunsOut {
		return QuotaStateRunsOut
	}
	return QuotaStateNormal
}

type holdAccount struct {
	row, subscription, locator string
	route                      Route
}

// QuotaWindowHolds belongs to one engine. It follows verified accounts and is
// cleared by a consent fence change or engine restart.
type QuotaWindowHolds struct {
	mu      sync.Mutex
	epoch   string
	version uint64
	at      time.Time
	holds   map[holdAccount][]windowHoldChange
}

// Apply updates the display after the backend has built a consent-fenced view.
// Older views of the same consent fence use the hold as of their snapshot time.
func (h *QuotaWindowHolds) Apply(projection *Projection, epoch string, version uint64, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	sameFence := h.epoch == epoch && h.version == version
	older := now.Before(h.at)
	if !sameFence && (older || h.epoch == epoch && version < h.version) {
		return
	}
	if !sameFence {
		h.holds = nil
	}
	next := make(map[holdAccount][]windowHoldChange)
	for i := range projection.Rows {
		row := &projection.Rows[i]
		for j := range row.Accounts {
			account := &row.Accounts[j]
			key := holdAccount{row: row.ID, route: account.Route}
			if account.SubscriptionRef != nil {
				key.subscription = *account.SubscriptionRef
			}
			if account.AccountLocator != nil {
				key.locator = *account.AccountLocator
			}
			// An unbound reading cannot inherit another login's hold.
			if account.Kind == AccountKindAPI || key.subscription == "" && key.locator == "" {
				continue
			}
			var current windowHold
			history := h.holds[key]
			past := 0
			for _, change := range history {
				if change.at.After(now) {
					break
				}
				current = change.hold
				if change.at.Before(now) {
					past++
				}
			}
			timeline, changes := quotaTimelineHeld(*row, *account, now, &current)
			account.QuotaDisplay = timeline
			if len(timeline) > 1 && (account.NextChangeAt == nil || timeline[1].From.Before(*account.NextChangeAt)) {
				account.NextChangeAt = timeline[1].From
			}
			if !older {
				// Replace the prior forecast while keeping bounded history for in-flight views.
				if past > 0 && history[past-1].hold == changes[0].hold {
					changes = changes[1:]
				}
				next[key] = slices.Concat(history[max(0, past-maxQuotaDisplays):past], changes)
			}
		}
	}
	if !older {
		h.epoch, h.version, h.at = epoch, version, now
		h.holds = next
	}
}
