package quota

import (
	"context"
	"encoding/json"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"
)

// Z.ai / GLM Coding Plan: GET <host>/api/monitor/usage/quota/limit with the API key as a bearer
// token, for a personal plan. Ported from CodexBar's zai provider
// (Sources/CodexBarCore/Resources/Plugins/zai.js at 8de11ff, MIT): the same hosts, limit types,
// unit table and plausibility rule for a five-hour reset. Team scope, the BigModel balance and
// the per-model usage charts are not ported.

// zaiNoLimitsCode reports an answer with no usable limit. It keeps any last-good reading.
const zaiNoLimitsCode = "no_limits"

// zaiEmptyRetry: after an empty answer the next read comes at the normal cadence, not after the
// 30-minute failure back-off, so a transient empty answer is corrected soon (b10-owner-146).
const zaiEmptyRetry = NativeEvery

var zaiHosts = map[string]string{
	"global":      "https://api.z.ai",
	"bigmodel-cn": "https://open.bigmodel.cn",
}

var zaiReader = &nativeReader{Name: "Z.ai / GLM Coding Plan", Regions: []string{"global", "bigmodel-cn"}, KeyEnv: "Z_AI_API_KEY", Fetch: fetchZai}

// The five Z.ai / GLM routes (D825): one vendor, one row, one request budget. Ids and config sources are
// those of routes.registry.json; the order is its selection order.
const (
	routeZaiManualKey      = "zai.manual_key"
	routeZCodeProviderFile = "zcode.provider_file_key"
	routeZaiEnvKey         = "zai.env_key"
	routeZaiClaudeSettings = "zai.claude_code_settings_key"
	routeZCodeSignIn       = "zcode.signin"
)

type zaiAdapter struct{}

// zaiVendor is the provider that owns the GLM key scope in the provider descriptor.
var zaiVendor = func() string { d, _ := consent.Definition(consent.ScopeZaiAccountUsageAPIKey); return d.Tool }()

// zaiRouteSources: the config source of each route, as the provider descriptor lists it.
var zaiRouteSources = func() map[string]string {
	sources := map[string]string{}
	for _, route := range providerdesc.All().Routes {
		if route.Owner == zaiVendor {
			sources[route.ID] = route.ConfigSource
		}
	}
	return sources
}()

// zcodeFileTool is the ZaiConfigSource.Tool of ZCode's own provider file.
var zcodeFileTool = zaiRouteSources[routeZCodeProviderFile]

func init() { registerReaderAdapter(zaiAdapter{}) }

func (zaiAdapter) Vendor() string { return zaiVendor }

func (zaiAdapter) Routes() []contract.Route {
	route := func(priority int, id, permission string) contract.Route {
		return contract.Route{Owner: zaiVendor, ID: id, Permission: permission, ConfigSource: zaiRouteSources[id], Priority: priority,
			BudgetGroup: "zai.account", FallbackOn: []string{"missing_credential", "unauthorized", "forbidden"}}
	}
	return []contract.Route{
		route(1, routeZaiManualKey, consent.ScopeZaiAccountUsageAPIKey),
		route(2, routeZCodeProviderFile, consent.ScopeZaiAccountUsageAPIKey),
		route(3, routeZaiEnvKey, consent.ScopeZaiAccountUsageAPIKey),
		route(4, routeZaiClaudeSettings, consent.ScopeZaiAccountUsageAPIKey),
		route(5, routeZCodeSignIn, consent.ScopeZaiAccountUsageSavedLogin),
	}
}

// Detect finds nothing by itself: the host projects the selected source (ProductionPaths) and opens it
// only at read time, under that route's own consent.
func (zaiAdapter) Detect(context.Context) adapterTarget { return adapterTarget{} }
func (zaiAdapter) DiagnosticRoute() string              { return zaiDetectedKey }
func (zaiAdapter) Read() *nativeReader                  { return zaiReader }

func (zaiAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	var r zaiResponse
	if json.Unmarshal(raw, &r) != nil {
		return nativeCacheEntry{Status: "error", ErrorCode: "schema_changed", Error: "schema_changed", ObservedAt: now.UTC()}
	}
	return parseZai(r, now)
}

