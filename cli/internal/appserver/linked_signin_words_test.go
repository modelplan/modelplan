// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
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

// #3081: a sign-in or settings file that is refused because it is reached through a link says so, before and after
// the refresh that refuses it. A key that is really missing keeps its own sentence.
func TestLinkedSignInFileSaysSoNotKeyMissing(t *testing.T) {
	linked := rows.Reason{Code: rows.CodeFileLinked, Class: rows.ClassUserMustAct, Text: rows.Text{EN: "No permission to read", ZH: "没有读取权限"}}
	link := rows.Text{EN: "The sign-in file is behind a link; not read, for safety", ZH: "登录文件的位置是链接，出于安全没有读取"}
	missing := rows.Reason{Code: rows.CodeKeyMissing, Class: rows.ClassNotApplicable, Text: rows.Text{EN: "No GLM key found on this Mac", ZH: "本机没有找到 GLM 密钥"}}
	const config = `{"schemaVersion":1,"config":{}}`
	login := []string{"setting.json", "config.json", "credentials.json"}
	for _, c := range []struct {
		name        string
		files       []string // under the home folder
		link        string   // the file or folder under the home folder that is a link; "home" links the home folder itself
		claude      bool     // GLM's chosen source is Claude Code's settings file
		savedLogin  bool     // ZCode's sign-in is allowed with its Keychain choice
		want        rows.Reason
		wantInitial rows.Code // before the first refresh; "" means want
	}{
		{name: "no file at all", want: missing},
		{name: "provider file without a link and without a key", files: []string{".zcode/v2/other.json"}, want: rows.Reason{Code: rows.CodeUnsupportedLogin, Class: rows.ClassNotApplicable, Text: rows.Text{EN: "Can't read the ZCode sign-in automatically", ZH: "无法自动读取 ZCode 登录"}}},
		{name: "provider file", files: []string{".zcode/v2/provider_config.json"}, link: ".zcode/v2/provider_config.json", want: linked},
		{name: "ZCode folder", files: []string{".zcode/v2/provider_config.json"}, link: ".zcode", want: linked},
		{name: "ZCode version folder", files: []string{".zcode/v2/provider_config.json"}, link: ".zcode/v2", want: linked, wantInitial: rows.CodeNotReadYet},
		{name: "home folder", files: []string{".zcode/v2/provider_config.json"}, link: "home", want: linked, wantInitial: rows.CodeNotReadYet},
		{name: "sign-in folder", files: []string{".zcode/v2/" + login[0], ".zcode/v2/" + login[1], ".zcode/v2/" + login[2]}, link: ".zcode/v2", savedLogin: true, want: linked},
		{name: "one sign-in file", files: []string{".zcode/v2/" + login[0], ".zcode/v2/" + login[1], ".zcode/v2/" + login[2]}, link: ".zcode/v2/credentials.json", savedLogin: true, want: linked},
		{name: "Claude Code settings file", files: []string{".claude/settings.json"}, link: ".claude/settings.json", claude: true, want: linked, wantInitial: rows.CodeNotReadYet},
		{name: "Claude Code folder", files: []string{".claude/settings.json"}, link: ".claude", claude: true, want: linked},
	} {
		t.Run(c.name, func(t *testing.T) {
			testenv.IsolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("Z_AI_API_KEY", "")
			t.Setenv("CLAUDE_CONFIG_DIR", "")
			// A temporary folder can itself be reached through a link (macOS); only the case's own link counts.
			home, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("HOME", home)
			t.Setenv("USERPROFILE", home)
			for _, name := range c.files {
				path := filepath.Join(home, name)
				if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(config), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if c.link != "" {
				at := filepath.Join(home, c.link)
				if c.link == "home" {
					at = home
				}
				moved := at + "-moved"
				if err := os.Rename(at, moved); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(moved, at); err != nil {
					t.Skip("this system makes no symbolic links")
				}
			}
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}
			cache := t.TempDir()
			paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
			b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
				return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "zai", Preferred: "native", ReaderID: "native:zai"}, Detected: true}}}
			}, Paths: paths, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
			if err != nil {
				t.Fatal(err)
			}
			allow := []string{consent.ScopeZaiLocalHistory, consent.ScopeZaiAccountUsageAPIKey}
			var keychain map[string]wire.KeychainChoice
			if c.savedLogin {
				allow = append(allow, consent.ScopeZaiAccountUsageSavedLogin)
				keychain = map[string]wire.KeychainChoice{consent.ScopeZaiAccountUsageSavedLogin: wire.KeychainAllow}
			}
			state := consent.Capture().State()
			if _, err := b.Grant(context.Background(), wire.ConsentGrantParams{RequestID: "linked-3081", ExpectStoreEpoch: state.StoreEpoch,
				ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: allow, Keychain: keychain}); err != nil {
				t.Fatal(err)
			}
			if c.claude {
				if err := consent.Change(consent.Path(), func(s *consent.State) error {
					record := s.Tools["zai"]
					record.Profiles, record.KeyEnv = []string{"claude-code"}, ""
					s.Tools["zai"] = record
					return nil
				}); err != nil {
					t.Fatal(err)
				}
			}
			reason := func() rows.Reason {
				t.Helper()
				view, err := b.Get(context.Background())
				if err != nil {
					t.Fatal(err)
				}
				for _, row := range view.Projection.Rows {
					if row.ID == "zai" {
						if row.Reason.Code == rows.CodeFileLinked && (row.NextStep == nil || row.NextStep.Text != link) {
							t.Errorf("a refused link does not say so: %+v", row.NextStep)
						}
						return row.Reason
					}
				}
				t.Fatal("no GLM row")
				return rows.Reason{}
			}
			initial := c.wantInitial
			if initial == "" {
				initial = c.want.Code
			}
			if got := reason(); got.Code != initial {
				t.Fatalf("before the refresh: row reason %q, want %q", got.Code, initial)
			}
			// "no native provider is on" is the answer when discovery left every source out.
			_ = quota.RefreshNative(context.Background(), paths(consent.Capture()), time.Now())
			if got := reason(); got != c.want {
				t.Fatalf("after the refresh: row reason %+v, want %+v", got, c.want)
			}
		})
	}
}
