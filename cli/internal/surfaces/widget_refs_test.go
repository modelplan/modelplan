// SPDX-License-Identifier: MIT
package surfaces

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3141: the rows of the widget's state table name their scenes in the table itself (the field "scene"). This holds the
// card and strip rows and the large tile to them: the scene holds what the row needs, or the gap is recorded here.
const widgetTableFile = "../../../desktop/tests/shared/states/widget.json"

// widgetFaceRows are the rows of the widget's face at size M (tiles, the widget's shape, its key and its spoken
// labels). The pull request that draws that face brings their facts (#2971), so this check leaves them alone. A row may
// only leave this list; a new row of the table is checked.
var widgetFaceRows = []string{
	"tile-current-s-m", "tile-run-out", "tile-used-up", "tile-used-up-unknown", "tile-old", "tile-failed-must-act-no-reading",
	"tile-failed-must-act-kept-reading", "tile-failed-nothing-to-show", "tile-no-consent", "tile-paid-api", "tile-overage",
	"tile-prepaid", "tile-monthly-only", "tile-peak", "tile-announced-reset", "tile-refill", "tile-running", "tile-orange-line",
	"key-unread", "widget-one", "widget-many", "widget-overflow", "widget-twins", "widget-none", "widget-all-hidden",
	"widget-reading", "a11y-cell", "a11y-cell-states", "a11y-key-and-add",
}

// widgetSceneGap is the name of the gap of a row that no scene shows yet.
const widgetSceneGap = "a scene"

