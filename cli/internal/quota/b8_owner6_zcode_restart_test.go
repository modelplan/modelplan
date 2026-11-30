// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// b8-owner-6 (build 7, 2026-11-30): on the owner's Mac ~/.zcode/v2 holds ZCode's sign-in files and
// an old provider_config.json that selects no key (the G3-158 shape). ZCode was read at 09:02 and
// gone by 09:17, Settings saying "waiting for the first reading". The verdict "this provider file
// selects no key" lived only in process memory (zcodeKeylessMemo), so every engine start chose the
// key route again: the report compared the key route's generation with the saved-login reading
// and showed nothing until the next due read re-classified the file. Synthetic fixtures only.

func zcodeForgetKeylessMemo() {
	zcodeKeylessMu.Lock()
	zcodeKeylessMemo = map[string]zcodeKeylessEntry{}
	zcodeKeylessMu.Unlock()
}

// readSignedInBehindStaleProviderFile runs the engine's first start: the key-scope refresh
// classifies the stale file and defers, the saved-login refresh reads.
func readSignedInBehindStaleProviderFile(t *testing.T, cache string, now time.Time) *flapServer {
	t.Helper()
	home, _ := os.UserHomeDir()
	writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
	writeZCodeProviders(t, home, zcodeStaleProviderFiles["no_selection"])
	z := newFlapServer(t)
	grantZCodeLogin(t)
	grantZCodeKeychain(t, "allow")
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, now); !errors.Is(err, consent.ErrReaderBusy) {
		t.Fatalf("first key-scope refresh: %v, want reader busy", err)
	}
	p = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, now); err != nil {
		t.Fatal(err)
	}
	if r, s, _ := zcodeReport(t, cache, now); zcodeAccount(r) == nil || z.calls.Load() != 1 {
		t.Fatalf("fixture: no reading after the first start: source %+v calls %d", s, z.calls.Load())
	}
	return z
}

func TestB8Owner6ReadZCodeSurvivesEngineRestart(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Cleanup(zcodeForgetKeylessMemo)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	z := readSignedInBehindStaleProviderFile(t, cache, now)

	zcodeForgetKeylessMemo() // the engine restarts: process memory is gone, the cache stays
	later := now.Add(2 * time.Minute)
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if !zcodeLoginRoute(p, "zai") {
		t.Fatal("after a restart the unchanged keyless provider file hid the sign-in again")
	}
	r, s, diags := zcodeReport(t, cache, later)
	if a := zcodeAccount(r); a == nil || len(a.Windows) == 0 {
		t.Fatalf("a read ZCode fell back to %+v after a restart", s)
	}
	if s.Status == "missing" {
		t.Fatalf("source %+v: a read subscription shows 'waiting for the first reading'", s)
	}
	if z.calls.Load() != 1 {
		t.Fatalf("restart sent %d requests, want none", z.calls.Load()-1)
	}
	assertNoZCodeSecret(t, cache, r, diags)
}

// A provider file ZCode rewrites with a key: the sign-in route holds only until its own refresh scans the
// new revision (under the key scope's admission, nothing sent); then the route moves back to the key.
func TestB8Owner6RewrittenProviderFileWithKeyMovesTheRouteBack(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Cleanup(zcodeForgetKeylessMemo)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	z := readSignedInBehindStaleProviderFile(t, cache, now)

	home, _ := os.UserHomeDir()
	time.Sleep(10 * time.Millisecond)
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	zcodeForgetKeylessMemo()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if !zcodeLoginRoute(p, "zai") {
		t.Fatal("the sign-in route was dropped before the new revision was scanned")
	}
	err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, now.Add(20*time.Minute))
	if !errors.Is(err, consent.ErrReaderBusy) || z.calls.Load() != 1 {
		t.Fatalf("scan of the keyed revision: %v, calls %d", err, z.calls.Load())
	}
	p = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if g, ok := p.ReaderAccessGrant("zai"); !ok || g.ConfigSource == nil || g.ConfigSource.Tool != "zcode" {
		t.Fatal("the rewritten provider file did not get its key route back")
	}
	if _, err := os.Stat(zcodeKeylessPath(cache)); !os.IsNotExist(err) {
		t.Fatalf("keyless verdict kept after a key was found: %v", err)
	}
}

