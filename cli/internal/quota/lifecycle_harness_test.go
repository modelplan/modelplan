// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// D506 (owner, 2026-11-30): adapter stability. One table-driven lifecycle for every reader this
// package runs, per supported sign-in or credential shape: a first good read, the tool rewriting its
// files with unchanged content, an engine restart (process memory cleared, the cache kept), a read
// after the restart, a transient failure and the recovery. At every step the report and the rows:
//   - a subscription that was read never goes back to "not read yet" or disappears; after a failed
//     read it shows the last good reading, marked stale;
//   - a window labelled by its period alone (Session, Weekly, ...) is the plan's main limit, so no
//     account shows two rows with the same period label and no group name (b8-owner-1).
// Shapes without a fixture are listed in testdata/lifecycle-coverage.md, which this file generates;
// nothing is skipped silently. Synthetic fixtures only.

type lcFault string

const (
	lcTimeout  lcFault = "timeout"
	lcHTTP5xx  lcFault = "http_5xx"
	lcRPCError lcFault = "rpc_error"
	lcNetwork  lcFault = "network"
	lcHTTP401  lcFault = "http_401" // the provider rejects the credential (D507: re-auth, account unresolved)
	lcCutBody  lcFault = "cut_body" // HTTP 200 whose body ends early (macrevb-1356-4)
	lcEmpty    lcFault = "empty"
	lcNoPlan   lcFault = "no_plan" // GLM's definitive "this key has no Coding Plan" answer
)

// lcCutReader yields part of a body, then the connection ends.
type lcCutReader struct{ sent bool }

func (r *lcCutReader) Read(p []byte) (int, error) {
	if r.sent {
		return 0, io.ErrUnexpectedEOF
	}
	r.sent = true
	return copy(p, `{"data":`), nil
}

// lcDriver is one arranged shape. fault switches the tool's answers to a transient failure; ""
// heals it. Every function runs on the test's goroutine.
type lcDriver struct {
	at      time.Time
	source  string // the report source that carries the subscription
	refresh func(p Paths, at time.Time) error
	fault   func(lcFault)
}

type lcCase struct {
	tool, shape string
	faults      []lcFault
	setup       func(t *testing.T) lcDriver
	// knownFail names the open change that fixes this case's lifecycle on main, knownPeriod the one
	// that fixes its period labels. A listed case that fails is reported as a known failure; one that
	// passes is logged so the entry can be dropped.
	knownFail, knownPeriod string
}

func lcPaths(cache string) Paths {
	return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
}

func lcRefreshNative(p Paths, at time.Time) error { return RefreshNative(context.Background(), p, at) }

// lcHTTPFaults wraps the fixture client the setup installed. Transient failures never reach the
// fixture server; a healthy request goes through unchanged.
func lcHTTPFaults(t *testing.T) func(lcFault) {
	t.Helper()
	base := nativeClient
	next := base.Transport
	if next == nil {
		next = http.DefaultTransport
	}
	var mode atomic.Value
	mode.Store(lcFault(""))
	client := *base
	client.Transport = readerFixtureRoundTripper(func(r *http.Request) (*http.Response, error) {
		switch mode.Load().(lcFault) {
		case lcTimeout:
			return nil, fmt.Errorf("lifecycle fixture: %w", context.DeadlineExceeded)
		case lcNetwork:
			return nil, errors.New("lifecycle fixture: connection reset")
		case lcCutBody:
			return &http.Response{StatusCode: 200, Status: "200 OK", Header: http.Header{}, Body: io.NopCloser(&lcCutReader{}), Request: r}, nil
		case lcEmpty:
			if r.URL.Path == "/api/oauth/usage" {
				return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"five_hour":null,"seven_day":null,"accountId":"d707-private-account"}`)), Request: r}, nil
			}
			return next.RoundTrip(r)
		case lcNoPlan:
			return &http.Response{StatusCode: 200, Status: "200 OK", Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"code":500,"msg":"no coding plan"}`)), Request: r}, nil
		case lcHTTP401:
			return &http.Response{StatusCode: 401, Status: "401 Unauthorized", Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
		case lcHTTP5xx:
			return &http.Response{StatusCode: 503, Status: "503 Service Unavailable", Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
		}
		return next.RoundTrip(r)
	})
	nativeClient = &client
	t.Cleanup(func() { nativeClient = base })
	return func(f lcFault) { mode.Store(f) }
}

