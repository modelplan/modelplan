// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers"
)

// D563: Copilot's quota through ModelPlan's own GitHub device sign-in (opt-in).
//
// Ported from CodexBar@a26ca57b5 Sources/CodexBarCore/Providers/Copilot/CopilotDeviceFlow.swift
// (requestDeviceCode, pollForToken) and CopilotUsageFetcher.swift (fetch, addCommonHeaders), MIT;
// lane mapping and the unissued/overage rules follow Pulse@8f56b6fc
// Sources/Pulse/Providers/CopilotUsageService.swift (windows, window, planName), Apache-2.0; the
// verification-link check follows Token Monitor@9c63e554 src/shared/providers/copilot/deviceFlow.js
// (isAllowedVerificationUrl), MIT.
//
// The token is the app's own Keychain item. The engine receives it per read from the app
// (ReaderGrant.Credential), sends it only to GET api.github.com/copilot_internal/user, and keeps
// nothing but a keyed hash. No GitHub CLI or environment token is imported, nothing is refreshed,
// redirects are refused, and a 401/403 stops this sign-in until the user signs in again.

const (
	copilotGitHubHost = "https://github.com"
	copilotAPIHost    = "https://api.github.com"
	// The editor headers the reference apps send (CodexBar addCommonHeaders, Pulse fetch).
	copilotEditorVersion       = "vscode/1.96.2"
	copilotEditorPluginVersion = "copilot-chat/0.26.7"
	copilotAPIVersion          = "2025-04-01"
	copilotUserAgent           = "GitHubCopilotChat/0.26.7"
	copilotSignInNextStep      = "Sign in to GitHub for Copilot in Settings"
)

// copilotDeviceProfiles: the device sign-in has no tool folder. The single profile is a key under
// ModelPlan's own cache that is never opened; production builds it in applyCopilotDeviceLogin.
func copilotDeviceProfiles() []ReaderProfile { return nil }

func copilotDeviceProfile(cache string) ReaderProfile {
	return ReaderProfile{Root: filepath.Join(cache, "copilot-device-login")}
}

// CopilotDeviceCode is GitHub's answer to the sign-in request. DeviceCode stays in the engine.
type CopilotDeviceCode struct {
	DeviceCode      string
	UserCode        string
	VerificationURI string
	ExpiresIn       int // seconds
	Interval        int // seconds
}

// CopilotDevicePoll states. Only "ok" carries a token.
const (
	CopilotDeviceOK       = "ok"
	CopilotDevicePending  = "pending"
	CopilotDeviceSlowDown = "slow_down"
	CopilotDeviceDenied   = "denied"
	CopilotDeviceExpired  = "expired"
	CopilotDeviceFailed   = "failed"
)

type CopilotDevicePollResult struct {
	State    string
	Token    string
	Interval int // seconds; the wait GitHub asks for before the next poll
}

var errCopilotDevice = errors.New("GitHub device sign-in unavailable")

// copilotVerificationURI accepts only GitHub's own device page (Token Monitor
// isAllowedVerificationUrl). A link that carries the user code is not opened (Pulse Prompt).
func copilotVerificationURI(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.HasPrefix(u.EscapedPath(), "/login/device") {
		return "", false
	}
	return u.String(), true
}

func copilotDevicePost(ctx context.Context, base *http.Client, route, path string, form url.Values) (map[string]json.RawMessage, int, error) {
	c := accountReadClient(route, base)
	body := form.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, copilotGitHubHost+path, strings.NewReader(body))
	if err != nil {
		return nil, 0, errCopilotDevice
	}
	req.ContentLength = int64(len(body))
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "modelplan")
	resp, err := c.Do(req)
	if err != nil {
		return nil, 0, errCopilotDevice
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10+1))
	if err != nil || len(b) > 64<<10 {
		return nil, resp.StatusCode, errCopilotDevice
	}
	var reply map[string]json.RawMessage
	if resp.StatusCode != http.StatusOK || json.Unmarshal(b, &reply) != nil {
		return nil, resp.StatusCode, errCopilotDevice
	}
	return reply, resp.StatusCode, nil
}

func jsonString(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return ""
	}
	return s
}

func jsonSeconds(raw json.RawMessage, fallback, lo, hi int) int {
	var n float64
	if json.Unmarshal(raw, &n) != nil || math.IsNaN(n) || n < float64(lo) {
		return fallback
	}
	return int(min(n, float64(hi)))
}

