// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// The read schedule after a wake and across a network loss (interaction spec #13, D791). The app
// only reports the signals; RefreshScheduler, the one owner of reader timing, decides here when an
// automatic read may start and whether its failure is shown. Every rule only delays a read: none
// shortens a provider's floor, back-off or Retry-After.
const (
	// wakeQuiet: after a wake no automatic read starts and view updates are sent as one at the end.
	wakeQuiet = 10 * time.Second
	// networkDebounce: a shorter loss leaves no trace.
	networkDebounce = 10 * time.Second
	// networkHoldMax bounds the wait for a route, so a missed "returned" report cannot stop
	// automatic reads. Past it they run at their own pace and fail visibly if the loss is real.
	networkHoldMax = 10 * time.Minute
	maxSignalAge   = 24 * time.Hour
)

// failureRecord counts a provider's failed reads in a row. Withheld means the newest failure is a
// first automatic one: the last reading is shown instead. It holds no reading, identity or error.
type failureRecord struct {
	Streak   int  `json:"streak"`
	Withheld bool `json:"withheld"`
}

// Signal applies one report from the app. It may arrive with the handshake or later.
func (s *RefreshScheduler) Signal(signal wire.SystemSignal) {
	// The route or the system proxy may have changed with a wake or a network report. The hook only
	// makes the next request read the settings again, and it can wait (scutil takes up to 2 s). No
	// read may start between the signal and the point where its hold is installed and the old
	// proxy dropped (CR-1871-proxy-2), so the order depends on the signal. A return releases a hold:
	// drop the proxy first, then release. A wake or a loss installs one: install it, then drop.
	// Never under the lock.
	releases := signal.Kind == wire.SignalNetworkReturned
	if releases && s.config.NetworkChanged != nil {
		s.config.NetworkChanged()
	}
	s.applySignal(signal)
	if !releases && s.config.NetworkChanged != nil {
		s.config.NetworkChanged()
	}
}

func (s *RefreshScheduler) applySignal(signal wire.SystemSignal) {
	s.mu.Lock()
	defer s.mu.Unlock()
	at := s.now().Add(-time.Duration(min(max(signal.AgoMs, 0), maxSignalAge.Milliseconds())) * time.Millisecond)
	switch signal.Kind {
	case wire.SignalWake:
		if until := at.Add(wakeQuiet); until.After(s.now()) && until.After(s.quietUntil) {
			s.quietUntil, s.quietEnded, s.woke = until, false, true
		}
	case wire.SignalNetworkLost:
		if s.networkLostAt.IsZero() {
			s.networkLostAt = at
		}
	case wire.SignalNetworkReturned:
		s.networkLostAt = time.Time{}
	}
	select {
	case s.autoWake <- struct{}{}:
	default:
	}
}

// automaticHold is the time before which no automatic read of scope starts; zero when there is no
// hold. The caller holds s.mu.
func (s *RefreshScheduler) automaticHold(scope string, now time.Time) time.Time {
	var until time.Time
	if s.quietUntil.After(now) {
		until = s.quietUntil
	}
	if definition, _ := consent.Definition(scope); definition.Class != consent.Local && !s.networkLostAt.IsZero() {
		if limit := s.networkLostAt.Add(networkHoldMax); limit.After(now) && limit.After(until) {
			until = limit
		}
	}
	return until
}

// heldAutomatic reports a due automatic job that only the hold keeps back. A read the user asks
// for takes its place. The caller holds s.mu.
func (s *RefreshScheduler) heldAutomatic(scope, key string, now time.Time) bool {
	job, queued := s.scheduled[key]
	return queued && job.scope == scope && job.automatic && !job.at.After(now) && !s.credentialWait[key] &&
		s.automaticHold(scope, now).After(now)
}

// admit is the last check before job calls its provider. An automatic job that a signal overtook
// after it left the queue goes back, still due, so the worker holds it like any other. A request
// that arrived meanwhile makes it the user's. The caller holds s.mu, as Signal does.
func (s *RefreshScheduler) admit(job *refreshJob) bool {
	if s.requested[job.key] {
		delete(s.requested, job.key)
		job.automatic = false
	}
	now := s.now()
	until := s.automaticHold(job.scope, now)
	if !job.automatic || !until.After(now) {
		return true
	}
	s.pending[job.key], s.scheduled[job.key] = until, *job
	s.signal()
	return false
}