// lcManaged: the saved-login readers with a production admission fixture.
func lcManaged(id string) func(t *testing.T) lcDriver {
	return func(t *testing.T) lcDriver {
		at, _ := productionManagedTests[id](t)
		t.Setenv("MODELPLAN_HISTORY", "off")
		productionConsent(t, id, true)
		return lcDriver{at: at, source: "native:" + id, refresh: lcRefreshNative, fault: lcHTTPFaults(t)}
	}
}

// lcClaudeBroker exercises the same admitted saved-login route using the
// app-owned credential callback. The macOS prompt and broker are separate evidence.
func lcClaudeBroker(t *testing.T) lcDriver {
	driver := lcManaged("claude")(t)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	if err := os.MkdirAll(filepath.Join(os.Getenv("HOME"), ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		r := s.Tools["claude"]
		consent.SetKeychain(&r, "allow")
		s.Tools["claude"] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	credential := claudeCredentialJSON(t, "synthetic-access-token", driver.at.Add(48*time.Hour))
	driver.refresh = func(p Paths, at time.Time) error {
		g, ok := p.ReaderAccessGrant("claude")
		if !ok || !g.Keychain {
			return errors.New("fixture Keychain scope is not admitted")
		}
		g.Credential = func(context.Context) ([]byte, string) { return append([]byte(nil), credential...), "" }
		p.ReaderAccess.Grants["claude"] = g
		return lcRefreshNative(p, at)
	}
	return driver
}

// lcLegacyHTTP: the key and runtime readers whose production fixture is a local HTTP server.
func lcLegacyHTTP(id string) func(t *testing.T) lcDriver {
	return func(t *testing.T) lcDriver {
		isolateHome(t)
		t.Setenv("MODELPLAN_READERS", "")
		t.Setenv("MODELPLAN_NATIVE", "")
		t.Setenv("MODELPLAN_HISTORY", "off")
		at, _ := productionLegacyTests[id](t)
		productionConsent(t, id, true)
		return lcDriver{at: at, source: "native:" + id, refresh: lcRefreshNative, fault: lcHTTPFaults(t)}
	}
}

func lcKiro(t *testing.T) lcDriver {
	isolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "off")
	good, _ := fakeKiro(t, kiroUsage)
	bad := runtimeErrorChild(t, 2, false, "lifecycle rpc failure", kiroUsage)
	empty, _ := fakeKiro(t, `{"success":true,"data":{"usageBreakdowns":[],"accountId":"d707-private-account"}}`)
	t.Setenv("MODELPLAN_KIRO", good)
	productionConsent(t, "kiro", true)
	return lcDriver{at: now, source: "native:kiro", refresh: lcRefreshNative, fault: func(f lcFault) {
		switch f {
		case "":
			t.Setenv("MODELPLAN_KIRO", good)
		case lcEmpty:
			t.Setenv("MODELPLAN_KIRO", empty)
		default:
			t.Setenv("MODELPLAN_KIRO", bad)
		}
	}}
}

func lcCopilot(t *testing.T) lcDriver {
	isolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "off")
	bin, _ := fakeCopilot(t)
	t.Setenv("MODELPLAN_COPILOT", bin)
	t.Setenv("MODELPLAN_TEST_COPILOT_ERROR_MESSAGE", "")
	productionConsent(t, "copilot", true)
	return lcDriver{at: now, source: "native:copilot", refresh: lcRefreshNative, fault: func(f lcFault) {
		message, quota := "", ""
		if f == lcEmpty {
			quota = `{"quotaSnapshots":{},"accountId":"d707-private-account"}`
		} else if f != "" {
			message = "lifecycle rpc failure"
		}
		t.Setenv("MODELPLAN_TEST_COPILOT_ERROR_MESSAGE", message)
		t.Setenv("MODELPLAN_TEST_COPILOT_QUOTA", quota)
	}}
}

// lcAntigravityServer answers the language server's RPCs; summary (when set) answers
// RetrieveUserQuotaSummary, everything else gets GetUserStatus. A fault answers 503 or drops the
// connection.
type lcAntigravityServer struct {
	mu      sync.Mutex
	fault   lcFault
	summary string
}

