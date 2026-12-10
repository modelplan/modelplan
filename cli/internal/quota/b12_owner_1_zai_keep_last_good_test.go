// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// b12-owner-1 (test build 12, P0): the ZCode card said "can't read" and stayed so. The owner's cache
// showed native.json written once without any zai entry while the entered-key route was healthy. The
// invariant: a provider that has a last good reading never vanishes from native.json because of one
// bad round (an unreadable previous snapshot, a reservation that fails), and a refresh the user asked
// for is not held behind the failure back-off.

type b121Harness struct {
	t      *testing.T
	cache  string
	fail   atomic.Bool
	calls  atomic.Int32
	t0     time.Time
	server *httptest.Server
}

func newB121(t *testing.T) *b121Harness {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	h := &b121Harness{t: t, cache: t.TempDir(), t0: time.Now().UTC().Truncate(time.Second).Add(-3 * time.Hour)}
	if err := SetManualKey(h.cache, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	h.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.calls.Add(1)
		if h.fail.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		fmt.Fprintf(w, `{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":25,"nextResetTime":%d}]}}`, h.t0.Add(24*time.Hour).UnixMilli())
	}))
	t.Cleanup(h.server.Close)
	useClient(t, h.server, "api.z.ai")
	t.Cleanup(lcRestart)
	return h
}

func (h *b121Harness) paths() Paths {
	return ProductionPathsWithAdmission(h.cache, "1.0.0", consent.Capture())
}

func (h *b121Harness) refresh(ctx context.Context, at time.Time) {
	h.t.Helper()
	lcElapse()
	_ = ExecuteScopeRefresh(ctx, h.paths(), consent.ScopeZaiAccountUsageAPIKey, at)
}

func (h *b121Harness) account(at time.Time) *Account {
	r := ReadPermitted(h.paths(), at)
	for i := range r.Accounts {
		if r.Accounts[i].Source == "native:zai" {
			return &r.Accounts[i]
		}
	}
	return nil
}

func (h *b121Harness) nativePath() string { return filepath.Join(h.cache, "observed", "native.json") }

// (b) A transient failure to read native.json is not "no previous": the failed round keeps the last good
// reading, stale, instead of publishing a snapshot that forgot it.
func TestB121UnreadableNativeSnapshotKeepsLastGoodReading(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file modes do not stop root")
	}
	h := newB121(t)
	h.refresh(context.Background(), h.t0)
	if a := h.account(h.t0.Add(time.Minute)); a == nil || len(a.Windows) != 1 {
		t.Fatalf("no good reading to start from: %+v", a)
	}
	if err := os.Chmod(h.nativePath(), 0); err != nil {
		t.Fatal(err)
	}
	h.fail.Store(true)
	at := h.t0.Add(NativeEvery)
	h.refresh(context.Background(), at)
	a := h.account(at.Add(time.Minute))
	if a == nil || len(a.Windows) != 1 || !a.retained {
		t.Fatalf("account %+v: the last good reading must stay, retained", a)
	}
}

// Isolation: when the snapshot on disk is no longer the one this process saw (Forget rewrote it), an
// unreadable file never brings the erased reading back.
func TestB121ChangedUnreadableSnapshotDoesNotResurrectErasedReading(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file modes do not stop root")
	}
	h := newB121(t)
	h.refresh(context.Background(), h.t0)
	if err := os.WriteFile(h.nativePath(), []byte("{\"schemaVersion\":1,\"providers\":[]}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(h.nativePath(), 0); err != nil {
		t.Fatal(err)
	}
	h.fail.Store(true)
	at := h.t0.Add(NativeEvery)
	h.refresh(context.Background(), at)
	if a := h.account(at.Add(time.Minute)); a != nil && len(a.Windows) > 0 {
		t.Fatalf("an erased reading came back: %+v", a)
	}
}

// (a) A diagnostic round whose reservation cannot be written skips that provider's read; it must still
// carry the provider's cached entry into the snapshot it writes.
func TestB121SkippedProviderKeepsItsEntryInNativeSnapshot(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file modes do not stop root")
	}
	h := newB121(t)
	h.refresh(context.Background(), h.t0)
	dir := filepath.Join(h.cache, "observed", "reader-attempts")
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	lcElapse()
	_ = refreshNative(context.Background(), h.paths(), h.t0.Add(NativeEvery), true)
	s := loadNative(h.cache)
	if s == nil {
		t.Fatal("native.json not readable")
	}
	for _, e := range s.Providers {
		if e.Provider == "zai" {
			return
		}
	}
	t.Fatalf("native.json lost the zai entry: %+v", s.Providers)
}

// (c) A refresh the user asked for reads again at once after a failed round; an automatic one still
// waits out the back-off.
func TestB121ManualRefreshSkipsTheFailureBackoffOnce(t *testing.T) {
	h := newB121(t)
	h.refresh(context.Background(), h.t0)
	h.fail.Store(true)
	failed := h.t0.Add(NativeEvery)
	h.refresh(context.Background(), failed)
	h.calls.Store(0)
	h.refresh(context.Background(), failed.Add(time.Minute))
	if h.calls.Load() != 0 {
		t.Fatalf("an automatic round inside the back-off read the endpoint %d times", h.calls.Load())
	}
	h.fail.Store(false)
	h.refresh(WithManualRefresh(context.Background()), failed.Add(2*time.Minute))
	if h.calls.Load() == 0 {
		t.Fatal("the user's refresh was held behind the failure back-off")
	}
	if a := h.account(failed.Add(3 * time.Minute)); a == nil || a.retained || len(a.Windows) != 1 {
		t.Fatalf("after the user's refresh: %+v", a)
	}
}
