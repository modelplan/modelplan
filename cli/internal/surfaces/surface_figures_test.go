// SPDX-License-Identifier: MIT
package surfaces

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/render"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #4306: one engine reading per case, and the figures every surface prints from it. This test runs the CLI
// printer, the status line, and the Glance and widget builders, and writes the rows and surfaces the app
// server would send for the Deck test (desktop/tests/cockpit/unit/surface-figures.test.mjs) and the native
// test (SurfaceFiguresTests.swift). All three hold their surfaces to the same facts.

var updateFigures = flag.Bool("update-surface-figures", false, "rewrite desktop/tests/shared/surface-figures.generated.json")

const (
	figuresFile   = "../../../desktop/tests/shared/surface-figures.json"
	figuresGolden = "../../../desktop/tests/shared/surface-figures.generated.json"
)

// figures are what one surface printed, or what every surface has to print.
type figures struct {
	State      string `json:"state"` // current | used_up | overage | old | reset_passed
	Left       string `json:"left,omitempty"`
	Used       string `json:"used,omitempty"`
	Money      string `json:"money,omitempty"`
	MoneyShort string `json:"moneyShort,omitempty"` // the widget tile's cut form of the same money
	Missing    string `json:"missing,omitempty"`    // a window kind the reading has no figure for
}

type figureCase struct {
	ID      string        `json:"id"`
	Account quota.Account `json:"account"`
	Expect  figures       `json:"expect"`
	// Differs: a surface that already prints something else, with the issue that repairs it. Go's test
	// runner has no expected-failure mark, so as in issue_4238_codex_binding_test.go it is strict: the
	// surface must print exactly this, and once it is right the test fails until the entry is deleted.
	Differs []struct {
		Surface string `json:"surface"`
		Issue   string `json:"issue"`
		Left    string `json:"left,omitempty"`
		Used    string `json:"used,omitempty"`
		// Money, by language. No surface this test prints differs in it; the Deck test reads it.
		Money map[string]string `json:"money,omitempty"`
	} `json:"differs,omitempty"`
}

// held compares what a surface printed for one basis with the case, honouring its marked difference.
func (c figureCase) held(t *testing.T, surface, field, printed string) {
	t.Helper()
	want := map[string]string{"left": c.Expect.Left, "used": c.Expect.Used}[field]
	for _, d := range c.Differs {
		wrong := map[string]string{"left": d.Left, "used": d.Used}[field]
		if d.Surface != surface || wrong == "" {
			continue
		}
		if printed == want {
			t.Errorf("%s: %s %s now prints %s: %s is repaired, delete its differs entry", c.ID, surface, field, want, d.Issue)
		} else if printed != wrong {
			t.Errorf("%s: %s %s prints %q, the marked difference %s says %q and the case %q", c.ID, surface, field, printed, d.Issue, wrong, want)
		} else {
			t.Logf("expected failure, %s: %s prints %s %s, every other surface %s", d.Issue, surface, printed, field, want)
		}
		return
	}
	if printed != want {
		t.Errorf("%s: %s %s prints %q, want %q", c.ID, surface, field, printed, want)
	}
}

var (
	cliKinds   = map[string]map[string]string{"en": {"five_hour": "5h", "weekly": "week", "monthly": "month"}, "zh": {"five_hour": "5小时", "weekly": "每周", "monthly": "每月"}}
	cliColumns = map[string]*regexp.Regexp{"en": regexp.MustCompile(`(\d+)%\s+left (\d+)%`), "zh": regexp.MustCompile(`(\d+)%\s+剩 (\d+)%`)}
	cliMoney   = regexp.MustCompile(`◇ (\S+)`)
	percentRe  = regexp.MustCompile(`\d+%`)
)

// cliLine is the line of the text command that states one window.
func cliLine(t *testing.T, out, lang, kind string) string {
	t.Helper()
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "  "+cliKinds[lang][kind]+" ") {
			return line
		}
	}
	t.Fatalf("the text command prints no %s line:\n%s", kind, out)
	return ""
}

