package quota

// Independent read-only Code Assist reader. Protocol evidence: google-gemini/
// gemini-cli 363a13119a57354f469732577518b9d6b319d1d6, code_assist types/server/
// setup and utils/paths (Apache-2.0); CodexBar 0.81.0 GeminiStatusProbe.swift
// (MIT). No source is vendored. No client-secret extraction, project enumeration,
// onboarding, provider CLI launch or inference is performed.
//
// D232 (owner, 2026-11-13): behind the separate opt-in scope
// gemini.account_usage.token_refresh, a lapsed one-hour access token is exchanged for a
// new one with the saved refresh token, as CodexBar does (GeminiStatusProbe.swift at
// steipete/CodexBar 7447bc77c2497323d9c41e40164ce705533493c8, MIT). The client is the
// Gemini CLI's published installed-app client (readers.GeminiCLIClientID). The new token
// stays in this process's memory only; ~/.gemini and ModelPlan's cache are never written.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type geminiAdapter struct{}

func init() { registerReaderAdapter(geminiAdapter{}) }

func (geminiAdapter) Vendor() string { return toolid.Gemini }

func (geminiAdapter) Routes() []contract.Route {
	return []contract.Route{{
		Owner: toolid.Gemini, ID: "gemini.saved_login", Permission: consent.ScopeGeminiAccountUsageSavedLogin,
		Priority: 1, BudgetGroup: "gemini.account_usage",
	}}
}

func (geminiAdapter) Detect(context.Context) adapterTarget {
	return adapterTarget{profiles: geminiProfiles()}
}

func (geminiAdapter) DiagnosticRoute() string { return "saved-login" }

var geminiReader = &nativeReader{
	Name: "Gemini CLI", Regions: []string{"oauth"},
	Profiles: func() []ReaderProfile { return (geminiAdapter{}).Detect(context.Background()).profiles },
	Managed:  collectGemini, LoginFiles: geminiLoginFiles,
}

func (geminiAdapter) Read() *nativeReader { return geminiReader }

func (geminiAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	var quota geminiQuota
	if err := json.Unmarshal(raw, &quota); err != nil {
		return nativeCacheEntry{Status: "error", ErrorCode: jsonErrorCode(err)}
	}
	windows, ok := parseGeminiQuota(quota, now)
	if !ok {
		return nativeCacheEntry{Status: "error", ErrorCode: "schema_changed"}
	}
	return nativeCacheEntry{Status: "ok", Windows: windows}
}

func geminiLoginFiles(profile ReaderProfile) []string {
	return []string{filepath.Join(profile.Root, "oauth_creds.json")}
}

var geminiHost = "https://cloudcode-pa.googleapis.com"
var geminiTokenEndpoint = "https://oauth2.googleapis.com/token"
var geminiIdentifier = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`)
var geminiProjectID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$`)

func geminiProfiles() []ReaderProfile {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	if override := os.Getenv("GEMINI_CLI_HOME"); override != "" {
		if !filepath.IsAbs(override) {
			return nil
		}
		home = override
	}
	return []ReaderProfile{{Root: filepath.Join(home, ".gemini")}}
}

type geminiCredential struct {
	AccessToken  string `json:"access_token"`
	Expiry       int64  `json:"expiry_date"`
	IDToken      string `json:"id_token"`
	RefreshToken string `json:"refresh_token"` // sent only to Google's token endpoint, only under D232 consent
}

// Refreshed access tokens stay in this process's memory, keyed by a hash of the profile,
// the saved login and the grant generation, so a new login or a consent change drops them.
var geminiTokens = struct {
	sync.Mutex
	values map[string]geminiToken
}{values: map[string]geminiToken{}}

type geminiToken struct {
	Access, ID string
	Until      time.Time
}

