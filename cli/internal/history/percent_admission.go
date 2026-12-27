// SPDX-License-Identifier: MIT
package history

import (
	"math"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Every series belongs to one exact feed in one grant epoch. Neither a
// re-grant nor a reset of the consent store can revive its predecessor.
func percentAdmitted(c PercentCycle, a consent.Admission, hidden func(string) bool) bool {
	if Off() || quota.IdentityOff() || c.SubscriptionRef == "" || len(c.Feeds) != 1 ||
		hidden != nil && hidden(c.SubscriptionRef) {
		return false
	}
	scope := c.Feeds[0]
	d, ok := consent.Definition(scope)
	if !ok || d.Tool != toolid.Canonical(c.Source) || a.CleanupPending(d.Tool) || a.CleanupPending(scope) {
		return false
	}
	allowed, epoch, revoked, _ := a.ScopeGrant(scope)
	return allowed && epoch == c.StoreEpoch && revoked == c.Revoked
}

// PercentReading takes only the observed meter. Credits, spend, grants and
// the account's forecast are not measurements of the window.
func PercentReading(a quota.Account, w quota.Window, admission consent.Admission) (PercentCycle, bool) {
	if a.Subscription == nil || a.Subscription.Status != "verified" || w.Disabled || w.OneTime() ||
		w.Kind == "" || w.Kind == "unknown" || w.Kind == "spend" || w.DurationUnreported ||
		w.WindowMinutes <= 0 || w.WindowMinutes > 366*1440 || w.ResetsAt == nil ||
		w.ObservedAt.IsZero() || !w.ResetsAt.After(w.ObservedAt) ||
		w.UsedPercent == nil || math.IsNaN(*w.UsedPercent) || *w.UsedPercent < 0 || *w.UsedPercent > 100 {
		return PercentCycle{}, false
	}
	scope, pool, disputed := a.PercentSource(w)
	allowed, epoch, revoked, since := admission.ScopeGrant(scope)
	if !allowed || revoked != 0 && (since.IsZero() || w.ObservedAt.Before(since)) {
		return PercentCycle{}, false
	}
	c := PercentCycle{Source: a.Source, SubscriptionRef: a.Subscription.Ref, Plan: a.Plan, Pool: pool,
		Limit: w.Limit, Kind: w.Kind, WindowMinutes: w.WindowMinutes, ResetsAt: w.ResetsAt.UTC(),
		Feeds: []string{scope}, StoreEpoch: epoch, Revoked: revoked,
		Points: []PercentPoint{{At: w.ObservedAt.Unix(), Used: *w.UsedPercent, Disputed: disputed}}}
	return c, percentAdmitted(c, admission, nil)
}

func capturePercent(cache string, r quota.Report, now time.Time, hidden func(string) bool) error {
	admission := consent.Capture()
	var readings []PercentCycle
	var cleared *speed.Cleared
	for _, a := range r.Accounts {
		if a.Subscription == nil || hidden != nil && hidden(a.Subscription.Ref) {
			continue
		}
		for _, w := range a.Windows {
			c, ok := PercentReading(a, w, admission)
			if !ok || w.ObservedAt.After(now) {
				continue
			}
			// A local log may replay an observation after Forget.
			if w.Provenance() == "local_history" {
				if cleared == nil {
					v := speed.LoadCleared(cache)
					cleared = &v
				}
				if w.ObservedAt.Before(cleared.Tools[toolid.Canonical(a.Source)]) {
					continue
				}
			}
			readings = append(readings, c)
		}
	}
	if len(readings) == 0 {
		return nil
	}
	return observePercent(cache, readings, now, hidden)
}
