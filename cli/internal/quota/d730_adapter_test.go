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
	if len(readerAdapters) != 1 || readerAdapters["claude"] == nil {
		t.Errorf("D726 step 1 must register only Claude, got %d adapters", len(readerAdapters))
	}
	want := map[string]string{
		"claude.saved_login": consent.ScopeClaudeAccountUsageSavedLogin,
	}
	for _, route := range registry.Routes {
		scope, migrated := want[route.ID]
		if !migrated {
			if route.Adapter != "" {
				t.Errorf("%s declares adapter %q before its D726 stage", route.ID, route.Adapter)
			}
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
