package quota

// Claude's undocumented OAuth usage/profile contract is beta. Protocol evidence:
// CodexBar 0.81.0 (MIT), ClaudeOAuthUsageFetcher.swift and ClaudeAccountProfile.swift,
// commit ee890b5f392e70d6e20162d3e95cf9f1be265b60. Independently implemented; no
// delegated refresh, auth helper, browser session or inference request is used.

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/keychain"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type claudeAdapter struct{}

func init() { registerReaderAdapter(claudeAdapter{}) }

func (claudeAdapter) Detect(context.Context) adapterTarget {
	return adapterTarget{profiles: claudeProfiles()}
}

func (claudeAdapter) Vendor() string { return "claude" }

func (claudeAdapter) Routes() []contract.Route {
	return []contract.Route{{Owner: "claude", ID: "claude.saved_login", Permission: consent.ScopeClaudeAccountUsageSavedLogin, Priority: 1, BudgetGroup: "claude.account_usage"}}
}

func (claudeAdapter) DiagnosticRoute() string { return "saved-login" }

var claudeAccountReader = &nativeReader{
	Name: "Claude Code", Regions: []string{"oauth"},
	Profiles: func() []ReaderProfile { return (claudeAdapter{}).Detect(context.Background()).profiles },
	Managed:  collectClaudeAccount, LoginFiles: claudeLoginFiles,
}

func (claudeAdapter) Read() *nativeReader { return claudeAccountReader }

func (claudeAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	var payload map[string]json.RawMessage
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nativeCacheEntry{Status: "error", ErrorCode: jsonErrorCode(err)}
	}
	windows, ok := parseClaudeUsage(payload, now)
	if !ok {
		return nativeCacheEntry{Status: "error", ErrorCode: "schema_changed"}
	}
	return nativeCacheEntry{Status: "ok", Windows: windows, Cards: claudeResetCards(payload["cedar_ember"], now)}
}

// CodexBar 4fe80b9893462a85ea3a472f76afdcba2d913a27, ClaudeRateLimitResetCredits.swift.
// Decode only display facts. The redemption handle has no field in this projection.
func claudeResetCards(raw json.RawMessage, now time.Time) []Card {
	var status struct {
		Eligible bool              `json:"eligible"`
		Grants   []json.RawMessage `json:"grants"`
	}
	if json.Unmarshal(raw, &status) != nil || !status.Eligible || len(status.Grants) > 200 {
		return nil
	}
	var expiries []*time.Time
	for _, record := range status.Grants {
		var grant struct {
			Left   int        `json:"resets_left"`
			Total  *int       `json:"resets_total"`
			Starts *time.Time `json:"starts_at"`
			Ends   *time.Time `json:"ends_at"`
			Paused *bool      `json:"paused"`
		}
		if json.Unmarshal(record, &grant) != nil || grant.Paused == nil || *grant.Paused ||
			grant.Left <= 0 || grant.Total != nil && grant.Left > *grant.Total ||
			grant.Starts != nil && grant.Starts.After(now) || grant.Ends != nil && !grant.Ends.After(now) {
			continue
		}
		if grant.Ends != nil {
			end := grant.Ends.UTC()
			if end.Year() < 1 || end.Year() > 9999 {
				continue
			}
			grant.Ends = &end
		}
		if grant.Left > 50-len(expiries) {
			return nil
		}
		for range grant.Left {
			expiries = append(expiries, grant.Ends)
		}
	}
	return creditCards(len(expiries), expiries)
}

// The file credential, besides the account file in the profile (#911).
func claudeLoginFiles(profile ReaderProfile) []string {
	return []string{filepath.Join(profile.Root, ".credentials.json")}
}

// Compiled endpoint; never selected by settings, detection or publication data.
var claudeOAuthHost = "https://api.anthropic.com"

// claudeClock is the wall clock a login's expiry is checked against before every request.
var claudeClock = time.Now
var claudeSecurity keychain.Execute // legacy injected adapter; nil has no app identity
var claudeID = regexp.MustCompile(`^[A-Za-z0-9-]{1,128}$`)

func claudeProfiles() []ReaderProfile {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	root := filepath.Join(home, ".claude")
	if dir := os.Getenv("CLAUDE_CONFIG_DIR"); dir != "" {
		if !filepath.IsAbs(dir) {
			return nil
		}
		root = dir
	}
	return []ReaderProfile{{Root: root, AccountFile: ClaudeConfigFile(home)}}
}

type claudeCredential struct {
	OAuth *claudeOAuthLogin `json:"claudeAiOauth"`
}

