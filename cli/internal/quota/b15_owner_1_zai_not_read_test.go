package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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

// Invariant (b15-owner-1): a failed read that is waiting out its backoff always shows its last
// failure code and the next retry time, also when an earlier read had succeeded.
func TestB15DoctorZaiBackoffShowsCodeAndNextRetry(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	now := time.Now()
	good := &codexbarEntry{Status: "ok", ObservedAt: now.Add(-30 * time.Minute)}
	access, _ := zaiConfigAdmission(productionReaderContext(context.Background(), p, "zai"))
	s := zaiConfigState{SchemaVersion: 1, LoginGeneration: access.LoginGeneration, GoodGeneration: access.LoginGeneration, AttemptAt: now.Add(-time.Minute), NextAt: now.Add(10 * time.Minute),
		Failures: 1, Availability: "upstream_changed", ErrorCode: "timeout", Good: good}
	if !saveZaiConfigState(cache, s) {
		t.Fatal("save")
	}
	r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if r.State != "unavailable:reader_error:timeout" || r.Cause != "timeout" {
		t.Fatalf("backoff state hides the failure code: %+v", r)
	}
	if r.NextRetry != "600s" {
		t.Fatalf("next retry %q, want 600s: %+v", r.NextRetry, r)
	}
}

// Invariant (b15-owner-1): an explicit refresh bypasses the backoff once (the lock and the 30 s
// anti-spam floor still apply); an automatic read does not.
func TestB15ManualRefreshBypassesBackoffOnce(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusInternalServerError) }))
	defer server.Close()
	useClient(t, server, "api.z.ai")
	now := time.Now()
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