// UserRead is the one entry for a provider read that a user action makes outside the queue, such
// as the read right after a Keychain grant. It never waits for a hold, ends the withholding of
// updates and settles the failure count. The reader's own lock and budget still apply.
func (s *RefreshScheduler) UserRead(ctx context.Context, paths quota.Paths, scope string, stamp Stamp, read func(context.Context, time.Time) error) error {
	s.mu.Lock()
	s.userActed(refreshSource(scope))
	settle := s.beginRead(paths.Cache, scope, stamp, true)
	s.mu.Unlock()
	return s.settled(ctx, paths, scope, read, settle)
}
func (s *RefreshScheduler) settled(ctx context.Context, paths quota.Paths, scope string, read func(context.Context, time.Time) error, settle func(refreshOutcome, bool)) error {
	started := s.now()
	err := read(ctx, started)
	settle(s.readOutcome(paths, scope, started, err), s.ctx.Err() != nil || ctx.Err() != nil)
	return err
}

// userActed ends the withholding of updates: what the user asked for is shown at once. Automatic
// reads still wait for the quiet time to end. An automatic read of tool that is already running
// then answers the user too, so its failure is shown. The caller holds s.mu.
func (s *RefreshScheduler) userActed(tool string) {
	s.quietEnded = true
	s.asked[tool] = true
}

// HoldUpdates reports whether ordinary view updates wait for the end of the quiet time. The worker
// calls Changed then, so the subscriber gets one update with everything in it.
func (s *RefreshScheduler) HoldUpdates() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.quietEnded && s.quietUntil.After(s.now())
}

// endQuiet reports, once, that the quiet time is over.
func (s *RefreshScheduler) endQuiet(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.quietUntil.IsZero() || s.quietUntil.After(now) {
		return false
	}
	s.quietUntil = time.Time{}
	return true
}

// beginRead notes a provider read before it runs, because the reader publishes its failure before
// Run returns. The returned func settles the count; interrupted reads leave the note as it is. A
// read of the user's may run beside an automatic one that waits for the same reader lock, so the
// count is read again when a read settles. The caller holds s.mu.
func (s *RefreshScheduler) beginRead(cache, scope string, stamp Stamp, manual bool) func(refreshOutcome, bool) {
	definition, _ := consent.Definition(scope)
	if definition.Class == consent.Local {
		return func(refreshOutcome, bool) {}
	}
	tool := definition.Tool
	before := s.failureRecord(cache, tool)
	mark := failureRecord{Withheld: true}
	if !manual {
		delete(s.asked, tool)
		if before.Streak == 0 {
			s.setFailureRecord(cache, tool, mark)
		}
	}
	return func(outcome refreshOutcome, interrupted bool) {
		current := stampOfFence(consent.Capture().Fence()) == stamp
		s.mu.Lock()
		defer s.mu.Unlock()
		if !current {
			// Permission changed during the read: its result says nothing about the next grant.
			s.setFailureRecord(cache, tool, failureRecord{})
			return
		}
		if interrupted {
			return
		}
		switch outcome {
		case refreshSucceeded:
			s.setFailureRecord(cache, tool, failureRecord{})
		case refreshFailed:
			if manual || s.asked[tool] || s.failureRecord(cache, tool).Streak > 0 {
				// Shown. After a failure the user saw, an automatic one is not a first one.
				s.setFailureRecord(cache, tool, failureRecord{Streak: 2})
			} else {
				s.setFailureRecord(cache, tool, failureRecord{Streak: 1, Withheld: true})
			}
		default:
			if !manual && s.failureRecord(cache, tool) == mark {
				s.setFailureRecord(cache, tool, before)
			}
		}
	}
}

// WithholdFirstFailures shows the last reading in place of a first automatic failure. A lost
// permission, an expired sign-in and anything else the user must act on stay visible, and so does
// a failure with no reading to show instead (D202). The reading keeps its own time, so it is
// marked old as usual.
func (s *RefreshScheduler) WithholdFirstFailures(in *rows.Input, cache string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range in.Profiles {
		p := &in.Profiles[i]
		if p.LatestAttempt != rows.AttemptResultFailed || p.LastFailure == nil || p.ObservedAt == nil || !hasValue(in.Accounts, p) ||
			p.LoginChanged || p.GenerationChanged || !withholdable(p.LastFailure.Code) ||
			!s.failureRecord(cache, p.ToolID).Withheld {
			continue
		}
		p.LatestAttempt, p.LastFailure = rows.AttemptResultSucceeded, nil
		p.WithinFreshness = p.FreshUntil != nil && in.Now.Before(*p.FreshUntil)
	}
}

// hasValue: the profile's account holds something the row can show, a window or a balance. A
// timestamp alone is no reading, and the cause is the only thing left to say (D202).
func hasValue(accounts []rows.AccountInput, p *rows.ProfileState) bool {
	for _, a := range accounts {
		if a.ToolID != p.ToolID || a.ProfileKey != p.ProfileKey {
			continue
		}
		if len(a.Windows) > 0 || a.Credits != nil && a.Credits.Balance != nil {
			return true
		}
	}
	return false
}

