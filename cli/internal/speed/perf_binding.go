// SPDX-License-Identifier: MIT
package speed

import (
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

func (l *PerfLedger) bindSession(s *PerfSession, at time.Time, first, unattributed bool) {
	if s.Unbound {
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
	decision := ApplyBinding(BindingPolicyFor(s.Source), s.SubscriptionRef, reason, l.subscription, cutoff)
	s.SubscriptionRef, s.BindingReason = decision.SubscriptionRef, decision.Reason
	if decision.State == BindingBound {
		return
	}
	l.unbind(s)
}

// unbind files a session, and its live record, under no account for good.
func (l *PerfLedger) unbind(s *PerfSession) {
	s.SubscriptionRef, s.Unbound = "", true
	for i := range l.Live {
		if r := &l.Live[i]; r.Key == s.Key && r.Source == s.Source && sameEpoch(r.GrantEpoch, s.GrantEpoch) {
			r.SubscriptionRef = ""
		}
	}
}