func (s *lcAntigravityServer) handler(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	fault, summary := s.fault, s.summary
	s.mu.Unlock()
	switch fault {
	case lcEmpty:
		_, _ = w.Write([]byte(`{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[]}},"accountId":"d707-private-account"}`))
		return
	case lcHTTP5xx:
		w.WriteHeader(503)
		return
	case lcNetwork:
		if conn, _, err := w.(http.Hijacker).Hijack(); err == nil {
			_ = conn.Close()
		}
		return
	}
	if summary != "" && strings.HasSuffix(r.URL.Path, "/RetrieveUserQuotaSummary") {
		_, _ = w.Write([]byte(summary))
		return
	}
	_, _ = w.Write([]byte(antigravityFixture))
}

func (s *lcAntigravityServer) setFault(f lcFault) {
	s.mu.Lock()
	s.fault = f
	s.mu.Unlock()
}

// lcAntigravityFlags: the language server named on its command line (--csrf_token, before 2.34).
func lcAntigravityFlags(summary string) func(t *testing.T) lcDriver {
	return func(t *testing.T) lcDriver {
		isolateHome(t)
		t.Setenv("MODELPLAN_HISTORY", "off")
		s := &lcAntigravityServer{summary: summary}
		desc, _ := antigravityTestServer(t, s.handler)
		old := antigravityCommand
		t.Cleanup(func() { antigravityCommand = old })
		antigravityCommand = func(context.Context, string, ...string) ([]byte, error) {
			return []byte(fmt.Sprintf("%d %d language_server /app/language_server --app_data_dir antigravity --csrf_token %s --extension_server_port %d\n", desc.PID, os.Getuid(), desc.CSRF, desc.Port)), nil
		}
		productionConsent(t, "antigravity", true)
		return lcDriver{at: now, source: "native:antigravity", refresh: lcRefreshNative, fault: s.setFault}
	}
}

// lcAntigravityHub: Antigravity 2.34's hub, found through its daemon descriptor (see newHubFixture).
func lcAntigravityHub(summary string) func(t *testing.T) lcDriver {
	return func(t *testing.T) lcDriver {
		isolateHome(t)
		t.Setenv("MODELPLAN_HISTORY", "off")
		s := &lcAntigravityServer{summary: summary}
		var local atomic.Int32
		srv := httptest.NewUnstartedServer(http.HandlerFunc(s.handler))
		srv.Config.ConnState = func(c net.Conn, st http.ConnState) {
			if st == http.StateNew {
				local.Store(int32(c.RemoteAddr().(*net.TCPAddr).Port))
			}
		}
		srv.Start()
		t.Cleanup(srv.Close)
		port := srv.Listener.Addr().(*net.TCPAddr).Port
		hubHome(t, fmt.Sprintf("hub_%d.json", port), map[string]any{"pid": 4242, "httpPort": port, "csrfToken": hubToken}, 0600)
		old := antigravityCommand
		t.Cleanup(func() { antigravityCommand = old })
		antigravityCommand = func(_ context.Context, bin string, args ...string) ([]byte, error) {
			joined := strings.Join(args, " ")
			switch {
			case strings.HasSuffix(bin, "/ps"):
				return []byte(fmt.Sprintf("4242 %d /Applications/Antigravity.app/Contents/Resources/bin/language_server %s\n", os.Getuid(), antigravityHubPS)), nil
			case strings.Contains(joined, "LISTEN"):
				return []byte(fmt.Sprintf("p4242\nu%d\nn127.0.0.1:%d\n", os.Getuid(), port)), nil
			case strings.Contains(joined, "ESTABLISHED"):
				for i := 0; i < 20 && local.Load() == 0; i++ {
					time.Sleep(10 * time.Millisecond)
				}
				return []byte(fmt.Sprintf("n127.0.0.1:%d->127.0.0.1:%d\n", port, local.Load())), nil
			}
			return nil, errors.New("unexpected command")
		}
		productionConsent(t, "antigravity", true)
		return lcDriver{at: now, source: "native:antigravity", refresh: lcRefreshNative, fault: s.setFault}
	}
}

