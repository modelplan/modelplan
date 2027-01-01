// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

var savedKeyTools = []struct{ tool, keyEnv, scope string }{
	{"opencodego", "OPENCODE_API_KEY", consent.ScopeOpenCodeGoAccountUsageAPIKey},
	{"zai", "Z_AI_API_KEY", consent.ScopeZaiAccountUsageAPIKey},
	{"deepseek", "DEEPSEEK_API_KEY", consent.ScopeDeepSeekAccountUsageAPIKey},
}

// olderKeyFile is a profile with a connection from before the permissions existed and a key file without an index.
func olderKeyFile(t *testing.T, tool, keyEnv, envKey, entry string, connect, detected bool) (*SharedBackend, string) {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	for _, c := range savedKeyTools {
		t.Setenv(c.keyEnv, "")
	}
	t.Setenv(keyEnv, envKey)
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	data := `{"schemaVersion":1,"providers":{"` + tool + `":` + entry + `}}`
	if err := os.WriteFile(filepath.Join(cache, "reader-keys-v1.json"), []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
	if connect {
		if err := quota.SetConnection(paths(consent.Capture()).ConnectionsFile, quota.QuotaSource{Provider: tool, Backend: quota.BackendNative, Enabled: true}); err != nil {
			t.Fatal(err)
		}
	}
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
		return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: tool, Preferred: "native", ReaderID: "native:" + tool}, Detected: detected}}}
	}, Paths: paths, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	return b, cache
}

func savedKeyRow(t *testing.T, b *SharedBackend, tool string) (rows.Row, wire.ConsentFacts) {
	t.Helper()
	view, err := b.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range view.Projection.Rows {
		if row.ID == tool {
			return row, view.Consent
		}
	}
	t.Fatalf("no %s row", tool)
	return rows.Row{}, view.Consent
}

func grantScope(t *testing.T, b *SharedBackend, scope string) {
	t.Helper()
	state := consent.Capture().State()
	if _, err := b.Grant(context.Background(), wire.ConsentGrantParams{RequestID: "saved-key-" + scope, ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: []string{scope}}); err != nil {
		t.Fatal(err)
	}
}

// #4291: a possible older saved key holds the reading back. The row says so, never that a key is missing, and the
// scope that ends the state can be chosen, also when nothing else detects the tool.
func TestSavedKeyWaitsIsSaidAndCanBeDecided(t *testing.T) {
	for _, c := range savedKeyTools {
		for name, state := range map[string]struct {
			envKey   string
			detected bool
		}{"variable set": {"synthetic-environment-0002", true}, "no variable": {"", true}, "nothing else detected": {"", false}} {
			t.Run(c.tool+"/"+name, func(t *testing.T) {
				b, _ := olderKeyFile(t, c.tool, c.keyEnv, state.envKey, `{"key":"synthetic-saved-0001"}`, true, state.detected)
				row, facts := savedKeyRow(t, b, c.tool)
				want := rows.Text{EN: "Saved key needs permission", ZH: "保存的密钥需要授权"}
				if row.Reason.Code != rows.CodeSavedKeyWaits || row.Reason.Text != want || row.State != rows.StateNeedsAction {
					t.Errorf("row = %s %+v", row.State, row.Reason)
				}
				if step := (rows.Text{EN: "An older saved key may be here. Allow API key reading to show the quota.", ZH: "可能有以前保存的密钥。授权读取 API 密钥后才会显示额度。"}); row.NextStep == nil || row.NextStep.Text != step {
					t.Errorf("next step = %+v", row.NextStep)
				}
				offered := false
				for _, scope := range facts.Scopes {
					offered = offered || scope.Scope == c.scope && scope.Detected && !scope.Retired && scope.State == wire.ConsentUnset && scope.Disabled == nil && !scope.CleanupPending
				}
				if !offered {
					t.Errorf("the key scope cannot be chosen: %+v", facts.Scopes)
				}
				for _, route := range facts.ReaderRoutes {
					if route.Scope == c.scope && (route.Admitted || route.Reason != "consent_required" || route.Presence == "absent") {
						t.Errorf("route = %+v", route)
					}
				}
				grantScope(t, b, c.scope)
				if row, _ = savedKeyRow(t, b, c.tool); row.Reason.Code != rows.CodeNotReadYet {
					t.Errorf("after the permission: %+v, want the first reading", row.Reason)
				}
			})
		}
	}
}

