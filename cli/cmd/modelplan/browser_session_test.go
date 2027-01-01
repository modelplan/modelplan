package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func TestRemovedBrowserSessionCannotGrantConsent(t *testing.T) {
	home := consentFixtureHome(t)
	before := tree(t, home)
	for _, args := range [][]string{
		{"connect", "windsurf", "--browser-session", "--json"},
		{"connect", "windsurf", "--backend", "codexbar"},
		{"connect", "windsurf", "--browser-session"},
	} {
		if code, _, _ := consentRun(args, "yes\n"); code != exitUsage {
			t.Fatal("removed route accepted", args)
		}
	}
	after := tree(t, home)
	if len(before) != len(after) {
		t.Fatal("preview created files")
	}
	for path, body := range before {
		if after[path] != body {
			t.Fatal("preview changed", path)
		}
	}
	s, _ := consent.Load(consent.Path())
	r := s.Tools["windsurf"]
	if r.Allowed || r.BrowserCookieCache {
		t.Fatal(s)
	}
}

func TestLegacyConnectPreviewAndConfirmationNeverRunReaders(t *testing.T) {
	home := consentFixtureHome(t)
	code, out, errOut := consentRun([]string{"connect", "cursor", "--json"}, "yes\n")
	if code != 0 {
		t.Fatal(code, errOut)
	}
	if !strings.Contains(out, `"dryRun": true`) || !strings.Contains(out, "https://cursor.com") {
		t.Fatal(out)
	}
	for _, path := range []string{consent.Path(), filepath.Join(home, ".config/modelplan/connections.json"), filepath.Join(home, "modelplan-cache")} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("JSON wrote", path)
		}
	}
	code, _, errOut = consentRun([]string{"connect", "cursor"}, "yes\n")
	if code != 0 {
		t.Fatal(code, errOut)
	}
	s, _ := consent.Load(consent.Path())
	if !s.Tools["cursor"].Allowed {
		t.Fatal(s)
	}
	if _, err := os.Stat(filepath.Join(home, "modelplan-cache")); !os.IsNotExist(err) {
		t.Fatal("connect ran cache/reader work")
	}
}

func TestConsentDestinationsFollowSelectedRegion(t *testing.T) {
	for _, v := range []struct{ tool, region, host string }{{"zai", "bigmodel-cn", "https://open.bigmodel.cn"}, {"kimi", "international", "https://api.kimi.ai"}, {"minimax", "china", "https://api.minimaxi.com"}} {
		t.Run(v.tool, func(t *testing.T) {
			consentFixtureHome(t)
			code, out, errOut := consentRun([]string{"connect", v.tool, "--region", v.region, "--json"}, "")
			if code != 0 {
				t.Fatal(code, errOut)
			}
			var p struct{ Tools []consentChoice }
			json.Unmarshal([]byte(out), &p)
			if len(p.Tools) != 1 || len(p.Tools[0].Hosts) != 1 || p.Tools[0].Hosts[0] != v.host {
				t.Fatal(out)
			}
			code, out, errOut = consentRun([]string{"connect", v.tool, "--region", v.region}, "yes\n")
			if code != 0 || !strings.Contains(out, v.host) {
				t.Fatal(code, out, errOut)
			}
		})
	}
}

func TestQwenStatusPathsRespectOffAndRevocation(t *testing.T) {
	for _, mode := range []string{"off", "revoked"} {
		t.Run(mode, func(t *testing.T) {
			home := consentFixtureHome(t)
			file := filepath.Join(home, "export.json")
			os.WriteFile(file, []byte(`{"period":"day","value":"2026-01-02","generatedAt":"2026-01-03T10:00:00Z","totals":{"outputTokens":123456},"byModel":[{"key":"private-qwen","outputTokens":123456}]}`), 0600)
			t.Setenv("MODELPLAN_QWEN_USAGE_EXPORT", file)
			if mode == "off" {
				t.Setenv("MODELPLAN_READERS", "off")
			} else {
				consent.Change(consent.Path(), func(s *consent.State) error { return consent.Set(s, "qwen", false, "", "", time.Now()) })
			}
			for _, args := range [][]string{{"connections", "--json", "--offline"}, {"desktop", "--json", "--read-only", "--offline"}} {
				code, out, errOut := consentRun(args, "")
				if code != 0 {
					t.Fatal(code, errOut)
				}
				if !strings.Contains(out, "reader-consent-or-privacy") || strings.Contains(out, "private-qwen") || strings.Contains(out, "123456") {
					t.Fatal(out)
				}
			}
		})
	}
}

