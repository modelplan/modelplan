package quota

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
)

// DeepSeek (D543): GET https://api.deepseek.com/user/balance with the key pasted in Settings (D90, #3135), else
// the key in DEEPSEEK_API_KEY. The route is in
// DeepSeek's published API reference. The reply carries money and nothing else: no allowance, window, reset
// or spend history, so this reader returns an account with Credits and no windows (an API pay-as-you-go
// account, D544). The key is sent only to api.deepseek.com and never logged or cached (consent.ExplicitKey,
// like the GLM key). A pasted key is stored as every pasted key is (manualkey.go); an environment key is not stored.
//
// Ported from Pulse fd98328 Sources/Pulse/Providers/DeepSeekUsageService.swift (request, reply parsing,
// purse choice, "an unparseable figure is absent, not zero") and DeepSeekBalanceBasis.swift (the
// since-top-up baseline). Not ported: the web-console sign-in route, the budget basis setting and the
// per-account rail UI (build 10).

// deepseekVendor: the provider id, as its consent scope names it.
var deepseekVendor = func() string { d, _ := consent.Definition(consent.ScopeDeepSeekAccountUsageAPIKey); return d.Tool }()

var deepseekHosts = map[string]string{"global": "https://api.deepseek.com"}
var deepseekReader = &nativeReader{Name: "DeepSeek", Regions: []string{"global"}, KeyEnv: "DEEPSEEK_API_KEY", Balance: fetchDeepSeek,
	Fetch: func(ctx context.Context, c *http.Client, region, key string, now time.Time) nativeCacheEntry {
		e, _ := fetchDeepSeek(ctx, c, region, key, now)
		return e
	}}

type deepseekAdapter struct{}

func init() { registerReaderAdapter(deepseekAdapter{}) }

func (deepseekAdapter) Vendor() string { return deepseekVendor }

func (deepseekAdapter) Routes() []contract.Route {
	return []contract.Route{{
		Owner: deepseekVendor, ID: "deepseek.api_key", Permission: consent.ScopeDeepSeekAccountUsageAPIKey,
		Priority: 1, BudgetGroup: "deepseek.account",
	}}
}

// The host selects the key under consent. This route has no black box recording.
func (deepseekAdapter) Detect(context.Context) adapterTarget { return adapterTarget{} }
func (deepseekAdapter) DiagnosticRoute() string              { return "" }
func (deepseekAdapter) Read() *nativeReader                  { return deepseekReader }

func (deepseekAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	var reply deepseekReply
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nativeCacheEntry{Status: "error", ErrorCode: jsonErrorCode(err), Error: "invalid balance reply", ObservedAt: now.UTC()}
	}
	entry, balance := parseDeepSeek(reply, now)
	entry.Balance = balance
	return entry
}

const deepseekBalancePath = "/user/balance"

// DeepSeekEndpointNotice states the one documented request this reader makes.
const DeepSeekEndpointNotice = "GET /user/balance on api.deepseek.com is in DeepSeek's published API reference. It reports money only: no allowance, window or reset."

// DeepSeekHost is the compiled official host.
func DeepSeekHost() string { return deepseekHosts["global"] }

// deepseekMoney is a figure DeepSeek sends as a string ("110.00"); a number is accepted too.
type deepseekMoney struct {
	v  float64
	ok bool
}

func (m *deepseekMoney) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(strings.Trim(strings.TrimSpace(string(b)), "\""))
	if s == "" || s == "null" {
		return nil
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && f >= 0 && f < 1e12 {
		m.v, m.ok = f, true
	}
	return nil
}
func (m deepseekMoney) ptr() *float64 {
	if !m.ok {
		return nil
	}
	v := m.v
	return &v
}

type deepseekReply struct {
	IsAvailable  *bool `json:"is_available"`
	BalanceInfos []struct {
		Currency string        `json:"currency"`
		Total    deepseekMoney `json:"total_balance"`
		Granted  deepseekMoney `json:"granted_balance"`
		ToppedUp deepseekMoney `json:"topped_up_balance"`
	} `json:"balance_infos"`
}

func fetchDeepSeek(ctx context.Context, c *http.Client, region, key string, now time.Time) (nativeCacheEntry, *Credits) {
	c = accountReadClient(consent.ScopeDeepSeekAccountUsageAPIKey, c)
	e := nativeCacheEntry{Status: "error", Plan: "", ObservedAt: now.UTC()}
	host := deepseekHosts[region]
	if host == "" {
		e.Error = "unknown region"
		return e, nil
	}
	if key = strings.TrimSpace(key); key == "" {
		e.Error = "no API key"
		e.ErrorCode = "no_key"
		return e, nil
	}
	var r deepseekReply
	if err := getJSON(ctx, c, host+deepseekBalancePath, key, &r); err != nil {
		e.Error = err.Error()
		e.ErrorCode = errorCode(err)
		return e, nil
	}
	return parseDeepSeek(r, now)
}

func parseDeepSeek(r deepseekReply, now time.Time) (nativeCacheEntry, *Credits) {
	e := nativeCacheEntry{ErrorCode: "schema_changed", Status: "error", ObservedAt: now.UTC()}
	wallets := []Wallet{}
	for _, info := range r.BalanceInfos {
		cur := strings.ToUpper(strings.TrimSpace(info.Currency))
		if len(cur) != 3 || !info.Total.ok {
			continue // a currency with no figure is absent, not zero (Pulse)
		}
		wallets = append(wallets, Wallet{Currency: cur, Balance: info.Total.v, Granted: info.Granted.ptr(), ToppedUp: info.ToppedUp.ptr()})
	}
	if len(wallets) == 0 {
		e.Error = "no balance in the reply"
		return e, nil
	}
	chosen := chooseDeepSeekWallet(wallets)
	bal := chosen.Balance
	credits := &Credits{Balance: &bal, Currency: chosen.Currency, Unit: "money", Scope: "deepseek-api", ObservedAt: now.UTC(),
		Granted: chosen.Granted, ToppedUp: chosen.ToppedUp, Exhausted: r.IsAvailable != nil && !*r.IsAvailable}
	if len(wallets) > 1 {
		credits.Wallets = wallets
	}
	e.Status, e.ErrorCode, e.Error = "ok", "", ""
	return e, credits
}

