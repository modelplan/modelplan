// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// AUD-02/AUD-03 acceptance tests (design: exchange/aud02-03-design/design.md section 5, Sol r1/r2, owner D624).

func audAuth(t *testing.T, email, account string) map[string]any {
	t.Helper()
	return codexSignedInAsAccount(t, acctNow.Add(30*24*time.Hour), email, account)
}

func audBroken(t *testing.T) string {
	t.Helper()
	broken := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(broken, []byte("#!/bin/sh\nexit 3\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return broken
}

// audRuntimeFailing: a runtime whose usage read fails while its session stays open and names email.
func audRuntimeFailing(t *testing.T, email string) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "codex")
	script := "#!/bin/sh\n[ \"$1\" = app-server ] || exit 2\nwhile IFS= read -r line; do\n  case \"$line\" in\n" +
		"    *'\"id\":1,'*) echo '{\"id\":1,\"result\":{\"userAgent\":\"x\"}}' ;;\n" +
		"    *'\"method\":\"account/read\"'*) echo '{\"id\":3,\"result\":{\"account\":{\"type\":\"chatgpt\",\"email\":\"" + email + "\",\"planType\":\"pro\"}}}' ;;\n" +
		"    *'\"method\":\"account/rateLimits/read\"'*) echo '{\"id\":2,\"error\":{\"code\":-32000,\"message\":\"upstream unavailable\"}}' ;;\n" +
		"  esac\ndone\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin
}

// audConsent applies allow/deny/forget decisions through the normal grant path, cleanup included.
func audConsent(t *testing.T, cache string, allow, deny, forget []string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request := consent.Grant{RequestID: "aud-" + strings.Join(append(append(append([]string{}, allow...), deny...), forget...), "+") + "-" + time.Now().Format("150405.000000000"),
		ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Allow: allow, Deny: deny, Forget: forget}
	hooks := consent.GrantHooks{
		Admit:   func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil },
		Cleanup: func(scope string, forget bool) error { return EraseScope(Paths{Cache: cache}, scope, forget) },
	}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
		t.Fatal(err)
	}
}

var savedLogin = consent.ScopeCodexAccountUsageSavedLogin

// audRuntimeOnly: the fixture with the saved sign-in refused (it is on by default, D564) and the runtime allowed.
func audRuntimeOnly(t *testing.T) (home string, srv *codexOAuthServer, bin, calls string) {
	t.Helper()
	home, srv, bin, calls = codexOAuthFixtureWithout(t, true)
	audConsent(t, "", nil, []string{savedLogin}, nil)
	return
}

func audRead(t *testing.T, cache, bin string, at time.Time) {
	t.Helper()
	if err := RefreshCodexAccount(context.Background(), cache, bin, at); err != nil {
		t.Fatal(err)
	}
}

func audOpens() int64 { return codexAuthOpens.Load() }

// ---- macrevb-1587-1: a refused or forgotten saved sign-in is never opened ----

func TestCodexSavedLoginDeniedZeroAuthOpens(t *testing.T) {
	home, srv, bin, _ := audRuntimeOnly(t)
	cache := t.TempDir()
	audConsent(t, cache, nil, []string{savedLogin}, nil)
	writeCodexAuth(t, home, audAuth(t, "denied@example.com", "acct-denied"))
	before := audOpens()
	audRead(t, cache, bin, acctNow)
	if n := audOpens() - before; n != 0 || srv.count() != 0 {
		t.Fatalf("auth.json opens = %d, OAuth requests = %d", n, srv.count())
	}
	if s := loadAccount(cache); s == nil || s.Status != "ok" || s.Route != "app-server" || s.Proof != nil {
		t.Fatalf("runtime reading = %+v", s)
	}
	if lookupSubscription(cache, "codex-account", "denied@example.com") != "" {
		t.Fatal("a reference was derived from the refused saved sign-in")
	}
}

func TestCodexSavedLoginForgottenZeroAuthOpens(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	audConsent(t, cache, nil, nil, []string{savedLogin})
	before, requests := audOpens(), srv.count()
	audRead(t, cache, bin, acctNow.Add(10*time.Minute))
	if n := audOpens() - before; n != 0 || srv.count() != requests {
		t.Fatalf("after Forget: auth.json opens = %d, OAuth requests = %d", n, srv.count()-requests)
	}
	if s := loadAccount(cache); s == nil || s.Status != "ok" || s.Route != "app-server" {
		t.Fatalf("runtime reading after Forget = %+v", s)
	}
}

