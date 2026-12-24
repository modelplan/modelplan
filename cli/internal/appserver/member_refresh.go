// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"regexp"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

var memberReference = regexp.MustCompile(`^[a-f0-9]{16}$`)

func liveMemberScope(tool string, route rows.Route, state consent.State, mode string, allowed []string) string {
	for _, scope := range liveRefreshScopes(state, mode) {
		definition, ok := consent.Definition(scope)
		if !ok || definition.Tool != tool || rows.Route(definition.Route) != route {
			continue
		}
		for _, active := range allowed {
			if active == scope {
				return scope
			}
		}
	}
	return ""
}

// onlyLiveScope is the granted live quota scope behind a placeholder, which has no route of its own (D942).
// With more than one the placeholder does not say which to read, so none is chosen.
func onlyLiveScope(tool string, state consent.State, mode string, allowed []string) string {
	found := ""
	for _, scope := range liveRefreshScopes(state, mode) {
		definition, ok := consent.Definition(scope)
		if !ok || definition.Tool != tool || definition.Class == consent.Local || definition.Requires != "" || !slices.Contains(allowed, scope) {
			continue
		}
		if found != "" {
			return ""
		}
		found = scope
	}
	return found
}

func deferredMember(reason wire.MemberRefreshReason, at *time.Time) wire.MemberRefreshResult {
	return wire.MemberRefreshResult{Outcome: wire.MemberRefreshDeferred, Reason: &reason, NotBefore: at}
}

// RequestMember admits exactly one account and resolves its reviewed live route
// under the same epoch, provider lock and budget as ordinary refresh requests.
func (s *RefreshScheduler) RequestMember(ctx context.Context, member wire.RefreshMember) (wire.MemberRefreshResult, Stamp, error) {
	if ctx.Err() != nil {
		return wire.MemberRefreshResult{}, Stamp{}, ctx.Err()
	}
	if member.RowID == "" || member.Route == "" ||
		(member.SubscriptionRef != "" && !memberReference.MatchString(member.SubscriptionRef)) ||
		(member.AccountLocator != "" && !memberReference.MatchString(member.AccountLocator)) {
		return wire.MemberRefreshResult{}, Stamp{}, ProtocolError{wire.CodeInvalidParams}
	}
	if s.config.Backend == nil || s.config.Paths == nil {
		return wire.MemberRefreshResult{}, Stamp{}, ProtocolError{wire.CodeInternal}
	}
	view, err := s.config.Backend.Get(ctx)
	if err != nil {
		return wire.MemberRefreshResult{}, Stamp{}, err
	}
	admission, ticket := s.capture()
	stamp := stampOfFence(admission.Fence())
	if stamp != view.Stamp {
		return wire.MemberRefreshResult{}, Stamp{}, ProtocolError{wire.CodeConsentChanged}
	}
	refused := deferredMember(wire.MemberRefreshNotGranted, nil)
	paths, scope := resolveMemberRefresh(s.paths(admission, ticket), view, member, admission)
	if scope == "" {
		return refused, stamp, nil
	}
	if s.config.Offline {
		return deferredMember(wire.MemberRefreshOffline, nil), stamp, nil
	}
	if s.config.ReadOnly || s.config.Run == nil {
		return deferredMember(wire.MemberRefreshBudget, nil), stamp, nil
	}
	definition, _ := consent.Definition(scope)
	now := s.now()
	plan, err := s.plan(paths, scope, now)
	if err != nil || !plan.BudgetKnown {
		return deferredMember(wire.MemberRefreshBudget, nil), stamp, nil
	}
	if !plan.Admitted || plan.PolicyPending {
		return refused, stamp, nil
	}
	key := definition.Tool
	s.mu.Lock()
	if !s.resetPacing(stamp) {
		s.mu.Unlock()
		return wire.MemberRefreshResult{}, stamp, ProtocolError{wire.CodeConsentChanged}
	}
	s.userActed(key, stamp)
	started := false
	defer func() {
		s.mu.Unlock()
		if started && s.config.Changed != nil {
			s.config.Changed()
		}
	}()
	if until, busy := s.pending[key]; busy &&
		!(unifiedReader(key) && s.deferredAutomatic(scope, key, now)) && !s.heldAutomatic(scope, key, now) {
		if until.After(now) {
			at := until.UTC()
			return deferredMember(wire.MemberRefreshBudget, &at), stamp, nil
		} else {
			return deferredMember(wire.MemberRefreshBudget, nil), stamp, nil
		}
	}
	at, reason := s.pacingDeadlineForPlan(key, true, plan)
	if providerAt := plan.Deadline(true); providerAt.After(at) {
		at = providerAt
		if at.After(now) {
			reason = wire.MemberRefreshReason(quota.MemberBudgetReason(paths, scope, at))
		}
	}
	if at.After(now) {
		at = at.UTC()
		if reason == "" {
			reason = wire.MemberRefreshBudget
		}
		return deferredMember(reason, &at), stamp, nil
	}
	if len(s.pending) >= len(consent.Definitions()) || len(s.scheduled) >= len(consent.Definitions()) {
		return deferredMember(wire.MemberRefreshBudget, nil), stamp, nil
	}
	copy := member
	s.pending[key] = now.Add(5 * time.Minute)
	s.scheduled[key] = refreshJob{scope: scope, key: key, stamp: stamp, at: now, member: &copy}
	s.signal()
	started = true
	return wire.MemberRefreshResult{Outcome: wire.MemberRefreshStarted}, stamp, nil
}

