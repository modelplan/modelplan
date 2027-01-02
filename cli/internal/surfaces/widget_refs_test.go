// SPDX-License-Identifier: MIT
package surfaces

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3141: each widget row names the scenes whose display objects must supply its facts.
const widgetTableFile = "../../../desktop/tests/shared/states/widget.json"

// widgetSceneGap is the name of the gap of a row that no scene shows yet.
const widgetSceneGap = "a scene"

// A scene reference may be a single name, a list of names, or null.
type sceneNames []string

func (names *sceneNames) UnmarshalJSON(raw []byte) error {
	var name string
	if err := json.Unmarshal(raw, &name); err == nil {
		*names = nil
		if name != "" {
			*names = sceneNames{name}
		}
		return nil
	}
	return json.Unmarshal(raw, (*[]string)(names))
}

type widgetTableRow struct {
	ID, ZH, EN string
	Scenes     sceneNames `json:"scene"`
}

func readWidgetTable(t *testing.T) []widgetTableRow {
	t.Helper()
	raw, err := os.ReadFile(widgetTableFile)
	if err != nil {
		t.Fatal(err)
	}
	var table []widgetTableRow
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	return table
}

type widgetFact = sceneFact

func TestNoWidgetRowPromisesAnAmountWithoutASource(t *testing.T) {
	for _, row := range readWidgetTable(t) {
		if row.ID == "tile-paid-api" || row.ID == "card-paid-api" {
			t.Errorf("%s promises spend without a ledger", row.ID)
		}
	}
	// The shared scene supplies spend for Glance. Even then the tile needs a balance.
	for _, scene := range scenes() {
		if scene.Name != "spent_today" {
			continue
		}
		list := scene.Surfaces.Widget.Rows
		i := slices.IndexFunc(list, func(r wire.SurfaceRow) bool { return r.MemberID == "0000000000000001" })
		if i < 0 {
			t.Fatal("missing account without a balance")
		}
		row := list[i]
		if row.Tile != wire.SurfaceTileNothing || row.Value != same("—") || row.Detail != (rows.Text{}) {
			t.Errorf("widget without a balance: %+v", row)
		}
		// The card names the spend of this account's own history (#4313), never a balance.
		if row.Card == nil || row.Card.Today == (rows.Text{}) || row.Card.Balance != (rows.Text{}) || len(row.Card.Windows) != 0 {
			t.Errorf("card without a balance: %+v", row.Card)
		}
		if row.Speech == nil || row.Speech.Value != (rows.Text{}) {
			t.Errorf("speech without a balance: %+v", row.Speech)
		}
		return
	}
	t.Fatal("missing spent_today scene")
}

// The native capture substitutes the arrival time. Check the approved templates
// independently of the Mac capture, including the position of the placeholder.
func TestAccountResetCardWording(t *testing.T) {
	for _, row := range readWidgetTable(t) {
		if row.ID != "card-arrived-reset" {
			continue
		}
		if want := "Reset on this account since {time}"; row.EN != want {
			t.Errorf("English reset wording: got %q, want %q", row.EN, want)
		}
		if want := "本账号 {time} 起已重置"; row.ZH != want {
			t.Errorf("Chinese reset wording: got %q, want %q", row.ZH, want)
		}
		return
	}
	t.Fatal("missing card-arrived-reset in the widget table")
}

// DesignCapture3051 draws this native card from the account's arrival, not the
// engine's announcement text. Check the same inputs without adding a Glance scene.
func widgetScenes(t *testing.T) map[string]scene {
	t.Helper()
	scenes := goldenScenes(t)
	kept := project(sub{tool: "deepseek", balance: ptr(12.5), age: read0920, failed: string(rows.CodeHTTP401)})
	kept.Rows[0].Accounts[0].Credits.Currency = "CNY"
	scenes["wallet_kept"] = scene{Name: "wallet_kept", Projection: kept, Surfaces: at(kept, now)}
	p := project(sub{tool: "codex", plan: "pro", windows: []rows.WindowInput{week(80, 100*hour)}})
	event := announcedReset("codex", hour)
	event.Schedule = &rows.ResetSchedule{Precision: "window", From: now.Add(-hour), Through: now.Add(hour)}
	event.Arrivals = []rows.ResetArrival{{SubscriptionRef: "0000000000000001", State: "arrived", ArrivedAt: in(-10 * time.Minute)}}
	scenes["reset-on-account"] = scene{Name: "reset-on-account", Projection: p, ResetEvents: []rows.ResetEvent{event},
		Surfaces: at(p, now, told(event))}
	for _, status := range []string{"announced", "confirmed"} {
		s := arrivedResetScene(status)
		scenes[s.Name] = s
	}

	// The native top key shows the requested time. The engine supplies both tiles for that instant.
	held := project(
		sub{tool: "codex", plan: "pro", windows: []rows.WindowInput{runsOut(week(60, 100*hour), 3*hour)}},
		sub{tool: "claude", plan: "max", age: 45 * time.Minute, windows: []rows.WindowInput{week(60, 30*time.Minute)}},
	)
	scenes["held_preview"] = scene{Name: "held_preview", Projection: held, Surfaces: at(held, now, func(in *Input) {
		in.Params.At = ptr(now.Add(hour))
	})}
	return scenes
}

