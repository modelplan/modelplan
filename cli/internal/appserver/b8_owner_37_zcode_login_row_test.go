// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"testing"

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
