// SPDX-License-Identifier: MIT
package surfaces

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// hostProves is the native admission of one window, line by line as EngineDockContentProvider writes it: first
// verifiedWindowFacts, then retainedWindow with sourceState. WidgetStateTableTests asks the Swift code itself.
func hostProves(row rows.Row, a rows.Account, w rows.Window, now time.Time) bool {
	after := func(at *time.Time) bool { return at != nil && at.After(now) }
	read := func(at *time.Time) bool { return at != nil && !at.After(now) }
	stale := row.StateAfterExpiry != nil && row.StateAfterExpiry.State == rows.StateStale
	contains := row.State == rows.StateFresh || row.State == rows.StateStale &&
		(row.Reason.Code == rows.CodeStaleReading || row.Reason.Code == rows.CodeObservationTimeUnknown)
	if contains && row.ExpiresAt != nil && (after(row.ExpiresAt) || stale) && after(a.FreshUntil) && read(a.ObservedAt) &&
		a.ValueState == rows.ValueStateCurrent && w.Current && read(w.ObservedAt) && after(w.ValidUntil) && w.RemainingPercent != nil {
		return true
	}
	expired := row.ExpiresAt != nil && !after(row.ExpiresAt) && stale
	if row.State != rows.StateStale && a.ValueState != rows.ValueStateRetained && !expired || w.RemainingPercent == nil ||
		a.ValueState != rows.ValueStateCurrent && a.ValueState != rows.ValueStateRetained {
		return false
	}
	observed, end := w.ObservedAt, w.ResetsAt
	if observed == nil {
		observed = a.ObservedAt
	}
	if end == nil && w.Role == rows.RoleOther {
		end = w.ExpiresAt
	}
	return read(observed) && after(end) && (w.DisplayUntil == nil || after(w.DisplayUntil))
}

// unproven names the windows and main windows of the cards that the host would withhold the card for.
func unproven(p rows.Projection, s wire.Surfaces, now time.Time) (out []string) {
	for _, tile := range slices.Concat(s.Widget.Rows, s.Widget.RestRows) {
		if tile.Card == nil {
			continue
		}
		for _, row := range p.Rows {
			for _, a := range row.Accounts {
				id := row.ID + "#" + string(a.Route)
				if a.SubscriptionRef != nil {
					id = *a.SubscriptionRef
				}
				if row.ID != tile.RowID || id != tile.MemberID {
					continue
				}
				ids := []string{}
				for _, line := range tile.Card.Windows {
					if line.RemainingFraction == nil {
						if line.Hover == nil || line.Hover.Value != same("--") || line.Bar != nil ||
							!slices.ContainsFunc(a.Windows, func(w rows.Window) bool { return w.ID == line.WindowID && w.RemainingPercent == nil }) {
							out = append(out, fmt.Sprintf("%s %s: invalid missing window %s", row.ID, tile.MemberID, line.WindowID))
						}
						continue
					}
					ids = append(ids, line.WindowID)
				}
				if main := tile.Card.MainWindowID; main != "" && !slices.Contains(ids, main) {
					out = append(out, fmt.Sprintf("%s %s: the main window %s is not listed", row.ID, tile.MemberID, main))
				}
				for _, id := range ids {
					if !slices.ContainsFunc(a.Windows, func(w rows.Window) bool { return w.ID == id && hostProves(row, a, w, now) }) {
						out = append(out, fmt.Sprintf("%s %s: the host cannot prove %s", row.ID, tile.MemberID, id))
					}
				}
			}
		}
	}
	return out
}

// provedAt draws a fixture of the native tests' cards, which the host must be able to show too.
func provedAt(p rows.Projection, when time.Time, change ...func(*Input)) wire.Surfaces {
	s := at(p, when, change...)
	if faults := unproven(p, s, when); len(faults) != 0 {
		panic(fmt.Sprint("the native host would withhold a card: ", faults))
	}
	return s
}

