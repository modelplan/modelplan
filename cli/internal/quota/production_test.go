// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/keychain"
)

// Setup helpers below create handwritten logins and inject local transports.
// Their test-only Paths/grants are discarded. Every request and projection in
// this test uses the exact ProductionPaths constructor called by the CLI/App.
// All fixtures, including the approved POST readers, retain the real compiled
// admission and transport guards. Only the final socket is routed to localhost.
var productionManagedTests = map[string]func(*testing.T) (time.Time, func() int){
	"claude": func(t *testing.T) (time.Time, func() int) {
		_ = claudeTestPaths(t)
		status, paths := 200, []string{}
		claudeTestServer(t, &status, &paths)
		return claudeTestNow, func() int { return len(paths) }
	},
	"cursor": func(t *testing.T) (time.Time, func() int) {
		_, token := cursorAdmittedPaths(t)
		mode, paths := "ok", []string{}
		cursorPeriodServer(t, token, &mode, &paths)
		return cursorNow, func() int { return len(paths) }
	},
	"gemini": func(t *testing.T) (time.Time, func() int) {
		_ = geminiTestPaths(t)
		mode, paths := "ok", []string{}
		geminiServer(t, &mode, &paths)
		return geminiNow, func() int { return len(paths) }
	},
	"grok": func(t *testing.T) (time.Time, func() int) {
		_ = grokTestPaths(t)
		mode, hits := "ok", 0
		grokTestServer(t, &mode, &hits)
		return grokNow, func() int { return hits }
	},
	"kimi": func(t *testing.T) (time.Time, func() int) {
		_, token := kimiLoginTestPaths(t)
		mode, hits := "ok", 0
		kimiLoginServer(t, token, &mode, &hits)
		return kimiNow, func() int { return hits }
	},
}

func productionConsent(t *testing.T, id string, on bool) {
	t.Helper()
	if err := consent.Change(consent.Path(), func(s *consent.State) error { return consent.Set(s, id, on, "native:"+id, BackendNative, time.Now()) }); err != nil {
		t.Fatal(err)
	}
}

func TestProductionManagedAdmission(t *testing.T) {
	for provider, setup := range productionManagedTests {
		t.Run(provider, func(t *testing.T) {
			at, hits := setup(t)
			t.Setenv("MODELPLAN_READERS", "")
			cache := t.TempDir()
			paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
			if provider == "claude" {
				// D27 (G3-19): Claude Code's saved login is on by default; the
				// no-read-before-consent checks below run after a recorded refusal.
				if !NativeDue(paths(), at) {
					t.Fatal("default-on Claude saved login not due on a fresh profile")
				}
				productionConsent(t, provider, false)
			}
			if NativeDue(paths(), at) {
				t.Fatal("reader due before consent")
			}
			_ = RefreshNative(context.Background(), paths(), at)
			if hits() != 0 {
				t.Fatal("request before consent")
			}
			productionConsent(t, provider, true)
			p := paths()
			g, ok := p.ReaderAccess.Grants[provider]
			if !ok || !g.SavedLogin || g.Interactive || len(g.Profiles) == 0 || g.Generation == "synthetic-grant-001" {
				t.Fatal("production grant missing", g)
			}
			if !NativeDue(p, at) {
				t.Fatal("consented login never due")
			}
			if err := RefreshNative(context.Background(), p, at); err != nil {
				t.Fatal(err)
			}
			called := hits()
			if called == 0 {
				t.Fatal("no admitted request")
			}
			s, err := loadReaderState(cache, provider)
			if err != nil || len(s.Entries) != 1 || s.Entries[0].Status != "ok" || s.Entries[0].Account == nil {
				t.Fatalf("no real reader capture: %+v %v", s, err)
			}
			report := ReadPermitted(paths(), at)
			found := false
			for _, source := range report.Sources {
				if source.Source == "native:"+provider && source.Status == "ok" {
					found = true
				}
			}
			if !found || hits() != called {
				t.Fatal("cache-only production projection missing or made a request", report.Sources)
			}
			t.Setenv("MODELPLAN_READERS", "off")
			if NativeDue(paths(), at.Add(time.Hour)) {
				t.Fatal("off admitted reader")
			}
			_ = RefreshNative(context.Background(), paths(), at.Add(time.Hour))
			if hits() != called {
				t.Fatal("off made request")
			}
			t.Setenv("MODELPLAN_READERS", "")
			productionConsent(t, provider, false)
			if g.StillValid() {
				t.Fatal("old grant survived revocation")
			}
			_ = RefreshNative(context.Background(), paths(), at.Add(time.Hour))
			if hits() != called {
				t.Fatal("revoked reader made request")
			}
			report = ReadPermitted(paths(), at)
			for _, source := range report.Sources {
				if source.Source == "native:"+provider && source.Status == "ok" {
					t.Fatal("revoked cache exposed")
				}
			}
		})
	}
}

