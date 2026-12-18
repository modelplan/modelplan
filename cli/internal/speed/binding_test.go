package speed

import "testing"

func TestApplyBinding(t *testing.T) {
	for _, policy := range []BindingPolicy{AccountAtRead, RecordCarriesAccount, NoAccount} {
		for _, reason := range []BindingReason{SignedOutAtRead, TwoAccounts, BeforeCutoff, ImportedWithoutSession} {
			if ref, got := ApplyBinding(policy, "", reason, "account", false); ref != "" || got != reason {
				t.Fatalf("%s lost sticky reason %s: %q %q", policy, reason, ref, got)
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
		{NoAccount, "", "a", false, "", ImportedWithoutSession},
	} {
		if ref, reason := ApplyBinding(tc.policy, tc.previous, "", tc.candidate, tc.cutoff); ref != tc.ref || reason != tc.reason {
			t.Fatalf("%+v: %q %q", tc, ref, reason)
		}
	}
}