// The table's noon is local time in the Shanghai zone used by at.
func arrivedResetScene(status string) scene {
	arrival := time.Date(2026, 12, 25, 4, 0, 0, 0, time.UTC)
	read := arrival.Add(time.Minute)
	ref := "0000000000000001"
	weekly := week(80, 0)
	weekly.ObservedAt = &read
	weekly.ResetsAt = ptr(arrival.Add(7 * day))
	p := rows.Build(rows.Input{
		Now:       read,
		Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "codex", State: rows.ConsentAllowed}},
		Profiles: []rows.ProfileState{{ToolID: "codex", ProfileKey: ref, LatestAttempt: rows.AttemptResultSucceeded,
			AttemptedAt: &read, ObservedAt: &read, WithinFreshness: true, FreshUntil: ptr(read.Add(30 * time.Minute))}},
		Accounts: []rows.AccountInput{{ToolID: "codex", ProfileKey: ref, Route: rows.RouteSavedLoginAPI,
			SubscriptionRef: &ref, PlanID: "pro", Windows: []rows.WindowInput{weekly}}},
	})
	event := announcedReset("codex", arrival.Sub(now))
	event.PublishedAt = arrival.Add(-hour)
	event.Arrivals = []rows.ResetArrival{{SubscriptionRef: ref, State: "arrived", ArrivedAt: &arrival}}
	if status == "confirmed" {
		event.Status = status
		event.ConfirmedAt = &arrival
	}
	return scene{Name: "arrived-" + status, Projection: p, ResetEvents: []rows.ResetEvent{event},
		Surfaces: at(p, read, told(event))}
}

func arrivedResetCard(s scene) bool {
	if len(s.ResetEvents) != 1 {
		return false
	}
	event := s.ResetEvents[0]
	if s.Name == "reset-on-account" {
		return event.Kind == "direct_reset" && slices.ContainsFunc(event.Arrivals, func(a rows.ResetArrival) bool {
			return a.State == "arrived" && a.ArrivedAt != nil && !a.ArrivedAt.After(now) &&
				slices.ContainsFunc(s.Surfaces.Widget.Rows, func(r wire.SurfaceRow) bool {
					return r.Card != nil && r.RowID == event.RowID && r.MemberID == a.SubscriptionRef
				})
		})
	}
	if event.Kind != "direct_reset" || s.Name != "arrived-"+event.Status {
		return false
	}
	switch event.Status {
	case "announced":
		if event.ConfirmedAt != nil {
			return false
		}
	case "confirmed":
		if event.ConfirmedAt == nil {
			return false
		}
	default:
		return false
	}
	weekly := func(w wire.SurfaceWindow) bool {
		return w.Name == text("周", "Week") && w.Value != (rows.Text{}) && w.Detail != (rows.Text{})
	}
	return slices.ContainsFunc(event.Arrivals, func(a rows.ResetArrival) bool {
		if a.State != "arrived" || a.ArrivedAt == nil || a.SubscriptionRef == "" ||
			event.Schedule == nil || !a.ArrivedAt.Equal(event.Schedule.From) {
			return false
		}
		return slices.ContainsFunc(s.Surfaces.Widget.Rows, func(r wire.SurfaceRow) bool {
			return r.RowID == event.RowID && r.MemberID == a.SubscriptionRef && r.Card != nil &&
				r.Card.Name == r.Name && slices.ContainsFunc(r.Card.Windows, weekly)
		})
	})
}

