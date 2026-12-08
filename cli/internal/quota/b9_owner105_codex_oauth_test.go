// SPDX-License-Identifier: MIT
package quota

import (
	"context"

	"encoding/base64"
	"encoding/json"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// b9-owner-105: Codex is read with its saved ChatGPT sign-in first (CodexBar resolveStrategies:
// OAuth, then the CLI), and `codex app-server` reads only when that sign-in cannot be used as it is.
// testdata/codex-oauth/wham-usage.json follows the wham/usage shape of CodexBar a26ca57b5
// Tests/CodexBarTests/CodexAdditionalRateLimitsTests.swift; ids, e-mail and tokens are canaries.

const codexTokenCanary = "sig-TOKEN-CANARY-b9105"

func codexTestJWT(t *testing.T, claims map[string]any) string {
	t.Helper()
	b, err := json.Marshal(claims)
	if err != nil {
		t.Fatal(err)
	}
	enc := base64.RawURLEncoding.EncodeToString
	return enc([]byte(`{"alg":"none"}`)) + "." + enc(b) + "." + codexTokenCanary
}

type codexOAuthServer struct {
	mu          sync.Mutex
	requests    []*http.Request
	status      int
	body        []byte
	resetStatus int
	resetBody   []byte
	onUsage     func() // runs while a wham/usage request is in flight
}

func (s *codexOAuthServer) count() int { s.mu.Lock(); defer s.mu.Unlock(); return len(s.requests) }

// usage: the wham/usage requests only (the reset-card request follows a successful one).
func (s *codexOAuthServer) usage() []*http.Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*http.Request
	for _, r := range s.requests {
		if r.URL.Path == "/backend-api/wham/usage" {
			out = append(out, r)
		}
	}
	return out
}

// codexOAuthFixture: an isolated home with CODEX_HOME, a recorded wham/usage server reached as
// chatgpt.com, and a fake app-server that records whether it was started.
func codexOAuthFixture(t *testing.T) (home string, srv *codexOAuthServer, bin, calls string) {
	t.Helper()
	isolateHome(t)
	home = filepath.Join(t.TempDir(), ".codex")
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_HOME", home)
	body, err := os.ReadFile(filepath.Join("testdata", "codex-oauth", "wham-usage.json"))
	if err != nil {
		t.Fatal(err)
	}
	reset, err := os.ReadFile(filepath.Join("testdata", "codex-oauth", "reset-credits.json"))
	if err != nil {
		t.Fatal(err)
	}
	srv = &codexOAuthServer{status: 200, body: body, resetStatus: 200, resetBody: reset}
	hs := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		srv.mu.Lock()
		srv.requests = append(srv.requests, r.Clone(context.Background()))
		hook := srv.onUsage
		status, b := srv.status, srv.body
		if r.URL.Path == "/backend-api/wham/rate-limit-reset-credits" {
			status, b = srv.resetStatus, srv.resetBody
		}
		srv.mu.Unlock()
		if hook != nil && r.URL.Path == "/backend-api/wham/usage" {
			hook()
		}
		w.WriteHeader(status)
		_, _ = w.Write(b)
	}))
	old := nativeClient
	nativeClient = readerFixtureClient(t, hs, "chatgpt.com")
	t.Cleanup(func() { hs.Close(); nativeClient = old })
	bin, calls = fakeCodex(t, acctResponse)
	if codexRuntimeGrant {
		codexGrant(t, consent.ScopeCodexLocalHistory, consent.ScopeCodexRuntimeUsage)
	}
	if codexGrantSavedLogin {
		codexGrant(t, consent.ScopeCodexAccountUsageSavedLogin)
	}
	return home, srv, bin, calls
}

// codexGrant records an allow in this home's consent store (an extension scope must be allowed alone).
func codexGrant(t *testing.T, scopes ...string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
	}}
	request := consent.Grant{RequestID: "grant-" + strings.Join(scopes, "+"), ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Allow: scopes}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
		t.Fatal(err)
	}
}

// codexOAuthFixtureWithout: the fixture with a store that never allowed the saved-sign-in scope.
func codexOAuthFixtureWithout(t *testing.T, runtimeGrant bool) (home string, srv *codexOAuthServer, bin, calls string) {
	t.Helper()
	old := codexGrantSavedLogin
	codexGrantSavedLogin = false
	defer func() { codexGrantSavedLogin = old }()
	codexRuntimeGrant = runtimeGrant
	defer func() { codexRuntimeGrant = true }()
	return codexOAuthFixture(t)
}

var codexGrantSavedLogin, codexRuntimeGrant = true, true