func TestCodexSavedLoginRevokedAfterAdmissionZeroAuthOpens(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	codexBeforeSignInRead = func() { codexBeforeSignInRead = nil; audConsent(t, cache, nil, []string{savedLogin}, nil) }
	t.Cleanup(func() { codexBeforeSignInRead = nil })
	before := audOpens()
	err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
	if !errors.Is(err, errCodexLaunchRevoked) {
		t.Fatalf("err = %v", err)
	}
	if n := audOpens() - before; n != 0 || srv.count() != 0 || loadAccount(cache) != nil {
		t.Fatalf("opens = %d requests = %d snapshot = %+v", n, srv.count(), loadAccount(cache))
	}
}

func TestGateWithdrawnAfterOpenNoDispatchNoPublish(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	codexAfterSignInRead = func() { codexAfterSignInRead = nil; audConsent(t, cache, nil, []string{savedLogin}, nil) }
	t.Cleanup(func() { codexAfterSignInRead = nil })
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); !errors.Is(err, errCodexLaunchRevoked) {
		t.Fatalf("err = %v", err)
	}
	if srv.count() != 0 || loadAccount(cache) != nil {
		t.Fatalf("dispatched %d, published %+v", srv.count(), loadAccount(cache))
	}
}

// ---- macrevb-1587-6: early hand-offs never open auth.json ----

func audHandoff(t *testing.T, config string) {
	t.Helper()
	home, srv, bin, calls := codexOAuthFixture(t)
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	before := audOpens()
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow)
	if n := audOpens() - before; n != 0 || srv.count() != 0 {
		t.Fatalf("ModelPlan auth.json opens = %d, OAuth requests = %d", n, srv.count())
	}
	if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "account/rateLimits/read") {
		t.Fatalf("runtime fallback not used: %q", b)
	}
	if s := loadAccount(cache); s == nil || s.Status != "ok" || s.Route != "app-server" || s.Proof != nil {
		t.Fatalf("fallback reading = %+v", s)
	}
}

func TestCodexCustomProviderHandoffZeroAuthOpens(t *testing.T) {
	audHandoff(t, "model_provider = \"myproxy\"\n\n[model_providers.myproxy]\nname = \"p\"\nrequires_openai_auth = true\n")
}

func TestCodexBaseURLHandoffZeroAuthOpens(t *testing.T) {
	audHandoff(t, "chatgpt_base_url = \"https://proxy.invalid/backend-api\"\n")
}

// ---- macrevb-1587-2, I6: account = provider account id + e-mail; no proof, no carry ----

func TestCodexSameEmailOtherAccountSuccessCarriesNoModels(t *testing.T) {
	home, _, bin, calls := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-1"))
	audRead(t, cache, bin, acctNow)
	a := loadAccount(cache)
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-2"))
	audRead(t, cache, bin, acctNow.Add(time.Hour))
	b := loadAccount(cache)
	if b.Status != "ok" || len(b.ReportedModels) != 0 || b.ModelsAt != nil || b.ModelsTriedAt != nil {
		t.Fatalf("account 2: models=%v at=%v tried=%v", b.ReportedModels, b.ModelsAt, b.ModelsTriedAt)
	}
	if a.Proof == nil || b.Proof == nil || a.Proof.MAC == b.Proof.MAC {
		t.Fatalf("proofs: %+v %+v", a.Proof, b.Proof)
	}
	s2 := &codexSample{account: "acct-2", email: "same@example.com"}
	if a.Proof.verifies(cache, s2) {
		t.Fatal("account 1's proof verifies for account 2")
	}
	if c, _ := os.ReadFile(calls); len(c) != 0 {
		t.Fatalf("runtime started: %q", c)
	}
}

func TestCodexSameEmailOtherAccountFailureRetainsNothing(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-1"))
	audRead(t, cache, bin, acctNow)
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-2"))
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Status == "ok" || s.Good != nil {
		t.Fatalf("another account kept the old quota: %+v", s.Good)
	}
}

func TestCodexSameAccountFailureRetainsOwnQuota(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-1"))
	audRead(t, cache, bin, acctNow)
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	s := loadAccount(cache)
	if s.Status == "ok" || s.Good == nil || len(s.Good.Windows) == 0 || s.GoodUnconfirmed {
		t.Fatalf("same account lost its own reading: %+v", s)
	}
	// It keeps it across a second failure too.
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(2*time.Hour))
	if s := loadAccount(cache); s.Good == nil || s.GoodUnconfirmed {
		t.Fatalf("second failure: %+v", s)
	}
}

