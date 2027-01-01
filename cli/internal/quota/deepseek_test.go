package quota

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var deepseekNow = time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)

// Fixtures follow the documented reply shape that Pulse's DeepSeekUsageService decodes (every figure a string).
const deepseekReplyCNY = `{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"110.00","granted_balance":"10.00","topped_up_balance":"100.00"}]}`
const deepseekReplyTwo = `{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"0.00","granted_balance":"0.00","topped_up_balance":"0.00"},{"currency":"USD","total_balance":"12.50","granted_balance":"2.50","topped_up_balance":"10.00"}]}`

func parseDS(t *testing.T, raw string) (nativeCacheEntry, *Credits) {
	t.Helper()
	var r deepseekReply
	if err := json.Unmarshal([]byte(raw), &r); err != nil {
		t.Fatal(err)
	}
	return parseDeepSeek(r, deepseekNow)
}

func TestDeepSeekBalanceGrantedAndToppedUp(t *testing.T) {
	e, c := parseDS(t, deepseekReplyCNY)
	if e.Status != "ok" || len(e.Windows) != 0 || c == nil || *c.Balance != 110 || c.Currency != "CNY" || c.Unit != "money" ||
		*c.Granted != 10 || *c.ToppedUp != 100 || c.Exhausted || len(c.Wallets) != 0 {
		t.Fatalf("%+v %+v", e, c)
	}
}

func TestDeepSeekChoosesFirstCurrencyWithMoneyAndKeepsAll(t *testing.T) {
	_, c := parseDS(t, deepseekReplyTwo)
	if c.Currency != "USD" || *c.Balance != 12.5 || len(c.Wallets) != 2 {
		t.Fatalf("%+v", c)
	}
}

func TestDeepSeekUnparseableFigureIsAbsentNotZero(t *testing.T) {
	for _, raw := range []string{`{}`, `{"balance_infos":[]}`, `{"balance_infos":[{"currency":"CNY"}]}`, `{"balance_infos":[{"currency":"CNY","total_balance":"abc"}]}`,
		`{"balance_infos":[{"currency":"CNY","total_balance":"-5"}]}`, `{"balance_infos":[{"currency":"","total_balance":"1"}]}`} {
		if e, c := parseDS(t, raw); e.Status != "error" || c != nil || e.ErrorCode != "schema_changed" {
			t.Fatal("accepted", raw, e)
		}
	}
	e, c := parseDS(t, `{"balance_infos":[{"currency":"CNY","total_balance":"5","granted_balance":"x"}]}`)
	if e.Status != "ok" || c.Granted != nil || c.ToppedUp != nil {
		t.Fatalf("%+v", c)
	}
}

func TestDeepSeekIsAvailableFalseMarksExhausted(t *testing.T) {
	_, c := parseDS(t, `{"is_available":false,"balance_infos":[{"currency":"CNY","total_balance":"0.00"}]}`)
	if !c.Exhausted || *c.Balance != 0 {
		t.Fatalf("%+v", c)
	}
}

func TestDeepSeekBaselineBasis(t *testing.T) {
	t0 := deepseekNow
	m := AdvanceDeepSeekMark(nil, 100, t0)
	if m.Peak != 100 || !m.SetAt.Equal(t0) {
		t.Fatal(m)
	}
	t1 := t0.Add(time.Hour)
	if m2 := AdvanceDeepSeekMark(&m, 60, t1); m2.Peak != m.Peak || m2.SetAt != m.SetAt || *m2.Last != 60 {
		t.Fatal("a fall must keep the mark", m2)
	}
	if m3 := AdvanceDeepSeekMark(&m, 150, t1); m3.Peak != 150 || !m3.SetAt.Equal(t1) {
		t.Fatal("a rise is a top-up", m3)
	}
	if f := DeepSeekUsedFraction(60, 100); f == nil || math.Abs(*f-0.4) > 1e-9 {
		t.Fatal(f)
	}
	if DeepSeekUsedFraction(0, 0) != nil || *DeepSeekUsedFraction(200, 100) != 0 {
		t.Fatal("peak 0 has no denominator; clamp")
	}
	if DefaultBalanceBasis != BasisSinceTopUp {
		t.Fatal("default basis")
	}
}