type claudeOAuthLogin struct {
	AccessToken      string   `json:"accessToken"`
	ExpiresAt        int64    `json:"expiresAt"`
	Scopes           []string `json:"scopes"`
	SubscriptionType string   `json:"subscriptionType"`
}

// wellFormed: a token that can be sent and a recorded expiry. Anything else is malformed, which
// is no expired login.
func (l *claudeOAuthLogin) wellFormed() bool {
	return l.AccessToken != "" && len(l.AccessToken) <= 16<<10 && !strings.ContainsAny(l.AccessToken, "\r\n") && l.ExpiresAt > 0
}

func (l *claudeOAuthLogin) expired(now time.Time) bool {
	return l.ExpiresAt <= now.UnixMilli() || l.ExpiresAt <= claudeClock().UnixMilli()
}

func claudeFailure(state, notice string, codes ...string) readerOutcome {
	out := readerOutcome{Entry: readerEntry{Status: state, Notice: notice, ErrorCode: failureCode(state, codes)}}
	// A profile answer can precede a usage timeout in the same attempt.
	if out.Entry.ErrorCode == "network" || out.Entry.ErrorCode == "timeout" {
		out.FailedAt = claudeClock()
	}
	return out
}

func (m readerMetadata) sameClaudeSubscription(previous readerMetadata) bool {
	return m.AccountKey != "" && m.AccountKey == previous.AccountKey && m.OrganizationKey == previous.OrganizationKey
}

// Refuse API keys, alternate hosts, cloud logins and auth helpers locally. The
// second lane owns GLM-from-config; this reader must never send its key to Claude.
func claudeLoginUnsupported(root string) string {
	env := map[string]string{}
	b, status := readBounded(filepath.Join(root, "settings.json"), 256<<10)
	if status != "missing" {
		var settings struct {
			Env          map[string]string `json:"env"`
			APIKeyHelper json.RawMessage   `json:"apiKeyHelper"`
		}
		if status != "" {
			return fileErrorCode(status)
		}
		if json.Unmarshal(b, &settings) != nil {
			return "parse_error"
		}
		if len(settings.APIKeyHelper) > 0 && string(settings.APIKeyHelper) != "null" {
			return "unsupported_login"
		}
		env = settings.Env
	}
	for _, name := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
		if v := os.Getenv(name); v != "" && v != "0" && v != "false" {
			return "unsupported_login"
		}
		if v := env[name]; v != "" && v != "0" && v != "false" {
			return "unsupported_login"
		}
	}
	for _, base := range []string{os.Getenv("ANTHROPIC_BASE_URL"), env["ANTHROPIC_BASE_URL"]} {
		if base != "" && strings.TrimRight(base, "/") != claudeOAuthHost {
			return "unsupported_login"
		}
	}
	return ""
}