func geminiCachedToken(key string, now time.Time) geminiToken {
	geminiTokens.Lock()
	defer geminiTokens.Unlock()
	v := geminiTokens.values[key]
	if !v.Until.After(now.Add(time.Minute)) {
		delete(geminiTokens.values, key)
		return geminiToken{}
	}
	return v
}

func geminiRememberToken(key string, v geminiToken, now time.Time) {
	geminiTokens.Lock()
	defer geminiTokens.Unlock()
	for k, old := range geminiTokens.values {
		if !old.Until.After(now) {
			delete(geminiTokens.values, k)
		}
	}
	if len(geminiTokens.values) >= 8 {
		geminiTokens.values = map[string]geminiToken{}
	}
	geminiTokens.values[key] = v
}

// geminiRefresh exchanges the saved refresh token once, through its own pinned transport.
// It returns the reader state and fixed code on failure; no response text is kept.
func geminiRefresh(ctx context.Context, base *http.Client, refresh string, now time.Time) (geminiToken, string, time.Time, string) {
	if refresh == "" || len(refresh) > 2048 || strings.ContainsAny(refresh, " \t\r\n") {
		return geminiToken{}, "expired", time.Time{}, ""
	}
	form := url.Values{"client_id": {readers.GeminiCLIClientID}, "client_secret": {readers.GeminiCLIClientSecret}, "grant_type": {"refresh_token"}, "refresh_token": {refresh}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, geminiTokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return geminiToken{}, "unavailable", time.Time{}, "other"
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "modelplan")
	client := *accountReadClient(consent.ScopeGeminiAccountUsageTokenRefresh, base)
	client.Jar = nil
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return geminiToken{}, "unavailable", time.Time{}, transportErrorCode(err)
	}
	defer resp.Body.Close()
	retry := time.Time{}
	if resp.StatusCode == 429 || resp.StatusCode == 503 {
		if seconds, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && seconds > 0 && seconds <= 86400 {
			retry = now.Add(time.Duration(seconds) * time.Second)
		}
	}
	// The token endpoint can carry the consumer shutdown too (CodexBar f432b5218 refreshAccessToken).
	if geminiRefusedAsShutDown(resp) {
		return geminiToken{}, "unavailable", retry, "unsupported_client"
	}
	switch {
	case resp.StatusCode == 200:
	case resp.StatusCode == 400 || resp.StatusCode == 401:
		// invalid_grant: the saved login was revoked or replaced; the user signs in again.
		return geminiToken{}, "expired", retry, "http_401"
	case resp.StatusCode == 429:
		return geminiToken{}, "rate-limited", retry, "http_429"
	default:
		return geminiToken{}, "unavailable", retry, httpErrorCode(resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10+1))
	if err != nil {
		return geminiToken{}, "unavailable", retry, transportErrorCode(err)
	}
	var reply struct {
		Access  string `json:"access_token"`
		Expires int64  `json:"expires_in"`
		Type    string `json:"token_type"`
		ID      string `json:"id_token"`
	}
	if len(b) > 64<<10 || json.Unmarshal(b, &reply) != nil || reply.Access == "" || len(reply.Access) > 16<<10 || strings.ContainsAny(reply.Access, " \t\r\n") ||
		!strings.EqualFold(reply.Type, "Bearer") || reply.Expires < 120 || reply.Expires > 86400 || len(reply.ID) > 32<<10 {
		return geminiToken{}, "unsupported_schema", retry, "schema_changed"
	}
	return geminiToken{Access: reply.Access, ID: reply.ID, Until: now.Add(time.Duration(reply.Expires) * time.Second)}, "", retry, ""
}

// Project selectors remain transient. Persist only their HMAC and stable tier.
// Configured tool-owned project selectors can also recover a warm read across
// processes; otherwise discovery costs one of the same read's two slots.
var geminiProjects = struct {
	sync.Mutex
	values map[string]geminiProject
}{values: map[string]geminiProject{}}