// CopilotDeviceStart asks GitHub for a device code (one POST to github.com/login/device/code).
// Only a user's explicit Sign in starts it.
func CopilotDeviceStart(ctx context.Context, base *http.Client) (CopilotDeviceCode, error) {
	reply, _, err := copilotDevicePost(ctx, base, readers.CopilotDeviceCodeRoute, "/login/device/code",
		url.Values{"client_id": {readers.CopilotDeviceClientID}, "scope": {readers.CopilotDeviceScope}})
	if err != nil {
		return CopilotDeviceCode{}, err
	}
	code := CopilotDeviceCode{DeviceCode: jsonString(reply["device_code"]), UserCode: jsonString(reply["user_code"]),
		ExpiresIn: jsonSeconds(reply["expires_in"], 900, 1, 900), Interval: jsonSeconds(reply["interval"], 5, 1, 60)}
	verification, ok := copilotVerificationURI(jsonString(reply["verification_uri"]))
	if !ok || code.DeviceCode == "" || len(code.DeviceCode) > 256 || code.UserCode == "" || len(code.UserCode) > 32 || strings.ContainsAny(code.UserCode, "\r\n<>") {
		return CopilotDeviceCode{}, errCopilotDevice
	}
	code.VerificationURI = verification
	return code, nil
}

// CopilotDevicePoll sends one poll of the device grant (one POST to
// github.com/login/oauth/access_token). The caller waits Interval seconds between polls.
func CopilotDevicePoll(ctx context.Context, base *http.Client, deviceCode string, interval int) CopilotDevicePollResult {
	reply, _, err := copilotDevicePost(ctx, base, readers.CopilotDeviceTokenRoute, "/login/oauth/access_token",
		url.Values{"client_id": {readers.CopilotDeviceClientID}, "device_code": {deviceCode}, "grant_type": {"urn:ietf:params:oauth:grant-type:device_code"}})
	if err != nil {
		return CopilotDevicePollResult{State: CopilotDeviceFailed}
	}
	if token := jsonString(reply["access_token"]); token != "" {
		if len(token) > 4096 || strings.ContainsAny(token, " \t\r\n") {
			return CopilotDevicePollResult{State: CopilotDeviceFailed}
		}
		return CopilotDevicePollResult{State: CopilotDeviceOK, Token: token}
	}
	switch jsonString(reply["error"]) {
	case "authorization_pending":
		return CopilotDevicePollResult{State: CopilotDevicePending, Interval: interval}
	case "slow_down":
		// GitHub's own interval when it gives one (Pulse), otherwise five seconds more (CodexBar).
		return CopilotDevicePollResult{State: CopilotDeviceSlowDown, Interval: jsonSeconds(reply["interval"], min(interval+5, 60), 1, 60)}
	case "access_denied":
		return CopilotDevicePollResult{State: CopilotDeviceDenied}
	case "expired_token":
		return CopilotDevicePollResult{State: CopilotDeviceExpired}
	}
	return CopilotDevicePollResult{State: CopilotDeviceFailed}
}

func copilotCredentialFailure(status string) readerOutcome {
	out := claudeCredentialFailure(status)
	out.Entry.NextStep = copilotSignInNextStep
	if status == "not-found" || status == "not_found" {
		out.Entry.ErrorCode = "not_signed_in"
	}
	return out
}

func copilotSignedOut(code string, meta readerMetadata) readerOutcome {
	// Signed out: the retained reading belongs to a sign-in GitHub no longer accepts. The keyed
	// credential stays in the entry so the next read with the same token sends nothing.
	return readerOutcome{Invalidate: true, Entry: readerEntry{Status: "expired", ErrorCode: code, NextStep: copilotSignInNextStep,
		Notice: "GitHub no longer accepts this sign-in", Metadata: meta}}
}

