package quota

import (
	"context"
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
