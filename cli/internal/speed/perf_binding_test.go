package speed

import (
	"testing"
	"time"
)

func TestLegacyUnboundSessionCannotAcquireAnAccount(t *testing.T) {
	now := time.Now()
	for _, source := range []string{"codex", "claude-code"} {
		ledger := PerfLedger{subscription: "account"}
		session := PerfSession{Source: source, FirstAt: now}
		ledger.bindSession(&session, now, false, false)
		if session.SubscriptionRef != "" || !session.Unbound || session.BindingReason != SignedOutAtRead {
			t.Fatalf("%s legacy session adopted account: %+v", source, session)
		}
	}
}

func TestApplyBinding(t *testing.T) {
	for _, policy := range []BindingPolicy{AccountAtRead, RecordCarriesAccount, NoAccount} {
		for _, reason := range []BindingReason{SignedOutAtRead, TwoAccounts, BeforeCutoff, ImportedWithoutSession} {
			if got := ApplyBinding(policy, "", reason, "account", false); got != BindingOutcome("", reason) {
				t.Fatalf("%s lost sticky reason %s: %+v", policy, reason, got)
			}
		}
	}
	for _, tc := range []struct {
		policy              BindingPolicy
		previous, candidate string
		cutoff              bool
		ref                 string
		reason              BindingReason
	}{
		{AccountAtRead, "", "a", false, "a", ""},
		{AccountAtRead, "a", "", false, "", SignedOutAtRead},
		{AccountAtRead, "a", "b", false, "", TwoAccounts},
		{AccountAtRead, "", "a", true, "", BeforeCutoff},
		{RecordCarriesAccount, "", "a", true, "a", ""},
		{RecordCarriesAccount, "a", "b", false, "", TwoAccounts},
		{NoAccount, "", "a", false, "", SignedOutAtRead},
	} {
		if got := ApplyBinding(tc.policy, tc.previous, "", tc.candidate, tc.cutoff); got != BindingOutcome(tc.ref, tc.reason) {
			t.Fatalf("%+v: %+v", tc, got)
		}
	}
}
