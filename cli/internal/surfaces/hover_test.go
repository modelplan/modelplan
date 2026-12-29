// SPDX-License-Identifier: MIT
package surfaces

import (
	"fmt"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestOverflowCardsKeepTheirOwnMenuAndWindow(t *testing.T) {
	var members []sub
	for i := 1; i <= 12; i++ {
		members = append(members, sub{tool: "codex", ref: fmt.Sprintf("%016x", i), windows: []rows.WindowInput{week(float64(i), day)}})
	}
	p := project(members...)
	widget := at(p, now).Widget
	if len(widget.Rows) != MaxSlots || widget.Rows[MaxSlots-1].Kind != wire.SurfaceRowRest || len(widget.RestRows) != 5 {
		t.Fatalf("visible %d, behind +N %d", len(widget.Rows), len(widget.RestRows))
	}
	for i, row := range widget.RestRows {
		n := i + MaxSlots
		if row.MemberID != members[n-1].ref || row.Card == nil || !strings.Contains(row.Card.MenuLine.EN, fmt.Sprintf("%d%%", n)) ||
			len(row.Card.Windows) != 1 || *row.Card.Windows[0].RemainingFraction != float64(n)/100 {
			t.Fatalf("row %d: %+v", n, row)
		}
	}
}

func TestHoverAndMenuUseTheSameSubscriptionAsTheTileGlanceAndDeck(t *testing.T) {
	for _, tc := range []struct {
		name  string
		sub   sub
		state rows.QuotaState
		tile  wire.SurfaceTile
	}{
		{"current", plan("codex", week(34, day)), rows.QuotaStateNormal, wire.SurfaceTileNormal},
		{"early", plan("codex", runsOut(week(34, day), hour)), rows.QuotaStateRunsOut, wire.SurfaceTileNormal},
		{"spent", plan("codex", week(0, day)), rows.QuotaStateUsedUp, wire.SurfaceTileUsedUp},
		{"overage", plan("codex", full(week(0, day))), rows.QuotaStateNormal, wire.SurfaceTilePaidUse},
		{"stale", sub{tool: "codex", windows: []rows.WindowInput{week(34, day)}, age: 2 * hour}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"kept", sub{tool: "codex", windows: []rows.WindowInput{week(34, day)}, age: 2 * hour, failed: "network"}, rows.QuotaStateStale, wire.SurfaceTileKept},
		{"action", sub{tool: "codex", windows: []rows.WindowInput{week(34, day)}, age: 2 * hour, failed: "login_expired"}, rows.QuotaStateFailed, wire.SurfaceTileKept},
		{"unreadable", sub{tool: "codex", before: true, failed: "login_expired"}, rows.QuotaStateFailed, wire.SurfaceTileUnreadable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := project(tc.sub)
			account := p.Rows[0].Accounts[0]
			deck := account.QuotaDisplay[0]
			s := at(p, now)
			tile, glance := s.Widget.Rows[0], s.Glance.Rows[0]
			c := tile.Card
			if deck.State != tc.state || tile.Tile != tc.tile || c == nil || tile.MemberID != glance.MemberID || tile.MemberID != *account.SubscriptionRef {
				t.Fatalf("Deck %+v, widget %+v, Glance %+v", deck, tile, glance)
			}
			main := deck.LimitingWindowID
			if tc.tile == wire.SurfaceTilePaidUse {
				main = deck.Cells[1].WindowID
			}
			if c.MainWindowID != main || c.Conclusion.EN == "" || c.Conclusion.ZH == "" {
				t.Fatalf("card %+v, Deck %+v", c, deck)
			}
			reason := p.Rows[0].Reason.Text
			if tc.sub.failed != "" {
				reason = *account.LastFailure.Text
				if c.Cause != reason || tile.Speech.NextStep != c.NextStep || glance.Tooltip == nil ||
					!strings.Contains(glance.Tooltip.EN, reason.EN) || !strings.Contains(glance.Tooltip.ZH, reason.ZH) ||
					!strings.Contains(c.Conclusion.EN+c.Basis.EN, reason.EN) || !strings.Contains(c.Conclusion.ZH+c.Basis.ZH, reason.ZH) {
					t.Fatalf("failure %+v, card %+v, tooltip %+v", reason, c, glance.Tooltip)
				}
			}
			if !strings.Contains(c.MenuLine.EN, reason.EN) || !strings.Contains(c.MenuLine.ZH, reason.ZH) {
				t.Fatalf("menu %+v, reason %+v", c.MenuLine, reason)
			}
		})
	}
}
