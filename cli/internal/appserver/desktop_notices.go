// SPDX-License-Identifier: MIT
package appserver

import (
	"cmp"
	"crypto/sha256"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const CapabilityDesktopNoticesV1 = "desktopNoticesV1"

const desktopResetNoticeLead = 24 * time.Hour

// Reader estimates can move slightly within a cycle. Reuse the existing
// 30-minute tolerance used for quota notice cycle identity.
const desktopCycleJitter = int64(30 * time.Minute / time.Second)

// DesktopPaceRule adapts the shared D889 quota decisions. The adapter supplies
// facts for each admitted warning, with the earliest time it needs rechecking
// in ValidUntil. The report is the one used to build the display, so the adapter
// can match the original quota window without starting another read.
type DesktopPaceRule func(quota.Report, rows.Row, rows.Account, rows.Window, time.Time) []DesktopPaceFact

type DesktopPaceFact struct {
	Key         DesktopNoticeKey
	UsedPercent float64
	DaysBegun   int
	RunsOutAt   *time.Time
	ValidUntil  time.Time
}

type noticeCandidate struct {
	notice   DesktopNotice
	slot     string
	cycle    int64
	due, end time.Time
}

// Only opaque slots and their latest cycle are persisted. Remember the latest
// cycle across rollback, consent changes and engine restart.
type noticeMarks map[string]int64

type noticeState struct {
	at, next time.Time
	active   []DesktopNotice
	marks    noticeMarks
}

func noticeHash(s string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(s)))[:32]
}

func desktopEpisodeID(slot string, cycle int64) string {
	return noticeHash(fmt.Sprintf("%s|%d", slot, cycle))
}

func desktopNoticeCandidates(view View, settings DesktopNoticeSettings, now time.Time, pace DesktopPaceRule) []noticeCandidate {
	if !settings.Enabled {
		return nil
	}
	admitted := map[struct{ tool, route string }]bool{}
	for _, fact := range view.Consent.Scopes {
		if slices.Contains(view.Scopes, fact.Scope) && fact.Disabled == nil && !fact.CleanupPending &&
			fact.State != wire.ConsentDenied && !fact.Retired {
			admitted[struct{ tool, route string }{fact.Tool, string(fact.Route)}] = true
		}
	}
	var candidates []noticeCandidate
	latest := map[string]time.Time{}
	add := func(n DesktopNotice, cycle int64, due, end time.Time) {
		if !end.IsZero() && (!due.Before(end) || !now.Before(end)) {
			return
		}
		slot := noticeHash(strings.Join([]string{view.Stamp.Epoch, n.SubscriptionRef, n.WindowID, string(n.Kind)}, "|"))
		n.ID = desktopEpisodeID(slot, cycle)
		if !end.IsZero() {
			n.ExpiresAt = &end
		}
		candidates = append(candidates, noticeCandidate{n, slot, cycle, due, end})
	}
	for _, row := range view.Projection.Rows {
		if row.Kind != rows.KindTool || row.Consent == rows.ConsentDenied || row.State == rows.StateNeedsConsent ||
			row.Reason.Code == rows.CodeConsentChanged {
			continue
		}
		for _, account := range row.Accounts {
			if !admitted[struct{ tool, route string }{row.ID, string(account.Route)}] ||
				account.Kind == rows.AccountKindAPI || account.SubscriptionRef == nil ||
				!verifiedUnreadSubscription.MatchString(*account.SubscriptionRef) {
				continue
			}
			ref := *account.SubscriptionRef
			if slices.Contains(settings.HiddenSubscriptions, ref) {
				continue
			}
			if seen := account.ObservedAt; seen != nil && !seen.After(now) && seen.After(latest[ref]) {
				latest[ref] = *seen
			}
			if cards := account.ResetCards; settings.Expiring && cards != nil && cards.State != rows.ResetCardUnknown && len(cards.Sources) > 0 {
				for _, card := range cards.Items {
					if card.ExpiresAt == nil || card.ID == "" || len(card.ID) > 128 {
						continue
					}
					expiry := *card.ExpiresAt
					end := expiry
					if account.FreshUntil != nil && account.FreshUntil.Before(end) {
						end = *account.FreshUntil
					}
					// Cards are unknown an hour after their source observed them (rows.sanitizeResetCards).
					// A merged set does not say which source gave which card, so the oldest one bounds all.
					for _, source := range cards.Sources {
						end = minTime(end, source.ObservedAt.Add(time.Hour))
					}
					// The card ID in the slot identifies the reset even if its expiry is corrected.
					add(DesktopNotice{Kind: DesktopNoticeExpiring, SubscriptionRef: ref, WindowID: card.ID,
						TextKey: DesktopExtraResetExpiry, Form: DesktopFormGlance,
						Text: rows.Text{EN: "An extra reset is about to expire.", ZH: "一次额外重置即将过期。"}},
						0, expiry.Add(-desktopResetNoticeLead), end)
				}
			}
			if settings.Forecast && pace != nil && account.ValueState == rows.ValueStateCurrent {
				var display rows.QuotaDisplay
				for _, verdict := range account.QuotaDisplay {
					if verdict.From != nil && verdict.From.After(now) {
						break
					}
					display = verdict
				}
				for _, window := range account.Windows {
					usable := slices.ContainsFunc(display.Windows, func(d rows.QuotaWindowDisplay) bool {
						return d.ID == window.ID && (d.State == rows.QuotaStateNormal || d.State == rows.QuotaStateRunsOut)
					})
					if !usable || window.ID == "" || len(window.ID) > 128 || window.ResetsAt == nil || !now.Before(*window.ResetsAt) {
						continue
					}
					for _, fact := range pace(view.QuotaReport, row, account, window, now) {
						text, ok := paceNoticeText(fact)
						if !ok || fact.ValidUntil.IsZero() || math.IsNaN(fact.UsedPercent) ||
							fact.UsedPercent < 0 || fact.UsedPercent >= 100 ||
							(fact.Key != DesktopPaceFiveHour && fact.DaysBegun <= 0) ||
							(fact.Key != DesktopPaceNearlyOut && fact.RunsOutAt == nil) {
							continue
						}
						end := fact.ValidUntil
						if window.ResetsAt.Before(end) {
							end = *window.ResetsAt
						}
						if fact.RunsOutAt != nil && fact.RunsOutAt.Before(end) {
							end = *fact.RunsOutAt
						}
						n := DesktopNotice{Kind: DesktopNoticeForecast, SubscriptionRef: ref, WindowID: window.ID,
							TextKey: fact.Key, Text: text, Form: DesktopFormDeck,
							UsedPercent: &fact.UsedPercent, RunsOutAt: fact.RunsOutAt}
						if fact.DaysBegun > 0 {
							n.DaysBegun = &fact.DaysBegun
						}
						add(n, window.ResetsAt.Unix(), now, end)
					}
				}
			}
		}
	}
	if settings.Stale {
		for ref, seen := range latest {
			add(DesktopNotice{Kind: DesktopNoticeStale, SubscriptionRef: ref,
				TextKey: DesktopDataStale, Form: DesktopFormDiagnostics,
				Text: rows.Text{EN: "Data has not been updated for one hour.", ZH: "数据已一小时未更新。"}},
				seen.UnixNano(), seen.Add(time.Hour), time.Time{})
		}
	}
	return candidates
}

