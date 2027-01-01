package quota

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func b15ZaiAdmitted(t *testing.T) (Paths, string) {
	t.Helper()
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	writeLegacyConsent(t, `"zai":{"allowed":true,`+legacyAt+`,"readerId":"native:zai","backend":"native"}`)
	cache := t.TempDir()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if g, ok := p.ReaderAccessGrant("zai"); !ok || g.ConfigSource == nil {
		t.Fatalf("fixture: ZCode route not admitted: %+v %v", g, ok)
	}
	return p, cache
}

// Invariant (b15-owner-1): an admitted ZCode/GLM reader is "not_read" only when no read was ever
// started. A recorded attempt that never finished (killed, hung on a prompt) names its cause.
func TestB15DoctorZaiUnfinishedAttemptNamesItsCause(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	now := time.Now()
	if !saveZaiConfigState(cache, zaiConfigState{SchemaVersion: 1, AttemptAt: now.Add(-time.Hour), NextAt: now.Add(-55 * time.Minute)}) {
		t.Fatal("save")
	}
	r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if r.State == "unavailable:not_read" || r.Cause == "" {
		t.Fatalf("started-but-unfinished zai read has no cause: %+v", r)
	}
}

// AUD-04 (regression of #1847): the dispatcher reserves an attempt before the collector writes its own
// checkpoint. A first read interrupted between the two is an unfinished attempt whose request is
// unknown, for both ZCode routes, until a later result is published.
func TestDoctorZaiReservationWithoutCheckpointIsAnUnfinishedAttempt(t *testing.T) {
	routes := map[string]func(t *testing.T) (Paths, string){
		"provider-file": b15ZaiAdmitted,
		"saved-login": func(t *testing.T) (Paths, string) {
			isolateHome(t)
			t.Setenv("Z_AI_API_KEY", "")
			home, _ := os.UserHomeDir()
			writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
			grantZCodeLogin(t)
			grantZCodeKeychain(t, "allow")
			cache := t.TempDir()
			return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), cache
		},
	}
	for source, admitted := range routes {
		t.Run(source, func(t *testing.T) {
			p, cache := admitted(t)
			now := time.Now().UTC()
			if r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai"); r.Cause != "not_read" || r.Refresh == nil || r.Refresh.Source != source || r.Refresh.Dispatched == nil || *r.Refresh.Dispatched {
				t.Fatalf("before any attempt: %+v, refresh %+v", r, r.Refresh)
			}
			if _, err := startReaderAttempt(context.Background(), cache, "zai", source, now.Add(-10*time.Second), now.Add(5*time.Minute)); err != nil {
				t.Fatal(err)
			}
			if at := loadZaiConfigState(cache).AttemptAt; !at.IsZero() {
				t.Fatalf("fixture: the collector already wrote a checkpoint at %v", at)
			}
			r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
			if r.State != "unavailable:reader_error:timeout" || r.Refresh == nil || r.Refresh.Source != source || r.Refresh.Result != "timeout" || r.Refresh.Dispatched != nil {
				t.Fatalf("an interrupted reservation reads as %+v, refresh %+v", r, r.Refresh)
			}
		})
	}
}

