// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

// D942 (#2990): a subscription that is on and was read before on this Mac keeps its place on the widget,
// the Glance and the Deck (the Dock surface) and shows "?". Never read, or signed out, it is only in
// Settings and the menu. The rule is the same for every tool.
func TestD942ReadBeforeKeepsThePlaceForEveryTool(t *testing.T) {
	const ref = "00000000000000a1"
	for _, id := range []string{"claude", "codex", "kiro", "kimi", "cursor", "zai"} {
		for _, tc := range []struct {
			name, code string
			before     bool
			consent    Consent
			place      bool
		}{
			{"read before, failed read", "network", true, ConsentAllowed, true},
			{"read before, login refused", "expired", true, ConsentAllowed, true},
			{"never read", "network", false, ConsentAllowed, false},
			{"signed out, read before", "not_signed_in", true, ConsentAllowed, false},
			{"signed out, never read", "not_signed_in", false, ConsentAllowed, false},
			{"turned off, read before", "network", true, ConsentDenied, false},
		} {
			in := Input{Now: testNow, ConsentGeneration: 7,
				Catalogue: []CatalogueEntry{{ToolID: id, Detected: true, ReaderExists: true}},
				Consents:  []ConsentRecord{{ToolID: id, Generation: 7, State: tc.consent}},
				Profiles: []ProfileState{{ToolID: id, ProfileKey: "p", LatestAttempt: AttemptResultFailed, AttemptedAt: ptr(testNow),
					LastFailure: &FailureInput{Code: tc.code, At: ptr(testNow)}}}}
			if tc.before {
				in.Established = map[string]Established{id: {SubscriptionRefs: []string{ref}}}
			}
			out := Build(in)
			if err := Validate(in, out); err != nil {
				t.Fatalf("%s, %s: %v", id, tc.name, err)
			}
			row := rowByID(t, out, id)
			if hasSurface(row, SurfaceDock) != tc.place || !hasSurface(row, SurfaceSettings) {
				t.Errorf("%s, %s: surfaces %v, want a place: %t (%s)", id, tc.name, row.Surfaces, tc.place, row.Reason.Code)
				continue
			}
			if !tc.place {
				continue
			}
			if len(row.Accounts) != 1 {
				t.Fatalf("%s, %s: %+v", id, tc.name, row.Accounts)
			}
			a := row.Accounts[0]
			if a.SubscriptionRef == nil || *a.SubscriptionRef != ref || a.ValueState != ValueStateNone || len(a.Windows) != 0 ||
				a.LastFailure == nil || a.QuotaDisplay[0].State != QuotaStateFailed {
				t.Errorf("%s, %s: no \"?\" with the reference it had: %+v", id, tc.name, a)
			}
		}
	}
}

// Two accounts of one tool: each keeps its own place, also while the other one is readable.
func TestD942EachAccountKeepsItsOwnPlace(t *testing.T) {
	a, b, unknown := "00000000000000a1", "00000000000000b2", "00000000000000c3"
	failed := func(key string) ProfileState {
		return ProfileState{ToolID: "claude", ProfileKey: key, LatestAttempt: AttemptResultFailed, AttemptedAt: ptr(testNow), LastFailure: &FailureInput{Code: "network", At: ptr(testNow)}}
	}
	in := Input{Now: testNow, ConsentGeneration: 7,
		Catalogue:   []CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
		Consents:    []ConsentRecord{{ToolID: "claude", Generation: 7, State: ConsentAllowed}},
		Profiles:    []ProfileState{failed("a"), failed("b")},
		Established: map[string]Established{"claude": {SubscriptionRefs: []string{a, b}}}}
	refs := func() (out []string, placeholders int) {
		p := Build(in)
		if err := Validate(in, p); err != nil {
			t.Fatal(err)
		}
		for _, account := range rowByID(t, p, "claude").Accounts {
			out = append(out, *account.SubscriptionRef)
			if account.Route == RouteUnknown && account.ValueState == ValueStateNone {
				placeholders++
			}
		}
		return out, placeholders
	}
	if got, placeholders := refs(); len(got) != 2 || got[0] != a || got[1] != b || placeholders != 2 {
		t.Fatalf("both failed: %v, %d placeholders", got, placeholders)
	}
	at := ptr(testNow.Add(-time.Minute))
	in.Profiles = []ProfileState{{ToolID: "claude", ProfileKey: "a", LatestAttempt: AttemptResultSucceeded, AttemptedAt: at, ObservedAt: at, WithinFreshness: true, FreshUntil: ptr(testNow.Add(time.Hour))}, failed("b"), failed("c")}
	in.Accounts = []AccountInput{
		{ToolID: "claude", ProfileKey: "a", Route: RouteSavedLoginAPI, SubscriptionRef: &a, Windows: []WindowInput{{Kind: "five_hour", DurationSeconds: ptr(int64(18000)), RemainingPercent: ptr(75.0), ResetsAt: ptr(testNow.Add(time.Hour)), ObservedAt: at}}},
		{ToolID: "claude", ProfileKey: "b", Route: RouteSavedLoginAPI, SubscriptionRef: &b},
		{ToolID: "claude", ProfileKey: "c", Route: RouteSavedLoginAPI, SubscriptionRef: &unknown}}
	if got, placeholders := refs(); len(got) != 3 || placeholders != 1 {
		t.Fatalf("one readable: %v, %d placeholders; only the account read before is one", got, placeholders)
	}
}