func collectClaudeAccount(ctx context.Context, c *http.Client, r readerContext) readerOutcome {
	c = accountReadClient(consent.ScopeClaudeAccountUsageSavedLogin, c)
	meta := r.Previous.Metadata
	changed := meta.CredentialKey != ""
	fail := func(state, notice string, codes ...string) readerOutcome {
		out := claudeFailure(state, notice, codes...)
		out.Invalidate = changed
		return out
	}
	if code := claudeLoginUnsupported(r.Profile.Root); code != "" {
		return fail("unavailable", "This Claude Code login type is not supported yet", code)
	}
	b, status := readBounded(filepath.Join(r.Profile.Root, ".credentials.json"), 64<<10)
	fromFile := status == ""
	if status == "missing" {
		profiles := claudeProfiles()
		if len(profiles) != 1 || profiles[0].Root != r.Profile.Root || os.Getenv("CLAUDE_CONFIG_DIR") != "" {
			return fail("unavailable", "No supported Claude Code saved login", "file_missing")
		}
		if runtime.GOOS == "darwin" && !r.Grant.Keychain && r.Grant.KeychainConsent == "unset" {
			out := fail("consent_required", consent.ClaudeKeychainUnsetNotice)
			out.Entry.NextStep = consent.ClaudeKeychainNextStep
			out.Entry.CredentialReadState = "unset"
			return out
		}
		if !r.Grant.Keychain {
			out := fail("unavailable", "No supported Claude Code saved login", "file_missing")
			if runtime.GOOS == "darwin" && r.Grant.KeychainConsent == "denied" {
				out.Entry.CredentialReadState = "denied"
			}
			return out
		}
		var failed readerOutcome
		var ok bool
		if b, failed, ok = readClaudeKeychain(ctx, r); !ok {
			return failed
		}
		status = ""
	}
	if status != "" {
		return fail("unavailable", "Claude Code saved login is unreadable", fileErrorCode(status))
	}
	defer clear(b)
	var credential claudeCredential
	if json.Unmarshal(b, &credential) != nil {
		return fail("unavailable", "Claude Code saved login is invalid", "parse_error")
	}
	if credential.OAuth == nil {
		return fail("unavailable", "This Claude Code login type is not supported yet", "unsupported_login")
	}
	oauth := credential.OAuth
	defer func() { oauth.AccessToken = "" }()
	differs := func(key string) bool {
		return meta.CredentialKey != "" && (key == "" || meta.CredentialKey != key)
	}
	credentialKey := readerHash(r.Paths.Cache, "claude:credential", oauth.AccessToken)
	changed = differs(credentialKey)
	expiredFileKey := ""
	if fromFile && oauth.wellFormed() && oauth.expired(r.Now) && claudeKeychainProfile(r) {
		if !r.Grant.Keychain || !claudeGrantLive(r) {
			if !claudeKeychainPlatform() {
				return fail("expired", "Open Claude Code to refresh")
			}
			out := fail("expired", rows.KeychainStep.EN)
			out.Entry.CredentialReadState = "unset"
			if r.Grant.KeychainConsent == "denied" || r.Grant.Keychain {
				out.Entry.CredentialReadState = "denied"
			}
			return out
		}
		// #2706: the file's login has expired and the user already allowed the Keychain, so the
		// current login may be there. Any result but a usable login or a temporary failure of the
		// Keychain itself leaves the file's own hint.
		login, state := claudeKeychainLogin(ctx, r)
		if login != nil {
			key := readerHash(r.Paths.Cache, "claude:credential", login.AccessToken)
			if !login.wellFormed() || login.expired(r.Now) || !contains(login.Scopes, "user:profile") {
				login.AccessToken = ""
				changed = changed && differs(key)
				return fail("expired", "Open Claude Code to refresh")
			}
			oauth.AccessToken = ""
			oauth, fromFile, expiredFileKey, credentialKey = login, false, credentialKey, key
			changed = differs(credentialKey)
		} else {
			// The Keychain item was not seen, so a reading made with it is not known to be
			// another account's: it stays, retained. A removed item leaves only the file's login.
			if meta.FromKeychain && state != "not-found" {
				changed = false
			}
			if state == keychainTemporary {
				// #2760: whether the login has expired is not known yet; retry as for a missing file.
				out := claudeCredentialFailure(state)
				out.Invalidate = changed
				return out
			}
			return fail("expired", "Open Claude Code to refresh")
		}
	}
	if !oauth.wellFormed() || oauth.expired(r.Now) {
		return fail("expired", "Open Claude Code to refresh")
	}
	if !contains(oauth.Scopes, "user:profile") {
		return fail("unavailable", "This Claude Code login scope is not supported yet", "unsupported_login")
	}
	if credentialKey == "" {
		return fail("unavailable", "Identity key unavailable")
	}
	// macrevb-1217-1: the login's own expiry is checked against the wall clock (the same clock
	// as intake, with no offset from the read's start) immediately before every request that
	// sends it: each stage here, and in the transport as the last step before dispatch. A login
	// that expires before or during the read ends it; nothing refreshes it.
	usable := func() bool { return claudeClock().UnixMilli() < oauth.ExpiresAt }
	ctx = readers.WithLiveAdmission(ctx, usable)
	cold := meta.CredentialKey != credentialKey || meta.AccountKey == "" || meta.VerifiedAt.After(r.Now) || r.Now.Sub(meta.VerifiedAt) >= 24*time.Hour
	proven := false
	var binding *Binding
	if !IdentityOff() {
		// A cached profile from an earlier read may lack its reference.
		if r.Previous.Account != nil {
			binding = r.Previous.Account.Subscription
		}
		cold = cold || binding == nil || binding.Ref == ""
	}
	var profile claudeOAuthProfile
	if cold {
		state, retry, code := claudeGet(ctx, c, "/api/oauth/profile", oauth.AccessToken, usable, &profile, r.Now)
		if state != "" {
			out := claudeFailure(state, claudeNextStep(state), code)
			out.Invalidate = changed
			out.RetryAfter = retry
			return out
		}
		account, org := profile.ids()
		if !claudeID.MatchString(account) || (org != "" && !claudeID.MatchString(org)) {
			out := claudeFailure("unsupported_schema", "Claude profile identity is not supported yet")
			out.Invalidate = changed
			return out
		}
		before := meta
		meta = readerMetadata{CredentialKey: credentialKey, AccountKey: readerHash(r.Paths.Cache, "claude:account", account), OrganizationKey: readerHash(r.Paths.Cache, "claude:organization", org), VerifiedAt: r.Now.UTC(), Plan: claudePlan(oauth.SubscriptionType)}
		proven = changed && meta.OrganizationKey != "" && meta.sameClaudeSubscription(before)
	}
	meta.FromKeychain = !fromFile
	// The requests take time: a reading is only good while the login they were made with is still the
	// saved one and the permission stands. Otherwise this is the outcome that discards it.
	discarded := func() (readerOutcome, bool) {
		notice := ""
		if (fromFile || expiredFileKey != "") && !claudeGrantLive(r) {
			// #2891: the file is opened again only while the permission stands.
			notice = "Claude Code access changed during the read"
		} else if fromFile && claudeFileCredentialKey(r.Profile.Root, r.Paths.Cache) != credentialKey {
			// The saved login was replaced or removed: the reading belongs to the old account.
			notice = "Claude Code sign-in changed during the read; refresh required"
		} else if expiredFileKey != "" {
			// The same for a new file login that arrived while the Keychain's login was read.
			if key := claudeFileCredentialKey(r.Profile.Root, r.Paths.Cache); key != "" && key != expiredFileKey {
				notice = "Claude Code sign-in changed during the read; refresh required"
			}
		}
		if notice == "" {
			return readerOutcome{}, false
		}
		out := claudeFailure("unavailable", notice)
		out.Invalidate = true
		return out, true
	}
	if cold && !IdentityOff() {
		account, org := profile.ids()
		ref := r.Grant.publishSubscription(r.Paths.Cache, "claude-oauth", account+"\x00"+org, r.Now)
		if ref == "" {
			if out, gone := discarded(); gone {
				return out
			}
			out := claudeFailure("unavailable", "Account reference unavailable")
			previous := r.Previous.Metadata
			out.Invalidate = meta.CredentialKey != previous.CredentialKey || !meta.sameClaudeSubscription(previous)
			return out
		}
		binding = &Binding{Ref: ref, Status: "verified", Basis: "claude-oauth", ObservedAt: r.Now.UTC()}
	}
	if binding != nil && HiddenAccount(ctx, binding.Ref) || binding == nil && hiddenAccountsOf(ctx).unverified(toolid.Claude) {
		return hiddenOutcome(r, toolid.ClaudeCodeSource, binding, meta)
	}
	// #3220: the profile has just proven that the changed token belongs to the last reading's account
	// and organization, so a failed usage read keeps that reading, bound to the proven login.
	usageFailed := func(out readerOutcome) readerOutcome {
		out.Invalidate = changed
		if proven {
			if _, gone := discarded(); !gone {
				out.Invalidate, out.Proven = false, &meta
			}
		}
		return out
	}
	var usage json.RawMessage
	state, retry, code := claudeGet(ctx, c, "/api/oauth/usage", oauth.AccessToken, usable, &usage, r.Now)
	if state != "" {
		out := claudeFailure(state, claudeNextStep(state), code)
		out.RetryAfter = retry
		return usageFailed(out)
	}
	reading := (claudeAdapter{}).ParseWindows(usage, r.Now)
	if reading.Status != "ok" {
		out := claudeFailure("unsupported_schema", "Claude usage is not supported yet")
		out.Entry.ErrorCode = reading.ErrorCode
		return usageFailed(out)
	}
	if out, gone := discarded(); gone {
		return out
	}
	a := &Account{Source: "claude-code", Plan: meta.Plan, Via: "native", ObservedAt: r.Now.UTC(), Windows: reading.Windows, Cards: reading.Cards, Subscription: binding}
	for i := range a.Windows {
		a.Windows[i].savedLogin = true
	}
	// D99: the model access Claude Code itself cached locally; only that field, read-only, no extra request.
	models := claudeModelAccess
	if meta.FromKeychain {
		models = func(file string) []string { return claudeKeychainModelAccess(r.Paths.Cache, file, meta) }
	}
	entry := readerEntry{Status: "ok", Account: a, Metadata: meta, ReportedModels: models(r.Profile.AccountFile)}
	if len(reading.Windows) == 0 {
		entry.Notice = "This plan does not publish quota windows"
	}
	return readerOutcome{Entry: entry, RetryAfter: retry}
}

