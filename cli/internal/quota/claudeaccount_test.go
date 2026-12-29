package quota

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/keychain"
	"github.com/modelplan/modelplan/cli/internal/netproxy"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestClaudeSavedResets(t *testing.T) {
	const one = `{"resets_left":1,"paused":false,"ends_at":"2026-10-27T13:00:00Z"}`
	const two = `{"resets_left":2,"resets_total":2,"paused":false,"usable_now":false,"starts_at":"2026-10-27T12:00:00Z","ends_at":"2026-10-27T14:00:00+01:00","id":"handle-canary"}`
	for _, tc := range []struct {
		name, block string
		want        int
	}{
		{"missing", "", 0},
		{"unreadable", `,"cedar_ember":{"eligible":true,"grants":{}}`, 0},
		{"ineligible", `,"cedar_ember":{"eligible":false,"grants":[` + one + `]}`, 0},
		{"one", `,"cedar_ember":{"eligible":true,"grants":[` + one + `]}`, 1},
		{"two", `,"cedar_ember":{"eligible":true,"grants":[` + two + `]}`, 2},
		{"mixed", `,"cedar_ember":{"eligible":true,"grants":[` + one + `,` + two + `,
			{"resets_left":1,"paused":true},{"resets_left":0,"paused":false},
			{"resets_left":1,"paused":false,"starts_at":"2026-10-27T12:00:01Z"},
			{"resets_left":1,"paused":false,"ends_at":"2026-10-27T12:00:00Z"},
			{"resets_left":1,"paused":false,"ends_at":"invalid"},{"resets_left":1},
			{"resets_left":-1,"paused":false},{"resets_left":2,"resets_total":1,"paused":false},
			{"resets_left":1,"paused":false,"starts_at":null,"ends_at":null}]}`, 4},
		{"too many resets", `,"cedar_ember":{"eligible":true,"grants":[` + one + `,{"resets_left":50,"paused":false}]}`, 0},
		{"too many grants", `,"cedar_ember":{"eligible":true,"grants":[` + strings.Repeat("null,", 200) + one + `]}`, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := `{"five_hour":{"utilization":20,"resets_at":"2026-10-27T16:00:00Z"}` + tc.block + "}"
			got := (claudeAdapter{}).ParseWindows([]byte(body), claudeTestNow)
			if got.Status != "ok" || len(got.Windows) != 1 {
				t.Fatal("lost usage window")
			}
			if tc.want == 0 {
				if got.Cards != nil {
					t.Fatal("unexpected inventory")
				}
				return
			}
			if len(got.Cards) == 0 || got.Cards[0].Kind != "full" || !got.Cards[0].ExpiresAt.Equal(claudeTestNow.Add(time.Hour)) {
				t.Fatal("missing expiry")
			}
			facts := accountResetFacts(rows.ResetCardClaudeAccount, got.Cards, claudeTestNow, claudeTestNow)
			if *facts.Count != tc.want || len(facts.Items) != tc.want || facts.State != rows.ResetCardComplete {
				t.Fatalf("wrong inventory: %+v", facts)
			}
			remaining := liveCards(got.Cards, claudeTestNow.Add(time.Hour))
			if tc.name == "mixed" {
				if len(remaining) != 1 || remaining[0].ExpiresAt != nil || *remaining[0].Count != 1 {
					t.Fatal("lost open expiry")
				}
			} else if len(remaining) != 0 {
				t.Fatal("expired cards kept")
			}
		})
	}
}

func TestClaudeSavedResetsReading(t *testing.T) {
	p := claudeTestPaths(t)
	status, paths := 200, []string{}
	claudeTestServer(t, &status, &paths, `{"five_hour":{"utilization":20,"resets_at":"2026-10-27T16:00:00Z"},
		"cedar_ember":{"eligible":true,"grants":[{"id":"handle-canary","resets_left":2,"paused":false,"ends_at":"2026-10-27T12:30:00Z"}]}}`)
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(readerPath(p.Cache, "claude"))
	if err != nil || strings.Contains(string(b), "handle-canary") {
		t.Fatal("unsafe or missing cache")
	}
	var report Report
	applyManaged(&report, p, "claude", claudeTestNow)
	if len(report.Accounts) != 1 || len(report.Accounts[0].Cards) != 1 || *report.Accounts[0].Cards[0].Count != 2 {
		t.Fatal("missing cards in report")
	}
	a := report.Accounts[0]
	input := managedRowsAccount("claude", "profile", &a, p.Cache, claudeTestNow, false)
	if input.ResetCards == nil || *input.ResetCards.Count != 2 || input.ResetCards.Sources[0].Source != rows.ResetCardClaudeAccount {
		t.Fatal("missing row facts")
	}
}

