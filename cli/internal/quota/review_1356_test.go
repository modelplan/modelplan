// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Review of #1356 (macrevb, round 1). Each test is named after its finding. Synthetic fixtures only.

// lcKeyedCaches: the cache folder of each running lcKeyed test.
var lcKeyedCaches sync.Map

// lcCacheOfDriver returns the cache folder lcKeyed made for this test.
func lcCacheOfDriver(t *testing.T, _ func(time.Duration) lcObserve) string {
	v, _ := lcKeyedCaches.Load(t.Name())
	return v.(string)
}

// lcKeyed runs a key reader through one good read and returns its observe/refresh helpers.
func lcKeyed(t *testing.T, id string) (lcDriver, func(time.Duration) lcObserve, func(time.Duration)) {
	t.Helper()
	d := lcLegacyHTTP(id)(t)
	cache := t.TempDir()
	lcKeyedCaches.Store(t.Name(), cache)
	t.Cleanup(func() { lcKeyedCaches.Delete(t.Name()) })
	observe := func(m time.Duration) lcObserve { return lcObserveAt(lcPaths(cache), id, d.source, d.at.Add(m)) }
	refresh := func(m time.Duration) { lcElapse(); _ = d.refresh(lcPaths(cache), d.at.Add(m)) }
	refresh(0)
	if o := observe(time.Minute); o.account == nil || len(o.account.Windows) == 0 {
		t.Fatalf("fixture: no reading (%+v)", o.sources)
	}
	return d, observe, refresh
}

func lcNoWindowsOf(t *testing.T, step string, o lcObserve, ref string) {
	t.Helper()
	if o.account != nil {
		t.Fatalf("%s: the previous key's reading is shown (%+v)", step, o.sources)
	}
	if o.row != nil {
		for _, a := range o.row.Accounts {
			if len(a.Windows) != 0 || ref != "" && a.SubscriptionRef != nil && *a.SubscriptionRef == ref {
				t.Fatalf("%s: the row keeps the previous key's windows or binding", step)
			}
		}
	}
}

// macrevb-1356-1: key A read, a transient failure keeps A; then key B is selected. Neither a pending
// retry (cache-only report) nor a failed B refresh shows A's windows or binding.
func TestReview1356KeySwitchNeverShowsTheRetainedReading(t *testing.T) {
	for _, id := range []string{"zai", "minimax", "opencodego"} {
		t.Run(id, func(t *testing.T) {
			d, observe, refresh := lcKeyed(t, id)
			d.fault(lcHTTP5xx)
			refresh(10 * time.Minute)
			kept := observe(11 * time.Minute)
			if kept.account == nil || !kept.account.retained || kept.account.Subscription == nil {
				t.Fatalf("same key: the stale reading is not kept (%+v)", kept.sources)
			}
			ref := kept.account.Subscription.Ref
			t.Setenv(nativeReaders[id].KeyEnv, "synthetic-key-b-"+id)
			lcNoWindowsOf(t, "pending retry after the switch", observe(12*time.Minute), ref)
			refresh(10*time.Minute + nativeRetryAfter + time.Minute)
			lcNoWindowsOf(t, "failed refresh with key B", observe(10*time.Minute+nativeRetryAfter+2*time.Minute), ref)
		})
	}
}

