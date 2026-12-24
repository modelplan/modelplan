// SPDX-License-Identifier: MIT
package surfaces

import (
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

func grant(left float64, expires time.Duration) rows.WindowInput {
	return rows.WindowInput{Kind: "monthly", Limit: "Welcome", Pool: "other", OneTime: true, ExpiresAt: in(expires), RemainingPercent: &left}
}

// #2866: a one-time grant is worded as an expiry, and the strip has no mark for it.
func TestGrantExpiresInTheGlance(t *testing.T) {
	alone := Build(Input{Projection: project(sub{tool: "kiro", windows: []rows.WindowInput{grant(80, 2*day)}}), Zone: time.UTC, Now: now})
	row := alone.Glance.Rows[0]
	if row.Value.EN != "80" || row.Detail.EN != "expires in 2d" || row.Detail.ZH != "2天后到期" || row.Bar == nil || row.Bar.Needle != nil {
		t.Fatalf("grant row: %+v", row)
	}
	if !strings.Contains(row.Spoken.EN, "expires in 2d") || !strings.Contains(row.Spoken.ZH, "2天后到期") {
		t.Fatalf("spoken: %+v", row.Spoken)
	}
	tile := alone.Widget.Rows[0]
	for _, text := range []string{row.Spoken.EN, row.Detail.EN, tile.Spoken.EN, tile.Label.EN, tile.LabelLong.EN} {
		if strings.Contains(text, "reset") || strings.Contains(text, "back") {
			t.Errorf("grant worded as a reset: %q", text)
		}
	}
	if len(row.Lane.Resets) != 0 {
		t.Fatalf("strip draws a reset for a grant: %+v", row.Lane)
	}

	// Beside the plan the grant neither replaces it nor adds a mark; even spent, it blocks nothing.
	for _, left := range []float64{80, 0} {
		both := Build(Input{Projection: project(sub{tool: "kiro", windows: []rows.WindowInput{month(60, 5*day), grant(left, 2*day)}}), Zone: time.UTC, Now: now})
		row = both.Glance.Rows[0]
		if row.Value.EN != "60" || len(row.Lane.Resets) != 1 || !row.Lane.Resets[0].Equal(now.Add(5*day)) || len(row.Lane.Bands) != 1 || !row.Lane.Bands[0].Usable {
			t.Fatalf("grant at %v%% changed the plan row: %+v lane %+v", left, row, row.Lane)
		}
	}
}