// claudeKeychainModelAccess: the models Claude Code cached belong to the account it is signed in to,
// which need not be the Keychain login's. They are kept only when the file names the verified account
// and organization of this reading; another, unknown or unreadable account gives none.
func claudeKeychainModelAccess(cache, file string, meta readerMetadata) []string {
	if IdentityOff() || meta.AccountKey == "" {
		return nil
	}
	return claudeModelAccessOf(file, func(account, org string) bool {
		return readerHash(cache, "claude:account", account) == meta.AccountKey &&
			(org == "") == (meta.OrganizationKey == "") && readerHash(cache, "claude:organization", org) == meta.OrganizationKey
	})
}

// readClaudeKeychain reads the one Claude Code Keychain item, through the app's operation when it is
// connected. The caller has checked the Keychain permission. The outcome is set only on failure.
func readClaudeKeychain(ctx context.Context, r readerContext) ([]byte, readerOutcome, bool) {
	if r.Grant.Credential != nil {
		b, status := r.Grant.Credential(ctx)
		if status != "" {
			clear(b)
			return nil, claudeCredentialFailure(status), false
		}
		return b, readerOutcome{}, true
	}
	k := (keychain.Reader{Cache: r.Paths.Cache, Execute: claudeSecurity}).ClaudeCredentials(ctx, keychain.Policy{
		Allowed: true, PriorGrant: r.Grant.KeychainPriorGrant, Interactive: r.Grant.Interactive, ProfileRef: r.ProfileKey,
	})
	if k.State != "ok" {
		out := readerOutcome{Entry: readerEntry{Status: k.State, NextStep: k.NextStep, CredentialReadState: k.State}}
		if k.State == "not-found" {
			// G3-38 (owner D52): no credentials file and no Keychain login means
			// Claude Code is installed but signed out, not a generic failure.
			out.Entry.ErrorCode = "not_signed_in"
		}
		return nil, out, false
	}
	return k.Value, readerOutcome{}, true
}

