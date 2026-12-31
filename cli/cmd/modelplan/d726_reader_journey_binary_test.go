// SPDX-License-Identifier: MIT

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

type journeyCase struct {
	Fixture string
	Reader  string
	Scope   string
	// RouteID is empty for a supplementary journey, which is no route.
	RouteID string `json:"-"`
	journeyQuota
	Steps []journeyStep
	journeyRoute
}

// journeyQuota is what a reading must show. A case with one quota window names its number; a case with
// several names every window by its role, so that each number must stand under its own window.
type journeyQuota struct {
	RemainingPercent *float64
	Remaining        map[string]float64
}

func (q journeyQuota) valid() bool {
	inRange := func(percent float64) bool { return percent >= 0 && percent <= 100 }
	if q.RemainingPercent != nil {
		return q.Remaining == nil && inRange(*q.RemainingPercent)
	}
	for _, percent := range q.Remaining {
		if !inRange(percent) {
			return false
		}
	}
	return len(q.Remaining) > 0
}

// sameWindows: a later step may change the numbers, never which windows it has to show.
func (q journeyQuota) sameWindows(other journeyQuota) bool {
	return (q.Remaining == nil) == (other.Remaining == nil) &&
		maps.EqualFunc(q.Remaining, other.Remaining, func(float64, float64) bool { return true })
}

func (q journeyQuota) shownBy(account rows.Account) bool {
	if q.Remaining == nil {
		return slices.ContainsFunc(account.Windows, func(w rows.Window) bool {
			return w.RemainingPercent != nil && *w.RemainingPercent == *q.RemainingPercent
		})
	}
	left := maps.Clone(q.Remaining)
	for _, w := range account.Windows {
		percent, ok := left[string(w.Role)]
		if !ok || w.RemainingPercent == nil || *w.RemainingPercent != percent {
			return false
		}
		delete(left, string(w.Role))
	}
	return len(left) == 0
}

// journeyStep is one later vendor answer. State is a row of the approved Quota page state table.
type journeyStep struct {
	Answer string
	State  string
	journeyQuota
	LastFailure string
	NewSignIn   bool
	// Fallback: this step's answer must hand the read to the route the case otherwise bypasses (#3099).
	Fallback bool
	// Keychain is what the app hands over from this step on, when a sign-in changed the Keychain item.
	Keychain string
	// SettingsReason is how Settings names a subscription that left every surface (D943).
	SettingsReason string
}

// onNoSurface: a cause with nothing to do on a surface, such as signed out (D943): no surface has a row
// or a member of the subscription, and Settings names why.
func (s journeyStep) onNoSurface() bool { return s.State == "failed-no-information-no-action" }

// showsNoNumber: no reading of this route is still valid, so no number is left (#3099: the runtime a
// refused saved sign-in hands over to is another permission, and it does not inherit that sign-in's
// reading, #1725).
func (s journeyStep) showsNoNumber() bool {
	return s.State == "failed-no-valid-reading-must-act" || s.onNoSurface()
}

// namedWithoutNumber is what the engine's row says after such a step. A row that is gone, or gone from
// the surfaces for another reason, does not pass.
func (s journeyStep) namedWithoutNumber(row rows.Row) bool {
	if string(row.Reason.Code) != s.LastFailure {
		return false
	}
	if !s.onNoSurface() {
		return row.State == rows.StateNeedsAction
	}
	return len(row.Accounts) == 0 && !slices.Contains(row.Surfaces, rows.SurfaceDock) &&
		slices.Contains(row.Surfaces, rows.SurfaceSettings) && row.Reason.Text.EN == s.SettingsReason
}

// journeyRow is the reader's row, nil when there is none.
func journeyRow(all []rows.Row, reader string) *rows.Row {
	for i := range all {
		if all[i].ID == reader {
			return &all[i]
		}
	}
	return nil
}

// journeyRoute is how a route differs (#3099). Local: the reading comes from what is already on the
// computer, so a step sends no request. NoAccount: what is read names no account. RefusedFirst: the
// permission was refused before, so only the grant can start the first read. Omitted: the steps the
// route does not have, each with why.
type journeyRoute struct {
	Local        bool
	NoAccount    bool
	RefusedFirst bool
	Omitted      map[string]string
}

func (r journeyRoute) explains() bool {
	for step, reason := range r.Omitted {
		if !slices.Contains([]string{"keychain", "failure", "recovery", "change-of-sign-in"}, step) || strings.TrimSpace(reason) == "" {
			return false
		}
	}
	return true
}

