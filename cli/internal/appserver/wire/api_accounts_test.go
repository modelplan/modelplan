// SPDX-License-Identifier: MIT
package wire

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

func apiProjection() rows.Projection {
	balance, baseline := 36.0, 60.0
	since := time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC)
	return rows.Projection{Rows: []rows.Row{{ID: "deepseek", Accounts: []rows.Account{{Kind: rows.AccountKindAPI, Windows: []rows.Window{},
		Credits: &rows.Credits{Balance: &balance, Unit: "money", Currency: "CNY", Baseline: &baseline, BaselineSince: &since}}}}}}
}

// D544: kind and baseline reach only a client that declared apiAccountsV1; an older app gets the
// balance-only account it already showed, and the shared snapshot is never mutated.
func TestAPIAccountFieldsRequireNegotiatedCapability(t *testing.T) {
	original := apiProjection()
	legacy := ProjectWithEvents(original, nil, false, true, true, true, true, true, false, false)
	account := legacy.Rows[0].Accounts[0]
	if account.Kind != "" || account.Credits.Baseline != nil || account.Credits.BaselineSince != nil {
		t.Fatalf("unnegotiated client received D544 fields: %+v %+v", account, account.Credits)
	}
	if account.Credits.Balance == nil || *account.Credits.Balance != 36 || account.Credits.Currency != "CNY" {
		t.Fatalf("legacy balance changed: %+v", account.Credits)
	}
	raw, err := json.Marshal(account)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "baseline") || strings.Contains(string(raw), `"kind"`) {
		t.Fatalf("legacy JSON carries D544 keys: %s", raw)
	}
	negotiated := ProjectWithEvents(original, nil, false, false, false, false, false, false, false, true)
	if got := negotiated.Rows[0].Accounts[0]; got.Kind != rows.AccountKindAPI || got.Credits.Baseline == nil || *got.Credits.Baseline != 60 {
		t.Fatalf("negotiated client lost D544 fields: %+v", got)
	}
	if o := original.Rows[0].Accounts[0]; o.Kind != rows.AccountKindAPI || o.Credits.Baseline == nil {
		t.Fatal("projection mutated the shared snapshot")
	}
	if p := Project(original); p.Rows[0].Accounts[0].Kind != "" {
		t.Fatal("Project (no capabilities) kept kind")
	}
}

// The committed captures are the golden fixtures the Swift decode test reads: the negotiated one has the
// API kind and baseline and no window; the legacy one differs only by those keys.
func TestAPIAccountGoldenCaptures(t *testing.T) {
	read := func(name string) map[string]any {
		b, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "schema", "app-cli", "captures", name))
		if err != nil {
			t.Fatal(err)
		}
		var v map[string]any
		if err := json.Unmarshal(b, &v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	account := func(v map[string]any) map[string]any {
		row := v["result"].(map[string]any)["data"].(map[string]any)["projection"].(map[string]any)["rows"].([]any)[0].(map[string]any)
		return row["accounts"].([]any)[0].(map[string]any)
	}
	api, legacy := account(read("rows-api-account.json")), account(read("rows-api-account-legacy.json"))
	if api["kind"] != "api" || len(api["windows"].([]any)) != 0 || api["resetCards"] != nil {
		t.Fatalf("api capture %v", api)
	}
	if api["credits"].(map[string]any)["baseline"] != 60.0 {
		t.Fatalf("api capture baseline %v", api["credits"])
	}
	if _, ok := legacy["kind"]; ok {
		t.Fatal("legacy capture has kind")
	}
	if _, ok := legacy["credits"].(map[string]any)["baseline"]; ok {
		t.Fatal("legacy capture has baseline")
	}
	delete(api, "kind")
	delete(api["credits"].(map[string]any), "baseline")
	delete(api["credits"].(map[string]any), "baselineSince")
	a, _ := json.Marshal(api)
	l, _ := json.Marshal(legacy)
	if string(a) != string(l) {
		t.Fatalf("legacy capture differs beyond the D544 keys:\n%s\n%s", a, l)
	}
}