// lcZCode: ZCode Desktop's sign-in (D369) or provider file (G3-21). The engine refreshes the scope of
// the route it selected; a refresh that defers (reader busy, the route changed) is followed by the
// next one, as the scheduler does.
func lcZCode(login bool, providerFile string) func(t *testing.T) lcDriver {
	return func(t *testing.T) lcDriver {
		isolateHome(t)
		t.Setenv("Z_AI_API_KEY", "")
		t.Setenv("MODELPLAN_HISTORY", "off")
		home, _ := os.UserHomeDir()
		if login {
			writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
		}
		if providerFile != "" {
			writeZCodeProviders(t, home, providerFile)
		}
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(zcodeQuotaBody))
		}))
		t.Cleanup(srv.Close)
		old := nativeClient
		t.Cleanup(func() { nativeClient = old })
		nativeClient = readerFixtureClient(t, srv, "api.z.ai", "open.bigmodel.cn")
		if login {
			grantZCodeLogin(t)
			grantZCodeKeychain(t, "allow")
		}
		refresh := func(_ Paths, at time.Time) error {
			var err error
			for attempt := 0; attempt < 3; attempt++ {
				p := lcPaths(cacheOf(t))
				scope := consent.ScopeZaiAccountUsageAPIKey
				if zaiScopeMatches(p, consent.ScopeZaiAccountUsageSavedLogin) {
					scope = consent.ScopeZaiAccountUsageSavedLogin
				}
				err = ExecuteScopeRefresh(context.Background(), p, scope, at)
				if !errors.Is(err, consent.ErrReaderBusy) {
					return err
				}
			}
			return err
		}
		return lcDriver{at: time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC), source: "native:zai", refresh: refresh, fault: lcHTTPFaults(t)}
	}
}

func lcCodex(t *testing.T) lcDriver {
	isolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "off")
	t.Setenv("MODELPLAN_IDENTITY", "")
	good, _ := fakeCodex(t, acctResponse)
	bad := failingCodex(t)
	bin := good
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "codex", true, "native:codex", BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	return lcDriver{at: acctNow, source: "codex-account", refresh: func(p Paths, at time.Time) error {
		return RefreshCodexAccount(context.Background(), p.Cache, bin, at)
	}, fault: func(f lcFault) {
		bin = good
		if f != "" {
			bin = bad
		}
	}}
}

// The cache directory of the running case (the restart keeps it).
var lcCaches sync.Map

func cacheOf(t *testing.T) string {
	v, _ := lcCaches.Load(t.Name())
	s, _ := v.(string)
	return s
}

// lcCases: every reader this package runs, by sign-in or credential shape.
var lcCases = []lcCase{
	{tool: "claude", shape: "saved login (credentials file)", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcManaged("claude")},
	{tool: "claude", shape: "saved login (synthetic app credential broker)", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcClaudeBroker},
	{tool: "cursor", shape: "saved login (state database)", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcManaged("cursor")},
	{tool: "gemini", shape: "saved login (OAuth file)", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcManaged("gemini")},
	{tool: "grok", shape: "saved login", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcManaged("grok")},
	{tool: "kimi", shape: "saved login", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcManaged("kimi")},
	{tool: "zai", shape: "API key (Z_AI_API_KEY)", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcLegacyHTTP("zai")},
	{tool: "zai", shape: "ZCode sign-in, no provider file", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcZCode(true, "")},
	{tool: "zai", shape: "ZCode sign-in, keyless provider file (G3-158)", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcZCode(true, zcodeStaleProviderFiles["no_selection"]), knownFail: "#1348 (b8-owner-6)"},
	{tool: "zai", shape: "ZCode provider file with a Coding Plan key", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcZCode(false, zcodeTemplateProvider), knownFail: "never on its own: G3-21 keeps the numbers hidden from a provider-file rewrite until the read due at once settles the key; the ring and its reason stay (b8-owner-61, b8_owner_61_zcode_vanish_test.go)"},
	{tool: "minimax", shape: "API key", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcLegacyHTTP("minimax")},
	{tool: "opencodego", shape: "API key", faults: []lcFault{lcTimeout, lcHTTP5xx}, setup: lcLegacyHTTP("opencodego")},
	{tool: "antigravity", shape: "language server flags, GetUserStatus", faults: []lcFault{lcHTTP5xx, lcNetwork}, setup: lcAntigravityFlags("")},
	{tool: "antigravity", shape: "hub descriptor (2.34), GetUserStatus", faults: []lcFault{lcHTTP5xx, lcNetwork}, setup: lcAntigravityHub("")},
	{tool: "antigravity", shape: "hub descriptor (2.34), quota summary groups", faults: []lcFault{lcHTTP5xx, lcNetwork}, setup: lcAntigravityHub(antigravitySummaryFixture)},
	{tool: "antigravity", shape: "hub descriptor (2.34), weekly-only quota summary", faults: []lcFault{lcHTTP5xx, lcNetwork}, setup: lcAntigravityHub(`{"response":{"groups":[
		{"displayName":"Claude and GPT models","buckets":[{"window":"weekly","remainingFraction":0.37,"resetTime":"2026-10-20T00:39:54Z"}]},
		{"displayName":"Gemini 4 Argon","buckets":[{"window":"weekly","remaining":{"case":"remainingFraction","value":0.8}}]}]}}`)},
	{tool: "kiro", shape: "ACP runtime", faults: []lcFault{lcRPCError}, setup: lcKiro},
	{tool: "copilot", shape: "runtime getQuota", faults: []lcFault{lcRPCError}, setup: lcCopilot},
	{tool: "codex", shape: "app-server account/rateLimits", faults: []lcFault{lcRPCError}, setup: lcCodex},
}