func TestDeepSeekSmallTopUp(t *testing.T) {
	var marks *balanceMarks
	read := func(currency string, balance float64, hour int) *Credits {
		c := &Credits{Currency: currency, Balance: &balance, Unit: "money"}
		marks = advanceBalanceMarks(marks, "ref-a", c, deepseekNow.Add(time.Duration(hour)*time.Hour))
		return c
	}
	read("USD", 100, 0)
	read("USD", 70, 1)
	read("CNY", 200, 2)
	data, err := json.Marshal(marks)
	if err != nil {
		t.Fatal(err)
	}
	marks = nil
	if err := json.Unmarshal(data, &marks); err != nil {
		t.Fatal(err)
	}
	c := read("USD", 80, 3)
	if *c.Peak != 80 || !c.PeakSince.Equal(deepseekNow.Add(3*time.Hour)) {
		t.Fatalf("100 → 70 → 80: peak %g since %v", *c.Peak, c.PeakSince)
	}
	if c := read("CNY", 150, 4); *c.Peak != 200 {
		t.Fatalf("CNY peak %g", *c.Peak)
	}
	_, other := parseDS(t, `{"balance_infos":[{"currency":"CNY","total_balance":"150"},{"currency":"USD","total_balance":"60"}]}`)
	marks = advanceBalanceMarks(marks, "ref-a", other, deepseekNow.Add(5*time.Hour))
	if *marks.Marks["USD"].Last != 60 {
		t.Fatal("secondary wallet reading was lost")
	}
	legacy := DeepSeekMark{Peak: 100, SetAt: deepseekNow}
	fall := AdvanceDeepSeekMark(&legacy, 70, deepseekNow.Add(time.Hour))
	if fall.Peak != 100 || AdvanceDeepSeekMark(&fall, 80, deepseekNow.Add(2*time.Hour)).Peak != 80 {
		t.Fatal("legacy mark did not retain its peak until the first observed rise")
	}
}

func TestDeepSeekRecordsPeakWithoutTheKey(t *testing.T) {
	var marks *balanceMarks
	one := func(ref string, v float64, at time.Time) *Credits {
		b := v
		c := &Credits{Balance: &b, Currency: "CNY", Unit: "money"}
		marks = advanceBalanceMarks(marks, ref, c, at)
		return c
	}
	a := one("ref-a", 100, deepseekNow)
	b := one("ref-a", 70, deepseekNow.Add(time.Hour))
	if *a.Peak != 100 || *b.Peak != 100 || !b.PeakSince.Equal(deepseekNow) {
		t.Fatal(a.Peak, b.Peak, b.PeakSince)
	}
	if c := one("ref-a", 120, deepseekNow.Add(2*time.Hour)); *c.Peak != 120 {
		t.Fatal("top-up")
	}
	if c := one("ref-b", 20, deepseekNow.Add(3*time.Hour)); *c.Peak != 20 || !c.PeakSince.Equal(deepseekNow.Add(3*time.Hour)) || len(marks.Marks) != 1 {
		t.Fatal("another key's mark was carried", *c.Peak, marks)
	}
	if c := one("", 20, deepseekNow); c.Peak != nil || marks != nil {
		t.Fatal("a mark kept without a key binding")
	}
	if bb, _ := json.Marshal(marks); strings.Contains(string(bb), "synthetic") {
		t.Fatal("key in marks")
	}
}

func TestFetchDeepSeekSendsBearerKeyToBalanceRoute(t *testing.T) {
	const secret = "sk-synthetic-secret-key"
	var gotAuth, gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotPath = r.Header.Get("Authorization"), r.URL.Path
		w.Write([]byte(deepseekReplyCNY))
	}))
	defer srv.Close()
	e, _ := fetchDeepSeek(context.Background(), readerFixtureClient(t, srv, "api.deepseek.com"), "global", secret, deepseekNow)
	if e.Status != "ok" || gotAuth != "Bearer "+secret || gotPath != "/user/balance" {
		t.Fatalf("%+v %q %q", e, gotAuth, gotPath)
	}
	if b, _ := json.Marshal(e); strings.Contains(string(b), secret) {
		t.Fatal("key reached the entry")
	}
	// Failures carry codes, never the key.
	for status, code := range map[int]string{401: "http_401", 429: "http_429", 500: "http_5xx"} {
		bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) }))
		f, _ := fetchDeepSeek(context.Background(), readerFixtureClient(t, bad, "api.deepseek.com"), "global", secret, deepseekNow)
		bad.Close()
		if f.Status != "error" || f.ErrorCode != code || strings.Contains(f.Error, secret) {
			t.Fatal(status, f)
		}
	}
	if f, _ := fetchDeepSeek(context.Background(), readerFixtureClient(t, srv, "api.deepseek.com"), "global", "  ", deepseekNow); f.ErrorCode != "no_key" {
		t.Fatal(f)
	}
}

