// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/pelletier/go-toml/v2"
)

// Codex usage through Codex's saved ChatGPT sign-in (b9-owner-105; owner 2026-12-04 revised D35:
// "允许读 ~/.codex/auth.json"). Every reference quota app that shows live Codex quota reads it first
// and keeps `codex app-server` as the fallback; a prerelease Codex app whose app-server fails left
// the runtime-only reader stale.
//
// Ported from CodexBar a26ca57b5 (MIT):
//   - Sources/CodexBarCore/Providers/Codex/CodexProviderDescriptor.swift resolveStrategies (OAuth
//     before the CLI), CodexOAuthFetchStrategy prepareCredentialsForUsage (a token that needs a
//     refresh is handed to the runtime, never redeemed) and shouldFallback (only states the CLI can
//     repair move on: no or unreadable auth.json, no tokens, refresh needed, unauthorized; a
//     network, server or decode failure is reported and starts no runtime).
//   - Sources/CodexBarCore/Providers/Codex/CodexOAuth/CodexOAuthCredentials.swift tokenCredentials,
//     needsRefresh, accountIDFromJWT, expirationFromJWT.
//   - Sources/CodexBarCore/Providers/Codex/CodexOAuth/CodexOAuthUsageFetcher.swift fetchUsage
//     (GET backend-api/wham/usage; Authorization, Accept, User-Agent, ChatGPT-Account-Id).
// Matched (behaviour, no code): Pulse 7e24822 (Apache-2.0) Sources/Pulse/Providers/
// CodexUsageService.swift fetch(source:) and fetchOverHTTP: 403 is handled like 401, and
// ChatGPT-Account-Id is sent only when there is one. Token Monitor c4067bba (MIT)
// src/shared/providers/codex/limits.js readCodexUsageOrRpc: OAuth first, the RPC on notConfigured
// or unauthorized.
// Deviations: the request goes only to https://chatgpt.com (a chatgpt_base_url elsewhere hands the
// read to the runtime instead of sending the token there); a custom model provider and the passive
// consent mode keep to the runtime. No reference reads the model list over the saved sign-in, so it
// still comes from the runtime, at most every codexModelsEvery (codexaccount.go).
//
// The token is read from auth.json for this one request, kept in memory and sent only in the
// Authorization header of that request, through the reader transport's fixed request set. It is
// never refreshed (no refresh-token use, no write to auth.json), logged, cached, stored or put into
// an error; failures carry fixed words only.

// codexUsageURL: tests point it at a local server through nativeClient.
var (
	codexUsageURL        = "https://chatgpt.com/backend-api/wham/usage"
	codexResetCreditsURL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits"
)

const (
	// codexRefreshWindow: CodexBar needsRefresh hands a native token to its owner this long before
	// it expires.
	codexRefreshWindow = 5 * time.Minute
	// codexLastRefreshMax: with no expiry claim, a sign-in older than this needs a refresh.
	codexLastRefreshMax = 8 * 24 * time.Hour
	codexAuthMaxBytes   = 256 << 10
)

// codexHandOff: the saved sign-in cannot be used as it is, so Codex's own runtime reads instead.
// The reason is a fixed word (missing, unreadable, no_tokens, expired, unauthorized, base_url,
// custom_provider, passive).
type codexHandOff struct{ reason string }

func (e codexHandOff) Error() string { return "codex sign-in handed to the runtime: " + e.reason }

type codexSignIn struct {
	access, account, email string
}

// loadCodexSignIn reads <home>/auth.json read-only: tokens.access_token and refresh_token (both
// required, as CodexBar tokenCredentials), the account id (tokens.account_id, else the JWT claim),
// the e-mail claim for the subscription identity, and whether the token needs a refresh.
func loadCodexSignIn(home string, now time.Time) (*codexSignIn, error) {
	in, expired, err := readCodexSignIn(home, now)
	if err != nil {
		return nil, err
	}
	if expired {
		return nil, codexHandOff{"expired"}
	}
	return in, nil
}

