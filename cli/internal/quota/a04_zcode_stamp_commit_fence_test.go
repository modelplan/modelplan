// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// A04 (audit 12-08, follow-up to PRIV-07 #1580): a derived ZCode stamp or seal that passed its
// admission check commits under the cross-process consent fence, which re-checks the live grant.
// Invariant: once a withdrawal commits, no stamp derived under the old grant is persisted, even
// when the withdrawal lands between the stamp's admission check and its write.
func TestA04ZCodeStampCommitRechecksConsentInsideFence(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	home, _ := os.UserHomeDir()
	dir := writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true, deviceMid: true, jwt: zcodeTestJWT(time.Now().Add(time.Hour))})
	newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
	grantZCodeKeychain(t, "allow")
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	if err := ExecuteScopeRefresh(context.Background(), ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), consent.ScopeZaiAccountUsageSavedLogin, now); err != nil {
		t.Fatal(err)
	}
	captured := consent.Capture().State()

	// withdrawOnce denies the saved-login scope the first time a stamp write reaches its commit,
	// as another process would, and snapshots the stamp file right after the withdrawal.
	var afterWithdrawal []byte
	withdrawn := false
	withdrawOnce := func() {
		if withdrawn {
			return
		}
		withdrawn = true
		s, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		request := consent.Grant{RequestID: "a04-deny", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeZaiAccountUsageSavedLogin}}
		hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return EraseScope(Paths{Cache: cache}, scope, forget) }}
		if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
			t.Fatal(err)
		}
		afterWithdrawal, _ = os.ReadFile(zcodeStampPath(cache))
	}
	old := zcodeStampBeforeCommit
	t.Cleanup(func() { zcodeStampBeforeCommit = old })
	zcodeStampBeforeCommit = withdrawOnce

	// The projection: a different last stamp on disk so the projection has something to write.
	saveZCodeStampFile(cache, zcodeStampFile{Last: "older-account"})
	zcodeStampMemo.Delete(cache + "\x00" + dir)
	p := Paths{Cache: cache, ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{}}}
	applyZCodeLogin(&p, home, captured, consent.Automatic, false)
	if !withdrawn {
		t.Fatal("the projection never reached a stamp commit")
	}
	if after, _ := os.ReadFile(zcodeStampPath(cache)); !bytes.Equal(after, afterWithdrawal) {
		t.Fatalf("the projection persisted a derived stamp after the withdrawal:\nbefore %q\nafter  %q", afterWithdrawal, after)
	}
	if p.ZCodeLoginRoute != "consent_withdrawn" {
		t.Fatalf("route = %q, want consent_withdrawn", p.ZCodeLoginRoute)
	}
	if _, granted := p.ReaderAccess.Grants["zai"]; granted {
		t.Fatal("the projection installed the saved-login grant after the withdrawal")
	}
	if _, memo := zcodeStampMemo.Load(cache + "\x00" + dir); memo {
		t.Fatal("the projection memoized a stamp whose commit was refused")
	}
}

// The seal a read records is fenced the same way: a withdrawal between the read's admission check
// and the seal's write leaves the stamp file untouched.
func TestA04ZCodeRememberSealRechecksConsentInsideFence(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	cache := t.TempDir()
	scope := consent.ScopeZaiAccountUsageSavedLogin
	grantZCodeKeychain(t, "allow")
	admit := func() bool {
		s, mode := consent.Current()
		return mode == consent.Automatic && s.AllowsScope(scope, mode) && s.ScopeKeychainStatus(scope, mode) == "allowed"
	}
	if !admit() {
		t.Fatal("setup: the saved-login scope is not admitted")
	}
	if err := os.MkdirAll(filepath.Dir(zcodeStampPath(cache)), 0o700); err != nil {
		t.Fatal(err)
	}
	saveZCodeStampFile(cache, zcodeStampFile{Last: "older-account"})
	var afterWithdrawal []byte
	old := zcodeStampBeforeCommit
	t.Cleanup(func() { zcodeStampBeforeCommit = old })
	zcodeStampBeforeCommit = func() {
		s, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		request := consent.Grant{RequestID: "a04-deny-seal", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{scope}}
		if _, err := consent.ApplyGrant(consent.Path(), request, consent.GrantHooks{}); err != nil {
			t.Fatal(err)
		}
		if afterWithdrawal, err = os.ReadFile(zcodeStampPath(cache)); err != nil {
			t.Fatal(err)
		}
	}
	stamp, seal := zcodeRememberSeal(cache, t.TempDir(), zcodeSelected{family: "zai"}, "os", map[string]any{"zcodejwttoken": "sealed"}, "{\"subject\":\"a\"}", admit)
	if afterWithdrawal == nil {
		t.Fatal("the seal never reached its commit")
	}
	if stamp != "" || seal != "" {
		t.Fatalf("a read withdrawn before its commit recorded stamp %q seal %q", stamp, seal)
	}
	if after, _ := os.ReadFile(zcodeStampPath(cache)); !bytes.Equal(after, afterWithdrawal) {
		t.Fatalf("zcodeRememberSeal persisted a seal after the withdrawal: %q", after)
	}
}