// journeyStepProblems is what a route's cases together neither show nor leave out with a reason, and what a case
// both leaves out and shows (#3057). Keychain: the case hands over a Keychain value. Failure: a step names a cause.
// Recovery: a current reading follows it. Change of sign-in: a step answers for another sign-in or account.
func journeyStepProblems(cases []journeyCase) []string {
	steps := []string{"keychain", "failure", "recovery", "change-of-sign-in"}
	shown, omitted := map[string]bool{}, map[string]bool{}
	var problems []string
	for _, c := range cases {
		has, failed := map[string]bool{"keychain": journeyCredentials[c.Fixture] != ""}, false
		for _, s := range c.Steps {
			switch {
			case s.LastFailure != "":
				has["failure"], failed = true, true
			case failed:
				has["recovery"] = true
			}
			if s.NewSignIn || strings.HasPrefix(s.Answer, "other-") {
				has["change-of-sign-in"] = true
			}
		}
		for _, step := range steps {
			_, left := c.Omitted[step]
			if left && has[step] {
				problems = append(problems, c.Fixture+" leaves out and shows "+step)
			}
			shown[step], omitted[step] = shown[step] || has[step], omitted[step] || left
		}
	}
	for _, step := range steps {
		if !shown[step] && !omitted[step] {
			problems = append(problems, "neither shows nor leaves out "+step)
		}
	}
	return problems
}

