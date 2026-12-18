// SPDX-License-Identifier: MIT
package wire_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Q2: the display object reaches only a client that declared quotaDisplayV1, on accounts and on a row without one.
func TestQuotaDisplayOnlyForNegotiatedClients(t *testing.T) {
	display := []rows.QuotaDisplay{{State: rows.QuotaStateNormal, Cells: make([]rows.QuotaCell, 2)}}
	projection := rows.Projection{Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{{QuotaDisplay: display}}}, {ID: "kimi", QuotaDisplay: display}}}
	for _, negotiated := range []bool{false, true} {
		b, err := json.Marshal(wire.ProjectWithEvents(projection, nil, false, true, true, false, true, false, false, true, true, negotiated))
		if err != nil {
			t.Fatal(err)
		}
		want := map[bool]int{true: 2}[negotiated]
		if got := strings.Count(string(b), `"quotaDisplay"`); got != want {
			t.Errorf("negotiated=%v: %d display objects, want %d in %s", negotiated, got, want, b)
		}
	}
	if projection.Rows[0].Accounts[0].QuotaDisplay == nil || projection.Rows[1].QuotaDisplay == nil {
		t.Fatal("projection mutated the shared snapshot")
	}
}
