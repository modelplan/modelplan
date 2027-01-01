package quota

import (
	"context"
	"encoding/json"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// OpenCode Go: GET https://opencode.ai/zen/go/v1/usage with the OpenCode API key as a bearer token.
// Ported from CodexBar's OpenCode Go provider (OpenCodeGoUsageFetcher.fetchAPIUsage/parseAPIUsage
// and OpenCodeWebParsing at 8de11ff, MIT): the rolling five-hour window is required, weekly and
// monthly are optional, percentages are already 0–100, and a reset is given in seconds or as a
// time. The console and browser-session paths and the local cost estimate are not ported.

var opencodegoHosts = map[string]string{"global": "https://opencode.ai"}

var opencodegoReader = &nativeReader{Name: "OpenCode Go", Regions: []string{"global"}, KeyEnv: "OPENCODE_API_KEY", Fetch: fetchOpenCodeGo, AttemptRecorded: true}

type openCodeGoAdapter struct{}

func init() { registerReaderAdapter(openCodeGoAdapter{}) }

func (openCodeGoAdapter) Vendor() string { return toolid.OpenCodeGo }

func (a openCodeGoAdapter) Routes() []contract.Route {
	return []contract.Route{
		{Owner: a.Vendor(), ID: "opencodego.api_key", Permission: consent.ScopeOpenCodeGoAccountUsageAPIKey, Priority: 1, BudgetGroup: "opencodego.account"},
		{Owner: a.Vendor(), ID: "opencodego.opencode_store", Permission: consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, Priority: 2, BudgetGroup: "opencodego.account"},
	}
}

// The native collector resolves credentials under the selected grant at read time.
func (openCodeGoAdapter) Detect(context.Context) adapterTarget { return adapterTarget{} }
func (openCodeGoAdapter) DiagnosticRoute() string              { return "" }
func (openCodeGoAdapter) Read() *nativeReader                  { return opencodegoReader }

func (openCodeGoAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	var response map[string]any
	if err := json.Unmarshal(raw, &response); err != nil {
		return nativeCacheEntry{Status: "error", ErrorCode: "schema_changed", Error: err.Error(), ObservedAt: now.UTC()}
	}
	return parseOpenCodeGo(response, now)
}

func fetchOpenCodeGo(ctx context.Context, c *http.Client, region, key string, now time.Time) nativeCacheEntry {
	return fetchOpenCodeGoScoped(ctx, consent.ScopeOpenCodeGoAccountUsageAPIKey, c, region, key, now)
}

// fetchOpenCodeGoScoped sends the key under the given scope's request pin: the key scope, or (D529) the
// OpenCode store scope for a key read from OpenCode's own store.
func fetchOpenCodeGoScoped(ctx context.Context, scope string, c *http.Client, region, key string, now time.Time) nativeCacheEntry {
	c = accountReadClient(scope, c)
	e := nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
	host := opencodegoHosts[region]
	if host == "" {
		e.Error = "unknown region"
		return e
	}
	if key = strings.TrimSpace(key); key == "" {
		e.Error = "no API key in the environment"
		e.ErrorCode = "no_key"
		return e
	}
	var r map[string]any
	if err := getJSON(ctx, c, host+"/zen/go/v1/usage", key, &r); err != nil {
		e.Error = err.Error()
		e.ErrorCode = errorCode(err)
		return e
	}
	return parseOpenCodeGo(r, now)
}

var (
	ocPercentKeys = []string{"usagePercent", "usedPercent", "percentUsed", "percent", "usage_percent", "used_percent", "utilization", "utilizationPercent", "utilization_percent"}
	ocResetInKeys = []string{"resetInSec", "resetInSeconds", "resetSeconds", "reset_sec", "reset_in_sec", "resetsInSec", "resetsInSeconds", "resetIn", "resetSec"}
	ocResetAtKeys = []string{"resetAt", "resetsAt", "reset_at", "resets_at", "nextReset", "next_reset", "renewAt", "renew_at"}
	ocUsedKeys    = []string{"used", "usage", "consumed", "count", "usedTokens", "usedMicroCents"}
	ocLimitKeys   = []string{"limit", "total", "quota", "max", "cap", "tokenLimit", "limitMicroCents"}
)

func parseOpenCodeGo(r map[string]any, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{ErrorCode: "schema_changed", Status: "error", ObservedAt: now.UTC()}
	usage, _ := r["usage"].(map[string]any)
	rolling, _ := usage["rolling"].(map[string]any)
	if rolling == nil {
		e.Error = "missing usage fields"
		return e
	}
	for _, x := range []struct {
		raw     any
		minutes int
		need    bool
	}{{rolling, 300, true}, {usage["weekly"], 10080, true}, {usage["monthly"], 43200, false}} {
		m, ok := x.raw.(map[string]any)
		if !ok {
			continue
		}
		w, ok := ocWindow(m, x.minutes, now)
		if !ok {
			if x.need {
				e.Windows = nil
				e.Error = "missing usage fields"
				return e
			}
			continue
		}
		e.Windows = append(e.Windows, w)
	}
	e.Status = "ok"
	e.ErrorCode = ""
	return e
}

func ocWindow(m map[string]any, minutes int, now time.Time) (Window, bool) {
	// Explicit percentage fields first, then a used/limit counter pair, and only then a bare
	// "usage" as a percentage: "usage" is also a counter alias, so {usage:120, limit:1000} is 12%.
	pct, ok := ocNumber(m, ocPercentKeys)
	if !ok {
		used, ok1 := ocNumber(m, ocUsedKeys)
		limit, ok2 := ocNumber(m, ocLimitKeys)
		switch {
		case ok1 && ok2 && limit > 0:
			pct = used / limit * 100
		default:
			if pct, ok = ocNumber(m, []string{"usage"}); !ok {
				return Window{}, false
			}
		}
	}
	pct = math.Max(0, math.Min(100, pct))
	w := Window{Kind: kindOf(minutes), WindowMinutes: minutes, UsedPercent: &pct, ResetMode: "fixed", ObservedAt: now.UTC()}
	if s, ok := ocNumber(m, ocResetInKeys); ok && s >= 0 && s < 1e9 {
		t := now.Add(time.Duration(s) * time.Second).UTC()
		w.ResetsAt = &t
	} else {
		for _, k := range ocResetAtKeys {
			if t := ocTime(m[k]); t != nil {
				w.ResetsAt = t
				break
			}
		}
	}
	return w, true
}

// ocNumber: the first key holding a finite number or a numeric string.
func ocNumber(m map[string]any, keys []string) (float64, bool) {
	for _, k := range keys {
		switch v := m[k].(type) {
		case float64:
			if !math.IsNaN(v) && !math.IsInf(v, 0) {
				return v, true
			}
		case string:
			if f, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
				return f, true
			}
		case json.Number:
			if f, err := v.Float64(); err == nil {
				return f, true
			}
		}
	}
	return 0, false
}

// ocTime: unix seconds or milliseconds (as a number or a numeric string), or an RFC 3339 time.
func ocTime(v any) *time.Time {
	var n float64
	switch x := v.(type) {
	case float64:
		n = x
	case string:
		s := strings.TrimSpace(x)
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			n = f
		} else if t := stamp(s); t != nil {
			u := t.UTC()
			return &u
		}
	}
	var t time.Time
	switch {
	case n > 1e12:
		t = time.UnixMilli(int64(n))
	case n > 1e9:
		t = time.Unix(int64(n), 0)
	default:
		return nil
	}
	t = t.UTC()
	return &t
}
