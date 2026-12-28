// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/contracttest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func TestHistoryCountsContinuedCycleOnce(t *testing.T) {
	consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	reset := time.Now().UTC().Add(-time.Hour)
	observe := func(at time.Time, used float64, binding *quota.Binding) {
		t.Helper()
		account := quota.Account{Source: "codex", Plan: "pro", Subscription: binding, Windows: []quota.Window{{
			Kind: "five_hour", WindowMinutes: 300, UsedPercent: &used, ResetsAt: &reset, ObservedAt: at,
		}}}
		if err := history.Observe(st.Dir, quota.Report{Accounts: []quota.Account{account}}, at); err != nil {
			t.Fatal(err)
		}
	}
	observe(reset.Add(-2*time.Hour), 5, nil)
	observe(reset.Add(-time.Hour), 15, &quota.Binding{Ref: "account-a", Status: "verified"})
	output := func(flags ...string) string {
		t.Helper()
		var out, stderr bytes.Buffer
		if code := run(append([]string{"history", "--offline"}, flags...), nil, &out, &stderr); code != 0 {
			t.Fatalf("history exited %d: %s", code, &stderr)
		}
		if strings.Contains(out.String(), "account-a") || strings.Contains(out.String(), "subscriptionRef") {
			t.Fatalf("account exposed: %s", &out)
		}
		return out.String()
	}
	if text := output("--lang", "en"); strings.Count(text, "1 cycles · used 15% on average") != 1 {
		t.Fatalf("completed cycle summary: %s", text)
	}
	var doc history.Ledger
	if err := json.Unmarshal([]byte(output("--json")), &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Cycles) != 1 || doc.Cycles[0].FirstUsed != 5 || doc.Cycles[0].LastUsed != 15 || !doc.Cycles[0].Done(time.Now()) {
		t.Fatalf("completed cycles: %+v", doc.Cycles)
	}
}

func TestHistoryJSONCodexScopeForget(t *testing.T) {
	binary := buildAppBinary(t)
	for _, tc := range []struct{ scope, gone string }{
		{consent.ScopeCodexLocalHistory, "local_history"},
		{consent.ScopeCodexRuntimeUsage, quota.ProvenanceCodexRuntime},
		{consent.ScopeCodexAccountUsageSavedLogin, quota.ProvenanceSavedLogin},
	} {
		t.Run(tc.scope, func(t *testing.T) {
			consentFixtureHome(t)
			t.Setenv("MODELPLAN_HISTORY", "")
			st, err := store.Locate()
			if err != nil {
				t.Fatal(err)
			}
			now := time.Now().UTC()
			var ledger history.Ledger
			ledger.SchemaVersion = 1
			for _, feed := range []string{"local_history", quota.ProvenanceCodexRuntime, quota.ProvenanceSavedLogin, quota.ProvenanceUnknown} {
				ledger.Cycles = append(ledger.Cycles, history.Cycle{Source: "codex", Kind: "weekly", Plan: feed,
					FirstAt: now, LastAt: now, ResetsAt: now.Add(time.Hour), Feeds: []string{feed}})
			}
			writeFixture(t, history.Path(st.Dir), publicationJSON(t, ledger))
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				for _, scope := range []string{consent.ScopeCodexLocalHistory, consent.ScopeCodexRuntimeUsage, consent.ScopeCodexAccountUsageSavedLogin} {
					s.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			state, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "forget-codex-feed",
				ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
				ConsentTextVersion: consent.TextVersion, Forget: []string{tc.scope}},
				consent.GrantHooks{Cleanup: func(string, bool) error { return consent.ErrBusy }})
			if err != nil || len(receipt.CleanupPending) != 1 {
				t.Fatalf("expected pending cleanup: %+v %v", receipt, err)
			}
			check := func() {
				t.Helper()
				out, err := exec.Command(binary, "history", "--json", "--offline").Output()
				if err != nil {
					t.Fatal(err)
				}
				var doc history.Ledger
				if err := json.Unmarshal(out, &doc); err != nil {
					t.Fatal(err)
				}
				var plans []string
				for _, c := range doc.Cycles {
					plans = append(plans, c.Plan)
				}
				want := []string{"local_history", quota.ProvenanceCodexRuntime, quota.ProvenanceSavedLogin}
				want = slices.DeleteFunc(want, func(plan string) bool { return plan == tc.gone })
				if tc.scope == consent.ScopeCodexRuntimeUsage {
					// The saved-login extension also requires the runtime grant.
					want = []string{"local_history"}
				}
				slices.Sort(want)
				slices.Sort(plans)
				if !slices.Equal(plans, want) {
					t.Errorf("history plans = %v, want %v", plans, want)
				}
			}
			check()
			if err := consent.RetryCleanup(consent.Path(), func(scope string, forget bool, guard consent.EraseGuard) error {
				return quota.EraseScopeGuarded(quota.Paths{Cache: st.Dir}, scope, forget, guard)
			}); err != nil {
				t.Fatal(err)
			}
			check()
		})
	}
}

