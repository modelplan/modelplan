// SPDX-License-Identifier: MIT
package rows

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/providerdesc"
)

// D943 (#2990): one table gives every code one class, and a code without a class fails here.
func TestD943EveryCodeHasOneClass(t *testing.T) {
	classes := map[Class]bool{ClassReading: true, ClassUserMustAct: true, ClassNothingToDo: true, ClassNotApplicable: true}
	for code, outcome := range outcomes {
		if !classes[outcome.Class] {
			t.Errorf("%s: class %q", code, outcome.Class)
		}
		if outcome.State == StateFresh && outcome.Class != ClassReading {
			t.Errorf("%s: a reading with the class %q", code, outcome.Class)
		}
	}
	for key, code := range signalCodes {
		if code != "" && !classes[outcomes[code].Class] {
			t.Errorf("%s %s: code %q has no class", key.Channel, key.Value, code)
		}
	}
}

// d943Row is one tool whose last read failed with the code.
func d943Row(t *testing.T, tool, code string, consent Consent, before ...string) Row {
	t.Helper()
	in := Input{Now: testNow, ConsentGeneration: 7,
		Catalogue: []CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
		Consents:  []ConsentRecord{{ToolID: tool, Generation: 7, State: consent}},
		Profiles: []ProfileState{{ToolID: tool, ProfileKey: "p", LatestAttempt: AttemptResultFailed, AttemptedAt: ptr(testNow),
			LastFailure: &FailureInput{Code: code, At: ptr(testNow)}}}}
	if before != nil {
		in.Established = map[string]Established{tool: {SubscriptionRefs: before}}
	}
	out := Build(in)
	if err := Validate(in, out); err != nil {
		t.Fatalf("%s, %s: %v", tool, code, err)
	}
	return rowByID(t, out, tool)
}

// Every tool of the catalogue with every failure a reader reports: only a cause that needs the user keeps the place of a
// subscription that was read before, with "?". Nothing else has a place, and Settings lists every one of them.
func TestD943TheClassAloneDecidesThePlace(t *testing.T) {
	const ref = "00000000000000a1"
	seen := map[Class]int{}
	for _, provider := range providerdesc.All().Providers {
		for key := range signalCodes {
			if key.Channel != SignalError {
				continue
			}
			class := outcomes[signalCodes[key]].Class
			seen[class]++
			for _, tc := range []struct {
				name    string
				consent Consent
				before  []string
				place   bool
			}{
				{"read before", ConsentAllowed, []string{ref}, class == ClassUserMustAct},
				{"never read", ConsentAllowed, nil, false},
				{"switched off", ConsentDenied, []string{ref}, false},
				{"no permission given yet", ConsentUnset, []string{ref}, false},
			} {
				where := provider.ID + ", " + key.Value + " (" + string(class) + "), " + tc.name
				row := d943Row(t, provider.ID, key.Value, tc.consent, tc.before...)
				if hasSurface(row, SurfaceDock) != tc.place || !hasSurface(row, SurfaceSettings) {
					t.Errorf("%s: surfaces %v, want a place: %t", where, row.Surfaces, tc.place)
					continue
				}
				if !tc.place {
					continue
				}
				if len(row.Accounts) != 1 {
					t.Errorf("%s: %+v", where, row.Accounts)
					continue
				}
				a := row.Accounts[0]
				if a.SubscriptionRef == nil || *a.SubscriptionRef != ref || a.ValueState != ValueStateNone || len(a.Windows) != 0 ||
					a.LastFailure == nil || a.QuotaDisplay[0].State != QuotaStateFailed {
					t.Errorf("%s: no \"?\" with the reference it had: %+v", where, a)
				}
			}
		}
	}
	for _, class := range []Class{ClassUserMustAct, ClassNothingToDo, ClassNotApplicable} {
		if seen[class] == 0 {
			t.Errorf("no failure of the class %s was tried", class)
		}
	}
}

