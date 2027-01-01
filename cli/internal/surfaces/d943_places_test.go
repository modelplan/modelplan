// SPDX-License-Identifier: MIT
package surfaces

import (
	"bytes"
	"cmp"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

var updatePlaces = flag.Bool("update-places", false, "write the reading places the Deck test reads")

const placesPath = "../../../desktop/tests/shared/reading-places.json"

const (
	placeNone     = "none"
	placeNumber   = "number"        // the last valid reading with its "old" mark
	placeQuestion = "question"      // "?"
	placeAsking   = "number_asking" // that number with "?" and the cause
	placeWaiting  = "waiting"       // the first run's sign-in that waits for permission, on the Glance alone
)

// placeCase is one cause for any tool: what the engine's row holds, and what the three forms must show for it.
type placeCase struct {
	Name  string          `json:"name"`
	Class rows.Class      `json:"class"`
	Code  string          `json:"code"`
	Place string          `json:"place"`
	State rows.State      `json:"state"`
	Dock  bool            `json:"dock"`
	Accts json.RawMessage `json:"accounts"`
}

type placeInput struct {
	name, code string
	consent    rows.Consent
	before     bool
	kept       time.Duration // the last reading still runs this long; zero: there is none
	paused     bool          // no read of this tool ever succeeded, and automatic reading has stopped (#3001)
	apiKey     bool          // the read went out with a key, for a tool that also has a sign-in (#4290)
	want       string
}

// placeInputs: every class, with and without a reading that still holds.
func placeInputs() []placeInput {
	out := []placeInput{}
	add := func(want, name string, before bool, kept time.Duration, codes ...string) {
		for _, code := range codes {
			out = append(out, placeInput{name: name + ", " + code, code: code, consent: rows.ConsentAllowed, before: before, kept: kept, want: want})
		}
	}
	mustAct := []string{"http_401", "login_expired", "keychain_denied", "file_unreadable"}
	nothing := []string{"runtime_missing", "closed", "timeout", "network", "http_5xx", "rpc_error", "schema_changed"}
	add(placeQuestion, "read before", true, 0, mustAct...)
	add(placeAsking, "old reading", true, hour, mustAct...)
	add(placeNone, "never read", false, 0, mustAct...)
	add(placeNumber, "old reading", true, hour, nothing...)
	add(placeNone, "read before", true, 0, nothing...)
	add(placeNone, "never read", false, 0, nothing...)
	add(placeNone, "signed out", true, 0, "not_signed_in", "no_key")
	return append(out,
		placeInput{name: "switched off", code: "http_401", consent: rows.ConsentDenied, before: true, want: placeNone},
		placeInput{name: "no permission given yet", code: "http_401", consent: rows.ConsentUnset, before: true, want: placeNone})
}

const placeRef = "00000000000000a1"

// prepaid: the tool has a balance and no quota window (D543), so its last reading is an amount.
func prepaid(tool string) bool {
	return project(sub{tool: tool, balance: ptr(1.0)}).Rows[0].Accounts[0].Kind == rows.AccountKindAPI
}

func placeProjection(tool string, c placeInput) rows.Projection {
	ref := placeRef
	profile := rows.ProfileState{ToolID: tool, ProfileKey: "p", LatestAttempt: rows.AttemptResultFailed, AttemptedAt: in(0), LastFailure: &rows.FailureInput{Code: c.code, At: in(0)}}
	input := rows.Input{Now: now,
		Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true, NeverRead: c.paused}},
		Consents:  []rows.ConsentRecord{{ToolID: tool, State: c.consent}}}
	if c.kept > 0 {
		profile.ObservedAt = in(-2 * hour)
		w := week(40, c.kept)
		w.ObservedAt = profile.ObservedAt
		account := rows.AccountInput{ToolID: tool, ProfileKey: "p", Route: rows.RouteSavedLoginAPI, SubscriptionRef: &ref, Windows: []rows.WindowInput{w}}
		if prepaid(tool) {
			account.Windows, account.Credits = nil, &rows.CreditsInput{Balance: ptr(40.0), Unit: "money", Currency: "USD", ObservedAt: profile.ObservedAt}
		}
		input.Accounts = []rows.AccountInput{account}
	}
	input.Profiles = []rows.ProfileState{profile}
	if c.apiKey {
		input.Sources = []rows.SourceState{{ToolID: tool, Source: tool, APIKey: true}}
	}
	if c.before {
		input.Established = map[string]rows.Established{tool: {SubscriptionRefs: []string{ref}, ReadAt: map[string]time.Time{ref: *in(-6 * 24 * hour)}}}
	}
	return rows.Build(input)
}