type geminiProject struct {
	ID, Plan string
	At       time.Time
	// ShutdownListed: discovery listed this client as unsupported for an account with no
	// paid tier name and no hosted domain. In memory only, for a later quota refusal.
	ShutdownListed bool
}

func geminiRemember(key string, value geminiProject, now time.Time) {
	geminiProjects.Lock()
	defer geminiProjects.Unlock()
	for k, v := range geminiProjects.values {
		if now.Sub(v.At) >= 24*time.Hour || v.At.After(now) {
			delete(geminiProjects.values, k)
		}
	}
	if len(geminiProjects.values) >= 32 {
		oldest := ""
		var at time.Time
		for k, v := range geminiProjects.values {
			if oldest == "" || v.At.Before(at) {
				oldest, at = k, v.At
			}
		}
		delete(geminiProjects.values, oldest)
	}
	geminiProjects.values[key] = value
}

func geminiRecalled(key string, now time.Time) geminiProject {
	geminiProjects.Lock()
	defer geminiProjects.Unlock()
	v := geminiProjects.values[key]
	if v.At.After(now) || now.Sub(v.At) >= 24*time.Hour {
		return geminiProject{}
	}
	return v
}

func geminiUnsupported(root string) string {
	if os.Getenv("GEMINI_FORCE_ENCRYPTED_FILE_STORAGE") == "true" {
		return "unsupported_login"
	}
	for _, name := range []string{"GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI"} {
		if v := os.Getenv(name); v != "" && v != "0" && v != "false" {
			return "unsupported_login"
		}
	}
	if v := os.Getenv("CODE_ASSIST_ENDPOINT"); v != "" && strings.TrimRight(v, "/") != "https://cloudcode-pa.googleapis.com" {
		return "unsupported_login"
	}
	if v := os.Getenv("CODE_ASSIST_API_VERSION"); v != "" && v != "v1internal" {
		return "unsupported_login"
	}
	b, status := readBounded(filepath.Join(root, "settings.json"), 256<<10)
	if status == "missing" {
		return ""
	}
	var settings struct {
		Security struct {
			Auth struct {
				SelectedType string `json:"selectedType"`
			} `json:"auth"`
		} `json:"security"`
	}
	if status != "" {
		return fileErrorCode(status)
	}
	if json.Unmarshal(b, &settings) != nil {
		return "parse_error"
	}
	selected := settings.Security.Auth.SelectedType
	if selected != "" && selected != "oauth-personal" {
		return "unsupported_login"
	}
	return ""
}

func configuredGeminiProject() string {
	configured := os.Getenv("GOOGLE_CLOUD_PROJECT")
	if configured == "" {
		configured = os.Getenv("GOOGLE_CLOUD_PROJECT_ID")
	}
	return configured
}

