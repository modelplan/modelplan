// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// D632 (owner, 2026-12-08; b10-owner-147): ZCode signed in by QR scan gets a local subscription
// reference on this Mac like the other routes, so its sessions bind to the ZCode subscription and its
// ring and running line work. The reference is a keyed hash of the account stamp the read already
// resolves (no credential is its basis); withdrawing the sign-in scope stops it binding, and Forget
// erases it.
func TestD632ZCodeSignInGetsALocalReference(t *testing.T) {
	t.Cleanup(lcRestart)
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	key, encoded := zcodeTestKey(t)
	writeZCodeKeychainLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true}, key)
	newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
	grantZCodeKeychain(t, "allow")
	fake := &fakeKeychain{value: encoded}
	t0 := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC) // zcodeQuotaBody's windows are current then
	cache := t.TempDir()
	paths := func() Paths {
		return WithZCodeKeychain(ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), fake.key)
	}
	lcElapse()
	_ = ExecuteScopeRefresh(context.Background(), paths(), consent.ScopeZaiAccountUsageSavedLogin, t0)
	now := t0.Add(30 * time.Second)

	// The activity observer's binding and the row's account name the same subscription.
	ref := ZCodeSubscription(cache, consent.Capture(), now)
	if ref == "" {
		t.Fatal("a ZCode sign-in reading gives its sessions no subscription to bind to")
	}
	if got, _ := d632Row(t, cache, now, nil); got != ref {
		t.Fatalf("the ZCode row's account is %q, the activity binds to %q", got, ref)
	}
	// A ZCode session in progress, bound by the observer to that reference, runs on the ZCode account.
	turn := []rows.ActivityInput{{ToolID: "zai", SubscriptionRef: ref, SessionRef: "0123456789abcdef", BindingVerified: true,
		Phase: rows.ActivityPhaseTool, RecordAt: now.Add(-10 * time.Second), ExpiresAt: now.Add(290 * time.Second)}}
	if _, running := d632Row(t, cache, now, turn); !running {
		t.Fatal("a bound ZCode session in progress does not run on the ZCode account")
	}

	hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return EraseScope(paths(), scope, forget) }}
	apply := func(id string, deny, forget []string) {
		t.Helper()
		s, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		request := consent.Grant{RequestID: id, ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
			ConsentTextVersion: consent.TextVersion, Deny: deny, Forget: forget}
		if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
			t.Fatal(err)
		}
	}
	// Withdrawing the sign-in scope: nothing binds to it any more.
	apply("d632-deny", []string{consent.ScopeZaiAccountUsageSavedLogin}, nil)
	if got := ZCodeSubscription(cache, consent.Capture(), now); got != "" {
		t.Fatalf("a withdrawn sign-in still binds: %q", got)
	}
	// Forget erases the reference itself.
	apply("d632-forget", nil, []string{consent.ScopeZaiAccountUsageSavedLogin})
	if basis := subscriptionBasisOf(cache, ref); basis != "" {
		t.Fatalf("Forget kept the sign-in's reference (basis %q)", basis)
	}
}

func d632Row(t *testing.T, cache string, at time.Time, activity []rows.ActivityInput) (string, bool) {
	t.Helper()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	r := ReadPermitted(p, at)
	in := rows.Input{Now: at, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "zai", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "zai", Generation: 1, State: rows.ConsentAllowed}}}
	AppendManagedRows(&in, p)
	AppendReportRows(&in, r, false)
	in.ZaiSubscriptionEstablished = r.ZaiSubscriptionEstablished
	in.Established = r.Established
	in.Activities = activity
	for _, row := range rows.Build(in).Rows {
		if row.ID == "zai" {
			for _, a := range row.Accounts {
				if a.SubscriptionRef != nil && a.ValueState == rows.ValueStateCurrent {
					running := false
					for _, v := range a.Activity {
						running = running || v.WorkingAt(at)
					}
					return *a.SubscriptionRef, running
				}
			}
		}
	}
	return "", false
}
