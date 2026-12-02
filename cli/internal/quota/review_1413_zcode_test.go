// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Review of #1413 (macrevb round 1, b8-owner-61). Each test drives the production paths, reader,
// report and rows with synthetic fixtures; no owner data.

// review1413KeychainSetup: ZCode's QR sign-in in a Keychain-bound store, one good read at t0, then
// ZCode reseals the same account's values (the projection cannot open them: an unresolved stamp).
func review1413KeychainSetup(t *testing.T) (cache, dir string, key []byte, fake *fakeKeychain, fault func(lcFault), read func(time.Time), t0 time.Time) {
	t.Helper()
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	var encoded string
	key, encoded = zcodeTestKey(t)
	dir = writeZCodeKeychainLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true}, key)
	newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
	fault = lcHTTPFaults(t)
	grantZCodeKeychain(t, "allow")
	fake = &fakeKeychain{value: encoded}
	t0 = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache = t.TempDir()
	read = func(at time.Time) {
		t.Helper()
		lcElapse()
		p := WithZCodeKeychain(ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), fake.key)
		_ = ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, at)
	}
	read(t0)
	if s := b861Observe(t, cache, "good read", t0.Add(time.Minute)); len(s.Accounts) != 1 || s.Accounts[0].Windows == 0 {
		t.Fatalf("fixture: no good reading: %+v", s)
	}
	review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
		profile, _ := json.Marshal(map[string]any{"user_id": zcodeIdentityCanary})
		m["oauth:zai:user_info"] = zcodeTestEncryptV2(t, string(profile), key)
	})
	if r := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()).ZCodeLoginRoute; r != "selected_unresolved" {
		t.Fatalf("fixture: the reseal left route %q, want selected_unresolved", r)
	}
	return
}

func review1413Held(t *testing.T, cache, step string, at time.Time) b861Step {
	t.Helper()
	s := b861Observe(t, cache, step, at)
	b861Visible(t, s)
	if len(s.Accounts) != 1 || s.Accounts[0].Windows == 0 || s.Accounts[0].ValueState != "retained" {
		t.Fatalf("%s: the last reading is not kept, stale: %+v", step, s)
	}
	return s
}

func review1413NoReading(t *testing.T, cache, step string, at time.Time) {
	t.Helper()
	s := b861Observe(t, cache, step, at)
	b861Visible(t, s)
	for _, a := range s.Accounts {
		if a.Windows != 0 {
			t.Fatalf("%s: the previous reading is shown: %+v", step, s)
		}
	}
}

// macrevb-1413-2: after a reseal, the settling read fails at the Keychain operation, before it can
// resolve the account. Nothing proves another account, so the same stale reading stays under the
// original admission until its 24 h keep ends. Expiry, an explicit withdrawal and a resolved switch
// still suppress it.
func TestReview1413KeychainFailureBeforeResolutionKeepsReading(t *testing.T) {
	t.Run("kept", func(t *testing.T) {
		t.Cleanup(lcRestart)
		cache, _, _, fake, _, read, t0 := review1413KeychainSetup(t)
		before := review1413Held(t, cache, "store resealed", t0.Add(2*time.Minute))
		fake.status = "timeout" // the Keychain is briefly unavailable
		calls := fake.calls.Load()
		read(t0.Add(3 * time.Minute))
		if fake.calls.Load() == calls {
			t.Fatal("the settling read never reached the Keychain operation")
		}
		if r := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()).ZCodeLoginRoute; r != "selected_unresolved" {
			t.Fatalf("the failed Keychain operation resolved the account (route %q)", r)
		}
		after := review1413Held(t, cache, "keychain failed", t0.Add(4*time.Minute))
		if after.Accounts[0].Windows != before.Accounts[0].Windows {
			t.Fatalf("the kept reading changed: %+v -> %+v", before, after)
		}
		review1413Held(t, cache, "keychain failed, 90 minutes later", t0.Add(90*time.Minute))
		review1413NoReading(t, cache, "keep expired", t0.Add(25*time.Hour))
	})
	t.Run("withdrawn", func(t *testing.T) {
		t.Cleanup(lcRestart)
		cache, _, _, fake, _, read, t0 := review1413KeychainSetup(t)
		fake.status = "timeout"
		read(t0.Add(3 * time.Minute))
		review1413Held(t, cache, "keychain failed", t0.Add(4*time.Minute))
		s, _ := consent.EnsureStore(consent.Path())
		if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "review-1413-withdraw", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeZaiAccountUsageSavedLogin}}, consent.GrantHooks{Cleanup: func(string, bool) error { return nil }}); err != nil {
			t.Fatal(err)
		}
		lcRestart()
		r := ReadPermitted(ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), t0.Add(5*time.Minute))
		for _, a := range r.Accounts {
			if strings.Contains(a.Source, "zai") && len(a.Windows) != 0 {
				t.Fatalf("a withdrawn sign-in still shows its reading: %+v", a)
			}
		}
	})
	t.Run("resolved switch", func(t *testing.T) {
		t.Cleanup(lcRestart)
		cache, dir, key, fake, fault, read, t0 := review1413KeychainSetup(t)
		fake.status = "timeout"
		read(t0.Add(3 * time.Minute))
		review1413Held(t, cache, "keychain failed", t0.Add(4*time.Minute))
		// Another account signs in; the Keychain answers again and the read resolves it, then its quota
		// request fails. The previous account's numbers never show.
		other := "review-1413-other"
		review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
			for k := range m {
				delete(m, k)
			}
			profile, _ := json.Marshal(map[string]any{"user_id": other})
			m["oauth:zai:user_info"] = zcodeTestEncryptV2(t, string(profile), key)
			m["account-provider:coding-plan:account:zai-individual-coding-plan:account:"+other+":api-key"] = zcodeTestEncryptV2(t, "key-of-"+other, key)
		})
		fake.status = ""
		fault(lcHTTP5xx)
		read(t0.Add(6 * time.Minute))
		review1413NoReading(t, cache, "resolved switch", t0.Add(7*time.Minute))
	})
}