func paceNoticeText(fact DesktopPaceFact) (rows.Text, bool) {
	switch fact.Key {
	case DesktopPaceTooFast, DesktopPaceNearlyOut:
		if fact.RunsOutAt != nil {
			return rows.Text{EN: "Quota used: {usedPercent}%. Days begun: {daysBegun}. Expected run-out: {runsOutAt}.",
				ZH: "已用额度 {usedPercent}%。已开始 {daysBegun} 天。预计用完时间：{runsOutAt}。"}, true
		}
		return rows.Text{EN: "Quota used: {usedPercent}%. Days begun: {daysBegun}.",
			ZH: "已用额度 {usedPercent}%。已开始 {daysBegun} 天。"}, true
	case DesktopPaceFiveHour:
		return rows.Text{EN: "Quota used: {usedPercent}%. Expected run-out: {runsOutAt}.",
			ZH: "已用额度 {usedPercent}%。预计用完时间：{runsOutAt}。"}, true
	}
	return rows.Text{}, false
}

// stepNotices is a pure replay step. It maintains an active set for the client
// to reconcile, marks simultaneous forecasts together, and skips startup backlog.
func stepNotices(previous noticeState, marks noticeMarks, now time.Time, candidates []noticeCandidate) noticeState {
	next := noticeState{at: previous.at, active: []DesktopNotice{}, marks: make(noticeMarks, len(marks))}
	maps.Copy(next.marks, marks)
	if now.After(next.at) {
		next.at = now
	}
	candidates = slices.Clone(candidates)
	for i := range candidates {
		c := &candidates[i]
		if c.notice.Kind != DesktopNoticeForecast {
			continue
		}
		if last, ok := marks[c.slot]; ok && c.cycle >= last-desktopCycleJitter && c.cycle <= last+desktopCycleJitter {
			c.cycle = last
			c.notice.ID = desktopEpisodeID(c.slot, last)
		}
	}
	slices.SortFunc(candidates, func(a, b noticeCandidate) int {
		return cmp.Or(cmp.Compare(a.notice.Kind, b.notice.Kind), cmp.Compare(a.notice.SubscriptionRef, b.notice.SubscriptionRef),
			a.end.Compare(b.end), cmp.Compare(a.notice.ID, b.notice.ID))
	})
	wake := func(at time.Time) {
		if at.After(now) && (next.next.IsZero() || at.Before(next.next)) {
			next.next = at
		}
	}
	active := map[string]bool{}
	for _, n := range previous.active {
		active[n.ID] = true
	}
	type group struct {
		kind DesktopNoticeKind
		ref  string
	}
	occupied := map[group]bool{}
	published := map[string]bool{}
	for _, c := range candidates {
		if c.due.After(now) || (!c.end.IsZero() && !c.end.After(now)) || !active[c.notice.ID] || published[c.notice.ID] {
			continue
		}
		next.active = append(next.active, c.notice)
		published[c.notice.ID] = true
		occupied[group{c.notice.Kind, c.notice.SubscriptionRef}] = true
	}
	for _, c := range candidates {
		wake(c.due)
		wake(c.end)
		if c.due.After(now) || (!c.end.IsZero() && !c.end.After(now)) || now.Before(previous.at) || len(next.active) >= DesktopNoticeLimit {
			continue
		}
		if cycle, ok := next.marks[c.slot]; ok && cycle >= c.cycle {
			continue
		}
		next.marks[c.slot] = c.cycle
		g := group{c.notice.Kind, c.notice.SubscriptionRef}
		if previous.at.IsZero() || occupied[g] && c.notice.Kind == DesktopNoticeForecast {
			continue
		}
		next.active = append(next.active, c.notice)
		occupied[g] = true
	}
	slices.SortFunc(next.active, func(a, b DesktopNotice) int {
		return cmp.Or(cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.SubscriptionRef, b.SubscriptionRef), cmp.Compare(a.ID, b.ID))
	})
	return next
}