func collectGemini(ctx context.Context, c *http.Client, r readerContext) readerOutcome {
	base := c
	c = accountReadClient(consent.ScopeGeminiAccountUsageSavedLogin, c)
	meta := r.Previous.Metadata
	configured := configuredGeminiProject()
	configuredKey := ""
	if configured != "" && geminiProjectID.MatchString(configured) {
		configuredKey = readerHash(r.Paths.Cache, "gemini:project", configured)
	}
	// A selector switch invalidates the old scope even if token validation exits
	// early (for example the same token expires just as the project changes).
	scopeChanged := configured != "" && meta.ScopeKey != "" && (configuredKey == "" || configuredKey != meta.ScopeKey)
	// Unknown/malformed/unsupported bindings cannot retain another account's
	// numbers. Once decoded, an equal token can retain its original-age capture.
	changed := meta.CredentialKey != ""
	fail := func(state, notice string, codes ...string) readerOutcome {
		return readerOutcome{Entry: readerEntry{Status: state, Notice: notice, ErrorCode: failureCode(state, codes)}, Invalidate: changed}
	}
	if code := geminiUnsupported(r.Profile.Root); code != "" {
		return fail("unavailable", "This Gemini CLI login type is not supported yet", code)
	}
	credentialPath := filepath.Join(r.Profile.Root, "oauth_creds.json")
	before, _ := os.Lstat(credentialPath)
	b, status := readBounded(credentialPath, 64<<10)
	var credential geminiCredential
	if status != "" {
		return fail("unavailable", "Gemini CLI login unavailable", fileErrorCode(status))
	}
	if json.Unmarshal(b, &credential) != nil {
		return fail("unavailable", "Gemini CLI login invalid", "parse_error")
	}
	credentialKey := readerHash(r.Paths.Cache, "gemini:credential", credential.AccessToken)
	changed = scopeChanged || (meta.CredentialKey != "" && (credentialKey == "" || meta.CredentialKey != credentialKey))
	if credential.AccessToken == "" || len(credential.AccessToken) > 16<<10 || strings.ContainsAny(credential.AccessToken, "\r\n") {
		out := fail("expired", "Open Gemini CLI to refresh")
		out.Entry.NextStep = out.Entry.Notice
		return out
	}
	if credentialKey == "" {
		return fail("unavailable", "Identity key unavailable")
	}
	// The bearer is the saved token while it is valid. Once it lapses, and only when the
	// D232 refresh scope is granted, a refreshed token held in memory replaces it.
	bearer, idToken := credential.AccessToken, credential.IDToken
	if credential.Expiry <= r.Now.Add(time.Minute).UnixMilli() {
		tokenKey := readerHash(r.Paths.Cache, "gemini:transient-token", r.ProfileKey+"\x00"+credentialKey+"\x00"+r.Grant.Generation+"\x00"+r.Grant.TokenGeneration)
		if !r.Grant.TokenRefresh || credential.RefreshToken == "" || tokenKey == "" {
			out := fail("expired", "Open Gemini CLI to refresh")
			out.Entry.NextStep = out.Entry.Notice
			return out
		}
		token := geminiCachedToken(tokenKey, r.Now)
		if token.Access == "" {
			var state, code string
			var retry time.Time
			token, state, retry, code = geminiRefresh(ctx, base, credential.RefreshToken, r.Now)
			if state != "" {
				out := fail(state, geminiNextStep(state, code))
				if code != "" {
					out.Entry.ErrorCode = code
				}
				if state == "expired" {
					out.Entry.NextStep = out.Entry.Notice
				}
				out.RetryAfter = retry
				return out
			}
			// The token exchange can finish after the refresh scope is withdrawn.
			// Use the full consent fence for the memory write as for the reading.
			remember := func() error {
				geminiRememberToken(tokenKey, token, r.Now)
				return nil
			}
			var err error
			if r.Grant.StillValid != nil && !r.Grant.StillValid() {
				err = consent.ErrChanged
			} else if r.Grant.Publish != nil {
				err = r.Grant.Publish(remember)
			} else {
				err = remember()
			}
			if err != nil {
				out := fail("unavailable", "Gemini token refresh consent required")
				out.Entry.ErrorCode = "consent_required"
				return out
			}
		}
		bearer = token.Access
		if token.ID != "" {
			idToken = token.ID
		}
	}
	projectCacheKey := readerHash(r.Paths.Cache, "gemini:transient-project", r.ProfileKey+"\x00"+credentialKey+"\x00"+r.Grant.Generation)
	if projectCacheKey == "" {
		changed = meta.CredentialKey != ""
		return fail("unavailable", "Identity key unavailable")
	}
	if configured != "" {
		if !geminiProjectID.MatchString(configured) {
			changed = changed || meta.ScopeKey != ""
			return fail("unavailable", "Unsupported configured Gemini project", "unsupported_login")
		}
		if configuredKey == "" {
			changed = meta.CredentialKey != ""
			return fail("unavailable", "Identity key unavailable")
		}
	}
	project := geminiRecalled(projectCacheKey, r.Now)
	cold := meta.CredentialKey != credentialKey || meta.ScopeKey == "" || meta.VerifiedAt.After(r.Now) || r.Now.Sub(meta.VerifiedAt) >= 24*time.Hour
	// Validate the current selector even when a transient warm project exists.
	// Discovery for a switched selector uses this same read's first of two slots.
	if configured != "" && configuredKey != meta.ScopeKey {
		cold = true
		project = geminiProject{}
	}
	if project.ID != "" && readerHash(r.Paths.Cache, "gemini:project", project.ID) != meta.ScopeKey {
		cold = true
		project = geminiProject{}
	}
	if !cold && project.ID == "" && configured != "" && configuredKey == meta.ScopeKey {
		project = geminiProject{ID: configured, Plan: meta.Plan, At: meta.VerifiedAt}
	}
	if project.ID == "" {
		cold = true
	}
	var wallet *Credits
	if !changed && r.Previous.Account != nil {
		wallet = r.Previous.Account.Credits
	}
	if cold {
		request := map[string]any{"mode": "HEALTH_CHECK", "metadata": map[string]string{"ideType": "GEMINI_CLI", "pluginType": "GEMINI"}}
		if configured != "" {
			request["cloudaicompanionProject"] = configured
		}
		var assist geminiAssist
		state, retry, code := geminiJSON(ctx, c, "loadCodeAssist", bearer, request, &assist, r.Now)
		if state != "" {
			out := fail(state, geminiNextStep(state, code))
			out.Entry.ErrorCode = code
			out.RetryAfter = retry
			return out
		}
		// Google answers the consumer shutdown with HTTP 200: no current tier, and this client
		// listed under ineligibleTiers (CodexBar f432b5218 makeCodeAssistStatus).
		shutdownListed := assist.shutdownListed(idToken)
		if shutdownListed && assist.CurrentTier.ID == "" {
			return fail("unavailable", geminiConsumerTierNotice, "unsupported_client")
		}
		id := assist.project()
		if id == "" {
			id = configured
		}
		scopeKey := readerHash(r.Paths.Cache, "gemini:project", id)
		changed = changed || (meta.ScopeKey != "" && scopeKey != meta.ScopeKey)
		plan := geminiTier(assist.CurrentTier.ID)
		if !geminiProjectID.MatchString(id) || scopeKey == "" || plan == "" || (configured != "" && id != configured) {
			return fail("unavailable", "Gemini project or tier is not supported yet; open Gemini CLI", "schema_changed")
		}
		project = geminiProject{ID: id, Plan: plan, At: r.Now.UTC(), ShutdownListed: shutdownListed}
		meta = readerMetadata{CredentialKey: credentialKey, ScopeKey: scopeKey, VerifiedAt: r.Now.UTC(), Plan: plan}
		creditValues := assist.CurrentTier.Credits
		if assist.PaidTier.Credits != nil {
			creditValues = assist.PaidTier.Credits
		}
		wallet = geminiCredits(creditValues, r.Now)
	}
	subject := geminiSubject(idToken, r.Now)
	identity := ""
	if subject != "" {
		identity = subject + "\x00" + project.ID
	}
	if out, hidden := hiddenAccountsOf(ctx).managed(r, toolid.Gemini, "native:gemini", "gemini-cli-account-project", "gemini-cli-local-account-project", identity, meta); hidden {
		return out
	}
	var quota geminiQuota
	state, retry, code := geminiJSON(ctx, c, "retrieveUserQuota", bearer, map[string]string{"project": project.ID}, &quota, r.Now)
	if state != "" {
		// The quota 403 carries no migration wording, so discovery's listing decides it. Standard
		// is a licensed tier outside the shutdown (CodexBar f432b5218 fetchViaAPI).
		if code == "http_403" && project.ShutdownListed && project.Plan != geminiTier("standard-tier") {
			state, code = "unavailable", "unsupported_client"
		}
		out := fail(state, geminiNextStep(state, code))
		out.Invalidate = changed
		out.Entry.ErrorCode = code
		out.RetryAfter = retry
		return out
	}
	windows, ok := parseGeminiQuota(quota, r.Now)
	if !ok {
		return readerOutcome{Entry: readerEntry{Status: "unsupported_schema", ErrorCode: "schema_changed", Notice: "This Gemini quota format is not supported yet"}, Invalidate: changed}
	}
	after, statErr := os.Lstat(credentialPath)
	if before == nil || statErr != nil || !after.Mode().IsRegular() || !os.SameFile(before, after) || before.Size() != after.Size() || !before.ModTime().Equal(after.ModTime()) {
		return readerOutcome{Entry: readerEntry{Status: "unavailable", Notice: "Gemini sign-in changed during the read; refresh required"}, Invalidate: true}
	}
	a := &Account{Source: "native:gemini", Via: "native", Plan: meta.Plan, ObservedAt: r.Now.UTC(), Windows: windows, Credits: wallet}
	// D99: the modelIds of the quota buckets just parsed, the tool's own access signal; no extra request.
	var bucketModels []string
	for _, b := range quota.Buckets {
		bucketModels = append(bucketModels, b.Model)
	}
	if subject != "" {
		meta.AccountKey = readerHash(r.Paths.Cache, "gemini:account", subject)
		if !IdentityOff() {
			ref := r.Grant.publishSubscription(r.Paths.Cache, "gemini-cli-account-project", identity, r.Now)
			if ref == "" {
				return fail("unavailable", "Account reference unavailable")
			}
			a.Subscription = &Binding{Ref: ref, Status: "verified", Basis: "gemini-cli-local-account-project", ObservedAt: r.Now.UTC()}
		}
	}
	// Publish transient metadata only with a complete consistent reading.
	geminiRemember(projectCacheKey, project, r.Now)
	return readerOutcome{Entry: readerEntry{Status: "ok", Account: a, Metadata: meta, ReportedModels: cleanReportedModels(bucketModels)}}
}