// collectCopilotDevice is the managed read: one GET with the app's token.
func collectCopilotDevice(ctx context.Context, c *http.Client, r readerContext) readerOutcome {
	if r.Grant.Credential == nil || !r.Grant.Keychain {
		return copilotCredentialFailure("unavailable")
	}
	b, status := r.Grant.Credential(ctx)
	if status != "" {
		clear(b)
		return copilotCredentialFailure(status)
	}
	token := string(b)
	clear(b)
	if token == "" || len(token) > 4096 || strings.ContainsAny(token, " \t\r\n") {
		return copilotCredentialFailure("unavailable")
	}
	key := readerHash(r.Paths.Cache, "copilot:credential", token)
	if key == "" {
		return claudeFailure("unavailable", "Identity key unavailable")
	}
	meta := readerMetadata{CredentialKey: key}
	changed := r.Previous.Metadata.CredentialKey != "" && r.Previous.Metadata.CredentialKey != key
	// D563 stop rule: GitHub refused this exact sign-in before; send nothing until a new sign-in.
	if !changed && r.Previous.Metadata.CredentialKey == key && (r.Previous.ErrorCode == "http_401" || r.Previous.ErrorCode == "http_403") {
		return copilotSignedOut(r.Previous.ErrorCode, meta)
	}
	fail := func(state, notice, code string, retry time.Time) readerOutcome {
		out := claudeFailure(state, notice, code)
		out.Invalidate = changed
		out.RetryAfter = retry
		if changed {
			out.Entry.Metadata = meta
		}
		return out
	}
	c = accountReadClient(consent.ScopeCopilotAccountUsageDeviceLogin, c)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, copilotAPIHost+"/copilot_internal/user", nil)
	if err != nil {
		return fail("unavailable", "Copilot usage temporarily unavailable", "other", time.Time{})
	}
	// "token", not "Bearer": the endpoint refuses the newer scheme (Pulse CopilotUsageService).
	req.Header.Set("Authorization", "token "+token)
	token = ""
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", copilotUserAgent)
	req.Header.Set("Editor-Version", copilotEditorVersion)
	req.Header.Set("Editor-Plugin-Version", copilotEditorPluginVersion)
	req.Header.Set("X-Github-Api-Version", copilotAPIVersion)
	resp, err := c.Do(req)
	req.Header.Del("Authorization")
	if err != nil {
		return fail("unavailable", "Copilot usage temporarily unavailable", transportErrorCode(err), time.Time{})
	}
	defer resp.Body.Close()
	retry := time.Time{}
	if resp.StatusCode == 429 || resp.StatusCode == 503 {
		if seconds, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && seconds > 0 && seconds <= 86400 {
			retry = r.Now.Add(time.Duration(seconds) * time.Second)
		} else if at, err := http.ParseTime(resp.Header.Get("Retry-After")); err == nil && at.After(r.Now) {
			retry = at
		}
	}
	switch resp.StatusCode {
	case 200:
	case 401, 403:
		return copilotSignedOut(httpErrorCode(resp.StatusCode), meta)
	case 429:
		return fail("rate-limited", "Copilot usage rate limited", "http_429", retry)
	default:
		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			return fail("unavailable", "Copilot usage temporarily unavailable", "other", retry)
		}
		return fail("unavailable", "Copilot usage temporarily unavailable", httpErrorCode(resp.StatusCode), retry)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, nativeMaxBody+1))
	if err != nil {
		return fail("unavailable", "Copilot usage temporarily unavailable", transportErrorCode(err), time.Time{})
	}
	if len(body) > nativeMaxBody {
		return fail("unsupported_schema", "Copilot usage is not supported yet", "schema_changed", time.Time{})
	}
	parsed := parseCopilotUser(body, r.Now)
	switch parsed.state {
	case "no_plan":
		out := fail("unavailable", "Copilot subscription ended", "no_plan", time.Time{})
		out.Invalidate = true
		out.Entry.Metadata = meta
		return out
	case "parse_error", "schema_changed":
		return fail("unsupported_schema", "Copilot usage is not supported yet", parsed.state, time.Time{})
	}
	meta.Plan = parsed.plan
	meta.VerifiedAt = r.Now.UTC()
	a := &Account{Source: "native:copilot", Plan: parsed.plan, Via: "native", ObservedAt: r.Now.UTC(), Windows: parsed.windows}
	entry := readerEntry{Status: "ok", Account: a, Metadata: meta}
	if len(parsed.windows) == 0 {
		entry.Notice = "This plan does not publish quota windows"
	}
	return readerOutcome{Entry: entry, RetryAfter: retry}
}

type copilotUserParse struct {
	state   string // "" ok, no_plan, parse_error, schema_changed
	plan    string
	windows []Window
}

