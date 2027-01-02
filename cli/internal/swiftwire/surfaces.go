// SPDX-License-Identifier: MIT
package swiftwire

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/surfaces"
)

// surfaceSeed gives the capture of each surfaces type every optional field once. The real content is in the golden
// scenes (schema/app-cli/surfaces/scenes/), written by the producer's own tests.
func surfaceSeed(t reflect.Type, now time.Time) (reflect.Value, bool) {
	text := rows.Text{EN: "Weekly", ZH: "周"}
	opened := true
	vendor, needle := "openai", 0.5
	band := wire.SurfaceBand{Usable: true, Until: &now, Time: &text, TimeShort: &text}
	peak := wire.SurfacePeak{From: now, Until: &now, Tentative: true}
	lane := wire.SurfaceLane{Bands: []wire.SurfaceBand{band, {Usable: false}}, Resets: []time.Time{now}, Announced: []time.Time{now},
		Peaks: []wire.SurfacePeak{peak}}
	label := wire.SurfaceDay{At: &now, Label: text}
	cell := wire.SurfaceCell{Value: text, Unit: text, Detail: text, DetailShort: text, Mark: wire.SurfaceMarkWarning, Emphasis: wire.SurfaceEmphasisValue,
		Bar: &wire.SurfaceBar{Lit: 7, Needle: &needle}}
	columns, days := wire.SurfaceColumns{Short: text, Long: text}, 7
	row := wire.SurfaceRow{Kind: wire.SurfaceRowSubscription, MemberID: "0123456789abcdef", RowID: "codex", VendorKey: &vendor, Name: text, Plan: text, Label: text,
		PlanIsAge: true,
		LabelLong: text, Value: text, Unit: text, Detail: text, Mark: wire.SurfaceMarkWarning, Emphasis: wire.SurfaceEmphasisValue,
		Bar: &wire.SurfaceBar{Lit: 7, Needle: &needle}, Short: &cell, Long: &cell, Tile: wire.SurfaceTileNormal, Reset: &text, NeedsUser: true, SpokenPlain: &text, RunningUntil: &now, Spoken: text, Lane: &lane, Tooltip: &text}
	reserve := wire.SurfaceReserve{Name: text, Value: text, Expiry: text}
	window := wire.SurfaceWindow{WindowID: "week", DetailOnly: true, Name: text, Value: text, Unit: text, Detail: text, Period: text, Pace: text, PaceBasis: text,
		Mark: wire.SurfaceMarkWarning, Emphasis: wire.SurfaceEmphasisValue, Bar: cell.Bar, Tooltip: &text}
	wallet := wire.SurfaceWalletMenu{StartingBalance: "¥2000.00", Percent: 62, Remaining: text, Used: text}
	card := wire.SurfaceCard{WalletMenu: &wallet, Name: text, Plan: text, Windows: []wire.SurfaceWindow{window}, Reserve: &reserve, PeakUntil: &now, LastOK: text, Cause: text, NextStep: text, Today: text, SevenDays: text, Balance: text, ResetEvent: text}
	speech := wire.SurfaceSpeech{Name: text, Tag: text, Window: text, Value: text, State: text, Timing: text, Running: text, LastRead: text, NextStep: text}
	card.Conclusion, card.Basis, card.MenuLine, card.MainWindowID = text, text, text, window.WindowID
	card.LegendQuota, card.LegendTime, card.StateLabel, card.HeldMenuLine = text, text, text, text
	card.UsedMenuLine, card.HeldUsedMenuLine = text, text
	card.ReadingState = "ok"
	card.HeldNote = text
	card.CooldownGuidance = &text
	card.HoverReserve = &reserve
	card.OldMonthly = &wire.SurfaceOldAmount{Text: text, Read: text}
	card.Reason, card.Guidance, card.ActionLabel, card.KeptReason = text, text, text, text
	row.Reason = &text
	card.Windows[0].Second = &wire.SurfaceSecondLine{Kind: "usedUp", Text: text}
	card.Windows[0].Hover = &wire.SurfaceHoverLine{Name: text, Value: text, Detail: text, Age: &text}
	card.Dimmed, card.DimmedHeadline, card.WrapBasis = true, true, true
	card.Windows[0].RemainingFraction = &needle
	row.Card, row.Speech, row.Refill = &card, &speech, &rows.WidgetRefill{WindowID: "week", At: now}
	single := wire.SurfaceSingle{MemberID: row.MemberID, Plan: text, SpokenRead: &text, Windows: []wire.SurfaceWindow{window}, Reserve: &reserve}
	strip := wire.SurfaceStripLane{MemberID: row.MemberID, RowID: row.RowID, VendorKey: &vendor, Name: text, Lane: lane}
	eventID := "reset"
	subject := wire.SurfaceSubject{MemberID: row.MemberID, ResetEventID: &eventID, Name: text, Rest: text, Mark: wire.SurfaceMarkWarning, Spoken: text}
	surface := wire.Surface{Unread: 2, NoteDrops: true, Subject: &subject, PeakLegend: &text, Single: &single, Lanes: &[]wire.SurfaceStripLane{strip}, LanesRest: &text, State: wire.SurfaceReady, Title: text, Range: text, RangeDays: &days, Columns: &columns, Sentence: text, Note: text, Rows: []wire.SurfaceRow{row}, RestRows: []wire.SurfaceRow{}, Days: []wire.SurfaceDay{label}}
	read := wire.SurfaceLastRead{MemberID: row.MemberID, At: now}
	alias := wire.SurfaceAlias{MemberID: row.MemberID, Alias: "Work"}
	expiry := wire.SurfaceGlanceExpiry{At: now, Glance: surface}
	for _, value := range []any{card, speech, subject, peak, single, window, reserve, strip, row, cell, columns, surface, band, lane, label, alias, read, *row.Bar, expiry, *card.Windows[0].Second, *card.Windows[0].Hover,
		wire.Surfaces{Glance: surface, Widget: surface, NextChangeAt: &now, GlanceExpiries: []wire.SurfaceGlanceExpiry{expiry}, At: &now},
		wire.SurfacesQueryParams{Order: []string{row.MemberID}, Hidden: []string{}, Seen: &[]string{row.MemberID}, LastReads: []wire.SurfaceLastRead{read}, Aliases: []wire.SurfaceAlias{alias},
			Basis: wire.SurfaceBasisRemaining, TimeZone: "Asia/Shanghai", GlanceSlots: 8, GlanceOpened: &opened, At: &now}} {
		if reflect.TypeOf(value) == t {
			return reflect.ValueOf(value), true
		}
	}
	return reflect.Value{}, false
}

// OfflineSurfaces is what the App draws while the engine has not answered, or does not run: Go's words, compiled in.
func OfflineSurfaces() ([]byte, error) {
	var b bytes.Buffer
	b.WriteString("// SPDX-License-Identifier: MIT\n// Code generated from cli/internal/surfaces. DO NOT EDIT.\nimport Foundation\n\n")
	b.WriteString("/// The finished rows for the two moments in which there is no engine to ask.\npublic enum WireOfflineSurfaces {\n")
	for _, state := range []wire.SurfaceState{wire.SurfaceLoading, wire.SurfaceUnreadable} {
		data, err := json.Marshal(surfaces.Offline(state))
		if err != nil {
			return nil, err
		}
		fmt.Fprintf(&b, "    public static let %s = decode(#\"%s\"#)\n", state, data)
	}
	b.WriteString("    private static func decode(_ json: String) -> WireSurfaces {\n        // Generated from the same types; testOfflineSurfacesDecode proves both.\n        try! WireDecoder.decode(WireSurfaces.self, from: Data(json.utf8))\n    }\n}\n")
	return b.Bytes(), nil
}
