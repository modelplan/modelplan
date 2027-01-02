// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"time"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type BindingPolicy string

const (
	RecordCarriesAccount BindingPolicy = "record-carries-account"
	AccountAtRead        BindingPolicy = "account-at-read"
	NoAccount            BindingPolicy = "none"
)

type BindingReason string

const (
	SignedOutAtRead        BindingReason = "signed_out_at_read"
	TwoAccounts            BindingReason = "two_accounts"
	BeforeCutoff           BindingReason = "before_cutoff"
	ImportedWithoutSession BindingReason = "imported_without_session"
	// AppAbsent is published in place of BeforeCutoff where the record was made while the app was not running. It is
	// never stored: every engine knows before_cutoff.
	AppAbsent BindingReason = "app_not_running"
)

// BindingPolicyFor declares the account evidence each local reader can supply.
func BindingPolicyFor(source string) BindingPolicy {
	switch toolid.Canonical(source) {
	case "codex", "claude", "zai", "opencodego":
		// OpenCode is bound only when the reader supplies verified account evidence;
		// its normal generic-history ingestion supplies no subscription.
		return AccountAtRead
	default:
		return NoAccount
	}
}

type BindingState string

const (
	BindingBound     BindingState = "bound"
	BindingUnbound   BindingState = "unbound"
	BindingAmbiguous BindingState = "ambiguous"
)

type BindingDecision struct {
	SubscriptionRef string
	State           BindingState
	Reason          BindingReason
}

// BindingOutcome interprets the stored account and reason in one place for readers.
func BindingOutcome(ref string, reason BindingReason) BindingDecision {
	state := BindingBound
	if ref == "" {
		state = BindingUnbound
	}
	if reason == TwoAccounts {
		state = BindingAmbiguous
	}
	return BindingDecision{SubscriptionRef: ref, State: state, Reason: reason}
}

// ApplyBinding combines a session's previous evidence with the next record.
// Once an account cannot own the complete session, subsequent reads cannot repair it.
func ApplyBinding(policy BindingPolicy, previous string, reason BindingReason, candidate string, beforeCutoff bool) BindingDecision {
	switch {
	case reason != "":
		return BindingOutcome("", reason)
	case policy == NoAccount, candidate == "":
		return BindingOutcome("", SignedOutAtRead)
	case policy == AccountAtRead && beforeCutoff:
		return BindingOutcome("", BeforeCutoff)
	case previous != "" && previous != candidate:
		return BindingOutcome("", TwoAccounts)
	default:
		return BindingOutcome(candidate, "")
	}
}

// SessionBindingReason also describes legacy sessions which lack a stored reason.
func (s PerfSession) SessionBindingReason() BindingReason {
	if s.BindingReason != "" {
		return s.BindingReason
	}
	if s.Endpoint != ClaudeEndpointUnknown {
		return "" // unbound by its endpoint, not by the account; no published reason names that
	}
	if s.SubscriptionRef == "" {
		return SignedOutAtRead
	}
	return ""
}

// PublishedBindingReason is SessionBindingReason as the views name it.
func (s PerfSession) PublishedBindingReason() BindingReason {
	if reason := s.SessionBindingReason(); reason != BeforeCutoff || !s.AppNotRunning {
		return reason
	}
	return AppAbsent
}

// attributedResponseEnd is the latest completed-turn evidence. Response
// accounting can run ahead of the turn that checks for an account change.
func (s PerfSession) attributedResponseEnd(now time.Time) time.Time {
	end := s.LastAt
	if end.After(now) {
		end = time.Time{}
	}
	for _, request := range s.LastRequests {
		if request.At.After(end) && !request.At.After(now) {
			end = request.At
		}
	}
	return end
}

// CodexHold is local evidence only. It never supplies a subscription to a view.
type CodexHold struct {
	Ref        string    `json:"ref"`
	Period     string    `json:"period,omitempty"`
	VerifiedAt time.Time `json:"verifiedAt"`
}

// A writer must not discard a hold whose evidence it cannot interpret.
func (h *CodexHold) UnmarshalJSON(data []byte) error {
	type savedHold CodexHold
	var saved savedHold
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&saved); err != nil {
		return err
	}
	if saved.Ref == "" || saved.VerifiedAt.IsZero() {
		return errors.New("invalid Codex hold")
	}
	*h = CodexHold(saved)
	return nil
}

// CodexVerification is the successful account reading available to a writer.
// It travels with the observation in memory only.
type CodexVerification struct {
	Ref, Period     string
	Since, Observed time.Time
}

