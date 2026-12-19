// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

type lcReply struct {
	body, bearer string
}

// This transport is the final dispatch boundary. Unexpected requests fail closed
// and no provider, even a loopback server, is contacted by these cases.
func lcOfflineHTTP(t *testing.T, replies map[string]lcReply) (*bool, *[]string) {
	t.Helper()
	fail := false
	var calls []string
	old := nativeClient
	nativeClient = &http.Client{Transport: readerFixtureRoundTripper(func(r *http.Request) (*http.Response, error) {
		endpoint := r.URL.Host + r.URL.Path
		reply, ok := replies[endpoint]
		if !ok || r.Header.Get("Authorization") != reply.bearer {
			t.Errorf("unexpected request to %s %s or wrong authorization", r.Method, endpoint)
			return nil, http.ErrNotSupported
		}
		calls = append(calls, endpoint)
		status, body := http.StatusOK, reply.body
		if fail {
			status, body = http.StatusServiceUnavailable, ""
		}
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}
	t.Cleanup(func() { nativeClient = old })
	return &fail, &calls
}

func lcFixtureText(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", path))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

type lcPermissionRoute struct {
	tool, shape, scope string
	at                 time.Time
	keychain           bool
	remaining          float64
	extension          string
	setup              func(*testing.T, string) map[string]lcReply
	bind               func(Paths) (Paths, func())
}

var lcPermissionRoutes = []lcPermissionRoute{
	{
		tool: "claude", shape: "saved login in the macOS Keychain only", scope: consent.ScopeClaudeAccountUsageSavedLogin,
		at: claudeTestNow, keychain: true, remaining: 77,
		setup: func(t *testing.T, _ string) map[string]lcReply {
			if err := os.Mkdir(filepath.Join(os.Getenv("HOME"), ".claude"), 0700); err != nil {
				t.Fatal(err)
			}
			return map[string]lcReply{
				"api.anthropic.com/api/oauth/profile": {lcFixtureText(t, "claude-account/profile.json"), "Bearer synthetic-access-token"},
				"api.anthropic.com/api/oauth/usage":   {lcFixtureText(t, "claude-account/usage.json"), "Bearer synthetic-access-token"},
			}
		},
		bind: func(p Paths) (Paths, func()) {
			expiry := time.Now().Add(24 * time.Hour)
			return WithClaudeCredential(p, "ok", "synthetic-access-token", &expiry)
		},
	},
	{
		tool: "gemini", shape: "token refresh scope (D232)", scope: consent.ScopeGeminiAccountUsageSavedLogin,
		at: geminiNow, remaining: 75, extension: consent.ScopeGeminiAccountUsageTokenRefresh,
		setup: func(t *testing.T, _ string) map[string]lcReply {
			geminiExpiredLogin(t, geminiTestPaths(t))
			return map[string]lcReply{
				"oauth2.googleapis.com/token":                              {`{"access_token":"synthetic-refreshed-bearer","token_type":"Bearer","expires_in":3599}`, ""},
				"cloudcode-pa.googleapis.com/v1internal:loadCodeAssist":    {lcFixtureText(t, "gemini/assist.json"), "Bearer synthetic-refreshed-bearer"},
				"cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota": {lcFixtureText(t, "gemini/quota.json"), "Bearer synthetic-refreshed-bearer"},
			}
		},
	},
	{
		tool: "kimi", shape: "API key (KIMI_CODE_API_KEY)", scope: consent.ScopeKimiAccountUsageAPIKey, at: kimiNow, remaining: 60,
		setup: func(t *testing.T, _ string) map[string]lcReply {
			t.Setenv("KIMI_CODE_API_KEY", "synthetic-secret")
			return map[string]lcReply{"api.kimi.com/coding/v1/usages": {string(kimiFixture(t, "counts")), "Bearer synthetic-secret"}}
		},
	},
	{
		tool: "deepseek", shape: "API key (DEEPSEEK_API_KEY), balance only", scope: consent.ScopeDeepSeekAccountUsageAPIKey, at: deepseekNow,
		setup: func(t *testing.T, _ string) map[string]lcReply {
			t.Setenv("DEEPSEEK_API_KEY", "synthetic-key")
			return map[string]lcReply{"api.deepseek.com/user/balance": {deepseekReplyCNY, "Bearer synthetic-key"}}
		},
	},
	{
		tool: "zai", shape: "ZCode sign-in, BigModel (China) family", scope: consent.ScopeZaiAccountUsageSavedLogin,
		at: time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC), keychain: true, remaining: 60,
		setup: func(t *testing.T, _ string) map[string]lcReply {
			writeZCodeLogin(t, os.Getenv("HOME"), zcodeFixture{family: "bigmodel", kind: "individual-coding-plan", accountKey: true})
			return map[string]lcReply{"open.bigmodel.cn/api/monitor/usage/quota/limit": {zcodeQuotaBody, "Bearer " + zcodeAccountCanary}}
		},
	},
	{
		tool: "zai", shape: "manual key pasted in Settings", scope: consent.ScopeZaiAccountUsageAPIKey, at: zaiNow, remaining: 39,
		setup: func(t *testing.T, cache string) map[string]lcReply {
			if err := SetManualKey(cache, "zai", fakeZaiKey, "global"); err != nil {
				t.Fatal(err)
			}
			return map[string]lcReply{"api.z.ai/api/monitor/usage/quota/limit": {zaiOKBody, "Bearer " + fakeZaiKey}}
		},
	},
}

func lcApplyPermission(t *testing.T, p Paths, request consent.Grant) {
	t.Helper()
	store, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request.ExpectStoreEpoch, request.ExpectGeneration, request.ConsentTextVersion = store.StoreEpoch, store.Generation, consent.TextVersion
	hooks := consent.GrantHooks{
		Admit: func(d consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:" + d.Tool, Backend: BackendNative}, nil
		},
		Cleanup: func(scope string, forget bool) error { return EraseScope(p, scope, forget) },
	}
	receipt, err := consent.ApplyGrant(consent.Path(), request, hooks)
	if err != nil || receipt.Code != "ok" {
		t.Fatalf("%s: %+v %v", request.RequestID, receipt, err)
	}
}

func lcPermissionRow(t *testing.T, p Paths, tool string, at time.Time, allowed bool) rows.Row {
	t.Helper()
	state := rows.ConsentDenied
	if allowed {
		state = rows.ConsentAllowed
	}
	in := rows.Input{Now: at, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: tool, Generation: 1, State: state}}}
	AppendManagedRows(&in, p)
	AppendReportRows(&in, ReadPermitted(p, at), false)
	projected := rows.Build(in)
	if err := rows.Validate(in, projected); err != nil {
		t.Fatal(err)
	}
	for _, row := range projected.Rows {
		if row.ID == tool {
			return row
		}
	}
	t.Fatalf("missing %s row", tool)
	return rows.Row{}
}

