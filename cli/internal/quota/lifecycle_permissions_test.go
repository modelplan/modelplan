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
				for _, w := range a.Windows {
					if w.ReadScope != c.scope {
						t.Errorf("%s: window %s is attributed to %q, want %q", stage, w.ID, w.ReadScope, c.scope)
					}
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
