// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/keychain"
	"github.com/modelplan/modelplan/cli/internal/localusage"
)

func diagnosticRow(t *testing.T, rows []ReaderDiagnostic, id string) ReaderDiagnostic {
	t.Helper()
	for _, r := range rows {
		if r.Provider == id {
			return r
		}
	}
	t.Fatal("missing diagnostic", id)
	return ReaderDiagnostic{}
}

func TestDoctorReadersProductionInventoryAndBudgets(t *testing.T) {
	setups := map[string]func(*testing.T) (time.Time, func() int){}
	for id, setup := range productionManagedTests {
		setups[id] = setup
	}
	for id, setup := range productionLegacyTests {
		setups[id] = setup
	}
	for id := range sharedReaders {
		if setups[id] == nil {
			t.Fatal("no diagnostic fixture", id)
		}
	}
	for id, setup := range setups {
		t.Run(id, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_NATIVE", "")
			t.Setenv("MODELPLAN_HISTORY", "off")
			at, hits := setup(t)
			cache := t.TempDir()
			paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
			rows := ReaderDiagnostics(paths(), at)
			if len(rows) != len(nativeProviderIDs())+len(localusage.HistoryProviders())+4 { // codex, claude:session, codex:history, claude:history
				t.Fatal("incomplete inventory", rows)
			}
			for _, tool := range localusage.HistoryProviders() {
				diagnosticRow(t, rows, tool+":history")
			}
			if id == "claude" {
				// D27 (G3-19): Claude Code's saved login is on by default; the
				// not-admitted/no-read checks below run after a recorded refusal.
				if diagnosticRow(t, rows, id).Admitted != "yes" {
					t.Fatal("default-on Claude saved login not admitted on a fresh profile")
				}
				productionConsent(t, id, false)
				rows = ReaderDiagnostics(paths(), at)
			}
			if diagnosticRow(t, rows, id).Admitted != "no" {
				t.Fatal("admitted before consent")
			}
			_ = RefreshReaderDiagnostics(context.Background(), paths(), at)
			if hits() != 0 {
				t.Fatal("read before consent")
			}
			productionConsent(t, id, true)
			if r := diagnosticRow(t, ReaderDiagnostics(paths(), at), id); r.Consent != "granted" || r.Admitted != "yes" {
				t.Fatal("lost production admission", r)
			}
			if err := RefreshReaderDiagnostics(context.Background(), paths(), at); err != nil {
				t.Fatal(err)
			}
			called := hits()
			if called == 0 {
				t.Fatal("no production read")
			}
			before := diagnosticFiles(t, cache)
			r := diagnosticRow(t, ReaderDiagnostics(paths(), at), id)
			if r.State != "ok" || r.Last != "0s" || (r.Windows == 0 && id != "deepseek") { // deepseek reports a balance and no windows
				t.Fatal("missing cache result", r)
			}
			if !reflect.DeepEqual(before, diagnosticFiles(t, cache)) || hits() != called {
				t.Fatal("cache report performed I/O")
			}
			if err := RefreshReaderDiagnostics(context.Background(), paths(), at.Add(4*time.Minute)); err != nil {
				t.Fatal(err)
			}
			if hits() != called {
				t.Fatal("refresh bypassed floor")
			}
			for _, mode := range []string{"off", "passive"} {
				if mode == "passive" && nativeFor(id).KeyEnv != "" {
					continue
				}
				t.Setenv("MODELPLAN_READERS", mode)
				_ = RefreshReaderDiagnostics(context.Background(), paths(), at.Add(time.Hour))
				if hits() != called || diagnosticRow(t, ReaderDiagnostics(paths(), at), id).Admitted != "no" {
					t.Fatal("privacy restriction bypassed", mode)
				}
			}
			t.Setenv("MODELPLAN_READERS", "")
			productionConsent(t, id, false)
			_ = RefreshReaderDiagnostics(context.Background(), paths(), at.Add(time.Hour))
			r = diagnosticRow(t, ReaderDiagnostics(paths(), at), id)
			if hits() != called || r.Consent != "denied" || r.Admitted != "no" || r.Windows != 0 {
				t.Fatal("revoked reader exposed", r)
			}
		})
	}
}

func diagnosticFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() {
			b, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			out[path] = string(b)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestDoctorReadersIdentifiersNeverReachAnyField(t *testing.T) {
	for _, hidden := range []string{"synthetic.person@example.invalid", "acct_SYNTHETIC_83109", "org_SYNTHETIC_58236", "/Users/Synthetic Person/secret.json", `C:\Users\Synthetic\token.json`, strings.Repeat("ab32", 16), "Bearer synthetic-secret-token", "synthetic\nprovider\ttext"} {
		t.Run(hidden, func(t *testing.T) {
			_ = claudeTestPaths(t)
			cache := t.TempDir()
			productionConsent(t, "claude", true)
			productionConsent(t, "copilot", true)
			paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
			at := claudeTestNow
			used := 83.125
			account := &Account{Source: hidden, Plan: hidden, Via: hidden, ObservedAt: at, Subscription: &Binding{Ref: hidden, Status: hidden, Basis: hidden}, Windows: []Window{{Kind: hidden, Limit: hidden, UnknownReason: hidden, UsedPercent: &used}}}
			for _, status := range []string{"ok", hidden} {
				s := &readerState{SchemaVersion: 1, Provider: "claude", GrantKey: hidden, Entries: []readerEntry{{ProfileKey: hidden, Status: status, ErrorCode: hidden, Notice: hidden, NextStep: hidden, Metadata: readerMetadata{CredentialKey: hidden, AccountKey: hidden, OrganizationKey: hidden, Plan: hidden, ScopeKey: hidden}, Account: account}}}
				if err := saveReaderState(cache, s); err != nil {
					t.Fatal(err)
				}
				state := loadCopilotState(cache)
				ctx := productionReaderContext(context.Background(), paths(), "copilot")
				access, _ := copilotAdmission(ctx)
				state.LoginGeneration = access.LoginGeneration
				state.GoodGeneration = access.LoginGeneration
				state.Availability = status
				state.Good = &nativeCacheEntry{Provider: hidden, Plan: hidden, Error: hidden, Status: status, ObservedAt: at, Windows: account.Windows}
				if !saveCopilotState(cache, state) {
					t.Fatal("save synthetic runtime cache")
				}
				rows := ReaderDiagnostics(paths(), at)
				b, _ := json.Marshal(rows)
				var wire []map[string]any
				if err := json.Unmarshal(b, &wire); err != nil {
					t.Fatal(err)
				}
				for _, row := range wire {
					want := 8
					if _, ok := row["cause"]; ok {
						want++
					}
					if _, ok := row["failures"]; ok {
						want++
					}
					if _, ok := row["codexCli"]; ok {
						want++
					}
					if _, ok := row["runtimeKind"]; ok {
						want++
					}
					if _, ok := row["zcodeLogin"]; ok {
						want++
					}
					if _, ok := row["routes"]; ok {
						want++
					}
					if _, ok := row["refresh"]; ok {
						want++
					}
					if len(row) != want {
						t.Fatal("new output field needs privacy review", row)
					}
					for key, value := range row {
						switch key {
						case "provider":
							id := value.(string)
							if nativeFor(id) == nil && id != "claude:session" && id != "codex" && id != "codex:history" && id != "claude:history" {
								found := false
								for _, tool := range localusage.HistoryProviders() {
									if id == tool+":history" {
										found = true
									}
								}
								if !found {
									t.Fatal("noncompiled identifier", id)
								}
							}
						case "detected", "admitted":
							if value != "yes" && value != "no" {
								t.Fatal(row)
							}
						case "consent":
							if value != "none" && value != "granted" && value != "denied" {
								t.Fatal(row)
							}
						case "state":
							state := value.(string)
							if !regexp.MustCompile(`^(ok|stale|not_supported_yet|unavailable:[a-z0-9_:]+)$`).MatchString(state) {
								t.Fatal("unreviewed state", row)
							}
							if strings.HasPrefix(state, "unavailable:") && row["cause"] == nil {
								t.Fatal("unavailable state has no cause", row)
							}
						case "cause":
							// Fixed diagnostic reasons and the reviewed reader codes.
							cause := value.(string)
							if cause == "" || ReaderErrorCode(cause) != cause && diagnosticCause("unavailable:"+cause) != cause {
								t.Fatal("unreviewed cause", row)
							}
						case "routes":
							if row["provider"] != "zai" && row["provider"] != "opencodego" {
								t.Fatal("unexpected route facts", row)
							}
							for _, item := range value.([]any) {
								fact := item.(map[string]any)
								if len(fact) != 6 || !regexp.MustCompile(`^(pasted-key|saved-login|history|api-key|stored-key)$`).MatchString(fact["route"].(string)) || !regexp.MustCompile(`^(zai|opencodego)\.(account_usage\.(api_key|saved_login|opencode_store)|local_history)$`).MatchString(fact["scope"].(string)) || !regexp.MustCompile(`^(unset|granted|denied|outdated)$`).MatchString(fact["consent"].(string)) || !regexp.MustCompile(`^(present|absent|unknown)$`).MatchString(fact["presence"].(string)) || !regexp.MustCompile(`^(privacy_off|privacy_passive|cleanup_pending|consent_denied|consent_outdated|consent_required|not_detected|ready|native_off|not_selected|file_unreadable|keychain_required|history_off|last_login_expired|not_verified)$`).MatchString(fact["reason"].(string)) {
									t.Fatal("unreviewed route diagnostic", fact)
								}
								if _, ok := fact["admitted"].(bool); !ok {
									t.Fatal("invalid admission", fact)
								}
							}
						case "runtimeKind":
							// #2985: one of three fixed words, never a path.
							if value != "standalone" && value != "script" && value != "bundle" {
								t.Fatal("unreviewed runtime kind", row)
							}
						case "refresh":
							fact, ok := value.(map[string]any)
							if !ok || len(fact) != 3 || row["provider"] != "zai" {
								t.Fatal("unreviewed refresh fields", row)
							}
							switch fact["source"] {
							case "detected-key", "pasted-key", "saved-login", "provider-file":
							default:
								t.Fatal("unreviewed refresh source", row)
							}
							if _, ok := fact["dispatched"].(bool); !ok && fact["dispatched"] != nil {
								t.Fatal("unreviewed dispatch state", row)
							}
							result, ok := fact["result"].(string)
							if !ok || result == "" || result != "ok" && result != "unknown" &&
								ReaderErrorCode(result) != result && diagnosticCause("unavailable:"+result) != result {
								t.Fatal("unreviewed refresh result", row)
							}
						case "zcodeLogin":
							// b8-owner-61: a fixed branch name of ZCode's sign-in route, GLM only; never a path or text.
							if row["provider"] != "zai" || !regexp.MustCompile(`^(configured_source|no_home|not_automatic|no_login|login_file_missing:(setting|config|credentials)\.json|provider_key_route|configured_key_route|glm_decision|env_or_pasted_key|login_dir_not_local|consent_denied|consent_undecided|keychain_[a-z_]+|login_stamp_unkeyed|selected|selected_unresolved)$`).MatchString(value.(string)) {
								t.Fatal("unreviewed zcode login note", row)
							}
						case "codexCli":
							// The Codex CLI a read ran: a source word and a version only, never a path.
							if row["provider"] != "codex" || !regexp.MustCompile(`^(override|app|homebrew|npm|path)( [0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?)?$`).MatchString(value.(string)) {
								t.Fatal("unreviewed codex cli note", row)
							}
						case "failures":
							// Codex's recent failures: a fixed code, a UTC time and a streak length; nothing else.
							list, ok := value.([]any)
							if !ok {
								t.Fatal("failures is not a list", row)
							}
							for _, item := range list {
								entry, ok := item.(map[string]any)
								if !ok || len(entry) != 3 {
									t.Fatal("new failure field needs privacy review", row)
								}
								code, _ := entry["code"].(string)
								if !regexp.MustCompile(`^(file_missing|file_unreadable|parse_error|schema_changed|http_401|http_403|http_429|http_5xx|network|timeout|runtime_missing|unsupported_login|not_found|rpc_error|closed|no_key|region_refused|codex_custom_provider|team_unsupported|no_plan|unsupported_client|option_rejected|other)$`).MatchString(code) {
									t.Fatal("unreviewed failure code", row)
								}
								at, _ := entry["at"].(string)
								if _, err := time.Parse(time.RFC3339, at); err != nil || !strings.HasSuffix(at, "Z") {
									t.Fatal("failure time is not UTC", row)
								}
								if _, ok := entry["streakSeconds"].(float64); !ok {
									t.Fatal("failure streak is not a number", row)
								}
							}
						case "last":
							if !regexp.MustCompile(`^(unknown|[0-9]+s)$`).MatchString(value.(string)) {
								t.Fatal(row)
							}
						case "windows":
							if value != float64(0) && value != float64(1) {
								t.Fatal("quota value leaked", row)
							}
						case "beta":
							if _, ok := value.(bool); !ok {
								t.Fatal(row)
							}
						default:
							t.Fatal("unreviewed field", key)
						}
					}
				}
				// JSON escapes whitespace and backslashes, so compare decoded strings too.
				for _, r := range rows {
					for _, v := range []string{r.Provider, r.Detected, r.Consent, r.Admitted, r.State, r.Last} {
						if strings.Contains(v, hidden) {
							t.Fatal("identifier leaked", hidden, string(b))
						}
					}
				}
				if strings.Contains(string(b), "83.125") {
					t.Fatal("quota numbers leaked")
				}
			}
		})
	}
}

func TestDoctorReadersStateAgesAndHistory(t *testing.T) {
	_ = claudeTestPaths(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	productionConsent(t, "claude", true)
	productionConsent(t, "amp", true)
	root := filepath.Join(os.Getenv("XDG_DATA_HOME"), "amp", "threads")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	at := claudeTestNow
	body := `{"id":"synthetic","messages":[{"role":"assistant","messageId":1,"usage":{"model":"amp-test","timestamp":"` + at.Format(time.RFC3339) + `","inputTokens":87123,"outputTokens":2}}]}`
	file := filepath.Join(root, "T-synthetic.json")
	if err := os.WriteFile(file, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	// The foreground sweep reads both the account and the history only through
	// production construction; deny all network with the injected local fixture.
	status, requests := 200, []string{}
	claudeTestServer(t, &status, &requests)
	if err := RefreshReaderDiagnostics(context.Background(), ProductionPaths(cache, "1.0.0"), at); err != nil {
		t.Fatal(err)
	}
	r := diagnosticRow(t, ReaderDiagnostics(ProductionPaths(cache, "1.0.0"), at), "amp:history")
	if r.Detected != "yes" || r.Admitted != "yes" || r.Consent != "granted" || r.State != "ok" || r.Windows != 0 || r.Last != "0s" {
		t.Fatal(r)
	}
	if err := os.WriteFile(file, []byte(`{"messages":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	_ = RefreshReaderDiagnostics(context.Background(), ProductionPaths(cache, "1.0.0"), at.Add(time.Minute))
	r = diagnosticRow(t, ReaderDiagnostics(ProductionPaths(cache, "1.0.0"), at.Add(time.Minute)), "amp:history")
	if r.State != "ok" || r.Last != "60s" {
		t.Fatal("history floor bypassed", r)
	}
	for _, tc := range []struct {
		status string
		age    time.Duration
		want   string
	}{{"ok", 2 * time.Hour, "stale"}, {"expired", time.Minute, "unavailable:login_expired"}, {"unsupported_schema", time.Minute, "not_supported_yet"}, {"keychain-confirmation-needed", time.Minute, "unavailable:confirmation_needed"}} {
		s, _ := loadReaderState(cache, "claude")
		s.Entries[0].Status = tc.status
		s.Entries[0].Account.ObservedAt = at.Add(-tc.age)
		if err := saveReaderState(cache, s); err != nil {
			t.Fatal(err)
		}
		r = diagnosticRow(t, ReaderDiagnostics(ProductionPaths(cache, "1.0.0"), at), "claude")
		if r.State != tc.want {
			t.Fatal(tc, r)
		}
	}
}

func TestDoctorReadersForegroundKeychainAndSharedDeny(t *testing.T) {
	_ = claudeTestPaths(t)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	if err := os.MkdirAll(filepath.Join(home, ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	productionConsent(t, "claude", true)
	calls := 0
	old := claudeSecurity
	t.Cleanup(func() { claudeSecurity = old })
	claudeSecurity = func(ctx context.Context, bin string, args ...string) (keychain.ProcessResult, error) {
		calls++
		deadline, ok := ctx.Deadline()
		// Managed read's overall timeout caps interactive Keychain's 30s deadline.
		if bin != "/usr/bin/security" || !ok || time.Until(deadline) <= keychain.BackgroundTimeout {
			t.Fatal("not interactive", bin, deadline)
		}
		return keychain.ProcessResult{ExitCode: 128}, nil
	}
	p := ProductionPaths(cache, "1.0.0")
	_ = ReaderDiagnostics(p, claudeTestNow)
	if calls != 0 || p.ReaderAccess.Grants["claude"].Interactive {
		t.Fatal("cache read prompted or mutated policy")
	}
	if err := RefreshReaderDiagnostics(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	row := diagnosticRow(t, ReaderDiagnostics(ProductionPaths(cache, "1.0.0"), claudeTestNow), "claude")
	if calls != 1 || row.State != "unavailable:denied" {
		t.Fatal(calls, row)
	}
	if err := consent.Deny(consent.Path(), "claude", "keychain"); err != nil {
		t.Fatal(err)
	}
	_ = RefreshReaderDiagnostics(context.Background(), ProductionPaths(cache, "1.0.0"), claudeTestNow.Add(time.Hour))
	if calls != 1 {
		t.Fatal("shared Deny prompted again")
	}
}

func TestDoctorReadersExplicitConsentWithoutKey(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("Z_AI_API_KEY", "")
	cache := t.TempDir()
	p := ProductionPaths(cache, "1.0.0")
	body := []byte(`{"schemaVersion":1,"quotaSources":[{"provider":"zai","backend":"native","enabled":true}]}`)
	if err := os.MkdirAll(filepath.Dir(p.ConnectionsFile), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p.ConnectionsFile, body, 0600); err != nil {
		t.Fatal(err)
	}
	row := diagnosticRow(t, ReaderDiagnostics(ProductionPaths(cache, "1.0.0"), claudeTestNow), "zai")
	if row.Consent != "granted" || row.Admitted != "no" || row.State != "unavailable:no_key" {
		t.Fatal(row)
	}
}

func TestInstalledToolQuotaLocationOrPendingConsent(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("ZCODE_DATA_BASE_DIR", "")
	home, _ := os.UserHomeDir()
	writeZCodeDesktopLayout(t, home)
	cache := t.TempDir()
	store := d529StoreDir(t)
	probe := detect.OpenCodeStoreProbeHook
	t.Cleanup(func() { detect.OpenCodeStoreProbeHook = probe })
	detect.OpenCodeStoreProbeHook = func() { t.Fatal("doctor probed the OpenCode store") }
	check := func(login ReaderRouteDiagnostic, presence, permission, reason string) {
		t.Helper()
		if login.Presence != presence || login.Reason != reason || login.Consent != permission || login.Admitted {
			t.Errorf("want %s / %s, got %+v", presence, reason, login)
		}
	}
	p := DiagnosticPaths(cache, "1.0.0")
	check(ZCodeRouteDiagnostics(p)[1], "absent", "unset", "consent_required")
	check(OpenCodeGoRouteDiagnostics(p)[1], "absent", "unset", "consent_required")
	if err := os.WriteFile(filepath.Join(detect.ZCodeLoginDir(home), "credentials.json"), []byte("must not be read"), 0600); err != nil {
		t.Fatal(err)
	}
	check(ZCodeRouteDiagnostics(p)[1], "present", "unset", "consent_required")
	if err := os.WriteFile(filepath.Join(store, "auth.json"), []byte(`{"opencode-go":{"type":"api","key":"fixture"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	check(OpenCodeGoRouteDiagnostics(p)[1], "unknown", "unset", "consent_required")

	grantZCodeLogin(t)
	d529Grant(t, true)
	if err := os.Remove(filepath.Join(detect.ZCodeLoginDir(home), "credentials.json")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(store, "auth.json")); err != nil {
		t.Fatal(err)
	}
	p = DiagnosticPaths(cache, "1.0.0")
	check(ZCodeRouteDiagnostics(p)[1], "absent", "granted", "not_detected")
	check(OpenCodeGoRouteDiagnostics(p)[1], "absent", "granted", "not_detected")
}

// #2145: a selected pasted key must not hide the absent saved login or history ledger.
func TestZCodeIndependentRouteDiagnostics(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_HISTORY", "")
	home, _ := os.UserHomeDir()
	writeZCodeDesktopLayout(t, home)
	cache := t.TempDir()
	if err := SetManualKey(cache, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	p := ProductionPaths(cache, "1.0.0")
	row := diagnosticRow(t, ReaderDiagnostics(p, time.Now()), "zai")
	raw, err := json.Marshal(row)
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Routes []struct {
			Route, Presence, Reason string
			Admitted                bool
		}
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Routes) != 3 {
		t.Fatalf("missing route facts: %s", raw)
	}
	byRoute := map[string]string{}
	for _, route := range result.Routes {
		byRoute[route.Route] = route.Presence
	}
	if byRoute["pasted-key"] != "present" || byRoute["saved-login"] != "absent" || byRoute["history"] != "absent" {
		t.Fatalf("independent presence: %+v", result.Routes)
	}
}

func TestDoctorReadersAntigravityHistoryOnly(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("PATH", t.TempDir())
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	mkdirs(t, filepath.Join(home, ".config", "orca", "agy-sessions", "p1", "conversations"))

	store, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{
		RequestID: "history-only", ExpectStoreEpoch: store.StoreEpoch, ExpectGeneration: store.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeAntigravityLocalHistory},
	}
	hooks := consent.GrantHooks{
		HistoryOnly: func(id string) bool { return id == "antigravity" },
		Admit: func(consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{}, nil
		},
	}
	if _, err := consent.ApplyGrant(consent.Path(), grant, hooks); err != nil {
		t.Fatal(err)
	}
	rows := ReaderDiagnostics(ProductionPaths(t.TempDir(), "1.0.0"), time.Now())
	if row := diagnosticRow(t, rows, "antigravity:history"); row.Detected != "yes" || row.Consent != "granted" {
		t.Fatalf("history: %+v", row)
	}
	if row := diagnosticRow(t, rows, "antigravity"); row.Detected != "no" || row.Consent != "denied" {
		t.Fatalf("quota: %+v", row)
	}
}

// #2145: a grant for local history does not grant either quota key path.
func TestDoctorReadersOpenCodeStoreCacheOnly(t *testing.T) {
	for _, identity := range []string{"on", "off"} {
		t.Run(identity, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_IDENTITY", identity)
			t.Setenv("OPENCODE_API_KEY", "")
			openCodeSavedLogin(t)
			d529Grant(t, true)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			read, copyHook := readOpenCodeGoStoredKey, detect.OpenCodeDBCopyHook
			probeHook := detect.OpenCodeStoreProbeHook
			t.Cleanup(func() {
				readOpenCodeGoStoredKey, detect.OpenCodeDBCopyHook = read, copyHook
				detect.OpenCodeStoreProbeHook = probeHook
			})
			reads, copies, probes := 0, 0, 0
			readOpenCodeGoStoredKey = func() string {
				reads++
				return read()
			}
			detect.OpenCodeDBCopyHook = func() { copies++ }
			detect.OpenCodeStoreProbeHook = func() { probes++ }
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			reads, copies, probes = 0, 0, 0
			row := diagnosticRow(t, ReaderDiagnostics(p, now), "opencodego")
			if reads != 0 || copies != 0 || probes != 0 {
				t.Errorf("cache-only doctor: %d key reads, %d database copies, %d store probes", reads, copies, probes)
			}
			if row.Routes[1].Presence != "unknown" || row.Routes[1].Reason != "not_verified" || row.State == "ok" || row.Windows == 0 {
				t.Fatalf("unverified store reading: %+v", row)
			}
			reads, copies, probes = 0, 0, 0
			if !hasOpenCodeGoAccount(Read(p, now)) || reads == 0 || copies == 0 || probes == 0 {
				t.Fatal("quota report must verify the cached reading against the OpenCode store")
			}
			// The store survives sign-out. Doctor cannot distinguish the two
			// states without opening the database.
			removeOpenCodeGoEntry(t)
			reads, copies, probes = 0, 0, 0
			row = diagnosticRow(t, ReaderDiagnostics(p, now), "opencodego")
			if reads != 0 || copies != 0 || probes != 0 || row.Routes[1].Presence != "unknown" || row.State == "ok" {
				t.Fatalf("removed key: %+v, reads=%d copies=%d probes=%d", row, reads, copies, probes)
			}
			if hasOpenCodeGoAccount(Read(p, now)) {
				t.Fatal("quota report retained a removed key's reading")
			}
		})
	}
}

func TestDoctorReadersPastedGLMKeyCacheOnly(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	ks := &keyServer{body: zaiOKBody}
	useClient(t, ks.serve(t), "api.z.ai")
	if err := SetManualKey(p.Cache, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	read := readManualKeyFile
	t.Cleanup(func() { readManualKeyFile = read })
	reads := 0
	readManualKeyFile = func(path string, limit int64) ([]byte, string) {
		reads++
		return read(path, limit)
	}
	row := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if row.State != "ok" || row.Windows == 0 || reads != 0 {
		t.Fatalf("cached reading: %+v, credential file reads: %d", row, reads)
	}
}

func TestDoctorReadersRemovedKey(t *testing.T) {
	for _, id := range []string{"zai", "opencodego"} {
		t.Run(id, func(t *testing.T) {
			isolateHome(t)
			p := nativePaths(t)
			ks := &keyServer{body: goOKBody}
			if id == "zai" {
				ks.body = zaiOKBody
			}
			useClient(t, ks.serve(t), "api.z.ai", "opencode.ai")
			keyEnv := nativeFor(id).KeyEnv
			t.Setenv(keyEnv, "synthetic-key")
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: id, Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			if row := diagnosticRow(t, ReaderDiagnostics(p, now), id); row.State != "ok" || row.Windows == 0 {
				t.Fatalf("fixture needs a reading: %+v", row)
			}
			t.Setenv(keyEnv, "")
			row := diagnosticRow(t, ReaderDiagnostics(p, now), id)
			if row.State != "unavailable:no_key" || row.Cause != "no_key" || row.Admitted != "no" {
				t.Fatalf("removed key: %+v", row)
			}
		})
	}
}

func TestOpenCodeGoDiagnosticScopesAndNativeOff(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("OPENCODE_API_KEY", "synthetic-opencode-key")
	d529Set(t, []string{consent.ScopeOpenCodeGoLocalHistory}, nil)
	p := ProductionPaths(t.TempDir(), "1.0.0")
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	row := diagnosticRow(t, ReaderDiagnostics(p, time.Now()), "opencodego")
	if row.State != "unavailable:consent_required" || row.Admitted != "no" {
		t.Fatalf("quota scope: %+v", row)
	}
	if len(row.Routes) != 3 || row.Routes[2].Scope != consent.ScopeOpenCodeGoLocalHistory || row.Routes[2].Consent != "granted" {
		t.Fatalf("scope facts: %+v", row.Routes)
	}
	t.Setenv("MODELPLAN_NATIVE", "off")
	p = ProductionPaths(p.Cache, "1.0.0")
	row = diagnosticRow(t, ReaderDiagnostics(p, time.Now()), "opencodego")
	if row.State != "unavailable:native_off" || row.Admitted != "no" {
		t.Fatalf("native off: %+v", row)
	}
}