func writeCodexAuth(t *testing.T, home string, auth map[string]any) {
	t.Helper()
	b, _ := json.Marshal(auth)
	if err := os.WriteFile(filepath.Join(home, "auth.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func codexSignedIn(t *testing.T, exp time.Time) map[string]any {
	return map[string]any{
		"OPENAI_API_KEY": nil,
		"tokens": map[string]any{
			"access_token":  codexTestJWT(t, map[string]any{"exp": exp.Unix(), "https://api.openai.com/auth": map[string]any{"chatgpt_account_id": "acct-from-jwt"}}),
			"refresh_token": "refresh-" + codexTokenCanary,
			"id_token":      codexTestJWT(t, map[string]any{"email": "Someone@Example.com"}),
			"account_id":    "acct-canary-id",
		},
		"last_refresh": acctNow.Add(-time.Hour).Format(time.RFC3339Nano),
	}
}

// codexNoTokenLeak: no saved token or its signature reaches the cache, and no canary id or e-mail.
func codexNoTokenLeak(t *testing.T, cache string, errs ...error) {
	t.Helper()
	banned := []string{codexTokenCanary, "refresh-", "acct-canary-id", "user-canary-id", "acct-from-jwt", "example.com", "rc-canary"}
	_ = filepath.WalkDir(cache, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		b, _ := os.ReadFile(p)
		for _, s := range banned {
			if strings.Contains(strings.ToLower(string(b)), strings.ToLower(s)) {
				t.Fatalf("%s leaked into %s", s, p)
			}
		}
		return nil
	})
	for _, err := range errs {
		if err == nil {
			continue
		}
		for _, s := range banned {
			if strings.Contains(err.Error(), s) {
				t.Fatalf("%s leaked into an error: %v", s, err)
			}
		}
	}
}

func TestCodexOAuthFirstReadsWithoutTheRuntime(t *testing.T) {
	home, srv, bin, calls := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache := t.TempDir()
	err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
	if err != nil {
		t.Fatal(err)
	}
	if srv.count() != 2 {
		t.Fatalf("requests = %d", srv.count())
	}
	r, rc := srv.requests[0], srv.requests[1]
	if r.Method != http.MethodGet || r.URL.Path != "/backend-api/wham/usage" || r.URL.RawQuery != "" {
		t.Fatalf("request = %s %s", r.Method, r.URL)
	}
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") || !strings.HasSuffix(r.Header.Get("Authorization"), codexTokenCanary) ||
		r.Header.Get("ChatGPT-Account-Id") != "acct-canary-id" || r.Header.Get("Accept") != "application/json" || r.Header.Get("User-Agent") != "modelplan" {
		t.Fatalf("headers = %v", r.Header)
	}
	// CodexBar fetchRateLimitResetCredits: same sign-in, plus OpenAI-Beta and originator.
	if rc.Method != http.MethodGet || rc.URL.Path != "/backend-api/wham/rate-limit-reset-credits" || rc.Header.Get("Authorization") != r.Header.Get("Authorization") ||
		rc.Header.Get("OpenAI-Beta") != "codex-1" || rc.Header.Get("Originator") != "Codex Desktop" || rc.Header.Get("ChatGPT-Account-Id") != "acct-canary-id" {
		t.Fatalf("reset request = %s %v", rc.URL, rc.Header)
	}
	// The runtime is asked for the model list only: no rate-limit read, no account read.
	if b, _ := os.ReadFile(calls); strings.Join(strings.Fields(string(b)), ",") != "initialize,initialized,model/list,model/list" {
		t.Fatalf("runtime calls = %q", b)
	}
	s := loadAccount(cache)
	if s.Status != "ok" || s.Route != "oauth" || s.Plan != "pro" || s.CLI != nil {
		t.Fatalf("snap = %+v", s)
	}
	limits := map[string]int{}
	for _, w := range s.Windows {
		limits[w.Limit]++
	}
	if limits[""] != 2 || limits["reserve"] != 2 || len(s.Windows) != 4 {
		t.Fatalf("windows = %+v", s.Windows)
	}
	if s.Usage == nil || !s.UsageRead {
		t.Fatalf("usage credits = %+v", s.Usage)
	}
	if s.Credits == nil || s.Credits.Count != 2 || len(s.Credits.Expiries) != 2 || !s.Credits.IdentityObserved || len(s.Credits.Items) != 2 {
		t.Fatalf("reset cards = %+v", s.Credits)
	}
	if got := strings.Join(s.ReportedModels, ","); got != "native-a,native-b,native-c" || s.ModelsAt == nil {
		t.Fatalf("models = %q %v", got, s.ModelsAt)
	}
	if len(s.SubscriptionRef) != 16 {
		t.Fatalf("subscription = %q", s.SubscriptionRef)
	}
	rep := Report{}
	applyAccount(&rep, cache, acctNow)
	if a := rep.Accounts[0]; a.ResetCards == nil || a.ResetCards.Count == nil || *a.ResetCards.Count != 2 || strings.Join(a.ReportedModels, ",") != "native-a,native-b,native-c" {
		t.Fatalf("account = %+v", a)
	}
	codexNoTokenLeak(t, cache, err)

	// Within codexModelsEvery the runtime is not started again; the list carries over.
	_ = os.Remove(calls)
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(calls); len(b) != 0 {
		t.Fatalf("runtime asked again within the interval: %q", b)
	}
	if s := loadAccount(cache); s.Route != "oauth" || strings.Join(s.ReportedModels, ",") != "native-a,native-b,native-c" {
		t.Fatalf("models not carried: %+v", s)
	}
	// After it, the list is asked once more.
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(codexModelsEvery+20*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(calls); strings.Join(strings.Fields(string(b)), ",") != "initialize,initialized,model/list,model/list" {
		t.Fatalf("runtime calls after the interval = %q", b)
	}
	codexNoTokenLeak(t, cache)
}

// A failed reset-card request leaves the cards unknown and the usage reading stands
// (CodexBar fetchResetCreditsIfRequested returns nil on error).
func TestCodexOAuthResetCardsFailureKeepsTheReading(t *testing.T) {
	for name, set := range map[string]func(*codexOAuthServer){
		"500": func(s *codexOAuthServer) {
			s.resetStatus, s.resetBody = 500, []byte(`{"detail":"`+codexTokenCanary+`"}`)
		},
		"401":       func(s *codexOAuthServer) { s.resetStatus = 401 },
		"malformed": func(s *codexOAuthServer) { s.resetBody = []byte(`{"available_count":-1,"credits":[]}`) },
		"bad date": func(s *codexOAuthServer) {
			s.resetBody = []byte(`{"available_count":1,"credits":[{"id":"rc-canary-x","status":"available","expires_at":"soon"}]}`)
		},
	} {
		t.Run(name, func(t *testing.T) {
			home, srv, bin, _ := codexOAuthFixture(t)
			set(srv)
			writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
			cache := t.TempDir()
			err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
			if err != nil {
				t.Fatal(err)
			}
			if s := loadAccount(cache); s.Status != "ok" || s.Route != "oauth" || s.Credits != nil || len(s.Windows) != 4 {
				t.Fatalf("snap = %+v", s)
			}
			codexNoTokenLeak(t, cache, err)
		})
	}
}

func TestCodexResetCreditsMapping(t *testing.T) {
	r := codexResetCredits([]byte(`{"available_count":1,"credits":[{"id":"a","status":"available","expires_at":1793299977},{"id":"b","status":"available","expires_at":null}]}`))
	if r == nil || *r.AvailableCount != 1 || len(r.Credits) != 2 || *r.Credits[0].ExpiresAt != 1793299977 || r.Credits[1].ExpiresAt != nil {
		t.Fatalf("mapped = %+v", r)
	}
	if codexResetCredits([]byte(`{"credits":[]}`)) != nil {
		t.Fatal("a missing count is not zero")
	}
}

// The account header comes from the JWT when auth.json names none, and is left out when neither does.
func TestCodexOAuthAccountHeader(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	auth := codexSignedIn(t, acctNow.Add(240*time.Hour))
	delete(auth["tokens"].(map[string]any), "account_id")
	writeCodexAuth(t, home, auth)
	if err := RefreshCodexAccount(context.Background(), t.TempDir(), bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if got := srv.usage()[0].Header.Get("ChatGPT-Account-Id"); got != "acct-from-jwt" {
		t.Fatalf("account header = %q", got)
	}
	tokens := auth["tokens"].(map[string]any)
	tokens["access_token"] = codexTestJWT(t, map[string]any{"exp": acctNow.Add(240 * time.Hour).Unix()})
	writeCodexAuth(t, home, auth)
	if err := RefreshCodexAccount(context.Background(), t.TempDir(), bin, acctNow); err != nil {
		t.Fatal(err)
	}
	for _, r := range srv.requests[2:] {
		if _, present := r.Header["Chatgpt-Account-Id"]; present {
			t.Fatalf("empty account header sent: %v", r.Header)
		}
	}
}

// Only states the runtime can repair move to it (CodexBar shouldFallback; Pulse 401/403).
func TestCodexOAuthHandsOverToTheRuntime(t *testing.T) {
	for _, c := range []struct {
		name     string
		auth     func(t *testing.T) map[string]any
		status   int
		requests int
	}{
		{"no auth.json", nil, 200, 0},
		{"api key only", func(t *testing.T) map[string]any { return map[string]any{"OPENAI_API_KEY": "sk-" + codexTokenCanary} }, 200, 0},
		{"expires within five minutes", func(t *testing.T) map[string]any { return codexSignedIn(t, acctNow.Add(4*time.Minute)) }, 200, 0},
		{"no exp and an old last_refresh", func(t *testing.T) map[string]any {
			a := codexSignedIn(t, acctNow)
			a["tokens"].(map[string]any)["access_token"] = "opaque-" + codexTokenCanary
			a["last_refresh"] = acctNow.Add(-9 * 24 * time.Hour).Format(time.RFC3339)
			return a
		}, 200, 0},
		{"401", func(t *testing.T) map[string]any { return codexSignedIn(t, acctNow.Add(240*time.Hour)) }, 401, 1},
		{"403", func(t *testing.T) map[string]any { return codexSignedIn(t, acctNow.Add(240*time.Hour)) }, 403, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			home, srv, bin, calls := codexOAuthFixture(t)
			srv.status = c.status
			if c.auth != nil {
				writeCodexAuth(t, home, c.auth(t))
			}
			cache := t.TempDir()
			err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
			if err != nil {
				t.Fatal(err)
			}
			s := loadAccount(cache)
			if srv.count() != c.requests {
				t.Fatalf("usage requests = %d", srv.count())
			}
			if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "account/rateLimits/read") {
				t.Fatalf("the runtime was not asked: %q", b)
			}
			if s.Status != "ok" || s.Route != "app-server" || s.Credits == nil || s.Credits.Count != 2 {
				t.Fatalf("snap = %+v", s)
			}
			codexNoTokenLeak(t, cache, err)
		})
	}
}

// A refused saved sign-in with no runtime to ask names the sign-in, not a missing Codex.
func TestCodexOAuthRefusedWithoutRuntime(t *testing.T) {
	home, srv, _, _ := codexOAuthFixture(t)
	srv.status = 401
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, "", acctNow); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s.Status != "error" || s.ErrorCode != "login_expired" {
		t.Fatalf("snap = %+v", s)
	}
}