// Failed reads that name no account: they fill the places that were read before, never one more, and give no place beside a
// readable account to a tool that only has no information.
func TestD943AReadWithoutAnAccountAddsNoPlace(t *testing.T) {
	a, b := "00000000000000a1", "00000000000000b2"
	at := ptr(testNow.Add(-time.Minute))
	for _, tc := range []struct {
		name, code string
		before     []string
		want       []string
	}{
		{"both were read before", "http_401", []string{a, b}, []string{b}},
		{"only the readable one was read before", "http_401", []string{a}, nil},
		{"no network", "network", []string{a, b}, nil},
	} {
		in := Input{Now: testNow, ConsentGeneration: 7,
			Catalogue:   []CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
			Consents:    []ConsentRecord{{ToolID: "claude", Generation: 7, State: ConsentAllowed}},
			Established: map[string]Established{"claude": {SubscriptionRefs: tc.before}},
			Profiles: []ProfileState{{ToolID: "claude", ProfileKey: "a", LatestAttempt: AttemptResultSucceeded, AttemptedAt: at, ObservedAt: at, WithinFreshness: true, FreshUntil: ptr(testNow.Add(time.Hour))},
				{ToolID: "claude", ProfileKey: "b", LatestAttempt: AttemptResultFailed, AttemptedAt: ptr(testNow), LastFailure: &FailureInput{Code: tc.code, At: ptr(testNow)}}},
			Accounts: []AccountInput{{ToolID: "claude", ProfileKey: "a", Route: RouteSavedLoginAPI, SubscriptionRef: &a,
				Windows: []WindowInput{{Kind: "weekly", DurationSeconds: ptr(int64(604800)), RemainingPercent: ptr(40.0), ResetsAt: ptr(testNow.Add(time.Hour)), ObservedAt: at}}}}}
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		row, places := rowByID(t, out, "claude"), []string(nil)
		for _, account := range row.Accounts {
			if account.QuotaDisplay[0].State == QuotaStateFailed {
				places = append(places, *account.SubscriptionRef)
			}
		}
		if len(row.Accounts) != 2 || !slices.Equal(places, tc.want) {
			t.Errorf("%s: places %v, want %v: %+v", tc.name, places, tc.want, row.Accounts)
		}
	}
	// Nothing proved an account before: one place, without a reference.
	if row := d943Row(t, "claude", "http_401", ConsentAllowed, []string{}...); len(row.Accounts) != 1 || row.Accounts[0].SubscriptionRef != nil || row.Accounts[0].QuotaDisplay[0].State != QuotaStateFailed {
		t.Errorf("no account was proven: %+v", row.Accounts)
	}
}

// Two accounts of one tool: each follows its own cause, also while the other one is readable.
func TestD943EachAccountFollowsItsOwnCause(t *testing.T) {
	a, b, unknown := "00000000000000a1", "00000000000000b2", "00000000000000c3"
	at := ptr(testNow.Add(-time.Minute))
	places := func(code string) (refs []string, placeholders []string) {
		failed := func(key string) ProfileState {
			return ProfileState{ToolID: "claude", ProfileKey: key, LatestAttempt: AttemptResultFailed, AttemptedAt: ptr(testNow), LastFailure: &FailureInput{Code: code, At: ptr(testNow)}}
		}
		in := Input{Now: testNow, ConsentGeneration: 7,
			Catalogue:   []CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
			Consents:    []ConsentRecord{{ToolID: "claude", Generation: 7, State: ConsentAllowed}},
			Established: map[string]Established{"claude": {SubscriptionRefs: []string{a, b}}},
			Profiles: []ProfileState{{ToolID: "claude", ProfileKey: "a", LatestAttempt: AttemptResultSucceeded, AttemptedAt: at, ObservedAt: at, WithinFreshness: true, FreshUntil: ptr(testNow.Add(time.Hour))},
				failed("b"), failed("c")},
			Accounts: []AccountInput{
				{ToolID: "claude", ProfileKey: "a", Route: RouteSavedLoginAPI, SubscriptionRef: &a, Windows: []WindowInput{{Kind: "five_hour", DurationSeconds: ptr(int64(18000)), RemainingPercent: ptr(75.0), ResetsAt: ptr(testNow.Add(time.Hour)), ObservedAt: at}}},
				{ToolID: "claude", ProfileKey: "b", Route: RouteSavedLoginAPI, SubscriptionRef: &b},
				{ToolID: "claude", ProfileKey: "c", Route: RouteSavedLoginAPI, SubscriptionRef: &unknown}}}
		p := Build(in)
		if err := Validate(in, p); err != nil {
			t.Fatal(err)
		}
		for _, account := range rowByID(t, p, "claude").Accounts {
			refs = append(refs, *account.SubscriptionRef)
			if account.QuotaDisplay[0].State == QuotaStateFailed {
				placeholders = append(placeholders, *account.SubscriptionRef)
			}
		}
		return refs, placeholders
	}
	if refs, got := places("http_401"); len(refs) != 3 || len(got) != 1 || got[0] != b {
		t.Fatalf("one readable, one refused: %v, places %v; only the account that was read before has one", refs, got)
	}
	if refs, got := places("network"); len(refs) != 3 || len(got) != 0 {
		t.Fatalf("one readable, one without a network: %v, places %v", refs, got)
	}
	row := d943Row(t, "claude", "http_401", ConsentAllowed, a, b)
	if len(row.Accounts) != 2 || *row.Accounts[0].SubscriptionRef != a || *row.Accounts[1].SubscriptionRef != b {
		t.Fatalf("both refused: %+v", row.Accounts)
	}
}