// SelectedRoute names the one route this projection reads. Nothing is opened.
func (zaiAdapter) SelectedRoute(p Paths) string {
	if zcodeLoginRoute(p, zaiVendor) {
		return routeZCodeSignIn
	}
	if _, pasted, err := p.pastedKey(zaiVendor); pasted || err != nil {
		return routeZaiManualKey
	}
	if g, ok := p.ReaderAccessGrant(zaiVendor); ok && g.ConfigSource != nil {
		if g.ConfigSource.Tool == zcodeFileTool {
			return routeZCodeProviderFile
		}
		return routeZaiClaudeSettings
	}
	return routeZaiEnvKey
}

type zaiLimit struct {
	Type          string `json:"type"`
	Unit          *int   `json:"unit"`
	Number        *int   `json:"number"`
	Percentage    *int   `json:"percentage"`
	Usage         *int64 `json:"usage"`
	CurrentValue  *int64 `json:"currentValue"`
	Remaining     *int64 `json:"remaining"`
	NextResetTime *int64 `json:"nextResetTime"`
}

type zaiResponse struct {
	Code    int    `json:"code"`
	Success bool   `json:"success"`
	Msg     string `json:"msg"`
	Error   *struct {
		Code json.Number `json:"code"`
	} `json:"error"`
	Data *struct {
		Limits      []json.RawMessage `json:"limits"`
		PlanName    string            `json:"planName"`
		Plan        string            `json:"plan"`
		PlanType    string            `json:"plan_type"`
		PackageName string            `json:"packageName"`
		Level       string            `json:"level"`
	} `json:"data"`
}

func fetchZai(ctx context.Context, c *http.Client, region, key string, now time.Time) nativeCacheEntry {
	return fetchZaiAuthorization(ctx, c, region, key, "Bearer "+key, now)
}

// fetchZaiAuthorization: ZCode's own quota call sends the selected key as the complete
// Authorization value, without "Bearer" (zai-org/ZCode docs/coding-plan-quota-remaining-api.md
// and its bigmodelUsageQuotaProvider); the ZCode source follows that contract exactly.
func fetchZaiAuthorization(ctx context.Context, c *http.Client, region, key, authorization string, now time.Time) (e nativeCacheEntry) {
	c = accountReadClient(consent.ScopeZaiAccountUsageAPIKey, c)
	defer func() { noteZaiRead(ctx, c, e.ErrorCode) }()
	e = nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
	host := zaiHosts[region]
	if host == "" {
		e.Error = "unknown region"
		return e
	}
	if key == "" {
		e.Error = "no API key in the environment"
		e.ErrorCode = "no_key"
		return e
	}
	var r zaiResponse
	if err := getJSONAuthorization(ctx, c, host+"/api/monitor/usage/quota/limit", authorization, &r); err != nil {
		e.Error = err.Error()
		e.ErrorCode = errorCode(err)
		return e
	}
	return parseZai(r, now)
}

// zaiBodyErrorCode follows https://docs.z.ai/api-reference/api-code.md.
// The monitor envelope is not documented there; also accept explicit HTTP-style
// codes, but never infer a category from vendor messages or unknown business codes.
func zaiBodyErrorCode(code int64) string {
	switch code {
	case 401, 1000, 1001, 1003, 1005:
		return "http_401"
	case 403, 1220:
		return "http_403"
	case 429, 1113, 1302, 1305, 1308, 1309, 1310, 1311, 1313, 1314, 1315, 1316, 1317, 1318, 1319, 1320, 1321:
		return "http_429"
	case 500, 1200, 1230, 1234:
		return "http_5xx"
	default:
		return "other"
	}
}

// zaiUnit: minutes per unit (1 day, 3 hour, 5 minute, 6 week).
var zaiUnit = map[int]int{1: 1440, 3: 60, 5: 1, 6: 10080}

