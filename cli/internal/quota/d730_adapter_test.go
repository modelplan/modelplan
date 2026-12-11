// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestD730_AdapterRoutesDeclareTheAdmittedScope(t *testing.T) {
	body, err := os.ReadFile("routes.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry struct {
		Routes []struct {
			ID, Reader, Scope, Adapter string
		}
	}
	if err := json.Unmarshal(body, &registry); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"claude.saved_login":          consent.ScopeClaudeAccountUsageSavedLogin,
		"copilot.runtime":             consent.ScopeCopilotRuntimeUsage,
		"antigravity.language_server": consent.ScopeAntigravityRuntimeUsage,
		"antigravity.hub":             consent.ScopeAntigravityRuntimeUsage,
		"antigravity.agy_cli":         consent.ScopeAntigravityRuntimeUsage,
		"kiro.runtime":                consent.ScopeKiroRuntimeUsage,
	}
	for _, route := range registry.Routes {
		scope, migrated := want[route.ID]
		if !migrated {
			continue
		}
		if route.Adapter != route.Reader || route.Scope != scope {
			t.Errorf("%s: got adapter %q and scope %q, want %q and %q", route.ID, route.Adapter, route.Scope, route.Reader, scope)
		}
		if adapter := readerAdapters[route.Reader]; adapter == nil || adapter.ConsentScope() != route.Scope || nativeReaders[route.Reader] == nil {
			t.Errorf("%s: compiled adapter and consent scope differ from registry", route.ID)
		}
		delete(want, route.ID)
	}
	if len(want) != 0 {
		t.Errorf("missing adapter routes: %v", want)
	}
}

func TestD730_AdapterBlackboxRecordsThePublishedCard(t *testing.T) {
	for _, tc := range []struct {
		tool, route, scope string
		setup              func(*testing.T) lcDriver
	}{
		{"claude", "saved-login", consent.ScopeClaudeAccountUsageSavedLogin, lcManaged("claude")},
		{"copilot", "stdio", consent.ScopeCopilotRuntimeUsage, lcCopilot},
		{"antigravity", "loopback", consent.ScopeAntigravityRuntimeUsage, lcAntigravityFlags("")},
		{"kiro", "acp", consent.ScopeKiroRuntimeUsage, lcKiro},
	} {
		t.Run(tc.tool, func(t *testing.T) {
			d := tc.setup(t)
			cache := t.TempDir()
			if err := blackbox.Enable(cache); err != nil {
				t.Fatal(err)
			}
			if err := ExecuteScopeRefresh(context.Background(), lcPaths(cache), tc.scope, d.at); err != nil {
				t.Fatal(err)
			}
			record := lastRecord(t, cache)
			card := lcObserveAt(lcPaths(cache), tc.tool, d.source, d.at)
			if card.account == nil || record.Route != tc.route || record.Card != "fresh" || record.CardWindows != len(card.account.Windows) {
				t.Fatalf("round does not describe the card: %+v", record)
			}
			if len(record.Responses) == 0 || record.Responses[len(record.Responses)-1].Shape == nil {
				t.Fatalf("round has no scrubbed response shape: %+v", record)
			}
			productionConsent(t, tc.tool, false)
			if err := ExecuteScopeRefresh(context.Background(), lcPaths(cache), tc.scope, d.at.Add(time.Hour)); err == nil {
				t.Fatal("revoked route admitted a read")
			}
			if got := lcObserveAt(lcPaths(cache), tc.tool, d.source, d.at.Add(time.Hour)); got.account != nil {
				t.Fatalf("the revoked account is still displayed: %+v", got.account)
			}
			assertRingClean(t, cache, "synthetic-access-token")
		})
	}
}
