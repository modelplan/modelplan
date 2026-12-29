// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// macrevb-1624-1: a permitted stamp or seal commit whose cache write fails is not a commit.
// Invariant: a derived ZCode stamp is memoized, and a read's seal is reported resolved, only after
// it was actually written to disk.
func TestA04ZCodeStampWriteErrorIsNotACommit(t *testing.T) {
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
	path := zcodeStampPath(cache)
	key := cache + "\x00" + dir
	// The destination is unusable: a directory where the stamp file goes makes the atomic rename fail.
	breakDest := func() {
		if err := os.RemoveAll(path); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(path+"/blocker", 0o700); err != nil {
			t.Fatal(err)
		}
	}
	breakDest()
	zcodeStampMemo.Delete(key)
	project := func() Paths {
		p := Paths{Cache: cache, ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{}}}
		applyZCodeLogin(&p, home, captured, consent.Automatic, false)
		return p
	}
	if p := project(); p.ZCodeLoginRoute != "selected" {
		t.Fatalf("failed save: route %q, want selected (the in-memory stamp is still right for this pass)", p.ZCodeLoginRoute)
	}
	if _, memo := zcodeStampMemo.Load(key); memo {
		t.Fatal("a stamp whose write failed was memoized")
	}
	// The destination recovers; the next projection, with unchanged sign-in metadata, writes.
	if err := os.RemoveAll(path); err != nil {
		t.Fatal(err)
	}
	if p := project(); p.ZCodeLoginRoute != "selected" {
		t.Fatalf("recovered: route %q", p.ZCodeLoginRoute)
	}
	if zcodeLastStamp(cache, dir) == "" {
		t.Fatal("the next projection did not write the stamp once the destination recovered")
	}
	if _, memo := zcodeStampMemo.Load(key); !memo {
		t.Fatal("a written stamp was not memoized")
	}

	// A read's seal whose write fails is not reported as resolved.
	breakDest()
	admit := func() bool { return true }
	if stamp, seal := zcodeRememberSeal(cache, dir, zcodeSelected{family: "zai"}, "os", map[string]any{"zcodejwttoken": "sealed"}, "{\"subject\":\"a\"}", admit); stamp != "" || seal != "" {
		t.Fatalf("a seal whose write failed was reported resolved: stamp %q seal %q", stamp, seal)
	}
	// The same with no grant-bound admission (nil): the write error is still not a commit.
	if stamp, seal := zcodeRememberSeal(cache, dir, zcodeSelected{family: "zai"}, "os", map[string]any{"zcodejwttoken": "sealed"}, "{\"subject\":\"a\"}", nil); stamp != "" || seal != "" {
		t.Fatalf("nil admission: a seal whose write failed was reported resolved: stamp %q seal %q", stamp, seal)
	}
}
