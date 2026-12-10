// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
)

// D692 PR 1: the reader black box, through the real refresh entries. ZCode (provider-file route here;
// every route shares the loop) and Codex (saved sign-in): a good read, an odd read, a recovery. The odd
// answers carry synthetic secrets; none may reach the black box folder.

var blackboxCanaries = []string{"sk-SYNTHETIC0a1b2c3d4e5f", "person.synthetic@example.invalid", "acct_SYNTHETIC_451ce",
	"SYNTHETIC vendor prose", "zhipu-global-max", "@"}

func assertRingClean(t *testing.T, cache string, extra ...string) {
	t.Helper()
	var all []byte
	_ = filepath.Walk(blackbox.Dir(cache), func(p string, fi os.FileInfo, err error) error {
		if err == nil && fi.Mode().IsRegular() {
			b, _ := os.ReadFile(p)
			all = append(all, b...)
		}
		return nil
	})
	if len(all) == 0 {
		t.Fatal("the black box wrote nothing")
	}
	for _, c := range append(blackboxCanaries, extra...) {
		if strings.Contains(string(all), c) {
			t.Fatalf("black box folder holds %q", c)
		}
	}
}

func lastRecord(t *testing.T, cache string) blackbox.Record {
	t.Helper()
	recs := blackbox.Records(cache, time.Now())
	if len(recs) == 0 {
		t.Fatal("no black box records")
	}
	return recs[len(recs)-1]
}

const zaiOddEmpty = `{"code":200,"msg":"SYNTHETIC vendor prose","success":true,"data":{"limits":[],"plan":"zhipu-global-max",
"userEmail":"person.synthetic@example.invalid","apiKey":"sk-SYNTHETIC0a1b2c3d4e5f","accountId":"acct_SYNTHETIC_451ce"}}`

func zaiBlackboxRun(t *testing.T, on bool) (cache string, calls *atomic.Int32) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	t0 := time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour)
	var empty atomic.Bool
	calls = &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if empty.Load() {
			_, _ = w.Write([]byte(zaiOddEmpty))
			return
		}
		_, _ = w.Write([]byte(b861Quota(t0)))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	t.Cleanup(lcRestart)
	cache = t.TempDir()
	if on {
		if err := blackbox.Enable(cache); err != nil {
			t.Fatal(err)
		}
	}
	read := func(at time.Time, manual bool) {
		t.Helper()
		lcElapse()
		ctx := context.Background()
		if manual {
			ctx = WithManualRefresh(ctx)
		}
		p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
		if err := ExecuteScopeRefresh(ctx, p, consent.ScopeZaiAccountUsageAPIKey, at); err != nil {
			t.Fatal(err)
		}
	}
	read(t0, false)
	if !on {
		empty.Store(true)
		read(t0.Add(NativeEvery), false)
		return cache, calls
	}
	good := lastRecord(t, cache)
	if good.Provider != "zai" || good.Route != "provider-file" || good.Trigger != "auto" || good.Code != "" || good.Windows == nil || *good.Windows == 0 ||
		good.Cache != "replaced" || good.Card != "fresh" || len(good.HTTP) != 1 || good.HTTP[0] != 200 || good.Anomaly != "baseline" || good.Responses[0].Shape == nil {
		t.Fatalf("good round: %+v", good)
	}

	empty.Store(true)
	read(t0.Add(NativeEvery), false)
	odd := lastRecord(t, cache)
	if odd.ID == good.ID || !odd.Empty || odd.Code != "other" || *odd.Windows != 0 || odd.Cache != "kept_last_good" ||
		odd.Card != "stale" || odd.CardWindows != *good.Windows || odd.Anomaly != "empty" || odd.Responses[0].Shape == nil {
		t.Fatalf("empty round: %+v", odd)
	}
	if s := string(odd.Responses[0].Shape); !strings.Contains(s, `"limits":[]`) || !strings.Contains(s, `"?1":"string"`) {
		t.Fatalf("empty round shape: %s", s)
	}

	// A manual reread one minute after the empty answer, on the provider-file route: the outer loop lets it
	// through (b12-owner-1) but the reader's own state gate answers from its cache and nothing is sent.
	// The black box names that gate; PR 2 (one admission for manual and automatic reads) removes it.
	before := calls.Load()
	read(t0.Add(NativeEvery+time.Minute), true)
	manual := lastRecord(t, cache)
	if manual.Trigger != "manual" || calls.Load() != before || manual.Skip != "reader_gate" || manual.Card != "stale" {
		t.Fatalf("manual round: %+v (calls %d -> %d)", manual, before, calls.Load())
	}

	// Inside the floor an automatic read is skipped, and says so.
	read(t0.Add(NativeEvery+2*time.Minute), false)
	if skip := lastRecord(t, cache); skip.Skip != "not_due" || skip.Card != "stale" || len(skip.Responses) != 0 {
		t.Fatalf("skipped round: %+v", skip)
	}

	empty.Store(false)
	read(t0.Add(NativeEvery+zaiEmptyRetry+3*time.Minute), true)
	if back := lastRecord(t, cache); back.Code != "" || back.Cache != "replaced" || back.Card != "fresh" || back.Anomaly != "" {
		t.Fatalf("recovered round: %+v", back)
	}
	return cache, calls
}

func TestD692_BlackboxRecordsZCodeRoundsWithoutSecrets(t *testing.T) {
	cache, _ := zaiBlackboxRun(t, true)
	assertRingClean(t, cache)
}

func TestD692_BlackboxOffWritesNothing(t *testing.T) {
	cache, calls := zaiBlackboxRun(t, false)
	if calls.Load() == 0 {
		t.Fatal("no read happened")
	}
	if _, err := os.Stat(blackbox.Dir(cache)); !os.IsNotExist(err) {
		t.Fatalf("black box folder exists while off: %v", err)
	}
}

func TestD692_BlackboxRecordsCodexSavedSignInRounds(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	good := lastRecord(t, cache)
	if good.Provider != "codex" || good.Route != "oauth" || good.Code != "" || good.Windows == nil || *good.Windows == 0 ||
		good.Cache != "replaced" || good.Card != "fresh" || len(good.Responses) != 2 || good.Responses[0].Label != "codex.usage" {
		t.Fatalf("good round: %+v", good)
	}
	// A changed answer the reader cannot use, carrying synthetic identities.
	srv.mu.Lock()
	srv.body = []byte(`{"plan_type":"zhipu-global-max","email":"person.synthetic@example.invalid","account_id":"acct_SYNTHETIC_451ce",
"rate_limit":{"primary_window":null,"secondary_window":null},"note":"SYNTHETIC vendor prose sk-SYNTHETIC0a1b2c3d4e5f"}`)
	srv.mu.Unlock()
	_ = RefreshCodexAccount(WithManualRefresh(context.Background()), cache, "", acctNow.Add(10*time.Minute))
	odd := lastRecord(t, cache)
	if odd.Trigger != "manual" || odd.Code == "" || odd.Anomaly == "" || odd.Responses[0].Shape == nil {
		t.Fatalf("odd round: %+v", odd)
	}
	if odd.Cache != "kept_last_good" || odd.Card != "stale" || odd.CardWindows != *good.Windows {
		t.Fatalf("odd round lost the last good windows: %+v", odd)
	}
	assertRingClean(t, cache, codexTokenCanary, "acct-canary-id")
}
