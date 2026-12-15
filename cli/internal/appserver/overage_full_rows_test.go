// SPDX-License-Identifier: MIT
package appserver

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// AUD-07: Copilot's reading is unbound (no verified subscription ref), so the per-subscription forecast list drops it.
// "Full" (overage allowed at 100%) has to travel on the window itself, or every surface reads 0% left as used up.
func TestUnboundCopilotOverageTravelsOnTheRowsWindow(t *testing.T) {
	now := time.Now().UTC()
	reset := now.Add(10 * 24 * time.Hour)
	used, remaining := 100.0, 0.0
	build := func(pace string) map[string]any {
		window := quota.Window{Kind: "monthly", Limit: "premium_interactions", WindowMinutes: 30 * 24 * 60, UsedPercent: &used, RemainingPercent: &remaining, ResetsAt: &reset, ResetMode: "fixed", ObservedAt: now, Pace: pace}
		in := rows.Input{Now: now, ConsentGeneration: 1, Catalogue: []rows.CatalogueEntry{{ToolID: "copilot", Detected: true, ReaderExists: true}}, Consents: []rows.ConsentRecord{{ToolID: "copilot", Generation: 1, State: rows.ConsentAllowed}}}
		quota.AppendReportRows(&in, quota.Report{Accounts: []quota.Account{{Source: "native:copilot", Via: "native", ObservedAt: now, Windows: []quota.Window{window}}}}, false)
		p := rows.Build(in)
		if err := rows.Validate(in, p); err != nil {
			t.Fatal(err)
		}
		encoded, err := json.Marshal(wire.Project(p))
		if err != nil {
			t.Fatal(err)
		}
		var doc struct{ Rows []struct{ Accounts []struct{ Windows []map[string]any } } }
		if err := json.Unmarshal(encoded, &doc); err != nil {
			t.Fatal(err)
		}
		for _, row := range doc.Rows {
			for _, account := range row.Accounts {
				if len(account.Windows) == 1 {
					return account.Windows[0]
				}
			}
		}
		t.Fatalf("no Copilot window in %s", encoded)
		return nil
	}
	if got := build("full"); got["full"] != true {
		t.Fatalf("overage-allowed window lost its full fact: %v", got)
	}
	if got := build("exhausted"); got["full"] != nil {
		t.Fatalf("exhausted window claims full: %v", got)
	}
}