func TestIssue3057EveryRouteShowsEachStepOrSaysWhyNot(t *testing.T) {
	routes := map[string][]journeyCase{}
	for _, c := range readerJourneyCases(t) {
		if c.RouteID != "" {
			routes[c.RouteID] = append(routes[c.RouteID], c)
		}
	}
	for id, cases := range routes {
		if problems := journeyStepProblems(cases); len(problems) > 0 {
			t.Errorf("%s: %s", id, strings.Join(problems, "; "))
		}
	}

	// Invented cases: what the check has to name.
	failure := journeyStep{Answer: "unreachable", LastFailure: "network"}
	recovered, other := journeyStep{Answer: "recovered"}, journeyStep{Answer: "other-sign-in", NewSignIn: true}
	with := func(omitted []string, steps ...journeyStep) []journeyCase {
		c := journeyCase{Fixture: "invented", Steps: steps, journeyRoute: journeyRoute{Omitted: map[string]string{}}}
		for _, step := range omitted {
			c.Omitted[step] = "invented reason"
		}
		return []journeyCase{c}
	}
	for _, tc := range []struct {
		name  string
		cases []journeyCase
		want  []string
	}{
		{"all shown or left out", with([]string{"keychain"}, failure, recovered, other), nil},
		{"two steps silently absent", with(nil, failure, recovered),
			[]string{"neither shows nor leaves out keychain", "neither shows nor leaves out change-of-sign-in"}},
		{"a failure that never recovers", with([]string{"keychain", "change-of-sign-in"}, recovered, failure),
			[]string{"neither shows nor leaves out recovery"}},
		{"a step left out and simulated", with([]string{"keychain", "change-of-sign-in"}, failure, recovered, other),
			[]string{"invented leaves out and shows change-of-sign-in"}},
	} {
		if got := journeyStepProblems(tc.cases); !slices.Equal(got, tc.want) {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

// journeyLines counts what a fixture recorded in one of its logs; none written yet is none.
func journeyLines(t *testing.T, home, name string) int {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(home, name))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return bytes.Count(data, []byte("\n"))
}

// journeyCredentials: what the app would hand over for a route that needs the Keychain.
var journeyCredentials = map[string]string{
	"claude-keychain": "synthetic-d726-claude",
	"zcode-signin":    "bW9kZWxwbGFuLWpvdXJuZXktc3ludGhldGljLWtleTE",
}

// journeyStatusline is what Claude Code holds when it renders its status line: the signed-in account
// and the share of the week that is used. The local route has no vendor answer, so its step names one of
// these; the native journey uses the same values.
var journeyStatusline = map[string]struct {
	account string
	used    int
}{
	"":              {account: "journey-account", used: 45},
	"other-sign-in": {account: "journey-account-b", used: 20},
}

// captureJourneyStatusline runs one render of the status line, as Claude Code does after a response.
func captureJourneyStatusline(t *testing.T, binary, home, answer string) {
	t.Helper()
	line, ok := journeyStatusline[answer]
	if !ok {
		t.Fatalf("unknown status-line step %q", answer)
	}
	config := publicationJSON(t, map[string]any{"oauthAccount": map[string]any{"accountUuid": line.account, "organizationUuid": "journey-org"}})
	if err := os.WriteFile(filepath.Join(home, ".claude.json"), config, 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(binary, "statusline", "--offline", "--record-only")
	cmd.Stdin = strings.NewReader(string(publicationJSON(t, map[string]any{
		"session_id": "test-d726-statusline-" + line.account, "rate_limits": map[string]any{
			"seven_day": map[string]any{"used_percentage": line.used, "resets_at": time.Now().Add(time.Hour).Unix()},
		},
	})))
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("statusline capture failed: %v %s", err, output)
	}
}

// journeyTableStates reads the ids of the approved state table (#3016), so a step cannot name a state
// that the table no longer has.
func journeyTableStates(t *testing.T) map[string]bool {
	t.Helper()
	data, err := os.ReadFile("../../../desktop/tests/shared/states/quota.json")
	if err != nil {
		t.Fatal(err)
	}
	var table []struct{ ID string }
	if err := json.Unmarshal(data, &table); err != nil {
		t.Fatal(err)
	}
	ids := make(map[string]bool)
	for _, row := range table {
		ids[row.ID] = true
	}
	return ids
}

func readerJourneyCases(t *testing.T) []journeyCase {
	t.Helper()
	var registry struct {
		Routes []struct {
			ID, Reader, Scope string
			Journey           struct {
				Cases  []journeyCase
				Reason string
				// GoCases run here only: the native journey leaves them out, and Reason names the issue that adds them back.
				GoCases []journeyCase
			}
		}
		SupplementaryJourneys []journeyCase
	}
	data, err := os.ReadFile("../../internal/quota/routes.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &registry); err != nil {
		t.Fatal(err)
	}
	if len(registry.Routes) == 0 {
		t.Fatal("empty route registry")
	}
	var cases []journeyCase
	for _, route := range registry.Routes {
		hasCases := len(route.Journey.Cases) > 0
		hasReason := strings.TrimSpace(route.Journey.Reason) != ""
		if hasCases == hasReason {
			t.Fatalf("%s must declare journey cases or a missing-coverage reason", route.ID)
		}
		if len(route.Journey.GoCases) > 0 && !strings.Contains(route.Journey.Reason, "#") {
			t.Fatalf("%s: a case left out of the native journey names the issue that adds it back", route.ID)
		}
		for _, fixture := range slices.Concat(route.Journey.Cases, route.Journey.GoCases) {
			fixture.Reader, fixture.Scope, fixture.RouteID = route.Reader, route.Scope, route.ID
			cases = append(cases, fixture)
		}
	}
	if len(cases) == 0 {
		t.Fatal("no registered routes have journeys")
	}
	cases = append(cases, registry.SupplementaryJourneys...)
	seen, states := make(map[string]bool), journeyTableStates(t)
	for _, fixture := range cases {
		for _, step := range fixture.Steps {
			if step.Keychain != "" && journeyCredentials[fixture.Fixture] == "" {
				t.Fatalf("%s: only a Keychain route hands over another value: %+v", fixture.Fixture, step)
			}
			numbered := step.valid() && step.sameWindows(fixture.journeyQuota)
			if step.showsNoNumber() {
				numbered = step.RemainingPercent == nil && step.Remaining == nil
			}
			if step.Answer == "" || !numbered || !states[step.State] || (step.LastFailure == "") != (step.State == "current-one") ||
				(step.SettingsReason != "") != step.onNoSurface() {
				t.Fatalf("%s: invalid journey step: %+v", fixture.Fixture, step)
			}
		}
		if fixture.Fixture == "" || fixture.Reader == "" || fixture.Scope == "" ||
			!fixture.valid() || !fixture.explains() || seen[fixture.Fixture] {
			t.Fatalf("invalid or duplicate journey fixture: %+v", fixture)
		}
		seen[fixture.Fixture] = true
	}
	return cases
}

func (tc journeyCase) firstReading(account rows.Account) bool {
	// A view can pick up a successful read newer than its clock. Wait for the time
	// that the next step must preserve if its refresh fails.
	if account.ValueState != rows.ValueStateCurrent || account.ObservedAt == nil {
		return false
	}
	// Only a window with its reset counts.
	account.Windows = slices.DeleteFunc(slices.Clone(account.Windows), func(w rows.Window) bool { return w.ResetsAt == nil })
	return tc.shownBy(account)
}

func TestD726_FirstReadingWaitsForObservation(t *testing.T) {
	// A view starts before the refresh but reads the cache after the successful write.
	// The next view reads the same quota with a clock that has caught up.
	observed := time.Date(2026, 12, 26, 3, 9, 0, 0, time.UTC)
	reset := observed.Add(6 * time.Hour)
	remaining := 65.0
	tc := journeyCase{Reader: "antigravity", journeyQuota: journeyQuota{RemainingPercent: &remaining}}
	report := quota.Report{Accounts: []quota.Account{{
		Source: "native:" + tc.Reader, Via: "native", ObservedAt: observed,
		Windows: []quota.Window{{Kind: "weekly", RemainingPercent: &remaining, ResetsAt: &reset, ObservedAt: observed}},
	}}}
	project := func(now time.Time) rows.Account {
		in := rows.Input{Now: now,
			Catalogue: []rows.CatalogueEntry{{ToolID: tc.Reader, Detected: true, ReaderExists: true}},
			Consents:  []rows.ConsentRecord{{ToolID: tc.Reader, State: rows.ConsentAllowed}},
		}
		quota.AppendReportRows(&in, report, false)
		account := journeyReading(t, rows.Build(in).Rows, tc.Reader)
		if account == nil || !tc.shownBy(*account) || account.Windows[0].ResetsAt == nil {
			t.Fatalf("expected the quota and reset in both views: %+v", account)
		}
		return *account
	}
	early := project(observed.Add(-time.Millisecond))
	if early.ValueState != rows.ValueStateRetained || early.ObservedAt != nil || early.LastFailure != nil {
		t.Fatalf("expected a retained reading without a time or failure: %+v", early)
	}
	if tc.firstReading(early) {
		t.Fatal("accepted the retained quota as the first reading before its observation time")
	}
	if current := project(observed); !tc.firstReading(current) {
		t.Fatalf("rejected the current reading: %+v", current)
	}
}

func TestD726_ReaderRefreshLeavesPublishedFactsUnchanged(t *testing.T) {
	journeyCases := readerJourneyCases(t)
	if testing.Short() {
		t.Skip("requires building the fixture-enabled app server")
	}
	binary := filepath.Join(t.TempDir(), "modelplan")
	if output, err := exec.Command("go", "build", "-buildvcs=false", "-tags", "modelplan_reader_journey", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build journey app server: %v\n%s", err, output)
	}
	for _, tc := range journeyCases {
		t.Run(tc.Fixture, func(t *testing.T) {
			testenv.IsolateHome(t)
			home := os.Getenv("HOME")
			if home == "" {
				t.Fatal("isolated home missing")
			}
			t.Setenv("MODELPLAN_TEST_READER_JOURNEY", tc.Fixture)
			t.Setenv("MODELPLAN_BASE", "http://127.0.0.1:1")
			t.Setenv("MODELPLAN_AIHOT_BASE", "http://127.0.0.1:1")
			t.Setenv("MODELPLAN_READERS", "automatic")
			t.Setenv(consent.VerifyReadersEnv, tc.Reader)
			t.Setenv("PATH", strings.Join([]string{home, "/usr/bin", "/bin"}, string(os.PathListSeparator)))
			cache := filepath.Join(home, "cache")
			t.Setenv("MODELPLAN_CACHE", cache)
			for _, key := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR",
				"CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
				t.Setenv(key, "")
			}
			st := &store.Store{Dir: cache}
			if tc.Fixture == "minimax-api-key" {
				// The native journey starts without a publication: the fixture app server must find the tool there too.
				var report detect.Report
				output, err := exec.Command(binary, "detect", "--json").Output()
				if err != nil || json.Unmarshal(output, &report) != nil || !slices.ContainsFunc(report.Tools, func(tool detect.Tool) bool {
					return tool.ProviderID == tc.Reader && tool.Detected
				}) {
					t.Fatalf("a fresh home does not detect the installed tool: %v: %s", err, output)
				}
			}
			saveFixture(t, st, newPublicationFixture(t, func(envelope map[string]json.RawMessage) {
				journeyPublication(envelope)
				if tc.Fixture == "minimax-api-key" {
					// Include the installed tool in the synthetic detector catalogue.
					var data map[string]json.RawMessage
					if err := json.Unmarshal(envelope["data"], &data); err != nil {
						t.Fatal(err)
					}
					for field, value := range testenv.JourneyDetectors(tc.Reader) {
						data[field] = value
					}
					envelope["data"] = publicationJSON(t, data)
				}
			}), store.State{CheckedAt: time.Now(), Base: "http://127.0.0.1:1"})
			if _, _, err := publication.Load(st); err != nil {
				t.Fatalf("fixture publication: %v", err)
			}
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}

			// The provider file is readable by default. Hold startup reads so the grant
			// and the requested refresh cannot race an earlier observation (#3033).
			var signals []wire.SystemSignal
			if tc.Fixture == "zcode-provider-file-key" {
				signals = []wire.SystemSignal{{Kind: wire.SignalNetworkLost}}
			}
			p := startQueryBinarySignals(t, 30*time.Second, binary, testenv.AppCapabilities(t), signals)
			publication := func() wire.PublicationResult {
				t.Helper()
				var result wire.Envelope[wire.PublicationResult]
				reply := p.call("publication/get", map[string]any{})
				if err := json.Unmarshal(reply["result"], &result); err != nil || len(result.Data.Models) == 0 {
					t.Fatalf("publication unavailable: %s", reply)
				}
				return result.Data
			}
			before := publication()
			modelsJSON := publicationJSON(t, before.Models)
			if len(before.SpeedTiers) == 0 || len(before.Resets) == 0 || before.Multipliers == nil || len(*before.Multipliers) == 0 ||
				!bytes.Contains(modelsJSON, []byte(`"ability":50`)) || !bytes.Contains(modelsJSON, []byte(`"recommended":"medium"`)) ||
				!bytes.Contains(modelsJSON, []byte(`"asOf":"2026-12-01"`)) {
				t.Fatalf("fixture lacks the published facts under test: %+v", before)
			}

			var facts wire.Envelope[wire.ConsentFacts]
			if err := json.Unmarshal(p.call("consent/get", map[string]any{})["result"], &facts); err != nil {
				t.Fatal(err)
			}
			grant := wire.ConsentGrantParams{RequestID: "d726-journey-grant",
				ExpectStoreEpoch: facts.StoreEpoch, ExpectGeneration: facts.ConsentGeneration, TextVersion: consent.TextVersion,
				Allow: []string{tc.Scope}, Deny: []string{}}
			if tc.Fixture == "claude-statusline" {
				grant.Deny = []string{consent.ScopeClaudeAccountUsageSavedLogin}
			}
			// First run grants both account scopes. The key wins only when present.
			if tc.Fixture == "kimi-saved-login" || tc.Fixture == "kimi-api-key" {
				grant.Allow = []string{consent.ScopeKimiLocalHistory, consent.ScopeKimiAccountUsageSavedLogin, consent.ScopeKimiAccountUsageAPIKey}
			}
			if tc.Fixture == "claude-file" || tc.RefusedFirst {
				denied := false
				for _, scope := range facts.Data.Scopes {
					if scope.Scope == tc.Scope && scope.State == "denied" {
						denied = true
					}
				}
				if !denied {
					t.Fatalf("%s must begin with %s refused", tc.Fixture, tc.Scope)
				}
			}
			view := subscribeJourneyRows(t, p)
			credential, needsKeychain := journeyCredentials[tc.Fixture]
			if needsKeychain {
				grant.Keychain = map[string]wire.KeychainChoice{tc.Scope: wire.KeychainAllow}
			}
			var receipt wire.Envelope[wire.ConsentReceipt]
			if len(signals) != 0 && journeyLines(t, home, "journey-requests.log") != 0 {
				t.Fatal("the provider was asked before the grant")
			}
			reply := p.call("consent/grant", grant)
			if err := json.Unmarshal(reply["result"], &receipt); err != nil || !receipt.Data.Committed ||
				receipt.ConsentGeneration <= facts.ConsentGeneration {
				t.Fatalf("grant did not commit a new consent generation: %s", reply)
			}
			if tc.Fixture == "zai-claude-code-settings-key" {
				// The scope grant selects the environment key. Choosing settings takes an
				// explicit profile selection, which the app server reads on restart.
				p.stop(t)
				cmd := exec.Command(binary, "connect", tc.Reader, "--profile", "claude-code")
				cmd.Stdin = strings.NewReader("y\n")
				if output, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("select settings profile: %v: %s", err, output)
				}
				p = startQueryBinaryCaps(t, binary, testenv.AppCapabilities(t))
				view = subscribeJourneyRows(t, p)
			}
			if tc.Fixture == "claude-statusline" {
				captureJourneyStatusline(t, binary, home, "")
			}
			credentials := journeyCredentialReplies{value: credential}
			if tc.Fixture == "zcode-signin" {
				// The grant asks the app for the Keychain value and reads with the answer. The refresh below
				// is sent while that question is open, as when the user takes a moment to answer (#3068).
				for deadline := time.Now().Add(5 * time.Second); len(credentialRequestsIn(p)) == 0; time.Sleep(5 * time.Millisecond) {
					if time.Now().After(deadline) {
						t.Fatal("the grant did not ask for the Keychain value")
					}
					view.rows(t)
				}
			}
			var refresh any = "automatic"
			if tc.Fixture == "kimi-api-key" {
				// Start with the key already allowed. Only the engine may ask for this reading.
				p.stop(t)
				p = startQueryBinaryCaps(t, binary, testenv.AppCapabilities(t))
				view = subscribeJourneyRows(t, p)
			} else {
				refresh = p.call("refresh/request", wire.RefreshRequestParams{Scopes: []string{tc.Scope}})
			}
			if tc.Fixture == "zcode-signin" {
				requireOpenQuestionIsNoFailure(t, p, view, tc.Reader)
			}
			var lastRows []rows.Row
			deadline := time.Now().Add(8 * time.Second)
			found := false
			for !found && time.Now().Before(deadline) {
				lastRows = view.rows(t)
				credentials.answer(t, p)
				for _, row := range lastRows {
					if row.ID != tc.Reader {
						continue
					}
					for _, account := range row.Accounts {
						if tc.firstReading(account) {
							found = true
						}
					}
				}
				if !found {
					time.Sleep(25 * time.Millisecond)
				}
			}
			if !found {
				t.Fatalf("%s: no current reading with an observation time, quota and reset. Request: %s. Rows: %+v", tc.Fixture, refresh, lastRows)
			}
			// The native journey uses this same log to detect requests after revocation.
			if !tc.Local {
				data, err := os.ReadFile(filepath.Join(home, "journey-requests.log"))
				if err != nil || bytes.Count(data, []byte("request\n")) == 0 {
					t.Fatalf("%s: fixture request counter did not record the granted read: %v", tc.Fixture, err)
				}
			}
			if journeyLines(t, home, "journey-fallback.log") != 0 {
				t.Fatalf("%s: the first reading asked the route it has to bypass", tc.Fixture)
			}
			if needsKeychain && len(credentials.answered) == 0 {
				t.Fatal("Keychain journey produced quota without a credential request")
			}
			if after := publication(); !reflect.DeepEqual(before, after) {
				t.Fatal("local refresh changed the published ability, recommendation, tiers, resets, peaks or price")
			}
			saveJourneyReply(t, p, tc, "", 0)
			p.stop(t)
			var others []string
			for _, row := range lastRows {
				if row.ID != tc.Reader {
					others = append(others, row.ID)
				}
			}
			previous := journeyReading(t, lastRows, tc.Reader)
			if len(tc.Steps) > 0 && previous == nil {
				t.Fatal("no first reading to continue from")
			}
			for i, step := range tc.Steps {
				if step.Keychain != "" {
					credential = step.Keychain
				}
				if !t.Run(step.Answer, func(t *testing.T) {
					previous = replayJourneyStep(t, binary, home, tc, credential, step, *previous, others, i+1)
				}) {
					return // a later step builds on this one
				}
			}
		})
	}
}