// widgetFacts lists what each checked row needs. The strip's words are read from the table.
func widgetFacts(t *testing.T) map[string][]widgetFact {
	t.Helper()
	table := readWidgetTable(t)
	said := func(id string) rows.Text {
		i := slices.IndexFunc(table, func(row widgetTableRow) bool { return row.ID == id })
		if i < 0 {
			t.Fatalf("the table has no row %q", id)
		}
		return text(table[i].ZH, table[i].EN)
	}
	fact := func(name string, holds func(scene) bool) widgetFact { return widgetFact{name, holds} }
	tile := func(name string, holds func(wire.SurfaceRow) bool) widgetFact {
		return fact(name, func(s scene) bool { return slices.ContainsFunc(s.Surfaces.Widget.Rows, holds) })
	}
	tiles := tile("a widget with subscriptions", func(r wire.SurfaceRow) bool { return r.Kind == wire.SurfaceRowSubscription })
	card := func(name string, holds func(wire.SurfaceRow, wire.SurfaceCard) bool) widgetFact {
		return tile(name, func(r wire.SurfaceRow) bool { return r.Card != nil && r.Card.Name == r.Name && holds(r, *r.Card) })
	}
	unread := fact("the unread alerts", func(s scene) bool { return s.Surfaces.Widget.Unread == 2 })
	refill := tile("a refill of the shown window", func(r wire.SurfaceRow) bool {
		return r.Refill != nil && r.Refill.WindowID != "" && !r.Refill.At.IsZero() && r.Bar != nil && r.Bar.Lit == 12
	})
	// sentence is the widget's line for the strip: it holds the words of those rows.
	sentence := func(name string, ids ...string) widgetFact {
		return fact(name, func(s scene) bool {
			got := s.Surfaces.Widget.Sentence
			return !slices.ContainsFunc(ids, func(id string) bool {
				want := said(id)
				return !strings.Contains(got.ZH, want.ZH) || !strings.Contains(got.EN, want.EN)
			})
		})
	}
	fresh := func(r wire.SurfaceRow) bool {
		return r.Tile == wire.SurfaceTileNormal && r.RowID != "" && r.MemberID != "" && r.Value != (rows.Text{}) && r.Unit == same("%") && r.Bar != nil && r.Bar.Needle != nil && r.Label != (rows.Text{})
	}
	used := func(known bool) widgetFact {
		return tile("an empty bar and the return", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileUsedUp && r.Bar != nil && r.Bar.Lit == 0 && r.Label == text("恢复", "back") && (r.Bar.Needle != nil) == known && (r.Value != same("—")) == known && (r.Unit != (rows.Text{})) == known
		})
	}
	failure := func(id string, kept bool) widgetFact {
		want := said(id)
		if !kept {
			// The scene clock is December 15, with the last successful reading three days earlier.
			date := now.Add(-3 * day).Format("1/2")
			want = text(strings.Replace(want.ZH, "12/18", date, 1), strings.Replace(want.EN, "12/18", date, 1))
		}
		return card("the cause, last good reading and next step", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			if c.Cause == (rows.Text{}) || !strings.Contains(want.EN, c.Cause.EN) || !strings.Contains(want.ZH, c.Cause.ZH) || c.LastOK == (rows.Text{}) || !strings.Contains(want.EN, c.LastOK.EN) || !strings.Contains(want.ZH, c.LastOK.ZH) {
				return false
			}
			if kept != (len(c.Windows) > 0) || kept && (c.Windows[0].Bar == nil || c.Windows[0].Emphasis != wire.SurfaceEmphasisNone || c.Windows[0].Value != same("34")) {
				return false
			}
			if id == "card-failed-no-action-kept" {
				return r.Mark == wire.SurfaceMarkNone && c.NextStep == (rows.Text{})
			}
			return r.Mark == wire.SurfaceMarkQuestion && c.NextStep != (rows.Text{}) && strings.Contains(want.EN, c.NextStep.EN) && strings.Contains(want.ZH, c.NextStep.ZH)
		})
	}
	permission := func(id string) widgetFact {
		return card("the permission and its remedy", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			want := said(id)
			return r.Mark == wire.SurfaceMarkQuestion && c.Cause != (rows.Text{}) && c.NextStep != (rows.Text{}) && strings.Contains(want.EN, c.Cause.EN) && strings.Contains(want.ZH, c.Cause.ZH) && strings.Contains(want.EN, c.NextStep.EN) && strings.Contains(want.ZH, c.NextStep.ZH)
		})
	}
	speech := func(name string, holds func(wire.SurfaceSpeech) bool) widgetFact {
		return tile(name, func(r wire.SurfaceRow) bool {
			return r.Speech != nil && r.Speech.Name == r.Name && r.Speech.Tag == r.Plan && holds(*r.Speech)
		})
	}
	return map[string][]widgetFact{
		"tile-current-s-m": {tile("the provider, limiting number, word, bar and tick", fresh)},
		"tile-run-out": {tile("the warning beside the number", func(r wire.SurfaceRow) bool {
			return fresh(r) && r.Mark == wire.SurfaceMarkInverted && r.Label == text("周", "wk")
		})},
		"tile-used-up":         {used(true)},
		"tile-used-up-unknown": {used(false)},
		"tile-old": {tile("the grey number without a warning or lamp", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileKept && r.Label == text("旧", "old") && r.Emphasis == wire.SurfaceEmphasisNone && r.Mark == wire.SurfaceMarkNone && r.Bar != nil && r.Unit == same("%") && r.RunningUntil == nil
		})},
		"tile-failed-must-act-no-reading": {tile("the dash, question and no data word", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileUnreadable && r.NeedsUser && r.Value == same("—") && r.Mark == wire.SurfaceMarkQuestion && r.Label == text("读不到", "No data") && r.Bar == nil && r.Reset == nil
		})},
		"tile-failed-must-act-kept-reading": {tile("the kept figure with a question", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileKept && r.NeedsUser && r.Mark == wire.SurfaceMarkQuestion && r.Bar != nil && r.Unit == same("%") && r.Emphasis == wire.SurfaceEmphasisNone && r.Label == text("旧", "old") && r.RunningUntil == nil
		})},
		"tile-failed-nothing-to-show": {fact("no cell for either failed read", func(s scene) bool {
			return len(s.Surfaces.Widget.Rows) == 1 && s.Surfaces.Widget.Rows[0].RowID == "kimi" && len(s.Projection.Rows) == 3 && s.Projection.Rows[0].State == rows.StateFailed && s.Projection.Rows[1].State == rows.StateFailed
		})},
		"tile-no-consent": {fact("no tile for the waiting tools", func(s scene) bool {
			return s.Surfaces.Glance.State == wire.SurfaceConsent && len(s.Surfaces.Widget.Rows) == 1 && s.Surfaces.Widget.Rows[0].Kind == wire.SurfaceRowAdd
		})},
		"tile-overage": {tile("overage without a bar", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTilePaidUse && r.Label == text("恢复", "back") && r.Detail == text("超额", "Overage") && r.Bar != nil && r.Bar.Lit == 0 && r.Value != same("—") && r.Unit != (rows.Text{})
		})},
		"tile-prepaid": {tile("the wallet amount and word alone", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileAmount && r.Value == same("$18.46") && r.Detail == text("余额", "Balance") && r.Bar == nil && r.Reset == nil
		})},
		"tile-prepaid-old": {card("a kept wallet with the cause and last good reading", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return r.Tile == wire.SurfaceTileKept && r.Value == same("¥12.50") && r.Label == text("旧", "old") &&
				r.Emphasis == wire.SurfaceEmphasisNone && r.NeedsUser && r.Mark == wire.SurfaceMarkQuestion &&
				r.Bar == nil && r.Reset == nil && r.RunningUntil == nil && c.Cause != (rows.Text{}) && c.LastOK != (rows.Text{})
		})},
		"tile-monthly-only": {tile("a monthly quota", func(r wire.SurfaceRow) bool { return fresh(r) && r.Label == text("月", "mo") && r.Reset != nil })},
		"tile-peak": {tile("a peak over a partially lit bar", func(r wire.SurfaceRow) bool {
			return fresh(r) && r.Peak && r.Bar.Lit < 12 && r.Bar.Lit > 0 && r.Card != nil && r.Card.PeakUntil != nil
		})},
		"tile-announced-reset": {tile("the ordinary tile with an announcement on its card", func(r wire.SurfaceRow) bool {
			return fresh(r) && r.Card != nil && strings.Contains(r.Card.ResetEvent.EN, "unconfirmed")
		})},
		"tile-refill":      {refill},
		"tile-running":     {tile("the lamp on a fresh tile", func(r wire.SurfaceRow) bool { return fresh(r) && r.RunningUntil != nil && r.RunningUntil.After(now) })},
		"tile-orange-line": {tile("the subscription to select", func(r wire.SurfaceRow) bool { return fresh(r) && r.Card != nil })},
		"key-unread":       {unread},
		"key-held-preview": {
			tile("the fresh weekly tile projected to 40% after one hour", func(r wire.SurfaceRow) bool {
				return fresh(r) && r.Label == text("周", "wk") && r.Value == same("40") && r.Bar.Lit == 5
			}),
			fact("the old tile unchanged from now", func(s scene) bool {
				live := at(s.Projection, now).Widget.Rows
				return slices.ContainsFunc(s.Surfaces.Widget.Rows, func(r wire.SurfaceRow) bool {
					return r.Tile == wire.SurfaceTileKept && r.Label == text("旧", "old") && r.Value == same("60") &&
						slices.ContainsFunc(live, func(current wire.SurfaceRow) bool { return reflect.DeepEqual(r, current) })
				})
			}),
		},
		"widget-one": {fact("one subscription", func(s scene) bool {
			return len(s.Surfaces.Widget.Rows) == 1 && s.Surfaces.Widget.Rows[0].Kind == wire.SurfaceRowSubscription
		})},
		"widget-many": {fact("eight subscriptions", func(s scene) bool {
			return len(s.Surfaces.Widget.Rows) == 8 && !slices.ContainsFunc(s.Surfaces.Widget.Rows, func(r wire.SurfaceRow) bool { return r.Kind != wire.SurfaceRowSubscription })
		})},
		"widget-overflow": {fact("seven and the rest", func(s scene) bool {
			list := s.Surfaces.Widget.Rows
			return len(list) == 8 && list[7].Tile == wire.SurfaceTileRest && list[7].Value == said("widget-overflow") && list[7].Detail != (rows.Text{})
		})},
		"widget-twins": {fact("two distinct plan tags", func(s scene) bool {
			seen := map[rows.Text]bool{}
			for _, r := range s.Surfaces.Widget.Rows {
				if r.Plan != (rows.Text{}) && r.Speech != nil && r.Speech.Tag == r.Plan {
					seen[r.Plan] = true
				}
			}
			return len(seen) == 2
		})},
		"widget-none": {tile("the add cell", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileAdd && r.Value == same("+") && r.Label == text("接入", "Add")
		})},
		"widget-all-hidden": {tile("hidden instead of add", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileAdd && r.Value == same("—") && r.Label == text("已隐藏", "Hidden")
		})},
		"widget-reading": {tile("reading without a number", func(r wire.SurfaceRow) bool {
			return r.Tile == wire.SurfaceTileReading && r.Label == said("widget-reading") && r.Value == (rows.Text{}) && r.Bar == nil
		})},
		"a11y-cell": {speech("name, window, number, reset and running", func(s wire.SurfaceSpeech) bool {
			return s.Name == same("Codex") && s.Window == text("周", "weekly") && s.Value == same("34%") && s.State == text("剩", "left") && s.Timing == text("4天14时后重置", "resets in 4d 14h") && s.Running != (rows.Text{})
		})},
		"a11y-cell-states": {
			speech("run-out", func(s wire.SurfaceSpeech) bool {
				return s.Timing == text("预计 1天2时后用完", "runs out in 1d 2h")
			}),
			speech("used up", func(s wire.SurfaceSpeech) bool {
				return s.State == text("用完", "used up") && s.Timing == text("1天2时后恢复", "back in 1d 2h")
			}),
			speech("last good reading", func(s wire.SurfaceSpeech) bool {
				return s.LastRead == text("读不到 · 上次成功 09:20", "can't read · last ok 09:20")
			}),
			speech("failure and remedy", func(s wire.SurfaceSpeech) bool {
				return s.State == text("读不到额度", "quota can't be read") && s.NextStep == text("重新登录 Gemini 后再读", "Sign in to Gemini again")
			}),
			speech("paid use", func(s wire.SurfaceSpeech) bool {
				// In spent_today, tag 1 has no balance. The wallet (tag 2) says the same words.
				return s.Tag == same("1") && s.State == text("按量付费", "pay as you go") && s.Value == (rows.Text{})
			})},
		"a11y-key-and-add": {tile("the add action", func(r wire.SurfaceRow) bool {
			return r.Kind == wire.SurfaceRowAdd && r.Spoken == text("接入订阅", "Add a subscription")
		})},
		"tile-current-l": {
			tile("the number and its bar", func(r wire.SurfaceRow) bool { return r.Value.EN != "" && r.Bar != nil }),
			tile("the reset as its own words", func(r wire.SurfaceRow) bool {
				return r.Label == text("周", "wk") && r.Reset != nil && *r.Reset == text("4天后", "in 4d")
			}),
		},
		// A window over the word that says what the number counts.
		"tile-counted-used": {tile("the counted word under the window", func(r wire.SurfaceRow) bool {
			want := said("tile-counted-used")
			return r.Tile == wire.SurfaceTileNormal && r.Counted != nil && r.Label.ZH+"；"+r.Counted.ZH == want.ZH && r.Label.EN+"; "+r.Counted.EN == want.EN
		})},
		"card-current": {card("the name, plan, reset and bar", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return fresh(r) && c.Plan != (rows.Text{}) && len(c.Windows) > 0 && c.Windows[0].Detail != (rows.Text{}) && c.Windows[0].Bar != nil
		})},
		"card-cannot-tell": {fact("a fresh quota card without a forecast", func(s scene) bool {
			return len(s.Forecasts) == 0 && slices.ContainsFunc(s.Surfaces.Widget.Rows, func(r wire.SurfaceRow) bool {
				return fresh(r) && r.Card != nil && r.Card.Name == r.Name && len(r.Card.Windows) > 0
			})
		})},
		"card-all-windows": {card("three windows in order", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return len(c.Windows) == 3 && c.Windows[0].Name.EN == "Week" && c.Windows[1].Name.EN == "5h" && c.Windows[2].Name.EN == "Month" && !slices.ContainsFunc(c.Windows, func(w wire.SurfaceWindow) bool {
				return w.Bar == nil || w.Value == (rows.Text{}) || w.Detail == (rows.Text{})
			})
		})},
		"card-reserve": {card("a reserve reset and its expiry", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return c.Reserve != nil && c.Reserve.Value == text("1 次", "1×") && c.Reserve.Expiry != (rows.Text{})
		})},
		"card-peak": {card("a running peak and its end", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return r.Peak && c.PeakUntil != nil && c.PeakUntil.Equal(now.Add(450*time.Minute))
		})},
		"card-run-out": {card("an early run-out", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return slices.ContainsFunc(c.Windows, func(w wire.SurfaceWindow) bool {
				return w.Mark == wire.SurfaceMarkWarning && w.Pace != (rows.Text{}) && w.Bar != nil && w.Bar.Needle != nil
			})
		})},
		"card-used-up": {used(true), card("the return time", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return slices.ContainsFunc(c.Windows, func(w wire.SurfaceWindow) bool {
				return w.Value.EN == "Used" && w.Detail == text("1天2时后恢复", "back in 1d 2h")
			})
		})},
		"card-used-up-unknown": {used(false), card("an unknown return", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return slices.ContainsFunc(c.Windows, func(w wire.SurfaceWindow) bool { return w.Value.EN == "Used" && w.Detail == unknownReturn })
		})},
		"card-old": {card("the old reading and its time", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return r.Tile == wire.SurfaceTileKept && c.Cause == (rows.Text{}) && c.LastOK == text("上次成功 10:05", "last ok 10:05") && len(c.Windows) == 1 && c.Windows[0].Value == same("34")
		})},
		"card-failed-no-action-kept":      {failure("card-failed-no-action-kept", true)},
		"card-failed-must-act-kept":       {failure("card-failed-must-act-kept", true)},
		"card-failed-must-act-no-reading": {failure("card-failed-must-act-no-reading", false)},
		"card-permission-system":          {permission("card-permission-system")},
		"card-permission-keychain":        {permission("card-permission-keychain")},
		"card-overage": {card("overage and its reset", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return len(c.Windows) == 1 && c.Windows[0].Detail == text("超额 · 2时后", "Overage · 2h")
		})},
		"card-spend-no-balance": {fact("priced spend and a card without a balance for the same account", func(s scene) bool {
			return slices.ContainsFunc(s.Surfaces.Widget.Rows, func(r wire.SurfaceRow) bool {
				if r.Card == nil || r.Card.Balance != (rows.Text{}) || len(r.Card.Windows) != 0 || r.Speech == nil ||
					r.Speech.State != text("按量付费", "pay as you go") {
					return false
				}
				// The native card receives the priced history separately. Glance shows the same account's spend.
				return slices.ContainsFunc(glanceSubscriptions(s), func(g wire.SurfaceRow) bool {
					return g.MemberID == r.MemberID && g.Value == same("$3.40")
				})
			})
		})},
		"card-prepaid": {card("a wallet alone", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return c.Balance == same("$18.46") && c.Today == (rows.Text{}) && c.SevenDays == (rows.Text{}) && len(c.Windows) == 0
		})},
		"card-monthly-only": {card("a monthly window alone", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return len(c.Windows) == 1 && c.Windows[0].Name.EN == "Month" && c.Windows[0].Detail == text("12天后", "in 12d")
		})},
		"card-monthly-amount-old": {card("an old month below a week read now", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return len(c.Windows) == 1 && !c.Dimmed && c.OldMonthly != nil && c.OldMonthly.Text == said("card-monthly-amount-old")
		})},
		"card-announced-reset": {card("an announced reset", func(r wire.SurfaceRow, c wire.SurfaceCard) bool { return c.ResetEvent == said("card-announced-reset") })},
		"card-confirmed-reset": {card("a confirmed reset", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return reads(c.ResetEvent, said("card-confirmed-reset"))
		})},
		"card-arrived-reset": {fact("a direct reset with its public status, account arrival and current week", arrivedResetCard)},
		"card-long-names": {card("the full long name", func(r wire.SurfaceRow, c wire.SurfaceCard) bool {
			return c.Name == same("Claude Code of the research group")
		})},
		"card-suppressed": {tile("the add cell", func(r wire.SurfaceRow) bool { return r.Kind == wire.SurfaceRowAdd && r.Card == nil })},
		// The strip at rest, its hover, focus and refill are the window's.
		"strip-rest":           {tiles},
		"strip-hover":          {tiles},
		"strip-keyboard-focus": {tiles},
		"strip-refill":         {refill},
		"strip-run-out":        {sentence("the run-out words", "strip-run-out")},
		"strip-used-up":        {sentence("the used up words", "strip-used-up")},
		"strip-failed":         stripFailedFacts(said("strip-failed")),
		"strip-old": {fact("no mark named", func(s scene) bool {
			return len(s.Surfaces.Widget.Rows) > 0 && s.Surfaces.Widget.Sentence == (rows.Text{})
		})},
		"strip-unread": {tiles, unread},
		"strip-label": {sentence("each mark by name", "strip-run-out", "strip-used-up"), unread, fact("marks in tile order", func(s scene) bool {
			w := s.Surfaces.Widget
			want := said("strip-label")
			return len(w.Rows) == 2 && w.Rows[0].Mark == wire.SurfaceMarkInverted && w.Rows[1].Tile == wire.SurfaceTileUsedUp &&
				w.Sentence.EN == strings.TrimPrefix(want.EN, "Widget (tucked away): ") &&
				w.Sentence.ZH == strings.TrimPrefix(want.ZH, "挂件（已收起）：")
		})},
	}
}