func TestProductionKeychainPolicy(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	home, _ := os.UserHomeDir()
	if err := os.MkdirAll(filepath.Join(home, ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	productionConsent(t, "claude", true)
	p := ProductionPaths(t.TempDir(), "1.0.0")
	g := p.ReaderAccess.Grants["claude"]
	if !g.Keychain || !g.KeychainPriorGrant || g.Interactive {
		t.Fatal("invalid background Keychain policy")
	}
	if !InteractiveReaders(p).ReaderAccess.Grants["claude"].Interactive || p.ReaderAccess.Grants["claude"].Interactive {
		t.Fatal("interactive policy leaked into background")
	}
	if err := consent.Deny(consent.Path(), "claude", "keychain"); err != nil {
		t.Fatal(err)
	}
	p = ProductionPaths(p.Cache, "1.0.0")
	if p.ReaderAccess.Grants["claude"].Keychain || InteractiveReaders(p).ReaderAccess.Grants["claude"].Interactive {
		t.Fatal("persisted Deny re-enabled")
	}
}

func TestProductionUnsetClaudeKeychainNamesCauseAndSettingsAction(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("macOS Keychain remedy")
	}
	testProductionUnsetClaudeKeychainNotice(t)
}

func TestProductionUnsetClaudeKeychainOnLinuxKeepsSavedLoginNotice(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux saved-login notice")
	}
	testProductionUnsetClaudeKeychainNotice(t)
}

func testProductionUnsetClaudeKeychainNotice(t *testing.T) {
	t.Helper()
	_ = claudeTestPaths(t)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		if err := consent.Set(s, "claude", true, "native:claude", "native", claudeTestNow); err != nil {
			return err
		}
		r := s.Tools["claude"]
		consent.SetKeychain(&r, "")
		s.Tools["claude"] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	status, requests := 200, []string{}
	claudeTestServer(t, &status, &requests)
	old := claudeSecurity
	claudeSecurity = func(context.Context, string, ...string) (keychain.ProcessResult, error) {
		t.Fatal("unset Keychain choice invoked Keychain")
		return keychain.ProcessResult{}, nil
	}
	t.Cleanup(func() { claudeSecurity = old })
	p := ProductionPaths(t.TempDir(), "1.0.0")
	if grant := p.ReaderAccess.Grants["claude"]; grant.Keychain || grant.KeychainConsent != "unset" {
		t.Fatal("production discarded the unset cause", grant)
	}
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	s, err := loadReaderState(p.Cache, "claude")
	wantStatus, wantNotice, wantNextStep := "unavailable", "No supported Claude Code saved login", ""
	if runtime.GOOS == "darwin" {
		wantStatus, wantNotice, wantNextStep = "consent_required", consent.ClaudeKeychainUnsetNotice, consent.ClaudeKeychainNextStep
	}
	if err != nil || len(s.Entries) != 1 || s.Entries[0].Status != wantStatus || s.Entries[0].Notice != wantNotice || s.Entries[0].NextStep != wantNextStep {
		t.Fatal("missing login notice/remedy does not match platform", s, err)
	}
	r := ReadPermitted(p, claudeTestNow)
	found := false
	wantReason := wantNotice
	if wantStatus == "unavailable" {
		wantReason = "file_missing"
	}
	if wantNextStep != "" {
		wantReason = wantNextStep
	}
	for _, source := range r.Sources {
		if source.Source == "native:claude" && source.Status == wantStatus && source.Reason == wantReason {
			found = true
		}
	}
	if !found || len(requests) != 0 {
		t.Fatal("cached readback lost next step or made provider calls", r, requests)
	}
	// File-based Claude logins do not need Keychain: their read must still work.
	writeClaudeCredential(t, root, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))
	if err := RefreshNative(context.Background(), p, claudeTestNow.Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	s, err = loadReaderState(p.Cache, "claude")
	if err != nil || len(s.Entries) != 1 || s.Entries[0].Status != "ok" || s.Entries[0].Notice != "" || s.Entries[0].NextStep != "" || len(requests) != 2 {
		t.Fatal("unset Keychain choice blocked a file-based login", s, err, requests)
	}
}