// A rate limit, a server error, a network failure or an unreadable answer is the read's outcome:
// the runtime is not started for it (CodexBar shouldFallback), and the code is a fixed word.
func TestCodexOAuthFailuresStayWithoutTheRuntime(t *testing.T) {
	for _, c := range []struct {
		name, code string
		status     int
		body       string
		down       bool
	}{
		{"429", "http_429", 429, `{}`, false},
		{"500", "http_5xx", 500, `{"detail":"` + codexTokenCanary + `"}`, false},
		{"unreadable body", "schema_changed", 200, `{"plan_type":"pro"}`, false},
		{"network", "network", 200, `{}`, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			home, srv, bin, calls := codexOAuthFixture(t)
			srv.status, srv.body = c.status, []byte(c.body)
			writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
			if c.down {
				old := nativeClient
				nativeClient = &http.Client{Transport: readerFixtureRoundTripper(func(*http.Request) (*http.Response, error) {
					return nil, &netDown{}
				})}
				t.Cleanup(func() { nativeClient = old })
			}
			cache := t.TempDir()
			err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
			s := loadAccount(cache)
			if s == nil || s.Status != "error" || s.ErrorCode != c.code {
				t.Fatalf("snap = %+v (%v)", s, err)
			}
			if b, _ := os.ReadFile(calls); len(b) != 0 {
				t.Fatalf("the runtime started: %s", b)
			}
			codexNoTokenLeak(t, cache, err)
		})
	}
}