// The live table and the regression fixture supply their own wording to the same checks.
func stripFailedFacts(word rows.Text) []widgetFact {
	mustAct := func(a rows.Account) bool {
		return a.LastFailure != nil && rows.Describe(a.LastFailure.Code).Class == rows.ClassUserMustAct
	}
	return []widgetFact{
		{"a failure the user must act on", func(s scene) bool {
			return slices.ContainsFunc(s.Projection.Rows, func(r rows.Row) bool {
				return slices.ContainsFunc(r.Accounts, mustAct)
			})
		}},
		{"the unreadable word", func(s scene) bool {
			got := s.Surfaces.Widget.Sentence
			return strings.Contains(got.ZH, word.ZH) && strings.Contains(got.EN, word.EN)
		}},
		{"only the subscriptions the user must act on", func(s scene) bool {
			got := s.Surfaces.Widget.Sentence
			return !slices.ContainsFunc(s.Projection.Rows, func(r rows.Row) bool {
				named := strings.Contains(got.EN, r.Name.EN) || strings.Contains(got.ZH, r.Name.ZH)
				return named && !slices.ContainsFunc(r.Accounts, mustAct)
			})
		}},
	}
}

// widgetProblems is every way the table falls short: a row without a scene, a scene without a fact its row needs that no
// gap records, and a gap that records nothing or what is there. A row the table marks for the engine must lack at least
// one of its facts instead (table_marks_test.go).
func widgetProblems(table []widgetTableRow, gaps map[string]map[string]int, scenes map[string]scene, facts map[string][]widgetFact, marks tableMarks) []string {
	out := []string{}
	add := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }
	inTable := func(id string) bool {
		return slices.ContainsFunc(table, func(r widgetTableRow) bool { return r.ID == id })
	}

	for id := range gaps {
		if !inTable(id) {
			add("%s: a gap for a row that is not checked", id)
		}
	}
	seen := map[string]bool{}
	for _, row := range table {
		if seen[row.ID] {
			add("%s: row named twice", row.ID)
		}
		seen[row.ID] = true
		// A state that no scene shows yet is judged by the native test alone, and only while its note says so.
		if marks.sceneless[row.ID] {
			if len(row.Scenes) > 0 {
				add("%s: has a scene: delete \"no scene yet\" from its code_differs", row.ID)
			}
			continue
		}
		rowGaps := gaps[row.ID]
		issue, recorded := rowGaps[widgetSceneGap]
		switch {
		case !recorded && len(row.Scenes) == 0:
			add("%s: names no scene", row.ID)
		case recorded && len(row.Scenes) > 0:
			add("%s: has a scene: remove the gap", row.ID)
		case recorded && issue <= 0:
			add("%s: the gap %s names no issue", row.ID, widgetSceneGap)
		}
		if recorded {
			rowGaps = maps.Clone(rowGaps)
			delete(rowGaps, widgetSceneGap)
		}
		out = append(out, sceneProblems(row.ID, row.Scenes, scenes, facts[row.ID], rowGaps, marks.differs[row.ID])...)
	}
	slices.Sort(out)
	return out
}