func checkCLI(t *testing.T, c figureCase, lang, out string) {
	t.Helper()
	word := func(en, zh string) string { return map[string]string{"en": en, "zh": zh}[lang] }
	if c.Expect.Money != "" {
		m := cliMoney.FindStringSubmatch(out)
		if m == nil || m[1] != c.Expect.Money || percentRe.MatchString(out) {
			t.Errorf("%s: the %s text command prints no %s alone:\n%s", c.ID, lang, c.Expect.Money, out)
		}
		return
	}
	var kind string
	for _, w := range c.Account.Windows {
		if w.Kind != c.Expect.Missing {
			kind = w.Kind
		}
	}
	line := cliLine(t, out, lang, kind)
	state := "current"
	switch {
	case strings.Contains(line, word("reset passed; awaiting reading", "已过重置，等待读数")):
		state = "reset_passed"
	case strings.Contains(strings.SplitN(out, "\n", 2)[0], word("old reading", "读数较旧")):
		state = "old"
	case strings.Contains(line, word("full · overage allowed", "已满 · 可超额")):
		state = "overage"
	case regexp.MustCompile(`↻ \S+\s+` + word("exhausted", "用完")).MatchString(line):
		state = "used_up"
	}
	if state != c.Expect.State {
		t.Errorf("%s: the %s text command says %s, want %s: %q", c.ID, lang, state, c.Expect.State, line)
	}
	if state == "reset_passed" {
		if percentRe.MatchString(line) || !strings.Contains(line, "—") {
			t.Errorf("%s: a passed window prints a figure: %q", c.ID, line)
		}
	} else if m := cliColumns[lang].FindStringSubmatch(line); m == nil {
		t.Errorf("%s: no used and left in %q", c.ID, line)
	} else {
		c.held(t, "cli", "used", m[1])
		c.held(t, "cli", "left", m[2])
	}
	if c.Expect.Missing != "" {
		if missing := cliLine(t, out, lang, c.Expect.Missing); percentRe.MatchString(missing) || !strings.Contains(missing, "—") {
			t.Errorf("%s: a window without a figure prints one: %q", c.ID, missing)
		}
	}
}

// checkStatusLine: the status line has room for what is left alone. It marks a used-up window with its
// cross, and an old reading only by leaving out the quota colour.
func checkStatusLine(t *testing.T, c figureCase, lang string, a quota.Account) {
	t.Helper()
	text := map[string]render.Text{"en": render.EN, "zh": render.ZH}[lang]
	plain := render.Style{T: text}.QuotaSegment(&a, "")
	if c.Expect.Left == "" {
		if plain != "" {
			t.Errorf("%s: the %s status line prints %q without a percentage", c.ID, lang, plain)
		}
		return
	}
	left := regexp.MustCompile(map[string]string{"en": `(\d+)% left`, "zh": `剩(\d+)%`}[lang]).FindAllStringSubmatch(plain, -1)
	if len(left) != 1 {
		t.Fatalf("%s: the %s status line has %d figures: %q", c.ID, lang, len(left), plain)
	}
	c.held(t, "statusline", "left", left[0][1])
	if used := strings.Contains(plain, "✕"); used != (c.Expect.State == "used_up") {
		t.Errorf("%s: used-up cross in the %s status line: %v: %q", c.ID, lang, used, plain)
	}
	// The colour code that opens the number, if any.
	colour := render.Style{T: text, Color: true}.QuotaSegment(&a, "")
	coloured := regexp.MustCompile(`\x1b\[[0-9;]+m(剩)?` + left[0][1] + `%`).MatchString(colour)
	if coloured == (c.Expect.State == "old") {
		t.Errorf("%s: the %s status line colours the figure: %v, state %s: %q", c.ID, lang, coloured, c.Expect.State, colour)
	}
}

// drawn is one figure of the Glance or the widget with the words around it.
type drawnFigure struct{ value, unit, detail, emphasis, spoken, sentence rows.Text }

