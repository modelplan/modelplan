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
	"github.com/modelplan/modelplan/cli/internal/netproxy"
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
	// Recovering: the newest result was a temporary Keychain failure inside its retry window. It
	// is no failed read of the provider, so it starts no streak; the last reading stays.
	Recovering bool `json:"recovering,omitempty"`
}

// ObserveNetwork lets ordinary requests supply the same evidence as a system
// return for failure pacing. A response does not change the system route or
// release a hold installed by a loss report.
func (s *RefreshScheduler) ObserveNetwork(ctx context.Context) context.Context {
	return netproxy.WithAnswerObserver(ctx, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.noteNetworkReturn(s.now()) {
			s.wakeAutomatic()
		}
	})
}

// The caller holds s.mu. A delayed system report cannot move the clock back.
func (s *RefreshScheduler) noteNetworkReturn(at time.Time) bool {
	if last := s.networkReturnedAt.Load(); last != nil && !at.After(*last) {
		return false
	}
	s.networkReturnedAt.Store(&at)
	return true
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

// ReadGrantedHistory schedules the allowed history reads right after a consent commit of this
// engine, so that a granted history does not wait for the next minute's pass (#3191). It starts
// no quota read: a grant must not start a login read before the app has asked for it.
func (s *RefreshScheduler) ReadGrantedHistory() {
	select {
	case s.historyWake <- struct{}{}:
	default:
	}
}

func (s *RefreshScheduler) applySignal(signal wire.SystemSignal) {
	s.mu.Lock()
	defer s.mu.Unlock()
	at := s.now().Add(-time.Duration(min(max(signal.AgoMs, 0), maxSignalAge.Milliseconds())) * time.Millisecond)
	switch signal.Kind {
	case wire.SignalWake:
		if last := s.wokeAt.Load(); last == nil || at.After(*last) {
			s.wokeAt.Store(&at)
		}
		if until := at.Add(wakeQuiet); until.After(s.now()) && until.After(s.quietUntil) {
			s.quietUntil, s.quietEnded, s.woke = until, false, true
		}
	case wire.SignalNetworkLost:
		if s.networkLostAt.IsZero() {
			s.networkLostAt = at
		}
	case wire.SignalNetworkReturned:
		s.networkLostAt = time.Time{}
		s.noteNetworkReturn(at)
	case wire.SignalUnlock:
		// Only a read that stopped at a temporarily unavailable Keychain goes early, and only once
		// per unlock: the reader state decides that from the instant (quota.Paths.UnlockedAt). A
		// failure pace that came from the provider stays, and so does the quiet time after a wake.
		if last := s.unlockedAt.Load(); last == nil || at.After(*last) {
			s.unlockedAt.Store(&at)
			for source := range s.unlockEnds {
				delete(s.autoNext, source)
				delete(s.autoReason, source)
			}
			clear(s.unlockEnds)
		}
	}
	s.wakeAutomatic()
}

func (s *RefreshScheduler) wakeAutomatic() {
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
	if job.member == nil && job.exclusions != s.excludedRevision {
		// The do-not-read list changed after the job was checked against it: check again.
		job.at = now
		s.pending[job.key], s.scheduled[job.key] = now.Add(5*time.Minute), *job
		s.signal()
		return false
	}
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
// It names no subscription, so the read carries the do-not-read list (read_exclusions.go).
func (s *RefreshScheduler) UserRead(ctx context.Context, paths quota.Paths, scope string, stamp Stamp, read func(context.Context, time.Time) error) error {
	s.mu.Lock()
	s.userActed(refreshSource(scope), stamp)
	settle := s.beginRead(paths.Cache, scope, stamp, true)
	s.mu.Unlock()
	return s.settled(s.withHiddenAccounts(ctx, paths), paths, scope, read, settle)
}
func (s *RefreshScheduler) settled(ctx context.Context, paths quota.Paths, scope string, read func(context.Context, time.Time) error, settle func(refreshOutcome, bool)) error {
	started := s.now()
	err := read(s.ObserveNetwork(ctx), started)
	settle(s.readOutcome(paths, scope, started, err), s.ctx.Err() != nil || ctx.Err() != nil)
	return err
}

// userActed ends the withholding of updates: what the user asked for is shown at once. Automatic
// reads still wait for the quiet time to end. An automatic read of tool that is already running
// then answers the user too, so its failure is shown. The caller holds s.mu.
func (s *RefreshScheduler) userActed(tool string, stamp Stamp) {
	s.quietEnded = true
	s.asked[tool] = stamp
}

// revealFailure lets an explicit Refresh show the completed attempt even when
// the next read must wait. A provisional mark for a running read has neither
// a streak nor a recovery result. The caller holds s.mu, as in beginRead.
func revealFailure(cache, tool string, stamp Stamp) bool {
	record := readFailureRecord(cache, tool)
	if !record.Withheld || (record.Streak == 0 && !record.Recovering) {
		return false
	}
	record.Withheld = false
	return consent.Publish(fenceOf(stamp), func() error {
		return writeFailureRecord(cache, tool, record)
	}) == nil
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
	if definition.Class == consent.Local || cache == "" {
		return func(refreshOutcome, bool) {}
	}
	tool := definition.Tool
	fence := fenceOf(stamp)
	mark := failureRecord{Withheld: true}
	var before failureRecord
	if !manual {
		delete(s.asked, tool)
		_ = consent.Publish(fence, func() error {
			before = readFailureRecord(cache, tool)
			if before.Streak == 0 && before != mark {
				return writeFailureRecord(cache, tool, mark)
			}
			return nil
		})
	}
	return func(outcome refreshOutcome, interrupted bool) {
		if interrupted {
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		// Serialize the count update with consent changes, so a completed withdrawal
		// cannot be followed by a write from the withdrawn grant.
		_ = consent.Publish(fence, func() error {
			current := readFailureRecord(cache, tool)
			next := current
			switch outcome {
			case refreshSucceeded:
				next = failureRecord{}
			case refreshFailed:
				requestStamp, requested := s.asked[tool]
				if manual || (requested && requestStamp == stamp) || current.Streak > 0 || before.Recovering {
					// After a failure the user saw, an automatic one is not a first one.
					next = failureRecord{Streak: 2}
				} else {
					next = failureRecord{Streak: 1, Withheld: true}
				}
			case refreshRecovering:
				requestStamp, requested := s.asked[tool]
				if manual || (requested && requestStamp == stamp) {
					next = failureRecord{Streak: 2}
				} else if current.Streak == 0 {
					next = failureRecord{Withheld: true, Recovering: true}
				}
			default:
				if !manual && current == mark {
					next = before
				}
			}
			if current != next {
				return writeFailureRecord(cache, tool, next)
			}
			return nil
		})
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
		if p.LatestAttempt != rows.AttemptResultFailed || p.LastFailure == nil || p.ObservedAt == nil ||
			p.LoginChanged || p.GenerationChanged || !withholdable(p.LastFailure.Code) ||
			!readFailureRecord(cache, p.ToolID).Withheld {
			continue
		}
		kept := *p
		kept.LatestAttempt, kept.LastFailure = rows.AttemptResultSucceeded, nil
		kept.WithinFreshness = p.FreshUntil != nil && in.Now.Before(*p.FreshUntil)
		// A timestamp alone is no reading, and then the cause is the only thing left to say (D202).
		if showsValue(in, kept) {
			*p = kept
		}
	}
}

// showsValue asks the row builder whether p's row would show a percentage, a balance or a reset
// card count, so the builder's own deadlines apply. The probe holds only p and its accounts;
// permission is checked by the real build.
func showsValue(in *rows.Input, p rows.ProfileState) bool {
	probe := rows.Input{Now: in.Now, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: p.ToolID, Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: p.ToolID, State: rows.ConsentAllowed, Generation: 1}},
		Profiles:  []rows.ProfileState{p}}
	for _, a := range in.Accounts {
		if a.ToolID == p.ToolID && a.DeclaredPlanID == p.DeclaredPlanID && a.ProfileKey == p.ProfileKey {
			probe.Accounts = append(probe.Accounts, a)
		}
	}
	for _, row := range rows.Build(probe).Rows {
		for _, a := range row.Accounts {
			if a.ValueState != rows.ValueStateNone {
				return true
			}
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
func (s *RefreshScheduler) forgetFailures(cache string, live []string, stamp Stamp) {
	if cache == "" {
		return
	}
	granted := map[string]bool{}
	for _, scope := range live {
		if definition, _ := consent.Definition(scope); definition.Class != consent.Local {
			granted[definition.Tool] = true
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = consent.Publish(fenceOf(stamp), func() error {
		for _, definition := range consent.Definitions() {
			if definition.Class != consent.Local && !granted[definition.Tool] {
				_ = os.Remove(failureRecordPath(cache, definition.Tool))
			}
		}
		return nil
	})
}

func failureRecordPath(cache, tool string) string {
	return quota.ReadSchedulePath(cache, tool)
}

// The persisted record is also the live source for the streak and row mask.
// Shared consent cleanup erases it even when this process misses a withdrawal.
func readFailureRecord(cache, tool string) failureRecord {
	if cache == "" || !consent.ValidTool(tool) {
		return failureRecord{}
	}
	var record failureRecord
	b, err := os.ReadFile(failureRecordPath(cache, tool))
	if err != nil || json.Unmarshal(b, &record) != nil {
		return failureRecord{}
	}
	return record
}

// The caller holds the consent publication lock for this grant.
func writeFailureRecord(cache, tool string, record failureRecord) error {
	path := failureRecordPath(cache, tool)
	if record == (failureRecord{}) {
		return os.Remove(path)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	b, _ := json.Marshal(record)
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(b, '\n'))
	if closed := f.Close(); err == nil {
		err = closed
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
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
	case wire.SignalWake, wire.SignalNetworkLost, wire.SignalNetworkReturned, wire.SignalUnlock:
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
