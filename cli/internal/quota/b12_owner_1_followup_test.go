// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// b12-owner-1 follow-up (audit 2026-12-10, MP-02 and MP-08).

// MP-02. Invariant: a refresh the user asked for fetches for the ZCode saved-login route too, while the
// failure back-off still holds for automatic rounds and the consent, login-generation and expired-login
// checks stay in force.
func TestB121SavedLoginManualRefreshFetchesInsideTheBackoff(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	home, _ := os.UserHomeDir()
	writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true, jwt: zcodeTestJWT(time.Now().Add(time.Hour))})
	grantZCodeKeychain(t, "allow")
	var calls atomic.Int32
	var fail atomic.Bool
	fail.Store(true)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if fail.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(zcodeQuotaBody))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	t.Cleanup(lcRestart)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	paths := func() Paths { return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()) }
	if g, ok := paths().ReaderAccessGrant("zai"); !ok || g.ConfigSource == nil || g.ConfigSource.Tool != zcodeLoginTool {
		t.Fatal("ZCode sign-in not admitted")
	}
	refresh := func(ctx context.Context, at time.Time) {
		t.Helper()
		lcElapse()
		_ = ExecuteScopeRefresh(ctx, paths(), consent.ScopeZaiAccountUsageSavedLogin, at)
	}
	refresh(context.Background(), now)
	if calls.Load() != 1 {
		t.Fatalf("first read: %d calls", calls.Load())
	}
	refresh(context.Background(), now.Add(time.Minute))
	if calls.Load() != 1 {
		t.Fatalf("an automatic round inside the back-off read the endpoint (%d calls)", calls.Load())
	}
	fail.Store(false)
	refresh(WithManualRefresh(context.Background()), now.Add(2*time.Minute))
	if calls.Load() != 2 {
		t.Fatalf("the user's refresh did not fetch (%d calls)", calls.Load())
	}
	if a := zcodeAccount(func() Report { r, _, _ := zcodeReport(t, cache, now.Add(3*time.Minute)); return r }()); a == nil || len(a.Windows) == 0 {
		t.Fatalf("no reading after the user's refresh: %+v", a)
	}
	// Spaced: a second manual push inside the same half minute does not hammer the endpoint.
	refresh(WithManualRefresh(context.Background()), now.Add(2*time.Minute+10*time.Second))
	if calls.Load() != 2 {
		t.Fatalf("a manual push 10 s later fetched again (%d calls)", calls.Load())
	}
}

// MP-08. Invariant: a native snapshot that exists but cannot be read is never replaced by a snapshot
// built without it; the round waits until it can be loaded.
func TestB121ColdStartDoesNotOverwriteAnUnreadableSnapshot(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file modes do not stop root")
	}
	h := newB121(t)
	h.refresh(context.Background(), h.t0)
	if a := h.account(h.t0.Add(time.Minute)); a == nil || len(a.Windows) != 1 {
		t.Fatalf("no good reading to start from: %+v", a)
	}
	nativeMemory.Delete(h.cache) // a fresh engine process remembers nothing
	if err := os.Chmod(h.nativePath(), 0); err != nil {
		t.Fatal(err)
	}
	h.fail.Store(true)
	at := h.t0.Add(NativeEvery)
	lcElapse()
	err := RefreshNativeProviders(context.Background(), h.paths(), at, []string{"zai"})
	if err := os.Chmod(h.nativePath(), 0o600); err != nil {
		t.Fatal(err)
	}
	s := loadNative(h.cache)
	if s == nil {
		t.Fatalf("native.json unreadable after the round (refresh error %v)", err)
	}
	for _, e := range s.Providers {
		if e.Provider == "zai" && len(e.Windows) == 1 {
			return
		}
	}
	t.Fatalf("the unreadable snapshot was overwritten: %+v (refresh error %v)", s.Providers, err)
}
