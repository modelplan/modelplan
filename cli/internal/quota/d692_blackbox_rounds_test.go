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
	if odd.ID == good.ID || !odd.Empty || odd.Code != zaiNoLimitsCode || *odd.Windows != 0 || odd.Cache != "kept_last_good" ||
		odd.Card != "stale" || odd.CardWindows != *good.Windows || odd.Anomaly != "empty" || odd.Responses[0].Shape == nil {
		t.Fatalf("empty round: %+v", odd)
	}
	if s := string(odd.Responses[0].Shape); !strings.Contains(s, `"limits":[]`) || !strings.Contains(s, `"?1":"string"`) {
		t.Fatalf("empty round shape: %s", s)
	}

	// A manual reread one minute after the empty answer, on the provider-file route, is sent (b12-owner-1,
	// #1677). The black box records the request, the still-empty answer's shape and the kept last good card.
	before := calls.Load()
	read(t0.Add(NativeEvery+time.Minute), true)
	manual := lastRecord(t, cache)
	if manual.Trigger != "manual" || calls.Load() != before+1 || manual.Skip != "" || len(manual.HTTP) != 1 || manual.HTTP[0] != 200 ||
		!manual.Empty || manual.Anomaly != "empty" || len(manual.Responses) != 1 || manual.Responses[0].Shape == nil ||
		manual.Cache != "kept_last_good" || manual.Card != "stale" || manual.CardWindows != *good.Windows {
		t.Fatalf("manual round: %+v (calls %d -> %d)", manual, before, calls.Load())
	}
	if s := string(manual.Responses[0].Shape); !strings.Contains(s, `"limits":[]`) {
		t.Fatalf("manual round shape: %s", s)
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

// D692-3: consent withdrawn while an admitted saved-sign-in read waits for its reset-credit answer. The
// reading is not published and the black box keeps at most a consent skip: no status, answer, shape or
// baseline.
func TestD692_CodexConsentWithdrawnMidReadLeavesNoAnswer(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	var withdrawn atomic.Bool
	srv.mu.Lock()
	srv.onRequest = func(path string) {
		if strings.HasSuffix(path, "/rate-limit-reset-credits") {
			withdrawn.Store(true)
			s, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Error(err)
				return
			}
			request := consent.Grant{RequestID: "withdraw-mid-read", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
				ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexAccountUsageSavedLogin}}
			hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return EraseScope(Paths{Cache: cache}, scope, forget) }}
			if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
				t.Error(err)
			}
		}
	}
	srv.mu.Unlock()
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow)
	if !withdrawn.Load() {
		t.Fatal("the read never reached the reset-credit request")
	}
	if s := loadAccount(cache); s != nil && s.Status == "ok" && s.Route == "oauth" {
		t.Fatal("the reading was published after consent was withdrawn")
	}
	for _, r := range blackbox.Records(cache, time.Now()) {
		if r.Skip != "consent" || len(r.HTTP) != 0 || len(r.Responses) != 0 || r.Windows != nil || r.Card != "" {
			t.Fatalf("a withdrawn round kept provider data: %+v", r)
		}
	}
	if b, err := os.ReadFile(filepath.Join(blackbox.Dir(cache), "last.json")); err == nil && strings.Contains(string(b), "codex") {
		t.Fatalf("a withdrawn round seeded the baseline: %s", b)
	}
}