// AUD-04 (macrevb-1866-2): removing a key erases the reading that answered the last reservation, so that one is no
// unfinished attempt; a reservation made after the removal is. An entry of an earlier version has no removal time.
func TestDoctorZaiReservationAfterAKeyRemovalIsAnUnfinishedAttempt(t *testing.T) {
	for _, version := range []string{"current", "earlier"} {
		t.Run(version, func(t *testing.T) {
			p, cache := b15ZaiAdmitted(t)
			now := time.Now().UTC()
			if err := SetManualKey(cache, "zai", fakeZaiKey, "global"); err != nil {
				t.Fatal(err)
			}
			// The snapshot began before the reservation that its reading answered.
			b, _ := json.Marshal(nativeSnap{SchemaVersion: 1, ObservedAt: now.Add(-10 * time.Minute),
				Providers: []nativeCacheEntry{{Provider: "zai", Status: "ok", ObservedAt: now.Add(-8 * time.Minute)}}})
			if err := writeAtomic(nativePath(cache), b); err != nil {
				t.Fatal(err)
			}
			if _, err := startReaderAttempt(context.Background(), cache, "zai", zaiPastedKey, now.Add(-9*time.Minute), now.Add(-4*time.Minute)); err != nil {
				t.Fatal(err)
			}
			if err := RemoveManualKey(cache, "zai"); err != nil {
				t.Fatal(err)
			}
			later := time.Now().UTC().Add(time.Minute)
			if version == "earlier" {
				snap := loadNative(cache)
				snap.Providers[0].ReadingErasedAt = nil
				later = snap.Providers[0].NativeNextAttemptAt.Add(time.Minute)
				b, _ := json.Marshal(snap)
				if err := writeAtomic(nativePath(cache), b); err != nil {
					t.Fatal(err)
				}
			}
			if r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai"); r.Refresh == nil || r.Refresh.Source != zaiProviderFile || r.Refresh.Result != "not_read" {
				t.Fatalf("the erased reading's reservation reads as %+v, refresh %+v", r, r.Refresh)
			}
			if _, err := startReaderAttempt(context.Background(), cache, "zai", zaiProviderFile, later, later.Add(5*time.Minute)); err != nil {
				t.Fatal(err)
			}
			r := diagnosticRow(t, ReaderDiagnostics(p, later.Add(time.Second)), "zai")
			if r.State != "unavailable:reader_error:timeout" || r.Refresh == nil || r.Refresh.Result != "timeout" || r.Refresh.Dispatched != nil {
				t.Fatalf("a reservation after the removal reads as %+v, refresh %+v", r, r.Refresh)
			}
		})
	}
}

// AUD-04 (macrevb-1866-2): the ZCode routes share one reservation and one checkpoint. A read interrupted on one route is
// no attempt of the route selected after it.
func TestDoctorZaiReservationCountsOnlyForItsRoute(t *testing.T) {
	for _, reached := range []string{"reservation", "checkpoint", "checkpoint of an earlier version", "reservation after an older checkpoint"} {
		t.Run(reached, func(t *testing.T) {
			p, cache := b15ZaiAdmitted(t)
			now := time.Now().UTC()
			reserve := func(route string, at time.Time) {
				t.Helper()
				if _, err := startReaderAttempt(context.Background(), cache, "zai", route, at, at.Add(5*time.Minute)); err != nil {
					t.Fatal(err)
				}
			}
			interrupt := func(route string, at time.Time) {
				t.Helper()
				if reached == "reservation" {
					reserve(route, at)
					return
				}
				checkpointAt, checkpointRoute := at, route
				switch reached {
				case "checkpoint of an earlier version":
					checkpointRoute = ""
				case "reservation after an older checkpoint":
					checkpointAt = at.Add(-10 * time.Minute)
				}
				reserve(route, checkpointAt)
				if !saveZaiConfigState(cache, zaiConfigState{SchemaVersion: 1, AttemptAt: checkpointAt,
					NextAt: checkpointAt.Add(5 * time.Minute), AttemptRoute: checkpointRoute}) {
					t.Fatal("save checkpoint")
				}
				if checkpointAt.Before(at) {
					reserve(route, at)
				}
			}
			expect := func(source, result string, dispatched bool) {
				t.Helper()
				r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
				if r.Refresh == nil || r.Refresh.Source != source || r.Refresh.Result != result || (r.Refresh.Dispatched != nil) != dispatched {
					t.Fatalf("want %s on %s, got %+v, refresh %+v", result, source, r, r.Refresh)
				}
				// The quota report (panel, widget and app) says the same.
				wantStatus, wantReason, wantError := "missing", "not read yet", ""
				if result == "timeout" {
					wantStatus, wantReason, wantError = "unavailable", "timeout", "timeout"
				}
				for _, s := range ReadPermitted(p, now).Sources {
					if s.Source != "native:zai" {
						continue
					}
					if s.Status != wantStatus || s.Reason != wantReason || s.ErrorCode != wantError {
						t.Fatalf("want quota status %q, reason %q and error %q on %s, got %+v", wantStatus, wantReason, wantError, source, s)
					}
					return
				}
				t.Fatal("the report has no GLM source")
			}
			interrupt(zaiProviderFile, now.Add(-time.Minute))
			expect(zaiProviderFile, "timeout", false)
			home, _ := os.UserHomeDir()
			if err := os.Remove(filepath.Join(home, ".zcode", "v2", "provider_config.json")); err != nil { // its key wins over a login
				t.Fatal(err)
			}
			writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
			grantZCodeLogin(t)
			grantZCodeKeychain(t, "allow")
			p = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			expect(zaiSavedLogin, "not_read", true)
			reserve(zaiSavedLogin, now.Add(-10*time.Second))
			expect(zaiSavedLogin, "timeout", false)
		})
	}
}

