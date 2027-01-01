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

// #4253: the conclusion reaches only a client that declared quotaConclusionV1 along with quotaDisplayV1; strict
// decoders of older clients refuse the key.
func TestQuotaConclusionOnlyForNegotiatedClients(t *testing.T) {
	said := rows.QuotaConclusion{State: rows.QuotaConclusionCannotTell}
	display := []rows.QuotaDisplay{{State: rows.QuotaStateNormal, Cells: make([]rows.QuotaCell, 2), Conclusion: &said}}
	preview := []rows.QuotaConclusionAt{{From: time.Unix(1, 0).UTC(), Conclusion: said}}
	projection := rows.Projection{Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{{QuotaDisplay: display, QuotaConclusionPreview: preview}}}}}
	for _, c := range []struct {
		display, conclusion bool
		want                int
	}{{true, true, 2}, {true, false, 0}, {false, true, 0}} {
		b, err := json.Marshal(wire.ProjectWithEvents(projection, nil, false, true, true, false, true, false, false, true, true,
			c.display, true, true, true, true, false, true, false, c.conclusion))
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Count(string(b), `"conclusion"`); got != c.want {
			t.Errorf("display=%v conclusion=%v: %d conclusions, want %d in %s", c.display, c.conclusion, got, c.want, b)
		}
		if got := strings.Contains(string(b), `"quotaConclusionPreview"`); got != (c.want > 0) {
			t.Errorf("display=%v conclusion=%v: preview sent=%v", c.display, c.conclusion, got)
		}
	}
	// Everything negotiated shares the snapshot; a client without one capability must not change it.
	if account := projection.Rows[0].Accounts[0]; account.QuotaDisplay[0].Conclusion == nil || account.QuotaConclusionPreview == nil {
		t.Fatal("projection mutated the shared snapshot")
	}
}