type netDown struct{}

func (*netDown) Error() string   { return "dial tcp: connection refused " + codexTokenCanary }
func (*netDown) Timeout() bool   { return false }
func (*netDown) Temporary() bool { return false }

// A chatgpt_base_url elsewhere and a custom model provider keep the token at home.
func TestCodexOAuthKeepsTheTokenOnChatGPT(t *testing.T) {
	for name, config := range map[string]string{
		"base url":        "chatgpt_base_url = \"https://proxy.example.net/backend-api\"\n",
		"custom provider": "model_provider = \"bedrock\"\n",
	} {
		t.Run(name, func(t *testing.T) {
			home, srv, bin, calls := codexOAuthFixture(t)
			writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
			if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0o600); err != nil {
				t.Fatal(err)
			}
			_ = RefreshCodexAccount(context.Background(), t.TempDir(), bin, acctNow)
			if srv.count() != 0 {
				t.Fatal("the token left for chatgpt.com despite the config")
			}
			if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "initialize") {
				t.Fatalf("the runtime was not asked: %q", b)
			}
		})
	}
}

// openai/codex rust-v0.171.0-alpha.13 codex-rs/app-server/src/request_processors/account_processor.rs
// answers an account without the ChatGPT backend with this wording; it is a sign-in problem.
func TestCodexChatGPTAuthWordingIsNotSignedIn(t *testing.T) {
	if got := codexRPCErrorCode("chatgpt authentication required to read rate limits"); got != "not_signed_in" {
		t.Fatalf("code = %q", got)
	}
}

