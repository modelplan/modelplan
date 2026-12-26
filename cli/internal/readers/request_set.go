// SPDX-License-Identifier: MIT
package readers

import (
	"net/http"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

type requestPin struct {
	stage, limit int
	crossHost    bool
	headers      []string
	body         string
}

// requestSet is compiled from the reader cards. A metadata request may be
// omitted on a warm read; a stage can never be repeated. Regional routes bind
// the first authority for the entire logical read. Cursor's two distinct
// authorities have disjoint credential headers and are explicitly pinned.
func requestSet(scope string, r *http.Request) (requestPin, bool) {
	p := requestPin{limit: 1, headers: []string{"Accept", "Authorization", "User-Agent"}}
	host, path := r.URL.Host, r.URL.EscapedPath()
	method, query := http.MethodGet, ""
	valid := false
	switch scope {
	case consent.ScopeMiniMaxAccountUsageAPIKey:
		p.limit = 2
		valid = host == "api.minimax.io" || host == "api.minimaxi.com"
		switch path {
		case "/v1/token_plan/remains":
		case "/v1/api/openplatform/coding_plan/remains":
			p.stage = 1
		default:
			valid = false
		}
	case consent.ScopeDeepSeekAccountUsageAPIKey:
		valid = host == "api.deepseek.com" && path == "/user/balance"
	case consent.ScopeClaudeAccountUsageSavedLogin:
		p.limit = 2
		p.headers = append(p.headers, "Anthropic-Beta")
		valid = host == "api.anthropic.com"
		switch path {
		case "/api/oauth/profile":
		case "/api/oauth/usage":
			query = "cedar_ember=1"
			p.stage = 1
		default:
			valid = false
		}
	case consent.ScopeCodexAccountUsageSavedLogin:
		// b9-owner-105: one usage read with Codex's saved sign-in (CodexBar a26ca57b5
		// CodexOAuthUsageFetcher.fetchUsage); the account header only when the sign-in names one.
		// Then the reset-card inventory on the same host (fetchRateLimitResetCredits, stage 1), which
		// adds OpenAI-Beta and originator as CodexBar sends them.
		p.limit = 2
		p.headers = append(p.headers, "ChatGPT-Account-Id")
		valid = host == "chatgpt.com"
		switch path {
		case "/backend-api/wham/usage":
		case "/backend-api/wham/rate-limit-reset-credits":
			p.stage = 1
			p.headers = append(p.headers, "OpenAI-Beta", "Originator")
		default:
			valid = false
		}
	case consent.ScopeKimiAccountUsageAPIKey:
		valid = (host == "api.kimi.com" || host == "api.kimi.ai") && path == "/coding/v1/usages"
	case consent.ScopeKimiAccountUsageSavedLogin:
		// D99: the usage call, then the model list on the same host with the same headers (stage 1).
		p.limit = 2
		valid = host == "api.kimi.com"
		switch path {
		case "/coding/v1/usages":
		case "/coding/v1/models":
			p.stage = 1
		default:
			valid = false
		}
		p.headers = append(p.headers, "X-Msh-Platform", "X-Msh-Version", "X-Msh-Device-Id", "X-Msh-Device-Name", "X-Msh-Device-Model", "X-Msh-Os-Version")
	case consent.ScopeZaiAccountUsageAPIKey:
		valid = (host == "api.z.ai" || host == "open.bigmodel.cn") && path == "/api/monitor/usage/quota/limit"
	case consent.ScopeZaiAccountUsageSavedLogin:
		// D369: one request per read. Coding Plan quota on the account's own region host, or ZCode's
		// Start Plan balance on zcode.z.ai (z.ai family only), which needs ZCode's device id.
		switch {
		case (host == "api.z.ai" || host == "open.bigmodel.cn") && path == "/api/monitor/usage/quota/limit":
			valid = true
		case host == "zcode.z.ai" && path == "/api/v1/zcode-plan/billing/balance":
			valid = true
			p.headers = append(p.headers, "X-Device-Mid")
		case host == "zcode.z.ai" && path == "/api/v1/coding-plan/reset/status":
			// The reserve (extra resets), read after the quota with ZCode's own JWT and MaaS token. It is
			// a second stage on zcode.z.ai even when the quota came from the region host; status only.
			valid = true
			p.limit, p.stage, p.crossHost = 2, 1, true
			p.headers = append(p.headers, "X-Device-Mid", "X-Bigmodel-Authorization", "Bigmodel-Target-Type")
		}
	case consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore:
		// D529: the key from OpenCode's own store goes to the same single pinned GET, nowhere else.
		valid = host == "opencode.ai" && path == "/zen/go/v1/usage"
	case consent.ScopeGrokAccountUsageSavedLogin:
		// D99: the billing call, then the model list on the same host with the same headers (stage 1).
		p.limit = 2
		valid = host == "cli-chat-proxy.grok.com"
		switch path {
		case "/v1/billing":
			query = "format=credits"
		case "/v1/models":
			p.stage = 1
		default:
			valid = false
		}
		p.headers = append(p.headers, "X-Xai-Token-Auth", "X-Userid", "X-Grok-Client-Version", "X-Grok-Client-Mode")
	case consent.ScopeGeminiAccountUsageSavedLogin:
		p.limit, method = 2, http.MethodPost
		p.headers = append(p.headers, "Content-Type")
		valid = host == "cloudcode-pa.googleapis.com"
		switch path {
		case "/v1internal:loadCodeAssist":
			p.body = "gemini_load"
		case "/v1internal:retrieveUserQuota":
			p.stage, p.body = 1, "gemini_quota"
		default:
			valid = false
		}
	case consent.ScopeGeminiAccountUsageTokenRefresh:
		// D232: one refresh-token exchange, no bearer header, closed form body.
		method, p.body = http.MethodPost, "gemini_refresh"
		p.headers = []string{"Accept", "Content-Type", "User-Agent"}
		valid = host == "oauth2.googleapis.com" && path == "/token"
	case consent.ScopeCursorAccountUsageSavedLogin:
		p.limit, p.crossHost, method, p.body = 2, true, http.MethodPost, "cursor"
		switch {
		case host == "cursor.com" && path == "/api/dashboard/get-plan-info":
			valid = true
			p.headers = []string{"Accept", "Content-Type", "User-Agent", "Cookie", "Origin"}
		case host == "api2.cursor.sh" && path == "/aiserver.v1.DashboardService/GetCurrentPeriodUsage":
			valid = true
			p.stage = 1
			p.headers = append(p.headers, "Content-Type", "Connect-Protocol-Version")
		default:
			valid = false
		}
	}
	return p, valid && r.Method == method && r.URL.RawQuery == query
}

func (p requestPin) validHeaders(r *http.Request) bool {
	seen := map[string]bool{}
	for name, values := range r.Header {
		key := strings.ToLower(name)
		if seen[key] || len(values) != 1 {
			return false
		}
		seen[key] = true
		allowed := false
		for _, pinned := range p.headers {
			if strings.EqualFold(name, pinned) {
				allowed = true
				break
			}
		}
		if !allowed {
			return false
		}
	}
	if p.body != "" {
		for _, name := range p.headers {
			if r.Header.Get(name) == "" {
				return false
			}
		}
		contentType := "application/json"
		if p.body == "gemini_refresh" {
			contentType = "application/x-www-form-urlencoded"
		}
		if r.Header.Get("Content-Type") != contentType || r.Header.Get("Accept") != "application/json" || r.Header.Get("User-Agent") != "modelplan" {
			return false
		}
	}
	if p.body == "cursor" {
		if p.stage == 0 {
			return r.Header.Get("Origin") == "https://cursor.com" && strings.HasPrefix(r.Header.Get("Cookie"), "WorkosCursorSessionToken=")
		}
		return r.Header.Get("Connect-Protocol-Version") == "1" && strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ")
	}
	return true
}