// macrevb-1413-1: a moved ZCode route generation is planned at the one-minute floor by the desktop
// planner (PlanScopeRefresh) and the CLI due check (NativeDue), not behind the old deadlines, and the
// executor then sends the request. One read per generation: the settled generation is not re-read early.
func TestReview1413GenerationRetryReachesTheExecutor(t *testing.T) {
	t.Run("provider file", func(t *testing.T) {
		t.Cleanup(lcRestart)
		isolateHome(t)
		t.Setenv("Z_AI_API_KEY", "")
		t.Setenv("MODELPLAN_HISTORY", "off")
		home, _ := os.UserHomeDir()
		writeZCodeProviders(t, home, zcodeTemplateProvider)
		t0 := time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour)
		var hits atomic.Int32
		var failing atomic.Bool
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			if failing.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			_, _ = w.Write([]byte(b861Quota(t0)))
		}))
		t.Cleanup(server.Close)
		useClient(t, server, "api.z.ai")
		cache := t.TempDir()
		scope := consent.ScopeZaiAccountUsageAPIKey
		paths := func() Paths { return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()) }
		bump := 0
		rewrite := func() {
			t.Helper()
			file := ZCodeProviderConfig(home)
			b, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, b, 0o600); err != nil {
				t.Fatal(err)
			}
			bump++
			later := time.Now().Add(time.Duration(bump) * 3 * time.Second)
			_ = os.Chtimes(file, later, later)
			lcRestart()
		}
		// planned runs the planner at now and, when it is due, the executor at the planned time, as
		// the app scheduler does; it reports whether a request reached the server.
		planned := func(step string, now time.Time, wantAt time.Time) {
			t.Helper()
			lcElapse()
			plan, err := PlanScopeRefresh(paths(), scope, now)
			if err != nil || !plan.Admitted || !plan.BudgetKnown {
				t.Fatalf("%s: plan %+v err %v", step, plan, err)
			}
			if !plan.At.Equal(wantAt.UTC()) {
				t.Fatalf("%s: planned at %s, want %s", step, plan.At, wantAt.UTC())
			}
			if due := NativeDue(paths(), plan.At); !due {
				t.Fatalf("%s: NativeDue false at the planned time", step)
			}
			before := hits.Load()
			if err := ExecuteScopeRefresh(context.Background(), paths(), scope, plan.At); err != nil {
				t.Fatalf("%s: %v", step, err)
			}
			if hits.Load() == before {
				t.Fatalf("%s: the planned read sent no request", step)
			}
		}
		if err := ExecuteScopeRefresh(context.Background(), paths(), scope, t0); err != nil {
			t.Fatal(err)
		}
		// After a good read: rewritten two minutes later, inside the ten-minute budget.
		rewrite()
		planned("rewrite after a good read", t0.Add(2*time.Minute), t0.Add(2*time.Minute))
		// The settled generation is not re-read early.
		if plan, _ := PlanScopeRefresh(paths(), scope, t0.Add(4*time.Minute)); !plan.At.After(t0.Add(4 * time.Minute)) {
			t.Fatalf("the settled generation is read again early (planned %s)", plan.At)
		}
		if NativeDue(paths(), t0.Add(4*time.Minute)) {
			t.Fatal("NativeDue: the settled generation is read again early")
		}
		// After a failed read: its back-off does not hold the next generation's read.
		failing.Store(true)
		rewrite()
		planned("rewrite, the read fails", t0.Add(5*time.Minute), t0.Add(5*time.Minute))
		rewrite()
		// Thirty seconds later: the one-minute floor, not the failure back-off.
		planned("rewrite after a failed read", t0.Add(5*time.Minute+30*time.Second), t0.Add(6*time.Minute))
	})
	t.Run("sign-in reseal", func(t *testing.T) {
		t.Cleanup(lcRestart)
		cache, _, _, fake, _, _, t0 := review1413KeychainSetup(t)
		scope := consent.ScopeZaiAccountUsageSavedLogin
		paths := func() Paths {
			return WithZCodeKeychain(ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), fake.key)
		}
		now := t0.Add(2 * time.Minute)
		plan, err := PlanScopeRefresh(paths(), scope, now)
		if err != nil || !plan.Admitted || plan.At.After(now) {
			t.Fatalf("reseal: planned %+v (err %v), want now", plan, err)
		}
		if !NativeDue(paths(), now) {
			t.Fatal("reseal: NativeDue false")
		}
		calls := fake.calls.Load()
		lcElapse()
		if err := ExecuteScopeRefresh(context.Background(), paths(), scope, plan.At); err != nil {
			t.Fatal(err)
		}
		if fake.calls.Load() == calls {
			t.Fatal("reseal: the planned read never ran")
		}
		review1413Settled(t, cache, paths, scope, t0.Add(4*time.Minute))
	})
}