// widgetGaps are today's gaps, each with the open issue that brings the fact. An issue is no proof that the data exists:
// a recorded gap whose fact is there is refused too.
var widgetGaps = func() map[string]map[string]int {
	out := map[string]map[string]int{
		"card-permission-system": {widgetSceneGap: 3051},
		"card-paid-api":          {widgetSceneGap: 3051},
		"card-long-names":        {widgetSceneGap: 3051},
		"strip-unread":           {"the unread alerts": 3051},
		"strip-label":            {"the unread alerts": 3051},
	}
	// The engine has no object for the card: the client builds it.
	for _, id := range []string{"card-current", "card-all-windows", "card-reserve", "card-peak", "card-run-out", "card-used-up",
		"card-used-up-unknown", "card-old", "card-failed-no-action-kept", "card-failed-must-act-kept",
		"card-failed-must-act-no-reading", "card-permission-keychain", "card-overage", "card-prepaid", "card-monthly-only",
		"card-announced-reset", "card-confirmed-reset"} {
		out[id] = map[string]int{"the card in the display object": 3051}
	}
	return out
}()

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
	account := func(name string, holds func(rows.Account) bool) widgetFact {
		return fact(name, func(s scene) bool {
			return slices.ContainsFunc(s.Projection.Rows, func(r rows.Row) bool { return slices.ContainsFunc(r.Accounts, holds) })
		})
	}
	window := func(name string, holds func(rows.Window) bool) widgetFact {
		return account(name, func(a rows.Account) bool { return slices.ContainsFunc(a.Windows, holds) })
	}
	failure := func(name string, state rows.ValueState, codes ...rows.Code) widgetFact {
		return account(name, func(a rows.Account) bool {
			return a.ValueState == state && a.LastFailure != nil && slices.Contains(codes, a.LastFailure.Code)
		})
	}
	tile := func(name string, holds func(wire.SurfaceRow) bool) widgetFact {
		return fact(name, func(s scene) bool { return slices.ContainsFunc(s.Surfaces.Widget.Rows, holds) })
	}
	tiles := tile("a widget with subscriptions", func(r wire.SurfaceRow) bool { return r.Kind == wire.SurfaceRowSubscription })
	// The object has no card and no unread alerts: each check is for a field named after them.
	field := func(name, key string) widgetFact {
		return fact(name, func(s scene) bool {
			raw, err := json.Marshal(s.Surfaces)
			return err == nil && bytes.Contains(raw, []byte(`"`+key))
		})
	}
	card := field("the card in the display object", "card")
	unread := field("the unread alerts", "unread")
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
	reading := window("a window with its share and reset", func(w rows.Window) bool { return w.RemainingPercent != nil && w.ResetsAt != nil })
	spent := func(known bool) widgetFact {
		return window("a used up window", func(w rows.Window) bool {
			return w.RemainingPercent != nil && *w.RemainingPercent == 0 && (w.ResetsAt != nil) == known
		})
	}
	daysLeft := regexp.MustCompile(`^in \d+d$`)

	return map[string][]widgetFact{
		"tile-current-l": {
			tile("the number and its bar", func(r wire.SurfaceRow) bool { return r.Value.EN != "" && r.Bar != nil }),
			tile("the reset as its own words", func(r wire.SurfaceRow) bool {
				return r.Label == text("周", "wk") && r.Reset != nil && daysLeft.MatchString(r.Reset.EN)
			}),
		},
		// A window over the word that says what the number counts.
		"tile-counted-used": {tile("the counted word under the window", func(r wire.SurfaceRow) bool {
			want := said("tile-counted-used")
			return r.Tile == wire.SurfaceTileNormal && r.Counted != nil && r.Label.ZH+"；"+r.Counted.ZH == want.ZH && r.Label.EN+"; "+r.Counted.EN == want.EN
		})},
		"card-current":     {reading, card},
		"card-all-windows": {account("several windows", func(a rows.Account) bool { return len(a.Windows) >= 3 }), card},
		"card-reserve": {account("a reserve reset and its expiry", func(a rows.Account) bool {
			return a.ResetCards != nil && a.ResetCards.Count != nil && *a.ResetCards.Count > 0 && a.ResetCards.EarliestExpiresAt != nil
		}), card},
		"card-peak": {tile("a running peak", func(r wire.SurfaceRow) bool { return r.Peak }), card},
		"card-run-out": {account("an early run-out", func(a rows.Account) bool {
			return len(a.QuotaDisplay) > 0 && slices.ContainsFunc(a.QuotaDisplay[0].Windows, func(w rows.QuotaWindowDisplay) bool { return w.RunsOutAt != nil })
		}), card},
		"card-used-up":         {spent(true), card},
		"card-used-up-unknown": {spent(false), card},
		"card-old": {account("an old reading without a failed read", func(a rows.Account) bool {
			return a.LastFailure == nil && a.ObservedAt != nil && a.FreshUntil != nil && slices.ContainsFunc(a.QuotaDisplay, func(q rows.QuotaDisplay) bool { return q.ReadingUsable }) &&
				len(a.Windows) > 0 && now.Sub(*a.ObservedAt) >= 10*time.Minute
		}), card},
		"card-failed-no-action-kept": {failure("a kept reading after a failure with nothing to do", rows.ValueStateRetained,
			rows.CodeNetwork, rows.CodeTimeout, rows.CodeParseError, rows.CodeSchemaChanged), card},
		"card-failed-must-act-kept":       {failure("a kept reading after an expired sign-in", rows.ValueStateRetained, rows.CodeLoginExpired), card},
		"card-failed-must-act-no-reading": {failure("an expired sign-in with no reading left", rows.ValueStateNone, rows.CodeLoginExpired), card},
		"card-permission-system":          {card},
		"card-permission-keychain":        {failure("a denied Keychain", rows.ValueStateNone, rows.CodeKeychainDenied), card},
		"card-paid-api":                   {card},
		"card-overage": {tile("pay as you go after the plan's limit", func(r wire.SurfaceRow) bool {
			return strings.Contains(r.Spoken.EN, "pay as you go now")
		}), card},
		"card-prepaid": {account("a wallet balance", func(a rows.Account) bool { return a.Credits != nil && a.Credits.Balance != nil }), card},
		"card-monthly-only": {account("a monthly window alone", func(a rows.Account) bool {
			return len(a.Windows) == 1 && a.Windows[0].Role == rows.RoleMonthly
		}), card},
		"card-announced-reset": {fact("an announced reset", func(s scene) bool {
			return slices.ContainsFunc(s.ResetEvents, func(e rows.ResetEvent) bool { return e.Status == "announced" })
		}), card},
		"card-confirmed-reset": {fact("a confirmed reset", func(s scene) bool {
			return slices.ContainsFunc(s.ResetEvents, func(e rows.ResetEvent) bool { return e.Status == "confirmed" })
		}), card},
		"card-long-names": {card},
		"card-suppressed": {tile("the add cell", func(r wire.SurfaceRow) bool { return r.Kind == wire.SurfaceRowAdd })},
		// The strip at rest, its hover, focus and refill are the window's: the scene only has to be a widget.
		"strip-rest":           {tiles},
		"strip-hover":          {tiles},
		"strip-keyboard-focus": {tiles},
		"strip-refill":         {tiles},
		"strip-run-out":        {sentence("the run-out words", "strip-run-out")},
		"strip-used-up":        {sentence("the used up words", "strip-used-up")},
		"strip-failed":         stripFailedFacts(said("strip-failed")),
		"strip-old": {fact("no mark named", func(s scene) bool {
			return len(s.Surfaces.Widget.Rows) > 0 && s.Surfaces.Widget.Sentence == (rows.Text{})
		})},
		"strip-unread": {tiles, unread},
		"strip-label":  {sentence("each mark by name", "strip-run-out", "strip-used-up"), unread},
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
func widgetProblems(table []widgetTableRow, left []string, gaps map[string]map[string]int, scenes map[string]scene, facts map[string][]widgetFact, marks tableMarks) []string {
	out := []string{}
	add := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }
	inTable := func(id string) bool {
		return slices.ContainsFunc(table, func(r widgetTableRow) bool { return r.ID == id })
	}
	for _, id := range left {
		if !inTable(id) {
			add("%s: left to the face, but no row of the table", id)
		}
	}
	for id := range gaps {
		if !inTable(id) || slices.Contains(left, id) {
			add("%s: a gap for a row that is not checked", id)
		}
	}
	for _, row := range table {
		if slices.Contains(left, row.ID) || marks.sceneless[row.ID] && len(facts[row.ID]) == 0 {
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
	for _, problem := range widgetProblems(readWidgetTable(t), widgetFaceRows, widgetGaps, goldenScenes(t), widgetFacts(t), readTableMarks(t, "widget")) {
		t.Error(problem)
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
		return widgetProblems([]widgetTableRow{row}, nil, nil, scenes, facts, tableMarks{})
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
	facts, scenes := widgetFacts(t), goldenScenes(t)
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
			delete(gaps, "strip-unread")
			return table
		}, "strip-unread: scene normal lacks the unread alerts"},
		"an issue number alone": {func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow {
			gaps["strip-old"] = map[string]int{"": 3051}
			return table
		}, `strip-old: the gap "" is no fact of this row`},
		"a gap without an issue": {func(table []widgetTableRow, gaps map[string]map[string]int) []widgetTableRow {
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
		for id, g := range widgetGaps {
			gaps[id] = g
		}
		table := c.change(readWidgetTable(t), gaps)
		if got := widgetProblems(table, widgetFaceRows, gaps, scenes, facts, tableMarks{}); !slices.Contains(got, c.want) {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}