// checkDrawn holds one figure of the Glance or the widget to the case, in the basis the query asked for.
func checkDrawn(t *testing.T, c figureCase, surface, lang string, basis wire.SurfaceBasis, d drawnFigure) {
	t.Helper()
	pick := func(x rows.Text) string {
		if lang == "en" {
			return x.EN
		}
		return x.ZH
	}
	word := func(en, zh string) string { return map[string]string{"en": en, "zh": zh}[lang] }
	value, unit, detail, spoken, sentence := pick(d.value), pick(d.unit), pick(d.detail), pick(d.spoken), pick(d.sentence)
	field := map[wire.SurfaceBasis]string{wire.SurfaceBasisRemaining: "left", wire.SurfaceBasisUsed: "used"}[basis]
	where := fmt.Sprintf("%s: %s %s, %s: value %q unit %q detail %q spoken %q", c.ID, lang, surface, field, value, unit, detail, spoken)

	if c.Expect.Money != "" {
		want := c.Expect.Money
		if surface == "widget" {
			want = c.Expect.MoneyShort
		}
		if value != want || unit != "" || spoken != "" && !strings.Contains(spoken, c.Expect.Money) {
			t.Errorf("%s: want the money %s", where, want)
		}
		return
	}
	state := "current"
	switch {
	case strings.Contains(spoken, word("pay as you go", "超额按量")) || strings.Contains(detail, word("Overage", "超额")):
		state = "overage"
	case strings.Contains(spoken, word("used up", "额度用完")) || value == word("Used", "用完"):
		state = "used_up"
	case value == "—" && strings.Contains(spoken+sentence, word("out of date", "已过期")):
		state = "reset_passed"
	case pick(d.emphasis) == "none":
		state = "old"
	}
	if state != c.Expect.State {
		t.Errorf("%s: says %s, want %s", where, state, c.Expect.State)
	}
	switch {
	case state == "reset_passed":
		if unit != "" || percentRe.MatchString(spoken) {
			t.Errorf("%s: a passed window prints a figure", where)
		}
	case surface == "widget" && (state == "used_up" || state == "overage"):
		// The tile counts down to the reset instead of writing the quota.
		if unit != word("h", "时") {
			t.Errorf("%s: want the time until it is back", where)
		}
	case unit == "%":
		c.held(t, surface, field, value)
		if m := percentRe.FindString(spoken); m != "" && m != value+"%" {
			t.Errorf("%s: spoken differs from the figure", where)
		}
	case surface == "glance" && state == "used_up" && value == word("Used", "用完"):
		// Glance spells out exhaustion in both modes. The word stands for zero left and all used.
		if unit != "" || percentRe.MatchString(spoken) {
			t.Errorf("%s: a used-up window also prints a percentage", where)
		}
		c.held(t, surface, field, map[string]string{"left": "0", "used": "100"}[field])
	default:
		t.Errorf("%s: no figure", where)
	}
}

func checkSurfaces(t *testing.T, c figureCase, basis wire.SurfaceBasis, s wire.Surfaces) {
	t.Helper()
	for _, lang := range []string{"en", "zh"} {
		for name, surface := range map[string]wire.Surface{"glance": s.Glance, "widget": s.Widget} {
			if len(surface.Rows) != 1 || surface.Rows[0].Kind != wire.SurfaceRowSubscription {
				t.Fatalf("%s: %s rows %+v", c.ID, name, surface.Rows)
			}
			r := surface.Rows[0]
			emphasis := rows.Text{EN: string(r.Emphasis), ZH: string(r.Emphasis)}
			checkDrawn(t, c, name, lang, basis, drawnFigure{r.Value, r.Unit, r.Detail, emphasis, r.Spoken, surface.Sentence})
		}
		if c.Expect.Missing != "" {
			card := s.Widget.Rows[0].Card
			if card == nil || len(card.Windows) != 2 || card.Windows[0].RemainingFraction == nil ||
				*card.Windows[0].RemainingFraction != 0.8 || card.MainWindowID != card.Windows[0].WindowID {
				t.Fatalf("%s: the measured week must still lead the card: %+v", c.ID, card)
			}
			line := card.Windows[1]
			if line.WindowID != "session:18000:main:main" || line.Hover == nil || line.Hover.Value != same("--") ||
				line.RemainingFraction != nil || line.Bar != nil || line.Hover.Detail != (rows.Text{}) {
				t.Errorf("%s: a window without a figure must have only a label and a placeholder: %+v", c.ID, line)
			}
		}
		// With one subscription the Glance draws one row per window instead of the row above.
		if single := s.Glance.Single; single != nil {
			if len(single.Windows) != 1 {
				t.Fatalf("%s: the Glance draws %d windows: %+v", c.ID, len(single.Windows), single.Windows)
			}
			w := single.Windows[0]
			emphasis := rows.Text{EN: string(w.Emphasis), ZH: string(w.Emphasis)}
			checkDrawn(t, c, "glance", lang, basis, drawnFigure{w.Value, w.Unit, w.Detail, emphasis, s.Glance.Rows[0].Spoken, s.Glance.Sentence})
		}
	}
}