func TestPurgeActualLocalSourceAliases(t *testing.T) {
	for _, id := range []string{"zai", "opencodego", "--all"} {
		t.Run(id, func(t *testing.T) {
			home := consentFixtureHome(t)
			observed := filepath.Join(home, "modelplan-cache/observed")
			os.MkdirAll(observed, 0700)
			body := []byte(`{"schemaVersion":1,"rows":[{"source":"zcode","totalTokens":10},{"source":"opencode","totalTokens":20},{"source":"unrelated","totalTokens":30}]}`)
			for _, file := range []string{"speed.json", "perf.json", "daily-long.json"} {
				os.WriteFile(filepath.Join(observed, file), body, 0600)
			}
			code, out, errOut := consentRun([]string{"disconnect", id, "--json"}, "")
			if code != 0 {
				t.Fatal(code, out, errOut)
			}
			for _, file := range []string{"speed.json", "perf.json", "daily-long.json"} {
				b, _ := os.ReadFile(filepath.Join(observed, file))
				if !bytes.Contains(b, []byte("unrelated")) {
					t.Fatal("unrelated rows removed")
				}
				if (id == "zai" || id == "--all") && bytes.Contains(b, []byte(`"zcode"`)) {
					t.Fatal(string(b))
				}
				if (id == "opencodego" || id == "--all") && bytes.Contains(b, []byte(`"opencode"`)) {
					t.Fatal(string(b))
				}
			}
		})
	}
}

func TestDetectedConfirmationRetainsAndShowsNativeRegion(t *testing.T) {
	home := consentFixtureHome(t)
	os.Mkdir(filepath.Join(home, ".zcode"), 0700)
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		if err := consent.Set(s, "zai", true, "native:zai", "native", time.Now()); err != nil {
			return err
		}
		r := s.Tools["zai"]
		r.Region = "bigmodel-cn"
		r.KeyEnv = "SYNTHETIC_CHINA_KEY"
		s.Tools["zai"] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	code, out, errOut := consentRun([]string{"connect", "--detected", "--json"}, "")
	if code != 0 {
		t.Fatal(code, errOut)
	}
	var p struct{ Tools []consentChoice }
	json.Unmarshal([]byte(out), &p)
	found := false
	for _, r := range p.Tools {
		if r.Tool == "zai" {
			found = true
			if r.Region != "bigmodel-cn" || r.KeyEnv != "SYNTHETIC_CHINA_KEY" || len(r.Hosts) != 1 || r.Hosts[0] != "https://open.bigmodel.cn" {
				t.Fatal(r)
			}
		}
	}
	if !found {
		t.Fatal("ZCode not detected")
	}
	code, out, errOut = consentRun([]string{"connect", "--detected"}, "\nyes\n")
	if code != 0 {
		t.Fatal(code, out, errOut)
	}
	s, _ := consent.Load(consent.Path())
	if s.Tools["zai"].Region != "bigmodel-cn" || s.Tools["zai"].KeyEnv != "SYNTHETIC_CHINA_KEY" {
		t.Fatal("region changed behind confirmation", s)
	}
}

