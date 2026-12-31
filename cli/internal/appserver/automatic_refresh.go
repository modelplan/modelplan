// SPDX-License-Identifier: MIT
package appserver

import (
	"os"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// StartAutomatic begins on the first initialized client session. The native
// client's lifecycle stops the server on sleep and starts a new session on wake;
// the handshake then says how long ago the wake was (Signal).
func (s *RefreshScheduler) StartAutomatic() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.autoStarted || s.ctx.Err() != nil {
		return
	}
	s.autoStarted = true
	go func() {
		defer close(s.observeDone)
		s.observeLoop()
	}()
	s.signal()
}

// automaticPass plans the due sources together. The dispatch worker owns its
// next wake, alongside manual work and deferred reader deadlines. Log
// observation stays independent so a slow account read cannot block it.
func (s *RefreshScheduler) automaticPass(first bool, previous *Stamp) time.Time {
	now := s.now()
	next := now.Add(time.Minute)
	if s.endQuiet(now) && s.config.Changed != nil {
		s.config.Changed()
	}
	s.mu.Lock()
	if s.quietUntil.After(now) && s.quietUntil.Before(next) {
		next = s.quietUntil
	}
	s.mu.Unlock()
	admission, ticket := s.capture()
	stamp := stampOfFence(admission.Fence())
	state, mode := admission.State(), admission.Mode()
	paths := s.paths(admission, ticket)
	scopes := refreshScopes(state, mode, func(tool string) string {
		if tool == toolid.OpenCodeGo && !s.maySelectOpenCodeGo(paths, stamp, now) {
			return ""
		}
		return quota.SelectedRefreshScope(paths, tool)
	})
	if stamp != *previous {
		s.mu.Lock()
		if !s.resetPacing(stamp) {
			s.mu.Unlock()
			return next
		}
		for key, job := range s.scheduled {
			if job.stamp != stamp {
				delete(s.scheduled, key)
				delete(s.pending, key)
			}
		}
		s.mu.Unlock()
		*previous = stamp
		s.forgetFailures(paths.Cache, scopes, stamp)
	}
	runtimeGranted := false
	for i, scope := range scopes {
		if scope == consent.ScopeCodexRuntimeUsage {
			if quota.CodexAccountOff() {
				scopes = append(scopes[:i], scopes[i+1:]...)
			} else {
				runtimeGranted = true
			}
			break
		}
	}
	if !s.config.Offline && !s.config.ReadOnly && state.AllowsScope(consent.ScopeCodexLocalHistory, mode) &&
		(!runtimeGranted || !quota.CodexRuntimeAvailable(paths.Cache, admission, now)) {
		scopes = append(scopes, consent.ScopeCodexLocalHistory)
	}
	scopes = append(scopes, historyRefreshScopes(admission)...)
	if s.config.Offline || s.config.ReadOnly || s.config.Run == nil {
		if first {
			reason := refreshReadOnly
			if s.config.Offline {
				reason = refreshOffline
			}
			for _, scope := range scopes {
				s.decisions.add(now, scope, refreshNotAttempted, reason)
			}
		}
		return next
	}
	due := make([]string, 0, len(scopes))
	for _, scope := range scopes {
		key := refreshSource(scope)
		s.mu.Lock()
		until := s.autoNext[key]
		_, pending := s.pending[key]
		hold, lostAt := s.automaticHold(scope, now), s.networkLostAt
		s.mu.Unlock()
		if pending {
			s.replanQueued(admission, ticket, scope, key, now)
			continue
		}
		if until.After(now) && !s.waitEnded(admission, ticket, scope, key, now) {
			if until.Before(next) {
				next = until
			}
			continue
		}
		if hold.After(now) {
			if hold.Before(next) {
				next = hold
			}
			if !lostAt.IsZero() && now.Sub(lostAt) >= networkDebounce {
				s.decisions.add(now, scope, refreshNotAttempted, refreshOffline)
			}
			continue
		}
		due = append(due, scope)
	}
	if len(due) == 0 {
		return next
	}
	s.mu.Lock()
	woke := s.woke
	s.woke = false
	s.mu.Unlock()
	results, _, err := s.request(s.ctx, wire.RefreshRequestParams{Scopes: due}, true)
	for i, scope := range due {
		outcome, reason := refreshNotAttempted, refreshUnavailable
		if err == nil {
			if results[i].DisabledReason == nil {
				outcome, reason = refreshDeferred, refreshDue
				if first {
					reason = refreshStartup
				}
				if woke {
					reason = refreshWake
				}
			} else if *results[i].DisabledReason == wire.RefreshCooldown || *results[i].DisabledReason == wire.RefreshBudgetUnknown {
				outcome, reason = refreshDeferred, refreshBudget
			} else if *results[i].DisabledReason == wire.RefreshWithheld {
				reason = refreshWithheld
			}
		}
		s.decisions.add(now, scope, outcome, reason)
	}
	return next
}