// readCodexSignIn is loadCodexSignIn that also hands back a sign-in whose token needs a refresh
// (expired), so the account it belongs to can still be named.
func readCodexSignIn(home string, now time.Time) (in *codexSignIn, expired bool, err error) {
	if home == "" || !filepath.IsAbs(home) {
		return nil, false, codexHandOff{"missing"}
	}
	b, status := readBounded(filepath.Join(home, "auth.json"), codexAuthMaxBytes)
	switch status {
	case "":
	case "missing":
		return nil, false, codexHandOff{"missing"}
	default:
		return nil, false, codexHandOff{"unreadable"}
	}
	var f struct {
		Tokens      map[string]any `json:"tokens"`
		LastRefresh any            `json:"last_refresh"`
	}
	if json.Unmarshal(b, &f) != nil {
		return nil, false, codexHandOff{"unreadable"}
	}
	str := func(snake, camel string) string {
		for _, k := range []string{snake, camel} {
			if v, ok := f.Tokens[k].(string); ok && strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
		}
		return ""
	}
	access, refresh := str("access_token", "accessToken"), str("refresh_token", "refreshToken")
	if access == "" || refresh == "" {
		return nil, false, codexHandOff{"no_tokens"} // an API-key-only auth.json included
	}
	idToken := str("id_token", "idToken")
	in = &codexSignIn{access: access, account: str("account_id", "accountId")}
	if in.account == "" {
		in.account = codexAccountFromJWT(idToken, access)
	}
	in.email = codexEmailFromJWT(idToken)
	return in, codexNeedsRefresh(access, f.LastRefresh, now), nil
}

// codexNeedsRefresh (CodexBar needsRefresh): with an exp claim, within codexRefreshWindow of it;
// without one, no last_refresh or one older than codexLastRefreshMax.
func codexNeedsRefresh(access string, lastRefresh any, now time.Time) bool {
	if exp, ok := codexJWTExpiry(access); ok {
		return !exp.After(now.Add(codexRefreshWindow))
	}
	s, _ := lastRefresh.(string)
	at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(s))
	if err != nil {
		return true
	}
	return now.Sub(at) > codexLastRefreshMax
}

