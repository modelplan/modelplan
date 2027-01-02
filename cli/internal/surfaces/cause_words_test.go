// SPDX-License-Identifier: MIT
package surfaces

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

var updateCauses = flag.Bool("update-causes", false, "write the words of every cause for the Deck and Swift tests")

const causesPath = "../../../desktop/tests/shared/cause-words.json"

// causeWord is one cause for one tool as the app gets it. The hover card draws the reason of a row without a reading and
// lastFailure of one that keeps it, so both are held to the same words.
type causeWord struct {
	Tools    []string    `json:"tools"` // those that say the same
	Code     rows.Code   `json:"code"`
	Class    rows.Class  `json:"class"`
	Action   rows.Action `json:"action"`
	Text     rows.Text   `json:"text"`
	NextStep rows.Text   `json:"nextStep"`
	// The row of a tool that was never read and is paused after this cause (#3001).
	Paused rows.Text `json:"paused"`
}

// #3313: every failure a reader reports, for every tool: one class and one sentence in both languages on the row, on its
// kept account, on the Glance and on the widget. The Deck's half (cause-words.test.mjs) and the hover card's half
// (CauseWordsTests.swift) read the same list.
func TestEveryCauseHasOneClassAndOneSentenceEverywhere(t *testing.T) {
	words := []causeWord{}
	for _, provider := range providerdesc.All().Providers {
		tool := provider.ID
		seen := map[rows.Code]bool{}
		for _, failure := range rows.ReaderFailures() {
			outcome, known := rows.MapSignal(rows.SignalError, failure)
			if !known || seen[outcome.Code] || outcome.Code == rows.CodePolicyPending {
				continue // a policy that is pending stops the read before it starts; it is no failure of one
			}
			seen[outcome.Code] = true
			where := tool + ", " + failure
			kept := placeProjection(tool, placeInput{code: failure, consent: rows.ConsentAllowed, before: true, kept: hour})
			account := kept.Rows[0].Accounts[0]
			last := account.LastFailure
			if last == nil || last.Text == nil || last.NextStep == nil {
				t.Errorf("%s: a kept reading without the words of its failure: %+v", where, last)
				continue
			}
			paused := placeProjection(tool, placeInput{code: failure, consent: rows.ConsentAllowed, paused: true}).Rows[0].Reason
			if last.Code != rows.CodeSavedKeyRefused && last.Code != rows.CodeKeySaveUnconfirmed && last.Code != rows.CodeKeyRemovalUnfinished && (paused.Code != rows.CodeNeverRead || paused.LastCause != last.Code) {
				t.Errorf("%s: the paused row says %+v", where, paused)
			}
			word := causeWord{Code: last.Code, Class: last.Class, Action: last.Action, Text: *last.Text, NextStep: *last.NextStep, Paused: paused.Text}
			same := slices.IndexFunc(words, func(w causeWord) bool {
				return w.Code == word.Code && w.Class == word.Class && w.Action == word.Action && w.Text == word.Text && w.NextStep == word.NextStep && w.Paused == word.Paused
			})
			if same < 0 {
				same, words = len(words), append(words, word)
			}
			words[same].Tools = append(words[same].Tools, tool)
			if word.Class != outcome.Class || word.Text.EN == "" || word.Text.ZH == "" || word.NextStep.EN == "" || word.NextStep.ZH == "" {
				t.Errorf("%s: %+v, want class %s and words in both languages", where, word, outcome.Class)
			}
			bare := placeProjection(tool, placeInput{code: failure, consent: rows.ConsentAllowed, before: true})
			if reason := bare.Rows[0].Reason; reason.Class != word.Class || reason.Text != word.Text {
				t.Errorf("%s: the row says %+v, its account %+v", where, reason, word)
			}
			// The Glance and the widget: "?" exactly when the user must act, and then the sentence itself.
			s := at(bare, now, func(in *Input) { in.Params.Seen, in.Params.Order = &[]string{}, []string{placeRef} })
			for form, list := range map[string][]wire.SurfaceRow{"Glance": s.Glance.Rows, "widget": s.Widget.Rows} {
				i := slices.IndexFunc(list, func(row wire.SurfaceRow) bool { return row.RowID == tool })
				if asks := i >= 0 && list[i].Mark == wire.SurfaceMarkQuestion; asks != (word.Class == rows.ClassUserMustAct) {
					t.Errorf("%s: %s asks the user: %t, class %s", where, form, asks, word.Class)
				} else if asks && form == "Glance" && list[i].Value != word.Text {
					t.Errorf("%s: the Glance says %+v, want %+v", where, list[i].Value, word.Text)
				}
			}
			// One step in both languages: the widget's card says what the account and the row carry, with a kept reading and
			// without one. The hover card draws those two (CauseWordsTests.swift).
			if step := bare.Rows[0].NextStep; step == nil || step.Text != word.NextStep || step.Action != word.Action {
				t.Errorf("%s: the row's step %+v, its account's %+v", where, step, word.NextStep)
			}
			if word.Class == rows.ClassUserMustAct {
				for reading, p := range map[string]rows.Projection{"a kept reading": kept, "no reading": bare} {
					list := at(p, now, func(in *Input) { in.Params.Seen, in.Params.Order = &[]string{}, []string{placeRef} }).Widget.Rows
					i := slices.IndexFunc(list, func(row wire.SurfaceRow) bool { return row.RowID == tool })
					if i < 0 || list[i].Card == nil {
						t.Errorf("%s: no widget card with %s", where, reading)
					} else if list[i].Card.NextStep != word.NextStep {
						t.Errorf("%s: the card with %s says %+v, the engine %+v", where, reading, list[i].Card.NextStep, word.NextStep)
					}
				}
			}
			if word.Class == rows.ClassUserMustAct && (utf8.RuneCountInString(word.Text.EN) > 30 || utf8.RuneCountInString(word.Text.ZH) > 12) {
				t.Errorf("%s: %+v does not fit the cells of a Glance row", where, word.Text)
			}
			if tip := cause(member{row: kept.Rows[0], account: account}); tip != word.Text {
				t.Errorf("%s: the tooltip of a kept reading says %+v, want %+v", where, tip, word.Text)
			}
		}
	}
	b, err := json.MarshalIndent(map[string]any{"comment": "#3313: class, sentence, action and next step of every cause per tool, as the engine sends them; keyRouteCauses: what differs when a tool that also has a sign-in was read with a key (#4290). Written by: go test ./internal/surfaces -run TestEveryCause -args -update-causes", "causes": words, "keyRouteCauses": keyRouteWords(t)}, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	b = append(b, '\n')
	if *updateCauses {
		if err := os.WriteFile(causesPath, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if want, err := os.ReadFile(causesPath); err != nil || !bytes.Equal(b, want) {
		t.Errorf("%s is out of date (%v); run: go test ./internal/surfaces -run TestEveryCause -args -update-causes", causesPath, err)
	}
}

// keyRouteWords: the words that differ from a tool's own when the read went out with a key (#4290).
func keyRouteWords(t *testing.T) []causeWord {
	words := []causeWord{}
	for _, provider := range providerdesc.All().Providers {
		tool := provider.ID
		seen := map[rows.Code]bool{}
		for _, failure := range rows.ReaderFailures() {
			outcome, known := rows.MapSignal(rows.SignalError, failure)
			if !known || seen[outcome.Code] || outcome.Code == rows.CodePolicyPending {
				continue
			}
			seen[outcome.Code] = true
			read := placeInput{code: failure, consent: rows.ConsentAllowed, before: true, kept: hour}
			signIn := placeProjection(tool, read).Rows[0].Accounts[0].LastFailure
			read.apiKey = true
			keyed := placeProjection(tool, read).Rows[0].Accounts[0].LastFailure
			if signIn == nil || keyed == nil || *signIn.Text == *keyed.Text && *signIn.NextStep == *keyed.NextStep {
				continue
			}
			paused := placeProjection(tool, placeInput{code: failure, consent: rows.ConsentAllowed, paused: true, apiKey: true}).Rows[0].Reason
			words = append(words, causeWord{Tools: []string{tool}, Code: keyed.Code, Class: keyed.Class, Action: keyed.Action, Text: *keyed.Text, NextStep: *keyed.NextStep, Paused: paused.Text})
		}
	}
	if len(words) == 0 {
		t.Error("no tool says anything else of a key it was read with")
	}
	return words
}

// A refused GLM key is not a sign-in that ended, which ZCode reports as login_expired.
func TestARefusedGLMKeyIsNotCalledASignIn(t *testing.T) {
	want := rows.Text{EN: "GLM key rejected", ZH: "GLM 密钥被拒绝"}
	for code, own := range map[string]bool{"http_401": true, "login_expired": false} {
		kept := placeProjection("zai", placeInput{code: code, consent: rows.ConsentAllowed, before: true, kept: hour}).Rows[0]
		if last := kept.Accounts[0].LastFailure; last == nil || last.Text == nil || (*last.Text == want) != own {
			t.Errorf("%s: a kept reading says %+v", code, last)
		}
		// The widget's card and its spoken words do not send a refused key to the sign-in either.
		p := placeProjection("zai", placeInput{code: code, consent: rows.ConsentAllowed, before: true, kept: hour})
		tile := at(p, now).Widget.Rows[0]
		if step := tile.Card.NextStep; (tile.Card.Cause == want) != own || strings.HasPrefix(step.EN, "Sign in to") == own ||
			own && step != *kept.Accounts[0].LastFailure.NextStep || tile.Speech.NextStep != step {
			t.Errorf("%s: the card says %+v, %+v", code, tile.Card.Cause, step)
		}
		bare := placeProjection("zai", placeInput{code: code, consent: rows.ConsentAllowed, before: true})
		if got := bare.Rows[0].Reason.Text; (got == want) != own {
			t.Errorf("%s: the row says %+v", code, got)
		}
	}
}

// The Keychain is what the user must allow now; its account's older failure explains nothing any more.
func TestARowThatNeedsTheKeychainSaysSoAfterAnOlderFailure(t *testing.T) {
	kept := placeProjection("claude", placeInput{code: "timeout", consent: rows.ConsentAllowed, before: true, kept: hour})
	row := kept.Rows[0]
	if last := row.Accounts[0].LastFailure; last == nil || last.Text == nil {
		t.Fatalf("no kept failure: %+v", last)
	}
	row.State, row.Reason = rows.StateNeedsKeychain, rows.Reason{Code: rows.CodeKeychainUnset, Text: rows.Describe(rows.CodeKeychainUnset).Text}
	if got := cause(member{row: row, account: row.Accounts[0]}); got != row.Reason.Text || got.EN == "" {
		t.Errorf("says %+v, want %+v", got, row.Reason.Text)
	}
}
