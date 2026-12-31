// SPDX-License-Identifier: MIT
package wire_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #4290: the summary of an action repeats the reason of its row, so a client without causeFactsV1 gets no class there
// either: a strict decoder refuses the whole answer for one unknown key.
func Test4290SummaryClassOnlyForNegotiatedClients(t *testing.T) {
	in := rows.Input{Now: time.Date(2026, 8, 1, 12, 0, 0, 0, time.UTC), ConsentGeneration: 7,
		Catalogue:      []rows.CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
		Consents:       []rows.ConsentRecord{{ToolID: "claude", Generation: 7, State: rows.ConsentAllowed}},
		KeychainBlocks: []rows.KeychainBlock{{ToolID: "claude", Blocked: true, Status: "denied"}},
	}
	projection := rows.Build(in)
	if err := rows.Validate(in, projection); err != nil {
		t.Fatal(err)
	}
	summary := projection.RowsSummary
	if summary.State != rows.SummaryStateEmpty || summary.NextStep == nil || summary.Reason.Class == "" {
		t.Fatalf("not an action summary with a class: %+v", summary)
	}
	for _, negotiated := range []bool{false, true} {
		out := wire.ProjectWithEvents(projection, nil, false, true, true, true, true, false, false, true, true, true, true, true, true, true, true, negotiated)
		b, err := json.Marshal(out.RowsSummary)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), `"class":`) != negotiated {
			t.Errorf("negotiated=%v: %s", negotiated, b)
		}
	}
	// A client that negotiated nothing at all takes the other entrance.
	if class := wire.Project(projection).RowsSummary.Reason.Class; class != "" {
		t.Errorf("without capabilities: class %q", class)
	}
	if projection.RowsSummary.Reason.Class == "" {
		t.Fatal("projection mutated the shared snapshot")
	}
}
