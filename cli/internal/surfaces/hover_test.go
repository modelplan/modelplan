// SPDX-License-Identifier: MIT
package surfaces

import (
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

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
					!strings.Contains(c.Conclusion.EN, reason.EN) || !strings.Contains(c.Conclusion.ZH, reason.ZH) {
					t.Fatalf("failure %+v, card %+v, tooltip %+v", reason, c, glance.Tooltip)
				}
			}
			if !strings.Contains(c.MenuLine.EN, reason.EN) || !strings.Contains(c.MenuLine.ZH, reason.ZH) {
				t.Fatalf("menu %+v, reason %+v", c.MenuLine, reason)
			}
		})
	}
}
