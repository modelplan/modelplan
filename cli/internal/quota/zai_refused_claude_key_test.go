// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// #2986, Done-when line 1: a chosen Claude Code settings key that answers 401 or 403 does not stand in the way of an
// allowed scan login.
const refusedClaudeKey = "claude-settings-key-canary"

// claudeSource writes Claude Code's settings with a GLM Coding Plan key and records it as the chosen source, as
// `modelplan connect zai --profile claude-code` does: the consent record, and with connected also its connections entry.
func (r *refusedKeyRig) claudeSource(connected bool) string {
	r.t.Helper()
	r.t.Setenv("CLAUDE_CONFIG_DIR", "")
	refusedKeyPercent[refusedClaudeKey] = 50
	path := filepath.Join(r.home, ".claude", "settings.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		r.t.Fatal(err)
	}
	body := `{"env":{"ANTHROPIC_BASE_URL":"https://api.z.ai/api/anthropic","ANTHROPIC_AUTH_TOKEN":"` + refusedClaudeKey + `"}}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		r.t.Fatal(err)
	}
	r.grantClaude()
	if connected {
		if err := SetConnection(r.paths().ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true}); err != nil {
			r.t.Fatal(err)
		}
	}
	return path
}

func (r *refusedKeyRig) grantClaude() {
	r.t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		r.t.Fatal(err)
	}
	_, err = consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "r2986-claude-" + time.Now().Format("150405.000000000"), ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeZaiAccountUsageAPIKey}},
		consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:zai", Backend: "native", Profiles: []string{toolid.ClaudeCodeSource}}, nil
		}})
	if err != nil {
		r.t.Fatal(err)
	}
	state, err := consent.Load(consent.Path())
	if err != nil || len(state.Tools["zai"].Profiles) != 1 {
		r.t.Fatalf("the Claude Code source is not on record: %+v, %v", state.Tools["zai"], err)
	}
}

// noKeyInOutput: neither the report nor the kept verdict holds a key or a path.
func (r *refusedKeyRig) noKeyInOutput() {
	r.t.Helper()
	report, err := json.Marshal(ReadPermitted(r.paths(), r.now.Add(time.Second)))
	if err != nil {
		r.t.Fatal(err)
	}
	verdict, err := os.ReadFile(zaiRefusedKeysPath(r.cache))
	if err != nil {
		r.t.Fatal(err)
	}
	for _, out := range [][]byte{report, verdict} {
		for _, secret := range []string{refusedClaudeKey, zcodeAccountCanary, r.home} {
			if bytes.Contains(out, []byte(secret)) {
				r.t.Fatal("a key or a path reached the output")
			}
		}
	}
}

func TestRefusedClaudeSettingsKeyGivesWayToTheAllowedScanLogin(t *testing.T) {
	for name, c := range map[string]struct {
		status                               int
		connected, providerFile, environment bool
	}{
		"401":                              {status: 401},
		"403":                              {status: 403},
		"401 connected":                    {status: 401, connected: true},
		"401 beside ZCode's provider file": {status: 401, connected: true, providerFile: true},
		"403 beside ZCode's provider file": {status: 403, providerFile: true},
		"401 beside an environment key":    {status: 401, connected: true, environment: true},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRefusedKeyRig(t)
			if c.environment { // not the chosen source: it is never sent
				t.Setenv("Z_AI_API_KEY", refusedEnvKey)
			}
			r.login(refusedKeyScanLogin)
			if c.providerFile {
				writeZCodeProviders(t, r.home, zcodeTemplateProvider)
			}
			grantZCodeKeychain(t, "allow")
			settings := r.claudeSource(c.connected)
			if got := r.route(); got != routeZaiClaudeSettings {
				t.Fatalf("before the refusal the chosen source is read, got %s", got)
			}
			r.status[refusedClaudeKey] = c.status
			if got := r.read(); got != refusedClaudeKey {
				t.Fatalf("first read sent %q", got)
			}
			refusedAt := r.now
			if got := r.route(); got != routeZCodeSignIn {
				t.Fatalf("next route %s (%s), want the allowed scan login", got, r.paths().ZCodeLoginRoute)
			}
			if got := r.read(); got != zcodeAccountCanary {
				t.Fatalf("second read sent %q", got)
			}
			if waited := r.now.Sub(refusedAt); waited != zcodeGenerationRetryFloor {
				t.Fatalf("the scan login was read after %v, want %v", waited, zcodeGenerationRetryFloor)
			}
			account := r.wantPercent("after the takeover", 40)
			if account.Subscription == nil || ZCodeSubscription(r.cache, consent.Capture(), r.now.Add(time.Second)) != account.Subscription.Ref {
				t.Fatalf("local ZCode work is not bound to the sign-in that is read: %+v", account.Subscription)
			}
			lcRestart()
			for i := 0; i < 3; i++ {
				if got := r.read(); got != zcodeAccountCanary {
					t.Fatalf("later read %d sent %q", i, got)
				}
			}
			r.noKeyInOutput()
			// A rewritten settings file is another revision: its key is asked again.
			later := time.Now().Add(2 * time.Second)
			if err := os.Chtimes(settings, later, later); err != nil {
				t.Fatal(err)
			}
			if got := r.route(); got != routeZaiClaudeSettings {
				t.Fatalf("after the rewrite the route is %s", got)
			}
			r.status[refusedClaudeKey] = 0
			if got := r.read(); got != refusedClaudeKey {
				t.Fatalf("after the rewrite the read sent %q", got)
			}
			r.wantPercent("the corrected key", 50)
		})
	}
}

// A scan login that was never allowed, or whose permission was taken back, stays unread: the refused key stays the
// source and reports its refusal.
func TestRefusedClaudeSettingsKeyLeavesAnUnallowedLoginUnread(t *testing.T) {
	for _, choice := range []string{"never asked", "keychain denied", "scope denied", "revoked"} {
		t.Run(choice, func(t *testing.T) {
			r := newRefusedKeyRig(t)
			r.login(refusedKeyScanLogin)
			switch choice {
			case "keychain denied":
				grantZCodeKeychain(t, "deny")
			case "scope denied":
				refusedKeyDeny(t, consent.ScopeZaiAccountUsageSavedLogin)
			case "revoked":
				grantZCodeKeychain(t, "allow")
			}
			r.claudeSource(true)
			r.status[refusedClaudeKey] = 401
			if got := r.read(); got != refusedClaudeKey {
				t.Fatalf("first read sent %q", got)
			}
			if choice == "revoked" {
				if got := r.read(); got != zcodeAccountCanary {
					t.Fatalf("while allowed the sign-in is read, sent %q", got)
				}
				refusedKeyDeny(t, consent.ScopeZaiAccountUsageSavedLogin)
				if _, a := r.source(); a != nil {
					t.Fatalf("the withdrawn sign-in's reading is still shown: %+v", a)
				}
			}
			opened := r.loginRead
			for i := 0; i < 2; i++ {
				if got := r.route(); got != routeZaiClaudeSettings {
					t.Fatalf("route %s", got)
				}
				// A refused configured key is held until its file changes; nothing else is ever sent.
				if got := r.read(); got != "" && got != refusedClaudeKey {
					t.Fatalf("read %d sent %q", i, got)
				}
			}
			if s, a := r.source(); s.Status != "unavailable" || a != nil || s.ErrorCode != "http_401" {
				t.Fatalf("source %+v, account %+v", s, a)
			}
			// The one row every surface draws carries the refusal itself, as for any key found on this Mac.
			row := replayRow(t, ReadPermitted(r.paths(), r.now.Add(time.Second)), "zai", r.now.Add(time.Second))
			if row == nil || string(row.Reason.Code) != "http_401" {
				t.Fatalf("row %+v", row)
			}
			if r.loginRead != opened {
				t.Fatal("a sign-in file was opened without its consent")
			}
		})
	}
}

// Only 401 and 403 pass over the key; a transient failure never does.
func TestOnlyARefusalPassesOverTheClaudeSettingsKey(t *testing.T) {
	r := newRefusedKeyRig(t)
	r.login(refusedKeyScanLogin)
	grantZCodeKeychain(t, "allow")
	r.claudeSource(true)
	for _, code := range []int{429, 503} {
		r.status[refusedClaudeKey] = code
		if got := r.read(); got != refusedClaudeKey {
			t.Fatalf("%d: sent %q", code, got)
		}
		if got := r.route(); got != routeZaiClaudeSettings {
			t.Fatalf("%d moved the route to %s", code, got)
		}
	}
	if r.loginRead != 0 {
		t.Fatal("a sign-in file was opened while the chosen key was not refused")
	}
}

// A connections entry that names another GLM source still wins over the sign-in, refused key or not.
func TestRefusedClaudeSettingsKeyKeepsAnotherConfiguredSource(t *testing.T) {
	for name, source := range map[string]QuotaSource{
		"an environment variable": {Provider: "zai", Backend: BackendNative, Enabled: true, KeyEnv: "OTHER_GLM_KEY"},
		"CodexBar":                {Provider: "zai", Backend: retiredHelperBackend, Enabled: true},
		"switched off":            {Provider: "zai", Backend: BackendNative},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRefusedKeyRig(t)
			r.login(refusedKeyScanLogin)
			grantZCodeKeychain(t, "allow")
			r.claudeSource(true)
			r.status[refusedClaudeKey] = 401
			r.read()
			if got := r.route(); got != routeZCodeSignIn {
				t.Fatalf("route %s", got)
			}
			if err := SetConnection(r.paths().ConnectionsFile, source); err != nil {
				t.Fatal(err)
			}
			if p := r.paths(); zcodeLoginRoute(p, "zai") || p.ZCodeLoginRoute != "configured_source" {
				t.Fatalf("the sign-in was selected over %s: %s", name, p.ZCodeLoginRoute)
			}
		})
	}
}

// The same holds for a chosen environment key beside ZCode's provider file: that file is no part of the choice, so it
// is not read and does not keep the sign-in from being read.
func TestRefusedEnvironmentKeyBesideZCodesProviderFileGivesWayToTheAllowedScanLogin(t *testing.T) {
	r := newRefusedKeyRig(t)
	t.Setenv("Z_AI_API_KEY", refusedEnvKey)
	r.login(refusedKeyScanLogin)
	writeZCodeProviders(t, r.home, zcodeTemplateProvider)
	grantZCodeKeychain(t, "allow")
	r.grantKey()
	r.status[refusedEnvKey] = 401
	if got := r.read(); got != refusedEnvKey {
		t.Fatalf("first read sent %q", got)
	}
	if got := r.read(); got != zcodeAccountCanary {
		t.Fatalf("second read sent %q", got)
	}
	r.wantPercent("scan login", 40)
}

// The entered key and the Claude Code key are both refused: without the sign-in the entered key is the route and
// reports it; with the sign-in allowed, the sign-in is read.
func TestRefusedPastedAndClaudeSettingsKeys(t *testing.T) {
	r := newRefusedKeyRig(t)
	r.login(refusedKeyScanLogin)
	r.paste()
	r.claudeSource(true)
	r.status[fakeZaiKey] = 401
	r.status[refusedClaudeKey] = 401
	for i, want := range []string{fakeZaiKey, refusedClaudeKey, fakeZaiKey, fakeZaiKey} {
		if got := r.read(); got != want {
			t.Fatalf("read %d sent %q, want %q", i, got, want)
		}
	}
	if s, _ := r.source(); s.ErrorCode != savedKeyRefusedCode || r.loginRead != 0 {
		t.Fatalf("source %+v, sign-in reads %d", s, r.loginRead)
	}
	grantZCodeKeychain(t, "allow")
	r.grantClaude()
	if got := r.route(); got != routeZCodeSignIn {
		t.Fatalf("route %s", got)
	}
	if got := r.read(); got != zcodeAccountCanary {
		t.Fatalf("sent %q", got)
	}
}