// A committed Forget hides the revoked rows at once, also while its erase is still owed.
func TestHistoryJSONHidesForgottenClaudeCyclesWhileCleanupPending(t *testing.T) {
	consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	now := time.Now().UTC()
	reset, used := now.Add(time.Hour), 20.0
	// Claude's row comes through the real status line; Codex's is the neighbour that must stay.
	input := strings.NewReader(`{"session_id":"s","model":{"id":"claude-fixture"},"rate_limits":{"five_hour":{"used_percentage":20,"resets_at":` + itoa(int(reset.Unix())) + `}}}`)
	if code := run([]string{"statusline", "--record-only", "--offline"}, input, io.Discard, io.Discard); code != 0 {
		t.Fatal(code)
	}
	// The pace ledger starts at the status line's clock, cut to a whole second, and skips older
	// readings: Codex's is taken after that run.
	at := time.Now().UTC()
	if err := history.Observe(st.Dir, quota.Report{Accounts: []quota.Account{{Source: "codex", Windows: []quota.Window{
		{Kind: "weekly", UsedPercent: &used, ObservedAt: at, ResetsAt: &reset, Origin: "local_history"}}}}}, at); err != nil {
		t.Fatal(err)
	}
	sources := func() []string {
		var out bytes.Buffer
		if code := run([]string{"history", "--json", "--offline"}, nil, &out, io.Discard); code != 0 {
			t.Fatal(code)
		}
		var doc struct {
			Cycles []struct {
				Source string `json:"source"`
			} `json:"cycles"`
		}
		if err := json.Unmarshal(out.Bytes(), &doc); err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, c := range doc.Cycles {
			names = append(names, c.Source)
		}
		slices.Sort(names)
		return names
	}
	if got := sources(); !slices.Equal(got, []string{"claude-code", "codex"}) {
		t.Fatalf("recorded cycles = %v", got)
	}
	if pace, ok := history.LoadPace(st.Dir); !ok || len(pace.Cycles) != 2 || pace.Cycles[0].Source != "claude-code" || pace.Cycles[1].Source != "codex" {
		t.Fatalf("recorded pace = %+v %v", pace.Cycles, ok)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "forget-pending", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Forget: []string{consent.ScopeClaudeLocalHistory}},
		consent.GrantHooks{Cleanup: func(string, bool) error { return consent.ErrBusy }})
	if err != nil || len(receipt.CleanupPending) != 1 {
		t.Fatalf("expected one owed erase: %+v %v", receipt, err)
	}
	if got := sources(); !slices.Equal(got, []string{"codex"}) {
		t.Fatalf("cycles after Forget = %v", got)
	}
	if pace, ok := history.LoadPace(st.Dir); !ok || len(pace.Cycles) != 1 || pace.Cycles[0].Source != "codex" {
		t.Fatalf("pace after Forget = %+v %v", pace.Cycles, ok)
	}
}

// The legacy store is migrated by the first consent read of the run itself.
var consentStores = map[string]string{"no-store": "", "legacy-store": `{"schemaVersion":1,"generation":3,"privacy":"automatic","tools":{"claude":{"allowed":true,"consentTextVersion":` +
	itoa(consent.TextVersion) + `,"backend":"native"}}}`}

func denyClaude(t *testing.T) {
	t.Helper()
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "claude", false, "", "", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
}

// forgetClaude commits a Forget whose erase stays owed.
func forgetClaude(t *testing.T) {
	t.Helper()
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "forget-during-read", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Forget: []string{consent.ScopeClaudeLocalHistory}},
		consent.GrantHooks{Cleanup: func(string, bool) error { return consent.ErrBusy }})
	if err != nil || len(receipt.CleanupPending) != 1 {
		t.Fatalf("expected one owed erase: %+v %v", receipt, err)
	}
}