func TestDeepSeekNativeCacheProjectsABalanceAccountWithoutWindows(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key")
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "deepseek", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	e, c := parseDS(t, deepseekReplyCNY)
	e.Provider, e.Source = "deepseek", "api"
	e.SubscriptionRef = assignSubscription(p.Cache, "api-key:deepseek", "synthetic-key", deepseekNow) // read with this key
	b, _ := json.Marshal(nativeSnap{SchemaVersion: 1, ObservedAt: deepseekNow, Providers: []nativeCacheEntry{e}, Balances: map[string]*Credits{"deepseek": c}})
	if err := os.MkdirAll(filepath.Dir(nativePath(p.Cache)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := writeAtomic(nativePath(p.Cache), b); err != nil {
		t.Fatal(err)
	}
	r := Read(p, deepseekNow.Add(time.Minute))
	for _, a := range r.Accounts {
		if a.Source == "native:deepseek" {
			if len(a.Windows) != 0 || a.Credits == nil || *a.Credits.Balance != 110 || a.Credits.Currency != "CNY" {
				t.Fatalf("%+v", a)
			}
			return
		}
	}
	t.Fatalf("no deepseek account: %+v", r.Sources)
}

// macrevb-1447-1/-2. Invariant: a DeepSeek balance, peak and peak date belong to the key that read them. A switched key never
// shows the previous account's money (cache-only projection) nor inherits its peak, and Forget leaves neither on disk.
func deepseekTwoAccounts(t *testing.T) (func() int, *func()) {
	t.Helper()
	hits := 0
	var during func()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if during != nil {
			during()
		}
		if r.Header.Get("Authorization") == "Bearer synthetic-key-b" {
			_, _ = w.Write([]byte(`{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"20.00","granted_balance":"0.00","topped_up_balance":"20.00"}]}`))
			return
		}
		_, _ = w.Write([]byte(deepseekReplyCNY))
	}))
	old := nativeClient
	t.Cleanup(func() { srv.Close(); nativeClient = old })
	nativeClient = readerFixtureClient(t, srv, "api.deepseek.com")
	return func() int { return hits }, &during
}

func deepseekAccount(r Report) *Account {
	for i := range r.Accounts {
		if r.Accounts[i].Source == "native:deepseek" {
			return &r.Accounts[i]
		}
	}
	return nil
}

func TestDeepSeekKeySwitchNeverShowsOrInheritsTheOtherAccount(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	hits, _ := deepseekTwoAccounts(t)
	cache := t.TempDir()
	paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
	productionConsent(t, "deepseek", true)
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key-a")
	if err := RefreshNative(context.Background(), paths(), deepseekNow); err != nil || hits() != 1 {
		t.Fatal(err, hits())
	}
	a := deepseekAccount(ReadPermitted(paths(), deepseekNow.Add(time.Minute)))
	if a == nil || a.Credits == nil || *a.Credits.Balance != 110 || a.Credits.Peak == nil || *a.Credits.Peak != 110 {
		t.Fatalf("account A not shown: %+v", a)
	}
	// The key is replaced; until a read with it succeeds, nothing of account A may be projected.
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key-b")
	if a := deepseekAccount(ReadPermitted(paths(), deepseekNow.Add(2*time.Minute))); a != nil {
		t.Fatalf("account A's balance projected for key B: %+v", a.Credits)
	}
	later := deepseekNow.Add(NativeEvery + time.Minute)
	if err := RefreshNative(context.Background(), paths(), later); err != nil || hits() != 2 {
		t.Fatal(err, hits())
	}
	b := deepseekAccount(ReadPermitted(paths(), later.Add(time.Minute)))
	if b == nil || b.Credits == nil || *b.Credits.Balance != 20 {
		t.Fatalf("account B not shown: %+v", b)
	}
	if b.Credits.Peak == nil || *b.Credits.Peak != 20 || b.Credits.PeakSince == nil || !b.Credits.PeakSince.Equal(later) {
		t.Fatalf("account B inherited account A's peak: %v %v", b.Credits.Peak, b.Credits.PeakSince)
	}
	// Back to key A: its own history starts again (account B's peak 20 is not A's either).
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key-a")
	if a := deepseekAccount(ReadPermitted(paths(), later.Add(2*time.Minute))); a != nil {
		t.Fatalf("account B's balance projected for key A: %+v", a.Credits)
	}
}