func TestD506_LifecycleRoutePermissions(t *testing.T) {
	for _, c := range lcPermissionRoutes {
		t.Run(c.tool+"/"+c.shape, func(t *testing.T) {
			isolateHome(t)
			for _, name := range []string{"MODELPLAN_READERS", "MODELPLAN_NATIVE", "MODELPLAN_IDENTITY", "Z_AI_API_KEY"} {
				t.Setenv(name, "")
			}
			t.Setenv("MODELPLAN_HISTORY", "off")
			cache := t.TempDir()
			fail, calls := lcOfflineHTTP(t, c.setup(t, cache))
			lcRestart()
			t.Cleanup(lcRestart)
			refresh := func(at time.Time) error {
				t.Helper()
				p := lcPaths(cache)
				if c.bind != nil {
					var release func()
					p, release = c.bind(p)
					defer release()
				}
				lcElapse()
				return ExecuteScopeRefresh(context.Background(), p, c.scope, at)
			}
			apply := func(request consent.Grant) {
				t.Helper()
				lcApplyPermission(t, lcPaths(cache), request)
			}
			assertHidden := func(stage string, at time.Time, allowed bool) {
				t.Helper()
				p := lcPaths(cache)
				for _, a := range ReadPermitted(p, at).Accounts {
					if rows.CanonicalTool(a.Source) == c.tool {
						t.Errorf("%s: report still contains the reading", stage)
					}
				}
				row := lcPermissionRow(t, p, c.tool, at, allowed)
				for _, a := range row.Accounts {
					if len(a.Windows) != 0 || a.Credits != nil || a.ObservedAt != nil {
						t.Errorf("%s: row still contains the reading", stage)
					}
				}
			}
			read := func(stage string, at, observed time.Time, stale bool) {
				t.Helper()
				row := lcPermissionRow(t, lcPaths(cache), c.tool, at, true)
				if len(row.Accounts) != 1 {
					t.Errorf("%s: accounts=%d state=%s reason=%s", stage, len(row.Accounts), row.State, row.Reason.Code)
					return
				}
				a := row.Accounts[0]
				if c.tool == "deepseek" {
					if a.Credits == nil || a.Credits.Balance == nil || *a.Credits.Balance != 110 || a.Credits.Currency != "CNY" || len(a.Windows) != 0 {
						t.Errorf("%s: wrong balance reading: %+v", stage, a)
					}
				} else if !slices.ContainsFunc(a.Windows, func(w rows.Window) bool {
					return w.RemainingPercent != nil && *w.RemainingPercent == c.remaining
				}) {
					t.Errorf("%s: no displayed window with %g%% remaining: %+v", stage, c.remaining, a.Windows)
				}
				if a.ObservedAt == nil || !a.ObservedAt.Equal(observed) || (row.State == rows.StateFresh) == stale {
					t.Errorf("%s: observed=%v (want %v), state=%s (want stale=%t), reason=%s", stage, a.ObservedAt, observed, row.State, stale, row.Reason.Code)
				}
			}
			at := c.at
			if c.scope == consent.ScopeZaiAccountUsageAPIKey {
				// The coding-plan key scope has a default-on path. Exercise an
				// explicit refusal with the pasted key still configured.
				apply(consent.Grant{RequestID: "initial-refusal", Deny: []string{c.scope}})
			}
			_ = refresh(at.Add(-30 * time.Minute))
			if len(*calls) != 0 {
				t.Fatal("dispatched before permission")
			}
			assertHidden("before permission", at, false)
			allow := consent.Grant{RequestID: "allow", Allow: []string{c.scope}}
			if c.keychain {
				allow.Keychain = map[string]string{c.scope: "allow"}
			}
			apply(allow)
			if c.extension != "" {
				_ = refresh(at.Add(-15 * time.Minute))
				if len(*calls) != 0 {
					t.Fatal("exchanged a token before refresh permission")
				}
				apply(consent.Grant{RequestID: "allow-extension", Allow: []string{c.extension}})
			}
			for _, step := range []struct {
				name    string
				minutes int
				fail    bool
			}{{"first read", 0, false}, {"failure", 30, true}, {"recovery", 60, false}} {
				runAt := at.Add(time.Duration(step.minutes) * time.Minute)
				count := len(*calls)
				*fail = step.fail
				lcRestart()
				if err := refresh(runAt); err != nil && !step.fail {
					t.Errorf("%s: refresh: %v", step.name, err)
				}
				if len(*calls) == count {
					t.Errorf("%s: fixture was never called", step.name)
				} else if c.extension != "" {
					requests := (*calls)[count:]
					if requests[0] != "oauth2.googleapis.com/token" || step.fail && len(requests) != 1 {
						t.Errorf("%s: unexpected requests for the token refresh route: %v", step.name, requests)
					}
				}
				observed := runAt
				if step.fail {
					observed = at
				}
				read(step.name, runAt.Add(time.Second), observed, step.fail)
				lcRestart()
				read(step.name+" after restart", runAt.Add(time.Second), observed, step.fail)
			}
			if c.extension != "" {
				apply(consent.Grant{RequestID: "withdraw-extension", Deny: []string{c.extension}})
				count := len(*calls)
				_ = refresh(at.Add(65 * time.Minute))
				if len(*calls) != count {
					t.Error("dispatched after refresh permission was withdrawn")
				}
			}
			apply(consent.Grant{RequestID: "withdraw", Deny: []string{c.scope}})
			count := len(*calls)
			_ = refresh(at.Add(90 * time.Minute))
			if len(*calls) != count {
				t.Error("dispatched after permission was withdrawn")
			}
			assertHidden("after withdrawal", at.Add(90*time.Minute), false)
			lcRestart()
			assertHidden("after withdrawal and restart", at.Add(90*time.Minute), false)
			apply(consent.Grant{RequestID: "forget", Forget: []string{c.scope}})
			lcRestart()
			allow.RequestID = "reallow"
			apply(allow)
			assertHidden("after forget, restart and regrant", at.Add(91*time.Minute), true)
			if c.tool == "deepseek" && deepseekResidue(t, cache) != "" {
				t.Error("Forget retained balance or peak on disk")
			}
		})
	}
}