// The GLM key scope is on by default, so the engine finds an older saved key without a connection too.
func TestSavedKeyWaitsForGLMWithoutAConnection(t *testing.T) {
	b, _ := olderKeyFile(t, "zai", "Z_AI_API_KEY", "", `{"key":"synthetic-saved-0001"}`, false, true)
	if row, _ := savedKeyRow(t, b, "zai"); row.Reason.Code != rows.CodeSavedKeyWaits {
		t.Errorf("row = %+v", row.Reason)
	}
}

// OpenCode Go was read with the key OpenCode saved, and an older key file now holds that reading back. The
// subscription keeps its place with "?", because only the user can end this.
func TestSavedKeyWaitsKeepsThePlaceOfAReadSubscription(t *testing.T) {
	b, cache := olderKeyFile(t, "opencodego", "OPENCODE_API_KEY", "", `{"key":"synthetic-saved-0001"}`, true, true)
	store := filepath.Join(os.Getenv("XDG_DATA_HOME"), "opencode")
	if err := os.MkdirAll(store, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store, "auth.json"), []byte(`{"opencode-go":{"type":"api","key":"synthetic-store-0003"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("OPENCODE_DB", "")
	grantScope(t, b, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore)
	at, ref := time.Now().Add(-time.Hour), "0123456789abcdef"
	quota.RememberReadBefore(cache, rows.Projection{Rows: []rows.Row{{ID: "opencodego", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{
		{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, ObservedAt: &at}}}}}, consent.Capture().Fence())
	row, _ := savedKeyRow(t, b, "opencodego")
	if row.Reason.Code != rows.CodeSavedKeyWaits || !slices.Contains(row.Surfaces, rows.SurfaceDock) || len(row.Accounts) != 1 ||
		row.Accounts[0].ValueState != rows.ValueStateNone || row.Accounts[0].LastFailure == nil || row.Accounts[0].LastFailure.Code != rows.CodeSavedKeyWaits {
		t.Errorf("row = %+v surfaces %v accounts %+v", row.Reason, row.Surfaces, row.Accounts)
	}
}

// An entry that holds no usable key used to give way to the environment key. The row now names the key, and the key
// form knows that there is one to replace or remove.
func TestUnusableSavedEntryCanBeReplacedOrRemoved(t *testing.T) {
	for _, c := range savedKeyTools {
		for name, envKey := range map[string]string{"variable set": "synthetic-environment-0002", "no variable": ""} {
			t.Run(c.tool+"/"+name, func(t *testing.T) {
				b, cache := olderKeyFile(t, c.tool, c.keyEnv, envKey, `{"key":"two words"}`, true, true)
				grantScope(t, b, c.scope)
				if row, _ := savedKeyRow(t, b, c.tool); row.Reason.Code != rows.CodeSavedKeyRefused {
					t.Errorf("row = %+v", row.Reason)
				}
				h := ReaderKeyHandlers(ReaderKeyConfig{Dir: cache})
				body := `{"provider":"` + c.tool + `","region":"none","key":""}`
				if r, _, err := callReaderKey(t, h, "readerkey/status", body); err != nil || !r.Present || !r.Refused || !r.Unusable {
					t.Errorf("status = %+v, %v", r, err)
				}
				if r, _, err := callReaderKey(t, h, "readerkey/remove", body); err != nil || r.Outcome != wire.ReaderKeyRemoved || r.Present || r.Refused || r.Unusable {
					t.Errorf("remove = %+v, %v", r, err)
				}
				if row, _ := savedKeyRow(t, b, c.tool); row.Reason.Code == rows.CodeSavedKeyRefused {
					t.Errorf("after the removal: %+v", row.Reason)
				}
			})
		}
	}
}
