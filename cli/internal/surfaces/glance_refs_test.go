// SPDX-License-Identifier: MIT
package surfaces

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3141: every row of the Glance state table names the scene of schema/app-cli/surfaces/scenes that shows it, and
// the object of that scene holds what the row needs. The scenes are named in glanceRefsFile, which the native face's
// test and the capture run are to read too.
const glanceRefsFile = "../../../desktop/tests/shared/glance-scenes.json"

// glanceRef is one row of the table: its scene, and the facts the engine does not deliver yet, each with the open issue
// that brings it.
type glanceRef struct {
	ID    string         `json:"id"`
	Scene sceneNames     `json:"scene"`
	Gaps  map[string]int `json:"gaps,omitempty"`
}

type glanceFact = sceneFact

// A sceneFact is one condition or visible fact the row requires in each scene.
type sceneFact struct {
	name  string
	holds func(scene) bool
}

func readGlanceRefs(t *testing.T) []glanceRef {
	t.Helper()
	raw, err := os.ReadFile(glanceRefsFile)
	if err != nil {
		t.Fatal(err)
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var out []glanceRef
	if err := decoder.Decode(&out); err != nil {
		t.Fatal(err)
	}
	// The announcement still carries the former wording. Its lane mark is required even with this gap.
	for i := range out {
		if out[i].ID == "announced-reset" {
			out[i].Gaps = map[string]int{"the conclusion": 4384}
		}
	}
	// The native picture reader needs a scene name for every shared reference.
	// #4224 will supply the update version, the one new thing and the scene.
	out = append(out, glanceRef{
		ID: "glance-update-available", Scene: sceneNames{},
		Gaps: map[string]int{"a scene": 4224},
	})
	out = append(out, glanceRef{
		ID: "saved-key-waits", Scene: sceneNames{},
		Gaps: map[string]int{"a scene": 4291},
	})
	out = append(out, glanceRef{
		ID: "key-removal-unfinished", Scene: sceneNames{},
		Gaps: map[string]int{"a scene": 4633},
	})
	// The native face test supplies the date-only marker at the start of the lane.
	out = append(out, glanceRef{
		ID: "date-reset-today", Scene: sceneNames{},
		Gaps: map[string]int{"a scene": 4288},
	})
	// #4573 has no shared scene until the engine carries a confirmation without a clock.
	out = append(out, glanceRef{
		ID: "confirmed-reset-no-time", Scene: sceneNames{},
		Gaps: map[string]int{"a scene": 4573},
	})
	// #4668: after the announced time the row reads the run-out line in the words that #4257 brings, so it has no scene yet.
	out = append(out, glanceRef{
		ID: "run-out-announced-reset-passed", Scene: sceneNames{},
		Gaps: map[string]int{"a scene": 4257},
	})
	return out
}

// goldenScenes are the scenes as the face's test and the captures read them: in generator order.
func goldenScenes(t *testing.T) map[string]scene {
	t.Helper()
	out := map[string]scene{}
	for _, expected := range scenes() {
		file := golden + "/" + expected.Name + ".json"
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var s scene
		if err := json.Unmarshal(raw, &s); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		if s.Name != expected.Name {
			t.Fatalf("%s: contains %q", file, s.Name)
		}
		out[s.Name] = s
	}
	return out
}

func glanceRowIDs(t *testing.T) []string {
	t.Helper()
	raw, err := os.ReadFile("../../../desktop/tests/shared/states/glance.json")
	if err != nil {
		t.Fatal(err)
	}
	var table []struct {
		ID    string
		Scene sceneNames
	}
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	out := []string{}
	refs := readGlanceRefs(t)
	for _, row := range table {
		if row.Scene == nil || !slices.ContainsFunc(refs, func(r glanceRef) bool {
			if r.ID != row.ID || !slices.Equal(r.Scene, row.Scene) {
				return false
			}
			return r.ID != "tight-announced-reset" || (slices.Equal(r.Scene, sceneNames{"tight_announced"}) && len(r.Gaps) == 0)
		}) {
			t.Errorf("%s: table scene %q does not match the shared reference", row.ID, row.Scene)
		}
		out = append(out, row.ID)
	}
	return out
}

var placeholder = regexp.MustCompile(`\\\{[^}]*\\\}`)

// reads: the text is what the table writes, with anything in the place of a {placeholder}, in both languages.
func reads(got, want rows.Text) bool {
	match := func(got, want string) bool {
		return regexp.MustCompile("^" + placeholder.ReplaceAllString(regexp.QuoteMeta(want), `.+`) + "$").MatchString(got)
	}
	return match(got.ZH, want.ZH) && match(got.EN, want.EN)
}

// glanceTexts are the words of the Glance object, one by one.
func glanceTexts(g wire.Surface) []rows.Text {
	raw, err := json.Marshal(g)
	if err != nil {
		panic(err)
	}
	var tree any
	if err := json.Unmarshal(raw, &tree); err != nil {
		panic(err)
	}
	out := []rows.Text{}
	var walk func(any)
	walk = func(v any) {
		switch v := v.(type) {
		case []any:
			for _, item := range v {
				walk(item)
			}
		case map[string]any:
			en, isEN := v["en"].(string)
			if zh, isZH := v["zh"].(string); isEN && isZH {
				out = append(out, rows.Text{EN: en, ZH: zh})
				return
			}
			for _, item := range v {
				walk(item)
			}
		}
	}
	walk(tree)
	return out
}

// wholeCell is the words of one row as one fact: its two languages part it differently.
func wholeCell(t *testing.T, id string) rows.Text {
	t.Helper()
	raw, err := os.ReadFile("../../../desktop/tests/shared/states/glance.json")
	if err != nil {
		t.Fatal(err)
	}
	var table []struct{ ID, ZH, EN string }
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	for _, row := range table {
		if row.ID == id {
			return text(row.ZH, row.EN)
		}
	}
	t.Fatalf("the table has no row %q", id)
	return rows.Text{}
}

func glanceSubscriptions(s scene) []wire.SurfaceRow {
	return slices.DeleteFunc(slices.Clone(s.Surfaces.Glance.Rows), func(r wire.SurfaceRow) bool { return r.Kind != wire.SurfaceRowSubscription })
}

func glanceRowFact(name string, holds func(wire.SurfaceRow) bool) glanceFact {
	return glanceFact{name, func(s scene) bool { return slices.ContainsFunc(glanceSubscriptions(s), holds) }}
}

func glanceCells(r wire.SurfaceRow) []wire.SurfaceCell {
	out := []wire.SurfaceCell{}
	for _, c := range []*wire.SurfaceCell{r.Short, r.Long} {
		if c != nil {
			out = append(out, *c)
		}
	}
	return out
}

func glanceCellFact(name string, holds func(wire.SurfaceCell) bool) glanceFact {
	return glanceRowFact(name, func(r wire.SurfaceRow) bool { return slices.ContainsFunc(glanceCells(r), holds) })
}

func currentGlanceFacts(reset rows.Text) []glanceFact {
	return []glanceFact{
		glanceRowFact("a white main number beside a grey one", func(r wire.SurfaceRow) bool {
			c := glanceCells(r)
			return len(c) == 2 && (c[0].Emphasis == wire.SurfaceEmphasisValue) != (c[1].Emphasis == wire.SurfaceEmphasisValue)
		}),
		glanceCellFact("a bar with its time needle and the time to the reset", func(c wire.SurfaceCell) bool {
			return c.Bar != nil && c.Bar.Needle != nil && reads(c.Detail, reset)
		}),
	}
}

// glanceFacts lists what each row of the table needs. Words are read from the table.
func glanceFacts(t *testing.T) map[string][]glanceFact {
	t.Helper()
	words := func(id, field string, values ...string) []rows.Text { return tableFacts(t, id, field, values...) }
	when := []string{"约 2 天", "约 {t}", "~2d", "~{t}", "周五 15:30", "{t}", "Fri 15:30", "{t}", "周四 12:42", "{t}", "Thu 12:42", "{t}", "周三 06:30", "{t}", "Wed 06:30", "{t}", "周五 20:42", "{t}", "Fri 20:42", "{t}"}
	fact := func(name string, holds func(scene) bool) glanceFact { return glanceFact{name, holds} }
	glance := func(s scene) wire.Surface { return s.Surfaces.Glance }
	said := func(name string, want rows.Text) glanceFact {
		return fact(name, func(s scene) bool {
			return slices.ContainsFunc(glanceTexts(glance(s)), func(got rows.Text) bool { return reads(got, want) })
		})
	}
	title := func(want rows.Text) glanceFact {
		return fact("the title", func(s scene) bool { return reads(glance(s).Title, want) })
	}
	conclusion := func(want ...rows.Text) glanceFact {
		return fact("the conclusion", func(s scene) bool {
			return slices.ContainsFunc(want, func(w rows.Text) bool { return reads(line(glance(s)), w) })
		})
	}
	listed, anyRow := glanceSubscriptions, glanceRowFact
	rowOf := func(s scene, tool string) bool {
		return slices.ContainsFunc(glance(s).Rows, func(r wire.SurfaceRow) bool { return r.RowID == tool })
	}
	cells, anyCell := glanceCells, glanceCellFact
	columns := func(short, long rows.Text) glanceFact {
		return fact("the column titles", func(s scene) bool {
			c := glance(s).Columns
			return c != nil && c.Short == short && c.Long == long
		})
	}
	noRows := fact("no rows", func(s scene) bool { return len(listed(s)) == 0 })
	noStrip := fact("no strip", func(s scene) bool {
		return len(glance(s).Days) == 0 && (glance(s).Lanes == nil || len(*glance(s).Lanes) == 0)
	})
	stripLanes := func(s scene) []wire.SurfaceStripLane {
		if glance(s).Lanes == nil {
			return nil
		}
		return *glance(s).Lanes
	}
	bands := func(s scene) (out []wire.SurfaceBand) {
		for _, r := range listed(s) {
			if r.Lane != nil {
				out = append(out, r.Lane.Bands...)
			}
		}
		return out
	}
	// The object has no field for peak hours on a lane yet: the check is for one named after them.
	hatching := fact("hatching on the lane", func(s scene) bool {
		return slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool {
			raw, err := json.Marshal(r.Lane)
			return err == nil && bytes.Contains(raw, []byte(`"peak`))
		})
	})
	// hidden is a tool that the scene's account reads and the table wants no trace of.
	gone := func(tool, name string) glanceFact {
		return fact("no row of the waiting tool", func(s scene) bool {
			return slices.ContainsFunc(s.Projection.Rows, func(r rows.Row) bool { return r.ID == tool }) && len(listed(s)) > 0 && !rowOf(s, tool) &&
				!slices.ContainsFunc(glanceTexts(glance(s)), func(got rows.Text) bool { return strings.Contains(got.EN, name) })
		})
	}
	failedGone := func() glanceFact { f := gone("codex", "Codex"); f.name = "no row of the failed tool"; return f }
	networkGone := func() glanceFact { f := gone("zai", "ZCode"); f.name = "no row of the network failure"; return f }

	rows1, rows24, rows58, rows9 := words("rows-1", ""), words("rows-2-4", ""), words("rows-5-8", ""), words("rows-9-plus", "")
	rest := words("lanes-rest", "")
	months, mixed := words("monthly-column-only", ""), words("second-column-mixed", "")
	old, keptDense := words("old", "")[0], words("kept-dense-old", "")[0]
	failedKept, failedTip := words("failed-reading-no-action", "")[0], words("failed-reading-no-action", "tooltip")[0]
	earlier := words("failed-reading-earlier-day", "")[0]
	earlierTip := words("failed-reading-earlier-day", "tooltip")[0]
	removal := words("key-removal-unfinished", "")
	mustAct := text(strings.TrimPrefix(words("failed-reading-user-must-act", "")[0].ZH, "? "),
		strings.TrimPrefix(words("failed-reading-user-must-act", "")[0].EN, "? "))
	lost := words("failed-no-valid-reading-must-act", "", "12/18", "{t}")
	lostCause := text(strings.TrimPrefix(lost[0].ZH, "? "), strings.TrimPrefix(lost[0].EN, "? "))
	causes := words("failed-cause-texts", "")[0]
	calm := words("conclusion-calm", "")[0]
	pace := func(t rows.Text) rows.Text { return text(t.ZH+"（按当前速度）", t.EN+" (at current pace)") }
	used, usedUnknown := words("used-up", "", when...), words("used-up-unknown-return", "")
	api, wallet := words("paid-use-api", "", "$3.40", "{t}")[0], words("prepaid-balance", "", "¥12.50", "{t}")[0]
	walletRow := func(r wire.SurfaceRow) bool { return r.RowID == "deepseek" }
	announced := words("announced-reset", "", "16:00", "20:42")[0]
	confirmed := words("confirmed-reset", "")[0]
	longName := func(t rows.Text) rows.Text { return text("{name} "+t.ZH, "{name} "+t.EN) }
	hidden, someHidden := words("all-hidden", ""), words("some-hidden-rest-empty", "")
	noTool, readersOff, reading := words("no-tool", ""), words("readers-off", ""), words("reading", "")
	link := func(kind wire.SurfaceRowKind, name string, want rows.Text, get func(wire.SurfaceRow) rows.Text) glanceFact {
		return fact(name, func(s scene) bool {
			g := glance(s)
			return len(g.Rows) == 1 && g.Rows[0].Kind == kind && get(g.Rows[0]) == want
		})
	}
	addRow := func(name string, want rows.Text, get func(wire.SurfaceRow) rows.Text) glanceFact {
		return link(wire.SurfaceRowAdd, name, want, get)
	}
	legend := words("peak-known-one", "", "工作日 10–18", "{t}", "weekdays 10–18", "{t}")[0]

	return map[string][]glanceFact{
		// The key and its word are the face's own.
		"top-key-full-panel":      {fact("an open Glance", func(s scene) bool { return len(listed(s)) > 0 })},
		"glance-update-available": {said("the versioned update line", wholeCell(t, "glance-update-available"))},
		"glance-counted-used": {
			fact("percentages count what is used", func(s scene) bool { return s.Basis == wire.SurfaceBasisUsed }),
			glanceCellFact("a percentage with a bar", func(c wire.SurfaceCell) bool { return c.Unit.EN == "%" && c.Bar != nil }),
		},
		"top-key-alerts": {fact("the alerts and their count", func(s scene) bool {
			return slices.ContainsFunc(glanceTexts(glance(s)), func(got rows.Text) bool {
				for _, w := range words("top-key-alerts", "") {
					if reads(got, choice(w, 0)) {
						return true
					}
				}
				return false
			})
		})},
		"rows-1": {
			title(rows1[0]),
			fact("a row for each window", func(s scene) bool {
				one := glance(s).Single
				if one == nil || len(one.Windows) != 3 || one.Plan == (rows.Text{}) {
					return false
				}
				for n, w := range one.Windows {
					if w.Name != choice(rows1[1], n) || w.Period != choice(rows1[2], n) || w.Unit.EN != "%" || w.Bar == nil || w.Pace == (rows.Text{}) || w.Detail == (rows.Text{}) {
						return false
					}
				}
				return true
			}),
			fact("the reserve row", func(s scene) bool {
				one := glance(s).Single
				return one != nil && one.Reserve != nil &&
					reads(text(one.Reserve.Name.ZH+" "+one.Reserve.Value.ZH, one.Reserve.Name.EN+" "+one.Reserve.Value.EN), rows1[3]) &&
					reads(one.Reserve.Expiry, rows1[4])
			}),
			fact("a lane for each window", func(s scene) bool {
				one := glance(s).Single
				return one != nil && slices.EqualFunc(stripLanes(s), one.Windows, func(l wire.SurfaceStripLane, w wire.SurfaceWindow) bool { return l.Name == w.Name })
			}),
		},
		"rows-2-4": {
			title(rows24[0]),
			columns(choice(rows24[1], 0), choice(rows24[1], 1)),
			anyCell("the time to the reset", func(c wire.SurfaceCell) bool { return reads(c.Detail, rows24[2]) }),
			conclusion(rows24[3]),
			fact("name, plan, both cells and a lane on each of two to four rows", func(s scene) bool {
				return len(listed(s)) >= 2 && len(listed(s)) <= 4 && !slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool {
					return r.Name == (rows.Text{}) || r.Plan == (rows.Text{}) || len(cells(r)) != 2 || r.Lane == nil
				})
			}),
		},
		"rows-5-8": {
			title(rows58[0]),
			fact("five to eight rows", func(s scene) bool { return len(listed(s)) >= 5 && len(listed(s)) <= 8 }),
			anyCell("the return time on the main cell", func(c wire.SurfaceCell) bool {
				// The dense row's bar-end time keeps the short form; the table gives it no new words (#4257).
				return c.Emphasis == wire.SurfaceEmphasisValue && reads(c.Detail, text("{t}后", "in {t}"))
			}),
			fact("three lanes", func(s scene) bool { return len(stripLanes(s)) == 3 }),
			fact("the line about the rest", func(s scene) bool { return glance(s).LanesRest != nil && reads(*glance(s).LanesRest, rows58[1]) }),
		},
		"rows-9-plus": {
			title(rows9[0]),
			fact("seven rows and one that counts and names the rest", func(s scene) bool {
				g := glance(s)
				return len(listed(s)) == 7 && len(g.Rows) == 8 && reads(g.Rows[7].Name, rows9[1]) && g.Rows[7].Plan != (rows.Text{})
			}),
		},
		"lanes-rest": {
			fact("three lanes", func(s scene) bool { return len(stripLanes(s)) == 3 }),
			fact("a line about the rest", func(s scene) bool {
				line := glance(s).LanesRest
				return line != nil && slices.ContainsFunc(rest, func(w rows.Text) bool { return reads(*line, w) })
			}),
		},
		"monthly-column-only": {
			columns(rows.Text{}, months[0]),
			anyCell("the time to the reset", func(c wire.SurfaceCell) bool { return reads(c.Detail, months[1]) }),
			fact("lanes on 30 days", func(s scene) bool { return glance(s).RangeDays != nil && *glance(s).RangeDays == 30 }),
		},
		"second-column-mixed": {
			fact("the column headed both", func(s scene) bool { return glance(s).Columns != nil && glance(s).Columns.Long == mixed[0] }),
			anyCell("a month named in its cell", func(c wire.SurfaceCell) bool { return reads(c.Detail, mixed[1]) }),
		},
		"monthly-mcp": {fact("no MCP count beside a plan that has one", func(s scene) bool {
			counted := slices.ContainsFunc(s.Projection.Rows, func(r rows.Row) bool {
				return slices.ContainsFunc(r.Accounts, func(a rows.Account) bool { return slices.ContainsFunc(a.Windows, mcpCount) })
			})
			return counted && !slices.ContainsFunc(glanceTexts(glance(s)), func(got rows.Text) bool { return strings.Contains(got.EN, "MCP") })
		})},
		"current": currentGlanceFacts(words("current", "")[0]),
		"old": {anyRow("a grey row with its age in the place of the plan, no \"!\" and no lane times", func(r wire.SurfaceRow) bool {
			return (reads(r.Plan, choice(old, 0)) || reads(r.Plan, choice(old, 1))) && r.Emphasis == wire.SurfaceEmphasisNone &&
				r.Mark == wire.SurfaceMarkNone && r.Lane != nil && !slices.ContainsFunc(r.Lane.Bands, func(b wire.SurfaceBand) bool { return b.Time != nil })
		})},
		"kept-dense-old": {anyRow("\"old\" and the read time behind the name, no time in the cells", func(r wire.SurfaceRow) bool {
			return r.Plan == keptDense && !slices.ContainsFunc(cells(r), func(c wire.SurfaceCell) bool { return c.Detail != (rows.Text{}) })
		})},
		"failed-reading-no-action": {
			anyRow("a grey row that says when it was read, without \"?\"", func(r wire.SurfaceRow) bool {
				return r.Plan == failedKept && r.Emphasis == wire.SurfaceEmphasisNone && r.Mark != wire.SurfaceMarkQuestion
			}),
			said("the full cause sentence", failedTip),
		},
		"failed-reading-earlier-day": {
			anyRow("the earlier date beside the last-read label", func(r wire.SurfaceRow) bool {
				return r.Plan == earlier
			}),
			anyRow("the full timestamp in the tooltip", func(r wire.SurfaceRow) bool {
				return r.Tooltip != nil && *r.Tooltip == earlierTip
			}),
			anyRow("the reset time without a warning", func(r wire.SurfaceRow) bool {
				return r.Plan != (rows.Text{}) && r.Mark == wire.SurfaceMarkNone && slices.ContainsFunc(cells(r), func(c wire.SurfaceCell) bool {
					return c.Detail != (rows.Text{}) && c.Mark != wire.SurfaceMarkWarning
				})
			}),
		},
		"failed-reading-user-must-act": {
			anyRow("the kept numbers, grey", func(r wire.SurfaceRow) bool { return len(cells(r)) > 0 && r.Emphasis == wire.SurfaceEmphasisNone }),
			anyRow("the \"?\" mark", func(r wire.SurfaceRow) bool { return r.Mark == wire.SurfaceMarkQuestion && len(cells(r)) > 0 }),
			anyRow("the cause beside the kept figures", func(r wire.SurfaceRow) bool {
				return r.Mark == wire.SurfaceMarkQuestion && r.Plan == mustAct && r.Unit == same("%") && r.Value != (rows.Text{}) &&
					r.Tooltip != nil && strings.Contains(r.Tooltip.EN, "last ok") && strings.Contains(r.Spoken.EN, "last ok") && strings.Contains(r.Spoken.EN, mustAct.EN)
			}),
		},
		"failed-no-valid-reading-must-act": {
			anyRow("a row with \"?\" and the cause", func(r wire.SurfaceRow) bool {
				return r.Mark == wire.SurfaceMarkQuestion && (reads(r.Value, lostCause) || reads(r.Plan, lostCause)) && r.Bar == nil
			}),
			said("the last good read", lost[1]),
		},
		"failed-cause-texts": {
			fact("a \"?\" row for each cause", func(s scene) bool {
				return len(listed(s)) == 4 && !slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool { return r.Mark != wire.SurfaceMarkQuestion })
			}),
			networkGone(),
			said("the sign-in cause", choice(causes, 0)),
			said("the permission cause", choice(causes, 1)),
			said("the Keychain cause", choice(causes, 2)),
		},
		"failed-without-last-reading":     {failedGone()},
		"failed-no-information-no-action": {failedGone()},
		"all-failed-kept": {
			fact("the line", func(s scene) bool { return glance(s).Sentence == words("all-failed-kept", "")[0] }),
			fact("no second line", func(s scene) bool { return glance(s).Note == (rows.Text{}) }),
			fact("grey rows with their kept numbers", func(s scene) bool {
				return len(listed(s)) > 0 && !slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool { return r.Emphasis != wire.SurfaceEmphasisNone || len(cells(r)) == 0 })
			}),
		},
		"some-unreadable-rest-last": {conclusion(words("some-unreadable-rest-last", "")[0])},
		"one-readable-rest-last":    {conclusion(wholeCell(t, "one-readable-rest-last"))},
		"conclusion-calm":           {conclusion(pace(choice(calm, 0)), choice(calm, 1))},
		"conclusion-run-out": {
			conclusion(words("conclusion-run-out", "", when...)[0]),
			anyCell("\"!\" on the cell", func(c wire.SurfaceCell) bool { return c.Mark == wire.SurfaceMarkWarning }),
		},
		"used-up": {
			anyRow("\"used\", an empty bar, the time until it is back and no \"!\"", func(r wire.SurfaceRow) bool {
				return r.Mark == wire.SurfaceMarkNone && slices.ContainsFunc(cells(r), func(c wire.SurfaceCell) bool {
					return c.Value == used[0] && reads(c.Detail, used[1]) && c.Bar != nil && c.Bar.Lit == 0
				})
			}),
			conclusion(used[2], used[3]),
			// #4716: the line of a scene with an announced reset at most 24 hours ahead.
			fact("the announced return with its condition", func(s scene) bool { return reads(line(glance(s)), used[3]) }),
		},
		"used-up-unknown-return": {anyCell("\"used\" and an unknown time, without a needle", func(c wire.SurfaceCell) bool {
			return c.Value == usedUnknown[0] && c.Detail == usedUnknown[1] && c.Bar != nil && c.Bar.Needle == nil
		})},
		"everything-used-up": {
			fact("every row used up", func(s scene) bool {
				return len(listed(s)) > 0 && !slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool { return r.Value != used[0] })
			}),
			conclusion(words("everything-used-up", "", when...)[0]),
		},
		"everything-used-up-unknown": {conclusion(words("everything-used-up-unknown", "")[0])},
		"paid-use-api": {
			anyRow("a pay-as-you-go row without bars or a lane", func(r wire.SurfaceRow) bool {
				return walletRow(r) && r.Bar == nil && len(cells(r)) == 0 && r.Lane == nil
			}),
			anyRow("today's spend", func(r wire.SurfaceRow) bool {
				return walletRow(r) && r.Value == same("$3.40") && reads(joined(" ", r.Value, r.Detail), choice(api, 0)) && r.Tooltip != nil && *r.Tooltip == choice(api, 1)
			}),
		},
		"paid-use-overage": {
			anyCell("the overage cell", func(c wire.SurfaceCell) bool { return c.Detail == words("paid-use-overage", "")[0] }),
			anyRow("the full sentence", func(r wire.SurfaceRow) bool { return r.Detail == words("paid-use-overage", "tooltip")[0] }),
		},
		"prepaid-balance": {
			anyRow("the amount and its label, without bars or a lane", func(r wire.SurfaceRow) bool {
				return walletRow(r) && reads(text(r.Value.ZH+" "+r.Detail.ZH, r.Value.EN+" "+r.Detail.EN), wallet) && r.Bar == nil && len(cells(r)) == 0 && r.Lane == nil
			}),
			said("the full label", words("prepaid-balance", "tooltip")[0]),
		},
		"tight-announced-reset": {conclusion(words("tight-announced-reset", "")[0])},
		"announced-reset": {
			fact("a mark on the lane", func(s scene) bool {
				return slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool { return r.Lane != nil && len(r.Lane.Announced) > 0 }) &&
					slices.ContainsFunc(stripLanes(s), func(l wire.SurfaceStripLane) bool { return len(l.Lane.Announced) > 0 })
			}),
			conclusion(longName(announced)),
		},
		"saved-key-waits": {said("the unresolved saved key", wholeCell(t, "saved-key-waits"))},
		"key-removal-unfinished": {
			anyRow("grey kept numbers with a question mark and the removal cause", func(r wire.SurfaceRow) bool {
				return r.Mark == wire.SurfaceMarkQuestion && r.Emphasis == wire.SurfaceEmphasisNone &&
					len(cells(r)) > 0 && reads(r.Plan, removal[1])
			}),
			said("the next step after unfinished removal", removal[2]),
		},
		"date-reset-today": {fact("the date-only marker at the start of the lane", func(s scene) bool {
			return slices.ContainsFunc(stripLanes(s), func(l wire.SurfaceStripLane) bool {
				return slices.ContainsFunc(l.Lane.Announced, func(at time.Time) bool { return at.Equal(now) })
			})
		})},
		"confirmed-reset-no-time": {conclusion(longName(words("confirmed-reset-no-time", "")[0]))},
		"run-out-announced-reset": {
			fact("the warning with the announced time under it", func(s scene) bool {
				// The arrow after the name is drawn by the face.
				want := words("run-out-announced-reset", "", " ›", "")
				return reads(glance(s).Sentence, want[0]) && reads(glance(s).Note, want[1])
			}),
			anyCell("\"!\" on the cell", func(c wire.SurfaceCell) bool { return c.Mark == wire.SurfaceMarkWarning }),
		},
		"run-out-announced-reset-passed": {
			conclusion(words("run-out-announced-reset-passed", "")[0]),
			anyCell("\"!\" on the cell", func(c wire.SurfaceCell) bool { return c.Mark == wire.SurfaceMarkWarning }),
		},
		"confirmed-reset": {
			conclusion(longName(confirmed)),
			fact("the newest confirmation's subscription opens on the Deck", func(s scene) bool {
				subject := glance(s).Subject
				return subject != nil && subject.MemberID != "" && reads(subject.Rest, text(" "+confirmed.ZH, " "+confirmed.EN)) &&
					slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool {
						return r.RowID == "codex" && subject.MemberID == r.MemberID && subject.Name == r.Name
					})
			}),
		},
		"strip": {
			fact("\"now\" and a tick for each day", func(s scene) bool {
				g := glance(s)
				// "now" at the left edge; the noon of the range's last day can lie past it.
				return g.RangeDays != nil && len(g.Days) >= *g.RangeDays && g.Days[0].Label == words("strip", "")[0] &&
					!slices.ContainsFunc(g.Days[1:], func(d wire.SurfaceDay) bool { return d.At == nil })
			}),
			fact("usable and unusable segments", func(s scene) bool {
				return slices.ContainsFunc(bands(s), func(b wire.SurfaceBand) bool { return b.Usable }) &&
					slices.ContainsFunc(bands(s), func(b wire.SurfaceBand) bool { return !b.Usable })
			}),
			fact("the end time of each segment that ends", func(s scene) bool {
				return !slices.ContainsFunc(bands(s), func(b wire.SurfaceBand) bool { return b.Until != nil && (b.Time == nil || b.TimeShort == nil) })
			}),
			// #4716: the wait ends before the regular reset, within 24 hours, where an announcement is marked.
			glanceRowFact("a used-up wait that ends at an announced reset within 24 hours", func(r wire.SurfaceRow) bool {
				if r.Lane == nil || len(r.Lane.Announced) == 0 || len(r.Lane.Bands) == 0 ||
					!slices.ContainsFunc(glanceCells(r), func(c wire.SurfaceCell) bool { return c.Value == used[0] }) {
					return false
				}
				first := r.Lane.Bands[0]
				return !first.Usable && first.Until != nil && first.Until.Sub(now) <= 24*time.Hour &&
					!slices.ContainsFunc(r.Lane.Resets, first.Until.Equal)
			}),
		},
		"peak-known-one":   {hatching, said("the legend", legend)},
		"peak-known-many":  {hatching},
		"peak-unavailable": {said("the line that the rules cannot be read", words("peak-unavailable", "")[0])},
		"peak-tentative":   {said("the legend marked tentative", words("peak-tentative", "")[0])},
		// Cutting a long name is the face's; the object carries it whole and tells twins apart.
		"long-name": {anyRow("a tag on the second of two same names", func(r wire.SurfaceRow) bool { return strings.HasSuffix(r.Name.EN, " · 2") })},
		"running": {
			anyRow("the running lamp", func(r wire.SurfaceRow) bool { return r.RunningUntil != nil }),
		},
		"hidden-one": {fact("no trace of the hidden subscription", func(s scene) bool {
			return len(s.Hidden) == 1 && len(listed(s)) == 1 && !rowOf(s, "claude") &&
				!slices.ContainsFunc(glanceTexts(glance(s)), func(got rows.Text) bool { return strings.Contains(got.EN, "Claude") })
		})},
		"all-hidden":             {said("the all-hidden words", hidden[0]), said("the way to restore one", hidden[1]), noStrip, noRows, link(wire.SurfaceRowSubscriptions, "the restore action", hidden[1], func(r wire.SurfaceRow) rows.Text { return r.Name })},
		"some-hidden-rest-empty": {said("the nothing-to-show words", someHidden[0]), said("the hidden words", someHidden[1]), noRows, noStrip, link(wire.SurfaceRowSubscriptions, "the subscriptions action", someHidden[1], func(r wire.SurfaceRow) rows.Text { return r.Name })},
		"nothing-readable-none-has-information": {
			said("the nothing-to-show words", words("nothing-readable-none-has-information", "")[0]), noRows, noStrip,
			link(wire.SurfaceRowSubscriptions, "the action opens Subscriptions", text("订阅管理", "Subscriptions"), func(r wire.SurfaceRow) rows.Text { return r.Name }),
		},
		"no-tool": {
			addRow("the way to add a tool", noTool[0], func(r wire.SurfaceRow) rows.Text { return r.Name }),
			addRow("that none was found", noTool[1], func(r wire.SurfaceRow) rows.Text { return r.Plan }),
			noStrip,
		},
		"readers-off": {
			addRow("the way to Settings", readersOff[0], func(r wire.SurfaceRow) rows.Text { return r.Name }),
			addRow("that readers are off", readersOff[1], func(r wire.SurfaceRow) rows.Text { return r.Plan }),
			fact("that nothing is read", func(s scene) bool { return glance(s).Sentence == readersOff[2] }),
			noStrip,
		},
		"reading": {
			fact("the waiting line", func(s scene) bool { return glance(s).Sentence == reading[0] && glance(s).Note == reading[1] }),
			noRows, noStrip,
		},
		"consent-first-run": {
			fact("a waiting row for each sign-in, without a number", func(s scene) bool {
				return len(listed(s)) == 3 && !slices.ContainsFunc(listed(s), func(r wire.SurfaceRow) bool { return r.Unit != (rows.Text{}) || len(cells(r)) > 0 })
			}),
			said("the first-run line", wholeCell(t, "consent-first-run")),
			noStrip,
		},
		"consent-later": {gone("claude", "Claude")},
	}
}

