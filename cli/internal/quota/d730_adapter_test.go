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
	"github.com/modelplan/modelplan/cli/internal/testenv"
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
	// D825 P1: the registry and the compiled providers are compared both ways instead of against a fixed list of three.
	declared := map[string]bool{}
	for _, route := range registry.Routes {
		declared[route.ID] = true
		owner, owned := providers.Owner(route.ID)
		if route.Adapter == "" {
			if owned {
				t.Errorf("%s is provided by %s but the registry names no adapter", route.ID, owner)
			}
			continue
		}
		adapter := readerAdapters[route.Reader]
		// One collector each: the shared native reader, or the adapter's own account snapshot (Codex).
		_, collects := adapter.(accountCollector)
		if route.Adapter != route.Reader || !owned || owner != route.Adapter || adapter == nil ||
			!providerDeclaresPermission(route.ID, route.Scope) || (nativeReaders[route.Reader] == nil) != collects {
			t.Errorf("%s: compiled adapter, provider route and consent scope differ from registry", route.ID)
		}
	}
	for vendor, adapter := range readerAdapters {
		for _, route := range providers.Routes(vendor) {
			if !declared[route.ID] {
				t.Errorf("%s: %s declares a route missing from the registry", vendor, route.ID)
			}
		}
		if len(providers.Routes(vendor)) == 0 || adapter.Vendor() != vendor {
			t.Errorf("%s: adapter registers no routes", vendor)
		}
	}
}

func providerDeclaresPermission(id, scope string) bool {
	owner, ok := providers.Owner(id)
	if !ok {
		return false
	}
	for _, route := range providers.Routes(owner) {
		if route.ID == id {
			return route.Permission == scope
		}
	}
	return false
}

func TestD730_AdapterBlackboxRecordsThePublishedCard(t *testing.T) {
	const tool = "claude"
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	d := lcManaged(tool)(t)
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	verify := func(at time.Time, state, decision, code string) blackbox.Record {
		t.Helper()
		if err := ExecuteScopeRefresh(context.Background(), lcPaths(cache), scope, at); err != nil {
			t.Fatal(err)
		}
		record := lastRecord(t, cache)
		card := lcObserveAt(lcPaths(cache), tool, d.source, at)
		if card.account == nil || record.Route != "saved-login" || record.Card != state || record.CardWindows != len(card.account.Windows) ||
			record.Cache != decision || record.Code != code {
			t.Fatalf("round does not describe the card: %+v", record)
		}
		return record
	}
	record := verify(d.at, "fresh", "replaced", "")
	if len(record.Responses) == 0 || record.Responses[len(record.Responses)-1].Shape == nil {
		t.Fatalf("round has no scrubbed response shape: %+v", record)
	}
	d.fault(lcHTTP401)
	verify(d.at.Add(5*time.Minute), "stale", "kept_last_good", "http_401")
	productionConsent(t, tool, false)
	if err := ExecuteScopeRefresh(context.Background(), lcPaths(cache), scope, d.at.Add(time.Hour)); err == nil {
		t.Fatal("revoked route admitted a read")
	}
	if got := lcObserveAt(lcPaths(cache), tool, d.source, d.at.Add(time.Hour)); got.account != nil {
		t.Fatalf("the revoked account is still displayed: %+v", got.account)
	}
	assertRingClean(t, cache, "synthetic-access-token")
}

func TestD730_CopilotRecordsRetainedCardAfterRPCFailure(t *testing.T) {
	d := lcCopilot(t)
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	verify := func(at time.Time, state, code string) blackbox.Record {
		t.Helper()
		if err := ExecuteScopeRefresh(context.Background(), lcPaths(cache), consent.ScopeCopilotRuntimeUsage, at); err != nil {
			t.Fatal(err)
		}
		record := lastRecord(t, cache)
		card := lcObserveAt(lcPaths(cache), "copilot", d.source, at)
		if card.account == nil || record.Provider != "copilot" || record.Route != "stdio" || record.Card != state ||
			record.CardWindows != len(card.account.Windows) || record.Code != code || record.Skip != "" {
			t.Fatalf("runtime round does not describe the card: %+v", record)
		}
		return record
	}
	fresh := verify(d.at, "fresh", "")
	if len(fresh.Responses) != 1 || fresh.Responses[0].Shape == nil {
		t.Fatalf("Copilot quota shape missing: %+v", fresh)
	}
	testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_MESSAGE", "synthetic private RPC message")
	failed := verify(d.at.Add(10*time.Minute), "stale", "rpc_error")
	if failed.Cache != "kept_last_good" || failed.Windows == nil || *failed.Windows != 0 {
		t.Fatalf("failed attempt confused with retained quota: %+v", failed)
	}
	assertRingClean(t, cache, "synthetic private RPC message")
}

func TestD730_AntigravityRecordsThePublishedCard(t *testing.T) {
	d := lcAntigravityHub(antigravitySummaryFixture)(t)
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	p := lcPaths(cache)
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeAntigravityRuntimeUsage, d.at); err != nil {
		t.Fatal(err)
	}
	record := lastRecord(t, cache)
	card := lcObserveAt(p, "antigravity", d.source, d.at)
	if card.account == nil || record.Provider != "antigravity" || record.Route != "loopback" ||
		record.Card != "fresh" || record.CardWindows != len(card.account.Windows) {
		t.Fatalf("Antigravity round does not describe the card: %+v", record)
	}
	if len(record.Responses) == 0 || record.Responses[0].Shape == nil {
		t.Fatalf("Antigravity round has no response shape: %+v", record)
	}
	assertRingClean(t, cache, hubToken)
}

func TestD730_KiroRecordsThePublishedCard(t *testing.T) {
	d := lcKiro(t)
	cache := t.TempDir()
	if err := blackbox.Enable(cache); err != nil {
		t.Fatal(err)
	}
	p := lcPaths(cache)
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeKiroRuntimeUsage, d.at); err != nil {
		t.Fatal(err)
	}
	record := lastRecord(t, cache)
	card := lcObserveAt(p, "kiro", d.source, d.at)
	if card.account == nil || record.Provider != "kiro" || record.Route != "acp" ||
		record.Card != "fresh" || record.CardWindows != len(card.account.Windows) {
		t.Fatalf("Kiro round does not describe the card: %+v", record)
	}
	if len(record.Responses) != 1 || record.Responses[0].Shape == nil {
		t.Fatalf("Kiro usage shape missing: %+v", record)
	}
	assertRingClean(t, cache, "KIRO PRO")
}