type geminiAvailableCredit struct {
	Type   string `json:"creditType"`
	Amount string `json:"creditAmount"`
}
type geminiAssist struct {
	Project     json.RawMessage `json:"cloudaicompanionProject"`
	CurrentTier struct {
		ID      string                  `json:"id"`
		Credits []geminiAvailableCredit `json:"availableCredits"`
	} `json:"currentTier"`
	PaidTier struct {
		Name    json.RawMessage         `json:"name"`
		Credits []geminiAvailableCredit `json:"availableCredits"`
	} `json:"paidTier"`
	IneligibleTiers json.RawMessage `json:"ineligibleTiers"`
}

// shutdownListed follows CodexBar f432b5218 hasUnsupportedClientIneligibleTier: a named paid
// tier or a hosted account stays eligible although Google lists an ineligible consumer tier.
// Another shape of these optional fields is simply not a listing.
func (a geminiAssist) shutdownListed(idToken string) bool {
	var paid string
	if json.Unmarshal(a.PaidTier.Name, &paid) == nil && strings.TrimSpace(paid) != "" {
		return false
	}
	if geminiHosted(idToken) {
		return false
	}
	var tiers []map[string]any
	if json.Unmarshal(a.IneligibleTiers, &tiers) != nil {
		return false
	}
	for _, tier := range tiers {
		for _, field := range []string{"reasonCode", "reasonMessage"} {
			if reason, ok := tier[field].(string); ok && geminiConsumerTierSignal([]byte(reason)) {
				return true
			}
		}
	}
	return false
}