// lcGaps: shapes the readers support that have no synthetic fixture yet. TestLifecycleCoverageTable
// fails when a reader has neither a case nor a gap entry.
var lcGaps = []struct{ tool, shape, why string }{
	{"claude", "saved login in the macOS Keychain only", "the synthetic broker is covered above; a real macOS Keychain prompt still needs owner-side evidence"},
	{"gemini", "token refresh scope (D232)", "no lifecycle fixture for the refresh-token exchange"},
	{"kimi", "API key (KIMI_API_KEY)", "no lifecycle fixture"},
	{"deepseek", "API key (DEEPSEEK_API_KEY), balance only", "the harness asserts quota windows; a prepaid balance has none"},
	{"zai", "ZCode sign-in, BigModel (China) family", "no lifecycle fixture"},
	{"zai", "manual key pasted in Settings", "no lifecycle fixture"},
	{"codex", "local history only (no account route)", "no account reading to retain"},
	{"codexbar", "every CodexBar-backed provider", "the CodexBar helper fixture has no failure mode"},
}

// lcRestart clears what an engine keeps only in memory; the cache folder stays.
func lcRestart() {
	zcodeKeylessMu.Lock()
	zcodeKeylessMemo = map[string]zcodeKeylessEntry{}
	zcodeKeylessMu.Unlock()
	zcodeStampMemo.Range(func(k, _ any) bool { zcodeStampMemo.Delete(k); return true })
	cacheMemo.Lock()
	cacheMemo.m = nil
	cacheMemo.Unlock()
	rolloutMemoMu.Lock()
	rolloutMemo = map[string]rolloutMemoEntry{}
	rolloutMemoMu.Unlock()
	codexMemory.Lock()
	codexMemory.memo = nil
	codexMemory.Unlock()
	geminiTokens.Lock()
	geminiTokens.values = map[string]geminiToken{}
	geminiTokens.Unlock()
	geminiProjects.Lock()
	geminiProjects.values = map[string]geminiProject{}
	geminiProjects.Unlock()
	lcElapse()
}

// lcElapse drops the in-process attempt gates, which hold wall-clock times: between two steps of
// this timeline more than their floor has passed. The persisted gates still apply.
func lcElapse() {
	for _, m := range []*sync.Map{&copilotAttempts, &antigravityAttempts, &zaiConfigAttempts, &ampAttempts} {
		m.Range(func(k, _ any) bool { m.Delete(k); return true })
	}
}

// lcRewrite: the tool writes its files again with the same content (a new modification time).
// Every file under HOME except ModelPlan's own consent store, and every profile root a grant names.
func lcRewrite(t *testing.T, p Paths) {
	t.Helper()
	home, _ := os.UserHomeDir()
	roots := []string{home}
	if p.ReaderAccess != nil {
		for _, g := range p.ReaderAccess.Grants {
			for _, profile := range g.Profiles {
				roots = append(roots, profile.Root)
				if profile.AccountFile != "" {
					roots = append(roots, profile.AccountFile)
				}
			}
		}
	}
	skip := filepath.Dir(consent.Path())
	later := time.Now().Add(2 * time.Second)
	seen := map[string]bool{}
	for _, root := range roots {
		_ = filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
			if err != nil || seen[path] {
				return nil
			}
			seen[path] = true
			if info.IsDir() && path == skip {
				return filepath.SkipDir
			}
			if !info.Mode().IsRegular() {
				return nil
			}
			b, err := os.ReadFile(path)
			if err != nil {
				return nil
			}
			if err := os.WriteFile(path, b, info.Mode().Perm()); err != nil {
				t.Fatalf("rewrite %s: %v", filepath.Base(path), err)
			}
			_ = os.Chtimes(path, later, later)
			return nil
		})
	}
}

