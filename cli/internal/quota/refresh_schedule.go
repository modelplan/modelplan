// SPDX-License-Identifier: MIT AND Apache-2.0
package quota

import (
	"context"
	"errors"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// ScopeRefreshPlan projects the existing permission and budget gates. It never
// reserves a read, opens a credential, launches a provider or allocates identity.
// Execution must still pass through the existing locked refresh entry point.
type ScopeRefreshPlan struct {
	Provider      string
	At            time.Time
	ManualAt      *time.Time
	Admitted      bool
	BudgetKnown   bool
	PolicyPending bool
	// Early: a new sign-in or grant ended this reader's failure back-off (G3-103), so a
	// scheduler pace left over from that failure no longer applies.
	Early bool
	// KeychainTemporary: this reader's newest result was a temporary Keychain failure.
	KeychainTemporary bool
	// Paused: the tool was never read and its automatic reading is paused (#3001).
	Paused bool
}

// Deadline returns the earliest planned dispatch for this trigger. The locked
// reader rechecks it before a request.
func (p ScopeRefreshPlan) Deadline(manual bool) time.Time {
	if manual && p.ManualAt != nil {
		return *p.ManualAt
	}
	return p.At
}

func PlanScopeRefresh(p Paths, scope string, now time.Time) (ScopeRefreshPlan, error) {
	plan, err := planScopeRefresh(p, scope, now)
	definition, known := consent.Definition(scope)
	if known && plan.Admitted && definition.Class != consent.Local && FirstReadPaused(p, definition.Tool) {
		plan.Paused = !signedInAgain(p, definition.Tool) && !zaiTakeoverDue(p, definition.Tool)
	}
	return plan, err
}

// signedInAgain: Codex, or a managed reader, saw a new sign-in or grant since its last failure.
func signedInAgain(p Paths, tool string) bool {
	if tool == toolid.Codex {
		return codexSignedInAgain(p.Cache, CodexHome())
	}
	grant, ok := p.ReaderAccessGrant(tool)
	if !ok || !grant.SavedLogin || nativeReaders[tool] == nil || nativeReaders[tool].Managed == nil {
		return false
	}
	state, err := loadReaderState(p.Cache, tool)
	if err != nil {
		return false
	}
	_, again := state.earlyAt(p, tool, grant)
	return again || state.signedInSince(p, tool, grant)
}

func planScopeRefresh(p Paths, scope string, now time.Time) (ScopeRefreshPlan, error) {
	definition, known := consent.Definition(scope)
	plan := ScopeRefreshPlan{Provider: definition.Tool, At: now.UTC(), BudgetKnown: true}
	if !known {
		return plan, nil
	}
	if id, pending := PolicyPending(definition.Tool); pending && id == scope {
		plan.PolicyPending = true
		return plan, nil
	}
	admission := admissionFor(p)
	if !admission.State().AllowsScope(scope, admission.Mode()) {
		return plan, nil
	}
	if !zaiScopeMatches(p, scope) {
		return plan, nil
	}
	switch definition.Class {
	case consent.Local:
		if definition.Tool == "codex" {
			plan.Admitted = p.CodexHome != ""
			return plan, nil
		}
		home, _ := os.UserHomeDir()
		root, access := localusage.ProductionHistoryAccessWithAdmission(home, definition.Tool, false, admission)
		plan.Admitted = root != "" && access.Allowed && !access.Denied && access.Privacy != consent.Off
		if plan.Admitted {
			reading := localusage.ReadHistoryCache(p.Cache, definition.Tool, access, now)
			plan.At = laterRefreshTime(now, reading.NextAttemptAt)
			if reading.OwnWait {
				// The engine's own read does not take the place of one that is asked for (#3191).
				manual := now.UTC()
				plan.ManualAt = &manual
			}
		}
		return plan, nil
	case consent.Runtime:
		if definition.Tool == "codex" {
			plan.Admitted = !CodexAccountOff() && p.Cache != ""
			next, err := codexRefreshNextFor(p.Cache, false)
			if err != nil {
				plan.BudgetKnown = false
				return plan, nil
			}
			plan.At = laterRefreshTime(now, next)
			manual, err := codexRefreshNextFor(p.Cache, true)
			if err != nil {
				plan.BudgetKnown = false
				return plan, nil
			}
			manual = laterRefreshTime(now, manual)
			plan.ManualAt = &manual
			return plan, nil
		}
	case consent.Credential, consent.ExplicitKey:
	default:
		return plan, nil
	}
	if nativeOff() {
		return plan, nil
	}
	reader := nativeReaders[definition.Tool]
	if reader == nil {
		return plan, nil
	}
	if definition.Class == consent.Credential && reader.Managed != nil {
		_, plan.Admitted = readerAllowed(p, definition.Tool)
	} else {
		selections, err := SelectionsWithAdmission(p, admission)
		if err != nil {
			return plan, err
		}
		for _, selection := range selections {
			if selection.Provider == definition.Tool && selection.Backend == BackendNative && selection.Blocked == "" {
				plan.Admitted = true
			}
		}
	}
	if !plan.Admitted {
		return plan, nil
	}
	switch provider := definition.Tool; provider {
	case "zai", "kiro", "copilot", "antigravity":
		var previous codexbarEntry
		if capture := loadNative(p.Cache); capture != nil {
			for _, entry := range capture.Providers {
				if entry.Provider == provider {
					previous = entry
					break
				}
			}
		}
		var auto, manual time.Time
		var err error
		if provider == "zai" {
			auto, manual, err = zaiRefreshDeadlines(p, previous)
		} else {
			auto, manual, err = runtimeRefreshDeadlines(p, provider, previous)
		}
		plan.BudgetKnown = err == nil
		plan.At = laterRefreshTime(now, auto)
		manual = laterRefreshTime(now, manual)
		plan.ManualAt = &manual
		return plan, nil
	}
	next := time.Time{}
	early := false
	if reader.Managed != nil {
		if grant, ok := p.ReaderAccessGrant(definition.Tool); ok && grant.SavedLogin {
			state, err := loadReaderState(p.Cache, definition.Tool)
			if err != nil {
				plan.BudgetKnown = false
				return plan, nil
			}
			next = state.deadline(p, now)
			plan.KeychainTemporary = state.keychainTemporary()
			if at, ok := state.manualRetryAt(p.Cache, definition.Tool); ok {
				// A shared budget (Kimi) holds an explicit refresh too.
				if gated, known := readerGatesNext(p.Cache, definition.Tool, laterRefreshTime(now, at), false); known {
					plan.ManualAt = &gated
				}
			}
			// G3-103 (#911): a new sign-in or grant ends a failure back-off. The desktop plans the
			// read at the five-minute floor, any provider Retry-After and the reader-attempt gate,
			// behind the shared gates, as the locked read admits it (macrev2-942-1).
			if earlyAt, ok := state.earlyAt(p, definition.Tool, grant); ok && next.After(earlyAt) {
				early = true
				plan.Early = true
				next = earlyAt
			}
		}
	}
	var budgetKnown bool
	next, budgetKnown = readerGatesNext(p.Cache, definition.Tool, next, !early)
	if !budgetKnown {
		plan.BudgetKnown = false
		return plan, nil
	}
	if capture := loadNative(p.Cache); capture != nil && !early {
		for _, entry := range capture.Providers {
			if entry.Provider == definition.Tool {
				legacy, err := legacyNativeNext(p.Cache, definition.Tool, entry)
				if err != nil {
					plan.BudgetKnown = false
					return plan, nil
				}
				next = laterRefreshTime(next, legacy)
			}
		}
	}
	plan.At = laterRefreshTime(now, next)
	if p.Cache == "" {
		return plan, errors.New("reader budget unavailable")
	}
	return plan, nil
}
func laterRefreshTime(a, b time.Time) time.Time {
	if b.After(a) {
		return b.UTC()
	}
	return a.UTC()
}

// zaiRefreshDeadlines joins the native and typed legacy clocks before applying
// the shared dispatch policy. Typed state belongs only to the configured route.
func zaiRefreshDeadlines(p Paths, previous codexbarEntry) (auto, manual time.Time, err error) {
	budget, err := readReaderAttempt(p.Cache, "zai")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	local, err := legacyNativeNext(p.Cache, "zai", previous)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	last, code := previous.ObservedAt, previous.ErrorCode
	if previous.Withheld {
		last = time.Time{}
	}
	if legacyConfigRoute(p, "zai") && !pastedGLMKeyRoute(p) {
		state := loadZaiConfigState(p.Cache)
		local = laterRefreshTime(local, state.NextAt)
		last, code = state.AttemptAt, state.ErrorCode
		if at, moved := zcodeGenerationRetryAt(p); moved {
			local = at
		}
	}
	if at, ok := zaiPassedKeyRetryAt(p, budget); ok {
		local = at
	}
	return budget.deadline(local, last, code, false), budget.deadline(local, last, code, true), nil
}

// runtimeRefreshDeadlines combines the outer reservation and typed runtime
// deadline. A manual retry can replace only its own completed local failure.
// Old reservations without an attempt timestamp still carry their full hold.
func runtimeRefreshDeadlines(p Paths, provider string, previous codexbarEntry) (auto, manual time.Time, err error) {
	auto, err = legacyNativeNext(p.Cache, provider, previous)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	var typedAttempt time.Time
	switch provider {
	case "copilot":
		s := loadCopilotState(p.Cache)
		auto = laterRefreshTime(auto, s.NextAt)
		typedAttempt = s.AttemptAt
	case "antigravity":
		if antigravityRetryDue(p) {
			return time.Time{}, time.Time{}, nil
		}
		s := loadAntigravityState(p.Cache)
		auto = laterRefreshTime(auto, s.NextAt)
		typedAttempt = s.AttemptAt
	}
	budget, err := readReaderAttempt(p.Cache, provider)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	manual = auto
	// A paused tool is asked only by the user, at the same five-minute floor (#3001).
	if budget.AttemptAt != nil && (firstReadPaused(p.Cache, provider) || budget.LocalFailure &&
		(provider == "kiro" || budget.AttemptAt.Equal(typedAttempt))) {
		manual = minDeadline(auto, budget.AttemptAt.Add(5*time.Minute))
	}
	if budget.ServerUntil != nil {
		auto = laterRefreshTime(auto, *budget.ServerUntil)
		manual = laterRefreshTime(manual, *budget.ServerUntil)
	}
	return auto, manual, nil
}

func runtimeRetryDeadline(next, last time.Time, code string) time.Time {
	if !last.IsZero() && localReaderFailure(code) {
		return minDeadline(next, last.Add(5*time.Minute))
	}
	return next
}

func minDeadline(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}

// Only identified transport, local-data or parsing failures admit the
// exception. Authentication failures, upstream holds and unknown outcomes
// continue to use the provider's deadline.
func localReaderFailure(code string) bool {
	switch code {
	case "file_missing", "file_unreadable", "file_linked", "parse_error", "schema_changed", "runtime_missing", "network", "timeout":
		return true
	}
	return false
}

// When a saved-login reader reads again (#3166). The interval is Pulse's, from
// three signals (rhythmInterval below): a local agent wrote a record, a read found a number moved, the
// user looked. A wake
// or a reset that has passed since the last read makes the next one due at the five-minute floor.
// The floor, Retry-After and the failure back-off are not the rhythm's to shorten.

// RefreshSavedLogins asks the saved-login readers alone, for a refresh the user asked for: each
// still waits for its five-minute floor and any Retry-After, and reads under its own consent.
func RefreshSavedLogins(ctx context.Context, p Paths, now time.Time) error {
	var ids []string
	for id, n := range nativeReaders {
		if n.Managed != nil {
			ids = append(ids, id)
		}
	}
	return RefreshNativeProviders(WithManualRefresh(ctx), p, now, ids)
}

// storedDeadline is this state's recorded next attempt, zero when the read that recorded it gave
// its reservation back (readinglease.go). The reader-attempt file is a separate gate.
func (s *readerState) storedDeadline(cache string) time.Time {
	if readingReleased(cache, s.Provider, s.AttemptedAt) {
		return time.Time{}
	}
	return s.NextAttemptAt
}

// deadline is when this reader's next automatic read is due, as seen at now: after a read that
// succeeded the rhythm, and never before the recorded deadline; otherwise the recorded one.
func (s *readerState) deadline(p Paths, now time.Time) time.Time {
	stored := s.storedDeadline(p.Cache)
	if stored.IsZero() || s.Failures > 0 || s.KeychainRetries > 0 || !s.succeeded() {
		return stored
	}
	next := s.AttemptedAt.Add(readerFloor)
	if !p.WokeAt.After(s.AttemptedAt) && !s.resetPassed(now) {
		next = s.AttemptedAt.Add(rhythmInterval(rhythmSignals{
			lastAgentActivity: lastAgentActivity(p.Cache, now),
			lastChange:        lastReadingChange(p.Cache),
			lastLooked:        p.LookedAt,
		}, now))
	}
	return laterRefreshTime(next, stored)
}

// succeeded: the newest attempt published a reading. One that did not finish keeps the floor.
func (s *readerState) succeeded() bool {
	return slices.ContainsFunc(s.Entries, func(e readerEntry) bool {
		return e.Status == "ok" && e.AttemptedAt.Equal(s.AttemptedAt)
	})
}

// resetPassed: a window of the stored reading has reset since that reading was taken.
func (s *readerState) resetPassed(now time.Time) bool {
	return slices.ContainsFunc(s.Entries, func(e readerEntry) bool {
		return e.Account != nil && slices.ContainsFunc(e.Account.Windows, func(w Window) bool {
			return w.ResetsAt != nil && w.ResetsAt.After(s.AttemptedAt) && !w.ResetsAt.After(now)
		})
	})
}

// lastReadingChange is the newest moved number of any saved-login reader: as in Pulse, one signal
// for all of them.
func lastReadingChange(cache string) time.Time {
	var newest time.Time
	for provider, n := range nativeReaders {
		if n.Managed == nil {
			continue
		}
		if s, err := loadReaderState(cache, provider); err == nil && s.ChangedAt.After(newest) {
			newest = s.ChangedAt
		}
	}
	return newest
}

// lastAgentActivity is the newest record of a local agent session, from this engine's own
// observation of the session logs (speed.ObserveLive, under the local-history grant). It is a time
// only; no log is opened here. The ledger is decoded again only when its file changed, for every
// plan of every reader asks.
func lastAgentActivity(cache string, now time.Time) time.Time {
	info, err := os.Stat(speed.PerfPath(cache))
	if err != nil {
		return time.Time{}
	}
	activityMemo.Lock()
	defer activityMemo.Unlock()
	m := &activityMemo.last
	if m.cache != cache || !m.modified.Equal(info.ModTime()) || m.size != info.Size() {
		ledger, ok := speed.LoadPerf(cache)
		*m = activityRead{cache: cache, modified: info.ModTime(), size: info.Size()}
		if ok {
			for _, r := range ledger.Live {
				if r.LastAt.After(m.newest) {
					m.newest = r.LastAt
				}
			}
		}
	}
	if m.newest.After(now) {
		return time.Time{}
	}
	return m.newest
}

type activityRead struct {
	cache            string
	modified, newest time.Time
	size             int64
}

var activityMemo struct {
	sync.Mutex
	last activityRead
}

// The read rhythm below, from rhythmSignals to rhythmInterval, is ported from Pulse
// (github.com/qunqin24/Pulse) at 7e248229, Sources/Pulse/Usage/AdaptiveRefresh.swift, function
// interval(for:isWatched:now:); the file is the same at e02c7e6, which #3166 cites.
// Copyright (c) 2026 qunqin24. Licensed under the Apache License, Version 2.0.
// Modified by ModelPlan (#3166): Swift to Go; the five-minute reader floor replaces Pulse's two
// minutes; the unwatched and constrained or hidden-panel caps are left out, for the five readers that
// use this are all watched in Pulse and no such signal reaches the engine.

// readerFloor is the shortest time between two reads of one provider.
const readerFloor = 5 * time.Minute

// rhythmSignals are the reasons to ask soon; a zero time is a signal that was never seen.
type rhythmSignals struct {
	lastAgentActivity, lastChange, lastLooked time.Time
}

// rhythmInterval is how long to wait after a read before the next automatic one. Every signal is a
// reason to wait less than the ceiling; with none, the reader waits the ceiling.
func rhythmInterval(s rhythmSignals, now time.Time) time.Duration {
	quiet := time.Duration(-1)
	for _, at := range []time.Time{s.lastAgentActivity, s.lastChange, s.lastLooked} {
		if age := now.Sub(at); !at.IsZero() && age >= 0 && (quiet < 0 || age < quiet) {
			quiet = age
		}
	}
	wait := 30 * time.Minute
	switch {
	case quiet < 0:
	case quiet < 5*time.Minute:
		wait = 2 * time.Minute
	case quiet < time.Hour:
		wait = 5 * time.Minute
	case quiet < 4*time.Hour:
		wait = 15 * time.Minute
	}
	return max(wait, readerFloor)
}