func TestEverySurfacePrintsTheSameFigures(t *testing.T) {
	b, err := os.ReadFile(figuresFile)
	if err != nil {
		t.Fatal(err)
	}
	var input struct {
		Note  string       `json:"note"`
		Now   time.Time    `json:"now"`
		Cases []figureCase `json:"cases"`
	}
	decoder := json.NewDecoder(bytes.NewReader(b))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		t.Fatal(err)
	}
	type generated struct {
		ID         string                   `json:"id"`
		Projection wire.RowsProjection      `json:"projection"`
		Surfaces   map[string]wire.Surfaces `json:"surfaces"` // by basis
	}
	var out struct {
		Note  string      `json:"note"`
		Cases []generated `json:"cases"`
	}
	out.Note = "Written by cli/internal/surfaces/surface_figures_test.go (-update-surface-figures) from surface-figures.json. Do not edit."

	for _, c := range input.Cases {
		t.Run(c.ID, func(t *testing.T) {
			account := c.Account
			quota.Evaluate(&account, input.Now)
			report := quota.Report{Accounts: []quota.Account{account}}
			for lang, text := range map[string]render.Text{"en": render.EN, "zh": render.ZH} {
				var printed bytes.Buffer
				render.Style{T: text}.Quota(&printed, report)
				checkCLI(t, c, lang, printed.String())
				checkStatusLine(t, c, lang, account)
			}

			tool := rows.CanonicalTool(account.Source)
			in := rows.Input{Now: input.Now, Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
				Consents: []rows.ConsentRecord{{ToolID: tool, State: rows.ConsentAllowed}}}
			quota.AppendReportRows(&in, report, false)
			projection := rows.Build(in)
			g := generated{ID: c.ID, Surfaces: map[string]wire.Surfaces{},
				// The wire form for a client that negotiated every capability, without reset events and forecasts.
				Projection: wire.ProjectWithEvents(projection, nil, false, true, true, true, true, false, true, true, true, true, true, true, true, true, true, true)}
			for _, basis := range []wire.SurfaceBasis{wire.SurfaceBasisRemaining, wire.SurfaceBasisUsed} {
				s := BuildQuery(Input{Projection: projection, Now: input.Now, Zone: time.UTC, Params: wire.SurfacesQueryParams{Basis: basis, GlanceSlots: 4}})
				checkSurfaces(t, c, basis, s)
				s.GlanceExpiries = nil // later pictures of the same figures; no client test reads them
				g.Surfaces[string(basis)] = s
			}
			out.Cases = append(out.Cases, g)
		})
	}

	encoded, err := json.MarshalIndent(out, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	encoded = append(encoded, '\n')
	if *updateFigures {
		if err := os.WriteFile(figuresGolden, encoded, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	on, err := os.ReadFile(figuresGolden)
	if err != nil || !bytes.Equal(on, encoded) {
		t.Fatalf("%s is out of date: run go test ./internal/surfaces -run TestEverySurface -update-surface-figures (%v)", figuresGolden, err)
	}
}