var productionLegacyTests = map[string]func(*testing.T) (time.Time, func() int){
	"copilot": func(t *testing.T) (time.Time, func() int) {
		bin, log := fakeCopilot(t)
		t.Setenv("MODELPLAN_COPILOT", bin)
		return now, func() int { b, _ := os.ReadFile(log); return len(b) }
	},
	"kiro": func(t *testing.T) (time.Time, func() int) {
		bin, log := fakeKiro(t, kiroUsage)
		t.Setenv("MODELPLAN_KIRO", bin)
		return now, func() int { b, _ := os.ReadFile(log); return len(b) }
	},
	"antigravity": func(t *testing.T) (time.Time, func() int) {
		hits := 0
		desc, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) { hits++; _, _ = w.Write([]byte(antigravityFixture)) })
		old := antigravityCommand
		t.Cleanup(func() { antigravityCommand = old })
		antigravityCommand = func(context.Context, string, ...string) ([]byte, error) {
			return []byte(fmt.Sprintf("%d %d language_server /app/language_server --app_data_dir antigravity --csrf_token %s --extension_server_port %d\n", desc.PID, os.Getuid(), desc.CSRF, desc.Port)), nil
		}
		return now, func() int { return hits }
	},
	"zai": func(t *testing.T) (time.Time, func() int) {
		seen, cleanup := zaiServer(t)
		t.Cleanup(cleanup)
		t.Setenv("Z_AI_API_KEY", "test-key")
		return zaiNow, func() int { return len(*seen) }
	},
	"minimax": func(t *testing.T) (time.Time, func() int) {
		hits := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits++; _, _ = w.Write([]byte(minimaxModern)) }))
		client := nativeClient
		t.Cleanup(func() { srv.Close(); nativeClient = client })
		nativeClient = readerFixtureClient(t, srv, "api.minimax.io", "api.minimaxi.com")
		t.Setenv("MINIMAX_CODING_API_KEY", "synthetic-key")
		return minimaxNow, func() int { return hits }
	},
	"deepseek": func(t *testing.T) (time.Time, func() int) {
		hits := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits++; _, _ = w.Write([]byte(deepseekReplyCNY)) }))
		old := nativeClient
		t.Cleanup(func() { srv.Close(); nativeClient = old })
		nativeClient = readerFixtureClient(t, srv, "api.deepseek.com")
		t.Setenv("DEEPSEEK_API_KEY", "synthetic-key")
		return deepseekNow, func() int { return hits }
	},
	"opencodego": func(t *testing.T) (time.Time, func() int) {
		hits := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits++
			_, _ = w.Write([]byte(`{"usage":{"rolling":{"usagePercent":25,"resetInSec":3600}}}`))
		}))
		old, client := opencodegoHosts, nativeClient
		t.Cleanup(func() { srv.Close(); opencodegoHosts, nativeClient = old, client })
		nativeClient = readerFixtureClient(t, srv, "opencode.ai")
		t.Setenv("OPENCODE_API_KEY", "synthetic-key")
		return now, func() int { return hits }
	},
}

func TestProductionNativeRegistryHasAdmissionCoverage(t *testing.T) {
	for id, n := range nativeReaders {
		if n.Managed != nil {
			if productionManagedTests[id] == nil {
				t.Error("no production managed test", id)
			}
		} else if productionLegacyTests[id] == nil {
			t.Error("no production legacy test", id)
		}
	}
}