// claudeGrantLive: the permission this read was admitted under has not been withdrawn since.
func claudeGrantLive(r readerContext) bool {
	return r.Grant.StillValid == nil || r.Grant.StillValid()
}

// The Keychain item belongs to the default profile only.
func claudeKeychainProfile(r readerContext) bool {
	profiles := claudeProfiles()
	return os.Getenv("CLAUDE_CONFIG_DIR") == "" && len(profiles) == 1 && profiles[0].Root == r.Profile.Root
}

// claudeKeychainLogin is the Keychain item's login, or nil and the closed state of the failed read.
func claudeKeychainLogin(ctx context.Context, r readerContext) (*claudeOAuthLogin, string) {
	b, failed, ok := readClaudeKeychain(ctx, r)
	if !ok {
		return nil, failed.Entry.Status
	}
	defer clear(b)
	var credential claudeCredential
	if json.Unmarshal(b, &credential) != nil || credential.OAuth == nil {
		return nil, "unavailable"
	}
	return credential.OAuth, ""
}

// ClaudeFileLoginExpired reports a supported saved-login file whose login has expired. The app
// server asks it, with the Keychain permission already checked, whether the app's Keychain
// operation is needed; nothing but the answer leaves this function. live is the grant's own live
// check, asked again after the settings file was read and right before the login file is opened.
func ClaudeFileLoginExpired(root string, now time.Time, live func() bool) bool {
	if claudeLoginUnsupported(root) != "" || !live() {
		return false
	}
	b, status := readBounded(filepath.Join(root, ".credentials.json"), 64<<10)
	defer clear(b)
	var credential claudeCredential
	if status != "" || json.Unmarshal(b, &credential) != nil || credential.OAuth == nil {
		return false
	}
	defer func() { credential.OAuth.AccessToken = "" }()
	return credential.OAuth.wellFormed() && credential.OAuth.expired(now)
}

// claudeFileCredentialKey: the keyed binding of the saved-login file's access token now, or "".
func claudeFileCredentialKey(root, cache string) string {
	b, status := readBounded(filepath.Join(root, ".credentials.json"), 64<<10)
	defer clear(b)
	var credential claudeCredential
	if status != "" || json.Unmarshal(b, &credential) != nil || credential.OAuth == nil || credential.OAuth.AccessToken == "" {
		return ""
	}
	defer func() { credential.OAuth.AccessToken = "" }()
	return readerHash(cache, "claude:credential", credential.OAuth.AccessToken)
}

type claudeOAuthProfile struct {
	Account struct {
		UUID string `json:"uuid"`
	} `json:"account"`
	Organization struct {
		UUID string `json:"uuid"`
	} `json:"organization"`
	AccountUUID      string `json:"account_uuid"`
	OrganizationUUID string `json:"organization_uuid"`
}

func (p claudeOAuthProfile) ids() (string, string) {
	a, o := p.Account.UUID, p.Organization.UUID
	if a == "" {
		a = p.AccountUUID
	}
	if o == "" {
		o = p.OrganizationUUID
	}
	return a, o
}