var claudeTestNow = time.Date(2026, 10, 27, 12, 0, 0, 0, time.UTC)

func claudeTestPaths(t *testing.T) Paths {
	t.Helper()
	isolateHome(t)
	for _, name := range []string{"MODELPLAN_READERS", "MODELPLAN_NATIVE", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
		t.Setenv(name, "")
	}
	p := nativePaths(t)
	// Fixtures are dated around claudeTestNow; the wall clock the expiry is checked against
	// follows them (restored after the test).
	oldClock := claudeClock
	claudeClock = func() time.Time { return claudeTestNow }
	t.Cleanup(func() { claudeClock = oldClock })
	root := filepath.Join(t.TempDir(), "claude")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CLAUDE_CONFIG_DIR", root)
	accountFile := filepath.Join(root, ".claude.json")
	if err := os.WriteFile(accountFile, []byte(`{"oauthAccount":{"accountUuid":"synthetic-account-001","organizationUuid":"synthetic-org-001"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	p.ReaderAccess = &ReaderAccess{Grants: map[string]ReaderGrant{"claude": {Generation: "synthetic-grant-1", SavedLogin: true, Profiles: []ReaderProfile{{Root: root, AccountFile: accountFile}}}}}
	writeClaudeCredential(t, root, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))
	return p
}

func writeClaudeCredential(t *testing.T, root, token string, expiry time.Time) {
	t.Helper()
	v := map[string]any{"claudeAiOauth": map[string]any{"accessToken": token, "expiresAt": expiry.UnixMilli(), "scopes": []string{"user:profile"}, "subscriptionType": "max", "refreshToken": "synthetic-refresh-must-never-be-used"}}
	b, _ := json.Marshal(v)
	if err := os.WriteFile(filepath.Join(root, ".credentials.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func claudeCredentialJSON(t *testing.T, token string, expiry time.Time) []byte {
	t.Helper()
	v := map[string]any{"claudeAiOauth": map[string]any{"accessToken": token, "expiresAt": expiry.UnixMilli(), "scopes": []string{"user:profile"}, "subscriptionType": "max", "refreshToken": "synthetic-refresh-must-never-be-used"}}
	b, _ := json.Marshal(v)
	return b
}

func claudeTestServer(t *testing.T, status *int, paths *[]string, usage ...string) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*paths = append(*paths, r.URL.Path)
		if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer synthetic-access-token" || r.Header.Get("anthropic-beta") != "oauth-2025-04-20" {
			t.Error("incorrect usage authentication")
		}
		if r.URL.Path == "/api/oauth/usage" && *status != 200 {
			w.Header().Set("Retry-After", "7200")
			w.WriteHeader(*status)
			_, _ = w.Write([]byte("synthetic-secret-error"))
			return
		}
		name := ""
		switch r.URL.Path {
		case "/api/oauth/profile":
			if r.URL.RawQuery != "" {
				t.Error("unexpected profile query")
			}
			name = "profile.json"
		case "/api/oauth/usage":
			if r.URL.RawQuery != "cedar_ember=1" {
				t.Error("missing reset inventory query")
			}
			if len(usage) > 0 {
				_, _ = w.Write([]byte(usage[0]))
				return
			}
			name = "usage.json"
		default:
			t.Error("unexpected endpoint")
			w.WriteHeader(400)
			return
		}
		b, err := os.ReadFile(filepath.Join("testdata", "claude-account", name))
		if err != nil {
			t.Error(err)
			w.WriteHeader(500)
			return
		}
		_, _ = w.Write(b)
	}))
	oldHost, oldClient := claudeOAuthHost, nativeClient
	nativeClient = readerFixtureClient(t, srv, "api.anthropic.com")
	t.Cleanup(func() { srv.Close(); claudeOAuthHost, nativeClient = oldHost, oldClient })
}

func TestD726_ClaudeUsageReplay(t *testing.T) {
	const weekly = `"resets_at":"2026-10-30T12:00:00Z"`
	const spend = `"extra_usage":{"is_enabled":true,"used_credits":4250,"monthly_limit":null,"currency":"USD"}`
	for _, tt := range []struct {
		name, body string
		total      []float64
		amount     *float64
	}{
		{"legacy", `{"five_hour":{"utilization":20},"seven_day":{"utilization":40,` + weekly + `}}`, []float64{20, 40}, nil},
		{"list totals", `{"limits":[{"kind":"session","percent":20},{"kind":"weekly_all","percent":40,` + weekly + `}]}`, []float64{20, 40}, nil},
		{"mixed totals", `{"five_hour":{"utilization":9},"seven_day":{"utilization":40,` + weekly + `},"limits":[{"kind":"session","percent":20}]}`, []float64{20, 40}, nil},
		{"unknown list", `{"five_hour":null,"seven_day":null,"limits":[{"kind":"new_pool","percent":70}]}`, nil, nil},
		{"uncapped amount", `{"five_hour":null,"seven_day":null,"limits":[],` + spend + `}`, nil, ptr(42.5)},
		{"uncapped zero", `{"extra_usage":{"is_enabled":true,"used_credits":0,"monthly_limit":null,"currency":"USD"}}`, nil, ptr(0)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := claudeTestPaths(t)
			status, paths := 200, []string{}
			claudeTestServer(t, &status, &paths, tt.body)
			if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
				t.Fatal(err)
			}
			s, err := loadReaderState(p.Cache, "claude")
			if err != nil || len(s.Entries) != 1 {
				t.Fatalf("Claude cache: %v, %+v", err, s)
			}
			entry := s.Entries[0]
			if tt.total == nil && tt.amount == nil {
				if entry.Status != "unsupported_schema" || entry.Account != nil {
					t.Fatalf("unknown list published a successful capture: %+v", entry)
				}
				return
			}
			report := Report{}
			applyManaged(&report, p, "claude", claudeTestNow)
			if entry.Status != "ok" || len(report.Accounts) != 1 {
				t.Fatalf("response unavailable: %+v, %+v", entry, report)
			}
			windows := report.Accounts[0].Windows
			if tt.amount != nil {
				if len(windows) != 1 || windows[0].Kind != "spend" || windows[0].UsedUSD == nil ||
					*windows[0].UsedUSD != *tt.amount || windows[0].LimitUSD != nil || windows[0].UsedPercent != nil {
					t.Fatalf("uncapped spend = %+v", windows)
				}
				return
			}
			if len(windows) != len(tt.total) {
				t.Fatalf("quota windows = %+v", windows)
			}
			for i, w := range windows {
				if w.UsedPercent == nil || *w.UsedPercent != tt.total[i] {
					t.Errorf("window %d = %+v, want %g%%", i, w, tt.total[i])
				}
			}
			if windows[0].Kind != "five_hour" || windows[1].Kind != "weekly" || windows[1].ResetsAt == nil ||
				!windows[1].ResetsAt.Equal(time.Date(2026, 10, 30, 12, 0, 0, 0, time.UTC)) {
				t.Errorf("window identities or weekly reset changed: %+v", windows)
			}
		})
	}
}

func TestClaudeAccountReadBudgetCadenceAndCache(t *testing.T) {
	p := claudeTestPaths(t)
	status := 200
	paths := []string{}
	claudeTestServer(t, &status, &paths)
	if !NativeDue(p, claudeTestNow) {
		t.Fatal("initial read not due")
	}
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	if strings.Join(paths, " ") != "/api/oauth/profile /api/oauth/usage" {
		t.Fatal(paths)
	}
	s, err := loadReaderState(p.Cache, "claude")
	if err != nil {
		t.Fatal(err)
	}
	a := s.Entries[0].Account
	if a == nil || a.Plan != "Max" || len(a.Windows) != 5 || a.Subscription == nil || a.Credits != nil {
		t.Fatalf("unexpected initial account: %+v", a)
	}
	if a.Windows[2].Limit != "Opus" || a.Windows[2].Kind != "weekly" || *a.Windows[4].UsedUSD != 12.5 || *a.Windows[4].LimitUSD != 50 {
		t.Fatal("window mapping")
	}
	if NativeDue(p, claudeTestNow.Add(4*time.Minute)) {
		t.Fatal("five minute floor bypassed")
	}
	if err := RefreshNative(context.Background(), p, claudeTestNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if len(paths) != 2 {
		t.Fatal("early read made requests")
	}
	if err := RefreshNative(context.Background(), p, claudeTestNow.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if strings.Join(paths[2:], " ") != "/api/oauth/usage" {
		t.Fatal(paths)
	}
	s, _ = loadReaderState(p.Cache, "claude")
	a = s.Entries[0].Account
	if a.Credits != nil {
		t.Fatal("unverified prepaid mapping exposed a balance")
	}
	// A cache projection works after tool files disappear, without a consent
	// callback, HTTP, process launch or refreshed capture timestamp.
	root := p.ReaderAccess.Grants["claude"].Profiles[0].Root
	if err := os.RemoveAll(root); err != nil {
		t.Fatal(err)
	}
	p.ReaderAccess = nil
	r := Report{}
	applyManaged(&r, p, "claude", claudeTestNow.Add(5*time.Hour))
	if len(r.Accounts) != 1 || len(r.Accounts[0].Windows) != 4 || !r.Accounts[0].ObservedAt.Equal(claudeTestNow.Add(5*time.Minute)) || len(paths) != 3 {
		t.Fatal("cache read touched tool or retained reset window")
	}
	assertClaudeCachePrivate(t, p.Cache)
}

func TestClaudeFailuresRetainReadingAndBackoff(t *testing.T) {
	p := claudeTestPaths(t)
	status := 200
	paths := []string{}
	claudeTestServer(t, &status, &paths)
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	status = 429
	if err := RefreshNative(context.Background(), p, claudeTestNow.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	s, _ := loadReaderState(p.Cache, "claude")
	if s.Entries[0].Status != "rate-limited" || s.Entries[0].Account == nil || !s.Entries[0].Account.ObservedAt.Equal(claudeTestNow) || !s.NextAttemptAt.Equal(claudeTestNow.Add(125*time.Minute)) {
		t.Fatal("failed read changed capture or ignored Retry-After")
	}
	if NativeDue(p, claudeTestNow.Add(124*time.Minute)) {
		t.Fatal("backoff ignored")
	}
	assertClaudeCachePrivate(t, p.Cache)
}

func TestClaudeAdmissionAndUnsupportedLoginsMakeNoRequests(t *testing.T) {
	for _, mode := range []string{"nil-grant", "passive", "off", "expired", "api-key", "missing-scope", "alternate-host"} {
		t.Run(mode, func(t *testing.T) {
			p := claudeTestPaths(t)
			status := 200
			paths := []string{}
			claudeTestServer(t, &status, &paths)
			g := p.ReaderAccess.Grants["claude"]
			switch mode {
			case "nil-grant":
				p.ReaderAccess = nil
			case "passive", "off":
				t.Setenv("MODELPLAN_READERS", mode)
			case "expired":
				writeClaudeCredential(t, g.Profiles[0].Root, "synthetic-access-token", claudeTestNow.Add(-time.Minute))
			case "api-key":
				t.Setenv("ANTHROPIC_API_KEY", "synthetic-key")
			case "missing-scope":
				if err := os.WriteFile(filepath.Join(g.Profiles[0].Root, ".credentials.json"), []byte(`{"mcpOAuth":{"accessToken":"synthetic-mcp"}}`), 0o600); err != nil {
					t.Fatal(err)
				}
			case "alternate-host":
				t.Setenv("ANTHROPIC_BASE_URL", "https://synthetic.invalid")
			}
			_ = RefreshNative(context.Background(), p, claudeTestNow)
			if len(paths) != 0 {
				t.Fatal("unsupported login made request")
			}
		})
	}
}

func TestClaudeKeychainBlockedStateKeepsCapture(t *testing.T) {
	p := claudeTestPaths(t)
	status := 200
	paths := []string{}
	claudeTestServer(t, &status, &paths)
	g := p.ReaderAccess.Grants["claude"]
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	writeClaudeCredential(t, root, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))
	g.Profiles = []ReaderProfile{{Root: root}}
	g.Keychain, g.KeychainPriorGrant = true, true
	p.ReaderAccess.Grants["claude"] = g
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, ".credentials.json")); err != nil {
		t.Fatal(err)
	}
	calls := 0
	old := claudeSecurity
	claudeSecurity = func(context.Context, string, ...string) (keychain.ProcessResult, error) {
		calls++
		return keychain.ProcessResult{ExitCode: 128}, nil
	}
	t.Cleanup(func() { claudeSecurity = old })
	if err := RefreshNative(context.Background(), p, claudeTestNow.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	s, _ := loadReaderState(p.Cache, "claude")
	if s.Entries[0].Status != "denied" || s.Entries[0].NextStep != "Allow in Settings" || s.Entries[0].Account == nil || !s.Entries[0].Account.ObservedAt.Equal(claudeTestNow) {
		t.Fatal("Deny lost last good reading")
	}
	if err := RefreshNative(context.Background(), p, claudeTestNow.Add(15*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if calls != 1 || len(paths) != 2 {
		t.Fatal("background re-prompted or made HTTP call")
	}
}

func TestClaudeParserRejectsUnknownShapeAndCurrency(t *testing.T) {
	for _, body := range []string{`{}`, `{"five_hour":{"resets_at":"bad","utilization":1}}`, `{"five_hour":{"utilization":-1}}`, `{"five_hour":{"utilization":"secret"}}`} {
		var raw map[string]json.RawMessage
		_ = json.Unmarshal([]byte(body), &raw)
		if _, ok := parseClaudeUsage(raw, claudeTestNow); ok {
			t.Fatal("unsupported usage accepted")
		}
	}
	var raw map[string]json.RawMessage
	_ = json.Unmarshal([]byte(`{"five_hour":null,"seven_day":null}`), &raw)
	if ws, ok := parseClaudeUsage(raw, claudeTestNow); !ok || len(ws) != 0 {
		t.Fatal("plan without windows guessed a quota")
	}
}

func assertClaudeCachePrivate(t *testing.T, root string) {
	t.Helper()
	_ = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		b, e := os.ReadFile(path)
		if e != nil {
			return e
		}
		for _, secret := range []string{"synthetic-access-token", "synthetic-refresh", "synthetic-account-001", "synthetic-org-001", "synthetic-secret-error"} {
			if strings.Contains(string(b), secret) {
				t.Fatal("private value persisted")
			}
		}
		return nil
	})
}

func TestClaudeDoesNotForwardCredentialOnRedirect(t *testing.T) {
	isolateHome(t)
	forwarded := false
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { forwarded = true }))
	defer target.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, 302) }))
	defer srv.Close()
	old := claudeOAuthHost
	claudeOAuthHost = srv.URL
	defer func() { claudeOAuthHost = old }()
	var profile claudeOAuthProfile
	state, _, _ := claudeGet(context.Background(), srv.Client(), "/api/oauth/profile", "synthetic-token", func() bool { return true }, &profile, claudeTestNow)
	if forwarded || state == "" {
		t.Fatal("credential followed a redirect")
	}
}

func TestKeychainGrantReadsAtOnceAfterLocalFailureButKeepsTheFloor(t *testing.T) {
	p := claudeTestPaths(t)
	status := 200
	paths := []string{}
	claudeTestServer(t, &status, &paths)
	g := p.ReaderAccess.Grants["claude"]
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	g.Profiles = []ReaderProfile{{Root: root}}
	g.Keychain, g.KeychainPriorGrant = true, true
	p.ReaderAccess.Grants["claude"] = g
	interactive := []bool{}
	old := claudeSecurity
	t.Cleanup(func() { claudeSecurity = old })
	// The background attempt hits the two-second deadline while the OS prompt is open.
	claudeSecurity = func(ctx context.Context, _ string, _ ...string) (keychain.ProcessResult, error) {
		d, _ := ctx.Deadline()
		interactive = append(interactive, time.Until(d) > keychain.BackgroundTimeout)
		<-ctx.Done()
		return keychain.ProcessResult{}, ctx.Err()
	}
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	s, _ := loadReaderState(p.Cache, "claude")
	if len(s.Entries) == 0 || s.Entries[0].Status != keychain.ConfirmationNeeded {
		t.Fatal("background timeout was not latched as before", s.Entries)
	}
	// A later background attempt would return the latch without asking again. That
	// failure never reached the provider, so its back-off does not delay the read
	// that follows the user's Allow.
	claudeSecurity = func(ctx context.Context, _ string, _ ...string) (keychain.ProcessResult, error) {
		d, _ := ctx.Deadline()
		interactive = append(interactive, time.Until(d) > keychain.BackgroundTimeout)
		return keychain.ProcessResult{Output: claudeCredentialJSON(t, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	if err := KeychainGrantRead(ctx, p, "claude", claudeTestNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	s, _ = loadReaderState(p.Cache, "claude")
	remote := len(paths)
	if remote == 0 || len(s.Entries) == 0 || s.Entries[0].Account == nil {
		t.Fatal("Keychain grant waited for a local back-off", paths, s.Entries)
	}
	if len(interactive) != 2 || interactive[0] || !interactive[1] {
		t.Fatal("expected one background then one foreground Keychain attempt", interactive)
	}
	if _, err := os.Stat(filepath.Join(p.Cache, "observed", "keychain", "claude-code.json")); !os.IsNotExist(err) {
		t.Fatal("latched Keychain state survived a successful foreground read")
	}
	// The successful read's floor still holds for a repeat Allow.
	if err := KeychainGrantRead(ctx, p, "claude", claudeTestNow.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if len(paths) != remote || len(interactive) != 3 {
		t.Fatal("a repeat Keychain grant bypassed the floor", paths, interactive)
	}
	// After the floor expires, a new explicit action reuses exactly one credential
	// result for the budgeted remote operation.
	if err := KeychainGrantRead(ctx, p, "claude", claudeTestNow.Add(11*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if len(paths) == remote || len(interactive) != 4 {
		t.Fatal("due read did not reuse one credential operation", paths, interactive)
	}
	if err := KeychainGrantRead(ctx, p, "codex", claudeTestNow); err == nil {
		t.Fatal("foreground path accepted a provider without a saved-login reader")
	}
	assertClaudeCachePrivate(t, p.Cache)
}

// A failure the provider answered keeps its back-off, also for the read after Allow.
func TestKeychainGrantKeepsProviderBackoff(t *testing.T) {
	p := claudeTestPaths(t)
	status := 500
	paths := []string{}
	claudeTestServer(t, &status, &paths)
	g := p.ReaderAccess.Grants["claude"]
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	g.Profiles = []ReaderProfile{{Root: root}}
	g.Keychain, g.KeychainPriorGrant = true, true
	p.ReaderAccess.Grants["claude"] = g
	old := claudeSecurity
	t.Cleanup(func() { claudeSecurity = old })
	claudeSecurity = func(context.Context, string, ...string) (keychain.ProcessResult, error) {
		return keychain.ProcessResult{Output: claudeCredentialJSON(t, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))}, nil
	}
	if err := KeychainGrantRead(context.Background(), p, "claude", claudeTestNow); err != nil {
		t.Fatal(err)
	}
	remote := len(paths)
	if remote == 0 {
		t.Fatal("first read did not reach the provider")
	}
	if err := KeychainGrantRead(context.Background(), p, "claude", claudeTestNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if len(paths) != remote {
		t.Fatal("Keychain grant bypassed a provider back-off", paths)
	}
}

// macrev2-605-1: a canceled credential operation overlays the entry, but the provider's
// refusal still holds the next read until its deadline.
func TestKeychainGrantKeepsProviderBackoffAfterCanceledCredential(t *testing.T) {
	p := claudeTestPaths(t)
	status := 500
	paths := []string{}
	claudeTestServer(t, &status, &paths)
	g := p.ReaderAccess.Grants["claude"]
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	g.Profiles = []ReaderProfile{{Root: root}}
	g.Keychain, g.KeychainPriorGrant = true, true
	valid := claudeCredentialJSON(t, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))
	result, outcome := valid, ""
	credential := func(next string) {
		outcome, result = next, valid
		if next != "" {
			result = nil
		}
	}
	g.Credential = func(context.Context) ([]byte, string) { return append([]byte(nil), result...), outcome }
	p.ReaderAccess.Grants["claude"] = g
	if err := KeychainGrantRead(context.Background(), p, "claude", claudeTestNow); err != nil {
		t.Fatal(err)
	}
	remote := len(paths)
	if remote == 0 {
		t.Fatal("first read did not reach the provider")
	}
	credential("canceled")
	if err := KeychainGrantRead(context.Background(), p, "claude", claudeTestNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	s, _ := loadReaderState(p.Cache, "claude")
	if len(s.Entries) == 0 || s.Entries[0].CredentialReadState == "" {
		t.Fatal("cancellation did not overlay the entry", s.Entries)
	}
	credential("")
	if err := KeychainGrantRead(context.Background(), p, "claude", claudeTestNow.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if len(paths) != remote {
		t.Fatal("a canceled credential made the provider back-off bypassable", paths)
	}
}

// A cache written before localBackoff existed has no proof its failure was local, so the
// deadline stands even though the entry looks like a credential failure.
func TestKeychainGrantKeepsDeadlineWithoutRecordedProvenance(t *testing.T) {
	p := claudeTestPaths(t)
	status := 200
	paths := []string{}
	claudeTestServer(t, &status, &paths)
	g := p.ReaderAccess.Grants["claude"]
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	root := filepath.Join(home, ".claude")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	g.Profiles = []ReaderProfile{{Root: root}}
	g.Keychain, g.KeychainPriorGrant = true, true
	outcome, valid := "canceled", claudeCredentialJSON(t, "synthetic-access-token", claudeTestNow.Add(48*time.Hour))
	g.Credential = func(context.Context) ([]byte, string) {
		if outcome != "" {
			return nil, outcome
		}
		return append([]byte(nil), valid...), ""
	}
	p.ReaderAccess.Grants["claude"] = g
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	s, _ := loadReaderState(p.Cache, "claude")
	if !s.LocalBackoff || s.Failures == 0 {
		t.Fatalf("fixture needs a recorded local failure: %+v", s)
	}
	file := readerPath(p.Cache, "claude")
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var legacy map[string]any
	if err := json.Unmarshal(raw, &legacy); err != nil {
		t.Fatal(err)
	}
	delete(legacy, "localBackoff")
	raw, _ = json.Marshal(legacy)
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	outcome = ""
	if err := KeychainGrantRead(context.Background(), p, "claude", claudeTestNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if len(paths) != 0 {
		t.Fatal("a cache without provenance skipped its deadline", paths)
	}
}

func TestClaudeProfileWithdrawnBeforeReply(t *testing.T) {
	p := claudeTestPaths(t)
	withdrawn := make(chan struct{})
	grant := p.ReaderAccess.Grants["claude"]
	grant.StillValid = func() bool {
		select {
		case <-withdrawn:
			return false
		default:
			return true
		}
	}
	p.ReaderAccess.Grants["claude"] = grant
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/api/oauth/profile" {
			t.Errorf("unexpected request %s", req.URL.Path)
			return
		}
		close(withdrawn)
		_, _ = w.Write([]byte(`{"account":{"uuid":"synthetic-account-001"},"organization":{"uuid":"synthetic-org-001"}}`))
	}))
	defer srv.Close()
	old := nativeClient
	nativeClient = readerFixtureClient(t, srv, "api.anthropic.com")
	defer func() { nativeClient = old }()
	if err := RefreshNative(context.Background(), p, claudeTestNow); err == nil {
		t.Fatal("expected withdrawal to stop publication")
	}
	select {
	case <-withdrawn:
	default:
		t.Fatal("profile request never arrived")
	}
	if ref := lookupSubscription(p.Cache, "claude-oauth", "synthetic-account-001\x00synthetic-org-001"); ref != "" {
		t.Fatal("withdrawn profile left a lasting reference")
	}
}

func seedClaudeReference(t *testing.T, cache string, at time.Time) string {
	t.Helper()
	const identity = "synthetic-account-001\x00synthetic-org-001"
	ref := assignSubscription(cache, "claude-oauth", identity, at)
	if ref == "" {
		t.Fatal("missing prior reference")
	}
	return ref
}

func TestClaudeHiddenDuringProfileWithBusyConsent(t *testing.T) {
	p := claudeTestPaths(t)
	productionConsent(t, "claude", true)
	fence := consent.Capture().Fence()
	grant := p.ReaderAccess.Grants["claude"]
	grant.Publish = func(write func() error) error { return consent.Publish(fence, write) }
	p.ReaderAccess.Grants["claude"] = grant
	ref := seedClaudeReference(t, p.Cache, claudeTestNow.Add(-2*time.Hour))
	status := 200
	var paths []string
	claudeTestServer(t, &status, &paths)
	hidden := map[string]bool{}
	ctx := WithHiddenAccounts(context.Background(), p.Cache, func() map[string]bool { return hidden })
	transport := nativeClient.Transport
	nativeClient.Transport = readerFixtureRoundTripper(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/api/oauth/profile" {
			hidden[ref] = true
			held, release := make(chan struct{}), make(chan struct{})
			done := make(chan error, 1)
			go func() {
				done <- consent.Publish(fence, func() error {
					close(held)
					<-release
					return nil
				})
			}()
			select {
			case <-held:
				t.Cleanup(func() {
					close(release)
					if err := <-done; err != nil {
						t.Error(err)
					}
				})
			case err := <-done:
				t.Errorf("could not hold consent lock: %v", err)
				return nil, err
			}
		}
		return transport.RoundTrip(req)
	})
	err := refreshManaged(ctx, p, "claude", claudeTestNow)
	if !slices.Equal(paths, []string{"/api/oauth/profile"}) {
		t.Fatalf("requests for hidden account: %v", paths)
	}
	// Keep the other publication open through the final cache write as well.
	if !errors.Is(err, consent.ErrBusy) {
		t.Fatalf("expected the final publication to find the lock held: %v", err)
	}
	s, err := loadReaderState(p.Cache, "claude")
	if err != nil || len(s.Entries) != 0 {
		t.Fatalf("saved a reading for the hidden account: %+v, %v", s, err)
	}
}

func TestClaudeProfileAnswerBeforeUsageTimeoutKeepsBackoff(t *testing.T) {
	p := claudeTestPaths(t)
	productionConsent(t, "claude", true)
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	clock := claudeTestNow
	claudeClock = func() time.Time { return clock }
	var answered time.Time
	ctx := netproxy.WithAnswerObserver(context.Background(), func() { answered = clock })
	var requests []string
	client := nativeClient
	t.Cleanup(func() { nativeClient = client })
	nativeClient = &http.Client{Transport: readerFixtureRoundTripper(func(req *http.Request) (*http.Response, error) {
		requests = append(requests, req.URL.Path)
		clock = clock.Add(time.Second)
		if req.URL.Path == "/api/oauth/usage" {
			return nil, context.DeadlineExceeded
		}
		profile := claudeProfileJSON("synthetic-account-001", "synthetic-org-001")
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(profile))}, nil
	})}
	for _, wait := range []time.Duration{10 * time.Minute, 20 * time.Minute, 40 * time.Minute, time.Hour} {
		start := clock
		requests = nil
		if err := ExecuteScopeRefresh(ctx, p, scope, start); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(requests, []string{"/api/oauth/profile", "/api/oauth/usage"}) || !answered.Equal(start.Add(time.Second)) {
			t.Fatalf("requests %v, answer at %v", requests, answered)
		}
		floor := start.Add(readerFloor)
		next := start.Add(wait)
		for _, signal := range []time.Time{answered, clock} {
			p.NetworkAnsweredAt = signal
			plan, err := PlanScopeRefresh(p, scope, floor)
			if err != nil || plan.Early || !plan.At.Equal(next) || NativeDue(p, floor) {
				t.Fatalf("answer at %v, want a %v wait after timeout, got %+v, %v", signal, wait, plan, err)
			}
		}
		p.NetworkAnsweredAt = answered
		if err := ExecuteScopeRefresh(ctx, p, scope, floor); err != nil || len(requests) != 2 {
			t.Fatalf("early read: %v, %v", requests, err)
		}
		clock = next
	}
	p.NetworkAnsweredAt = clock.Add(-time.Minute)
	plan, err := PlanScopeRefresh(p, scope, p.NetworkAnsweredAt)
	if err != nil || !plan.Early || !NativeDue(p, p.NetworkAnsweredAt) {
		t.Fatalf("later answer did not end the wait: %+v, %v", plan, err)
	}
}

func TestClaudeMissingReferenceDuringConsentConflict(t *testing.T) {
	for _, changed := range []bool{false, true} {
		t.Run(map[bool]string{false: "same login", true: "changed login"}[changed], func(t *testing.T) {
			f := newClaudeSwitch(t, claudeTestPaths(t))
			t.Setenv("MODELPLAN_IDENTITY", "off")
			old, _ := f.read(t, f.first)
			if old.Account == nil || old.Account.Subscription != nil {
				t.Fatal("expected an older reading without a reference")
			}
			t.Setenv("MODELPLAN_IDENTITY", "")
			grant := f.paths.ReaderAccess.Grants["claude"]
			if changed {
				writeClaudeCredential(t, grant.Profiles[0].Root, claudeRenewedToken, f.first.Add(48*time.Hour))
				f.profile = claudeProfileJSON("synthetic-account-002", "synthetic-org-001")
			}
			f.requests = nil
			busy := true
			grant.Publish = func(write func() error) error {
				if busy && len(f.requests) == 1 {
					busy = false
					return consent.ErrBusy
				}
				return write()
			}
			f.paths.ReaderAccess.Grants["claude"] = grant
			e, in := f.read(t, f.reread)
			if busy || len(f.requests) != 1 || !strings.HasPrefix(f.requests[0], "/api/oauth/profile ") || e.Status != "unavailable" {
				t.Fatalf("reference conflict: requests %v, status %s", f.requests, e.Status)
			}
			if e.LoginChanged != changed {
				t.Fatalf("login change recorded as %v, want %v", e.LoginChanged, changed)
			}
			if changed {
				if e.Account != nil || len(in.Accounts) != 0 {
					t.Fatal("another login inherited the reading")
				}
			} else {
				requireClaudeCard(t, in, 20, f.first)
			}
		})
	}
}

func TestClaudeMissingReferenceStopsBeforeUsage(t *testing.T) {
	p := claudeTestPaths(t)
	status := 200
	var paths []string
	claudeTestServer(t, &status, &paths)
	grant := p.ReaderAccess.Grants["claude"]
	busy := true
	grant.Publish = func(write func() error) error {
		// A competing publication holds the lock when the profile returns.
		if busy && slices.Equal(paths, []string{"/api/oauth/profile"}) {
			busy = false
			return consent.ErrBusy
		}
		return write()
	}
	p.ReaderAccess.Grants["claude"] = grant
	if err := refreshManaged(context.Background(), p, "claude", claudeTestNow); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(paths, []string{"/api/oauth/profile"}) {
		t.Fatalf("requests without a reference: %v", paths)
	}
	s, err := loadReaderState(p.Cache, "claude")
	if err != nil || len(s.Entries) != 1 || s.Entries[0].Status != "unavailable" || s.Entries[0].Account != nil ||
		s.Failures != 1 || !s.NextAttemptAt.Equal(claudeTestNow.Add(10*time.Minute)) {
		t.Fatalf("expected only a failure and ordinary back-off: %+v, %v", s, err)
	}
}