// The host withholds a card whole when it cannot prove one of its windows, so the engine lists no such window in any scene.
// The cards of the scene list that stand without a scene are drawn by provedAt.
func TestTheHostProvesEveryWindowOfEveryCard(t *testing.T) {
	cards := 0
	for _, s := range scenes() {
		for _, fault := range unproven(s.Projection, s.Surfaces, now) {
			t.Errorf("%s: %s", s.Name, fault)
		}
		for _, row := range s.Surfaces.Widget.Rows {
			if row.Card != nil && len(row.Card.Windows) != 0 {
				cards++
			}
		}
	}
	if cards < 100 {
		t.Errorf("only %d cards with windows were checked", cards)
	}
}

func TestAWindowWithoutProofNeverCostsTheCard(t *testing.T) {
	session, weekly := "session:18000:main:main", "weekly:604800:main:main"
	keptWeek := week(60, 3*day)
	keptWeek.ObservedAt = in(-2 * hour)
	flash, pro := model("Flash", 80), noReset(model("Pro", 20))
	flash.Pool, pro.Pool = "claude", "other"
	for _, tc := range []struct {
		name             string
		sub              sub
		windows          []string
		main, value      string
		conclusion, menu rows.Text
	}{
		{"a kept week with a reset beside a kept session without one",
			sub{tool: "codex", age: 2 * hour, windows: []rows.WindowInput{noReset(five(30, hour)), week(60, 3*day)}},
			[]string{weekly}, weekly, "60", text("周额度上次剩 60%", "Weekly was 60%"),
			text("Codex · 剩余 60% · 显示的是上次读到的数", "Codex · Remaining 60% · Showing the last reading")},
		{"the same after a failed read",
			sub{tool: "codex", age: 2 * hour, failed: "network", windows: []rows.WindowInput{noReset(five(30, hour)), week(60, 3*day)}},
			[]string{weekly}, weekly, "60", text("周额度上次剩 60%", "Weekly was 60%"),
			text("Codex · 剩余 60% · 连不上服务 · 请检查网络，会自动重试", "Codex · Remaining 60% · Can't reach the service · Check the connection; it retries on its own")},
		{"a session without a reset that is still current",
			sub{tool: "codex", windows: []rows.WindowInput{noReset(five(30, hour)), week(60, 3*day)}},
			[]string{weekly, session}, session, "30", text("暂时无法估算", "Can't tell yet if it will last"),
			text("Codex · 剩余 30% · 已读到用量", "Codex · Remaining 30% · Reading available")},
		{"an old week beside a current session",
			sub{tool: "codex", windows: []rows.WindowInput{five(70, hour), keptWeek}},
			[]string{session}, session, "70", text("暂时无法估算", "Can't tell yet if it will last"),
			text("Codex · 剩余 70% · 已读到用量", "Codex · Remaining 70% · Reading available")},
		// The tile keeps its own number; the card says how old the reading is and names no figure.
		{"a kept session without a reset alone",
			sub{tool: "codex", age: 2 * hour, windows: []rows.WindowInput{noReset(five(30, hour))}},
			nil, "", "30", text("上次读数", "Last reading"),
			text("Codex · 显示的是上次读到的数", "Codex · Showing the last reading")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := project(tc.sub)
			s := at(p, now)
			tile := s.Widget.Rows[0]
			if faults := unproven(p, s, now); len(faults) != 0 {
				t.Error(faults)
			}
			var ids []string
			for _, w := range tile.Card.Windows {
				ids = append(ids, w.WindowID)
			}
			if !slices.Equal(ids, tc.windows) || tile.Card.MainWindowID != tc.main {
				t.Errorf("windows %v, main %q", ids, tile.Card.MainWindowID)
			}
			if tile.Value != same(tc.value) || tile.Tile == wire.SurfaceTileNothing {
				t.Errorf("tile %s %+v", tile.Tile, tile.Value)
			}
			if tile.Card.Conclusion != tc.conclusion || tile.Card.MenuLine != tc.menu {
				t.Errorf("conclusion %+v, menu %+v", tile.Card.Conclusion, tile.Card.MenuLine)
			}
		})
	}
	// A headline speaks of the card's rows too, so it does not name a model that is not listed.
	card := at(project(sub{tool: "antigravity", age: 2 * hour, windows: []rows.WindowInput{flash, pro}}), now).Widget.Rows[0].Card
	if card.Conclusion != text("Flash上次剩 80%", "Flash was 80%") || len(card.Windows) != 1 || strings.Contains(card.MenuLine.EN, "20%") {
		t.Errorf("models: %+v", card)
	}
}