// chooseDeepSeekWallet: currencies are never added or compared; the first entry with money in it, else the
// first (Pulse DeepSeekUsageService.purse(from:preferring:) without a preference).
func chooseDeepSeekWallet(w []Wallet) Wallet {
	for _, x := range w {
		if x.Balance > 0 {
			return x
		}
	}
	return w[0]
}

// BalanceBasis (Pulse DeepSeekBalanceBasis): where a ring's denominator comes from.
type BalanceBasis string

const (
	BasisSinceTopUp  BalanceBasis = "sinceTopUp"  // the highest balance seen since it last rose (default)
	BasisBalanceOnly BalanceBasis = "balanceOnly" // no denominator: the money alone
	BasisBudget      BalanceBasis = "budget"      // a figure the user calls a full tank
)

// DefaultBalanceBasis is the measured one, as in Pulse.
const DefaultBalanceBasis = BasisSinceTopUp

// DeepSeekMark is the highest balance seen in one currency since it last rose, and when.
type DeepSeekMark struct {
	Peak  float64   `json:"peak"`
	SetAt time.Time `json:"setAt"`
	Last  *float64  `json:"last,omitempty"`
}

// A rise since the last reading sets a new peak, even below the previous peak.
func AdvanceDeepSeekMark(mark *DeepSeekMark, balance float64, now time.Time) DeepSeekMark {
	next := DeepSeekMark{Peak: math.Max(balance, 0), SetAt: now.UTC(), Last: &balance}
	if mark != nil {
		last := mark.Peak // Marks written before the last reading was stored.
		if mark.Last != nil {
			last = *mark.Last
		}
		if balance <= last {
			next.Peak, next.SetAt = mark.Peak, mark.SetAt
		}
	}
	return next
}

// DeepSeekUsedFraction: how much of the peak is gone, nil when there is no denominator (peak 0 is an
// account that never had credit, not one that spent it all).
func DeepSeekUsedFraction(balance, peak float64) *float64 {
	if !(peak > 0) {
		return nil
	}
	f := math.Min(math.Max((peak-balance)/peak, 0), 1)
	return &f
}

// balanceMarks are one key's since-top-up marks per currency. They live in native.json beside the balance, so they
// are written only by the consent-fenced publish and erased with the balance (macrevb-1447-2), and they carry the
// key's subscription reference so a replaced key starts its own marks (macrevb-1447-1).
type balanceMarks struct {
	Ref   string                  `json:"ref"`
	Marks map[string]DeepSeekMark `json:"marks"`
}

// advanceBalanceMarks advances each reported currency and sets Credits.Peak/PeakSince for the chosen wallet. Marks of another key
// (a different reference) are dropped, never carried. Without a reference (identity off) no mark is kept and the
// reading has no peak. Only balances and times are kept, never the key.
func advanceBalanceMarks(prev *balanceMarks, ref string, c *Credits, now time.Time) *balanceMarks {
	if c == nil || c.Balance == nil || ref == "" {
		if c != nil {
			c.Peak, c.PeakSince = nil, nil
		}
		return nil
	}
	next := &balanceMarks{Ref: ref, Marks: map[string]DeepSeekMark{}}
	if prev != nil && prev.Ref == ref {
		for cur, m := range prev.Marks {
			next.Marks[cur] = m
		}
	}
	advance := func(currency string, balance float64) {
		var old *DeepSeekMark
		if m, ok := next.Marks[currency]; ok {
			old = &m
		}
		next.Marks[currency] = AdvanceDeepSeekMark(old, balance, now)
	}
	for _, wallet := range c.Wallets {
		if wallet.Currency != c.Currency {
			advance(wallet.Currency, wallet.Balance)
		}
	}
	advance(c.Currency, *c.Balance)
	mark := next.Marks[c.Currency]
	peak, since := mark.Peak, mark.SetAt
	c.Peak, c.PeakSince = &peak, &since
	return next
}

// deepseekCacheMatches: the cached DeepSeek reading belongs to the key set now. A pasted key wins over the
// variable and its reading is bound by the key's generation, as for GLM (glmEntryOfPastedKey). An environment key
// is matched by its reference (looked up, never allocated): with identity off there is no binding, so its cached
// balance is never projected (the MiniMax rule, macrevb-1356-1).
func deepseekCacheMatches(p Paths, x Selection, e nativeCacheEntry) bool {
	if e.Status != "ok" && len(e.Windows) == 0 && e.SubscriptionRef == "" {
		return true // nothing of an account to show
	}
	_, pasted, err := p.pastedKey(x.Provider)
	if err != nil {
		return false // an unreadable key file fails closed
	}
	if pasted {
		return pastedKeyReading(p.Cache, x.Provider, e)
	}
	if e.ManualKeyGeneration != 0 || IdentityOff() {
		return false // a removed pasted key's reading is not the variable's
	}
	ref := lookupSubscription(p.Cache, nativeIdentityBasis(x), os.Getenv(x.KeyEnv))
	return ref != "" && ref == e.SubscriptionRef
}