// macrevb-1356-2: cache-only doctor finds the lost ZCode join without opening Codex's rollouts, even
// with Codex local history admitted. The report path, as a control, does open them.
func TestReview1356DoctorStaysCacheOnly(t *testing.T) {
	c := lcCase{tool: "zai", setup: lcZCode(true, "")}
	d := c.setup(t)
	cache := t.TempDir()
	lcCaches.Store(t.Name(), cache)
	t.Cleanup(func() { lcCaches.Delete(t.Name()) })
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "r1356-codex-history", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCodexLocalHistory}}, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
	}}); err != nil {
		t.Fatal(err)
	}
	if err := d.refresh(lcPaths(cache), d.at); err != nil {
		t.Fatal(err)
	}
	s := loadNative(cache)
	for i := range s.Providers {
		if s.Providers[i].Provider == "zai" {
			s.Providers[i].ZCodeLoginGeneration = strings.Repeat("cd", 32)
		}
	}
	b, _ := json.Marshal(s)
	if err := os.WriteFile(nativePath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	home := os.Getenv("CODEX_HOME")
	day := filepath.Join(home, "sessions", "2026", "11", "21")
	if err := os.MkdirAll(day, 0o700); err != nil {
		t.Fatal(err)
	}
	rollout := filepath.Join(day, "rollout-2026-11-21T11-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c.jsonl")
	body := `{"timestamp":"2026-11-21T11:00:00Z","type":"session_meta","payload":{"source":"cli"}}` + "\n" +
		fmt.Sprintf(`{"timestamp":"2026-11-21T11:00:02Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","plan_type":"pro","primary":{"used_percent":10,"window_minutes":300,"resets_at":%d}}}}`, d.at.Add(3*time.Hour).Unix()) + "\n"
	if err := os.WriteFile(rollout, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	settled := time.Now().Add(-time.Hour)
	_ = os.Chtimes(rollout, settled, settled)
	forgetCodexRollouts()
	t.Cleanup(forgetCodexRollouts)
	now := d.at.Add(2 * time.Minute)
	before := rolloutReads.Load()
	lost := false
	for _, diag := range ReaderDiagnostics(lcPaths(cache), now) {
		if diag.Provider == "zai" && diag.State == readingLostState && diag.Cause == "reading_lost" {
			lost = true
		}
	}
	if opened := rolloutReads.Load() - before; opened != 0 {
		t.Fatalf("cache-only doctor opened %d Codex rollout files", opened)
	}
	if !lost {
		t.Fatal("doctor does not name the lost ZCode reading")
	}
	_ = ReadPermitted(lcPaths(cache), now)
	if rolloutReads.Load()-before == 0 {
		t.Fatal("control: the report did not read the admitted rollout, so the fixture proves nothing")
	}
}

// macrevb-1356-3: after a consent commit moves the reading key, a failed Antigravity read never brings
// back the earlier generation's reading; without that commit the same 503 keeps it, stale.
func TestReview1356AntigravityGenerationFence(t *testing.T) {
	for _, moved := range []bool{false, true} {
		t.Run(fmt.Sprintf("reading key moved=%t", moved), func(t *testing.T) {
			d := lcAntigravityFlags("")(t)
			cache := t.TempDir()
			observe := func(m time.Duration) lcObserve {
				return lcObserveAt(lcPaths(cache), "antigravity", d.source, d.at.Add(m))
			}
			if err := d.refresh(lcPaths(cache), d.at); err != nil {
				t.Fatal(err)
			}
			if o := observe(time.Minute); o.account == nil {
				t.Fatalf("fixture: no reading (%+v)", o.sources)
			}
			if moved {
				productionConsent(t, "kiro", false) // an unrelated, non-extension consent commit
			}
			d.fault(lcHTTP5xx)
			lcElapse()
			_ = d.refresh(lcPaths(cache), d.at.Add(10*time.Minute))
			o := observe(11 * time.Minute)
			switch {
			case moved && o.account != nil:
				t.Fatalf("an earlier generation's reading came back after the failure (%+v)", o.sources)
			case !moved && (o.account == nil || !o.account.retained):
				t.Fatalf("same generation: the stale reading is not kept (%+v)", o.sources)
			}
		})
	}
}

// A cut-off response keeps the stale reading with a transport cause. D692
// retains GLM windows on a no-plan result while the admitted key is the same.
func TestReview1356CutOffBodyIsTransient(t *testing.T) {
	for _, id := range []string{"zai", "minimax", "opencodego"} {
		t.Run(id, func(t *testing.T) {
			d, observe, refresh := lcKeyed(t, id)
			d.fault(lcCutBody)
			refresh(10 * time.Minute)
			o := observe(11 * time.Minute)
			if o.account == nil || !o.account.retained {
				t.Fatalf("a cut-off body dropped the reading (%+v)", o.sources)
			}
			if len(o.sources) != 1 || o.sources[0].ErrorCode != "network" {
				t.Fatalf("cause %+v, want network", o.sources)
			}
			if id != "zai" {
				return
			}
			d.fault(lcNoPlan)
			refresh(10*time.Minute + nativeRetryAfter + time.Minute)
			if o := observe(10*time.Minute + nativeRetryAfter + 2*time.Minute); o.account == nil || !o.account.retained {
				t.Fatalf("no-plan erased a window for the same key (%+v)", o.sources)
			}
		})
	}
	for _, code := range []string{"no_plan", "unsupported_login", "not_signed_in", "consent_required"} {
		if readingSurvivesFailure(code) {
			t.Errorf("%s keeps a reading; it means the account is gone", code)
		}
	}
}

// macrevb-1356-5: the lifecycle check rejects a fresh reading at a failure step and accepts a stale
// retained one there and a fresh one at recovery.
func TestReview1356LifecycleCheckNeedsStaleAfterFailure(t *testing.T) {
	_, observe, _ := lcKeyed(t, "minimax")
	fresh := observe(2 * time.Minute)
	if v := lcCheck(fresh, true); len(v) == 0 {
		t.Fatal("a fresh reading passed a failure step")
	}
	if v := lcCheck(fresh, false); len(v) != 0 {
		t.Fatalf("a fresh reading failed the recovery step: %v", v)
	}
	stale := fresh
	account := *fresh.account
	account.retained = true
	stale.account = &account
	row := *fresh.row
	row.State = "stale"
	stale.row = &row
	if v := lcCheck(stale, true); len(v) != 0 {
		t.Fatalf("a retained stale reading failed the failure step: %v", v)
	}
}