func (a geminiAssist) project() string {
	var id string
	if json.Unmarshal(a.Project, &id) == nil {
		return id
	}
	var object struct {
		ID        string `json:"id"`
		ProjectID string `json:"projectId"`
	}
	if json.Unmarshal(a.Project, &object) != nil {
		return ""
	}
	if object.ID != "" {
		return object.ID
	}
	return object.ProjectID
}
func geminiTier(id string) string {
	switch id {
	case "free-tier":
		return "Gemini Code Assist Free"
	case "legacy-tier":
		return "Gemini Code Assist Legacy"
	case "standard-tier":
		return "Gemini Code Assist Standard"
	}
	return ""
}
func geminiCredits(values []geminiAvailableCredit, now time.Time) *Credits {
	var result *Credits
	for _, v := range values {
		if v.Type != "GOOGLE_ONE_AI" {
			continue
		}
		amount, err := strconv.ParseInt(v.Amount, 10, 64)
		if err != nil || amount < 0 || amount > 1e12 || result != nil {
			return nil
		}
		n := float64(amount)
		result = &Credits{Balance: &n, Unit: "credits", Scope: "google-one-ai", ObservedAt: now.UTC()}
	}
	return result
}

type geminiQuota struct {
	Buckets []struct {
		Remaining *float64 `json:"remainingFraction"`
		Amount    string   `json:"remainingAmount"`
		Reset     string   `json:"resetTime"`
		Model     string   `json:"modelId"`
		TokenType string   `json:"tokenType"`
	} `json:"buckets"`
}

