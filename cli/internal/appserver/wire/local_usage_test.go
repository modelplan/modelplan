// SPDX-License-Identifier: MIT
package wire_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #2991: only a localUsageV1 client receives localUsage; an older decoder refuses unknown keys.
func TestLocalUsageOnlyForNegotiatedClients(t *testing.T) {
	projection := rows.Projection{Rows: []rows.Row{{ID: "grok", LocalUsage: "not_counted"}}}
	for _, negotiated := range []bool{false, true} {
		b, err := json.Marshal(wire.ProjectWithEvents(projection, nil, false, true, true, true, true, false, false, true, true, true, true, true, negotiated))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), `"localUsage":"not_counted"`) != negotiated || !negotiated && strings.Contains(string(b), "localUsage") {
			t.Errorf("negotiated=%v: %s", negotiated, b)
		}
	}
	if projection.Rows[0].LocalUsage == "" {
		t.Fatal("projection mutated the shared snapshot")
	}
}