func resolveMemberRefresh(paths quota.Paths, view View, member wire.RefreshMember, admission consent.Admission) (quota.Paths, string) {
	if member.RowID == "zai" && member.Route == rows.RouteUnknown {
		// The established ZCode card can keep its slot while its quota route
		// is unresolved. Retry the selected provider through its live scope.
		for _, row := range view.Projection.Rows {
			if row.ID != member.RowID || len(row.Accounts) != 1 {
				continue
			}
			a := row.Accounts[0]
			if a.Route == member.Route && a.ValueState == rows.ValueStateNone && len(a.Windows) == 0 &&
				memberRefMatches(a.SubscriptionRef, member.SubscriptionRef) && memberRefMatches(a.AccountLocator, member.AccountLocator) {
				scope := quota.SelectedZaiAccountScope(paths)
				d, _ := consent.Definition(scope)
				return paths, liveMemberScope(member.RowID, rows.Route(d.Route), admission.State(), admission.Mode(), view.Scopes)
			}
		}
		return paths, ""
	}
	if member.AccountLocator == "" && member.SubscriptionRef == "" {
		return paths, ""
	}
	matches, routeMembers := matchingMemberCount(view, member)
	scope := liveMemberScope(member.RowID, member.Route, admission.State(), admission.Mode(), view.Scopes)
	if member.Route == rows.RouteUnknown {
		scope = onlyLiveScope(member.RowID, admission.State(), admission.Mode(), view.Scopes)
	}
	d, ok := consent.Definition(scope)
	if !ok || matches != 1 || (!quota.MemberProfilesAreScoped(d.Tool) && routeMembers != 1) {
		return paths, ""
	}
	narrowed, ok := quota.NarrowMemberPaths(paths, d.Tool, member.AccountLocator, member.SubscriptionRef)
	if !ok {
		return paths, ""
	}
	return narrowed, scope
}

func memberRefMatches(ref *string, requested string) bool {
	if ref == nil {
		return requested == ""
	}
	return *ref == requested
}

// matchingMemberCount never treats a nil or positional identity as a member.
func matchingMemberCount(view View, member wire.RefreshMember) (matches, routeMembers int) {
	for _, row := range view.Projection.Rows {
		if row.ID != member.RowID {
			continue
		}
		for _, account := range row.Accounts {
			if account.Route != member.Route {
				continue
			}
			routeMembers++
			if member.AccountLocator != "" && (account.AccountLocator == nil || *account.AccountLocator != member.AccountLocator) {
				continue
			}
			if member.SubscriptionRef != "" && (account.SubscriptionRef == nil || *account.SubscriptionRef != member.SubscriptionRef) {
				continue
			}
			matches++
		}
	}
	return matches, routeMembers
}