func TestProductionLegacyAdmission(t *testing.T) {
	for provider, setup := range productionLegacyTests {
		t.Run(provider, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_NATIVE", "")
			at, hits := setup(t)
			cache := t.TempDir()
			paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
			_ = RefreshNative(context.Background(), paths(), at)
			if hits() != 0 {
				t.Fatal("request before consent")
			}
			productionConsent(t, provider, true)
			if !NativeDue(paths(), at) {
				t.Fatal("consented reader not due")
			}
			if err := RefreshNative(context.Background(), paths(), at); err != nil {
				t.Fatal(err)
			}
			called := hits()
			if called == 0 {
				t.Fatal("reader never dispatched")
			}
			r := ReadPermitted(paths(), at)
			found := false
			for _, s := range r.Sources {
				if s.Source == "native:"+provider && s.Status == "ok" {
					found = true
				}
			}
			if !found || hits() != called {
				t.Fatal("cache-only state missing or made request", r.Sources)
			}
			for _, mode := range []string{"off", "passive"} {
				t.Setenv("MODELPLAN_READERS", mode)
				// Saved-login/runtime imports stay off in passive; explicit environment-key
				// routes retain their existing passive policy and are covered separately.
				if mode == "passive" && nativeReaders[provider].KeyEnv != "" {
					continue
				}
				_ = RefreshNative(context.Background(), paths(), at.Add(time.Hour))
				if hits() != called {
					t.Fatal("privacy mode made request", mode)
				}
			}
			t.Setenv("MODELPLAN_READERS", "")
			productionConsent(t, provider, false)
			_ = RefreshNative(context.Background(), paths(), at.Add(time.Hour))
			if hits() != called {
				t.Fatal("revoked reader made request")
			}
		})
	}
}

