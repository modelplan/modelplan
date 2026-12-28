// SPDX-License-Identifier: MIT
package advise

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// A week is newly reset for this long after it began.
const freshTrail = 6 * time.Hour

// AgentSurplus carries only the window and an absolute boundary. The model may keep
// this context long after a balance or countdown would have gone stale.
type AgentSurplus struct {
	Window    string
	At        time.Time
	Announced bool
	Fresh     bool
}

// SurplusNotice takes the current events before user-facing deduplication. A compact
// or resume can restore a still-current fact, but cannot claim a new one.
func (s *State) SurplusNotice(thread string, a *quota.Account, events []Event, now time.Time, resend bool) *AgentSurplus {
	if !noticeAccount(thread, a) || a.Headroom == "conserve" || a.Headroom == "exhausted" {
		return nil
	}
	// A warning can still hold after its own once-per-cycle mark has been set.
	if len(paceEvents(a, nil, now)) != 0 {
		return nil
	}
	for i := range a.Windows {
		w := &a.Windows[i]
		if a.InPool(w) && (w.Pace == "tight" || w.Pace == "exhausted" || w.Pace == "full") {
			return nil
		}
	}
	for _, e := range events {
		if e.Source != a.Source || e.subscriptionRef != verifiedSubscriptionRef(a) || (e.Type != ResetSoonSurplus && e.Type != AnnouncedSurplus) || e.At == nil || !e.At.After(now) {
			continue
		}
		w, _ := noticeWindow(a, e.Window, now)
		if w == nil || !freshForSurplus(a, w, now) {
			continue
		}
		n := AgentSurplus{Window: w.Kind, At: *e.At, Announced: e.Type == AnnouncedSurplus}
		reason := noticeKey(a, w) + "|" + e.Type
		if n.Announced {
			reason += "|" + e.Public.ID
		} else if !spendSurplus(a, w) || !w.ResetsAt.Equal(*e.At) {
			continue
		}
		return s.claimSurplus(thread, reason, n, now, resend)
	}

	// A newly reset week cannot yet lead the clock by the full pace margin.
	// Use the fresh trail and the same twofold comparison as the
	// weekly warning, here against the elapsed share of the actual cycle.
	w, _ := freshNoticeWindow(longerWindow(a), now)
	if w == nil || !freshForSurplus(a, w, now) || w.UsedPercent == nil || w.RunsOutInMinutes != nil || w.Pace != "on_track" {
		return nil
	}
	began := windowBegan(w)
	age := now.Sub(began)
	if age <= 0 || age > freshTrail || w.ObservedAt.Before(began) {
		return nil
	}
	elapsed := 100 * age.Minutes() / float64(w.WindowMinutes)
	if *w.UsedPercent*quota.FastFactor > elapsed {
		return nil
	}
	n := AgentSurplus{Window: w.Kind, At: began, Fresh: true}
	return s.claimSurplus(thread, noticeKey(a, w)+"|fresh", n, now, resend)
}

func (s *State) claimSurplus(thread, reason string, n AgentSurplus, now time.Time, resend bool) *AgentSurplus {
	q := s.Quotas[thread]
	last := q.Surpluses[reason]
	told := !last.IsZero() && !n.At.After(last.Add(cycleJitter))
	if resend != told {
		return nil
	}
	if !resend {
		if s.Quotas == nil {
			s.Quotas = map[string]QuotaSession{}
		}
		if q.Surpluses == nil {
			q.Surpluses = map[string]time.Time{}
		}
		q.Surpluses[reason] = n.At.UTC()
		q.At = now.UTC()
		s.Quotas[thread] = q
		s.changed = true
	}
	return &n
}