func claudePlan(s string) string {
	switch strings.ToLower(s) {
	case "pro":
		return "Pro"
	case "max":
		return "Max"
	case "team":
		return "Team"
	case "enterprise":
		return "Enterprise"
	case "free":
		return "Free"
	}
	return ""
}

func claudeNextStep(state string) string {
	if state == "expired" || state == "denied" {
		return "Open Claude Code to refresh"
	}
	return "Claude usage temporarily unavailable"
}

func claudeGet(ctx context.Context, c *http.Client, path, token string, usable func() bool, v any, now time.Time) (string, time.Time, string) {
	if !usable() {
		return "expired", time.Time{}, "login_expired"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, claudeOAuthHost+path, nil)
	if err != nil {
		return "unavailable", time.Time{}, "other"
	}
	if path == "/api/oauth/usage" {
		req.URL.RawQuery = "cedar_ember=1"
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("anthropic-beta", "oauth-2025-04-20")
	req.Header.Set("User-Agent", "modelplan")
	client := *c
	client.Jar = nil
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return "unavailable", time.Time{}, transportErrorCode(err)
	}
	defer resp.Body.Close()
	if path != "/api/oauth/usage" || resp.StatusCode != http.StatusOK {
		blackboxAnswer(ctx, "", resp.StatusCode, "", nil)
	}
	retry := time.Time{}
	if resp.StatusCode == 429 || resp.StatusCode == 503 {
		if seconds, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && seconds > 0 && seconds <= 86400 {
			retry = now.Add(time.Duration(seconds) * time.Second)
		} else if at, err := http.ParseTime(resp.Header.Get("Retry-After")); err == nil && at.After(now) {
			retry = at
		}
	}
	switch resp.StatusCode {
	case 200:
	case 401:
		return "expired", retry, "http_401"
	case 403:
		return "denied", retry, "http_403"
	case 404:
		return "not-supported", retry, "schema_changed"
	case 429:
		return "rate-limited", retry, "http_429"
	default:
		return "unavailable", retry, httpErrorCode(resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, nativeMaxBody+1))
	if err != nil {
		return "unavailable", retry, transportErrorCode(err)
	}
	if len(b) > nativeMaxBody {
		return "unsupported_schema", retry, "schema_changed"
	}
	if path == "/api/oauth/usage" {
		blackboxAnswer(ctx, "claude.usage", resp.StatusCode, "application/json", b)
	}
	if err := json.Unmarshal(b, v); err != nil {
		return "unsupported_schema", retry, jsonErrorCode(err)
	}
	return "", retry, ""
}

// claudeScopeName makes a provider-supplied scope name safe to show: short, printable, no markup.
func claudeScopeName(raw string) string {
	var out []rune
	for _, r := range strings.TrimSpace(raw) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune(" .+-", r) {
			out = append(out, r)
		}
		if len(out) >= 24 {
			break
		}
	}
	name := strings.Join(strings.Fields(string(out)), " ")
	if name == "" {
		return "Scoped"
	}
	return strings.ToUpper(name[:1]) + name[1:]
}

// claudeSlug lowercases and joins alphanumeric runs with single dashes (CodexBar's slug).
func claudeSlug(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			dash = false
		} else if !dash {
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.Trim(b.String(), "-")
}

// claudeAllModels is true for the all-models scope by name or by id ("claude/all_models").
func claudeAllModels(slug string) bool {
	return slug == "all-models" || strings.HasSuffix(slug, "-all-models")
}

// claudeScopeModels maps a scope name to the reviewed model scope, or the unknown marker. A scoped
// window is never plan-wide.
func claudeScopeModels(name string) []string {
	return rows.SanitizeModelIDs([]string{strings.ToLower(name)})
}

// A limit the provider marks as spent is shown as used up, whatever its percentage says (#3180, on
// Codex's two routes too, codexaccount.go); its reset time stays the provider's. Only a marker value
// named here counts: an absent, unknown or differently shaped one changes nothing, and a window the
// answer gave no percentage gets none.
//
// Matched (behaviour, no code): Pulse 8f56b6fc (Apache-2.0) Sources/Pulse/Providers/
// ClaudeCodeUsageService.swift isSpent. The differences are recorded in routes.registry.json.

// claudeSpent: a lock names its reason; of the severities only "critical" is above a warning.
func claudeSpent(lockedReason, severity json.RawMessage) bool {
	return markerWord(lockedReason) != "" || strings.EqualFold(markerWord(severity), "critical")
}

// markerWord is a marker's string, "" for any other shape.
func markerWord(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return ""
	}
	return s
}