// macrevb-1413-6: the settling read resolved the sealed store's account; that attempt counts for the
// resolved generation, so no extra read follows at the one-minute floor.
func review1413Settled(t *testing.T, cache string, paths func() Paths, scope string, now time.Time) {
	t.Helper()
	if r := paths().ZCodeLoginRoute; r != "selected" {
		t.Fatalf("the settling read did not resolve the account (route %q)", r)
	}
	if s := b861Observe(t, cache, "settled", now); len(s.Accounts) != 1 || s.Accounts[0].Windows == 0 || s.Accounts[0].ValueState == "retained" {
		t.Fatalf("settled: %+v", s)
	}
	if plan, _ := PlanScopeRefresh(paths(), scope, now); !plan.At.After(now) {
		t.Fatalf("an extra read follows the settled generation (planned %s)", plan.At)
	}
	if zcodeGenerationRetryDue(paths(), now) {
		t.Fatal("zcodeGenerationRetryDue after the settled read")
	}
}

// macrevb-1413-3: an established QR sign-in (no provider file) whose route is skipped for one
// projection reports the specific cause through the normal report and rows, not unsupported_login,
// and Doctor names the branch.
func TestReview1413SkippedSignInCauseWinsOverNoProviderFile(t *testing.T) {
	setup := func(t *testing.T) (cache, dir string, t0 time.Time) {
		t.Helper()
		isolateHome(t)
		t.Setenv("Z_AI_API_KEY", "")
		t.Setenv("MODELPLAN_HISTORY", "off")
		home, _ := os.UserHomeDir()
		dir = writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
		newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
		grantZCodeKeychain(t, "allow")
		t0 = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
		cache = t.TempDir()
		if _, err := os.Lstat(ZCodeProviderConfig(home)); !os.IsNotExist(err) {
			t.Fatal("fixture: a provider file exists")
		}
		lcElapse()
		if err := ExecuteScopeRefresh(context.Background(), ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), consent.ScopeZaiAccountUsageSavedLogin, t0); err != nil {
			t.Fatal(err)
		}
		if s := b861Observe(t, cache, "good read", t0.Add(time.Minute)); len(s.Accounts) != 1 || s.Accounts[0].Windows == 0 {
			t.Fatalf("fixture: no good reading: %+v", s)
		}
		lcRestart()
		return
	}
	check := func(t *testing.T, cache, route, code string, at time.Time) {
		t.Helper()
		p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
		if p.ZCodeLoginRoute != route || p.ZCodeLoginSkipped != code {
			t.Fatalf("doctor branch %q (skipped %q), want %q (%q)", p.ZCodeLoginRoute, p.ZCodeLoginSkipped, route, code)
		}
		r := ReadPermitted(p, at)
		var got SourceStatus
		for _, s := range r.Sources {
			if s.Source == "native:zai" {
				got = s
			}
		}
		if got.ErrorCode != code {
			t.Fatalf("report cause %+v, want %s", got, code)
		}
		s := b861Observe(t, cache, route, at)
		b861Visible(t, s)
		for _, a := range s.Accounts {
			if a.Windows == 0 && a.LastFailure != code {
				t.Fatalf("row cause %q, want %s: %+v", a.LastFailure, code, s)
			}
		}
	}
	t.Run("file missing", func(t *testing.T) {
		t.Cleanup(lcRestart)
		cache, dir, t0 := setup(t)
		if err := os.Remove(filepath.Join(dir, "setting.json")); err != nil {
			t.Fatal(err)
		}
		check(t, cache, "login_file_missing:setting.json", "file_missing", t0.Add(2*time.Minute))
	})
	t.Run("folder not local", func(t *testing.T) {
		t.Cleanup(lcRestart)
		cache, dir, t0 := setup(t)
		real := dir + ".real"
		if err := os.Rename(dir, real); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(real, dir); err != nil {
			t.Fatal(err)
		}
		check(t, cache, "login_dir_not_local", "file_unreadable", t0.Add(2*time.Minute))
	})
	t.Run("stamp unkeyed", func(t *testing.T) {
		t.Cleanup(lcRestart)
		cache, _, t0 := setup(t)
		old := zcodeKeyed
		zcodeKeyed = func(string, string, string) string { return "" }
		t.Cleanup(func() { zcodeKeyed = old })
		check(t, cache, "login_stamp_unkeyed", "other", t0.Add(2*time.Minute))
	})
}