func placeOf(t *testing.T, where, form string, list []wire.SurfaceRow, tool string, c placeInput) string {
	t.Helper()
	found := ""
	for i, row := range list {
		if row.RowID != tool {
			continue
		}
		if row.MemberID == "consent:"+tool {
			found = placeWaiting
			continue
		}
		if found != "" {
			t.Errorf("%s: two places", where)
		}
		if i != 0 || row.MemberID != placeRef {
			t.Errorf("%s: not at its place in the saved order: %d %+v", where, i, row)
		}
		switch {
		case row.Mark == wire.SurfaceMarkQuestion && strings.HasSuffix(row.Value.EN, "40") && row.Emphasis == wire.SurfaceEmphasisNone:
			found = placeAsking
			if cause := askingCause(tool, rows.Code(c.code)); form == "Glance" && row.Plan != cause {
				t.Errorf("%s: plan %+v, want the cause %+v", where, row.Plan, cause)
			}
		case row.Mark == wire.SurfaceMarkQuestion:
			found = placeQuestion
		case strings.HasSuffix(row.Value.EN, "40") && row.Emphasis == wire.SurfaceEmphasisNone, prepaid(tool) && strings.Contains(row.Value.EN, "40"):
			found = placeNumber
		default:
			found = fmt.Sprintf("%+v", row)
		}
	}
	return cmp.Or(found, placeNone)
}

// askingCause is the cause that a kept reading behind "?" names: the engine's words for the tool (#3313).
func askingCause(tool string, code rows.Code) rows.Text {
	// A tool that is only read with a key says that the key was rejected (#4290).
	if code == rows.CodeHTTP401 {
		switch tool {
		case "zai":
			return text("GLM 密钥被拒绝", "GLM key rejected")
		case "minimax", "opencodego", "deepseek":
			return text("密钥被拒绝", "Key rejected")
		}
	}
	return rows.Describe(code).Text
}

