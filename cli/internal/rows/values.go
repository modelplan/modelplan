// SPDX-License-Identifier: MIT
package rows

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

func finite(value *float64, min, max float64) *float64 {
	if value == nil || math.IsNaN(*value) || math.IsInf(*value, 0) || *value < min || *value > max {
		return nil
	}
	v := *value
	return &v
}
func observed(value *time.Time, now time.Time) *time.Time {
	if !validTime(value) || value.After(now) {
		return nil
	}
	v := value.UTC()
	return &v
}
func knownTime(value *time.Time) *time.Time {
	if !validTime(value) {
		return nil
	}
	v := value.UTC()
	return &v
}
func buildAccounts(in Input, c *candidate) []Account {
	profiles := append([]ProfileState(nil), c.profiles...)
	values := map[string][]AccountInput{}
	for _, a := range c.accounts {
		values[a.ProfileKey] = append(values[a.ProfileKey], a)
	}
	seen := map[string]bool{}
	for _, p := range profiles {
		seen[p.ProfileKey] = true
	}
	for key := range values {
		if !seen[key] {
			profiles = append(profiles, ProfileState{ProfileKey: key, LatestAttempt: AttemptResultNever})
		}
	}
	sort.SliceStable(profiles, func(i, j int) bool { return profiles[i].ProfileKey < profiles[j].ProfileKey })
	result := []Account{}
	for _, p := range profiles {
		list := values[p.ProfileKey]
		if len(list) == 0 {
			list = []AccountInput{{}}
		}
		for _, raw := range list {
			a := Account{Route: safeRoute(raw.Route), SourceDetail: safeSourceDetail(raw.SourceDetail), AccountLocator: safeRef(p.AccountLocator, in.IdentityOff), SubscriptionRef: safeRef(raw.SubscriptionRef, in.IdentityOff), Plan: planValue(c.id, raw.PlanID, c.declared), Beta: raw.Beta, ValueState: ValueStateNone, Windows: []Window{}}
			if c.declared != "" {
				a.Plan = declaredPlanValue(c.declared, in.DeclaredPlanNames[c.declared])
			}
			if c.declared != "" {
				a.Route = RouteManual
			} else if apiAccountTools[c.id] {
				a.Kind = AccountKindAPI
			}
			discard := p.LoginChanged || p.GenerationChanged
			if !discard {
				a.expiredQuotaReading = raw.ExpiredQuotaReading && a.Kind != AccountKindAPI
				a.ResetCards = unknownResetCards()
				if p.LatestAttempt == AttemptResultSucceeded && p.WithinFreshness && p.FreshUntil != nil && in.Now.Before(*p.FreshUntil) {
					a.ResetCards = sanitizeResetCards(raw.ResetCards, in.Now)
				}
				a.ObservedAt = observed(p.ObservedAt, in.Now)
				a.FreshUntil = knownTime(p.FreshUntil)
				if p.LatestAttempt == AttemptResultFailed && p.LastFailure != nil {
					if at := observed(p.LastFailure.At, in.Now); at != nil {
						a.LastFailure = &Failure{Code: profileFailure(p), At: *at}
					}
				}
				if raw.Credits != nil {
					if balance := finite(raw.Credits.Balance, 0, 1e15); balance != nil {
						unit := raw.Credits.Unit
						switch unit {
						case "money", "credits":
						default:
							unit = "other"
						}
						a.Credits = &Credits{Balance: balance, Unit: unit, ObservedAt: observed(raw.Credits.ObservedAt, in.Now)}
						a.Credits.DisplayUntil = creditsDisplayUntil(a.Credits.ObservedAt, raw.Credits.KeepUntil)
						if unit == "money" && isoCurrency(raw.Credits.Currency) {
							a.Credits.Currency = raw.Credits.Currency
						}
						if unit == "money" && a.Kind == AccountKindAPI {
							// Pulse DeepSeekBaseline.usedFraction: a peak of zero is no denominator.
							if peak := finite(raw.Credits.Peak, 0, 1e15); peak != nil && *peak > 0 {
								a.Credits.Baseline = peak
								a.Credits.BaselineSince = observed(raw.Credits.PeakSince, in.Now)
							}
						}
						if a.Credits.DisplayUntil != nil && !in.Now.Before(*a.Credits.DisplayUntil) {
							a.expiredQuotaReading = a.expiredQuotaReading || a.Kind == AccountKindAPI
							a.Credits = nil // Q1: past its own ceiling the balance is gone, not shown stale.
						}
					}
				}
				a.Windows = buildWindows(measured(raw.Windows), a, in.Now)
				if a.Kind == AccountKindAPI {
					// D544 invariant: an API account never carries a quota window, a reset or reset cards.
					a.Windows = []Window{}
					a.ResetCards = nil
				}
				has := a.Credits != nil || a.ResetCards != nil && a.ResetCards.State != ResetCardUnknown
				for _, w := range a.Windows {
					has = has || w.RemainingPercent != nil
					a.expiredQuotaReading = a.expiredQuotaReading || w.expiredValue && PlanWide(w)
				}
				if has {
					a.ValueState = ValueStateRetained
					if p.LatestAttempt == AttemptResultSucceeded && a.ObservedAt != nil && p.WithinFreshness && a.FreshUntil != nil && in.Now.Before(*a.FreshUntil) {
						a.ValueState = ValueStateCurrent
					}
				}
				if !has {
					a.Windows = []Window{}
					a.FreshUntil = nil
				}
			} else {
				// Old subscription identity and values cannot follow a changed login/grant.
				a.SubscriptionRef = nil
				a.Plan = planValue(c.id, "", c.declared)
				if c.declared != "" {
					a.Plan = declaredPlanValue(c.declared, in.DeclaredPlanNames[c.declared])
				}
			}
			for i := range a.Windows {
				a.Windows[i].Current = a.ValueState == ValueStateCurrent && a.Windows[i].RemainingPercent != nil && a.Windows[i].ValidUntil != nil && in.Now.Before(*a.Windows[i].ValidUntil)
				a.Windows[i].NextChangeAt = windowNextChange(a.Windows[i], in.Now)
			}
			if !discard && !in.ConsentChanged && !in.ReadersOff && !in.PrivacyBlocked && a.SubscriptionRef != nil {
				for _, v := range in.Activities {
					if CanonicalTool(v.ToolID) != c.id || !v.BindingVerified || v.SubscriptionRef != *a.SubscriptionRef || !refPattern.MatchString(v.SessionRef) || !validActivityWindow(v.Phase, v.RecordAt, v.ExpiresAt, in.Now) {
						continue
					}
					a.Activity = append(a.Activity, AccountActivity{v.SessionRef, v.SubscriptionRef, true, v.Phase, v.RecordAt, v.ExpiresAt})
					if len(a.Activity) >= 64 {
						break
					}
				}
				sort.Slice(a.Activity, func(i, j int) bool { return a.Activity[i].SessionRef < a.Activity[j].SessionRef })
			}
			a.NextChangeAt = accountNextChange(a, in.Now)
			result = append(result, a)
		}
	}
	sort.SliceStable(result, func(i, j int) bool {
		key := func(a Account) string {
			if a.SubscriptionRef != nil {
				return "a:" + *a.SubscriptionRef
			}
			if a.AccountLocator != nil {
				return "b:" + *a.AccountLocator
			}
			return "c:" + a.Plan.ID
		}
		return key(result[i]) < key(result[j])
	})
	return result
}