func (l *PerfLedger) bindSession(s *PerfSession, at time.Time, first, unattributed bool) {
	if s.Unbound {
		switch {
		case s.Held == nil:
		case at.Before(l.subscriptionSince):
			s.Held = nil
		case l.codexHold != nil && (s.Held.Ref != l.codexHold.Ref || s.Held.Period != l.codexHold.Period):
			// A later reading of the same period is no conflict.
			s.Held = nil
		}
		return
	}
	cutoff := unattributed || l.zcodeAllows == nil && at.Before(l.subscriptionSince)
	if !first && s.SubscriptionRef == "" && s.FirstAt.Before(l.subscriptionSince) {
		cutoff = true
	}
	reason := s.BindingReason
	if !first {
		reason = s.SessionBindingReason()
	}
	candidate := l.subscription
	holding := s.Source == toolid.Codex && l.codexHold != nil && candidate == ""
	if holding {
		candidate = l.codexHold.Ref
	}
	decision := ApplyBinding(BindingPolicyFor(s.Source), s.SubscriptionRef, reason, candidate, cutoff)
	s.SubscriptionRef, s.BindingReason = decision.SubscriptionRef, decision.Reason
	if decision.Reason == BeforeCutoff && reason != BeforeCutoff {
		// Only Codex's cutoff is the age of the account reading, which the app's absence explains. ZCode also puts a
		// request before it for the store it went to, which its gate does not tell apart.
		s.AppNotRunning = s.Source == toolid.Codex && l.appAway != nil && l.appAway(at)
	}
	if decision.State == BindingBound {
		if !holding {
			return
		}
		s.Held = l.codexHold
		s.BindingReason = SignedOutAtRead
	}
	l.unbind(s)
}

// unbind removes the account from the session and its live record.
func (l *PerfLedger) unbind(s *PerfSession) {
	s.SubscriptionRef, s.Unbound = "", true
	l.setLiveSubscription(s)
}

func (l *PerfLedger) setLiveSubscription(s *PerfSession) {
	for i := range l.Live {
		if r := &l.Live[i]; r.Key == s.Key && r.Source == s.Source && sameEpoch(r.GrantEpoch, s.GrantEpoch) {
			r.SubscriptionRef = s.SubscriptionRef
		}
	}
}

// PublishCodexBinding takes the ledger lock before exposing the new account.
// A busy writer must leave the previous snapshot and its holds together.
// An empty reference makes every hold final without consulting the login.
func PublishCodexBinding(cache string, verified CodexVerification, publish func() error) error {
	if _, err := os.Stat(PerfPath(cache)); os.IsNotExist(err) {
		return publish()
	}
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		return errors.New("performance ledger busy")
	}
	defer unlock()
	l, ok := loadPerfForWrite(cache)
	if err := publish(); err != nil {
		return err
	}
	if !ok {
		// The saved verification period fences these holds when history becomes readable.
		return nil
	}
	return l.settleCodexHolds(cache, verified)
}

func (l *PerfLedger) settleCodexHold(s *PerfSession, verified CodexVerification) {
	held := s.Held
	s.Held = nil
	// Every reading keeps the period only when it continues the verified account within
	// codexRenewalGap. The same period is therefore the proof, however late it is settled.
	if s.Source == toolid.Codex && verified.Ref != "" && held.Ref == verified.Ref && held.Period == verified.Period &&
		!held.VerifiedAt.IsZero() && !verified.Observed.Before(held.VerifiedAt) &&
		!verified.Since.IsZero() && !verified.Since.After(held.VerifiedAt) &&
		s.Unbound && s.SubscriptionRef == "" && s.BindingReason == SignedOutAtRead {
		s.SubscriptionRef, s.Unbound, s.BindingReason = verified.Ref, false, ""
		l.setLiveSubscription(s)
	}
}

func (l *PerfLedger) settleCodexHolds(cache string, verified CodexVerification) error {
	if !l.settleCodexSessions(verified) {
		return nil
	}
	return writeLedger(PerfPath(cache), l, recoverMax)
}

func (l *PerfLedger) settleCodexSessions(verified CodexVerification) bool {
	changed := false
	for i := range l.Sessions {
		s := &l.Sessions[i]
		if s.Held == nil || s.Source != toolid.Codex {
			continue
		}
		changed = true
		l.settleCodexHold(s, verified)
	}
	return changed
}

func EraseCodexHolds(cache string, invalidate func() error) error {
	if _, err := os.Stat(PerfPath(cache)); os.IsNotExist(err) {
		return nil
	}
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		return errors.New("performance ledger busy")
	}
	defer unlock()
	return EraseCodexHoldsLocked(cache, invalidate)
}

// ErrCodexHoldsUnreadable means the period was invalidated but the stored
// references still need erasure when performance history becomes readable.
var ErrCodexHoldsUnreadable = errors.New("performance ledger unreadable; retry cleanup")

// EraseCodexHoldsLocked is for cleanup that already holds the ledger locks.
func EraseCodexHoldsLocked(cache string, invalidate func() error) error {
	l, ok := loadPerfForWrite(cache)
	if !ok {
		if err := invalidate(); err != nil {
			return err
		}
		return ErrCodexHoldsUnreadable
	}
	return l.settleCodexHolds(cache, CodexVerification{})
}