// codexJWTClaims decodes a JWT's payload without verifying it: scheduling and identity hints only,
// the service still authenticates the unchanged token.
func codexJWTClaims(token string) map[string]any {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[1] == "" {
		return nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var claims map[string]any
	if d.Decode(&claims) != nil {
		return nil
	}
	return claims
}

// codexJWTExpiry: an integer exp claim only (CodexBar integerExpirationClaim), within Go's range.
func codexJWTExpiry(token string) (time.Time, bool) {
	n, ok := codexJWTClaims(token)["exp"].(json.Number)
	if !ok {
		return time.Time{}, false
	}
	exp, err := strconv.ParseInt(n.String(), 10, 64)
	if err != nil || exp <= 0 || exp > 253402300799 {
		return time.Time{}, false
	}
	return time.Unix(exp, 0), true
}

// codexAccountFromJWT (CodexBar accountIDFromJWT): chatgpt_account_id at the top level or under the
// https://api.openai.com/auth claim, else the first organization id; the id token first.
func codexAccountFromJWT(tokens ...string) string {
	for _, t := range tokens {
		c := codexJWTClaims(t)
		if c == nil {
			continue
		}
		if v, ok := c["chatgpt_account_id"].(string); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
		if auth, ok := c["https://api.openai.com/auth"].(map[string]any); ok {
			if v, ok := auth["chatgpt_account_id"].(string); ok && strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
		}
		if orgs, ok := c["organizations"].([]any); ok {
			for _, o := range orgs {
				if m, ok := o.(map[string]any); ok {
					if v, ok := m["id"].(string); ok && strings.TrimSpace(v) != "" {
						return strings.TrimSpace(v)
					}
				}
			}
		}
	}
	return ""
}

// codexEmailFromJWT: the id token's e-mail claim (top level or the profile claim), the same identity
// account/read reports; it is turned into a subscription reference and never stored.
func codexEmailFromJWT(idToken string) string {
	c := codexJWTClaims(idToken)
	email, _ := c["email"].(string)
	if p, ok := c["https://api.openai.com/profile"].(map[string]any); ok && strings.TrimSpace(email) == "" {
		email, _ = p["email"].(string)
	}
	return strings.ToLower(strings.TrimSpace(email))
}

// codexActiveCustomProvider (macrev2-1493-4): config.toml selects a model_provider other than
// Codex's built-in OpenAI/ChatGPT ones, with or without requires_openai_auth. CodexBar a26ca57b5
// CodexCLIBackendConfiguration.swift init(contents:) reads the active provider the same way: only
// "openai" and "chatgpt" (any case) are the ChatGPT backend. Such a Codex keeps to the runtime: the
// saved sign-in's ChatGPT quota is not what the configured provider serves. An unreadable config
// also keeps to the runtime.
func codexActiveCustomProvider(home string) bool {
	b, status := readBounded(filepath.Join(home, "config.toml"), 256<<10)
	switch status {
	case "":
	case "missing":
		return false
	default:
		return true
	}
	var cfg struct {
		ModelProvider *string `toml:"model_provider"`
	}
	if toml.Unmarshal(b, &cfg) != nil {
		return true
	}
	if cfg.ModelProvider == nil {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(*cfg.ModelProvider)) {
	case "", "openai", "chatgpt":
		return false
	}
	return true
}

// codexDefaultBase: config.toml names no chatgpt_base_url other than ChatGPT's own backend
// (CodexBar normalizeChatGPTBaseURL). Any other base keeps the token at home: the runtime reads.
func codexDefaultBase(home string) bool {
	b, status := readBounded(filepath.Join(home, "config.toml"), 256<<10)
	if status != "" {
		return status == "missing"
	}
	var cfg struct {
		Base *string `toml:"chatgpt_base_url"`
	}
	if toml.Unmarshal(b, &cfg) != nil {
		return false
	}
	if cfg.Base == nil {
		return true
	}
	base := strings.TrimRight(strings.TrimSpace(*cfg.Base), "/")
	return base == "" || base == "https://chatgpt.com" || base == "https://chatgpt.com/backend-api"
}

// codexOAuthRead asks wham/usage with the saved sign-in. A codexHandOff error sends the read to the
// app-server; any other error is the read's outcome (a fixed code), as CodexBar shouldFallback.
func codexOAuthRead(ctx context.Context, home string, now time.Time) (*rlResponse, error) {
	var who codexWho
	return codexOAuthReadAs(ctx, home, now, &who)
}

// codexWho is the account in the saved sign-in a read used: e-mail claim and provider account id,
// held in memory only; the cache gets keyed references of it (codexBoundFor), never these values.
type codexWho struct{ email, account string }

// codexOAuthReadAs is codexOAuthRead that also reports, through who, the sign-in its request was made
// with (also when the request then fails), so a failed read is bound to the account it was sent for.
func codexOAuthReadAs(ctx context.Context, home string, now time.Time, who *codexWho) (*rlResponse, error) {
	if codexActiveCustomProvider(home) {
		return nil, codexHandOff{"custom_provider"}
	}
	if !codexDefaultBase(home) {
		return nil, codexHandOff{"base_url"}
	}
	in, expired, err := readCodexSignIn(home, now)
	if in != nil {
		*who = codexWho{email: in.email, account: in.account}
	}
	if err == nil && expired {
		err = codexHandOff{"expired"}
	}
	if err != nil {
		return nil, err
	}
	client := accountReadClient(consent.ScopeCodexAccountUsageSavedLogin, nativeClient) // one guard for both stages
	body, err := codexOAuthGet(ctx, client, codexUsageURL, in, false)
	if err != nil {
		return nil, err
	}
	main := whamMainSnapshot(body, now)
	if main == nil {
		return nil, codeError("schema_changed", "schema_changed")
	}
	r := &rlResponse{RateLimitsByLimitID: map[string]*rlSnapshot{"codex": main}}
	for id, snap := range whamAdditional(body, now) {
		if _, taken := r.RateLimitsByLimitID[id]; !taken {
			r.RateLimitsByLimitID[id] = snap
		}
	}
	// Reset cards (CodexBar CodexOAuthFetchStrategy.fetchResetCreditsIfRequested): a second request
	// on the same host; its failure leaves the cards unknown and never fails the usage reading.
	if raw, err := codexOAuthGet(ctx, client, codexResetCreditsURL, in, true); err == nil {
		r.RateLimitResetCredit = codexResetCredits(raw)
	} else if errors.Is(err, errCodexLaunchRevoked) {
		return nil, err
	}
	if !IdentityOff() {
		r.identity = in.email
	}
	return r, nil
}

// codexOAuthGet sends one GET with the saved sign-in (CodexBar CodexOAuthUsageFetcher fetchUsage and
// fetchRateLimitResetCredits; the reset-credit request adds OpenAI-Beta and originator as CodexBar
// does) and returns the body, or a fixed-code error. 401/403 is a codexHandOff.
func codexOAuthGet(ctx context.Context, client *http.Client, url string, in *codexSignIn, resetCredits bool) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, codeError("other", "other")
	}
	req.Header.Set("Authorization", "Bearer "+in.access)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "modelplan")
	if resetCredits {
		req.Header.Set("OpenAI-Beta", "codex-1")
		req.Header.Set("originator", "Codex Desktop")
	}
	if in.account != "" {
		req.Header.Set("ChatGPT-Account-Id", in.account)
	}
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, readers.ErrAdmissionWithdrawn) {
			return nil, errCodexLaunchRevoked // consent changed mid-read: nothing is recorded
		}
		code := transportErrorCode(err)
		return nil, codeError(code, code) // never err.Error(): a URL error quotes the request
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return nil, codexHandOff{"unauthorized"}
	case resp.StatusCode != http.StatusOK:
		code := httpErrorCode(resp.StatusCode)
		return nil, codeError(code, code)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, nativeMaxBody+1))
	if err != nil {
		code := transportErrorCode(err)
		return nil, codeError(code, code)
	}
	if len(body) > nativeMaxBody {
		return nil, codeError("schema_changed", "schema_changed")
	}
	return body, nil
}