// Both OpenCode Go grants address the same account. Choosing between them can
// open its store, so check the projected member before asking the adapter.
func (s *RefreshScheduler) maySelectOpenCodeGo(paths quota.Paths, stamp Stamp, now time.Time) bool {
	excluded, _ := s.exclusions()
	if len(excluded) == 0 {
		return true
	}
	if s.config.Backend == nil {
		return false
	}
	view, err := s.config.Backend.Get(s.ctx)
	if err != nil || view.Stamp != stamp {
		return false
	}
	// The list can change while the backend builds the view.
	excluded, _ = s.exclusions()
	const key = consent.ScopeOpenCodeGoAccountUsageAPIKey
	if readable(paths, view, key, excluded) {
		return true
	}
	// Neither route was selected. Record the hold for both granted scopes.
	s.decisions.add(now, key, refreshNotAttempted, refreshWithheld)
	s.decisions.add(now, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, refreshNotAttempted, refreshWithheld)
	return false
}

// historyPass schedules the allowed history reads alone (ReadGrantedHistory).
func (s *RefreshScheduler) historyPass() {
	if s.config.Offline || s.config.ReadOnly || s.config.Run == nil {
		return
	}
	admission, _ := s.capture()
	if scopes := historyRefreshScopes(admission); len(scopes) > 0 {
		// A request that fails is made again by the next automatic pass.
		_, _, _ = s.request(s.ctx, wire.RefreshRequestParams{Scopes: scopes}, true)
	}
}

// historyRefreshScopes lists the allowed local-history scopes that have a usage reader and a store on
// this Mac. Each is planned like any other source; without them a granted history waited for a read
// that nothing in the engine started (#3191). The store check reads file metadata only, and only for
// an allowed scope.
func historyRefreshScopes(admission consent.Admission) []string {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	state, mode := admission.State(), admission.Mode()
	var scopes []string
	for _, tool := range localusage.HistoryProviders() {
		scope := state.ScopeFor(tool, consent.Local)
		if scope == "" || !state.AllowsScope(scope, mode) {
			continue
		}
		if root, _ := localusage.ProductionHistoryAccessWithAdmission(home, tool, false, admission); localusage.HistoryToolRootLive(tool, root) {
			scopes = append(scopes, scope)
		}
	}
	return scopes
}

func refreshSource(scope string) string {
	definition, _ := consent.Definition(scope)
	if definition.Class == consent.Local {
		return scope
	}
	return definition.Tool
}

// waitEnded: the reader's state says that a signal ended the failure this source is paced for
// (#3219: a returned network, a new sign-in or key), so the pass asks for the read again.
func (s *RefreshScheduler) waitEnded(admission consent.Admission, ticket logindex.Ticket, scope, key string, now time.Time) bool {
	s.mu.Lock()
	backoff := s.autoReason[key] == wire.MemberRefreshBackoff
	s.mu.Unlock()
	if definition, _ := consent.Definition(scope); !backoff || definition.Class == consent.Local {
		return false
	}
	plan, err := s.plan(s.paths(admission, ticket), scope, now)
	return err == nil && plan.Early
}

func unifiedReader(source string) bool {
	switch source {
	case "zai", "codex", "claude", "antigravity", "kiro", "copilot":
		return true
	}
	return false
}
