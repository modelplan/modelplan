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

func TestAccountAtReadAcrossFailedReading(t *testing.T) {
	now := time.Now()
	verified := AccountEvidence{Ref: "account", Generation: "login", Observed: now, Since: now.Add(-time.Hour)}
	for source := range accountSources {
		t.Run(source, func(t *testing.T) {
			if BindingPolicyFor(source) != AccountAtRead {
				t.Fatal("wrong binding policy")
			}
			want := verified
			switch source {
			case "codex", "zai":
				for _, code := range []string{"timeout", "network", "http_429", "http_5xx", "schema_changed"} {
					if got := verified.AtRead(source, "login", "error", code, now, time.Hour); got != verified {
						t.Errorf("%s lost evidence: %+v", code, got)
					}
				}
				for _, generation := range []string{"", "changed"} {
					if got := verified.AtRead(source, generation, "error", "timeout", now, time.Hour); got.Ref != "" {
						t.Errorf("accepted generation %q", generation)
					}
				}
				if got := verified.AtRead(source, "login", "error", "not_signed_in", now, time.Hour); got.Ref != "" {
					t.Error("signed out account retained")
				}
			case "claude":
				// Only the status line's own account metadata is evidence.
				want = AccountEvidence{Ref: "account"}
			case "opencodego":
				want = AccountEvidence{}
			default:
				t.Fatal("add the new reader's expected evidence")
			}
			if got := want.AtRead(source, "login", "error", "timeout", now, time.Hour); got != want {
				t.Errorf("during failure: %+v, want %+v", got, want)
			}
			if got := (AccountEvidence{}).AtRead(source, "login", "error", "timeout", now, time.Hour); got.Ref != "" {
				t.Error("failure invented an account")
			}
		})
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