// lcObserve is one step's report and rows for the case's tool.
type lcObserve struct {
	account   *Account
	sources   []SourceStatus
	row       *rows.Row
	rowsErr   error
	projected rows.Projection
}

func lcObserveAt(p Paths, tool, source string, at time.Time) lcObserve {
	r := ReadPermitted(p, at)
	var o lcObserve
	for i := range r.Accounts {
		a := &r.Accounts[i]
		if lcAccountOf(*a, tool, source) {
			o.account = a
		}
	}
	for _, s := range r.Sources {
		if s.Source == source {
			o.sources = append(o.sources, s)
		}
	}
	in := rows.Input{Now: at, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: tool, Generation: 1, State: rows.ConsentAllowed}}}
	AppendManagedRows(&in, p)
	lcAppendReportRows(&in, r, tool, source)
	o.projected = rows.Build(in)
	o.rowsErr = rows.Validate(in, o.projected)
	for i := range o.projected.Rows {
		if o.projected.Rows[i].ID == tool {
			o.row = &o.projected.Rows[i]
		}
	}
	return o
}

// lcAccountOf: the report account the case's source produced (Claude's saved login reports as
// claude-code; Codex's account route as codex via codex-account, apart from its local history).
func lcAccountOf(a Account, tool, source string) bool {
	if source == "codex-account" {
		return a.Source == "codex" && a.Via == "codex-account"
	}
	return a.Source == source || rows.CanonicalTool(a.Source) == tool
}

// lcAppendReportRows mirrors appserver's appendReportRows (shared_rows.go) for the one account
// and source under test, so the rows see what the app-server would hand them.
func lcAppendReportRows(in *rows.Input, r Report, tool, source string) {
	for _, p := range in.Profiles {
		if p.ToolID == tool {
			return // managed: AppendManagedRows already supplied the facts
		}
	}
	route := map[string]rows.Route{"zai": rows.RouteAPIKeyAPI, "minimax": rows.RouteAPIKeyAPI, "opencodego": rows.RouteAPIKeyAPI,
		"antigravity": rows.RouteRuntimeRPC, "kiro": rows.RouteRuntimeRPC, "copilot": rows.RouteRuntimeRPC, "codex": rows.RouteRuntimeRPC}[tool]
	for _, s := range r.Sources {
		if s.Source == source {
			in.Sources = append(in.Sources, rows.SourceState{ToolID: tool, Source: s.Source, Status: s.Status, ErrorCode: s.ErrorCode})
		}
	}
	for index, a := range r.Accounts {
		if !lcAccountOf(a, tool, source) {
			continue
		}
		key := fmt.Sprintf("report:%s:%d", a.Source, index)
		value := rows.AccountInput{ToolID: tool, ProfileKey: key, Source: a.Source, Route: route, PlanID: a.Plan, Beta: a.Beta, ResetCards: a.ResetCards}
		if a.Subscription != nil && a.Subscription.Status == "verified" {
			ref := a.Subscription.Ref
			value.SubscriptionRef = &ref
		}
		for _, w := range a.Windows {
			source := rows.WindowSourceOther
			switch route {
			case rows.RouteRuntimeRPC:
				source = rows.WindowSourceRuntime
			case rows.RouteAPIKeyAPI:
				source = rows.WindowSourceAPIKey
			}
			raw := rows.WindowInput{Source: source, Kind: w.Kind, Limit: w.Limit, ModelIDs: w.ModelIDs, Pool: a.Pool, ResetMode: w.ResetMode, RemainingPercent: w.RemainingPercent, ResetsAt: w.ResetsAt, ObservedAt: readerTime(w.ObservedAt)}
			if w.WindowMinutes > 0 {
				d := int64(w.WindowMinutes) * 60
				raw.DurationSeconds = &d
			}
			value.Windows = append(value.Windows, raw)
		}
		profile := rows.ProfileState{ToolID: tool, ProfileKey: key, LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: readerTime(a.ObservedAt), WithinFreshness: !a.Stale}
		if profile.ObservedAt != nil {
			until := profile.ObservedAt.Add(time.Hour)
			profile.FreshUntil = &until
		}
		for _, s := range r.Sources {
			if s.Source == source && s.ErrorCode != "" {
				profile.LatestAttempt = rows.AttemptResultFailed
				profile.LastFailure = &rows.FailureInput{Code: s.ErrorCode, At: readerTime(r.EvaluatedAt)}
			}
		}
		in.Accounts = append(in.Accounts, value)
		in.Profiles = append(in.Profiles, profile)
	}
}

