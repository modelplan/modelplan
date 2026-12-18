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
	case "codex", "claude", "zai":
		return AccountAtRead
	default:
		return NoAccount
	}
}

// ApplyBinding combines a session's previous evidence with the next record.
// Once an account cannot own the complete session, subsequent reads cannot repair it.
func ApplyBinding(policy BindingPolicy, previous string, reason BindingReason, candidate string, beforeCutoff bool) (string, BindingReason) {
	if reason != "" {
		return "", reason
	}
	if policy == NoAccount {
		return "", ImportedWithoutSession
	}
	if candidate == "" {
		return "", SignedOutAtRead
	}
	if policy == AccountAtRead && beforeCutoff {
		return "", BeforeCutoff
	}
	if previous != "" && previous != candidate {
		return "", TwoAccounts
	}
	return candidate, ""
}

// SessionBindingReason also describes legacy sessions which lack a stored reason.
func (s PerfSession) SessionBindingReason() BindingReason {
	if s.BindingReason != "" {
		return s.BindingReason
	}
	if s.SubscriptionRef == "" {
		return SignedOutAtRead
	}
	return ""
}

func (l *PerfLedger) bindSession(s *PerfSession, at time.Time, first, unattributed bool) {
	if s.Unbound {
		return
	}
	cutoff := unattributed || l.zcodeAllows == nil && at.Before(l.subscriptionSince)
	if !first && s.SubscriptionRef == "" && s.FirstAt.Before(l.subscriptionSince) {
		cutoff = true
	}
	ref, reason := ApplyBinding(BindingPolicyFor(s.Source), s.SubscriptionRef, s.BindingReason, l.subscription, cutoff)
	s.SubscriptionRef, s.BindingReason = ref, reason
	if reason == "" {
		return
	}
	s.Unbound = true
	for i := range l.Live {
		if r := &l.Live[i]; r.Key == s.Key && r.Source == s.Source && sameEpoch(r.GrantEpoch, s.GrantEpoch) {
			r.SubscriptionRef = ""
		}
	}
}
