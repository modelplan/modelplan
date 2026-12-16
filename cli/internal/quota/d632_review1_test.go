// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Review round 1 on #1605 (D632). Invariants:
//   ACT-1: when production selects ZCode's QR sign-in, the activity observer binds to the sign-in's
//          reference, also when an old provider file was classified keyless; when the provider file
//          selects a key, the observer never falls back to the sign-in's reference.
//   PRIV-2: the sign-in's reference binds activity only while the sign-in scope, its Keychain choice
//          and the signed-in account are the ones the good reading was taken under; checked from
//          metadata and ModelPlan's cache only.

func d632SignIn(t *testing.T, provider string) (cache, home, dir string, read func(time.Time)) {
	t.Helper()
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ = os.UserHomeDir()
	dir = writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
	if provider != "" {
		writeZCodeProviders(t, home, provider)
	}
	newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
	cache = t.TempDir()
	read = func(at time.Time) {
		t.Helper()
		lcElapse()
		p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
		_ = RefreshNativeProviders(context.Background(), p, at, []string{"zai"})
		p = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
		_ = ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, at)
	}
	grantZCodeKeychain(t, "allow")
	return
}

func TestD632KeylessProviderFileStillBindsTheSignIn(t *testing.T) {
	t.Cleanup(lcRestart)
	cache, home, _, read := d632SignIn(t, zcodeStaleProviderFiles["no_selection"])
	t0 := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	read(t0)
	now := t0.Add(30 * time.Second)
	row, _ := d632Row(t, cache, now, nil)
	if row == "" || ZCodeSubscription(cache, consent.Capture(), now) != row {
		t.Fatalf("a keyless provider file kept the sign-in's activity unbound: row %q, observer %q", row, ZCodeSubscription(cache, consent.Capture(), now))
	}
	// The provider file now selects a key: that route is chosen and the sign-in's reference is not.
	// Once an admitted scan of the new file finds the key (until then production keeps the sign-in,
	// zcodeProviderCachedKeyless), production selects the key route.
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	read(t0.Add(2 * time.Minute))
	if p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()); p.ZCodeLoginRoute != "provider_key_route" {
		t.Fatalf("setup: production route %q, want the provider-file key route", p.ZCodeLoginRoute)
	}
	if got := ZCodeSubscription(cache, consent.Capture(), now); got == row {
		t.Fatal("the observer fell back to the sign-in's reference while the provider-file key route is selected")
	}
}

func TestD632SignInBindingFollowsKeychainSignOutAndAccount(t *testing.T) {
	for _, step := range []string{"keychain denied", "signed out", "account switched"} {
		t.Run(step, func(t *testing.T) {
			t.Cleanup(lcRestart)
			cache, _, dir, read := d632SignIn(t, "")
			t0 := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
			read(t0)
			now := t0.Add(30 * time.Second)
			old := ZCodeSubscription(cache, consent.Capture(), now)
			if old == "" {
				t.Fatal("setup: no binding after a good sign-in read")
			}
			switch step {
			case "keychain denied":
				grantZCodeKeychain(t, "deny")
			case "signed out":
				if err := os.Remove(filepath.Join(dir, "credentials.json")); err != nil {
					t.Fatal(err)
				}
			case "account switched":
				review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
					profile, _ := json.Marshal(map[string]any{"user_id": "user-other-d632"})
					m["oauth:zai:user_info"] = zcodeTestEncrypt(t, string(profile), zcodeTestSecret)
					m["account-provider:coding-plan:account:zai-individual-coding-plan:account:user-other-d632:api-key"] = zcodeTestEncrypt(t, zcodeAccountCanary+"-other", zcodeTestSecret)
				})
			}
			// Warm cache, no refresh: the old reference binds nothing, before and after the projection looks.
			if got := ZCodeSubscription(cache, consent.Capture(), now); got != "" {
				t.Fatalf("%s: the old sign-in still binds (%q) before the projection", step, got)
			}
			_ = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			if got := ZCodeSubscription(cache, consent.Capture(), now); got != "" {
				t.Fatalf("%s: the old sign-in still binds (%q)", step, got)
			}
			if step == "account switched" {
				// A good read of the new account binds its own reference.
				read(t0.Add(2 * time.Minute))
				got := ZCodeSubscription(cache, consent.Capture(), t0.Add(3*time.Minute))
				if got == "" || got == old {
					t.Fatalf("after a read of the new account: %q (old %q)", got, old)
				}
			}
		})
	}
}