// withdrawAt runs change before the command, after its first reading, or after every reading.
func withdrawAt(t *testing.T, moment string, change func(*testing.T)) {
	t.Helper()
	if moment == "before" {
		change(t)
		return
	}
	fired := 0
	viewBuiltHook = func() {
		if fired++; fired == 1 {
			change(t)
		} else if moment == "after-every-reading" {
			denyClaude(t)
		}
	}
	t.Cleanup(func() {
		viewBuiltHook = nil
		if fired == 0 {
			t.Error("the consent change never ran")
		}
	})
}

// forEachWithdrawal runs one command under every store, change and moment; withdrawn is false for
// the control run without a change.
func forEachWithdrawal(t *testing.T, formats [][]string, run func(t *testing.T, legacy string, withdraw func(), args []string, moment string, withdrawn bool)) {
	for storeName, legacy := range consentStores {
		for changeName, change := range map[string]func(*testing.T){"none": nil, "forget": forgetClaude, "deny": denyClaude} {
			for _, moment := range []string{"before", "after-reading", "after-every-reading"} {
				if change == nil && moment != "before" {
					continue
				}
				for _, args := range formats {
					t.Run(strings.Join([]string{storeName, changeName, moment, strings.Join(args, "")}, "/"), func(t *testing.T) {
						run(t, legacy, func() {
							if change != nil {
								withdrawAt(t, moment, change)
							}
						}, args, moment, change != nil)
					})
				}
			}
		}
	}
}

var localViewFormats = [][]string{{"--json"}, {"--lang", "en"}, {"--lang", "zh"}}

// `effort` prints measured speed under the same rule as `history`.
func TestEffortPrintsUnderTheConsentReadLast(t *testing.T) {
	forEachWithdrawal(t, localViewFormats, func(t *testing.T, legacy string, withdraw func(), args []string, moment string, withdrawn bool) {
		now := time.Now()
		st, _ := claudeEffortFixture(t, now)
		t.Setenv("MODELPLAN_READERS", "")
		row := speed.Row{Day: now.Format("2006-01-02"), Model: "native-z", Effort: "medium", Requests: 1, OutputTokens: 100, GenMs: 1000, Turns: 1}
		claude, codex := row, row
		claude.Source, codex.Source = "claude-code", "codex"
		writeFixture(t, speed.Path(st.Dir), publicationJSON(t, speed.Ledger{SchemaVersion: 1, Rows: []speed.Row{claude, codex}}))
		if legacy != "" {
			writeFixture(t, consent.Path(), []byte(legacy))
		}
		withdraw()
		var out, stderr bytes.Buffer
		if code := run(append(append([]string{"effort", "--offline"}, args...), "native-z"), nil, &out, &stderr); code != 0 {
			t.Fatal(code, stderr.String())
		}
		claudeMark, codexMark := "▲ Claude Code", "▲ Codex"
		if args[0] == "--json" {
			claudeMark, codexMark = `"source": "claude-code"`, `"source": "codex"`
		}
		if got := strings.Contains(out.String(), claudeMark); got == withdrawn {
			t.Errorf("Claude measurements printed = %v:\n%s", got, out.String())
		}
		if got, want := strings.Contains(out.String(), codexMark), moment != "after-every-reading"; got != want {
			t.Errorf("Codex measurements printed = %v, want %v:\n%s", got, want, out.String())
		}
	})
}

// Without a model, `effort` uses the one Claude Code last reported: that reading is withdrawn too.
func TestEffortForgetsTheReportedModelOnWithdrawal(t *testing.T) {
	forEachWithdrawal(t, localViewFormats, func(t *testing.T, legacy string, withdraw func(), args []string, _ string, withdrawn bool) {
		claudeEffortFixture(t, time.Now())
		t.Setenv("MODELPLAN_READERS", "")
		if legacy != "" {
			writeFixture(t, consent.Path(), []byte(legacy))
		}
		input := `{"session_id":"s","model":{"id":"native-z"},"rate_limits":{"five_hour":{"used_percentage":20,"resets_at":` + itoa(int(time.Now().Add(time.Hour).Unix())) + `}}}`
		if code := run([]string{"statusline", "--record-only", "--offline"}, strings.NewReader(input), io.Discard, io.Discard); code != 0 {
			t.Fatal(code)
		}
		withdraw()
		var out, stderr bytes.Buffer
		code := run(append([]string{"effort", "--offline"}, args...), nil, &out, &stderr)
		if !withdrawn && (code != 0 || out.Len() == 0) {
			t.Fatal("the reported model was not used", code, stderr.String())
		}
		if withdrawn && (code != exitUsage || out.Len() != 0) {
			t.Fatalf("printed the withdrawn model: exit %d\n%s", code, out.String())
		}
	})
}

