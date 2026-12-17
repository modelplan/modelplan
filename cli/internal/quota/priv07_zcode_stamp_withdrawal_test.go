// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// PRIV-07: a projection that captured an allowed ZCode saved-login grant, and reaches the account
// stamp after another process withdrew it, opens none of ZCode's sign-in files and writes no stamp.
// Invariant: after a withdrawal commits, nothing opens ZCode's sign-in files under the old grant.
func TestPRIV07ZCodeStampDoesNotReopenSignInFilesAfterWithdrawal(t *testing.T) {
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
	var opens atomic.Int32
	old := zcodeLoginRead
	t.Cleanup(func() { zcodeLoginRead = old })
	zcodeLoginRead = func(path string) ([]byte, error) {
		if filepath.Dir(path) == dir {
			opens.Add(1)
		}
		return old(path)
	}
	project := func(state consent.State) Paths {
		zcodeStampMemo.Delete(cache + "\x00" + dir) // an empty memo: the stamp must look at the files
		p := Paths{Cache: cache, ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{}}}
		applyZCodeLogin(&p, home, state, consent.Automatic, false)
		return p
	}

	// Granted: the projection opens the files and selects the route.
	captured := consent.Capture().State()
	if p := project(captured); p.ZCodeLoginRoute != "selected" || opens.Load() == 0 {
		t.Fatalf("granted projection: route %q, %d opens", p.ZCodeLoginRoute, opens.Load())
	}

	// Another process withdraws the grant; this operation still holds the captured state.
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request := consent.Grant{RequestID: "priv07-deny", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeZaiAccountUsageSavedLogin}}
	hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return EraseScope(Paths{Cache: cache}, scope, forget) }}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
		t.Fatal(err)
	}
	stampFile, _ := os.ReadFile(zcodeStampPath(cache))
	opens.Store(0)
	p := project(captured)
	if opens.Load() != 0 {
		t.Fatalf("the stale projection opened %d ZCode sign-in files after the withdrawal", opens.Load())
	}
	if p.ZCodeLoginRoute != "consent_withdrawn" {
		t.Fatalf("route = %q", p.ZCodeLoginRoute)
	}
	if _, granted := p.ReaderAccess.Grants["zai"]; granted {
		t.Fatal("the stale projection still installed the saved-login grant")
	}
	if after, _ := os.ReadFile(zcodeStampPath(cache)); !bytes.Equal(after, stampFile) {
		t.Fatal("the stale projection wrote a derived account stamp after the withdrawal")
	}
	// A warm memo (no file opened) still reports the withdrawal rather than selecting the route.
	p2 := Paths{Cache: cache, ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{}}}
	zcodeStampMemo.Store(cache+"\x00"+dir, zcodeStampMemoEntry{meta: zcodeLoginMeta(dir), stamp: "warm", seal: "warm-seal"})
	applyZCodeLogin(&p2, home, captured, consent.Automatic, false)
	if p2.ZCodeLoginRoute != "consent_withdrawn" || opens.Load() != 0 {
		t.Fatalf("warm memo: route %q, %d opens", p2.ZCodeLoginRoute, opens.Load())
	}
	if _, granted := p2.ReaderAccess.Grants["zai"]; granted {
		t.Fatal("warm memo: the stale projection installed the grant")
	}
	// A read that finishes after the withdrawal records no seal either.
	if stamp, seal := zcodeRememberSeal(cache, dir, zcodeSelected{}, "os", map[string]any{}, "{}", func() bool { return false }); stamp != "" || seal != "" {
		t.Fatal("a withdrawn read recorded a seal")
	}
	if after, _ := os.ReadFile(zcodeStampPath(cache)); !bytes.Equal(after, stampFile) {
		t.Fatal("zcodeRememberSeal wrote after the withdrawal")
	}
}