// journeyView holds the rows as the app does: one subscription before anything starts a read, then every
// rows/changed. A request for rows sent while the reader saves a read waits one second for the publication
// lock and is then answered busy (#3227). The server sends its own notification again after that.
type journeyView struct {
	p        *queryBinary
	snapshot wire.RowsSnapshot
	seen     int
	schema   *testenv.RowsSchema
}

// requireReadable fails on a rows message that the app would refuse (#3351). Go's decoder reads a null list as an empty
// one, so the frame itself is read against the wire schema.
func (v *journeyView) requireReadable(t *testing.T, envelope json.RawMessage) {
	t.Helper()
	if null := v.schema.NullLists(t, envelope); len(null) > 0 {
		t.Fatalf("the app refuses this rows message and holds no row: null where the schema declares a list, %v", null)
	}
}

func subscribeJourneyRows(t *testing.T, p *queryBinary) *journeyView {
	t.Helper()
	var result wire.Envelope[wire.RowsSnapshot]
	reply := p.call("rows/subscribe", map[string]any{})
	if err := json.Unmarshal(reply["result"], &result); err != nil {
		t.Fatalf("rows unavailable: %s", reply)
	}
	v := &journeyView{p: p, snapshot: result.Data, schema: testenv.ReadRowsSchema(t)}
	v.requireReadable(t, reply["result"])
	return v
}