// `doctor models` lists raw model ids from the performance ledger under the same rule, and does not
// claim that every recorded id is listed when some are withheld.
func TestDoctorModelsPrintsUnderTheConsentReadLast(t *testing.T) {
	forEachWithdrawal(t, localViewFormats, func(t *testing.T, legacy string, withdraw func(), args []string, moment string, withdrawn bool) {
		now := time.Now()
		st, _ := claudeEffortFixture(t, now)
		t.Setenv("MODELPLAN_READERS", "")
		if legacy != "" {
			writeFixture(t, consent.Path(), []byte(legacy))
		}
		state, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		session := func(source, model string) speed.PerfSession {
			return speed.PerfSession{GrantEpoch: &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: state.Revoked[map[string]string{"claude-code": consent.ScopeClaudeLocalHistory, "codex": consent.ScopeCodexLocalHistory}[source]]},
				Ref: "000000000000000" + itoa(len(source)%10), Source: source, Days: []speed.SessionDay{{Day: now.Format("2006-01-02"), Model: model}}}
		}
		writeFixture(t, speed.PerfPath(st.Dir), publicationJSON(t, speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-48 * time.Hour), Rows: []speed.PerfRow{},
			Sessions: []speed.PerfSession{session("claude-code", "claude-unlisted"), session("codex", "codex-unlisted")}}))
		withdraw()
		var out, stderr bytes.Buffer
		if code := run(append([]string{"doctor", "models"}, args...), nil, &out, &stderr); code != 0 {
			t.Fatal(code, stderr.String())
		}
		if got := strings.Contains(out.String(), "claude-unlisted"); got == withdrawn {
			t.Errorf("Claude model id printed = %v:\n%s", got, out.String())
		}
		if got, want := strings.Contains(out.String(), "codex-unlisted"), moment != "after-every-reading"; got != want {
			t.Errorf("Codex model id printed = %v, want %v:\n%s", got, want, out.String())
		}
		if strings.Contains(out.String(), "every recorded model id is listed") {
			t.Errorf("claims a complete list over withheld ids:\n%s", out.String())
		}
	})
}