// glanceProblems is every way the references fall short: a row without a scene, a scene without a fact its row needs
// that no gap records, and a gap that records nothing or what is there. A row the table marks for the engine must lack at
// least one of its facts instead (table_marks_test.go).
func glanceProblems(table []string, refs []glanceRef, scenes map[string]scene, facts map[string][]glanceFact, marks tableMarks) []string {
	out := []string{}
	add := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }
	seen := map[string]bool{}
	for _, ref := range refs {
		if !slices.Contains(table, ref.ID) || seen[ref.ID] {
			add("%s: not a row of the table, or named twice", ref.ID)
		}
		seen[ref.ID] = true
	}
	for _, id := range table {
		i := slices.IndexFunc(refs, func(r glanceRef) bool { return r.ID == id })
		if i < 0 {
			add("%s: names no scene", id)
			continue
		}
		ref := refs[i]
		if len(ref.Scene) == 0 {
			issue, recorded := ref.Gaps["a scene"]
			switch {
			case !recorded || ref.Scene == nil:
				add("%s: names no scene", id)
			case issue <= 0:
				add("%s: the gap a scene names no issue", id)
			case len(ref.Gaps) != 1 || len(facts[id]) == 0:
				add("%s: a missing scene needs row facts and only the scene gap", id)
			}
			continue
		}
		out = append(out, sceneProblems(id, ref.Scene, scenes, facts[id], ref.Gaps, marks.differs[id])...)
	}
	slices.Sort(out)
	return out
}

