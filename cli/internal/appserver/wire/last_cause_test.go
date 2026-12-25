// SPDX-License-Identifier: MIT
package wire_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3001: only a lastCauseV1 client receives lastCause; an older decoder refuses unknown keys.
func TestLastCauseOnlyForNegotiatedClients(t *testing.T) {
	projection := rows.Projection{Rows: []rows.Row{{ID: "kiro", Reason: rows.Reason{Code: rows.CodeNeverRead, LastCause: rows.CodeNetwork}}}}
	for _, negotiated := range []bool{false, true} {
		b, err := json.Marshal(wire.ProjectWithEvents(projection, nil, false, true, true, true, true, false, false, true, true, true, true, true, true, negotiated))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), `"lastCause":"network"`) != negotiated || !negotiated && strings.Contains(string(b), "lastCause") {
			t.Errorf("negotiated=%v: %s", negotiated, b)
		}
	}
	if projection.Rows[0].Reason.LastCause == "" {
		t.Fatal("projection mutated the shared snapshot")
	}
}