// A withdrawal another process commits while `history` runs reaches that same output, in every
// format: no Claude cycle, measured row or suggestion is printed, and Codex's own rows stay.
func TestHistoryPrintsUnderTheConsentReadLast(t *testing.T) {
	formats := []struct {
		name, claude, codex string
		args                []string
	}{
		{"json", `"source": "claude-code"`, `"source": "codex"`, []string{"--json"}},
		{"text-en", "▲ Claude Code", "▲ Codex", []string{"--lang", "en"}},
		{"text-zh", "▲ Claude Code", "▲ Codex", []string{"--lang", "zh"}},
	}
	for storeName, legacy := range consentStores {
		for _, change := range []struct {
			name string
			fn   func(*testing.T)
		}{{"none", nil}, {"forget", forgetClaude}, {"deny", denyClaude}} {
			for _, moment := range []string{"before", "while-observing", "after-reading", "after-every-reading"} {
				if change.fn == nil && moment != "before" {
					continue
				}
				for _, f := range formats {
					t.Run(strings.Join([]string{storeName, change.name, moment, f.name}, "/"), func(t *testing.T) {
						now := time.Now()
						st, _ := claudeEffortFixture(t, now)
						t.Setenv("MODELPLAN_READERS", "")
						// The Claude cycles carry no provenance, as builds before it was kept wrote them.
						l := contracttest.EffortLedger(now, "medium", false, 33)
						l.Cycles[0].Feeds = []string{"local_history"}
						l.Cycles = append(l.Cycles, history.Load(st.Dir).Cycles...)
						writeFixture(t, history.Path(st.Dir), publicationJSON(t, l))
						writeFixture(t, speed.Path(st.Dir), publicationJSON(t, speed.Ledger{SchemaVersion: 1, Rows: []speed.Row{
							{Day: now.Format("2006-01-02"), Source: "claude-code", Model: "claude-measured", Requests: 1, OutputTokens: 100, GenMs: 1000, Turns: 1},
							{Day: now.Format("2006-01-02"), Source: "codex", Model: "codex-measured", Requests: 1, OutputTokens: 100, GenMs: 1000, Turns: 1}}}))
						home, err := os.UserHomeDir()
						if err != nil {
							t.Fatal(err)
						}
						writeFixture(t, filepath.Join(home, ".codex", "sessions", "2026", "01", "01", "rollout-2026-01-01T00-00-00-synthetic.jsonl"), []byte("{}\n"))
						t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
						if legacy != "" {
							writeFixture(t, consent.Path(), []byte(legacy))
						}
						fired := 0
						fire := func() {
							if fired++; fired == 1 {
								change.fn(t)
							} else if moment == "after-every-reading" {
								denyClaude(t)
							}
						}
						switch {
						case change.fn == nil:
						case moment == "before":
							fire()
						case moment == "while-observing":
							observeCommitHook = func(string) { fire() }
							t.Cleanup(func() { observeCommitHook = nil })
						default:
							viewBuiltHook = fire
							t.Cleanup(func() { viewBuiltHook = nil })
						}
						var out, stderr bytes.Buffer
						if code := run(append([]string{"history", "--offline"}, f.args...), nil, &out, &stderr); code != 0 {
							t.Fatal(code, stderr.String())
						}
						if change.fn != nil && fired == 0 {
							t.Fatal("the consent change never ran")
						}
						text := out.String()
						for _, claude := range []string{f.claude, "claude-measured"} {
							if strings.Contains(text, claude) != (change.fn == nil) {
								t.Errorf("%q printed = %v:\n%s", claude, change.fn != nil, text)
							}
						}
						notice := strings.Contains(text, "claude-code / ")
						if want := change.fn == nil && f.name != "json"; notice != want {
							t.Errorf("Claude suggestion printed = %v, want %v:\n%s", notice, want, text)
						}
						// If consent never settles the final read uses Off for all scoped history.
						if shown := strings.Contains(text, f.codex); shown != (moment != "after-every-reading") {
							t.Errorf("Codex history printed = %v:\n%s", shown, text)
						}
						// Measured rows have no scope-free form, so a view that never settles withholds them.
						if measured := strings.Contains(text, "codex-measured"); measured != (moment != "after-every-reading") {
							t.Errorf("Codex measured rows printed = %v:\n%s", measured, text)
						}
					})
				}
			}
		}
	}
}

// The weekly notice is shared with the status line, so only an output that shows the suggestion
// claims it: a read that the consent check rejects leaves it for the next run.
func TestHistoryClaimsWeeklyNoticeOnlyWhenPrinted(t *testing.T) {
	denyCodex := func(t *testing.T) {
		t.Helper()
		if err := consent.Change(consent.Path(), func(s *consent.State) error {
			return consent.Set(s, "codex", false, "", "", time.Now())
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		name          string
		change        func(*testing.T)
		changes       int
		printed, next bool
	}{
		{"one unrelated change", denyCodex, 1, true, false},
		{"two unrelated changes", denyCodex, 2, false, true},
		{"claude withdrawn", denyClaude, 1, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, _ := claudeEffortFixture(t, time.Now())
			t.Setenv("MODELPLAN_READERS", "")
			fired := 0
			viewBuiltHook = func() {
				if fired < tc.changes {
					fired++
					tc.change(t)
				}
			}
			t.Cleanup(func() { viewBuiltHook = nil })
			shown := func() bool {
				var out, stderr bytes.Buffer
				if code := run([]string{"history", "--offline", "--lang", "en"}, nil, &out, &stderr); code != 0 {
					t.Fatal(code, stderr.String())
				}
				return strings.Contains(out.String(), "Default effort suggestion")
			}
			if got := shown(); got != tc.printed || fired != tc.changes {
				t.Fatalf("suggestion printed = %v after %d changes, want %v after %d", got, fired, tc.printed, tc.changes)
			}
			_, err := os.Stat(history.EffortSuggestionPath(st.Dir))
			if claimed := err == nil; claimed != tc.printed {
				t.Errorf("weekly notice claimed = %v, printed = %v", claimed, tc.printed)
			}
			if got := shown(); got != tc.next {
				t.Errorf("next stable run printed the suggestion = %v, want %v", got, tc.next)
			}
		})
	}
}

func writeFixture(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
}