// D692-6: Codex fails the read with a decode error quoting a usage body this reader cannot use. The line
// is a parse anomaly carrying the sanitized usage shape; neither the message nor the body's secrets are
// stored or exported.
func TestD692_CodexDecodeErrorBodyShapeIsKept(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	body := `{"user_id":"user-SYNTHETIC-77","email":"person.synthetic@example.invalid","plan_type":"zhipu-global-max",
"account_id":"acct_SYNTHETIC_451ce","rate_limit":{"primary_window":null,"secondary_window":null},"note":"SYNTHETIC vendor prose"}`
	_ = RefreshCodexAccount(context.Background(), cache, rpcErrorCodex(t, g3158DecodeErrorMessage(body)), acctNow)
	odd := lastRecord(t, cache)
	if odd.Route != "app-server" || odd.Anomaly != "parse" || len(odd.Responses) == 0 || odd.Responses[0].Label != "codex.usage" || odd.Responses[0].Shape == nil {
		t.Fatalf("decode-error round: %+v", odd)
	}
	if s := string(odd.Responses[0].Shape); !strings.Contains(s, `"primary_window":"null"`) {
		t.Fatalf("shape: %s", s)
	}
	id, shown, err := blackbox.Preview(cache, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	out, err := blackbox.Previewed(cache, id, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range [][]byte{shown, out} {
		for _, c := range append(blackboxCanaries, "Decode error", "prolite", "user-SYNTHETIC-77") {
			if strings.Contains(string(b), c) {
				t.Fatalf("export holds %q", c)
			}
		}
	}
	assertRingClean(t, cache, "Decode error", "user-SYNTHETIC-77")
}

// D692-7: a detected-key read fails transiently after the last good windows have reset. The refresh
// drops the reset window, and the logged card matches the production projection (Read).
func TestD692_RecordedCardMatchesTheProjectionAfterReset(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	t.Setenv("Z_AI_API_KEY", "test-key")
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	t0 := time.Now().UTC().Truncate(time.Second)
	var failing atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failing.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(b861Quota(t0)))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	if err := blackbox.Enable(p.Cache); err != nil {
		t.Fatal(err)
	}
	if err := RefreshNative(context.Background(), p, t0); err != nil {
		t.Fatal(err)
	}
	failing.Store(true)
	at := t0.Add(5*time.Hour + 30*time.Minute) // past the five-hour reset
	_ = RefreshNative(context.Background(), p, at)
	rec := lastRecord(t, p.Cache)
	if rec.Code != "http_5xx" || rec.Cache != "cleared" || rec.CacheWhy != "reset" {
		t.Fatalf("wrong decision after the last window reset: %+v", rec)
	}
	shown := 0
	r := Read(p, at)
	for _, a := range r.Accounts {
		if a.Source == "native:zai" {
			shown = len(a.Windows)
		}
	}
	if rec.CardWindows != shown || (shown == 0) != (rec.Card == "unreadable" || rec.Card == "no_usage_windows") {
		t.Fatalf("recorded card %s/%d, the projection shows %d windows", rec.Card, rec.CardWindows, shown)
	}
}

// D692-3, ZCode side: consent for the key scope withdrawn while the quota answer is on its way. The
// refresh is not published; the black box keeps no answer from it.
func TestD692_ZCodeConsentWithdrawnMidReadLeavesNoAnswer(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	t0 := time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour)
	cache := t.TempDir()
	var withdraw, withdrawn atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if withdraw.Load() && !withdrawn.Load() {
			withdrawn.Store(true)
			s, err := consent.EnsureStore(consent.Path())
			if err == nil {
				request := consent.Grant{RequestID: "withdraw-zai-mid-read", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
					ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeZaiAccountUsageAPIKey}}
				hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return EraseScope(Paths{Cache: cache}, scope, forget) }}
				_, err = consent.ApplyGrant(consent.Path(), request, hooks)
			}
			if err != nil {
				t.Error(err)
			}
		}
		_, _ = w.Write([]byte(zaiOddEmpty))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	t.Cleanup(lcRestart)
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	withdraw.Store(true)
	lcElapse()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	_ = ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, t0)
	if !withdrawn.Load() {
		t.Fatal("the read never reached the quota request")
	}
	for _, r := range blackbox.Records(cache, time.Now()) {
		if r.Skip != "consent" || len(r.HTTP) != 0 || len(r.Responses) != 0 || r.Windows != nil {
			t.Fatalf("a withdrawn round kept provider data: %+v", r)
		}
	}
	assertNoBaseline(t, cache)
}

func assertNoBaseline(t *testing.T, cache string) {
	t.Helper()
	if b, err := os.ReadFile(filepath.Join(blackbox.Dir(cache), "last.json")); err == nil && len(b) > 2 {
		t.Fatalf("a withdrawn round seeded the baseline: %s", b)
	}
}

func TestD692_CodexBlackboxRecordsDisplayedSessionLogFallback(t *testing.T) {
	isolateHome(t)
	home := poolHome(t, true)
	t.Setenv("CODEX_HOME", home)
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	// The runtime returns no windows. The app still has the local log windows.
	bin, _ := fakeCodex(t, `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"plus"}}}`)
	if err := RefreshCodexAccount(context.Background(), cache, bin, poolNow); err != nil {
		t.Fatal(err)
	}
	report := ReadPermitted(ProductionWatchPaths(cache), poolNow)
	if len(report.Accounts) != 1 || report.Accounts[0].Via != "" || len(report.Accounts[0].Windows) < 2 {
		t.Fatalf("fixture did not produce the session-log card: %+v", report.Accounts)
	}
	record := lastRecord(t, cache)
	if record.Windows == nil || *record.Windows != 0 || record.Card != "fresh" || record.CardWindows != len(report.Accounts[0].Windows) {
		t.Fatalf("recorded attempt and card = %v, %s/%d; displayed card has %d windows",
			record.Windows, record.Card, record.CardWindows, len(report.Accounts[0].Windows))
	}
}
