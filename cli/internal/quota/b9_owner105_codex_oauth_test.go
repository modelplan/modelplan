// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/base64"
	"encoding/json"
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
	mu       sync.Mutex
	requests []*http.Request
	status   int
	body     []byte
}

func (s *codexOAuthServer) count() int { s.mu.Lock(); defer s.mu.Unlock(); return len(s.requests) }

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
	srv = &codexOAuthServer{status: 200, body: body}
	hs := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		srv.mu.Lock()
		srv.requests = append(srv.requests, r.Clone(context.Background()))
		status, b := srv.status, srv.body
		srv.mu.Unlock()
		w.WriteHeader(status)
		_, _ = w.Write(b)
	}))
	old := nativeClient
	nativeClient = readerFixtureClient(t, hs, "chatgpt.com")
	t.Cleanup(func() { hs.Close(); nativeClient = old })
	bin, calls = fakeCodex(t, acctResponse)
	return home, srv, bin, calls
}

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
	banned := []string{codexTokenCanary, "refresh-", "acct-canary-id", "user-canary-id", "acct-from-jwt", "example.com"}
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
	if srv.count() != 1 {
		t.Fatalf("usage requests = %d", srv.count())
	}
	r := srv.requests[0]
	if r.Method != http.MethodGet || r.URL.Path != "/backend-api/wham/usage" || r.URL.RawQuery != "" {
		t.Fatalf("request = %s %s", r.Method, r.URL)
	}
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") || !strings.HasSuffix(r.Header.Get("Authorization"), codexTokenCanary) ||
		r.Header.Get("ChatGPT-Account-Id") != "acct-canary-id" || r.Header.Get("Accept") != "application/json" || r.Header.Get("User-Agent") != "modelplan" {
		t.Fatalf("headers = %v", r.Header)
	}
	if b, _ := os.ReadFile(calls); len(b) != 0 {
		t.Fatalf("the runtime started: %s", b)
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
	if len(s.SubscriptionRef) != 16 {
		t.Fatalf("subscription = %q", s.SubscriptionRef)
	}
	codexNoTokenLeak(t, cache, err)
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
	if got := srv.requests[0].Header.Get("ChatGPT-Account-Id"); got != "acct-from-jwt" {
		t.Fatalf("account header = %q", got)
	}
	tokens := auth["tokens"].(map[string]any)
	tokens["access_token"] = codexTestJWT(t, map[string]any{"exp": acctNow.Add(240 * time.Hour).Unix()})
	writeCodexAuth(t, home, auth)
	if err := RefreshCodexAccount(context.Background(), t.TempDir(), bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if _, present := srv.requests[1].Header["Chatgpt-Account-Id"]; present {
		t.Fatalf("empty account header sent: %v", srv.requests[1].Header)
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