// rows takes in what the server has sent, without sending a request, and returns the newest rows. The
// frames stay in p.notifications, where the credential requests are read.
func (v *journeyView) rows(t *testing.T) []rows.Row {
	t.Helper()
	for drained := false; !drained; {
		select {
		case raw, ok := <-v.p.frames:
			if !ok {
				t.Fatal("app-server stdout closed")
			}
			v.p.notifications = append(v.p.notifications, raw)
		default:
			drained = true
		}
	}
	for ; v.seen < len(v.p.notifications); v.seen++ {
		var message struct {
			Method string
			Params json.RawMessage
		}
		if err := json.Unmarshal(v.p.notifications[v.seen], &message); err != nil {
			t.Fatalf("invalid server frame: %v", err)
		}
		if message.Method != "rows/changed" {
			continue
		}
		var update wire.Envelope[wire.RowsSnapshot]
		if err := json.Unmarshal(message.Params, &update); err != nil {
			t.Fatalf("rows unavailable: %s", message.Params)
		}
		v.requireReadable(t, message.Params)
		if update.Data.Sequence > v.snapshot.Sequence {
			v.snapshot = update.Data
		}
	}
	return v.snapshot.Projection.Rows
}

// requireOpenQuestionIsNoFailure leaves the grant's Keychain question open for a moment: the refresh must
// neither ask a second time nor show a failure for access the user is just giving.
func requireOpenQuestionIsNoFailure(t *testing.T, p *queryBinary, view *journeyView, reader string) {
	t.Helper()
	for until := time.Now().Add(700 * time.Millisecond); time.Now().Before(until); time.Sleep(25 * time.Millisecond) {
		if row := journeyRow(view.rows(t), reader); row != nil && row.Reason.Code == "keychain_unavailable" {
			t.Errorf("the open Keychain question is shown as a failure: %+v", *row)
			return // the reading after the answer is checked too
		}
	}
	if asked := len(credentialRequestsIn(p)); asked != 1 {
		t.Fatalf("%d Keychain questions while the first is open", asked)
	}
}