func TestProductionConfiguredGLMSource(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("Z_AI_API_KEY", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "settings.json"), []byte(`{"env":{"ANTHROPIC_BASE_URL":"https://api.z.ai/api/anthropic","ANTHROPIC_AUTH_TOKEN":"test-key"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	seen, cleanup := zaiServer(t)
	t.Cleanup(cleanup)
	productionConsent(t, "zai", true)
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		r := s.Tools["zai"]
		r.Profiles = []string{"claude-code"}
		s.Tools["zai"] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	p := ProductionPaths(t.TempDir(), "1.0.0")
	if err := RefreshNative(context.Background(), p, zaiNow); err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 {
		t.Fatal("selected configured source not dispatched", len(*seen))
	}
	r := ReadPermitted(ProductionPaths(p.Cache, "1.0.0"), zaiNow)
	found := false
	for _, s := range r.Sources {
		if s.Source == "native:zai" && s.Status == "ok" {
			found = true
		}
	}
	if !found {
		t.Fatal("GLM production cache missing", r.Sources)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		record := s.Tools["zai"]
		record.Region = "bigmodel-cn"
		s.Tools["zai"] = record
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mismatch := ProductionPaths(t.TempDir(), "1.0.0")
	_ = RefreshNative(context.Background(), mismatch, zaiNow)
	if len(*seen) != 1 {
		t.Fatal("configured credentials sent outside selected region")
	}
	productionConsent(t, "zai", false)
	_ = RefreshNative(context.Background(), ProductionPaths(p.Cache, "1.0.0"), zaiNow.Add(time.Hour))
	if len(*seen) != 1 {
		t.Fatal("revoked configured source requested")
	}
}

func TestProductionRouteRestrictions(t *testing.T) {
	for _, tc := range []struct {
		name, mode, privacy, backend, reader string
		off, symlink                         bool
		want                                 bool
	}{
		{name: "explicit automatic", mode: "automatic", want: true},
		{name: "passive override", mode: "passive"},
		{name: "saved passive cannot be elevated", privacy: "passive", mode: "automatic"},
		{name: "native off", off: true},
		{name: "helper cannot grant native", backend: "codexbar", reader: "codexbar:claude"},
		{name: "root symlink", symlink: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_NATIVE", "")
			t.Setenv("MODELPLAN_READERS", tc.mode)
			t.Setenv("CLAUDE_CONFIG_DIR", "")
			if tc.off {
				t.Setenv("MODELPLAN_NATIVE", "off")
			}
			home, _ := os.UserHomeDir()
			root := filepath.Join(home, ".claude")
			if tc.symlink {
				if err := os.Symlink(t.TempDir(), root); err != nil {
					t.Fatal(err)
				}
			} else if err := os.MkdirAll(root, 0700); err != nil {
				t.Fatal(err)
			}
			productionConsent(t, "claude", true)
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				if tc.privacy != "" {
					s.Privacy = tc.privacy
				}
				r := s.Tools["claude"]
				if tc.backend != "" {
					r.Backend = tc.backend
					r.ReaderID = tc.reader
				}
				s.Tools["claude"] = r
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			p := ProductionPaths(t.TempDir(), "1.0.0")
			_, admitted := p.ReaderAccess.Grants["claude"]
			if admitted != tc.want {
				t.Fatal("unexpected admission", admitted)
			}
		})
	}
}

type productionTransport func(*http.Request) (*http.Response, error)

func (f productionTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func (productionTransport) ReaderSingleAttempt()                                {}

func TestProductionRevocationDuringManagedRead(t *testing.T) {
	_ = claudeTestPaths(t)
	status, paths := 200, []string{}
	claudeTestServer(t, &status, &paths)
	productionConsent(t, "claude", true)
	p := ProductionPaths(t.TempDir(), "1.0.0")
	client := *nativeClient
	transport := client.Transport
	client.Transport = productionTransport(func(r *http.Request) (*http.Response, error) {
		response, err := transport.RoundTrip(r)
		if r.URL.Path == "/api/oauth/usage" {
			productionConsent(t, "claude", false)
		}
		return response, err
	})
	old := nativeClient
	nativeClient = &client
	t.Cleanup(func() { nativeClient = old })
	if err := RefreshNative(context.Background(), p, claudeTestNow); err == nil {
		t.Fatal("revoked read published")
	}
	state, err := loadReaderState(p.Cache, "claude")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range state.Entries {
		if entry.Account != nil {
			t.Fatal("revoked account persisted")
		}
	}
	if err := ForgetTool(ProductionPaths(p.Cache, "1.0.0"), "claude"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(readerPath(p.Cache, "claude")); !os.IsNotExist(err) {
		t.Fatal("Forget left managed reading", err)
	}
}

func TestProductionBackgroundKeychainReusesGrantAndPreservesDeny(t *testing.T) {
	_ = claudeTestPaths(t)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	writeClaudeCredential(t, root, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))
	credential, err := os.ReadFile(filepath.Join(root, ".credentials.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, ".credentials.json")); err != nil {
		t.Fatal(err)
	}
	status, paths := 200, []string{}
	claudeTestServer(t, &status, &paths)
	calls, deny := 0, false
	old := claudeSecurity
	t.Cleanup(func() { claudeSecurity = old })
	claudeSecurity = func(ctx context.Context, bin string, args ...string) (keychain.ProcessResult, error) {
		calls++
		deadline, ok := ctx.Deadline()
		if !ok || time.Until(deadline) > keychain.BackgroundTimeout+100*time.Millisecond {
			t.Error("background Keychain deadline not bounded")
		}
		if bin != "/usr/bin/security" {
			t.Error("unexpected process")
		}
		if deny {
			return keychain.ProcessResult{ExitCode: 128}, nil
		}
		return keychain.ProcessResult{Output: credential, ExitCode: 0}, nil
	}
	productionConsent(t, "claude", true)
	cache := t.TempDir()
	pathsFor := func() Paths { return ProductionPaths(cache, "1.0.0") }
	if err := RefreshNative(context.Background(), pathsFor(), claudeTestNow); err != nil {
		t.Fatal(err)
	}
	if calls != 1 || len(paths) != 2 {
		t.Fatal("production Keychain grant was not reused", calls, paths)
	}
	deny = true
	if err := RefreshNative(context.Background(), pathsFor(), claudeTestNow.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatal("Deny process fixture not reached", calls)
	}
	if err := RefreshNative(context.Background(), pathsFor(), claudeTestNow.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatal("persisted Deny retried")
	}
	productionConsent(t, "claude", false)
	if err := ForgetTool(pathsFor(), "claude"); err != nil {
		t.Fatal(err)
	}
	productionConsent(t, "claude", true)
	_ = RefreshNative(context.Background(), pathsFor(), claudeTestNow.Add(2*time.Hour))
	if calls != 2 {
		t.Fatal("Forget/reconnect retried persisted Deny")
	}
}

func TestProductionCatalogueDoesNotGrantDisabledOrHelperRoutes(t *testing.T) {
	for _, tc := range []struct {
		name, preferred, reader, min, access string
		want                                 bool
	}{
		{"native", "native", "native:claude", "0.0.0", "", true},
		{"off", "off", "native:claude", "0.0.0", "", false},
		{"not read", "codexbar", "codexbar:claude", "0.0.0", "not-read", false},
		{"unaudited helper", "codexbar", "codexbar:claude", "0.0.0", "standard", false},
		{"advanced helper", "codexbar", "codexbar:claude", "0.0.0", "browser-session", false},
		{"requires update", "native", "native:claude", "99.0.0", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_NATIVE", "")
			home, _ := os.UserHomeDir()
			if err := os.MkdirAll(filepath.Join(home, ".claude"), 0700); err != nil {
				t.Fatal(err)
			}
			productionConsent(t, "claude", true)
			entry := detect.Entry{ProviderID: "claude", ReaderID: tc.reader, Preferred: tc.preferred, MinCLI: tc.min}
			entry.CodexBar.AccessClass = tc.access
			old := loadReaderCatalogue
			loadReaderCatalogue = func(string) *detect.Catalogue { return &detect.Catalogue{Detectors: []detect.Entry{entry}} }
			t.Cleanup(func() { loadReaderCatalogue = old })
			p := ProductionPaths(t.TempDir(), "1.0.0")
			_, ok := p.ReaderAccess.Grants["claude"]
			if ok != tc.want {
				t.Fatal("unexpected catalogue admission", ok)
			}
		})
	}
}

func TestProductionRegrantWaitsForDisconnectCleanup(t *testing.T) {
	at, hits := productionManagedTests["claude"](t)
	t.Setenv("MODELPLAN_READERS", "automatic")
	cache := t.TempDir()
	paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
	productionConsent(t, "claude", true)
	if err := RefreshNative(context.Background(), paths(), at); err != nil || hits() == 0 {
		t.Fatalf("initial reading: %v, requests=%d", err, hits())
	}
	before := hits()
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		if err := consent.Set(s, "claude", false, "", "", time.Now()); err != nil {
			return err
		}
		s.QueueDisconnectCleanup("claude")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	state, err := consent.Load(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{RequestID: "regrant", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeClaudeAccountUsageSavedLogin}}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:claude", Backend: BackendNative}, nil
	}}
	if receipt, err := consent.ApplyGrant(consent.Path(), grant, hooks); err != nil || !receipt.Committed {
		t.Fatalf("regrant: %+v, %v", receipt, err)
	}
	next := at.Add(time.Hour)
	assertWaiting := func() {
		t.Helper()
		if !consent.Capture().CleanupPending("claude") || NativeDue(paths(), next) {
			t.Fatal("pending cleanup did not block reader admission")
		}
		_ = RefreshNative(context.Background(), paths(), next)
		if hits() != before {
			t.Fatal("reader ran during pending cleanup")
		}
	}
	assertWaiting()
	lock := filepath.Join(cache, "observed", "native.lock")
	if err := os.WriteFile(lock, nil, 0600); err != nil {
		t.Fatal(err)
	}
	erase := func(tool string, forget bool, guard consent.EraseGuard) error {
		if tool != "claude" || !forget {
			t.Fatalf("unexpected obligation: %q, forget=%v", tool, forget)
		}
		return ForgetToolGuarded(paths(), tool, guard)
	}
	if err := consent.RetryCleanup(consent.Path(), erase); err != nil {
		t.Fatal(err)
	}
	assertWaiting()
	if err := os.Remove(lock); err != nil {
		t.Fatal(err)
	}
	if err := consent.RetryCleanup(consent.Path(), erase); err != nil || consent.Capture().CleanupPending("claude") {
		t.Fatalf("cleanup did not finish: %v", err)
	}
	if !NativeDue(paths(), next) {
		t.Fatal("reader did not resume after cleanup")
	}
	if err := RefreshNative(context.Background(), paths(), next); err != nil || hits() <= before {
		t.Fatalf("resumed reading: %v, requests=%d", err, hits())
	}
	if err := consent.RetryCleanup(consent.Path(), func(string, bool, consent.EraseGuard) error {
		t.Fatal("completed disconnect retried after new reading")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestProductionRegrantWaitsForScopedCleanupAfterDisconnect(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	const restartCache = "MODELPLAN_TEST_SCOPED_CLEANUP_RESTART_CACHE"
	if cache := os.Getenv(restartCache); cache != "" {
		admission := consent.Capture()
		if !admission.CleanupPending(scope) || admission.CleanupPending("claude") {
			t.Fatal("restart did not recover the independently pending scoped obligation")
		}
		if _, ok := ProductionPaths(cache, "1.0.0").ReaderAccess.Grants["claude"]; ok {
			t.Error("restart admitted the native reader while its scoped Forget was pending")
		}
		state, mode := consent.Current()
		allowed, _, _, _ := admission.ScopeGrant(scope)
		if state.AllowsScope(scope, mode) || allowed || admission.State().AllowsScope(scope, mode) ||
			admission.Allows("claude", consent.Credential) || admission.KeychainStatus("claude") == "allowed" ||
			admission.ScopeKeychainStatus(scope) == "allowed" {
			t.Error("scoped cleanup was bypassed by an admission path")
		}
		if !admission.State().AllowsScope(consent.ScopeClaudeLocalHistory, mode) {
			t.Error("scoped cleanup blocked an independently granted sibling scope")
		}
		return
	}
	at, hits := productionManagedTests["claude"](t)
	t.Setenv("MODELPLAN_READERS", "automatic")
	cache := t.TempDir()
	paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
	productionConsent(t, "claude", true)
	if err := RefreshNative(context.Background(), paths(), at); err != nil || hits() == 0 {
		t.Fatalf("initial reading: %v, requests=%d", err, hits())
	}
	before := hits()
	file := consent.Path()
	lock := filepath.Join(cache, "observed", "native.lock")
	if err := os.WriteFile(lock, nil, 0600); err != nil {
		t.Fatal(err)
	}
	state, _ := consent.Current()
	forget := consent.Grant{RequestID: "forget-login", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, Forget: []string{scope}}
	receipt, err := consent.ApplyGrant(file, forget, consent.GrantHooks{Cleanup: func(id string, forget bool) error {
		return EraseScope(Paths{Cache: cache}, id, forget)
	}})
	if err != nil || !receipt.Committed || receipt.Code != "cleanup_pending" {
		t.Fatalf("Forget did not leave an outstanding scoped obligation: %+v, %v", receipt, err)
	}
	if err := consent.Change(file, func(s *consent.State) error {
		if err := consent.Set(s, "claude", false, "", "", time.Now()); err != nil {
			return err
		}
		s.QueueDisconnectCleanup("claude")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	admission := consent.Capture()
	if !admission.CleanupPending(scope) || !admission.CleanupPending("claude") {
		t.Fatal("both obligations must be pending before Disconnect cleanup")
	}
	if err := os.Remove(lock); err != nil {
		t.Fatal(err)
	}
	if err := ForgetToolGuarded(paths(), "claude", func() error {
		live, _ := consent.Current()
		return live.CheckDisconnectRevocation("claude", admission.Fence())
	}); err != nil {
		t.Fatal(err)
	}
	if err := consent.FinishDisconnectCleanup(file, "claude", admission.Fence()); err != nil {
		t.Fatal(err)
	}
	state, _ = consent.Current()
	grant := consent.Grant{RequestID: "regrant-login", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion,
		Allow: []string{scope, consent.ScopeClaudeLocalHistory}, Keychain: map[string]string{scope: "allow"}}
	receipt, err = consent.ApplyGrant(file, grant, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:claude", Backend: BackendNative}, nil
	}})
	if err != nil || !receipt.Committed || receipt.Code != "ok" {
		t.Fatalf("re-grant did not commit: %+v, %v", receipt, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestProductionRegrantWaitsForScopedCleanupAfterDisconnect$")
	cmd.Env = append(os.Environ(), restartCache+"="+cache)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("restarted admission: %v\n%s", err, output)
	}
	next := at.Add(time.Hour)
	if err := RefreshNative(context.Background(), paths(), next); err != nil || hits() != before {
		t.Fatalf("refresh while scoped cleanup is pending: %v, requests=%d, want %d", err, hits(), before)
	}
	erased := false
	if err := consent.RetryCleanup(file, func(id string, forget bool, guard consent.EraseGuard) error {
		if id != scope || !forget {
			t.Fatalf("scoped retry inherited the wrong obligation: %q, forget=%v", id, forget)
		}
		err := EraseScopeGuarded(paths(), id, forget, guard)
		erased = err == nil
		return err
	}); err != nil || !erased || consent.Capture().AnyCleanupPending() {
		t.Fatalf("scoped cleanup did not finish independently: %v", err)
	}
	if err := RefreshNative(context.Background(), paths(), next); err != nil || hits() <= before {
		t.Fatalf("refresh did not resume after scoped cleanup: %v, requests=%d", err, hits())
	}
}