// D943 (#2990): every tool of the catalogue against every class of cause, on the Glance and the widget. The engine's rows of
// each cause are the same for every tool with quota windows; they are written once for the Deck's half of this test (d943-places.test.mjs).
func TestD943EveryToolFollowsTheClassOfItsCause(t *testing.T) {
	cases := []placeCase{}
	for _, c := range placeInputs() {
		var first *placeCase
		for _, provider := range providerdesc.All().Providers {
			tool := provider.ID
			for _, beside := range []bool{false, true} {
				p := placeProjection(tool, c)
				if beside {
					other := codexOK
					if tool == "codex" {
						other = claudeOK
					}
					o := project(other)
					p.Rows, p.RowsSummary = append(o.Rows, p.Rows...), o.RowsSummary // a tool is allowed, so no first run
				}
				// The saved order names it first. The host's memory of good reads does not know it: the engine's proof is enough.
				s := at(p, now, func(in *Input) { in.Params.Seen, in.Params.Order = &[]string{}, []string{placeRef} })
				for form, list := range map[string][]wire.SurfaceRow{"Glance": s.Glance.Rows, "widget": s.Widget.Rows} {
					want := c.want
					if want == placeAsking && prepaid(tool) {
						want = placeQuestion
					}
					// Nothing is allowed at all: a first run, whose Glance lists the sign-in as waiting (consent-first-run).
					if c.consent == rows.ConsentUnset && !beside && form == "Glance" {
						want = placeWaiting
					}
					where := fmt.Sprintf("%s, %s, beside another %t, %s", tool, c.name, beside, form)
					if got := placeOf(t, where, form, list, tool, c); got != want {
						t.Errorf("%s: %s, want %s", where, got, want)
					}
				}
			}
			row := asSent(placeProjection(tool, c)).Rows[0]
			for i := range row.Accounts {
				row.Accounts[i].Plan, row.Accounts[i].Kind = rows.Plan{ID: "unknown"}, ""
				if last := row.Accounts[i].LastFailure; last != nil {
					// Compare placement across tools. Their words and recovery actions can differ.
					said := rows.Describe(last.Code).Text
					last.Text, last.NextStep, last.Action = &said, nil, ""
				}
			}
			accounts, err := json.Marshal(row.Accounts)
			if err != nil {
				t.Fatal(err)
			}
			got := placeCase{Name: c.name, Class: rows.Describe(rows.Code(c.code)).Class, Code: c.code, Place: c.want, State: row.State, Accts: accounts}
			for _, s := range row.Surfaces {
				got.Dock = got.Dock || s == rows.SurfaceDock
			}
			if prepaid(tool) {
				continue // an amount in place of the window: another shape, checked above
			}
			if first == nil {
				first = &got
			} else if got.State != first.State || got.Dock != first.Dock || !bytes.Equal(got.Accts, first.Accts) {
				t.Errorf("%s, %s: the engine's row differs from the other tools'\n%s\n%s", tool, c.name, got.Accts, first.Accts)
			}
		}
		if first.Code == "no_key" {
			first.Class = rows.ClassNotApplicable // the reader's word for key_missing
		}
		cases = append(cases, *first)
	}
	b, err := json.MarshalIndent(map[string]any{"comment": "D943: what the engine's row holds for each cause, the same for every tool, and the place it has on the widget, the Glance and the Deck. Written by: go test ./internal/surfaces -run TestD943 -args -update-places", "now": now, "ref": placeRef, "cases": cases}, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	b = append(b, '\n')
	if *updatePlaces {
		if err := os.WriteFile(placesPath, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if want, err := os.ReadFile(placesPath); err != nil || !bytes.Equal(b, want) {
		t.Errorf("%s is out of date (%v); run: go test ./internal/surfaces -run TestD943 -args -update-places", placesPath, err)
	}
}

// Antigravity read, its app closed, the reading runs out, the app open again: number, old number, no place and no "?", and
// back at its old position between the other two.
func TestD943AClosedAppLeavesAndComesBackToItsPosition(t *testing.T) {
	closed := gravity
	closed.windows, closed.failed, closed.age = []rows.WindowInput{week(88, hour)}, "runtime_missing", 2*hour
	order := func(in *Input) {
		in.Params.Order = []string{"0000000000000001", "0000000000000002", "0000000000000003"}
	}
	shown := func(p rows.Projection, when time.Time) (glance, widget []string) {
		s := at(p, when, order)
		list := func(rows []wire.SurfaceRow) (out []string) {
			for _, row := range rows {
				if row.Mark == wire.SurfaceMarkQuestion {
					t.Errorf("a \"?\" for %s", row.Name.EN)
				}
				out = append(out, row.RowID)
			}
			return out
		}
		return list(s.Glance.Rows), list(s.Widget.Rows)
	}
	for _, c := range []struct {
		name string
		p    rows.Projection
		when time.Time
		want string
	}{
		{"open", project(codexOK, gravity, claudeOK), now, "[codex antigravity claude]"},
		{"closed, the reading still holds", project(codexOK, closed, claudeOK), now, "[codex antigravity claude]"},
		{"closed, the same rows after the reading ran out", project(codexOK, closed, claudeOK), now.Add(hour), "[codex claude]"},
		{"open again", project(codexOK, gravity, claudeOK), now, "[codex antigravity claude]"},
	} {
		glance, widget := shown(c.p, c.when)
		if fmt.Sprint(glance) != c.want || fmt.Sprint(widget) != c.want {
			t.Errorf("%s: %v, %v, want %s", c.name, glance, widget, c.want)
		}
	}
}