// codexResetCredits maps wham/rate-limit-reset-credits (CodexBar RateLimitResetCreditsResponse:
// available_count, credits[].id/status/expires_at as ISO-8601) into the app-server's
// rateLimitResetCredits shape, so the existing card and identity code reads both routes alike.
// A malformed answer or a negative count gives nil: the cards stay unknown.
func codexResetCredits(body []byte) *rlResetCredits {
	var p struct {
		AvailableCount *int64 `json:"available_count"`
		Credits        []struct {
			ID        string          `json:"id"`
			Status    string          `json:"status"`
			ExpiresAt json.RawMessage `json:"expires_at"`
		} `json:"credits"`
	}
	if json.Unmarshal(body, &p) != nil || p.AvailableCount == nil || *p.AvailableCount < 0 {
		return nil
	}
	out := &rlResetCredits{AvailableCount: p.AvailableCount}
	for _, c := range p.Credits {
		var at *int64
		switch raw := strings.TrimSpace(string(c.ExpiresAt)); {
		case raw == "" || raw == "null":
		case strings.HasPrefix(raw, `"`):
			var s string
			if json.Unmarshal(c.ExpiresAt, &s) != nil {
				return nil
			}
			t, err := time.Parse(time.RFC3339Nano, s)
			if err != nil {
				return nil
			}
			u := t.Unix()
			if u <= 0 || u > maxCardUnix {
				return nil
			}
			at = &u
		default:
			u, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || u <= 0 || u > maxCardUnix {
				return nil
			}
			at = &u
		}
		out.Credits = append(out.Credits, rlResetCredit{ID: c.ID, Status: c.Status, ExpiresAt: at})
	}
	return out
}

// whamAdditional reads additional_rate_limits (metered features such as GPT Reserve) element by
// element, so one malformed entry never discards the others or the main allowance (CodexBar
// CodexUsageResponse LossyAdditionalRateLimit). Keyed by metered_feature, as the app-server keys
// rateLimitsByLimitId.
func whamAdditional(body []byte, now time.Time) map[string]*rlSnapshot {
	var b struct {
		Additional []json.RawMessage `json:"additional_rate_limits"`
	}
	if json.Unmarshal(body, &b) != nil {
		return nil
	}
	out := map[string]*rlSnapshot{}
	for _, raw := range b.Additional {
		var e struct {
			Feature   string         `json:"metered_feature"`
			Name      string         `json:"limit_name"`
			RateLimit *whamRateLimit `json:"rate_limit"`
		}
		if json.Unmarshal(raw, &e) != nil {
			continue
		}
		id := strings.TrimSpace(e.Feature)
		if id == "" || id == "codex" {
			continue
		}
		snap := whamSnapshot(e.RateLimit, id, now)
		if snap == nil {
			continue
		}
		if name := strings.TrimSpace(e.Name); name != "" {
			snap.LimitName = &name
		}
		out[id] = snap
	}
	return out
}
