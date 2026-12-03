package quota

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// DeepSeek (D543): GET https://api.deepseek.com/user/balance with the key in DEEPSEEK_API_KEY. The route is in
// DeepSeek's published API reference. The reply carries money and nothing else: no allowance, window, reset
// or spend history, so this reader returns an account with Credits and no windows (an API pay-as-you-go
// account, D544). The key is read from the environment at the request, sent only to api.deepseek.com, and is
// never stored, logged or cached (consent.ExplicitKey, like the GLM key).
//
// Ported from Pulse fd98328 Sources/Pulse/Providers/DeepSeekUsageService.swift (request, reply parsing,
// purse choice, "an unparseable figure is absent, not zero") and DeepSeekBalanceBasis.swift (the
// since-top-up baseline). Not ported: the web-console sign-in route, the budget basis setting and the
// per-account rail UI (build 10).

var deepseekHosts = map[string]string{"global": "https://api.deepseek.com"}
var deepseekReader = &nativeReader{Name: "DeepSeek", Regions: []string{"global"}, KeyEnv: "DEEPSEEK_API_KEY", Balance: fetchDeepSeek,
	Fetch: func(ctx context.Context, c *http.Client, region, key string, now time.Time) codexbarEntry {
		e, _ := fetchDeepSeek(ctx, c, region, key, now)
		return e
	}}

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

func fetchDeepSeek(ctx context.Context, c *http.Client, region, key string, now time.Time) (codexbarEntry, *Credits) {
	c = accountReadClient(consent.ScopeDeepSeekAccountUsageAPIKey, c)
	e := codexbarEntry{Status: "error", Plan: "", ObservedAt: now.UTC()}
	host := deepseekHosts[region]
	if host == "" {
		e.Error = "unknown region"
		return e, nil
	}
	if key = strings.TrimSpace(key); key == "" {
		e.Error = "no API key in the environment"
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

func parseDeepSeek(r deepseekReply, now time.Time) (codexbarEntry, *Credits) {
	e := codexbarEntry{ErrorCode: "schema_changed", Status: "error", ObservedAt: now.UTC()}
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
}

// AdvanceDeepSeekMark: a first sight and a rise (a top-up) both set the mark; anything else leaves it.
func AdvanceDeepSeekMark(mark *DeepSeekMark, balance float64, now time.Time) DeepSeekMark {
	if mark == nil || balance > mark.Peak {
		return DeepSeekMark{Peak: math.Max(balance, 0), SetAt: now.UTC()}
	}
	return *mark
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

func deepseekBaselinePath(cache string) string {
	return filepath.Join(cache, "observed", "deepseek-baseline.json")
}

// recordDeepSeekBalance advances the per-currency mark with a reading and sets Credits.Peak/PeakSince. Only
// balances and times are written, never the key. A failure to write leaves the reading without a peak.
func recordDeepSeekBalance(cache string, c *Credits, now time.Time) {
	if c == nil || c.Balance == nil || cache == "" {
		return
	}
	marks := map[string]DeepSeekMark{}
	if b, status := readBounded(deepseekBaselinePath(cache), 16<<10); status == "" {
		_ = json.Unmarshal(b, &marks)
	}
	var old *DeepSeekMark
	if m, ok := marks[c.Currency]; ok {
		old = &m
	}
	mark := AdvanceDeepSeekMark(old, *c.Balance, now)
	if old == nil || *old != mark {
		marks[c.Currency] = mark
		if b, err := json.Marshal(marks); err == nil {
			if os.MkdirAll(filepath.Dir(deepseekBaselinePath(cache)), 0o700) == nil {
				_ = writeAtomic(deepseekBaselinePath(cache), b)
			}
		}
	}
	peak, since := mark.Peak, mark.SetAt
	c.Peak, c.PeakSince = &peak, &since
}