func role(kind string) (Role, Text) {
	switch kind {
	case "session", "five_hour":
		return RoleSession, Text{EN: "Session", ZH: "会话"}
	case "daily":
		return RoleDaily, Text{EN: "Daily", ZH: "每日"}
	case "weekly":
		return RoleWeekly, Text{EN: "Weekly", ZH: "每周"}
	case "monthly":
		return RoleMonthly, Text{EN: "Monthly", ZH: "每月"}
	default:
		return RoleOther, Text{EN: "Other limit", ZH: "其他额度"}
	}
}

// Only reviewed public IDs cross the rows trust boundary. An unrecognized
// explicit scope becomes a sanitized unknown-scoped marker.
var scopedModels = map[string]bool{"opus": true, "sonnet": true, "fable": true, "gemini-2.5-pro": true, "gemini-2.5-flash": true, "unknown": true}

func modelScope(ids []string) (*ModelScope, bool) {
	if ids == nil {
		return nil, true
	}
	if len(ids) == 0 || len(ids) > 32 {
		return &ModelScope{Models: []string{"unknown"}}, true
	}
	result := append([]string(nil), ids...)
	sort.Strings(result)
	for i, id := range result {
		if !scopedModels[id] || i > 0 && id == result[i-1] {
			return &ModelScope{Models: []string{"unknown"}}, true
		}
	}
	return &ModelScope{Models: result}, true
}

