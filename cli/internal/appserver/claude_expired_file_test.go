// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func writeClaudeFileLogin(t *testing.T, expires time.Time) {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"synthetic-file-token","expiresAt":%d,"scopes":["user:profile"]}}`, expires.UnixMilli())
	if err := os.WriteFile(filepath.Join(root, ".credentials.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// #2706, desktop callback: the app is asked for the Keychain login, without a prompt, only for an
// expired file and only while the Keychain permission stands.
func TestExpiredClaudeFileAsksTheAppOnlyWithPermission(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	for _, test := range []struct {
		name            string
		expired, denied bool
		want            int
	}{{"expired file", true, false, 1}, {"valid file", false, false, 0}, {"permission revoked", true, true, 0}} {
		t.Run(test.name, func(t *testing.T) {
			_, paths, _ := refreshFixture(t, scope)
			t.Setenv("CLAUDE_CONFIG_DIR", "")
			for _, name := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"} {
				t.Setenv(name, "")
			}
			now := time.Now()
			expires := now.Add(time.Hour)
			if test.expired {
				expires = now.Add(-time.Hour)
			}
			writeClaudeFileLogin(t, expires)
			if test.denied {
				if err := consent.Deny(consent.Path(), "claude", "keychain"); err != nil {
					t.Fatal(err)
				}
			}
			asked := 0
			broker := &CredentialBroker{PathsFor: paths, Request: func(_ context.Context, need CredentialNeed) (wire.CredentialResult, error) {
				asked++
				if need.Interactive {
					t.Error("a background read may not prompt")
				}
				return wire.CredentialResult{}, errors.New("synthetic")
			}}
			// The valid file's own read must not reach the network.
			transport := http.DefaultTransport
			t.Cleanup(func() { http.DefaultTransport = transport })
			http.DefaultTransport = credentialTestTransport{func(*http.Request) (*http.Response, error) { return nil, errors.New("synthetic") }}
			p := broker.Paths(consent.Capture())
			_ = quota.ExecuteScopeRefresh(context.Background(), p, scope, now)
			if asked != test.want {
				t.Fatalf("app credential operations = %d, want %d", asked, test.want)
			}
			// Repeated refreshes before the next deadline ask the app for nothing more.
			for _, wait := range []time.Duration{0, time.Second, 4 * time.Minute} {
				_ = quota.ExecuteScopeRefresh(context.Background(), broker.Paths(consent.Capture()), scope, now.Add(wait))
				_ = quota.ExecuteScopeRefresh(quota.WithManualRefresh(context.Background()), broker.Paths(consent.Capture()), scope, now.Add(wait))
			}
			if asked != test.want {
				t.Fatalf("repeated refreshes asked the app again: %d operations, want %d", asked, test.want)
			}
			s := &RefreshScheduler{config: RefreshConfig{Now: func() time.Time { return now }, CredentialRequest: func(CredentialNeed) (string, error) { return "", nil }}}
			if got := s.needsCredential(paths(consent.Capture()), scope); got != (test.want == 1) {
				t.Fatalf("scheduler asks the app = %t, want %t", got, test.want == 1)
			}
		})
	}
}