func TestEveryWidgetTableRowNamesASceneThatHoldsIt(t *testing.T) {
	table := readWidgetTable(t)
	for _, row := range table {
		if row.ID == "card-arrived-reset" && !slices.Equal(row.Scenes, []string{"arrived-announced", "arrived-confirmed", "reset-on-account"}) {
			t.Errorf("%s: expected both public statuses, got %v", row.ID, row.Scenes)
		}
	}
	gaps := map[string]map[string]int{
		"card-announced-reset": {"an announced reset": 4384},
		"card-confirmed-reset": {"a confirmed reset": 4384},
	}
	for _, problem := range widgetProblems(table, gaps, widgetScenes(t), widgetFacts(t), readTableMarks(t, "widget")) {
		t.Error(problem)
	}
}

// The native tile reads Spoken. Checking Speech alone misses differences in the assembled sentence.
func TestWidgetSpokenCellStates(t *testing.T) {
	scenes := widgetScenes(t)
	for _, row := range readWidgetTable(t) {
		if row.ID != "a11y-cell-states" {
			continue
		}
		var labels []rows.Text
		for _, name := range row.Scenes {
			for _, tile := range scenes[name].Surfaces.Widget.Rows {
				labels = append(labels, tile.Spoken)
			}
		}
		spoken := joined("\n", labels...)
		for _, language := range []struct{ words, separator, labels string }{
			{row.ZH, "；", spoken.ZH},
			{row.EN, ";", spoken.EN},
		} {
			for _, part := range strings.Split(language.words, language.separator) {
				if !strings.Contains(language.labels, strings.TrimSpace(part)) {
					t.Errorf("missing %q in %q", part, language.labels)
				}
			}
		}
		return
	}
	t.Fatal("missing a11y-cell-states")
}