// D564 (owner 2026-12-04): Codex's saved sign-in is on by default. A fresh install reads it like
// every default-on reader; an existing install upgrading with its runtime-only grant reads it while
// its own scope is still undecided, which is what the app's one-time notice shows (state unset, defaultCheck). Turning it
// off records a refusal and stops the chatgpt.com requests; Passive mode never reads it.
func TestCodexSavedSignInOnByDefaultWithNotice(t *testing.T) {
	t.Run("fresh install", func(t *testing.T) {
		// As every default-on reader (D27): a new store with no decisions reads it; the consent
		// page shows it as on.
		home, srv, bin, _ := codexOAuthFixtureWithout(t, false)
		if _, err := consent.EnsureStore(consent.Path()); err != nil {
			t.Fatal(err)
		}
		writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
		cache := t.TempDir()
		_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow)
		if srv.count() != 2 || loadAccount(cache).Route != "oauth" {
			t.Fatalf("fresh install default: %d requests", srv.count())
		}
	})
	t.Run("upgrade with a runtime-only grant", func(t *testing.T) {
		home, srv, bin, calls := codexOAuthFixtureWithout(t, true)
		writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
		cache := t.TempDir()
		if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
			t.Fatal(err)
		}
		if srv.count() != 2 || loadAccount(cache).Route != "oauth" {
			t.Fatalf("default-on read: %d requests, %+v", srv.count(), loadAccount(cache))
		}
		// The notice is pending: the scope is undecided and on by default.
		pending := false
		for _, f := range consent.Capture().ScopeFacts(map[string]bool{"codex": true}) {
			if f.Scope == consent.ScopeCodexAccountUsageSavedLogin {
				pending = f.State == "unset" && f.DefaultCheck
			}
		}
		if !pending {
			t.Fatal("no pending notice state for the default-on saved sign-in")
		}
		// Turn off: a recorded refusal stops the requests; the runtime reads.
		s, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		request := consent.Grant{RequestID: "turn-off", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexAccountUsageSavedLogin}}
		hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return EraseScope(Paths{Cache: cache}, scope, forget) }}
		if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
			t.Fatal(err)
		}
		_ = os.Remove(calls)
		if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(10*time.Minute)); err != nil {
			t.Fatal(err)
		}
		if srv.count() != 2 {
			t.Fatalf("chatgpt.com asked after Turn off: %d requests", srv.count())
		}
		if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "account/rateLimits/read") {
			t.Fatalf("the runtime was not asked: %q", b)
		}
	})
	state := consent.State{SchemaVersion: 2, Scopes: map[string]consent.Record{
		consent.ScopeCodexRuntimeUsage: {Allowed: true, ConsentTextVersion: consent.TextVersion},
	}}
	if state.AllowsScope(consent.ScopeCodexAccountUsageSavedLogin, consent.Passive) {
		t.Fatal("the passive mode reads the saved sign-in")
	}
	if !state.AllowsScope(consent.ScopeCodexAccountUsageSavedLogin, consent.Automatic) {
		t.Fatal("not on by default with the runtime allowed")
	}
	state.Scopes[consent.ScopeCodexRuntimeUsage] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
	if state.AllowsScope(consent.ScopeCodexAccountUsageSavedLogin, consent.Automatic) {
		t.Fatal("read with the runtime refused")
	}
}