// togetherRow is the one row that several scenes show together: each of them holds one of its spoken states.
const togetherRow = "a11y-cell-states"

// Each named scene must show the whole row, except those of togetherRow. Gaps and engine marks apply to each scene
// separately.
func sceneProblems(id string, names sceneNames, scenes map[string]scene, facts []sceneFact, gaps map[string]int, differs bool) []string {
	var out []string
	add := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }
	if len(facts) == 0 {
		add("%s: nobody has said what this row needs", id)
	}
	for name := range gaps {
		if !slices.ContainsFunc(facts, func(f sceneFact) bool { return f.name == name }) {
			add("%s: the gap %q is no fact of this row", id, name)
		}
	}
	shown := []scene{}
	for i, name := range names {
		if slices.Contains(names[:i], name) {
			add("%s: scene %q named twice", id, name)
			continue
		}
		if s, known := scenes[name]; known {
			shown = append(shown, s)
		} else {
			add("%s: no scene %q", id, name)
		}
	}
	// Each view is a set of scenes that has to show the whole row: every scene by itself.
	views := [][]scene{}
	for _, s := range shown {
		views = append(views, []scene{s})
	}
	// The one exception: the scenes of togetherRow show the row together, and each has to supply a part of it.
	if id == togetherRow && len(shown) > 1 {
		for _, s := range shown {
			if !slices.ContainsFunc(facts, func(f sceneFact) bool { return f.holds(s) }) {
				add("%s: scene %s supplies no fact", id, s.Name)
			}
		}
		views = [][]scene{shown}
	}
	for _, view := range views {
		in := []string{}
		for _, s := range view {
			in = append(in, s.Name)
		}
		where := strings.Join(in, ", ")
		met := len(facts) > 0
		for _, f := range facts {
			there := slices.ContainsFunc(view, f.holds)
			met = met && there
			switch issue, recorded := gaps[f.name]; {
			case !there && !recorded:
				add("%s: scene %s lacks %s", id, where, f.name)
			case there && recorded:
				add("%s: scene %s has %s: remove the gap", id, where, f.name)
			case recorded && issue <= 0:
				add("%s: the gap %s names no issue", id, f.name)
			}
		}
		if differs && met {
			add("%s: scene %s holds the row: delete the mark ([differs: engine] in its code_differs)", id, where)
		}
	}
	return out
}