// audLegacy turns the cached reading into one written before proofs existed.
func audLegacy(t *testing.T, cache string) {
	t.Helper()
	s := loadAccount(cache)
	s.Proof = nil
	at := s.ObservedAt
	s.ReportedModels, s.ModelsAt, s.ModelsTriedAt = []string{"native-a"}, &at, &at
	if err := save(cache, s); err != nil {
		t.Fatal(err)
	}
}

func TestCodexUpgradeEmailBoundSnapshotFirstSuccessCarriesNothing(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-1"))
	audRead(t, cache, bin, acctNow)
	audLegacy(t, cache)
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-2"))
	audRead(t, cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); len(s.ReportedModels) != 0 || s.ModelsAt != nil || s.ModelsTriedAt != nil {
		t.Fatalf("legacy models carried: %+v", s)
	}
}

func TestCodexUpgradeEmailBoundSnapshotFirstFailureCarriesNothing(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-1"))
	audRead(t, cache, bin, acctNow)
	audLegacy(t, cache)
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Good != nil || len(s.ReportedModels) != 0 || s.ModelsAt != nil {
		t.Fatalf("legacy reading carried: %+v", s)
	}
}

func TestCodexUnresolvedAccountCarriesNothing(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	auth := audAuth(t, "u@example.com", "")
	tokens := auth["tokens"].(map[string]any)
	delete(tokens, "account_id")
	tokens["access_token"] = codexTestJWT(t, map[string]any{"exp": acctNow.Add(240 * time.Hour).Unix()})
	writeCodexAuth(t, home, auth)
	audRead(t, cache, bin, acctNow)
	if s := loadAccount(cache); s.Status != "ok" || s.Proof != nil {
		t.Fatalf("unresolved reading: %+v", s)
	}
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Good != nil {
		t.Fatalf("unresolved account carried its quota: %+v", s.Good)
	}
}

// ---- macrevb-1587-4: the sign-in bracket S0/S1 ----

func TestCodexSwitchDuringQuotaRequestFailureCarriesNothing(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	srv.status = 500
	srv.onUsage = func() { writeCodexAuth(t, home, audAuth(t, "b@example.com", "acct-b")) }
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Status == "ok" || s.Good != nil || len(s.Windows) != 0 {
		t.Fatalf("old account followed the switch: %+v", s)
	}
}

func TestCodexSwitchDuringQuotaRequestSuccessDiscarded(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	srv.onUsage = func() { writeCodexAuth(t, home, audAuth(t, "b@example.com", "acct-b")) }
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow)
	if s := loadAccount(cache); s.Status == "ok" || len(s.Windows) != 0 || s.Proof != nil {
		t.Fatalf("A's quota published under B: %+v", s)
	}
}

func TestCodexSwitchBeforeModelCallDiscardsMixedSnapshot(t *testing.T) {
	// The last network call of a saved-sign-in read is the reset-credit request; a switch there discards all.
	home, srv, bin, calls := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	srv.onReset = func() { writeCodexAuth(t, home, audAuth(t, "b@example.com", "acct-b")) }
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow)
	if s := loadAccount(cache); s.Status == "ok" || len(s.Windows) != 0 || len(s.ReportedModels) != 0 {
		t.Fatalf("mixed snapshot published: %+v", s)
	}
	if c, _ := os.ReadFile(calls); len(c) != 0 {
		t.Fatalf("runtime started: %q", c)
	}
}

func TestCodexABAExactRestoreDropsModels(t *testing.T) {
	// A, then B, then A's exact bytes during the request: A's own quota stands, with no model list at all.
	home, srv, bin, calls := codexOAuthFixture(t)
	cache := t.TempDir()
	a := audAuth(t, "a@example.com", "acct-a")
	writeCodexAuth(t, home, a)
	srv.onUsage = func() {
		writeCodexAuth(t, home, audAuth(t, "b@example.com", "acct-b"))
		writeCodexAuth(t, home, a)
	}
	audRead(t, cache, bin, acctNow)
	if s := loadAccount(cache); s.Status != "ok" || len(s.ReportedModels) != 0 || s.ModelsAt != nil {
		t.Fatalf("reading = %+v", s)
	}
	if c, _ := os.ReadFile(calls); len(c) != 0 {
		t.Fatalf("runtime started: %q", c)
	}
}