// journeyCredentialReplies answers each app credential request once, as the app's Keychain read would.
type journeyCredentialReplies struct {
	value    string
	answered map[string]bool
}

func (c *journeyCredentialReplies) answer(t *testing.T, p *queryBinary) {
	t.Helper()
	for _, request := range credentialRequestsIn(p) {
		if c.value == "" || c.answered[request.OperationID] {
			continue
		}
		if c.answered == nil {
			c.answered = map[string]bool{}
		}
		c.answered[request.OperationID] = true
		value, expires := c.value, time.Now().Add(time.Hour)
		if reply := p.call("credentials/result", wire.CredentialResult{OperationID: request.OperationID,
			Outcome: wire.OutcomeOK, AccessToken: &value, ExpiresAt: &expires}); reply["error"] != nil {
			t.Fatalf("synthetic credential result rejected: %s", reply["error"])
		}
	}
}

// journeyReading is the reader's account that shows quota windows, nil when it shows none.
func journeyReading(t *testing.T, all []rows.Row, reader string) *rows.Account {
	t.Helper()
	var found *rows.Account
	for _, row := range all {
		if row.ID != reader {
			continue
		}
		for i := range row.Accounts {
			if len(row.Accounts[i].Windows) == 0 {
				continue
			}
			if found != nil {
				t.Fatalf("%s shows two accounts with quota: %+v", reader, row.Accounts)
			}
			found = &row.Accounts[i]
		}
	}
	return found
}