// SanitizeModelIDs applies the same reviewed vocabulary at every output
// boundary. A non-nil unknown scope remains explicitly model-scoped.
func SanitizeModelIDs(ids []string) []string {
	scope, _ := modelScope(ids)
	if scope == nil {
		return nil
	}
	return scope.Models
}

// windowValidUntil applies the account's freshness interval to this window's
// own observation, never to a newer reading of another window.
func windowValidUntil(account Account, window Window) *time.Time {
	if account.ObservedAt == nil || account.FreshUntil == nil || window.ObservedAt == nil {
		return nil
	}
	interval := account.FreshUntil.Sub(*account.ObservedAt)
	if interval <= 0 {
		return nil
	}
	deadline := window.ObservedAt.Add(interval)
	return earlier(earlier(earlier(knownTime(account.FreshUntil), &deadline), window.ResetsAt), window.ExpiresAt)
}

func roleRank(r Role) int {
	switch r {
	case RoleSession:
		return 0
	case RoleDaily:
		return 1
	case RoleWeekly:
		return 2
	case RoleMonthly:
		return 3
	}
	return 4
}

// durationOf: an unreported duration sorts after the reported ones of its role.
func durationOf(w Window) int64 {
	if w.DurationSeconds == nil {
		return math.MaxInt64
	}
	return *w.DurationSeconds
}

// measured leaves out a window that has no value and no period: a money meter or a pool with nothing to measure
// (Grok Build's "Additional usage" with no amount used) would be an empty row and an empty strip (#2988). A period
// window stays without a value, as a provider-disabled bucket does (D726).
func measured(raw []WindowInput) []WindowInput {
	result := []WindowInput{}
	for _, v := range raw {
		if r, _ := role(v.Kind); finite(v.RemainingPercent, 0, 100) != nil || r != RoleOther && !v.OneTime {
			result = append(result, v)
		}
	}
	return result
}

// MatchesMeter binds a reading to the same limit that buildWindows projected.
// The provider's raw limit name stays private even for unnamed limits.
func (w Window) MatchesMeter(kind, limit, pool string, minutes int, observed, reset time.Time) bool {
	r, _ := role(kind)
	return !w.OneTime && w.Role == r && w.limitName == limit && w.PoolKey == poolKey(pool) &&
		w.DurationSeconds != nil && *w.DurationSeconds == int64(minutes)*60 &&
		w.ObservedAt != nil && w.ObservedAt.Equal(observed) && w.ResetsAt != nil && w.ResetsAt.Equal(reset)
}