func TestGlanceCountedUsedHeader(t *testing.T) {
	const id = "glance-counted-used"
	refs := readGlanceRefs(t)
	index := slices.IndexFunc(refs, func(ref glanceRef) bool { return ref.ID == id })
	if index < 0 {
		t.Fatalf("no scene reference for %s", id)
	}
	check := func(label rows.Text, scenes sceneNames) error {
		if label.ZH != "已用比例" || label.EN != "% used" {
			return fmt.Errorf("%s: got zh %q and en %q, want 已用比例 and %% used", id, label.ZH, label.EN)
		}
		if !slices.Equal(scenes, sceneNames{"counted_used"}) {
			return fmt.Errorf("%s: got scenes %q, want counted_used", id, scenes)
		}
		return nil
	}
	label, scenes := wholeCell(t, id), refs[index].Scene
	if err := check(label, scenes); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []struct {
		name   string
		label  rows.Text
		scenes sceneNames
	}{
		{"wrong Chinese", text("剩余比例", label.EN), scenes},
		{"wrong English", text(label.ZH, "% left"), scenes},
		{"wrong scene", label, sceneNames{"normal"}},
	} {
		t.Run(bad.name, func(t *testing.T) {
			err := check(bad.label, bad.scenes)
			if err == nil {
				t.Fatal("accepted a mismatched header or scene")
			}
			t.Log(err)
		})
	}
}