// replayJourneyStep opens the app server again after the reader's own waiting time, with the grant and
// the readings of the step before, and waits for what the vendor's next answer must lead to.
func replayJourneyStep(t *testing.T, binary, home string, tc journeyCase, credential string, step journeyStep, previous rows.Account,
	others []string, number int) *rows.Account {
	t.Helper()
	if err := os.WriteFile(filepath.Join(home, "journey-next"), []byte(step.Answer), 0600); err != nil {
		t.Fatal(err)
	}
	// The local status-line step is a new render, and the app server reads what it saved.
	if tc.Fixture == "claude-statusline" {
		captureJourneyStatusline(t, binary, home, step.Answer)
	}
	requests := func() int { return journeyLines(t, home, "journey-requests.log") }
	fallbacks := func() int { return journeyLines(t, home, "journey-fallback.log") }
	before, fallbacksBefore := requests(), fallbacks()
	// Only the user's request may read here. An engine read that started first would withhold this first
	// failure (D202), and the request would then wait out the reader's floor, so no cause would ever show.
	// A lost network holds the engine's own account reads and no requested one.
	p := startQueryBinarySignals(t, 30*time.Second, binary, testenv.AppCapabilities(t),
		[]wire.SystemSignal{{Kind: wire.SignalNetworkLost}})
	view := subscribeJourneyRows(t, p)
	refresh := p.call("refresh/request", wire.RefreshRequestParams{Scopes: []string{tc.Scope}})
	credentials := journeyCredentialReplies{value: credential}
	kept := step.LastFailure != ""
	var problem string
	for deadline := time.Now().Add(8 * time.Second); time.Now().Before(deadline); time.Sleep(25 * time.Millisecond) {
		all := view.rows(t)
		credentials.answer(t, p)
		account := journeyReading(t, all, tc.Reader)
		if step.showsNoNumber() {
			row := journeyRow(all, tc.Reader)
			gone := slices.DeleteFunc(slices.Clone(others), func(id string) bool { return journeyRow(all, id) != nil })
			if account == nil && row != nil && step.namedWithoutNumber(*row) && len(others) > 0 && len(gone) == 0 &&
				requests() > before && (fallbacks() > fallbacksBefore) == step.Fallback {
				saveJourneyReply(t, p, tc, step.Answer, number)
				p.stop(t)
				return &previous // the next step still continues from the last reading
			}
			problem = fmt.Sprintf("the row must name the cause and keep no number: %+v; rows of other tools: %v, gone: %v", row, others, gone)
			continue
		}
		if account == nil {
			problem = "no quota shown"
			continue
		}
		sameSignIn := account.SubscriptionRef != nil && previous.SubscriptionRef != nil && *account.SubscriptionRef == *previous.SubscriptionRef
		if step.NewSignIn && !sameSignIn && !step.shownBy(*account) && len(account.Windows) > 0 {
			t.Fatalf("the new sign-in shows a number that is not its own: %+v", *account)
		}
		failure := ""
		if account.LastFailure != nil {
			failure = string(account.LastFailure.Code)
		}
		switch {
		case !step.shownBy(*account):
			problem = "wrong number"
		case failure != step.LastFailure:
			problem = "wrong cause " + failure
		case kept && (account.ValueState != rows.ValueStateRetained || account.ObservedAt == nil || previous.ObservedAt == nil ||
			!account.ObservedAt.Equal(previous.ObservedAt.Add(-testenv.JourneyPause))):
			problem = "a kept reading must say that it is old and when it was read"
		case !kept && account.ValueState != rows.ValueStateCurrent:
			problem = "the new reading is not current"
		case !tc.NoAccount && sameSignIn == step.NewSignIn:
			problem = "wrong sign-in"
		case tc.NoAccount && account.SubscriptionRef != nil:
			problem = "a reading of this route must name no account"
		case !tc.Local && requests() == before:
			problem = "the reader sent no request"
		case tc.Local && requests() != before:
			problem = "the local route sent a request"
		case (fallbacks() > fallbacksBefore) != step.Fallback:
			problem = "the bypassed route was asked, or a hand-off to it did not happen"
		case len(credentials.answered) == 0 && credentials.value != "":
			problem = "no credential request"
		default:
			saveJourneyReply(t, p, tc, step.Answer, number)
			p.stop(t)
			return account
		}
	}
	t.Fatalf("%s (%s): %s. Request: %s. Account: %+v", step.Answer, step.State, problem, refresh, previous)
	return nil
}