// Invariant (b15-owner-1): an explicit refresh that cannot read (another read holds the lock)
// leaves a recorded cause, never "not_read".
func TestB15ManualRefreshBlockedByLockRecordsCause(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	now := time.Now()
	lock := filepath.Join(cache, "observed", "zai.lock")
	if err := os.MkdirAll(filepath.Dir(lock), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx := WithManualRefresh(productionReaderContext(context.Background(), p, "zai"))
	collectZaiConfig(ctx, nil, cache, now)
	r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if r.State == "unavailable:not_read" {
		t.Fatalf("explicit refresh left no recorded cause: %+v", r)
	}
}

// Doctor reports the last failure and shows a countdown only when the backoff can end in a retry.
func TestB15DoctorZaiBackoffShowsCodeAndNextRetry(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	now := time.Now()
	good := &nativeCacheEntry{Status: "ok", ObservedAt: now.Add(-30 * time.Minute)}
	access, blocked := zaiConfigAdmission(productionReaderContext(context.Background(), p, "zai"))
	if blocked != "" || access.LoginGeneration == "" {
		t.Fatalf("fixture requires an admitted ZCode route with a known generation (blocked=%q)", blocked)
	}
	for _, tt := range []struct {
		name, availability, code, wantNextRetry string
	}{
		{name: "timed-backoff", availability: "upstream_changed", code: "timeout", wantNextRetry: `"600s"`},
		{name: "authentication-hold", availability: "expired_login", code: "http_401"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := zaiConfigState{SchemaVersion: 1, LoginGeneration: access.LoginGeneration, GoodGeneration: access.LoginGeneration, AttemptAt: now.Add(-time.Minute), NextAt: now.Add(10 * time.Minute),
				Failures: 1, Availability: tt.availability, ErrorCode: tt.code, Good: good}
			if !saveZaiConfigState(cache, s) {
				t.Fatal("save")
			}
			r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
			if r.State != "unavailable:reader_error:"+tt.code || r.Cause != tt.code {
				t.Fatalf("backoff state hides the failure code: %+v", r)
			}
			b, err := json.Marshal(r)
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(b, &fields); err != nil {
				t.Fatal(err)
			}
			if got := string(fields["nextRetry"]); got != tt.wantNextRetry {
				t.Fatalf("doctor JSON nextRetry = %q, want %q (empty means omitted)", got, tt.wantNextRetry)
			}
		})
	}
}

// Invariant (b15-owner-1): an explicit refresh bypasses the backoff once (the lock and the 30 s
// anti-spam floor still apply); an automatic read does not.
func TestB15ManualRefreshBypassesBackoffOnce(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	now := time.Now()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if checkpoint := loadZaiConfigState(cache); checkpoint.AttemptRoute != zaiProviderFile || !checkpoint.AttemptAt.Equal(now) {
			t.Errorf("checkpoint before the read: route %q at %v", checkpoint.AttemptRoute, checkpoint.AttemptAt)
		}
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	useClient(t, server, "api.z.ai")
	back := func(at time.Time) {
		s := zaiConfigState{SchemaVersion: 1, AttemptAt: at, NextAt: now.Add(40 * time.Minute),
			Failures: 3, Availability: "upstream_changed", ErrorCode: "timeout"}
		if !saveZaiConfigState(cache, s) {
			t.Fatal("save")
		}
	}
	base := productionReaderContext(context.Background(), p, "zai")
	back(now.Add(-2 * time.Minute))
	collectZaiConfig(base, nil, cache, now)
	if got := loadZaiConfigState(cache).AttemptAt; !got.Equal(now.Add(-2 * time.Minute)) {
		t.Fatalf("an automatic read inside the backoff ran: attempt %v", got)
	}
	collectZaiConfig(WithManualRefresh(base), nil, cache, now)
	if got := loadZaiConfigState(cache).AttemptAt; got.Before(now.Add(-time.Second)) {
		t.Fatalf("explicit refresh did not bypass the backoff: attempt %v", got)
	}
	back(now.Add(-5 * time.Second))
	collectZaiConfig(WithManualRefresh(base), nil, cache, now)
	if got := loadZaiConfigState(cache).AttemptAt; !got.Equal(now.Add(-5 * time.Second)) {
		t.Fatalf("explicit refresh inside the 30 s floor ran: attempt %v", got)
	}
}