// macrev2-1493-2: a reset-card expiry the snapshot cannot store leaves the cards unknown; the
// usage reading is still published.
func TestCodexOAuthOutOfRangeCardExpiryKeepsTheReading(t *testing.T) {
	for name, body := range map[string]string{
		"numeric": `{"available_count":1,"credits":[{"id":"rc-canary-x","status":"available","expires_at":300000000000}]}`,
		"textual": `{"available_count":1,"credits":[{"id":"rc-canary-x","status":"available","expires_at":"+10000-01-01T00:00:00Z"}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			home, srv, bin, _ := codexOAuthFixture(t)
			srv.resetBody = []byte(body)
			writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
			cache := t.TempDir()
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			if s := loadAccount(cache); s == nil || s.Status != "ok" || s.Credits != nil || len(s.Windows) != 4 {
				t.Fatalf("snap = %+v", s)
			}
		})
	}
	// The runtime route's snapshot is guarded the same way.
	far := int64(300000000000)
	count := int64(1)
	s := snapFrom(&rlResponse{RateLimitResetCredit: &rlResetCredits{AvailableCount: &count, Credits: []rlResetCredit{{ID: "x", Status: "available", ExpiresAt: &far}}}}, acctNow)
	if s.Credits != nil {
		t.Fatalf("credits = %+v", s.Credits)
	}
}

// macrev2-1493-3: a usage failure that outlives the retained reading does not erase a model list
// read within codexModelsKeep; the list still expires at seven days.
func TestCodexOAuthModelsSurviveAFailedRead(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(30*24*time.Hour)))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(loadAccount(cache).ReportedModels, ","); got != "native-a,native-b,native-c" {
		t.Fatalf("models = %q", got)
	}
	broken := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(broken, []byte("#!/bin/sh\nexit 3\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(7*time.Hour))
	srv.status = 200
	if err := RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(8*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s.Status != "ok" || strings.Join(s.ReportedModels, ",") != "native-a,native-b,native-c" {
		t.Fatalf("models lost after a failed read: %+v", s.ReportedModels)
	}
	if err := RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(codexModelsKeep+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s.Status != "ok" || len(s.ReportedModels) != 0 {
		t.Fatalf("models kept past seven days: %+v", s.ReportedModels)
	}
}

// macrev2-1493-4: a custom provider keeps to the runtime even when it declares
// requires_openai_auth (CodexBar CodexCLIBackendConfiguration: only openai/chatgpt are ChatGPT).
func TestCodexOAuthCustomProviderWithOpenAIAuthKeepsToTheRuntime(t *testing.T) {
	home, srv, bin, calls := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	config := "model_provider = \"myproxy\"\n\n[model_providers.myproxy]\nname = \"My proxy\"\nrequires_openai_auth = true\n"
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	_ = RefreshCodexAccount(context.Background(), t.TempDir(), bin, acctNow)
	if srv.count() != 0 {
		t.Fatalf("OAuth requests = %d", srv.count())
	}
	if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "account/rateLimits/read") {
		t.Fatalf("the runtime was not asked: %q", b)
	}
	for id, custom := range map[string]bool{"openai": false, "ChatGPT": false, "myproxy": true} {
		if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte("model_provider = \""+id+"\"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := codexActiveCustomProvider(home); got != custom {
			t.Fatalf("%s: custom = %v", id, got)
		}
	}
}

// macrev2-1493-6: revoking or forgetting codex.account_usage.saved_login withdraws the reading it
// produced (Forget erases it), through the normal grant and cleanup entry points; the runtime scope
// still captures a fresh reading afterwards.
func TestCodexSavedLoginRevokeAndForgetWithdrawTheReading(t *testing.T) {
	for _, forget := range []bool{false, true} {
		name := "revoke"
		if forget {
			name = "forget"
		}
		t.Run(name, func(t *testing.T) {
			home, srv, bin, calls := codexOAuthFixture(t)
			writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
			cache := t.TempDir()
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			if s := loadAccount(cache); s.Route != "oauth" || s.Admission == nil || s.Admission.Scope != consent.ScopeCodexAccountUsageSavedLogin {
				t.Fatalf("saved-sign-in reading not stamped with its scope: %+v", s.Admission)
			}
			r := Report{}
			applyAccount(&r, cache, acctNow)
			if len(r.Accounts) != 1 {
				t.Fatalf("accounts before = %d", len(r.Accounts))
			}
			s, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			request := consent.Grant{RequestID: "withdraw-" + name, ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexAccountUsageSavedLogin}}
			if forget {
				request.Deny, request.Forget = nil, []string{consent.ScopeCodexAccountUsageSavedLogin}
			}
			hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return EraseScope(Paths{Cache: cache}, scope, forget) }}
			receipt, err := consent.ApplyGrant(consent.Path(), request, hooks)
			if err != nil || len(receipt.CleanupPending) != 0 {
				t.Fatalf("withdraw: %v %+v", err, receipt)
			}
			r = Report{}
			applyAccount(&r, cache, acctNow)
			if len(r.Accounts) != 0 {
				t.Fatalf("the withdrawn reading is still shown: %+v", r.Accounts)
			}
			if CodexRuntimeAvailable(cache, consent.Capture(), acctNow) {
				t.Fatal("the withdrawn reading still counts as a live runtime reading")
			}
			if forget {
				if _, err := os.Stat(accountPath(cache)); !os.IsNotExist(err) {
					t.Fatalf("Forget left the saved-sign-in reading on disk: %v", err)
				}
			}
			// The runtime scope still reads: a fresh RPC capture is shown.
			n := srv.count()
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(10*time.Minute)); err != nil {
				t.Fatal(err)
			}
			if srv.count() != n {
				t.Fatal("saved sign-in used after it was withdrawn")
			}
			if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "account/rateLimits/read") {
				t.Fatalf("the runtime was not asked: %q", b)
			}
			r = Report{}
			applyAccount(&r, cache, acctNow.Add(10*time.Minute))
			if s := loadAccount(cache); len(r.Accounts) != 1 || s.Route != "app-server" || s.Admission.Scope != consent.ScopeCodexRuntimeUsage {
				t.Fatalf("runtime reading not shown: %d %+v", len(r.Accounts), s.Admission)
			}
		})
	}
}

// codexSignedInAs is codexSignedIn for another account: the id token's e-mail claim (the subscription
// identity) and the account id differ.
func codexSignedInAs(t *testing.T, exp time.Time, email string) map[string]any {
	t.Helper()
	auth := codexSignedIn(t, exp)
	tokens := auth["tokens"].(map[string]any)
	tokens["id_token"] = codexTestJWT(t, map[string]any{"email": email})
	tokens["account_id"] = "acct-" + email
	return auth
}

// AUD-03 (auto-audit 2026-12-07; CodexBar ManagedCodexAccountStore binds cached data to the auth
// file's providerAccountID before it is reused): after the saved sign-in switches to another account,
// the last model list, its refresh timers and the last good quota are not carried over, on a good
// read or on a failed one.
func TestCodexAccountSwitchDoesNotInheritModelsOrQuota(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedInAs(t, acctNow.Add(30*24*time.Hour), "a@example.com"))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	a := loadAccount(cache)
	if a == nil || a.Status != "ok" || len(a.ReportedModels) == 0 || len(a.Windows) == 0 {
		t.Fatalf("account A not read: %+v", a)
	}
	broken := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(broken, []byte("#!/bin/sh\nexit 3\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Account B reads well one hour later, inside the six-hour model gate; its runtime cannot list models.
	writeCodexAuth(t, home, codexSignedInAs(t, acctNow.Add(30*24*time.Hour), "b@example.com"))
	if err := RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	b := loadAccount(cache)
	if b == nil || b.Status != "ok" {
		t.Fatalf("account B not read: %+v", b)
	}
	if len(b.ReportedModels) != 0 || b.ModelsAt != nil {
		t.Fatalf("B inherited A's model list: %v", b.ReportedModels)
	}
	if b.SubscriptionRef == a.SubscriptionRef {
		t.Fatal("A and B share a subscription reference")
	}
	// Account A signs in again and reads, then account C's usage request fails: C shows nothing of A's.
	writeCodexAuth(t, home, codexSignedInAs(t, acctNow.Add(30*24*time.Hour), "a@example.com"))
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s.Status != "ok" || len(s.ReportedModels) == 0 {
		t.Fatalf("A not read again: %+v", s)
	}
	writeCodexAuth(t, home, codexSignedInAs(t, acctNow.Add(30*24*time.Hour), "c@example.com"))
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(3*time.Hour))
	c := loadAccount(cache)
	if c == nil || c.Status == "ok" {
		t.Fatalf("account C should have failed: %+v", c)
	}
	if c.Good != nil || len(c.ReportedModels) != 0 || c.ModelsAt != nil {
		t.Fatalf("C kept A's quota or models: good=%v models=%v", c.Good != nil, c.ReportedModels)
	}
	// The same account failing still keeps its own last good reading.
	srv.status = 200
	writeCodexAuth(t, home, codexSignedInAs(t, acctNow.Add(30*24*time.Hour), "c@example.com"))
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(4*time.Hour)); err != nil {
		t.Fatal(err)
	}
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(5*time.Hour))
	if s := loadAccount(cache); s.Status == "ok" || s.Good == nil || len(s.Good.Windows) == 0 {
		t.Fatalf("the same account lost its last good reading: %+v", s)
	}
}

// codexSignedInAsAccount is codexSignedInAs with its own provider account id (the e-mail may be shared).
func codexSignedInAsAccount(t *testing.T, exp time.Time, email, account string) map[string]any {
	t.Helper()
	auth := codexSignedInAs(t, exp, email)
	auth["tokens"].(map[string]any)["account_id"] = account
	return auth
}

// macrevb-1587-1: with the saved-sign-in scope refused (or never allowed) and the runtime allowed, a refresh
// reads the runtime only: ModelPlan does not open auth.json for an account binding and derives no reference.
func TestCodexRefusedSavedLoginMakesNoBindingRead(t *testing.T) {
	home, _, bin, _ := codexOAuthFixtureWithout(t, true)
	st, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	deny := consent.Grant{RequestID: "deny-saved-login", ExpectStoreEpoch: st.StoreEpoch, ExpectGeneration: st.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexAccountUsageSavedLogin}}
	if _, err := consent.ApplyGrant(consent.Path(), deny, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
	}}); err != nil {
		t.Fatal(err)
	}
	writeCodexAuth(t, home, codexSignedInAsAccount(t, acctNow.Add(30*24*time.Hour), "denied@example.com", "acct-denied"))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s == nil || s.Status != "ok" || s.Route != "app-server" || s.AccountBinding != "" {
		t.Fatalf("runtime reading: status=%v route=%q binding=%q", s != nil && s.Status == "ok", func() string {
			if s == nil {
				return ""
			}
			return s.Route
		}(), func() string {
			if s == nil {
				return ""
			}
			return s.AccountBinding
		}())
	}
	if lookupSubscription(cache, "codex-account", "denied@example.com") != "" ||
		lookupSubscription(cache, "codex-account-id", "denied@example.com\x00acct-denied") != "" {
		t.Fatal("a reference was derived from the refused saved sign-in")
	}
	// Granted, read, then forgotten (revoked): the same holds afterwards.
	codexGrant(t, consent.ScopeCodexAccountUsageSavedLogin)
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s.Route != "oauth" || s.AccountBinding == "" {
		t.Fatalf("saved login not read once allowed: %+v", s)
	}
}

// macrevb-1587-2: two provider accounts that share an e-mail are two accounts; models and last good quota
// are not carried between them, and the same account keeps its own.
func TestCodexSameEmailOtherAccountDoesNotInherit(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	exp := acctNow.Add(30 * 24 * time.Hour)
	writeCodexAuth(t, home, codexSignedInAsAccount(t, exp, "same@example.com", "acct-1"))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	a := loadAccount(cache)
	if len(a.ReportedModels) == 0 || a.AccountBinding == "" {
		t.Fatalf("account 1: %+v", a)
	}
	broken := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(broken, []byte("#!/bin/sh\nexit 3\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeCodexAuth(t, home, codexSignedInAsAccount(t, exp, "same@example.com", "acct-2"))
	if err := RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	b := loadAccount(cache)
	if b.Status != "ok" || len(b.ReportedModels) != 0 || b.ModelsAt != nil || b.AccountBinding == a.AccountBinding {
		t.Fatalf("account 2 inherited: models=%v binding same=%v", b.ReportedModels, b.AccountBinding == a.AccountBinding)
	}
	writeCodexAuth(t, home, codexSignedInAsAccount(t, exp, "same@example.com", "acct-1"))
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(3*time.Hour))
	srv.status = 200
	writeCodexAuth(t, home, codexSignedInAsAccount(t, exp, "same@example.com", "acct-1"))
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(4*time.Hour)); err != nil {
		t.Fatal(err)
	}
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(5*time.Hour))
	if s := loadAccount(cache); s.Status == "ok" || s.Good == nil || len(s.Good.Windows) == 0 {
		t.Fatalf("the same account lost its last good reading: %+v", s)
	}
	srv.status = 200
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(6*time.Hour)); err != nil {
		t.Fatal(err)
	}
	writeCodexAuth(t, home, codexSignedInAsAccount(t, exp, "same@example.com", "acct-2"))
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, broken, acctNow.Add(7*time.Hour))
	if s := loadAccount(cache); s.Status == "ok" || s.Good != nil {
		t.Fatalf("a failed read of another account with the same e-mail kept the old quota: %+v", s.Good)
	}
}

// macrevb-1587-4: the sign-in changes while a refresh is in flight and its request then fails: the earlier
// account's quota and models are not published under the new sign-in. A same-account failure keeps its own.
func TestCodexSignInSwitchedMidRefreshCarriesNothing(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	exp := acctNow.Add(30 * 24 * time.Hour)
	writeCodexAuth(t, home, codexSignedInAs(t, exp, "a@example.com"))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	srv.status = 500
	srv.onUsage = func() { writeCodexAuth(t, home, codexSignedInAs(t, exp, "b@example.com")) }
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Hour))
	srv.onUsage = nil
	s := loadAccount(cache)
	if s == nil || s.Status == "ok" || s.Good != nil || len(s.ReportedModels) != 0 {
		t.Fatalf("the earlier account's data followed the switch: %+v", s)
	}
	// Control: the same account failing mid-flight keeps its own last good reading.
	srv.status = 200
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	srv.status = 500
	_ = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(3*time.Hour))
	if s := loadAccount(cache); s.Status == "ok" || s.Good == nil || len(s.Good.Windows) == 0 {
		t.Fatalf("same account lost its reading: %+v", s)
	}
}