// #2988: "Week" is the short form of the plain weekly quota alone.
func TestASecondAllowanceKeepsItsNameOnTheCard(t *testing.T) {
	second := week(30, 2*day)
	second.Limit = "reserve"
	card := at(project(sub{tool: "codex", windows: []rows.WindowInput{second, week(80, 3*day), five(90, 2*hour)}}), now).Widget.Rows[0].Card
	names := map[string]rows.Text{}
	for _, w := range card.Windows {
		names[w.Hover.Value.EN] = w.Hover.Name
	}
	for value, want := range map[string]rows.Text{"80%": text("周额", "Week"), "30%": text("每周 2", "Weekly 2"), "90%": text("5时额", "5h")} {
		if names[value] != want {
			t.Errorf("%s is named %+v, want %+v", value, names[value], want)
		}
	}
	second.RemainingPercent = ptr(0.0)
	card = at(project(sub{tool: "codex", windows: []rows.WindowInput{second, week(80, 3*day)}}), now).Widget.Rows[0].Card
	if want := text("每周 2 已用完，2天后恢复", "Weekly 2 used up, back in 2d"); card.Conclusion != want {
		t.Errorf("conclusion %+v, want %+v", card.Conclusion, want)
	}
}

func TestHoverShowsMCPCallsOnlyUntilReset(t *testing.T) {
	w := mcp(5, hour)
	w.MCPRemaining = ptr(int64(3))
	p := project(plan("zai", w))
	for ahead, want := range map[time.Duration]string{0: "3", 30 * time.Minute: "3", 2 * hour: "100%"} {
		card := at(p, now, func(q *Input) {
			if ahead > 0 {
				q.Params.At = in(ahead)
			}
		}).Widget.Rows[0].Card
		if len(card.Windows) != 1 || card.Windows[0].Hover.Value != same(want) {
			t.Errorf("in %v: want %s, got %+v", ahead, want, card.Windows)
		}
	}
}

func TestAnMCPCountAloneStartsAgainOnAPreview(t *testing.T) {
	p := project(sub{tool: "zai", windows: []rows.WindowInput{mcp(0, hour)}})
	for ahead, want := range map[time.Duration][2]string{0: {"used", "in 1h"}, 30 * time.Minute: {"used", "in 30m"}, 2 * hour: {"100%", ""}} {
		row := at(p, now, func(q *Input) {
			if ahead > 0 {
				q.Params.At = in(ahead)
			}
		}).Widget.Rows[0]
		c := row.Card
		if len(c.Windows) != 1 || c.Windows[0].Hover.Value.EN != want[0] || c.Windows[0].Hover.Detail.EN != want[1] {
			t.Errorf("in %v: %+v", ahead, c.Windows)
			continue
		}
		if !c.Windows[0].DetailOnly || c.MainWindowID != "" || row.Tile != wire.SurfaceTileNothing || strings.Contains(c.MenuLine.EN, "%") {
			t.Errorf("in %v: the count is not a detail: %+v", ahead, row)
		}
	}
}

// A week without a reset, read half an hour ago less 30 seconds, is old already and loses its proof in 30 seconds, with no change of its words: the answer must be asked for again then, or the host would withhold the card it still holds.
func TestTheAnswerEndsWithTheProofOfAWindow(t *testing.T) {
	older := noReset(week(60, 3*day))
	older.ObservedAt = in(-30*time.Minute + 30*time.Second)
	p := project(sub{tool: "codex", windows: []rows.WindowInput{five(70, hour), older}})
	s := at(p, now)
	if s.NextChangeAt == nil || s.NextChangeAt.After(now.Add(30*time.Second)) {
		t.Errorf("next change %v", s.NextChangeAt)
	}
	for ahead, want := range map[time.Duration]int{0: 2, 30 * time.Second: 1} {
		if card := at(p, now.Add(ahead)).Widget.Rows[0].Card; len(card.Windows) != want {
			t.Errorf("after %v: %d windows, want %d", ahead, len(card.Windows), want)
		}
	}
}