// A kept reading after a failure that asks nothing of the user is an old number, not a "?". It is still not counted as usable.
func TestD943AKeptReadingStaysAnOldNumber(t *testing.T) {
	ref, at := "00000000000000a1", ptr(testNow.Add(-2*time.Hour))
	for code, want := range map[string]QuotaState{"runtime_missing": QuotaStateStale, "closed": QuotaStateStale, "timeout": QuotaStateStale, "network": QuotaStateStale, "http_5xx": QuotaStateStale, "http_401": QuotaStateFailed} {
		in := Input{Now: testNow, ConsentGeneration: 7,
			Catalogue: []CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
			Consents:  []ConsentRecord{{ToolID: "claude", Generation: 7, State: ConsentAllowed}},
			Profiles: []ProfileState{{ToolID: "claude", ProfileKey: "p", LatestAttempt: AttemptResultFailed, AttemptedAt: ptr(testNow), ObservedAt: at,
				LastFailure: &FailureInput{Code: code, At: ptr(testNow)}}},
			Accounts: []AccountInput{{ToolID: "claude", ProfileKey: "p", Route: RouteSavedLoginAPI, SubscriptionRef: &ref,
				Windows: []WindowInput{{Kind: "weekly", DurationSeconds: ptr(int64(604800)), RemainingPercent: ptr(40.0), ResetsAt: ptr(testNow.Add(time.Hour)), ObservedAt: at}}}}}
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatalf("%s: %v", code, err)
		}
		timeline := rowByID(t, out, "claude").Accounts[0].QuotaDisplay
		if first := timeline[0]; first.State != want || len(first.Windows) != 1 || first.Available || first.ReadingUsable {
			t.Errorf("%s: %+v, want %s", code, first, want)
		}
		// After its reset the old number is gone, and so is the reason to show the place.
		if last := timeline[len(timeline)-1]; want == QuotaStateStale && last.State != QuotaStateNone {
			t.Errorf("%s: after the reading ran out: %+v", code, last)
		}
	}
}

// A reading whose last window has reset leaves no number. A cause the user must act on still keeps the place with "?";
// after any other failure there is none.
func TestD943AnExpiredReadingKeepsThePlaceOnlyWhenTheUserMustAct(t *testing.T) {
	ref, at := "00000000000000a1", ptr(testNow.Add(-288*time.Hour))
	for _, tc := range []struct {
		name, code string
		ref        *string
		before     []string
		place      bool
	}{
		{"expired sign-in", "login_expired", &ref, []string{ref}, true},
		{"expired sign-in, no account proven", "login_expired", nil, []string{}, true},
		{"no network", "network", &ref, []string{ref}, false},
		{"no network, no account proven", "network", nil, []string{}, false},
	} {
		in := Input{Now: testNow, ConsentGeneration: 7,
			Catalogue:   []CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
			Consents:    []ConsentRecord{{ToolID: "claude", Generation: 7, State: ConsentAllowed}},
			Established: map[string]Established{"claude": {SubscriptionRefs: tc.before}},
			Profiles: []ProfileState{{ToolID: "claude", ProfileKey: "p", LatestAttempt: AttemptResultFailed, AttemptedAt: ptr(testNow), ObservedAt: at,
				LastFailure: &FailureInput{Code: tc.code, At: ptr(testNow)}}},
			Accounts: []AccountInput{{ToolID: "claude", ProfileKey: "p", Route: RouteSavedLoginAPI, SubscriptionRef: tc.ref, ExpiredQuotaReading: true}}}
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		row := rowByID(t, out, "claude")
		if hasSurface(row, SurfaceDock) != tc.place {
			t.Errorf("%s: surfaces %v, want a place: %t", tc.name, row.Surfaces, tc.place)
			continue
		}
		if tc.place && (len(row.Accounts) != 1 || !row.Accounts[0].keepsPlace || row.Accounts[0].QuotaDisplay[0].State != QuotaStateFailed) {
			t.Errorf("%s: want one placeholder: %+v", tc.name, row.Accounts)
		}
		// The next projection tells of the same failed read, not of a newer one.
		in.Now = testNow.Add(time.Minute)
		if later := rowByID(t, Build(in), "claude"); tc.place && !later.Accounts[0].LastFailure.At.Equal(testNow) {
			t.Errorf("%s: the failed read moved to %v", tc.name, later.Accounts[0].LastFailure.At)
		}
	}
}