// withholdable: the cause may clear by itself. Codes that need the user map to another state;
// http_403 is a refusal by the provider, a lost permission.
func withholdable(code string) bool {
	outcome, known := rows.MapSignal(rows.SignalError, code)
	return known && outcome.State == rows.StateFailed && outcome.Code != rows.CodeHTTP403
}

// forgetFailures drops the records of tools without a live grant.
func (s *RefreshScheduler) forgetFailures(cache string, live []string) {
	granted := map[string]bool{}
	for _, scope := range live {
		if definition, _ := consent.Definition(scope); definition.Class != consent.Local {
			granted[definition.Tool] = true
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, definition := range consent.Definitions() {
		if definition.Class != consent.Local && !granted[definition.Tool] {
			s.setFailureRecord(cache, definition.Tool, failureRecord{})
		}
	}
}

func failureRecordPath(cache, tool string) string {
	return quota.ReadSchedulePath(cache, tool)
}

// failureRecord reads the count once per engine: the engine ends with every sleep, so the failure
// before a sleep and the one after it are two in a row. The caller holds s.mu.
func (s *RefreshScheduler) failureRecord(cache, tool string) failureRecord {
	if record, loaded := s.failures[tool]; loaded {
		return record
	}
	var record failureRecord
	if cache != "" && consent.ValidTool(tool) {
		if b, err := os.ReadFile(failureRecordPath(cache, tool)); err == nil && json.Unmarshal(b, &record) != nil {
			record = failureRecord{}
		}
	}
	s.failures[tool] = record
	return record
}

// setFailureRecord: a write that fails leaves this engine's count right; a later engine may then
// show a first failure. The caller holds s.mu.
func (s *RefreshScheduler) setFailureRecord(cache, tool string, record failureRecord) {
	if s.failureRecord(cache, tool) == record {
		return
	}
	s.failures[tool] = record
	if cache == "" {
		return
	}
	path := failureRecordPath(cache, tool)
	if record == (failureRecord{}) {
		_ = os.Remove(path)
		return
	}
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return
	}
	b, _ := json.Marshal(record)
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return
	}
	_, err = f.Write(append(b, '\n'))
	if closed := f.Close(); err == nil {
		err = closed
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		_ = os.Remove(f.Name())
	}
}

// SignalHandler serves system/signal, the app's reports after the handshake.
func (s *RefreshScheduler) SignalHandler() Handler {
	// Control: the app sends a report once. A lost "returned" would hold reads for networkHoldMax.
	return Handler{Capability: CapabilitySystemSignals, Control: true, Handle: func(_ context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
		p, err := params[wire.SystemSignal](raw)
		if err != nil || !validSignal(p) {
			return Reply{}, ProtocolError{wire.CodeInvalidParams}
		}
		s.Signal(p)
		return Reply{Stamp: stamp, Data: wire.Empty{}, Receipt: true}, nil
	}}
}

// CapabilitySystemSignals: the engine accepts system/signal.
const CapabilitySystemSignals = "systemSignalsV1"

func validSignal(signal wire.SystemSignal) bool {
	switch signal.Kind {
	case wire.SignalWake, wire.SignalNetworkLost, wire.SignalNetworkReturned:
		return signal.AgoMs >= 0
	}
	return false
}

func validSignals(signals []wire.SystemSignal) bool {
	if len(signals) > 4 {
		return false
	}
	for _, signal := range signals {
		if !validSignal(signal) {
			return false
		}
	}
	return true
}

// showAtOnce: the change is one the quiet time never delays, a permission or a new cause the user
// must act on.
func showAtOnce(old, v View) bool {
	if old.Stamp != v.Stamp || old.Health != v.Health || !reflect.DeepEqual(old.Consent, v.Consent) {
		return true
	}
	seen := actionCauses(old)
	for cause := range actionCauses(v) {
		if !seen[cause] {
			return true
		}
	}
	return false
}

// actionCauses lists the causes by row that need the user. A kept reading hides the cause from the
// row state, so its account's failure counts too.
func actionCauses(v View) map[[2]string]bool {
	causes := map[[2]string]bool{}
	add := func(row string, code rows.Code) {
		switch rows.Describe(code).State {
		case rows.StateNeedsAction, rows.StateNeedsKeychain, rows.StateNeedsConsent, rows.StateOff:
			causes[[2]string{row, string(code)}] = true
		default:
			if code == rows.CodeHTTP403 {
				causes[[2]string{row, string(code)}] = true
			}
		}
	}
	for _, row := range v.Projection.Rows {
		add(row.ID, row.Reason.Code)
		for _, account := range row.Accounts {
			if account.LastFailure != nil {
				add(row.ID, account.LastFailure.Code)
			}
		}
	}
	return causes
}