func TestEveryGlanceRowNamesASceneThatHoldsIt(t *testing.T) {
	for _, problem := range glanceProblems(glanceRowIDs(t), readGlanceRefs(t), goldenScenes(t), glanceFacts(t), readTableMarks(t, "glance")) {
		t.Error(problem)
	}
}

// The check is only worth what it refuses.
func TestTheGlanceSceneCheckRefuses(t *testing.T) {
	table, facts, scenes := glanceRowIDs(t), glanceFacts(t), goldenScenes(t)
	at := func(refs []glanceRef, id string) *glanceRef {
		return &refs[slices.IndexFunc(refs, func(r glanceRef) bool { return r.ID == id })]
	}
	for name, c := range map[string]struct {
		change func(table []string, refs []glanceRef) ([]string, []glanceRef)
		want   string
	}{
		"a row without a scene": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			return table, slices.DeleteFunc(refs, func(r glanceRef) bool { return r.ID == "current" })
		}, "current: names no scene"},
		"an empty scene list without a gap": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "glance-update-available").Gaps = nil
			return table, refs
		}, "glance-update-available: names no scene"},
		"a scene gap without an issue": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "glance-update-available").Gaps = map[string]int{"a scene": 0}
			return table, refs
		}, "glance-update-available: the gap a scene names no issue"},
		"a scene without the update line": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			ref := at(refs, "glance-update-available")
			ref.Scene, ref.Gaps = sceneNames{"normal"}, nil
			return table, refs
		}, "glance-update-available: scene normal lacks the versioned update line"},
		"a new row": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			return append(table, "new-state"), refs
		},
			"new-state: names no scene"},
		"a scene that does not exist": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "current").Scene = sceneNames{"nowhere"}
			return table, refs
		}, `current: no scene "nowhere"`},
		"a scene without the fact": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "conclusion-run-out").Scene = sceneNames{"calm"}
			return table, refs
		}, `conclusion-run-out: scene calm lacks "!" on the cell`},
		"a missing cause with a retained figure": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "failed-reading-user-must-act").Scene = sceneNames{"failed_kept"}
			return table, refs
		}, "failed-reading-user-must-act: scene failed_kept lacks the \"?\" mark"},
		"a new gap": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "top-key-alerts").Gaps = nil
			return table, refs
		}, "top-key-alerts: scene normal lacks the alerts and their count"},
		"an issue number alone": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "confirmed-reset").Gaps = map[string]int{"": 3050}
			return table, refs
		}, `confirmed-reset: the gap "" is no fact of this row`},
		"a gap for what is there": {func(table []string, refs []glanceRef) ([]string, []glanceRef) {
			at(refs, "announced-reset").Gaps["a mark on the lane"] = 3140
			return table, refs
		}, "announced-reset: scene announced has a mark on the lane: remove the gap"},
	} {
		changedTable, refs := c.change(slices.Clone(table), readGlanceRefs(t))
		if got := glanceProblems(changedTable, refs, scenes, facts, tableMarks{}); !slices.Contains(got, c.want) {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

func TestGlanceChecksEachScene(t *testing.T) {
	var refs []glanceRef
	if err := json.Unmarshal([]byte(`[{"id":"current","scene":["normal","calm"]}]`), &refs); err != nil {
		t.Fatal(err)
	}
	facts := map[string][]glanceFact{"current": currentGlanceFacts(text("{t}后", "in {t}"))}
	fresh := func(name string) scene {
		s := scene{Name: name}
		s.Surfaces.Glance.Rows = []wire.SurfaceRow{{
			Kind: wire.SurfaceRowSubscription,
			Short: &wire.SurfaceCell{
				Emphasis: wire.SurfaceEmphasisValue,
				Detail:   text("2小时后", "in 2h"),
				Bar:      &wire.SurfaceBar{Needle: ptr(0.5)},
			},
			Long: &wire.SurfaceCell{Emphasis: wire.SurfaceEmphasisNone},
		}}
		return s
	}
	scenes := map[string]scene{"normal": fresh("normal"), "calm": fresh("calm")}
	check := func() []string {
		return glanceProblems([]string{"current"}, refs, scenes, facts, tableMarks{})
	}
	if got := check(); len(got) != 0 {
		t.Fatalf("two complete scenes: %v", got)
	}
	// Each scene still supplies a fact the other lacks.
	scenes["normal"].Surfaces.Glance.Rows[0].Short.Emphasis = wire.SurfaceEmphasisNone
	scenes["calm"].Surfaces.Glance.Rows[0].Short.Bar = nil
	got := check()
	want := []string{
		"current: scene calm lacks a bar with its time needle and the time to the reset",
		"current: scene normal lacks a white main number beside a grey one",
	}
	if !slices.Equal(got, want) {
		t.Errorf("split facts: %q, want %q", got, want)
	}
}

// An engine mark does not excuse the loss of a second, unrecorded fact.
func TestMarkedAnnouncementStillRequiresTheLaneMark(t *testing.T) {
	scenes := goldenScenes(t)
	s := scenes["announced"]
	for _, row := range s.Surfaces.Glance.Rows {
		if row.Lane != nil {
			row.Lane.Announced = nil
		}
	}
	got := glanceProblems(glanceRowIDs(t), readGlanceRefs(t), scenes, glanceFacts(t), readTableMarks(t, "glance"))
	if !slices.Contains(got, "announced-reset: scene announced lacks a mark on the lane") {
		t.Fatalf("an engine mark hid the missing lane mark: %v", got)
	}
}

// The proof of #3141: without the fields of #3140 the check names these rows of the Glance, and with them none of them.
func TestTheGlanceRowsThatTheFieldsOf3140Bring(t *testing.T) {
	without := goldenScenes(t)
	for name, s := range without {
		s.Surfaces.Glance.Single, s.Surfaces.Glance.Lanes, s.Surfaces.Glance.LanesRest = nil, nil, nil
		for _, row := range s.Surfaces.Glance.Rows {
			if row.Lane == nil {
				continue
			}
			row.Lane.Announced = nil
			for i := range row.Lane.Bands {
				row.Lane.Bands[i].Time, row.Lane.Bands[i].TimeShort = nil, nil
			}
		}
		without[name] = s
	}
	table, refs, facts := glanceRowIDs(t), readGlanceRefs(t), glanceFacts(t)
	with := glanceProblems(table, refs, goldenScenes(t), facts, tableMarks{})
	missing := []string{}
	for _, problem := range glanceProblems(table, refs, without, facts, tableMarks{}) {
		if !slices.Contains(with, problem) {
			id, _, _ := strings.Cut(problem, ":")
			missing = append(missing, id)
		}
	}
	missing = slices.Compact(missing)
	t.Logf("missing without the fields of #3140: %s", strings.Join(missing, ", "))
	if want := []string{"announced-reset", "lanes-rest", "rows-1", "rows-5-8", "strip"}; !slices.Equal(missing, want) {
		t.Errorf("without the fields: %v, want %v", missing, want)
	}
}