func parseZai(r zaiResponse, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{ErrorCode: "schema_changed", Status: "error", ObservedAt: now.UTC()}
	if r.Error != nil || !r.Success || r.Code != 200 {
		code := int64(r.Code)
		if r.Error != nil {
			code, _ = r.Error.Code.Int64()
		}
		e.ErrorCode = zaiBodyErrorCode(code)
		if r.Error == nil && r.Code == 500 {
			// The monitor envelope's 500 is a key without a Coding Plan, not a server error
			// (Token Monitor docs/providers/zai.md and tests/shared/zaiLimits.test.js@b6b5548).
			e.ErrorCode = "no_plan"
		}
		e.Error = e.ErrorCode
		return e
	}
	if r.Data == nil || r.Data.Limits == nil {
		e.Error = "unsupported quota format"
		return e
	}
	var tokens, times []Window
	for _, raw := range r.Data.Limits {
		var l zaiLimit
		if json.Unmarshal(raw, &l) != nil {
			e.Error = "unsupported quota entry"
			return e
		}
		if l.Type != "TOKENS_LIMIT" && l.Type != "TIME_LIMIT" && l.Type != "CREDIT_LIMIT" {
			continue // a kind this reader does not know
		}
		if l.Unit == nil || l.Number == nil {
			e.Error = "unsupported quota entry"
			return e
		}
		// Token Monitor derives usage from the counters before considering the percentage.
		var used *float64
		var mcpRemaining *int64
		if l.Type == "TIME_LIMIT" && l.Remaining != nil && *l.Remaining >= 0 {
			mcpRemaining = l.Remaining
		}
		if l.Percentage != nil {
			percentage := float64(*l.Percentage)
			used = &percentage
		}
		if l.Usage != nil && *l.Usage > 0 {
			var spent *int64
			switch {
			case l.Remaining != nil:
				x := *l.Usage - max(0, min(*l.Usage, *l.Remaining))
				if l.CurrentValue != nil && *l.CurrentValue > x {
					x = *l.CurrentValue
				}
				spent = &x
			case l.CurrentValue != nil:
				spent = l.CurrentValue
			}
			if spent != nil {
				consumed := max(0, min(*l.Usage, *spent))
				percentage := float64(consumed) / float64(*l.Usage) * 100
				if l.Type == "TIME_LIMIT" {
					left := *l.Usage - consumed
					mcpRemaining = &left
				}
				used = &percentage
			}
		}
		if mcpRemaining != nil && *mcpRemaining == 0 {
			full := 100.0
			used = &full
		}
		if used == nil {
			e.Error = "unsupported quota entry"
			return e
		}
		*used = max(0, min(100, *used))
		minutes := 0
		if m, ok := zaiUnit[*l.Unit]; ok && *l.Number > 0 {
			minutes = *l.Number * m
		}
		w := Window{Kind: "unknown", UsedPercent: used, ResetMode: "fixed", ObservedAt: now.UTC()}
		if l.Type == "TIME_LIMIT" {
			w.Limit = "MCP"
			w.MCPRemaining = mcpRemaining
			if *l.Unit == 5 && *l.Number == 1 {
				minutes = 30 * 24 * 60 // upstream: this marker is the monthly MCP allowance
			}
		}
		if minutes > 0 {
			w.WindowMinutes, w.Kind = minutes, kindOf(minutes)
		}
		// A five-hour reset cannot be more than five hours away; never guess a timezone fix.
		if t := l.NextResetTime; t != nil && *t > 0 && (l.Type == "TIME_LIMIT" || minutes != 300 || *t <= now.Add(5*time.Hour+time.Minute).UnixMilli()) {
			at := time.UnixMilli(*t).UTC()
			w.ResetsAt = &at
		}
		if l.Type == "TIME_LIMIT" {
			times = append(times, w)
		} else {
			tokens = append(tokens, w)
		}
	}
	sort.SliceStable(tokens, func(i, j int) bool { return length(tokens[i]) < length(tokens[j]) })
	e.Windows = append(tokens, times...)
	if len(e.Windows) == 0 {
		// HTTP 200 with no usable limit entry (an empty "limits" array, or only kinds this reader does not
		// know) is not a reading: Pulse reports .noLimitsReported and its cache keeps the banked reading
		// (ZaiUsageService.swift, UsageCache.swift; b10-owner-146). Never an ok entry with zero windows.
		e.ErrorCode, e.Error = zaiNoLimitsCode, "no usable limits in the answer"
		return e
	}
	for _, p := range []string{r.Data.PlanName, r.Data.Plan, r.Data.PlanType, r.Data.PackageName, r.Data.Level} {
		if p = label(strings.TrimSpace(p)); p != "" {
			e.Plan = p
			break
		}
	}
	e.Status = "ok"
	e.ErrorCode = ""
	return e
}

func length(w Window) int {
	if w.WindowMinutes == 0 {
		return math.MaxInt
	}
	return w.WindowMinutes
}
