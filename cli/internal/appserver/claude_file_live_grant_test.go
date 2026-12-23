// SPDX-License-Identifier: MIT
package appserver

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// claudeFileInspection is a scheduler with a captured Keychain grant and an expired login file.
func claudeFileInspection(t *testing.T, reader string, now func() time.Time) (*RefreshScheduler, quota.Paths, string) {
	t.Helper()
	_, paths, _ := refreshFixture(t, consent.ScopeClaudeAccountUsageSavedLogin)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	for _, name := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"} {
		t.Setenv(name, "")
	}
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "claude", true, reader, quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	writeClaudeFileLogin(t, time.Now().Add(-time.Hour))
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	p := paths(consent.Capture())
	if g, ok := p.ReaderAccessGrant("claude"); !ok || !g.Keychain || g.StillValid == nil || !g.StillValid() {
		t.Fatal("the fixture has no live Keychain grant")
	}
	s := &RefreshScheduler{config: RefreshConfig{Now: now, CredentialRequest: func(CredentialNeed) (string, error) { return "", nil }}}
	return s, p, filepath.Join(home, ".claude", ".credentials.json")
}

// #2891: the plan is checked with a captured grant. A Keychain or saved-login permission withdrawn
// after it, before the credentials file is inspected or between its Stat and its open, ends the
// inspection: neither the file's absence nor its expiry may lead to an app operation.
func TestClaudeFileInspectionAsksTheLiveGrant(t *testing.T) {
	for _, reader := range []string{"native:claude", "native:claude-code"} { // the second is the legacy id
		for _, test := range []struct {
			name     string
			missing  bool
			withdraw string // the denied class; "" keeps the permission
			opening  bool   // withdraw after the Stat, not before the inspection
			want     bool
		}{
			{name: "missing file, permission stands", missing: true, want: true},
			{name: "expired file, permission stands", want: true},
			{name: "missing file, keychain withdrawn", missing: true, withdraw: "keychain"},
			{name: "missing file, saved login withdrawn", missing: true, withdraw: consent.Credential},
			{name: "expired file, keychain withdrawn", withdraw: "keychain"},
			{name: "expired file, saved login withdrawn", withdraw: consent.Credential},
			{name: "expired file, keychain withdrawn before the open", withdraw: "keychain", opening: true},
		} {
			t.Run(reader+"/"+test.name, func(t *testing.T) {
				withdrawn := false
				withdraw := func() {
					if test.withdraw == "" || withdrawn {
						return
					}
					withdrawn = true
					if err := consent.Deny(consent.Path(), "claude", test.withdraw); err != nil {
						t.Fatal(err)
					}
				}
				// The scheduler reads its clock between the file's Stat and its open.
				s, p, file := claudeFileInspection(t, reader, func() time.Time {
					if test.opening {
						withdraw()
					}
					return time.Now()
				})
				if test.missing {
					if err := os.Remove(file); err != nil {
						t.Fatal(err)
					}
				}
				if !test.opening {
					withdraw()
				}
				if got := s.needsCredential(p, consent.ScopeClaudeAccountUsageSavedLogin); got != test.want {
					t.Fatalf("the file led to an app operation = %t, want %t", got, test.want)
				}
				if withdrawn != (test.withdraw != "") {
					t.Fatal("the permission was not withdrawn in the window")
				}
			})
		}
	}
}

// The live grant is asked before the file's Stat, not after it: a file that goes away during the
// question is seen as missing.
func TestClaudeFileInspectionAsksBeforeTheStat(t *testing.T) {
	s, p, file := claudeFileInspection(t, "native:claude", time.Now)
	g, _ := p.ReaderAccessGrant("claude")
	live, asked := g.StillValid, 0
	g.StillValid = func() bool {
		if asked++; asked == 1 {
			if err := os.Remove(file); err != nil {
				t.Fatal(err)
			}
		}
		return live()
	}
	p.ReaderAccess.Grants["claude"] = g
	if !s.needsCredential(p, consent.ScopeClaudeAccountUsageSavedLogin) || asked != 1 {
		t.Fatalf("the file was inspected before the live grant was asked (asked %d times)", asked)
	}
}
