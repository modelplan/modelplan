// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// b8-owner-36/37/38 (build 8, a second Mac, ZCode signed in by QR scan, no GLM key): the row must name
// the sign-in's own next step (consent, then the Keychain choice) at every step, never "No GLM key
// found", which offered the key form instead of the saved-login permission. ZCode present without a
// complete sign-in layout says it cannot be read (with the pasted-key route), not "key missing".
func TestB8Owner37ZCodeScanLoginRowNeverSaysKeyMissing(t *testing.T) {
	login := []string{"setting.json", "config.json", "credentials.json"}
	type step struct {
		name     string
		allow    []string
		keychain map[string]wire.KeychainChoice
		want     rows.Code
	}
	firstRunDone := []string{consent.ScopeZaiLocalHistory, consent.ScopeZaiAccountUsageAPIKey, consent.ScopeZaiAccountUsageSavedLogin}
	cases := []struct {
		name  string
		files []string
		steps []step
	}{
		{"complete QR sign-in", login, []step{
			{name: "fresh", want: rows.CodeConsentRequired},
			// The build-8 Done grant: the opt-in allowed without its Keychain choice.
			{name: "Done without the Keychain choice", allow: firstRunDone, want: rows.CodeKeychainUnset},
			// The Settings row's one click (allowKeychain(tool: "zai")) and the fixed Done send this.
			{name: "saved login with its Keychain choice", allow: []string{consent.ScopeZaiAccountUsageSavedLogin},
				keychain: map[string]wire.KeychainChoice{consent.ScopeZaiAccountUsageSavedLogin: wire.KeychainAllow}, want: rows.CodeNotReadYet},
		}},
		{"ZCode without a readable sign-in layout", login[:1], []step{
			{name: "fresh", want: rows.CodeUnsupportedLogin},
			{name: "Done", allow: []string{consent.ScopeZaiLocalHistory, consent.ScopeZaiAccountUsageAPIKey}, want: rows.CodeUnsupportedLogin},
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			testenv.IsolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("Z_AI_API_KEY", "")
			home, _ := os.UserHomeDir()
			dir := filepath.Join(home, ".zcode", "v2")
			if err := os.MkdirAll(dir, 0o700); err != nil {
				t.Fatal(err)
			}
			for _, name := range c.files {
				if err := os.WriteFile(filepath.Join(dir, name), []byte("{}"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}
			cache := t.TempDir()
			b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
				return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "zai", Preferred: "native", ReaderID: "native:zai"}, Detected: true}}}
			}, Paths: func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) },
				Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
			if err != nil {
				t.Fatal(err)
			}
			for i, s := range c.steps {
				if len(s.allow) > 0 {
					state := consent.Capture().State()
					if _, err := b.Grant(context.Background(), wire.ConsentGrantParams{RequestID: "b8-owner-37-" + string(rune('a'+i)), ExpectStoreEpoch: state.StoreEpoch,
						ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: s.allow, Keychain: s.keychain}); err != nil {
						t.Fatalf("%s: grant: %v", s.name, err)
					}
				}
				view, err := b.Get(context.Background())
				if err != nil {
					t.Fatal(err)
				}
				var row *rows.Row
				for j := range view.Projection.Rows {
					if view.Projection.Rows[j].ID == "zai" {
						row = &view.Projection.Rows[j]
					}
				}
				if row == nil {
					t.Fatalf("%s: no ZCode row", s.name)
				}
				if row.Reason.Code == rows.CodeKeyMissing || row.Reason.Code != s.want {
					t.Fatalf("%s: row reason %q, want %q", s.name, row.Reason.Code, s.want)
				}
			}
		})
	}
}