// markSpent shows a measured window as used up.
func markSpent(w *Window) {
	if w.UsedPercent != nil && *w.UsedPercent < 100 {
		full := 100.0
		w.UsedPercent = &full
	}
}

func parseClaudeUsage(raw map[string]json.RawMessage, now time.Time) ([]Window, bool) {
	if raw == nil {
		return nil, false
	}
	types := []struct {
		key, kind, label string
		models           []string
		minutes          int
	}{
		{"five_hour", "five_hour", "", nil, 300}, {"seven_day", "weekly", "", nil, 10080},
		{"seven_day_opus", "weekly", "Opus", []string{"opus"}, 10080}, {"seven_day_sonnet", "weekly", "Sonnet", []string{"sonnet"}, 10080},
		{"seven_day_oauth_apps", "weekly", "OAuth apps", nil, 10080}, {"seven_day_cowork", "weekly", "Cowork", nil, 10080},
		// The credits-backed Fable model's own weekly bucket (Token Monitor windows.js:56).
		{"seven_day_overage_included", "weekly", "Fable", []string{"fable"}, 10080},
	}
	ws := []Window{}
	known := false
	listPresent := false
	// A future flat seven_day_<name> bucket surfaces under its own name instead of vanishing.
	seen := map[string]bool{"seven_day": true}
	for _, spec := range types {
		seen[spec.key] = true
	}
	flatNames := map[string]string{}
	locked := map[string]bool{} // plan-wide kinds marked as spent in either shape
	flat := make([]string, 0, len(raw))
	for key := range raw {
		if strings.HasPrefix(key, "seven_day_") && !seen[key] {
			flat = append(flat, key)
		}
	}
	sort.Strings(flat)
	for _, key := range flat {
		name := claudeScopeName(strings.ReplaceAll(strings.TrimPrefix(key, "seven_day_"), "_", " "))
		types = append(types, struct {
			key, kind, label string
			models           []string
			minutes          int
		}{key, "weekly", name, claudeScopeModels(name), 10080})
		flatNames[key] = name
	}
	for _, spec := range types {
		b, present := raw[spec.key]
		if !present {
			continue
		}
		known = true
		if string(b) == "null" {
			continue
		}
		var v struct {
			Utilization  *float64        `json:"utilization"`
			ResetsAt     string          `json:"resets_at"`
			LockedReason json.RawMessage `json:"locked_reason"`
			Severity     json.RawMessage `json:"severity"`
		}
		if json.Unmarshal(b, &v) != nil {
			return nil, false
		}
		spent := claudeSpent(v.LockedReason, v.Severity)
		if at := stamp(v.ResetsAt); spent && spec.label == "" && (at == nil || at.After(now)) {
			locked[spec.kind] = true
		}
		// An entry without utilization is no measured window: a weekly-only plan reports its
		// five_hour that way. It stays absent, judged by the response shape rather than the plan
		// name, and does not hide the measured windows next to it (CodexBar a96e58f30).
		if v.Utilization == nil {
			continue
		}
		if math.IsNaN(*v.Utilization) || math.IsInf(*v.Utilization, 0) || *v.Utilization < 0 {
			return nil, false
		}
		reset := stamp(v.ResetsAt)
		if v.ResetsAt != "" && reset == nil {
			return nil, false
		}
		if reset != nil && !reset.After(now) {
			continue
		}
		ws = append(ws, Window{Kind: spec.kind, Limit: spec.label, ScopeName: flatNames[spec.key], ModelIDs: spec.models, WindowMinutes: spec.minutes, UsedPercent: v.Utilization, ResetsAt: reset, ResetMode: "fixed", ObservedAt: now.UTC()})
		if spent {
			markSpent(&ws[len(ws)-1])
		}
	}
	// The negotiated list can report plan-wide totals and scoped weekly limits.
	if b, present := raw["limits"]; present && string(b) != "null" {
		var entries []json.RawMessage
		if json.Unmarshal(b, &entries) != nil {
			return nil, false
		}
		listPresent = true
		have := map[string]bool{}
		scopedSpent := map[string]bool{}
		totals := map[string]Window{}
		for _, w := range ws {
			have[strings.ToLower(w.Limit)] = true
		}
		for _, e := range entries {
			var v struct {
				Kind         string          `json:"kind"`
				Group        string          `json:"group"`
				Percent      *float64        `json:"percent"`
				ResetsAt     string          `json:"resets_at"`
				LockedReason json.RawMessage `json:"locked_reason"`
				Severity     json.RawMessage `json:"severity"`
				Scope        struct {
					Model struct {
						ID          string `json:"id"`
						DisplayName string `json:"display_name"`
					} `json:"model"`
				} `json:"scope"`
			}
			// One malformed entry reads as absent; it never discards its siblings.
			if json.Unmarshal(e, &v) != nil || v.Percent != nil && (math.IsNaN(*v.Percent) || math.IsInf(*v.Percent, 0) || *v.Percent < 0) {
				continue
			}
			reset := stamp(v.ResetsAt)
			if v.ResetsAt != "" && reset == nil || reset != nil && !reset.After(now) {
				continue
			}
			window := Window{Kind: "weekly", WindowMinutes: 10080, UsedPercent: v.Percent, ResetsAt: reset, ResetMode: "fixed", ObservedAt: now.UTC()}
			spent := claudeSpent(v.LockedReason, v.Severity)
			switch v.Kind {
			case "session":
				window.Kind, window.WindowMinutes = "five_hour", 300
			case "weekly_all":
			case "weekly_scoped":
				if v.Group != "" && v.Group != "weekly" {
					continue
				}
			default:
				continue
			}
			if v.Kind != "weekly_scoped" {
				if spent {
					locked[window.Kind] = true
				}
				if v.Percent != nil {
					totals[window.Kind] = window
				}
				continue
			}
			label := strings.TrimSpace(v.Scope.Model.DisplayName)
			if label == "" {
				label = strings.TrimSpace(v.Scope.Model.ID)
			}
			name := claudeScopeName(label)
			idSlug := claudeSlug(v.Scope.Model.ID)
			if label == "" || claudeAllModels(claudeSlug(v.Scope.Model.DisplayName)) || claudeAllModels(idSlug) {
				continue
			}
			// A marker can precede or follow the measurement, including a flat window.
			if spent {
				scopedSpent[strings.ToLower(name)] = true
			}
			if v.Percent == nil || have[strings.ToLower(name)] || idSlug != "" && have["id:"+idSlug] {
				continue
			}
			have[strings.ToLower(name)] = true
			if idSlug != "" {
				have["id:"+idSlug] = true
			}
			window.Limit, window.ScopeName, window.ModelIDs = name, name, claudeScopeModels(name)
			ws = append(ws, window)
		}
		for i := range ws {
			if ws[i].Kind == "weekly" && scopedSpent[strings.ToLower(ws[i].Limit)] {
				markSpent(&ws[i])
			}
		}
		// Prefer a measured list total for its own window. Keep legacy windows
		// for pools the list omits, including distinct model-scoped limits.
		if len(totals) > 0 {
			for _, window := range ws {
				if window.Limit == "" {
					if _, replaced := totals[window.Kind]; !replaced {
						totals[window.Kind] = window
					}
				}
			}
			merged := make([]Window, 0, len(ws)+len(totals))
			for _, kind := range []string{"five_hour", "weekly"} {
				if total, ok := totals[kind]; ok {
					merged = append(merged, total)
				}
			}
			for _, window := range ws {
				if window.Limit != "" {
					merged = append(merged, window)
				}
			}
			ws = merged
		}
	}
	if b, present := raw["extra_usage"]; present && string(b) != "null" {
		known = true
		var v struct {
			Enabled  bool     `json:"is_enabled"`
			Used     *float64 `json:"used_credits"`
			Limit    *float64 `json:"monthly_limit"`
			Currency string   `json:"currency"`
		}
		if json.Unmarshal(b, &v) != nil {
			return nil, false
		}
		// Usage and limit are minor USD units in this beta contract. An explicit
		// different currency is not converted or silently labelled as USD.
		if v.Enabled && (v.Currency == "" || strings.EqualFold(v.Currency, "usd")) && v.Used != nil && *v.Used >= 0 && (v.Limit == nil || *v.Limit >= 0) {
			used := *v.Used / 100
			window := Window{Kind: "spend", Limit: "Extra usage", WindowMinutes: 43200, UsedUSD: &used, ObservedAt: now.UTC(), ResetMode: "unknown"}
			if v.Limit != nil && *v.Limit > 0 {
				limit := *v.Limit / 100
				pct := 100 * used / limit
				window.LimitUSD, window.UsedPercent = &limit, &pct
			}
			ws = append(ws, window)
		}
	}
	for i := range ws {
		ws[i].ScopeKnown = true
		// A mark from either shape applies to the measured total.
		if ws[i].Limit == "" && locked[ws[i].Kind] {
			markSpent(&ws[i])
		}
	}
	// An unknown list or one with no measurable facts cannot replace a capture.
	// Keep the old no-quota response for the legacy shape.
	return ws, len(ws) > 0 || known && !listPresent
}