// The flap the owner saw on builds 6 and 7: ZCode read, gone ("waiting for the first reading"), back without any
// action. ZCode rewrites provider_config.json (a new revision) and the engine restarts; reads go ok, fail, ok.
// The subscription never disappears: a transient failure keeps the last good reading, marked stale.
func TestB8Owner6ZCodeNeverFlapsToNotRead(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Cleanup(zcodeForgetKeylessMemo)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	z := readSignedInBehindStaleProviderFile(t, cache, now)
	home, _ := os.UserHomeDir()
	shown := func(step string, at time.Time, wantStale bool) {
		t.Helper()
		r, s, diags := zcodeReport(t, cache, at)
		a := zcodeAccount(r)
		if a == nil || len(a.Windows) == 0 || s.Status == "missing" {
			t.Fatalf("%s: ZCode disappeared (source %+v)", step, s)
		}
		if a.Stale != wantStale && !(wantStale && a.retained) {
			t.Fatalf("%s: stale=%t retained=%t, want stale %t (source %+v)", step, a.Stale, a.retained, wantStale, s)
		}
		assertNoZCodeSecret(t, cache, r, diags)
	}
	shown("first read", now, false)

	// ZCode rewrites its provider file (same content, new revision), then the engine restarts.
	time.Sleep(10 * time.Millisecond)
	writeZCodeProviders(t, home, zcodeStaleProviderFiles["no_selection"])
	shown("provider file rewritten", now.Add(time.Minute), false)
	zcodeForgetKeylessMemo()
	shown("engine restarted", now.Add(2*time.Minute), false)

	refresh := func(at time.Time) {
		t.Helper()
		p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
		if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, at); err != nil {
			t.Fatalf("refresh at %s: %v", at, err)
		}
	}
	z.status.Store(503) // a transient upstream failure
	refresh(now.Add(20 * time.Minute))
	if z.calls.Load() != 2 {
		t.Fatalf("calls %d, want the failed read", z.calls.Load())
	}
	shown("after a failed read", now.Add(21*time.Minute), true)
	z.status.Store(200)
	refresh(now.Add(80 * time.Minute)) // after the failure back-off
	if z.calls.Load() != 3 {
		t.Fatalf("calls %d, want the recovering read", z.calls.Load())
	}
	shown("after the next good read", now.Add(81*time.Minute), false)
}

// Forgetting GLM removes the kept verdict with the readings.
func TestB8Owner6ForgetDropsKeptVerdict(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Cleanup(zcodeForgetKeylessMemo)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	readSignedInBehindStaleProviderFile(t, cache, now)
	if _, err := os.Stat(zcodeKeylessPath(cache)); err != nil {
		t.Fatalf("verdict not kept: %v", err)
	}
	if err := forgetProductionReaderState(cache, "zai", consent.ScopeZaiAccountUsageAPIKey); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(zcodeKeylessPath(cache)); !os.IsNotExist(err) {
		t.Fatalf("verdict kept after forget: %v", err)
	}
}

// flapServer answers the quota endpoint with a status the test switches between reads.
type flapServer struct {
	calls, status atomic.Int32
}

func newFlapServer(t *testing.T) *flapServer {
	t.Helper()
	z := &flapServer{}
	z.status.Store(200)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		z.calls.Add(1)
		code := int(z.status.Load())
		w.WriteHeader(code)
		if code == 200 {
			_, _ = w.Write([]byte(zcodeQuotaBody))
		}
	}))
	t.Cleanup(server.Close)
	old := nativeClient
	t.Cleanup(func() { nativeClient = old })
	nativeClient = readerFixtureClient(t, server, "api.z.ai")
	return z
}