// #3081: a refused link vetoes the read, so no value is exported, and the user must act. A subscription read before keeps
// its place with "?"; one never read, one switched off and a veto that asks nothing of the user keep none.
func TestD943ALinkedFileVetoKeepsThePlaceOfAReadSubscription(t *testing.T) {
	ref := "00000000000000a1"
	for _, tc := range []struct {
		name, veto string
		consent    Consent
		before     []string
		place      bool
	}{
		{"read before", "file-linked", ConsentAllowed, []string{ref}, true},
		{"never read", "file-linked", ConsentAllowed, nil, false},
		{"switched off", "file-linked", ConsentDenied, []string{ref}, false},
		{"no key", "no-key", ConsentAllowed, []string{ref}, false},
	} {
		in := Input{Now: testNow, ConsentGeneration: 7,
			Catalogue:  []CatalogueEntry{{ToolID: "zai", Detected: true, ReaderExists: true}},
			Consents:   []ConsentRecord{{ToolID: "zai", Generation: 7, State: tc.consent}},
			Admissions: []Admission{{ToolID: "zai", Veto: tc.veto}}}
		if tc.before != nil {
			in.Established = map[string]Established{"zai": {SubscriptionRefs: tc.before}}
		}
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		row := rowByID(t, out, "zai")
		if hasSurface(row, SurfaceDock) != tc.place {
			t.Errorf("%s: %s, surfaces %v, want a place: %t", tc.name, row.Reason.Code, row.Surfaces, tc.place)
			continue
		}
		if tc.place && (len(row.Accounts) != 1 || *row.Accounts[0].SubscriptionRef != ref || row.Accounts[0].ValueState != ValueStateNone ||
			row.Accounts[0].QuotaDisplay[0].State != QuotaStateFailed || row.Accounts[0].LastFailure.Code != CodeFileLinked) {
			t.Errorf("%s: want one \"?\" for the linked file: %+v", tc.name, row.Accounts)
		}
	}
}

// A tool that is only not open says so, asks for no action and is not in the summary of tools that wait for the user.
func TestD943AToolThatIsNotOpenIsNoError(t *testing.T) {
	apps := 0
	for _, tool := range titles {
		row := d943Row(t, tool.ID, "runtime_missing", ConsentAllowed)
		if !tool.NeedsApp {
			if strings.Contains(row.NextStep.Text.EN, "to read the quota") {
				t.Errorf("%s: %+v", tool.ID, row.NextStep)
			}
			continue
		}
		apps++
		if row.Reason.Text.EN != tool.EN+" is not open" || row.NextStep.Text.EN != "Open "+tool.EN+" to read the quota" || row.NextStep.Action != ActionNone {
			t.Errorf("%s: %+v, %+v", tool.ID, row.Reason, row.NextStep)
		}
		if step, names := summaryActionNeeded([]Row{row}); step != nil || len(names) != 0 {
			t.Errorf("%s: the summary asks for it: %+v %v", tool.ID, step, names)
		}
	}
	if apps == 0 {
		t.Error("no tool is read from its running app")
	}
}
