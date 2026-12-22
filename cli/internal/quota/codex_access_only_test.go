// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// A saved ChatGPT sign-in can hold an access token and no refresh token. The fixture follows
// CodexBar 83ae7b06d Tests/CodexBarTests/CodexOAuthExpiryPipelineTests.swift ("access only profiles
// stay read only"): access_token and account_id, refresh_token missing or empty, an old
// last_refresh. CodexBar, Token Monitor and Pulse all read usage with such a token.
func codexAccessOnly(t *testing.T, exp time.Time) map[string]any {
	a := codexSignedIn(t, exp)
	delete(a["tokens"].(map[string]any), "refresh_token")
	a["last_refresh"] = "2000-01-01T00:00:00Z"
	return a
}

func TestCodexOAuthReadsAnAccessOnlySignIn(t *testing.T) {
	for name, refresh := range map[string]any{"no refresh token": nil, "empty": "", "blank": "  "} {
		t.Run(name, func(t *testing.T) {
			home, srv, bin, calls := codexOAuthFixture(t)
			auth := codexAccessOnly(t, acctNow.Add(240*time.Hour))
			if refresh != nil {
				auth["tokens"].(map[string]any)["refresh_token"] = refresh
			}
			writeCodexAuth(t, home, auth)
			before, _ := os.ReadFile(home + "/auth.json")
			cache := t.TempDir()
			err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
			if err != nil {
				t.Fatal(err)
			}
			if got := len(srv.usage()); got != 1 {
				t.Fatalf("usage requests = %d", got)
			}
			if b, _ := os.ReadFile(calls); strings.Contains(string(b), "account/rateLimits/read") {
				t.Fatalf("the runtime read the quota: %q", b)
			}
			if s := loadAccount(cache); s.Status != "ok" || s.Route != "oauth" || len(s.Windows) != 4 {
				t.Fatalf("snap = %+v", s)
			}
			if after, _ := os.ReadFile(home + "/auth.json"); string(after) != string(before) {
				t.Fatal("auth.json changed")
			}
			codexNoTokenLeak(t, cache, err)
		})
	}
}

// What an access-only sign-in does not change: a stale or refused token still goes to the runtime
// (Pulse, Token Monitor), and a file that names an API key is an API-key login whose access token
// is not sent (CodexBar apiKeyCredentials is read before tokenCredentials).
func TestCodexOAuthAccessOnlySignInHandsOver(t *testing.T) {
	for _, c := range []struct {
		name     string
		auth     func(t *testing.T) map[string]any
		status   int
		requests int
	}{
		{"expires within five minutes", func(t *testing.T) map[string]any { return codexAccessOnly(t, acctNow.Add(4*time.Minute)) }, 200, 0},
		{"no exp and an old last_refresh", func(t *testing.T) map[string]any {
			a := codexAccessOnly(t, acctNow)
			a["tokens"].(map[string]any)["access_token"] = "opaque-" + codexTokenCanary
			return a
		}, 200, 0},
		{"401", func(t *testing.T) map[string]any { return codexAccessOnly(t, acctNow.Add(240*time.Hour)) }, 401, 1},
		{"beside an API key", func(t *testing.T) map[string]any {
			a := codexAccessOnly(t, acctNow.Add(240*time.Hour))
			a["OPENAI_API_KEY"] = "sk-" + codexTokenCanary
			return a
		}, 200, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			home, srv, bin, calls := codexOAuthFixture(t)
			srv.status = c.status
			writeCodexAuth(t, home, c.auth(t))
			cache := t.TempDir()
			err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
			if err != nil {
				t.Fatal(err)
			}
			if srv.count() != c.requests {
				t.Fatalf("usage requests = %d", srv.count())
			}
			if b, _ := os.ReadFile(calls); !strings.Contains(string(b), "account/rateLimits/read") {
				t.Fatalf("the runtime was not asked: %q", b)
			}
			if s := loadAccount(cache); s.Status != "ok" || s.Route != "app-server" {
				t.Fatalf("snap = %+v", s)
			}
			codexNoTokenLeak(t, cache, err)
		})
	}
}

// With no runtime to ask, a stale access-only sign-in names the sign-in (CodexBar asks to sign in
// again), not a missing Codex.
func TestCodexOAuthStaleAccessOnlySignInWithoutRuntime(t *testing.T) {
	home, _, _, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexAccessOnly(t, acctNow.Add(-time.Hour)))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, "", acctNow); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s.Status != "error" || s.ErrorCode != "login_expired" {
		t.Fatalf("snap = %+v", s)
	}
}