// All helper providers go through the same audited, one-provider process.
// Emit the same normalized shape for each provider so every dispatch, capture
// and withdrawal is exercised without depending on a vendor or a login file.
func TestD506_LifecycleCodexBarPermissions(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_CODEXBAR", "")
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	t.Setenv("MODELPLAN_IDENTITY", "")
	p := cbPaths(t)
	providers := make([]string, 0, len(CodexBarProviders))
	for provider := range CodexBarProviders {
		providers = append(providers, provider)
	}
	slices.Sort(providers)
	permit := func(allowed bool) {
		t.Helper()
		if err := consent.Change(consent.Path(), func(s *consent.State) error {
			for _, provider := range providers {
				if err := consent.Set(s, provider, allowed, "codexbar:"+provider, BackendCodexBar, time.Now()); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}

	dir := t.TempDir()
	bin, log := filepath.Join(dir, "helper"), filepath.Join(dir, "calls")
	testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_CALLS", log)
	script := "#!/bin/sh\n[ ! -f \"$HOME/.modelplan-test-tool-env\" ] || . \"$HOME/.modelplan-test-tool-env\"\n" + fakeConfigMetadata(t) + `
printf '%s\n' "$2" >> "$MODELPLAN_TEST_LIFECYCLE_CALLS"
case "$MODELPLAN_TEST_LIFECYCLE_FAILURE" in
timeout)
  printf '[{"provider":"%s","error":{"code":4}}]\n' "$2"
  exit 4 ;;
helper-error)
  exit 1 ;;
helper-error-after-output)
  printf '[{"provider":"%s","usage":{"primary":{"usedPercent":50,"windowMinutes":300}}}]\n' "$2"
  exit 1 ;;
bad-answer)
  printf '{broken JSON'
  exit 0 ;;
bad-windows)
  printf '[{"provider":"%s","usage":{"primary":{"usedPercent":-1},"identity":{"accountID":"original-account"}}}]\n' "$2"
  exit 0 ;;
other-account)
  printf '[{"provider":"%s","usage":{"primary":{"usedPercent":-1},"identity":{"accountID":"another-account"}}}]\n' "$2"
  exit 0 ;;
sign-out)
  if [ "$2" = kiro ]; then
    printf '%s\n' "[{\"provider\":\"kiro\",\"error\":{\"code\":1,\"kind\":\"provider\",\"message\":\"Not logged in to Kiro. Run 'kiro-cli login' first.\"}}]"
    exit 1
  fi ;;
esac
printf '[{"provider":"%s","source":"api","usage":{"primary":{"usedPercent":25,"windowMinutes":300},"identity":{"accountID":"original-account"}}}]\n' "$2"
`
	if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}

	refresh := func(at time.Time, allowed bool) {
		t.Helper()
		err := RefreshCodexBar(context.Background(), p, bin, at)
		if (err == nil) != allowed {
			t.Fatalf("refresh at %v, allowed %t: %v", at, allowed, err)
		}
	}
	calls := func() []string {
		t.Helper()
		logged, err := os.ReadFile(log)
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		return strings.Fields(string(logged))
	}
	assertNoReading := func(at time.Time, allowed bool) {
		t.Helper()
		for _, provider := range providers {
			row := lcPermissionRow(t, p, provider, at, allowed)
			for _, account := range row.Accounts {
				if len(account.Windows) > 0 {
					t.Errorf("%s: helper reading visible at %v", provider, at)
				}
			}
		}
	}
	read := func(t *testing.T, at, observed time.Time, failed bool) {
		t.Helper()
		wantState := rows.StateFresh
		if failed {
			wantState = rows.StateStale
		}
		for _, provider := range providers {
			row := lcPermissionRow(t, p, provider, at, true)
			ok := slices.ContainsFunc(row.Accounts, func(account rows.Account) bool {
				return account.ObservedAt != nil && account.ObservedAt.Equal(observed) &&
					slices.ContainsFunc(account.Windows, func(w rows.Window) bool {
						return w.RemainingPercent != nil && *w.RemainingPercent == 75
					})
			})
			if !ok || row.State != wantState {
				t.Errorf("%s: reading from %v missing or freshness wrong at %v (state %s, reason %s)", provider, observed, at, row.State, row.Reason.Code)
			}
		}
	}

	refresh(cbNow, false)
	if len(calls()) != 0 {
		t.Fatal("helper launched before permission")
	}
	assertNoReading(cbNow, false)
	permit(true)
	testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", "")
	refresh(cbNow, true)
	if !slices.Equal(calls(), providers) {
		t.Fatalf("first read did not call each provider separately: %v", calls())
	}
	read(t, cbNow.Add(time.Second), cbNow, false)
	lcRestart()
	read(t, cbNow.Add(time.Second), cbNow, false)

	failedAt := cbNow.Add(time.Minute)
	testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", "timeout")
	refresh(failedAt, true)
	r := ReadPermitted(p, failedAt)
	for _, provider := range providers {
		if !slices.ContainsFunc(r.Sources, func(s SourceStatus) bool {
			return s.Source == "codexbar:"+provider && s.ErrorCode == "timeout"
		}) {
			t.Errorf("%s: timeout did not reach the report", provider)
		}
	}
	t.Run("retains_last_reading", func(t *testing.T) {
		read(t, failedAt, cbNow, true)
		lcRestart()
		read(t, failedAt, cbNow, true)
	})

	recoveredAt := cbNow.Add(60 * time.Minute)
	testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", "")
	refresh(recoveredAt, true)
	wantCalls := append(append(slices.Clone(providers), providers...), providers...)
	if !slices.Equal(calls(), wantCalls) {
		t.Fatalf("failure and recovery did not call each provider separately: %v", calls())
	}
	read(t, recoveredAt.Add(time.Second), recoveredAt, false)
	lcRestart()
	read(t, recoveredAt.Add(time.Second), recoveredAt, false)

	for i, failure := range []string{"missing-helper", "helper-error", "helper-error-after-output", "bad-answer", "bad-windows"} {
		t.Run(failure, func(t *testing.T) {
			at := recoveredAt.Add(time.Duration(i+1) * time.Minute)
			testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", failure)
			helper := bin
			if failure == "missing-helper" {
				helper = ""
			}
			if err := RefreshCodexBar(context.Background(), p, helper, at); err != nil {
				t.Fatal(err)
			}
			read(t, at, recoveredAt, true)
		})
	}
	t.Run("confirmed_sign_out", func(t *testing.T) {
		at := recoveredAt.Add(6 * time.Minute)
		testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", "sign-out")
		refresh(at, true)
		r := ReadPermitted(p, at)
		if slices.ContainsFunc(r.Accounts, func(a Account) bool { return a.Source == "codexbar:kiro" }) ||
			!slices.ContainsFunc(r.Sources, func(s SourceStatus) bool {
				return s.Source == "codexbar:kiro" && s.ErrorCode == "not_signed_in"
			}) {
			t.Fatalf("confirmed sign-out did not clear Kiro: %+v", r)
		}
	})
	t.Run("other_account_without_usable_windows", func(t *testing.T) {
		at := recoveredAt.Add(7 * time.Minute)
		testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", "other-account")
		refresh(at, true)
		assertNoReading(at, true)
	})
	refresh(recoveredAt.Add(8*time.Minute), true)
	wantCalls = calls()

	permit(false)
	refresh(recoveredAt.Add(CodexBarEvery), false)
	if !slices.Equal(calls(), wantCalls) {
		t.Fatal("helper launched after withdrawal")
	}
	assertNoReading(recoveredAt, false)
	lcRestart()
	assertNoReading(recoveredAt, false)
	for _, provider := range providers {
		if err := EraseScope(p, consent.HelperScope(provider, false), true); err != nil {
			t.Fatal(err)
		}
	}
	if snap := loadCodexBar(p.Cache); snap != nil && len(snap.Providers) != 0 {
		t.Errorf("Forget left %d helper captures on disk", len(snap.Providers))
	}
	lcRestart()
	permit(true)
	assertNoReading(recoveredAt, true)
}