func buildWindows(raw []WindowInput, account Account, now time.Time) []Window {
	result := []Window{}
	others, other := otherModelCount(raw), 0
	for _, v := range raw {
		scope, ok := modelScope(v.ModelIDs)
		if !ok {
			continue
		}
		r, _ := role(v.Kind)
		if v.OneTime {
			r = RoleOther // A grant has no period, whatever the kind it is stored under.
		}
		key := limitKey(v.Limit)
		mode := ResetModeUnknown
		switch v.ResetMode {
		case "fixed":
			mode = ResetModeFixed
		case "rolling":
			mode = ResetModeRolling
		}
		var duration *int64
		if v.DurationSeconds != nil && *v.DurationSeconds > 0 && *v.DurationSeconds <= 366*86400 {
			value := *v.DurationSeconds
			duration = &value
		}
		// Unknown limits never acquire a provider-supplied label, even with a familiar role.
		label := windowLabel(r, duration, key, scope, SafeScopeName(v.ScopeName))
		if isOtherModel(v, scope, key) {
			other++
			label = otherModelLabel(other, others)
		}
		durationKey := "unknown"
		if duration != nil {
			durationKey = strconv.FormatInt(*duration, 10)
		}
		var source *WindowSource
		switch v.Source {
		case WindowSourceLocalHistory, WindowSourceRuntime, WindowSourceSavedLogin, WindowSourceAPIKey, WindowSourceOther:
			value := v.Source
			source = &value
		}
		w := Window{Forecast: v.Forecast, Source: source, ModelScope: scope, ID: string(r) + ":" + durationKey + ":" + key + ":" + poolKey(v.Pool), Role: r, DurationSeconds: duration, Label: label, LimitKey: key, PoolKey: poolKey(v.Pool), ResetMode: mode, RemainingPercent: finite(v.RemainingPercent, 0, 100), ResetsAt: knownTime(v.ResetsAt), ObservedAt: observed(v.ObservedAt, now)}
		if v.OneTime {
			w.OneTime, w.ResetsAt, w.ExpiresAt = true, nil, knownTime(v.ExpiresAt)
		}
		w.limitName = v.Limit
		w.Full = v.Forecast != nil && v.Forecast.Pace == "full"
		w.ValidUntil = windowValidUntil(account, w)
		w.DisplayUntil, w.DisplayEnds = windowDisplayEnd(w.ResetsAt, earlier(knownTime(v.KeepUntil), w.ExpiresAt))
		if w.DisplayUntil != nil && !now.Before(*w.DisplayUntil) {
			// Q1: past its display deadline a value is withdrawn, never shown as the new cycle's.
			w.expiredValue = w.RemainingPercent != nil
			w.RemainingPercent = nil
		}
		if key == "mcp" && w.RemainingPercent != nil && v.MCPRemaining != nil && *v.MCPRemaining >= 0 {
			w.MCPRemaining = v.MCPRemaining
		}
		result = append(result, w)
	}
	sort.SliceStable(result, func(i, j int) bool {
		a, b := result[i], result[j]
		// Every surface lists a row's windows in this order: plan-wide windows first, each group short to
		// long (session, daily, week, month), other limits last; the window ID (never the provider's order)
		// breaks ties, so the same reading always lists the same way.
		if (a.ModelScope != nil) != (b.ModelScope != nil) {
			return a.ModelScope == nil
		}
		if ra, rb := roleRank(a.Role), roleRank(b.Role); ra != rb {
			return ra < rb
		}
		if da, db := durationOf(a), durationOf(b); da != db {
			return da < db
		}
		if a.ID != b.ID {
			return a.ID < b.ID
		}
		scopeKey := func(s *ModelScope) string {
			if s == nil {
				return ""
			}
			return strings.Join(s.Models, "\x00")
		}
		if scopeKey(a.ModelScope) != scopeKey(b.ModelScope) {
			return scopeKey(a.ModelScope) < scopeKey(b.ModelScope)
		}
		if a.limitName != b.limitName {
			return a.limitName < b.limitName
		}
		if a.ResetsAt == nil && b.ResetsAt != nil {
			return false
		}
		if a.ResetsAt != nil && b.ResetsAt == nil {
			return true
		}
		if a.ResetsAt != nil && !a.ResetsAt.Equal(*b.ResetsAt) {
			return a.ResetsAt.Before(*b.ResetsAt)
		}
		if a.ObservedAt == nil && b.ObservedAt != nil {
			return false
		}
		if a.ObservedAt != nil && b.ObservedAt == nil {
			return true
		}
		if a.ObservedAt != nil && !a.ObservedAt.Equal(*b.ObservedAt) {
			return a.ObservedAt.Before(*b.ObservedAt)
		}
		if a.RemainingPercent == nil {
			return false
		}
		if b.RemainingPercent == nil {
			return true
		}
		return *a.RemainingPercent < *b.RemainingPercent
	})
	distinctLabels(result)
	// The sort may separate windows of one ID (plan-wide and per-model), so number them by count.
	size, seen := map[string]int{}, map[string]int{}
	for _, w := range result {
		size[w.ID]++
	}
	for i := range result {
		if id := result[i].ID; size[id] > 1 {
			seen[id]++
			result[i].ID = fmt.Sprintf("%s:%d", id, seen[id])
		}
	}
	return result
}

// isoCurrency accepts only a three-letter upper-case ISO 4217 code; anything else is dropped.
func isoCurrency(code string) bool {
	if len(code) != 3 {
		return false
	}
	for _, r := range code {
		if r < 'A' || r > 'Z' {
			return false
		}
	}
	return true
}