// Invariant (macrev2-1794-1, D692 last-good retention): a refresh that lost the provider lock never
// rewrites the reading cache, so a read that completes while it is deferred keeps its reading,
// availability and generation.
func TestReview1794BlockedRefreshPreservesConcurrentSuccess(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	now := time.Now()
	lock := filepath.Join(cache, "observed", "zai.lock")
	if err := os.MkdirAll(filepath.Dir(lock), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx := WithManualRefresh(productionReaderContext(context.Background(), p, "zai"))
	access, _ := zaiConfigAdmission(ctx)
	winner := zaiConfigState{SchemaVersion: 1, LoginGeneration: access.LoginGeneration, GoodGeneration: access.LoginGeneration,
		AttemptGeneration: access.LoginGeneration, AttemptAt: now.UTC(), NextAt: now.Add(5 * time.Minute).UTC(), Availability: "ok",
		Good: &nativeCacheEntry{Status: "ok", ObservedAt: now.UTC()}}
	// The lock holder publishes its completed read inside the deferred refresh's window: after the
	// deferred refresh decided no read had finished yet, before it records its deferral.
	zaiDeferredBeforeWrite = func() {
		if !saveZaiConfigState(cache, winner) {
			t.Error("winner save")
		}
	}
	t.Cleanup(func() { zaiDeferredBeforeWrite = nil })
	collectZaiConfig(ctx, nil, cache, now)
	got := loadZaiConfigState(cache)
	if got.Availability != "ok" || got.Good == nil || got.GoodGeneration != access.LoginGeneration || got.LoginGeneration != access.LoginGeneration || !got.AttemptAt.Equal(winner.AttemptAt) {
		t.Fatalf("completed reading overwritten by a deferred refresh: %+v", got)
	}
	if r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai"); r.Cause == "refresh_deferred" || r.State == "unavailable:not_read" {
		t.Fatalf("doctor hides the completed read: %+v", r)
	}
}

// Invariant (macrev2-1794-2): a manual refresh the production dispatcher defers on an active attempt
// reservation records a fixed cause; the provider is not called and the reservation keeps its deadline.
func TestReview1794ProductionBudgetRecordsCause(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	useClient(t, server, "api.z.ai")
	now := time.Now().UTC()
	if _, err := startReaderAttempt(context.Background(), cache, "zai", zaiProviderFile, now.Add(-10*time.Second), now.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	before, err := readReaderAttempt(cache, "zai")
	if err != nil {
		t.Fatal(err)
	}
	if err := ExecuteScopeRefresh(WithManualRefresh(context.Background()), p, consent.ScopeZaiAccountUsageAPIKey, now); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 0 {
		t.Fatalf("deferred refresh called the provider %d times", calls.Load())
	}
	after, err := readReaderAttempt(cache, "zai")
	if err != nil || !after.NextAttemptAt.Equal(before.NextAttemptAt) {
		t.Fatalf("reservation moved: before %+v after %+v (%v)", before, after, err)
	}
	r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if r.State != "unavailable:refresh_deferred" || r.Cause != "refresh_deferred" {
		t.Fatalf("deferred manual refresh has no fixed cause: %+v", r)
	}
	if r.NextRetry == "" {
		t.Fatalf("deferred manual refresh has no next retry: %+v", r)
	}
}
