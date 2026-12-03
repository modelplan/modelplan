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

func parseDS(t *testing.T, raw string) codexbarEntry {
	t.Helper()
	var r deepseekReply
	if err := json.Unmarshal([]byte(raw), &r); err != nil {
		t.Fatal(err)
	}
	return parseDeepSeek(r, deepseekNow)
}

func TestDeepSeekBalanceGrantedAndToppedUp(t *testing.T) {
	e := parseDS(t, deepseekReplyCNY)
	c := e.Credits
	if e.Status != "ok" || len(e.Windows) != 0 || c == nil || *c.Balance != 110 || c.Currency != "CNY" || c.Unit != "money" ||
		*c.Granted != 10 || *c.ToppedUp != 100 || c.Exhausted || len(c.Wallets) != 0 {
		t.Fatalf("%+v %+v", e, c)
	}
}

func TestDeepSeekChoosesFirstCurrencyWithMoneyAndKeepsAll(t *testing.T) {
	e := parseDS(t, deepseekReplyTwo)
	if e.Credits.Currency != "USD" || *e.Credits.Balance != 12.5 || len(e.Credits.Wallets) != 2 {
		t.Fatalf("%+v", e.Credits)
	}
}

func TestDeepSeekUnparseableFigureIsAbsentNotZero(t *testing.T) {
	for _, raw := range []string{`{}`, `{"balance_infos":[]}`, `{"balance_infos":[{"currency":"CNY"}]}`, `{"balance_infos":[{"currency":"CNY","total_balance":"abc"}]}`,
		`{"balance_infos":[{"currency":"CNY","total_balance":"-5"}]}`, `{"balance_infos":[{"currency":"","total_balance":"1"}]}`} {
		if e := parseDS(t, raw); e.Status != "error" || e.Credits != nil || e.ErrorCode != "schema_changed" {
			t.Fatal("accepted", raw, e)
		}
	}
	e := parseDS(t, `{"balance_infos":[{"currency":"CNY","total_balance":"5","granted_balance":"x"}]}`)
	if e.Status != "ok" || e.Credits.Granted != nil || e.Credits.ToppedUp != nil {
		t.Fatalf("%+v", e.Credits)
	}
}

func TestDeepSeekIsAvailableFalseMarksExhausted(t *testing.T) {
	e := parseDS(t, `{"is_available":false,"balance_infos":[{"currency":"CNY","total_balance":"0.00"}]}`)
	if !e.Credits.Exhausted || *e.Credits.Balance != 0 {
		t.Fatalf("%+v", e.Credits)
	}
}

func TestDeepSeekBaselineBasis(t *testing.T) {
	t0 := deepseekNow
	m := AdvanceDeepSeekMark(nil, 100, t0)
	if m.Peak != 100 || !m.SetAt.Equal(t0) {
		t.Fatal(m)
	}
	t1 := t0.Add(time.Hour)
	if m2 := AdvanceDeepSeekMark(&m, 60, t1); m2 != m {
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

func TestDeepSeekRecordsPeakWithoutTheKey(t *testing.T) {
	cache := t.TempDir()
	one := func(v float64, at time.Time) *Credits {
		b := v
		c := &Credits{Balance: &b, Currency: "CNY", Unit: "money"}
		recordDeepSeekBalance(cache, c, at)
		return c
	}
	a := one(100, deepseekNow)
	b := one(70, deepseekNow.Add(time.Hour))
	if *a.Peak != 100 || *b.Peak != 100 || !b.PeakSince.Equal(deepseekNow) {
		t.Fatal(a.Peak, b.Peak, b.PeakSince)
	}
	if c := one(120, deepseekNow.Add(2*time.Hour)); *c.Peak != 120 {
		t.Fatal("top-up")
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
	e := fetchDeepSeek(context.Background(), readerFixtureClient(t, srv, "api.deepseek.com"), "global", secret, deepseekNow)
	if e.Status != "ok" || gotAuth != "Bearer "+secret || gotPath != "/user/balance" {
		t.Fatalf("%+v %q %q", e, gotAuth, gotPath)
	}
	if b, _ := json.Marshal(e); strings.Contains(string(b), secret) {
		t.Fatal("key reached the entry")
	}
	// Failures carry codes, never the key.
	for status, code := range map[int]string{401: "http_401", 429: "http_429", 500: "http_5xx"} {
		bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) }))
		f := fetchDeepSeek(context.Background(), readerFixtureClient(t, bad, "api.deepseek.com"), "global", secret, deepseekNow)
		bad.Close()
		if f.Status != "error" || f.ErrorCode != code || strings.Contains(f.Error, secret) {
			t.Fatal(status, f)
		}
	}
	if f := fetchDeepSeek(context.Background(), readerFixtureClient(t, srv, "api.deepseek.com"), "global", "  ", deepseekNow); f.ErrorCode != "no_key" {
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
	e := parseDS(t, deepseekReplyCNY)
	e.Provider, e.Source = "deepseek", "api"
	b, _ := json.Marshal(nativeSnap{SchemaVersion: 1, ObservedAt: deepseekNow, Providers: []codexbarEntry{e}})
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