func parseGeminiQuota(q geminiQuota, now time.Time) ([]Window, bool) {
	if q.Buckets == nil || len(q.Buckets) > 128 {
		return nil, false
	}
	ws := []Window{}
	for _, b := range q.Buckets {
		if !geminiIdentifier.MatchString(b.Model) {
			return nil, false
		}
		scope := rows.SanitizeModelIDs([]string{b.Model})
		label := scope[0]
		if label == "unknown" {
			sum := sha256.Sum256([]byte("modelplan:gemini-quota-label:v1:" + b.Model))
			label = fmt.Sprintf("unknown-%x", sum[:8])
		}
		switch b.TokenType {
		case "REQUESTS":
			label += " requests"
		case "TOKENS":
			label += " tokens"
		case "INPUT_TOKENS":
			label += " input tokens"
		case "OUTPUT_TOKENS":
			label += " output tokens"
		case "":
		default:
			return nil, false
		}
		reset := stamp(b.Reset)
		if b.Reset != "" && reset == nil {
			return nil, false
		}
		if reset != nil && !reset.After(now) {
			continue
		}
		w := Window{Kind: "unknown", Limit: label, ModelIDs: scope, ScopeKnown: true, ResetsAt: reset, ResetMode: "unknown", ObservedAt: now.UTC()}
		if b.Remaining != nil {
			if math.IsNaN(*b.Remaining) || math.IsInf(*b.Remaining, 0) || *b.Remaining < 0 || *b.Remaining > 1 {
				return nil, false
			}
			used := 100 * (1 - *b.Remaining)
			w.UsedPercent = &used
		}
		if b.TokenType == "REQUESTS" && b.Amount != "" {
			amount, err := strconv.ParseInt(b.Amount, 10, 64)
			if err != nil || amount < 0 {
				return nil, false
			}
			w.Requests = &RequestUsage{Remaining: &amount}
		}
		if w.UsedPercent == nil && w.Requests == nil {
			return nil, false
		}
		ws = append(ws, w)
	}
	return ws, true
}

func geminiClaims(token string) []byte {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || len(token) > 32<<10 {
		return nil
	}
	b, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil
	}
	return b
}

// geminiHosted reports the Workspace hd claim of the saved login; its value is not kept.
func geminiHosted(token string) bool {
	var claims struct {
		Domain string `json:"hd"`
	}
	return json.Unmarshal(geminiClaims(token), &claims) == nil && claims.Domain != ""
}