func TestDeepSeekIdentityOffNeverProjectsAnUnboundBalance(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_IDENTITY", "off")
	deepseekTwoAccounts(t)
	cache := t.TempDir()
	paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
	productionConsent(t, "deepseek", true)
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key-a")
	if err := RefreshNative(context.Background(), paths(), deepseekNow); err != nil {
		t.Fatal(err)
	}
	// Without a key binding a cached balance cannot be told apart from another account's (MiniMax rule).
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key-b")
	if a := deepseekAccount(ReadPermitted(paths(), deepseekNow.Add(time.Minute))); a != nil {
		t.Fatalf("unbound balance projected: %+v", a.Credits)
	}
	if b, _ := os.ReadFile(nativePath(cache)); strings.Contains(string(b), `"peak"`) {
		t.Fatalf("a peak was kept without a key binding: %s", b)
	}
}

func deepseekResidue(t *testing.T, cache string) string {
	t.Helper()
	if _, err := os.Stat(filepath.Join(cache, "observed", "deepseek-baseline.json")); err == nil {
		return "deepseek-baseline.json"
	}
	b, err := os.ReadFile(nativePath(cache))
	if err != nil {
		return ""
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"balances", "balanceMarks"} {
		var m map[string]json.RawMessage
		_ = json.Unmarshal(doc[key], &m)
		if _, ok := m["deepseek"]; ok {
			return key
		}
	}
	return ""
}

func TestDeepSeekForgetErasesBalanceAndPeak(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	hits, during := deepseekTwoAccounts(t)
	cache := t.TempDir()
	paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
	productionConsent(t, "deepseek", true)
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key-a")
	if err := RefreshNative(context.Background(), paths(), deepseekNow); err != nil || hits() != 1 {
		t.Fatal(err, hits())
	}
	if deepseekResidue(t, cache) == "" {
		t.Fatal("fixture: nothing recorded")
	}
	productionConsent(t, "deepseek", false)
	if err := ForgetTool(paths(), "deepseek"); err != nil {
		t.Fatal(err)
	}
	if left := deepseekResidue(t, cache); left != "" {
		t.Fatal("Forget left the DeepSeek", left, "on disk")
	}

	// In flight: consent is withdrawn while the balance request is out. Nothing of that reading (balance or peak)
	// may be written, because the consent fence guards the one write.
	cache2 := t.TempDir()
	paths2 := func() Paths { return ProductionPaths(cache2, "1.0.0") }
	productionConsent(t, "deepseek", true)
	*during = func() { *during = nil; productionConsent(t, "deepseek", false) }
	_ = RefreshNative(context.Background(), paths2(), deepseekNow)
	if hits() != 2 {
		t.Fatal("fixture: no in-flight request", hits())
	}
	if left := deepseekResidue(t, cache2); left != "" {
		t.Fatal("a reading made across a consent withdrawal was written:", left)
	}
}

// macrevb-1447-9: a refusal committed after admission but before the balance request is dispatched
// must stop it. The balance branch carries the same consent-bound admission context as the other key reads.
func TestDeepSeekRefusalAfterAdmissionSendsNothing(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	hits, _ := deepseekTwoAccounts(t)
	cache := t.TempDir()
	productionConsent(t, "deepseek", true)
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key-a")
	orig := deepseekReader.Balance
	deepseekReader.Balance = func(ctx context.Context, c *http.Client, region, key string, now time.Time) (nativeCacheEntry, *Credits) {
		productionConsent(t, "deepseek", false) // the refusal commits after admission, before dispatch
		return orig(ctx, c, region, key, now)
	}
	t.Cleanup(func() { deepseekReader.Balance = orig })
	_ = RefreshNative(context.Background(), ProductionPaths(cache, "1.0.0"), deepseekNow)
	if hits() != 0 {
		t.Fatalf("%d balance request(s) sent after the refusal", hits())
	}
}