// The removed helper cached a session cookie in its own Keychain item. Dropping
// the retired record keeps the obligation to remove it, and nothing else.
func TestDroppedHelperRecordKeepsCookieCleanupObligation(t *testing.T) {
	const record = `{"allowed":true,"consentTextVersion":2,"at":"2026-10-20T00:00:00Z","backend":"codexbar-compat","readerId":"codexbar:kiro","browserCookieCache":true}`
	const epoch = `"storeEpoch":"0123456789abcdef0123456789abcdef",`
	profiles := map[string]string{
		"allowed record": `{"schemaVersion":2,` + epoch + `"generation":5,"privacy":"automatic","tools":{"kiro":` + record + `},"scopes":{"kiro.account_usage.codexbar":` + record + `}}`,
		"schema 1":       `{"schemaVersion":1,"generation":5,"privacy":"automatic","tools":{"kiro":` + record + `}}`,
		"refused record": `{"schemaVersion":2,` + epoch + `"generation":5,"privacy":"automatic","tools":{"kiro":` + strings.Replace(record, `true`, `false`, 1) + `},"scopes":{}}`,
		"scope only":     `{"schemaVersion":2,` + epoch + `"generation":5,"privacy":"automatic","tools":{},"scopes":{"kiro.account_usage.browser_session":` + record + `}}`,
	}
	for name, profile := range profiles {
		for _, action := range []string{"disconnect", "forget"} {
			t.Run(name+"/"+action, func(t *testing.T) {
				home := consentFixtureHome(t)
				ran := filepath.Join(home, "reader-ran")
				cli := filepath.Join(home, "bin", "kiro-cli")
				for path, body := range map[string]string{consent.Path(): profile, cli: "#!/bin/sh\n: > '" + ran + "'\n"} {
					if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, []byte(body), 0o700); err != nil {
						t.Fatal(err)
					}
				}
				t.Setenv("MODELPLAN_KIRO", cli)
				st, err := store.Locate()
				if err != nil {
					t.Fatal(err)
				}
				noRead := func() {
					t.Helper()
					if _, ok := quotaPaths(st).ReaderAccessGrant("kiro"); ok {
						t.Fatal("the retired record granted a reader")
					}
					_ = quota.RefreshNative(context.Background(), quotaPaths(st), time.Now())
					if _, err := os.Stat(ran); !os.IsNotExist(err) {
						t.Fatal("the account was read")
					}
				}
				noRead()
				// Load, save and load again before the obligation is read.
				if err := consent.Change(consent.Path(), func(*consent.State) error { return nil }); err != nil {
					t.Fatal(err)
				}
				saved, err := os.ReadFile(consent.Path())
				if err != nil || bytes.Contains(saved, []byte("codexbar")) || bytes.Contains(saved, []byte("browser_session")) {
					t.Fatal("the retired selection was not dropped", err, string(saved))
				}
				noRead()
				if action == "disconnect" {
					// Manual removal cannot be observed, so every later disconnect warns.
					for range 2 {
						code, out, stderr := consentRun([]string{"disconnect", "kiro"}, "")
						if code == 0 || !strings.Contains(stderr, "legacy browser cookie cleanup requires manual action") {
							t.Fatal("cleanup reported complete", code, out, stderr)
						}
						noRead()
					}
				} else {
					state, err := consent.EnsureStore(consent.Path())
					if err != nil {
						t.Fatal(err)
					}
					code, out, stderr := consentRun([]string{"consent", "grant", "--json"}, apiRequest(t, 1, state.Generation, nil, []string{"kiro"}, nil))
					var result consentResult
					if code == 0 || json.Unmarshal([]byte(out), &result) != nil || result.Error != "cleanup_pending" || !slices.Contains(result.PendingForget, "kiro") {
						t.Fatal("cleanup reported complete", code, out, stderr)
					}
					noRead()
				}
				if code, out, stderr := consentRun([]string{"consent", "cleanup", "--json"}, ""); code != 0 {
					t.Fatal(code, out, stderr)
				}
				state, err := consent.Load(consent.Path())
				if err != nil {
					t.Fatal(err)
				}
				owed := false
				for _, receipt := range state.Requests {
					owed = owed || slices.Contains(receipt.PendingForget, "kiro")
				}
				if !owed {
					t.Fatal("the retry dropped the obligation")
				}
				noRead()
			})
		}
	}
}

// A dropped tool that is neither detected nor read natively is still named by --all.
func TestDisconnectAllWarnsForDroppedHelperOnlyTool(t *testing.T) {
	consentFixtureHome(t)
	if err := os.MkdirAll(filepath.Dir(consent.Path()), 0o700); err != nil {
		t.Fatal(err)
	}
	profile := `{"schemaVersion":1,"privacy":"automatic","tools":{"windsurf":{"allowed":true,"consentTextVersion":2,"backend":"codexbar","browserCookieCache":true}}}`
	if err := os.WriteFile(consent.Path(), []byte(profile), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(*consent.State) error { return nil }); err != nil {
		t.Fatal(err)
	}
	code, out, stderr := consentRun([]string{"disconnect", "--all"}, "")
	if code == 0 || !strings.Contains(stderr, "legacy browser cookie cleanup requires manual action") {
		t.Fatal("cleanup reported complete", code, out, stderr)
	}
}