// A row may go without a scene only while it says so, and not once it names one.
func TestWidgetRowWithoutASceneSaysSo(t *testing.T) {
	marks := tableMarks{differs: map[string]bool{}, sceneless: map[string]bool{"new-state": true}}
	check := func(scenes sceneNames) []string {
		return widgetProblems([]widgetTableRow{{ID: "new-state", Scenes: scenes}}, nil, map[string]scene{}, nil, marks)
	}
	if got := check(nil); len(got) != 0 {
		t.Errorf("a row that says it has no scene: %q", got)
	}
	if got, want := check(sceneNames{"normal"}), `new-state: has a scene: delete "no scene yet" from its code_differs`; !slices.Equal(got, []string{want}) {
		t.Errorf("a row with a scene: %q, want %q", got, want)
	}
}

func TestStripFailedChecksEachScene(t *testing.T) {
	facts := map[string][]widgetFact{"strip-failed": stripFailedFacts(text("读不到", "unreadable"))}
	failed := func(name rows.Name, code rows.Code) rows.Row {
		return rows.Row{Name: name, Accounts: []rows.Account{{LastFailure: &rows.Failure{Code: code}}}}
	}
	kept := scene{Name: "kept_used"}
	kept.Projection.Rows = []rows.Row{failed(rows.Name{ZH: "订阅甲", EN: "First"}, rows.CodeLoginExpired)}
	kept.Surfaces.Widget.Sentence = text("订阅甲 读不到", "First unreadable")
	unreadable := kept
	unreadable.Name = "unreadable"
	unreadable.Projection.Rows = append(kept.Projection.Rows, failed(rows.Name{ZH: "订阅乙", EN: "Second"}, rows.CodeNetwork))
	scenes := map[string]scene{"unreadable": unreadable, "kept_used": kept}
	row := widgetTableRow{ID: "strip-failed", Scenes: []string{"unreadable", "kept_used"}}
	check := func() []string {
		return widgetProblems([]widgetTableRow{row}, nil, scenes, facts, tableMarks{})
	}
	if got := check(); len(got) != 0 {
		t.Fatalf("adding kept_used: %v", got)
	}
	row.Scenes = []string{"kept_used"}
	if got := check(); len(got) != 0 {
		t.Fatalf("replacing unreadable: %v", got)
	}

	// A sentence alone cannot prove that a subscription requires action.
	withoutFailure := scenes["kept_used"]
	withoutFailure.Name = "without_failure"
	withoutFailure.Projection.Rows = nil
	scenes["without_failure"] = withoutFailure
	row.Scenes = []string{"unreadable", "without_failure"}
	if got := check(); !slices.Contains(got, "strip-failed: scene without_failure lacks a failure the user must act on") {
		t.Errorf("missing input condition: %q", got)
	}

	// Each language can wrongly announce the network failure independently.
	row.Scenes = []string{"unreadable", "kept_used"}
	want := "strip-failed: scene unreadable lacks only the subscriptions the user must act on"
	for language, sentence := range map[string]rows.Text{
		"English only": text("订阅甲 读不到", "First unreadable, Second unreadable"),
		"Chinese only": text("订阅甲 读不到；订阅乙 读不到", "First unreadable"),
	} {
		broken := unreadable
		broken.Surfaces.Widget.Sentence = sentence
		scenes["unreadable"] = broken
		if got := check(); !slices.Contains(got, want) {
			t.Errorf("%s: network failure announced: %q, want %q", language, got, want)
		}
	}
}

