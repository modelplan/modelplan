// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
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

// #3050: from five rows a spent grant still says when it lapses, never that anything comes back.
func TestASpentGrantInADenseRowExpiresAndNeverComesBack(t *testing.T) {
	spent := grant(0, 5*day)
	spent.Limit, spent.Pool = "main", "main" // the account's own pool, so the grant fills the row's column
	row := at(project(sixWith(sub{tool: "codex", windows: []rows.WindowInput{spent}})...), now).Glance.Rows
	i := slices.IndexFunc(row, func(r wire.SurfaceRow) bool { return r.RowID == "codex" })
	if len(row) != 6 || i < 0 || row[i].Long == nil {
		t.Fatalf("the fixture draws no dense cell for the grant: %+v", row)
	}
	cell := row[i].Long
	if strings.Contains(cell.Detail.ZH, "恢复") || strings.Contains(cell.Detail.EN, "back") {
		t.Errorf("a grant is said to come back: %+v", cell.Detail)
	}
	// The window is no titled column, so its name stays in front of the long form.
	if long, short := text("其他额度 · 5天后到期", "Other limit · expires in 5d"), text("5天后到期", "expires in 5d"); cell.Detail != long || cell.DetailShort != short {
		t.Errorf("detail %+v, short %+v, want %+v / %+v", cell.Detail, cell.DetailShort, long, short)
	}
}