// macrevb-1390-1: an upgrade keeps a GLM grant that recorded the default environment-key name while the variable was
// unset (code before b8-owner-38). Once QR sign-in is complete and allowed with its Keychain choice, the saved-login
// route is selected and the row leaves key_missing. A working key still takes precedence.
func TestB8Owner38LegacyUnsetKeyDescriptorYieldsToTheSignIn(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	home, _ := os.UserHomeDir()
	dir := filepath.Join(home, ".zcode", "v2")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "setting.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
		return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "zai", Preferred: "native", ReaderID: "native:zai"}, Detected: true}}}
	}, Paths: paths, ManualKeyPresent: func(provider string) bool { return quota.ManualKeyPresent(cache, provider) },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	grant := func(id string, allow []string, keychain map[string]wire.KeychainChoice) {
		t.Helper()
		state := consent.Capture().State()
		if _, err := b.Grant(context.Background(), wire.ConsentGrantParams{RequestID: id, ExpectStoreEpoch: state.StoreEpoch,
			ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: allow, Keychain: keychain}); err != nil {
			t.Fatalf("%s: grant: %v", id, err)
		}
	}
	reason := func(step string) rows.Code {
		t.Helper()
		view, err := b.Get(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range view.Projection.Rows {
			if row.ID == "zai" {
				return row.Reason.Code
			}
		}
		t.Fatalf("%s: no ZCode row", step)
		return ""
	}
	// Seed the consent the old code wrote: the GLM grant recorded Z_AI_API_KEY as the chosen source.
	t.Setenv("Z_AI_API_KEY", "fake-legacy-key-0001")
	grant("legacy", []string{consent.ScopeZaiLocalHistory, consent.ScopeZaiAccountUsageAPIKey}, nil)
	if got := consent.Capture().State().Tools["zai"].KeyEnv; got != "Z_AI_API_KEY" {
		t.Fatalf("seed: the legacy descriptor was not recorded: %q", got)
	}
	t.Setenv("Z_AI_API_KEY", "")
	// ZCode then completes its QR sign-in.
	for _, name := range []string{"config.json", "credentials.json"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if got := reason("signed in"); got != rows.CodeConsentRequired {
		t.Fatalf("signed in: row reason %q, want %q", got, rows.CodeConsentRequired)
	}
	grant("allow-login", []string{consent.ScopeZaiAccountUsageSavedLogin}, map[string]wire.KeychainChoice{consent.ScopeZaiAccountUsageSavedLogin: wire.KeychainAllow})
	if got := reason("allowed"); got != rows.CodeNotReadYet {
		t.Fatalf("allowed: row reason %q, want %q", got, rows.CodeNotReadYet)
	}
	g, ok := paths(consent.Capture()).ReaderAccess.Grants["zai"]
	if !ok || g.ConfigSource == nil || g.ConfigSource.Tool == "zcode" || g.ConfigSource.SettingsPath != quota.ZCodeLoginDir(home) {
		t.Fatalf("the saved-login route was not selected: %+v", g.ConfigSource)
	}
	// A working explicit key still wins.
	t.Setenv("Z_AI_API_KEY", "fake-working-key-0002")
	if g, ok := paths(consent.Capture()).ReaderAccess.Grants["zai"]; ok && g.ConfigSource != nil && g.ConfigSource.SettingsPath == quota.ZCodeLoginDir(home) {
		t.Fatal("a set environment key must take precedence over the sign-in")
	}
	if got := reason("key set"); got == rows.CodeKeyMissing {
		t.Fatalf("key set: row reason %q", got)
	}
}

// AUD-04 (CR-1866-ckpt2): two attempts of the provider-file route, the second interrupted before the collector's own
// checkpoint, say nothing about the sign-in selected after them: the row waits for its first reading, it did not time out.
func TestZCodeSignInRowIgnoresAttemptsOfAnotherRoute(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("Z_AI_API_KEY", "")
	home, _ := os.UserHomeDir()
	put := func(path, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"setting.json", "config.json", "credentials.json"} {
		put(filepath.Join(home, ".zcode", "v2", name), "{}")
	}
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache, now := t.TempDir(), time.Now().UTC()
	writeAttempt := func(name, routeField, route, nextField string, at time.Time) {
		t.Helper()
		body, err := json.Marshal(map[string]any{
			"schemaVersion": 1, "attemptAt": at, routeField: route, nextField: at.Add(5 * time.Minute),
		})
		if err != nil {
			t.Fatal(err)
		}
		put(filepath.Join(cache, "observed", name), string(body))
	}
	reserve := func(route string, at time.Time) {
		t.Helper()
		writeAttempt("reader-attempts/zai.json", "route", route, "nextAttemptAt", at)
	}
	writeAttempt("zai-config-v1.json", "attemptRoute", "provider-file", "nextAt", now.Add(-11*time.Minute))
	reserve("provider-file", now.Add(-time.Minute))
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
		return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "zai", Preferred: "native", ReaderID: "native:zai"}, Detected: true}}}
	}, Paths: func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	const login = consent.ScopeZaiAccountUsageSavedLogin
	state := consent.Capture().State()
	if _, err := b.Grant(context.Background(), wire.ConsentGrantParams{RequestID: "sign-in", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		TextVersion: consent.TextVersion, Allow: []string{login}, Keychain: map[string]wire.KeychainChoice{login: wire.KeychainAllow}}); err != nil {
		t.Fatal(err)
	}
	reason := func() rows.Code {
		t.Helper()
		view, err := b.Get(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range view.Projection.Rows {
			if row.ID == "zai" {
				return row.Reason.Code
			}
		}
		t.Fatal("no ZCode row")
		return ""
	}
	if got := reason(); got != rows.CodeNotReadYet {
		t.Fatalf("after attempts of the provider file: %q, want %q", got, rows.CodeNotReadYet)
	}
	reserve("saved-login", now.Add(-10*time.Second))
	if got := reason(); got != rows.CodeTimeout {
		t.Fatalf("after its own interrupted attempt: %q, want %q", got, rows.CodeTimeout)
	}
}