func TestCodexSameAccountBracketPublishesQuotaAndModels(t *testing.T) {
	// Control: no switch, the quota is published (a saved-sign-in reading has no runtime model list, Sol r2).
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	before := audOpens()
	audRead(t, cache, bin, acctNow)
	if s := loadAccount(cache); s.Status != "ok" || len(s.Windows) == 0 || s.Proof == nil {
		t.Fatalf("reading = %+v", s)
	}
	if n := audOpens() - before; n != 2 {
		t.Fatalf("sign-in samples = %d, want S0 and S1", n)
	}
}

func audNoRuntimeModels(t *testing.T, config string) {
	t.Helper()
	for _, off := range []bool{false, true} {
		t.Run(map[bool]string{false: "identity-on", true: "identity-off"}[off], func(t *testing.T) {
			if off {
				t.Setenv("MODELPLAN_IDENTITY", "off")
			}
			home, _, _, _ := codexOAuthFixture(t)
			bin := fakeCodexLogin(t, "same@example.com", acctResponse) // runtime B, same e-mail
			calls := filepath.Join(filepath.Dir(bin), "calls")
			if config != "" {
				if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			writeCodexAuth(t, home, audAuth(t, "same@example.com", "acct-a"))
			cache := t.TempDir()
			audRead(t, cache, bin, acctNow)
			s := loadAccount(cache)
			if s.Status != "ok" || s.Route != "oauth" || len(s.Windows) == 0 || len(s.ReportedModels) != 0 || s.ModelsAt != nil {
				t.Fatalf("reading = %+v", s)
			}
			if c, _ := os.ReadFile(calls); len(c) != 0 {
				t.Fatalf("runtime started: %q", c)
			}
		})
	}
}

func TestCodexKeyringModeSameEmailOtherWorkspaceExcludesRuntimeModels(t *testing.T) {
	audNoRuntimeModels(t, "cli_auth_credentials_store = \"keyring\"\n")
}

func TestCodexManagedKeyringOverrideExcludesRuntimeModels(t *testing.T) {
	// The user's config says file; a managed requirement may say keyring. Either way no runtime list.
	audNoRuntimeModels(t, "cli_auth_credentials_store = \"file\"\n")
}

func TestCodexRuntimeAccountMismatchDropsModels(t *testing.T) {
	audNoRuntimeModels(t, "")
}

func TestCodexOAuthReadingNeverCarriesRuntimeModels(t *testing.T) {
	// A runtime reading with models, then a saved-sign-in reading: the list is not carried over.
	home, _, bin, _ := audRuntimeOnly(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	if s := loadAccount(cache); s.Route != "app-server" || len(s.ReportedModels) == 0 {
		t.Fatalf("runtime reading = %+v", s)
	}
	codexGrant(t, savedLogin)
	audRead(t, cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Route != "oauth" || len(s.ReportedModels) != 0 || s.ModelsAt != nil || s.ModelsTriedAt != nil {
		t.Fatalf("saved-sign-in reading = %+v", s)
	}
}

func TestCodexUnauthorizedHandoffAfterS0RuntimeHasNoSavedLoginProofOrCarry(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	srv.status = 401
	audRead(t, cache, bin, acctNow.Add(time.Hour))
	s := loadAccount(cache)
	if s.Status != "ok" || s.Route != "app-server" || s.Proof != nil || s.Admission.Scope != consent.ScopeCodexRuntimeUsage {
		t.Fatalf("hand-off reading = %+v", s)
	}
	// A runtime failure after it keeps only a runtime reading (unconfirmed), never the saved-sign-in one.
	_ = RefreshCodexAccount(context.Background(), cache, audBroken(t), acctNow.Add(2*time.Hour))
	if f := loadAccount(cache); f.Good == nil || f.Good.Route != "app-server" || f.Good.Proof != nil || !f.GoodUnconfirmed {
		t.Fatalf("after a runtime failure: %+v", f)
	}
}

// ---- Sol r1 D1: a revoke and regrant does not revive the earlier capture ----

func TestCodexRevokeRegrantSameAccountSuccessCarriesNothing(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	audConsent(t, cache, nil, []string{savedLogin}, nil)
	audConsent(t, cache, []string{savedLogin}, nil, nil)
	audRead(t, cache, bin, acctNow.Add(time.Hour))
	s := loadAccount(cache)
	if s.Status != "ok" || len(s.ReportedModels) != 0 || s.ModelsAt != nil || s.ModelsTriedAt != nil || s.Good != nil {
		t.Fatalf("after regrant: %+v", s)
	}
}

func TestCodexRevokeRegrantSameAccountFailureCarriesNothing(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	audConsent(t, cache, nil, []string{savedLogin}, nil)
	audConsent(t, cache, []string{savedLogin}, nil, nil)
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Good != nil || len(s.ReportedModels) != 0 || s.Credits != nil {
		t.Fatalf("pre-revoke reading carried: %+v", s)
	}
}

// ---- Sol r1 D2: identity off makes no Codex proof; a snapshot alone verifies nothing ----

func TestCodexIdentityOffPersistsNoProof(t *testing.T) {
	t.Setenv("MODELPLAN_IDENTITY", "off")
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	if s := loadAccount(cache); s.Status != "ok" || s.Proof != nil {
		t.Fatalf("proof with identity off: %+v", s.Proof)
	}
	if b, _ := os.ReadFile(accountPath(cache)); strings.Contains(string(b), "\"proof\"") {
		t.Fatal("proof written with identity off")
	}
}

func TestCodexIdentityOnToOffDropsProofsAtNextRefresh(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	if loadAccount(cache).Proof == nil {
		t.Fatal("no proof with identity on")
	}
	t.Setenv("MODELPLAN_IDENTITY", "off")
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if b, _ := os.ReadFile(accountPath(cache)); strings.Contains(string(b), "\"proof\"") {
		t.Fatalf("a proof survived the switch to identity off: %s", b)
	}
}

func TestCodexProofNotVerifiableFromSnapshotAlone(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	p := loadAccount(cache).Proof
	right := &codexSample{account: "acct-a", email: "a@example.com"}
	if !p.verifies(cache, right) {
		t.Fatal("the proof does not verify with the installation key")
	}
	if p.verifies(t.TempDir(), right) {
		t.Fatal("a snapshot without the installation key verified a known candidate")
	}
}

func TestProofsUnlinkable(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	p1 := loadAccount(cache).Proof
	audRead(t, cache, bin, acctNow.Add(time.Hour))
	p2 := loadAccount(cache).Proof
	if p1 == nil || p2 == nil || p1.Nonce == p2.Nonce || p1.MAC == p2.MAC {
		t.Fatalf("proofs link two readings: %+v %+v", p1, p2)
	}
}

// ---- macrevb-1587-7, I8: no new persisted identity; Forget erases the binding ----

func audBases(t *testing.T, cache string) map[string]int {
	t.Helper()
	m, _ := readSubscriptionMap(cache)
	out := map[string]int{}
	for _, it := range m.Refs {
		out[it.Basis]++
	}
	return out
}

func TestCodexRefreshAddsNoSubscriptionBasis(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-b"))
	audRead(t, cache, bin, acctNow.Add(time.Hour))
	if got := audBases(t, cache); len(got) != 1 || got["codex-account"] != 1 {
		t.Fatalf("subscription bases = %v (two provider accounts of one e-mail must add nothing)", got)
	}
}

func TestCodexSavedLoginForgetErasesProofs(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	audConsent(t, cache, nil, nil, []string{savedLogin})
	if b, err := os.ReadFile(accountPath(cache)); err == nil && strings.Contains(string(b), "\"proof\"") {
		t.Fatalf("a proof survived Forget: %s", b)
	}
}

func TestCodexSavedLoginForgetKeepsRuntimeAndOtherProviders(t *testing.T) {
	home, _, bin, _ := audRuntimeOnly(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	other := assignSubscription(cache, "native:zai", "fake-other-key", acctNow)
	codexGrant(t, savedLogin)
	audConsent(t, cache, nil, nil, []string{savedLogin})
	if s := loadAccount(cache); s == nil || s.Route != "app-server" || s.Status != "ok" {
		t.Fatalf("runtime reading lost: %+v", s)
	}
	if other == "" || lookupSubscription(cache, "native:zai", "fake-other-key") != other {
		t.Fatal("another provider's reference was removed")
	}
}

func TestCodexForgetRemovesRound2AccountIdEntries(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	if assignSubscription(cache, "codex-account-id", "a@example.com\x00acct-a", acctNow) == "" {
		t.Fatal("seed")
	}
	audConsent(t, cache, nil, nil, []string{savedLogin})
	if got := audBases(t, cache); got["codex-account-id"] != 0 {
		t.Fatalf("round-2 identity left after Forget: %v", got)
	}
}

func TestCodexAuthJSONSoleOpener(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	allowed := map[string]bool{"codex_signin.go": true, "grok.go": true, "opencodego_store.go": true}
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") || allowed[name] {
			continue
		}
		b, _ := os.ReadFile(name)
		if strings.Contains(string(b), "\"auth.json\")") {
			t.Fatalf("%s opens an auth.json outside its single opener", name)
		}
	}
	src, _ := os.ReadFile("codex_signin.go")
	if strings.Count(string(src), "readBounded(") != 1 {
		t.Fatal("codexOpenSignIn must be the only reader in codex_signin.go")
	}
}

func TestWireAndDoctorCarryNoProofFields(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	r := Report{}
	applyAccount(&r, cache, acctNow.Add(time.Hour))
	var in rows.Input
	AppendReportRows(&in, r, false)
	for _, v := range []any{r, in} {
		b, _ := json.Marshal(v)
		for _, banned := range []string{"proof", "storeNonce", "storeProof", "nonce"} {
			if strings.Contains(strings.ToLower(string(b)), strings.ToLower(banned)) {
				t.Fatalf("%s reached the projection: %s", banned, b)
			}
		}
	}
}

// ---- owner D624: last reading, account not confirmed ----

func audUnconfirmedRow(t *testing.T, cache string, at time.Time) Account {
	t.Helper()
	r := Report{}
	applyAccount(&r, cache, at)
	if len(r.Accounts) != 1 {
		t.Fatalf("accounts = %+v", r.Accounts)
	}
	return r.Accounts[0]
}

func TestCodexRuntimeFailureKeepsLastReadingUnconfirmed(t *testing.T) {
	home, _, bin, _ := audRuntimeOnly(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	_ = RefreshCodexAccount(context.Background(), cache, audBroken(t), acctNow.Add(time.Hour))
	s := loadAccount(cache)
	if s.Status == "ok" || s.Good == nil || !s.GoodUnconfirmed {
		t.Fatalf("runtime failure: %+v", s)
	}
	a := audUnconfirmedRow(t, cache, acctNow.Add(time.Hour))
	if !a.unconfirmed || !a.retained || a.Subscription != nil || len(a.Windows) == 0 {
		t.Fatalf("row = %+v", a)
	}
	var in rows.Input
	AppendReportRows(&in, Report{Accounts: []Account{a}}, false)
	if len(in.Accounts) != 1 || !in.Accounts[0].AccountUnconfirmed {
		t.Fatalf("rows input = %+v", in.Accounts)
	}
}

func TestCodexIdentityOffSavedLoginFailureKeepsLastReadingUnconfirmed(t *testing.T) {
	t.Setenv("MODELPLAN_IDENTITY", "off")
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Good == nil || !s.GoodUnconfirmed {
		t.Fatalf("identity-off failure: %+v", s)
	}
	if a := audUnconfirmedRow(t, cache, acctNow.Add(time.Hour)); !a.unconfirmed {
		t.Fatalf("row = %+v", a)
	}
}

func TestCodexUnconfirmedDroppedOnRuntimeAccountSwitch(t *testing.T) {
	home, _, bin, _ := audRuntimeOnly(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow) // the runtime names Someone@Example.com
	_ = RefreshCodexAccount(context.Background(), cache, audRuntimeFailing(t, "other@example.com"), acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Status == "ok" || s.Good != nil {
		t.Fatalf("another account's reading kept: %+v", s)
	}
	// Control: the same account failing keeps it, unconfirmed.
	audRead(t, cache, bin, acctNow.Add(2*time.Hour))
	_ = RefreshCodexAccount(context.Background(), cache, audRuntimeFailing(t, "someone@example.com"), acctNow.Add(3*time.Hour))
	if s := loadAccount(cache); s.Good == nil || !s.GoodUnconfirmed {
		t.Fatalf("same account: %+v", s)
	}
}

func TestCodexUnconfirmedDroppedOnSignInSwitch(t *testing.T) {
	t.Setenv("MODELPLAN_IDENTITY", "off")
	home, srv, bin, _ := codexOAuthFixture(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	srv.status = 500
	srv.onUsage = func() { writeCodexAuth(t, home, audAuth(t, "b@example.com", "acct-b")) }
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	if s := loadAccount(cache); s.Good != nil {
		t.Fatalf("kept across a detected switch: %+v", s)
	}
}

func TestCodexUnconfirmedWithdrawnByRevokeAndForget(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "revoke", true: "forget"}[forget], func(t *testing.T) {
			home, _, bin, _ := audRuntimeOnly(t)
			cache := t.TempDir()
			writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
			audRead(t, cache, bin, acctNow)
			_ = RefreshCodexAccount(context.Background(), cache, audBroken(t), acctNow.Add(time.Hour))
			if s := loadAccount(cache); !s.GoodUnconfirmed {
				t.Fatalf("setup: %+v", s)
			}
			if forget {
				audConsent(t, cache, nil, nil, []string{consent.ScopeCodexRuntimeUsage})
			} else {
				audConsent(t, cache, nil, []string{consent.ScopeCodexRuntimeUsage}, nil)
			}
			r := Report{}
			applyAccount(&r, cache, acctNow.Add(time.Hour))
			if len(r.Accounts) != 0 {
				t.Fatalf("still shown: %+v", r.Accounts)
			}
		})
	}
}

func TestCodexUnconfirmedNotMergedWithSessionLogs(t *testing.T) {
	home, _, bin, _ := audRuntimeOnly(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	ref := loadAccount(cache).SubscriptionRef
	_ = RefreshCodexAccount(context.Background(), cache, audBroken(t), acctNow.Add(time.Hour))
	pct := 50.0
	logs := Account{Source: "codex", ObservedAt: acctNow.Add(30 * time.Minute), Subscription: &Binding{Ref: ref, Status: "verified", Basis: "codex-account"},
		Windows: []Window{{Kind: "five_hour", WindowMinutes: 300, RemainingPercent: &pct, ObservedAt: acctNow.Add(30 * time.Minute)}}}
	r := Report{Accounts: []Account{logs}}
	applyAccount(&r, cache, acctNow.Add(time.Hour))
	if len(r.Accounts) != 2 || r.Accounts[0].Via == "codex-account" || r.Accounts[1].Via != "codex-account" || !r.Accounts[1].unconfirmed {
		t.Fatalf("the unconfirmed reading was merged: %+v", r.Accounts)
	}
}

func TestCodexUnconfirmedGetsNoOtherModels(t *testing.T) {
	home, _, bin, _ := audRuntimeOnly(t)
	cache := t.TempDir()
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	audRead(t, cache, bin, acctNow)
	own := strings.Join(loadAccount(cache).ReportedModels, ",")
	_ = RefreshCodexAccount(context.Background(), cache, audBroken(t), acctNow.Add(time.Hour))
	s := loadAccount(cache)
	if len(s.ReportedModels) != 0 || s.ModelsAt != nil || s.ModelsTriedAt != nil {
		t.Fatalf("the failed snapshot carries a model list for later reads: %+v", s)
	}
	if s.Good == nil || strings.Join(s.Good.ReportedModels, ",") != own {
		t.Fatalf("the kept reading's own list changed: %+v", s.Good)
	}
}

// A failed runtime session that never answers account/read does not hold the failed read for the whole timeout.
func TestCodexFailedRuntimeAccountReadIsBounded(t *testing.T) {
	home, _, _, _ := audRuntimeOnly(t)
	writeCodexAuth(t, home, audAuth(t, "a@example.com", "acct-a"))
	bin := filepath.Join(t.TempDir(), "codex")
	script := "#!/bin/sh\n[ \"$1\" = app-server ] || exit 2\nwhile IFS= read -r line; do\n  case \"$line\" in\n" +
		"    *'\"id\":1,'*) echo '{\"id\":1,\"result\":{\"userAgent\":\"x\"}}' ;;\n" +
		"    *'\"method\":\"account/rateLimits/read\"'*) echo '{\"id\":2,\"error\":{\"code\":-32000,\"message\":\"upstream unavailable\"}}' ;;\n" +
		"  esac\ndone\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_ = RefreshCodexAccount(context.Background(), t.TempDir(), bin, acctNow)
	if d := time.Since(start); d > codexFailedWhoWait+5*time.Second {
		t.Fatalf("failed read took %v", d)
	}
}