// parseCopilotUser maps GET copilot_internal/user onto the same windows as the runtime reader
// (parseCopilot), so pace, overage and rendering stay one implementation. The reply reports what
// is left; three lanes; an unissued placeholder is dropped (Pulse window()).
func parseCopilotUser(body []byte, now time.Time) copilotUserParse {
	var r struct {
		Plan        string                     `json:"copilot_plan"`
		SKU         string                     `json:"access_type_sku"`
		ResetUTC    string                     `json:"quota_reset_date_utc"`
		Reset       string                     `json:"quota_reset_date"`
		TokenBilled bool                       `json:"token_based_billing"`
		Snapshots   map[string]json.RawMessage `json:"quota_snapshots"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return copilotUserParse{state: jsonErrorCode(err)}
	}
	if r.SKU == "subscription_ended" {
		return copilotUserParse{state: "no_plan"}
	}
	reset := copilotResetDate(r.ResetUTC)
	if reset == "" {
		reset = copilotResetDate(r.Reset)
	}
	type sdkSnapshot struct {
		Used           *int64   `json:"usedRequests,omitempty"`
		Limit          *int64   `json:"entitlementRequests,omitempty"`
		Remaining      *float64 `json:"remainingPercentage,omitempty"`
		Reset          string   `json:"resetDate,omitempty"`
		Unlimited      bool     `json:"isUnlimitedEntitlement,omitempty"`
		Overage        *float64 `json:"overage,omitempty"`
		OverageAllowed *bool    `json:"overageAllowedWithExhaustedQuota,omitempty"`
	}
	sdk := map[string]sdkSnapshot{}
	unlimitedOnly := false
	for _, lane := range []string{"premium_interactions", "chat", "completions"} {
		raw, ok := r.Snapshots[lane]
		if !ok {
			continue
		}
		var q struct {
			HasQuota         *bool    `json:"has_quota"`
			Unlimited        bool     `json:"unlimited"`
			Entitlement      *float64 `json:"entitlement"`
			Remaining        *float64 `json:"remaining"`
			QuotaRemaining   *float64 `json:"quota_remaining"`
			PercentRemaining *float64 `json:"percent_remaining"`
			CreditsUsed      *float64 `json:"credits_used"`
			OveragePermitted *bool    `json:"overage_permitted"`
			OverageCount     *float64 `json:"overage_count"`
		}
		if json.Unmarshal(raw, &q) != nil {
			return copilotUserParse{state: "schema_changed"}
		}
		value := func(p *float64) float64 {
			if p == nil || math.IsNaN(*p) || math.IsInf(*p, 0) {
				return 0
			}
			return *p
		}
		entitlement := value(q.Entitlement)
		// Unissued: has_quota false with nothing issued or spent (Pulse window()).
		if q.HasQuota != nil && !*q.HasQuota && entitlement <= 0 && value(q.CreditsUsed) <= 0 {
			continue
		}
		// Older replies without the flag: 100% left with nothing issued is a placeholder, but a lane
		// that ran out (0% left) is kept.
		if q.HasQuota == nil && !q.Unlimited && entitlement <= 0 && value(q.Remaining) <= 0 && value(q.PercentRemaining) >= 100 {
			continue
		}
		s := sdkSnapshot{Reset: reset, OverageAllowed: q.OveragePermitted}
		if q.Unlimited {
			s.Unlimited = true
			unlimitedOnly = true
			sdk[lane] = s
			continue
		}
		if q.PercentRemaining != nil && !math.IsNaN(*q.PercentRemaining) && !math.IsInf(*q.PercentRemaining, 0) {
			p := *q.PercentRemaining
			s.Remaining = &p
		}
		if entitlement > 0 && entitlement < math.MaxInt32 {
			limit := int64(entitlement)
			s.Limit = &limit
			left := q.QuotaRemaining
			if left == nil {
				left = q.Remaining
			}
			if left != nil && !math.IsNaN(*left) && !math.IsInf(*left, 0) && *left <= entitlement {
				used := limit - int64(math.Max(*left, 0))
				s.Used = &used
			}
		}
		if q.OverageCount != nil && value(q.OverageCount) > 0 {
			o := value(q.OverageCount)
			s.Overage = &o
		}
		sdk[lane] = s
	}
	out := copilotUserParse{plan: copilotPlanName(r.Plan)}
	if len(sdk) == 0 {
		if r.TokenBilled || unlimitedOnly {
			return out // a plan without metered windows (CodexBar snapshot())
		}
		return copilotUserParse{state: "schema_changed"}
	}
	raw, _ := json.Marshal(map[string]any{"quotaSnapshots": sdk})
	e := parseCopilot(raw, now)
	if e.Status != "ok" {
		if r.TokenBilled || unlimitedOnly {
			return out
		}
		return copilotUserParse{state: "schema_changed"}
	}
	out.windows = e.Windows
	return out
}

// copilotResetDate: one reset for the account (Pulse: per-snapshot quota_reset_at is 0), as RFC 3339.
func copilotResetDate(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC().Format(time.RFC3339)
		}
	}
	return ""
}

// copilotPlanName tidies copilot_plan (Pulse planName); an unknown value is not shown.
func copilotPlanName(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "individual":
		return "Individual"
	case "individual_pro", "pro":
		return "Pro"
	case "free":
		return "Free"
	case "business":
		return "Business"
	case "enterprise":
		return "Enterprise"
	}
	return ""
}