var lcPeriodLabels = map[string]bool{"Session": true, "Daily": true, "Weekly": true, "Monthly": true}

// lcPeriodViolations (b8-owner-1): a window shown by its period alone (its rows label is the role's,
// or it is an unnamed "other" limit, which the widget card heads with its role) is the plan's main
// limit for that period, so an account never shows two of them for the same period.
func lcPeriodViolations(row *rows.Row) []string {
	var out []string
	for _, a := range row.Accounts {
		seen := map[rows.Role]string{}
		for _, w := range a.Windows {
			byPeriod := lcPeriodLabels[w.Label.EN] || w.LimitKey == "other" && w.ModelScope == nil
			if !byPeriod || w.Role == rows.RoleOther {
				continue
			}
			if other, dup := seen[w.Role]; dup {
				out = append(out, fmt.Sprintf("two %s windows labelled by period alone (%s, %s): one of them is not the main limit", w.Role, other, w.ID))
			}
			seen[w.Role] = w.ID
		}
	}
	return out
}

// lcCheck returns what is wrong with one step. wantStale: the step follows a failed read.
func lcCheck(o lcObserve, wantStale bool) []string {
	var out []string
	a := o.account
	switch {
	case a == nil || len(a.Windows) == 0:
		out = append(out, fmt.Sprintf("the subscription disappeared from the report (sources %+v)", o.sources))
	case wantStale && !a.Stale && !a.retained:
		out = append(out, "after a failed read the reading is not marked stale")
	case !wantStale && (a.Stale || a.retained):
		out = append(out, "a current reading is marked stale")
	}
	for _, s := range o.sources {
		if s.Status == "missing" {
			out = append(out, fmt.Sprintf("source says %q (%s) after a reading", s.Status, s.Reason))
		}
	}
	if o.rowsErr != nil {
		out = append(out, "rows contract: "+o.rowsErr.Error())
	}
	if o.row == nil {
		return append(out, "no row for the tool")
	}
	if wantStale && o.row.State == rows.StateFresh {
		out = append(out, "after a failed read the row says fresh")
	}
	if o.row.Reason.Code == rows.CodeNotReadYet {
		out = append(out, "row reason is not_read_yet (\"Waiting for the first reading\") after a reading")
	}
	windows := 0
	for _, acc := range o.row.Accounts {
		windows += len(acc.Windows)
	}
	if windows == 0 {
		out = append(out, fmt.Sprintf("row shows no window (state %s, reason %s)", o.row.State, o.row.Reason.Code))
	}
	return append(out, lcPeriodViolations(o.row)...)
}

// lcRun drives one case through the lifecycle and returns every violation, step by step.
func lcRun(t *testing.T, c lcCase, fault lcFault) []string {
	t.Helper()
	d := c.setup(t)
	cache := t.TempDir()
	lcCaches.Store(t.Name(), cache)
	t.Cleanup(func() { lcCaches.Delete(t.Name()) })
	t.Cleanup(lcRestart)
	var out []string
	step := func(name string, minutes int, wantStale bool) {
		for _, v := range lcCheck(lcObserveAt(lcPaths(cache), c.tool, d.source, d.at.Add(time.Duration(minutes)*time.Minute)), wantStale) {
			out = append(out, name+": "+v)
		}
	}
	refresh := func(name string, minutes int) {
		lcElapse()
		// A failed read may return its error (Codex does); what it leaves behind is checked below.
		if err := d.refresh(lcPaths(cache), d.at.Add(time.Duration(minutes)*time.Minute)); err != nil && name != "failed read" {
			out = append(out, fmt.Sprintf("%s: refresh: %v", name, err))
		}
	}
	refresh("first read", 0)
	first := lcObserveAt(lcPaths(cache), c.tool, d.source, d.at.Add(time.Minute))
	if first.account == nil || len(first.account.Windows) == 0 {
		t.Fatalf("fixture: the first read gave no reading (sources %+v)", first.sources)
	}
	step("first read", 1, false)
	lcRewrite(t, lcPaths(cache))
	step("files rewritten", 2, false)
	lcRestart()
	step("engine restarted", 3, false)
	refresh("read after restart", 10)
	step("read after restart", 11, false)
	d.fault(fault)
	refresh("failed read", 30)
	step("after a failed read", 31, true)
	lcRestart()
	step("restart after a failed read", 32, true)
	d.fault("")
	refresh("recovery", 60)
	step("recovered", 61, false)
	return out
}