// saveJourneyReply keeps what the Deck draws after this reading, for the browser check of the same journeys
// (desktop/tests/cockpit/browser/te-audit-fast.spec.mjs, #3422). It names the reading by its place in the case; the
// expected figures stay in the registry. Without the directory nothing is asked and nothing is written.
func saveJourneyReply(t *testing.T, p *queryBinary, tc journeyCase, answer string, number int) {
	t.Helper()
	directory := os.Getenv("MODELPLAN_READER_JOURNEY_REPLIES")
	if directory == "" {
		return
	}
	var result struct{ Data json.RawMessage }
	// A publication or a consent record saved meanwhile refuses the query; the app then asks again.
	for deadline := time.Now().Add(8 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		reply := p.call("cockpit/query", map[string]any{})
		if err := json.Unmarshal(reply["result"], &result); err == nil && len(result.Data) > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no cockpit reply: %s", reply)
		}
	}
	saved := publicationJSON(t, map[string]any{"fixture": tc.Fixture, "answer": answer, "data": result.Data})
	if err := os.WriteFile(filepath.Join(directory, fmt.Sprintf("%s.%d.json", tc.Fixture, number)), saved, 0600); err != nil {
		t.Fatal(err)
	}
}

// Add publication-shape fixtures to the existing canonical test graph. The
// values stay opaque to refresh and consent and belong to the publication.
func journeyPublication(envelope map[string]json.RawMessage) {
	var data map[string]json.RawMessage
	_ = json.Unmarshal(envelope["data"], &data)
	models := bytes.Replace(data["models"], []byte(`"id":"z-model"`), []byte(`"id":"z-model","price":{"input":1,"output":2,"source":"modelsdev","asOf":"2026-12-01"}`), 1)
	data["models"] = models
	data["projectionVersion"] = json.RawMessage(`"client-v1.6"`)
	data["priceUnit"] = json.RawMessage(`"usd-per-1m-tokens"`)
	data["multiplierHorizon"] = json.RawMessage(`{"from":"2026-12-10T00:00:00Z","to":"2026-12-13T00:00:00Z","selection":"highest-priority-no-stacking"}`)
	data["resets"] = json.RawMessage(`[{"id":"journey-reset","provider":"openai","eventType":"direct_reset_announced","publishedAt":"2026-12-11T08:00:00Z","status":"upstream-announced"}]`)
	data["multipliers"] = json.RawMessage(`[{"ruleId":"journey-peak","provider":"zai","planIds":["synthetic-plan"],"multiplier":3,"startsAt":"2026-12-11T07:00:00Z","endsAt":"2026-12-11T09:00:00Z","priority":10,"status":"CONFIRMED"}]`)
	envelope["data"], _ = json.Marshal(data)
}

// stop closes the session as the app does when it quits. The session's own cleanup still checks its end.
func (p *queryBinary) stop(t *testing.T) {
	t.Helper()
	p.in.Close()
	select {
	case err := <-p.done:
		p.done <- err
	case <-time.After(3 * time.Second):
		t.Fatal("app-server did not stop between two steps")
	}
}
