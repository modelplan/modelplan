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
	// Early: a new sign-in or grant (G3-103) or a returned network (#3219) ended this reader's wait,
	// so a scheduler pace left over from that failure no longer applies.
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
		plan.Paused = !firstReadPauseEnded(p, definition.Tool) && !zaiTakeoverDue(p, definition.Tool)
	}
	return plan, err
}

// firstReadPauseEnded checks the signals that can lift the first-read pause.
func firstReadPauseEnded(p Paths, tool string) bool {
	if tool == zaiVendor {
		_, moved := zcodeGenerationRetryAt(p)
		return moved || zcodeRepeatedSignIn(p)
	}
	if tool == toolid.Codex {
		return codexSignedInAgain(p.Cache, CodexHome())
	}
	grant, ok := p.ReaderAccessGrant(tool)
	if !ok || !grant.SavedLogin || nativeFor(tool) == nil || nativeFor(tool).Managed == nil {
		return false
	}
	state, err := loadReaderState(p.Cache, tool)
	if err != nil {
		return false
	}
	return state.pauseEnded(p, tool, grant)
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
	grants, mode := admission.State(), admission.Mode()
	if !grants.AllowsScope(scope, mode) {
		return plan, nil
	}
	if !zaiScopeMatches(p, scope) {
		return plan, nil
	}
	// Refresh-all includes both grants. Only the selected route may reserve
	// the shared slot, even if the credential changed since scheduling.
	if (definition.Tool == toolid.OpenCodeGo || definition.Tool == toolid.Kimi) && definition.Class != consent.Local &&
		!adapterAllowsScopeRefresh(p, definition.Tool, scope, grants, mode) {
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
			d, err := codexRefreshDeadlines(p)
			if err != nil {
				plan.BudgetKnown = false
				return plan, nil
			}
			plan.At, plan.Early = laterRefreshTime(now, d.auto), d.early
			manual := laterRefreshTime(now, d.manual)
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
	reader := nativeFor(definition.Tool)
	if reader == nil {
		return plan, nil
	}
	if definition.Class == consent.Credential && reader.Managed != nil {
		_, plan.Admitted = readerAllowed(p, definition.Tool)
	} else {
		selections, err := selectionsForProvider(p, admission, definition.Tool)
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
	saved := false
	if reader.Managed != nil {
		grant, ok := p.ReaderAccessGrant(definition.Tool)
		saved = ok && grant.SavedLogin
	}
	if !saved {
		if p.Cache == "" {
			return plan, errors.New("reader budget unavailable")
		}
		var previous nativeCacheEntry
		if capture := loadNative(p.Cache); capture != nil {
			for _, entry := range capture.Providers {
				if entry.Provider == definition.Tool {
					previous = entry
					break
				}
			}
		}
		d, err := legacyRefreshDeadlines(p, definition.Tool, previous, now)
		// A budget shared with another reader (Kimi) holds an explicit refresh too.
		auto, known := readerGatesNext(p.Cache, definition.Tool, d.auto, false)
		manual, _ := readerGatesNext(p.Cache, definition.Tool, d.manual, false)
		plan.BudgetKnown = err == nil && known
		plan.At, plan.Early = laterRefreshTime(now, auto), d.early
		manual = laterRefreshTime(now, manual)
		plan.ManualAt = &manual
		return plan, nil
	}
	early := false
	grant, _ := p.ReaderAccessGrant(definition.Tool)
	state, err := loadReaderState(p.Cache, definition.Tool)
	if err != nil {
		plan.BudgetKnown = false
		return plan, nil
	}
	next := state.deadline(p, now)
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
	if earlyAt, ok := state.earlyAt(p, definition.Tool, grant); ok {
		// Early also when next is already due sooner: the scheduler holds a longer pace of its own.
		plan.Early = true
		if next.After(earlyAt) {
			early, next = true, earlyAt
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

// When a reader reads again after its last attempt: one rule for every tool (#3219).
//   - A refresh the user asks for waits for the five-minute floor alone.
//   - A network that returned ends the wait after a network failure or a timeout.
//   - A new or repeated sign-in, or a new key, ends any wait, after a good read too.
//   - Every failure, an expired sign-in too, is tried again after its back-off.
//
// A signal moves the read up to the floor, never before it, and a Retry-After outlasts all of them.
// The plan, the due check and the locked dispatcher ask the same rule. Saved-login readers keep
// their own state file and take the signals through readerState.earlyAt.

// readDeadlines are when an automatic and a requested read may go. early: a signal ended the wait.
type readDeadlines struct {
	auto, manual time.Time
	early        bool
	// unrecorded: no shared file holds an attempt, so a reader with a state file of its own decides by that.
	unrecorded bool
}

func (d readDeadlines) next(manual bool) time.Time {
	if manual {
		return d.manual
	}
	return d.auto
}

// endsWait: something happened after the attempt at last that makes its wait pointless.
func (p Paths) endsWait(last time.Time, code string, signInChanged bool) bool {
	if last.IsZero() {
		return false
	}
	if signInChanged {
		return true
	}
	// A system return or a successful network answer must follow this attempt.
	return (code == "network" || code == "timeout") && (p.NetworkReturnedAt.After(last) || p.NetworkAnsweredAt.After(last))
}

// readAgain applies the rule to a reader that would otherwise wait until next.
func (p Paths) readAgain(next, last time.Time, code string, signInChanged bool, server *time.Time) readDeadlines {
	d := readDeadlines{auto: next, manual: next}
	if last.IsZero() {
		return d
	}
	floor := last.Add(readerFloor)
	d.manual = minDeadline(next, floor)
	if p.endsWait(last, code, signInChanged) {
		// early also when next is already due sooner: the scheduler holds a longer pace of its own.
		d.auto, d.early = minDeadline(next, floor), true
	}
	if server != nil {
		d.auto, d.manual = laterRefreshTime(d.auto, *server), laterRefreshTime(d.manual, *server)
	}
	return d
}

// legacyRefreshDeadlines applies the rule to a reader whose reservation is its reader-attempt file.
func legacyRefreshDeadlines(p Paths, provider string, previous nativeCacheEntry, now time.Time) (readDeadlines, error) {
	if provider == zaiVendor {
		return zaiRefreshDeadlines(p, previous)
	}
	next, err := legacyNativeNext(p.Cache, provider, previous)
	if err != nil {
		return readDeadlines{}, err
	}
	budget, err := readReaderAttempt(p.Cache, provider)
	if err != nil {
		return readDeadlines{}, err
	}
	if next.IsZero() {
		return readDeadlines{unrecorded: true}, nil
	}
	var typedAttempt time.Time
	succeeded := previous.Status == "ok" && !previous.Withheld
	windows := previous.Windows
	code := previous.ErrorCode
	switch provider {
	case "copilot":
		s := loadCopilotState(p.Cache)
		next, typedAttempt, code = laterRefreshTime(next, s.NextAt), s.AttemptAt, s.ErrorCode
	case "antigravity":
		if antigravityRetryDue(p) {
			return readDeadlines{}, nil
		}
		s := loadAntigravityState(p.Cache)
		succeeded = succeeded && s.Availability == "ok" && s.Failures == 0 && s.Good != nil
		if succeeded {
			// A cache-only projection may already have dropped a reset window.
			windows = s.Good.Windows
		}
		next, typedAttempt, code = laterRefreshTime(next, s.NextAt), s.AttemptAt, s.ErrorCode
	}
	// A reservation of an older version has no attempt time and keeps its full hold.
	var last time.Time
	if budget.AttemptAt != nil {
		last = laterRefreshTime(*budget.AttemptAt, typedAttempt)
	}
	// Only the reading from this attempt can replace its regular wait. A retained reading
	// after a failure, an unfinished attempt or a longer reservation keeps its own deadline.
	if runtimeRhythm(provider) && succeeded && !last.IsZero() && previous.ObservedAt.Equal(last) &&
		code == "" && (next.Equal(last.Add(readerFloor)) || next.Equal(last.Add(NativeEvery))) {
		// Older successful attempts stored the ten-minute interval in both clocks.
		next = p.rhythmDeadline(last, now, resetPassed(windows, last, now))
	}
	return p.readAgain(next, last, code, pastedKeyChanged(p, provider, previous), budget.ServerUntil), nil
}

// zaiRefreshDeadlines joins the native and typed clocks. Typed state belongs only to the configured
// route. ZCode's own files may be read a minute after they changed while a reading of them is kept
// (zcodeGenerationRetryAt), and a requested retry of a failure waits explicitReaderSpacing.
func zaiRefreshDeadlines(p Paths, previous nativeCacheEntry) (readDeadlines, error) {
	budget, err := readReaderAttempt(p.Cache, "zai")
	if err != nil {
		return readDeadlines{}, err
	}
	next, err := legacyNativeNext(p.Cache, "zai", previous)
	if err != nil {
		return readDeadlines{}, err
	}
	last, code := previous.ObservedAt, previous.ErrorCode
	if previous.Withheld {
		last = time.Time{}
	}
	// A saved key counts only where it is the route: ZCode's sign-in is read without it.
	changed := pastedGLMKeyRoute(p) && pastedKeyChanged(p, zaiVendor, previous) || budget.Route != "" && budget.Route != zaiSelectedSource(p)
	if legacyConfigRoute(p, "zai") && !pastedGLMKeyRoute(p) {
		state := loadZaiConfigState(p.Cache)
		next = laterRefreshTime(next, state.deadline(p.Cache))
		last, code = state.lastAttempt(p.Cache), state.ErrorCode
		changed = changed || zcodeGenerationMoved(p, state) || zcodeSignedInSince(p, state.AttemptAt)
		if at, moved := zcodeGenerationRetryAt(p); moved {
			next = at
		}
	}
	if at, ok := zaiPassedKeyRetryAt(p, budget); ok {
		next = at
	}
	return p.explicitReadAgain(next, last, code, changed, budget), nil
}

// explicitReadAgain is the rule for the two readers whose failures a user may retry sooner than the
// floor: Codex and GLM (explicitReaderSpacing).
func (p Paths) explicitReadAgain(next, last time.Time, code string, signInChanged bool, budget readerAttempt) readDeadlines {
	if budget.AttemptAt != nil {
		last = *budget.AttemptAt
	}
	d := p.readAgain(next, last, code, signInChanged, budget.ServerUntil)
	if budget.AttemptAt == nil && code == "http_429" {
		d = readDeadlines{auto: next, manual: next} // older caches combined the server hold and the local deadline
	}
	// Codex's first retries come sooner than that, and asking must not put one off.
	d.manual = minDeadline(d.auto, budget.deadline(d.manual, last, code, true))
	return d
}

// pastedKeyChanged: a key the user saved in ModelPlan took the place of the one last read.
func pastedKeyChanged(p Paths, provider string, previous nativeCacheEntry) bool {
	if !ManualKeyProvider(provider) {
		return false
	}
	_, saved, err := p.pastedKey(provider)
	return err == nil && saved && previous.ManualKeyGeneration != manualKeyGenerations(p.Cache)[provider]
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

// When a reader on the shared rhythm reads again (#3166, #3345). The interval is Pulse's, from
// three signals (rhythmInterval below): a local agent wrote a record, a read found a number moved, the
// user looked. A wake or a reset that has passed since the last read makes the next one due at the five-minute floor.
// The floor, Retry-After and the failure back-off are not the rhythm's to shorten.

// RefreshSavedLogins asks the saved-login readers alone, for a refresh the user asked for: each
// still waits for its five-minute floor and any Retry-After, and reads under its own consent.
func RefreshSavedLogins(ctx context.Context, p Paths, now time.Time) error {
	var ids []string
	for id, n := range sharedReaders {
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
	return laterRefreshTime(p.rhythmDeadline(s.AttemptedAt, now, s.resetPassed(now)), stored)
}

func runtimeRhythm(provider string) bool {
	return provider == (antigravityAdapter{}).Vendor() || provider == (kiroAdapter{}).Vendor()
}

func (p Paths) rhythmDeadline(last, now time.Time, reset bool) time.Time {
	if p.WokeAt.After(last) || reset {
		return last.Add(readerFloor)
	}
	return last.Add(rhythmInterval(rhythmSignals{
		lastAgentActivity: lastAgentActivity(p.Cache, now),
		lastChange:        lastReadingChange(p.Cache),
		lastLooked:        p.LookedAt,
	}, now))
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
		return e.Account != nil && resetPassed(e.Account.Windows, s.AttemptedAt, now)
	})
}

func resetPassed(windows []Window, last, now time.Time) bool {
	return slices.ContainsFunc(windows, func(w Window) bool {
		return w.ResetsAt != nil && w.ResetsAt.After(last) && !w.ResetsAt.After(now)
	})
}

// lastReadingChange is the newest moved number across the readers on this rhythm.
func lastReadingChange(cache string) time.Time {
	var newest time.Time
	if snap := loadNative(cache); snap != nil {
		for _, at := range snap.RhythmChanges {
			if at.After(newest) {
				newest = at
			}
		}
	}
	for provider, n := range sharedReaders {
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
// minutes; the unwatched and constrained or hidden-panel caps are left out, as no such signal reaches
// the engine. #3345 extends the same rule to the local runtime readers.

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