const lcPeriodMark = "labelled by period alone"

func lcVerdict(t *testing.T, kind, known string, violations []string) {
	t.Helper()
	switch {
	case known != "" && len(violations) > 0:
		t.Logf("known %s failure until %s lands:\n  %s", kind, known, strings.Join(violations, "\n  "))
	case known != "":
		t.Logf("%s passes now: drop %q from lcCases and regenerate the coverage table", kind, known)
	case len(violations) > 0:
		t.Errorf("%s violations:\n  %s", kind, strings.Join(violations, "\n  "))
	}
}

func TestLifecycleEveryReader(t *testing.T) {
	for _, c := range lcCases {
		for _, fault := range c.faults {
			c, fault := c, fault
			t.Run(c.tool+"/"+c.shape+"/"+string(fault), func(t *testing.T) {
				var lifecycle, period []string
				for _, v := range lcRun(t, c, fault) {
					if strings.Contains(v, lcPeriodMark) {
						period = append(period, v)
					} else {
						lifecycle = append(lifecycle, v)
					}
				}
				lcVerdict(t, "lifecycle", c.knownFail, lifecycle)
				lcVerdict(t, "period label", c.knownPeriod, period)
			})
		}
	}
}

// TestLifecycleCoverageTable keeps testdata/lifecycle-coverage.md equal to the cases and gaps above,
// and fails when a reader has neither. Regenerate: MODELPLAN_UPDATE_LIFECYCLE=1 go test -run TestLifecycleCoverageTable
func TestLifecycleCoverageTable(t *testing.T) {
	covered := map[string]bool{}
	for _, c := range lcCases {
		covered[c.tool] = true
	}
	for _, g := range lcGaps {
		covered[g.tool] = true
	}
	var readers []string
	for id := range nativeReaders {
		readers = append(readers, id)
	}
	readers = append(readers, "codex", "codexbar")
	sort.Strings(readers)
	for _, id := range readers {
		if !covered[id] {
			t.Errorf("reader %s has no lifecycle case and no gap entry", id)
		}
	}
	var b strings.Builder
	b.WriteString("<!-- Generated by TestLifecycleCoverageTable (lifecycle_harness_test.go); do not edit. -->\n")
	b.WriteString("# Reader lifecycle coverage (D506)\n\n")
	b.WriteString("Each case runs: first read, files rewritten unchanged, engine restart, read, transient failure, restart, recovery.\n\n")
	b.WriteString("| Reader | Shape | Faults | Status |\n|---|---|---|---|\n")
	for _, c := range lcCases {
		faults := make([]string, len(c.faults))
		for i, f := range c.faults {
			faults[i] = string(f)
		}
		var known []string
		if c.knownFail != "" {
			known = append(known, "lifecycle until "+c.knownFail)
		}
		if c.knownPeriod != "" {
			known = append(known, "period labels until "+c.knownPeriod)
		}
		status := "covered"
		if len(known) > 0 {
			status = "known failure: " + strings.Join(known, "; ")
		}
		fmt.Fprintf(&b, "| %s | %s | %s | %s |\n", c.tool, c.shape, strings.Join(faults, ", "), status)
	}
	for _, g := range lcGaps {
		fmt.Fprintf(&b, "| %s | %s | none | gap: %s |\n", g.tool, g.shape, g.why)
	}
	path := filepath.Join("testdata", "lifecycle-coverage.md")
	if os.Getenv("MODELPLAN_UPDATE_LIFECYCLE") == "1" {
		if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != b.String() {
		t.Fatalf("%s is out of date; run MODELPLAN_UPDATE_LIFECYCLE=1 go test -run TestLifecycleCoverageTable ./internal/quota/", path)
	}
}