// The check is only worth what it refuses.
func TestTheWidgetSceneCheckRefuses(t *testing.T) {
	facts, scenes := widgetFacts(t), widgetScenes(t)
	at := func(table []widgetTableRow, id string) *widgetTableRow {
		return &table[slices.IndexFunc(table, func(r widgetTableRow) bool { return r.ID == id })]
	}
	for name, c := range map[string]struct {
		change func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow
		want   string
	}{
		"a row without a scene": {func(table []widgetTableRow, _ map[string]map[string]int) []widgetTableRow {
			at(table, "strip-old").Scenes = nil
			return table
		}, "strip-old: names no scene"},
		"a new row": {func(table []widgetTableRow, _ map[string]map[string]int) []widgetTableRow {
			return append(table, widgetTableRow{ID: "new-state", Scenes: []string{"normal"}})
		}, "new-state: nobody has said what this row needs"},
		"a scene that does not exist": {func(table []widgetTableRow, _ map[string]map[string]int) []widgetTableRow {
			at(table, "strip-old").Scenes = []string{"nowhere"}
			return table
		}, `strip-old: no scene "nowhere"`},
		"a scene without the fact": {func(table []widgetTableRow, _ map[string]map[string]int) []widgetTableRow {
			at(table, "card-reserve").Scenes = []string{"normal"}
			return table
		}, "card-reserve: scene normal lacks a reserve reset and its expiry"},
		"a new gap": {func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow {
			at(table, "strip-unread").Scenes = []string{"normal"}
			return table
		}, "strip-unread: scene normal lacks the unread alerts"},
		"an issue number alone": {func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow {
			gaps["strip-old"] = map[string]int{"": 3051}
			return table
		}, `strip-old: the gap "" is no fact of this row`},
		"a gap without an issue": {func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow {
			at(table, "strip-unread").Scenes = []string{"normal"}
			gaps["strip-unread"] = map[string]int{"the unread alerts": 0}
			return table
		}, "strip-unread: the gap the unread alerts names no issue"},
		"a gap for what is there": {func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow {
			gaps["strip-old"] = map[string]int{"no mark named": 3051}
			return table
		}, "strip-old: scene old has no mark named: remove the gap"},
		"a scene gap for a row with a scene": {func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow {
			gaps["strip-old"] = map[string]int{widgetSceneGap: 3051}
			return table
		}, "strip-old: has a scene: remove the gap"},
	} {
		gaps := map[string]map[string]int{}

		table := c.change(readWidgetTable(t), gaps)
		if got := widgetProblems(table, gaps, scenes, facts, tableMarks{}); !slices.Contains(got, c.want) {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

// One missing fact on the right subscription must fail even if another tile has a card.
func TestWidgetSingleFactChangesAreRefused(t *testing.T) {
	table, facts := readWidgetTable(t), widgetFacts(t)
	for _, test := range []struct {
		id, name string
		change   func(*wire.SurfaceRow)
	}{
		{"a11y-cell-states", "spent_today", func(r *wire.SurfaceRow) { r.Speech.State = rows.Text{} }},
		{"card-arrived-reset", "arrived-announced", func(r *wire.SurfaceRow) { r.Card.Windows[0].Detail = rows.Text{} }},
		{"card-arrived-reset", "arrived-confirmed", func(r *wire.SurfaceRow) { r.Card.Windows[0].Value = rows.Text{} }},
		{"card-failed-must-act-kept", "login_kept", func(r *wire.SurfaceRow) { r.Card.Cause = rows.Text{} }},
		{"card-failed-must-act-no-reading", "login_lost", func(r *wire.SurfaceRow) { r.Card.LastOK = rows.Text{} }},
		{"card-permission-system", "system_permission", func(r *wire.SurfaceRow) { r.Card.NextStep = rows.Text{} }},
		{"a11y-cell", "spoken", func(r *wire.SurfaceRow) { r.Speech.Running = rows.Text{} }},
		{"tile-refill", "refill", func(r *wire.SurfaceRow) { r.Refill = nil }},
	} {
		scenes := widgetScenes(t)
		list := scenes[test.name].Surfaces.Widget.Rows
		i := slices.IndexFunc(list, func(r wire.SurfaceRow) bool {
			return r.Card != nil && (test.name != "spent_today" || r.MemberID == "0000000000000001")
		})
		if i < 0 {
			t.Fatal(test.name)
		}
		test.change(&list[i])
		got := widgetProblems(table, nil, scenes, facts, tableMarks{})
		if !slices.ContainsFunc(got, func(err string) bool { return strings.HasPrefix(err, test.id+": scene ") }) {
			t.Errorf("%s: accepted a missing fact", test.id)
		}
	}
}
