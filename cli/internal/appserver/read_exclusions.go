// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// The do-not-read list (ADR 0002, amended for #2672). The app names the subscriptions the user has
// hidden. RefreshScheduler holds the list for scheduled reads and snapshot login checks. The list
// lives in this process alone: it is never stored, never changes a row, and an engine that was not
// told of one reads as before. Reads of local logs and the user's own refresh of one named
// subscription are not held back.

// CapabilityReadExclusions: the engine accepts reads/exclude and initialize.doNotRead.
const CapabilityReadExclusions = "readExclusionsV1"

func validExclusions(list wire.ReadExclusions) bool {
	if list.Members == nil || len(list.Members) > wire.MaxReadExclusions {
		return false
	}
	for _, id := range list.Members {
		if id == "" || len(id) > 256 {
			return false
		}
	}
	return true
}

// Exclude replaces the list. A job that already left the queue checks it once more before it calls
// its provider (admit); a request that was sent is not withdrawn.
func (s *RefreshScheduler) Exclude(list wire.ReadExclusions) {
	s.exclude(list)
}

func (s *RefreshScheduler) exclude(list wire.ReadExclusions) (before, after map[string]bool) {
	after = make(map[string]bool, len(list.Members))
	for _, id := range list.Members {
		after[id] = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	before = s.excludedMembers()
	s.excluded.Store(&after)
	s.excludedRevision++
	return before, after
}

// ExclusionsHandler serves reads/exclude, a change of the list after the handshake.
func (s *RefreshScheduler) ExclusionsHandler() Handler {
	// Control: a lost list would let a hidden subscription be read.
	return Handler{Capability: CapabilityReadExclusions, Control: true, Handle: func(ctx context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
		list, err := params[wire.ReadExclusions](raw)
		if err != nil || !validExclusions(list) {
			return Reply{}, ProtocolError{wire.CodeInvalidParams}
		}
		before, after := s.exclude(list)
		s.readShown(ctx, before, after)
		return Reply{Stamp: stamp, Data: wire.Empty{}, Receipt: true}, nil
	}}
}

// readShown asks for the subscriptions the user has just shown again, as the user's own request:
// the provider's floor, back-off and Retry-After still apply.
func (s *RefreshScheduler) readShown(ctx context.Context, before, after map[string]bool) {
	if len(before) == 0 || s.config.Backend == nil || s.config.Paths == nil {
		return
	}
	view, err := s.config.Backend.Get(ctx)
	if err != nil {
		return
	}
	var scopes []string
	for _, scope := range view.Scopes {
		accounts, ids := scopeAccounts(view, scope)
		for i := range accounts {
			if before[ids[i]] && !after[ids[i]] {
				scopes = append(scopes, scope)
				s.prefer(scope, accounts[i])
				break
			}
		}
	}
	if len(scopes) > 0 {
		_, _, _ = s.Request(ctx, wire.RefreshRequestParams{Scopes: scopes})
	}
}

// shownAccount names the profile that the next read of a scope takes, by its locator or else its reference.
type shownAccount struct{ locator, subscription string }

// prefer remembers a shown account of a reader with separate profiles. Such a reader takes its profiles in turn, and
// after reads that left a hidden one out the turn can be another profile's.
func (s *RefreshScheduler) prefer(scope string, account rows.Account) {
	definition, ok := consent.Definition(scope)
	if !ok || !quota.MemberProfilesAreScoped(definition.Tool) {
		return
	}
	var want shownAccount
	switch {
	case account.AccountLocator != nil:
		want.locator = *account.AccountLocator
	case account.SubscriptionRef != nil:
		want.subscription = *account.SubscriptionRef
	default:
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.shown == nil {
		s.shown = map[string]shownAccount{}
	}
	s.shown[scope] = want
}

// preferred narrows paths, already without the hidden profiles, to the shown account. One that is hidden again, or no
// longer there, narrows nothing.
func (s *RefreshScheduler) preferred(paths quota.Paths, scope string) (quota.Paths, *shownAccount) {
	s.mu.Lock()
	want, ok := s.shown[scope]
	s.mu.Unlock()
	if !ok {
		return paths, nil
	}
	definition, _ := consent.Definition(scope)
	narrowed, ok := quota.NarrowMemberPaths(paths, definition.Tool, want.locator, want.subscription)
	if !ok {
		return paths, nil
	}
	return narrowed, &want
}

// served forgets the preference that a read has taken, unless a newer one replaced it.
func (s *RefreshScheduler) served(scope string, want shownAccount) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.shown[scope] == want {
		delete(s.shown, scope)
	}
}

func (s *RefreshScheduler) exclusions() (map[string]bool, uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.excludedMembers(), s.excludedRevision
}

func (s *RefreshScheduler) excludedMembers() map[string]bool {
	if p := s.excluded.Load(); p != nil {
		return *p
	}
	return nil
}

// withHiddenAccounts lets the reader stop once it knows whose login it reads. The rows cannot tell on
// a first read, after another sign-in or a new grant, and once a failed reading has aged out.
func (s *RefreshScheduler) withHiddenAccounts(ctx context.Context, paths quota.Paths) context.Context {
	return quota.WithHiddenAccounts(ctx, paths.Cache, func() map[string]bool {
		excluded, _ := s.exclusions()
		return excluded
	})
}

// HiddenMember checks the live session exclusion list for a subscription.
func (s *RefreshScheduler) HiddenMember(id string) bool {
	if s == nil {
		return false
	}
	return s.excludedMembers()[id]
}

// scopeAccounts lists the accounts that a read of scope refreshes, with the ids the app knows them
// by. A tool whose accounts all came by another route is judged by those: whose account this route
// would find is not known before it is read.
func scopeAccounts(view View, scope string) ([]rows.Account, []string) {
	definition, ok := consent.Definition(scope)
	if !ok || definition.Class == consent.Local {
		return nil, nil
	}
	for _, row := range view.Projection.Rows {
		if row.ID != definition.Tool {
			continue
		}
		all := memberIDs(row)
		var accounts []rows.Account
		var ids []string
		for i, account := range row.Accounts {
			if account.Route == rows.Route(definition.Route) {
				accounts, ids = append(accounts, account), append(ids, all[i])
			}
		}
		if len(accounts) == 0 {
			return row.Accounts, all
		}
		return accounts, ids
	}
	return nil, nil
}

// memberIDs follows the identity rule of the Deck and Settings: the verified reference, else row and
// route. Several unverified accounts of one route have no lasting id, so the app cannot hide one
// ("" here).
func memberIDs(row rows.Row) []string {
	unverified := map[rows.Route]int{}
	for _, account := range row.Accounts {
		if account.SubscriptionRef == nil {
			unverified[account.Route]++
		}
	}
	ids := make([]string, len(row.Accounts))
	for i, account := range row.Accounts {
		if account.SubscriptionRef != nil {
			ids[i] = *account.SubscriptionRef
		} else if unverified[account.Route] == 1 {
			ids[i] = row.ID + "#" + string(account.Route)
		}
	}
	return ids
}

// withheld reports that every account a read of scope would refresh is on the list. A tool with one
// login is then not read at all, so a login that changed meanwhile is found when it is shown again.
func withheld(view View, scope string, excluded map[string]bool) bool {
	if len(excluded) == 0 {
		return false
	}
	_, ids := scopeAccounts(view, scope)
	return len(ids) > 0 && !slices.ContainsFunc(ids, func(id string) bool { return !excluded[id] })
}

// readable is the one answer to whether anything of scope may be read. The queue and the job must
// agree on it: a job that is queued and dropped again would be planned again at once.
func readable(paths quota.Paths, view View, scope string, excluded map[string]bool) bool {
	_, ok := withoutExcluded(paths, view, scope, excluded)
	return ok
}

// withoutExcluded narrows paths to what may be read for scope: a reader with separate profiles skips
// only the hidden ones. False means nothing is left to read.
func withoutExcluded(paths quota.Paths, view View, scope string, excluded map[string]bool) (quota.Paths, bool) {
	if len(excluded) == 0 {
		return paths, true
	}
	if withheld(view, scope, excluded) {
		return paths, false
	}
	definition, _ := consent.Definition(scope)
	if !quota.MemberProfilesAreScoped(definition.Tool) {
		return paths, true
	}
	hidden := map[string]bool{}
	accounts, ids := scopeAccounts(view, scope)
	for i, account := range accounts {
		if !excluded[ids[i]] {
			continue
		}
		for _, ref := range []*string{account.AccountLocator, account.SubscriptionRef} {
			if ref != nil {
				hidden[*ref] = true
			}
		}
	}
	// A profile shared with a shown account stays readable.
	for i, account := range accounts {
		if excluded[ids[i]] {
			continue
		}
		for _, ref := range []*string{account.AccountLocator, account.SubscriptionRef} {
			if ref != nil {
				delete(hidden, *ref)
			}
		}
	}
	if len(hidden) == 0 {
		return paths, true
	}
	return quota.WithoutMemberPaths(paths, definition.Tool, func(ref string) bool { return hidden[ref] })
}