func geminiSubject(token string, now time.Time) string {
	b := geminiClaims(token)
	if b == nil {
		return ""
	}
	var claims struct {
		Subject string `json:"sub"`
		Issuer  string `json:"iss"`
		Expiry  int64  `json:"exp"`
	}
	if json.Unmarshal(b, &claims) != nil || !geminiIdentifier.MatchString(claims.Subject) || claims.Expiry <= now.Unix() || (claims.Issuer != "accounts.google.com" && claims.Issuer != "https://accounts.google.com") {
		return ""
	}
	return claims.Subject
}

// geminiConsumerTierNotice is shown after Google's June 2026 consumer-tier Gemini CLI shutdown
// (CodexBar GeminiConsumerTierMigration.deprecationError, a26ca57b5): refreshing cannot help.
const geminiConsumerTierNotice = "Google ended Gemini CLI for individual, AI Pro and Ultra accounts; use Antigravity instead"

// geminiConsumerTierSignal mirrors CodexBar GeminiStatusProbeError.isConsumerTierDeprecationSignal.
func geminiConsumerTierSignal(b []byte) bool {
	s := strings.ToLower(string(b))
	switch {
	case strings.Contains(s, "unsupported_client"), strings.Contains(s, "ineligibletiererror"):
		return true
	case strings.Contains(s, "no longer supported") && strings.Contains(s, "gemini code assist"):
		return true
	}
	return strings.Contains(s, "migrate") && strings.Contains(s, "antigravity") && strings.Contains(s, "gemini")
}

// geminiRefusedAsShutDown scans a refused request's body for the shutdown signal; nothing is kept.
func geminiRefusedAsShutDown(resp *http.Response) bool {
	if resp.StatusCode != 400 && resp.StatusCode != 401 && resp.StatusCode != 403 {
		return false
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	return err == nil && geminiConsumerTierSignal(b)
}

func geminiNextStep(state, code string) string {
	if state == "unavailable" && code == "unsupported_client" {
		return geminiConsumerTierNotice
	}
	if state == "expired" || state == "denied" {
		return "Open Gemini CLI to refresh"
	}
	return "Gemini quota temporarily unavailable"
}

func geminiJSON(ctx context.Context, c *http.Client, method, token string, body, out any, now time.Time) (string, time.Time, string) {
	if method != "loadCodeAssist" && method != "retrieveUserQuota" {
		return "unavailable", time.Time{}, "other"
	}
	b, err := json.Marshal(body)
	if err != nil {
		return "unavailable", time.Time{}, "other"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, geminiHost+"/v1internal:"+method, bytes.NewReader(b))
	if err != nil {
		return "unavailable", time.Time{}, "other"
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "modelplan")
	client := *c
	client.Jar = nil
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return "unavailable", time.Time{}, transportErrorCode(err)
	}
	defer resp.Body.Close()
	retry := time.Time{}
	if resp.StatusCode == 429 || resp.StatusCode == 503 {
		if seconds, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && seconds > 0 && seconds <= 86400 {
			retry = now.Add(time.Duration(seconds) * time.Second)
		} else if at, err := http.ParseTime(resp.Header.Get("Retry-After")); err == nil && at.After(now) {
			retry = at
		}
	}
	if geminiRefusedAsShutDown(resp) {
		return "unavailable", retry, "unsupported_client"
	}
	switch resp.StatusCode {
	case 200:
	case 401:
		return "expired", retry, "http_401"
	case 403:
		return "denied", retry, "http_403"
	case 429:
		return "rate-limited", retry, "http_429"
	default:
		return "unavailable", retry, httpErrorCode(resp.StatusCode)
	}
	b, err = io.ReadAll(io.LimitReader(resp.Body, nativeMaxBody+1))
	if err != nil {
		return "unavailable", retry, transportErrorCode(err)
	}
	if len(b) > nativeMaxBody {
		return "unsupported_schema", retry, "schema_changed"
	}
	if err := json.Unmarshal(b, out); err != nil {
		return "unsupported_schema", retry, jsonErrorCode(err)
	}
	return "", retry, ""
}
