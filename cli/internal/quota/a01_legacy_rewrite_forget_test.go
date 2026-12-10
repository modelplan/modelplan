// SPDX-License-Identifier: MIT
package quota_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// A01 (2026-12-10 audit): a build before v0.5.83 (the v0.5.82 engine the desktop app bundled) reads
// cycles.json and pace.json into typed records without feeds and rewrites the whole file whenever a
// reading changes it. Invariant: a scoped Forget erases only rows of its scope, also after such a
// rewrite, and still erases every row of its scope.

// v0.5.82's ledger records (git show v0.5.82:cli/internal/history/{history,pace}.go), without feeds.
type legacyShare struct {
	Model  string  `json:"model,omitempty"`
	Effort string  `json:"effort,omitempty"`
	Fast   bool    `json:"fast,omitempty"`
	Points float64 `json:"points"`
}

type legacyCycle struct {
	Source        string        `json:"source"`
	Plan          string        `json:"plan,omitempty"`
	Limit         string        `json:"limit,omitempty"`
	Kind          string        `json:"kind"`
	WindowMinutes int           `json:"windowMinutes,omitempty"`
	ResetsAt      time.Time     `json:"resetsAt"`
	FirstAt       time.Time     `json:"firstAt"`
	FirstUsed     float64       `json:"firstUsed"`
	LastAt        time.Time     `json:"lastAt"`
	LastUsed      float64       `json:"lastUsed"`
	HitLimit      bool          `json:"hitLimit,omitempty"`
	Spent         []legacyShare `json:"spent,omitempty"`
}

type legacyPaceCycle struct {
	Source          string        `json:"source"`
	Plan            string        `json:"plan,omitempty"`
	Limit           string        `json:"limit,omitempty"`
	Kind            string        `json:"kind"`
	WindowMinutes   int           `json:"windowMinutes,omitempty"`
	LengthBasis     string        `json:"lengthBasis,omitempty"`
	ResetsAt        time.Time     `json:"resetsAt"`
	FirstObservedAt time.Time     `json:"firstObservedAt"`
	FirstUsed       float64       `json:"firstUsed"`
	LastObservedAt  time.Time     `json:"lastObservedAt"`
	LastUsed        float64       `json:"lastUsed"`
	Readings        int           `json:"readings"`
	GapCount        int           `json:"gapCount"`
	MaxGapMinutes   int           `json:"maxGapMinutes"`
	Drops           int           `json:"drops"`
	Points          float64       `json:"points"`
	GapPoints       float64       `json:"gapPoints"`
	Spent           []legacyShare `json:"spent,omitempty"`
}

// legacyObserve is v0.5.82 taking one reading that moves the meter of the row advance selects: it
// decodes both ledgers into its records, adds the reading, and writes each whole file back.
func legacyObserve(t *testing.T, cache string, advance func(source, plan, limit string) bool, at time.Time) {
	t.Helper()
	var l struct {
		SchemaVersion int           `json:"schemaVersion"`
		Cycles        []legacyCycle `json:"cycles"`
	}
	var p struct {
		SchemaVersion int               `json:"schemaVersion"`
		Since         time.Time         `json:"since"`
		Cycles        []legacyPaceCycle `json:"cycles"`
	}
	for path, doc := range map[string]any{history.Path(cache): &l, history.PacePath(cache): &p} {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, doc); err != nil {
			t.Fatal(err)
		}
	}
	at = at.UTC().Truncate(time.Second)
	n := 0
	for i := range l.Cycles {
		if c := &l.Cycles[i]; advance(c.Source, c.Plan, c.Limit) {
			c.LastAt, c.LastUsed, n = at, c.LastUsed+1, n+1
		}
	}
	for i := range p.Cycles {
		if c := &p.Cycles[i]; advance(c.Source, c.Plan, c.Limit) {
			c.LastObservedAt, c.LastUsed, c.Readings, c.Points = at, c.LastUsed+1, c.Readings+1, c.Points+1
		}
	}
	if n == 0 {
		t.Fatal("the legacy reading advanced no row; the test proves nothing")
	}
	b, _ := json.MarshalIndent(l, "", " ")
	if err := os.WriteFile(history.Path(cache), append(b, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
	b, _ = json.Marshal(p)
	if err := os.WriteFile(history.PacePath(cache), append(b, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
}

// a01Now is after the saved-sign-in reader existed, so an untracked Codex row of this time may hold
// a saved-sign-in reading.
var a01Now = time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)

func a01Window(kind string, used float64, at time.Time, origin string) quota.Window {
	reset := a01Now.Add(96 * time.Hour)
	minutes := 10080
	if kind == "five_hour" {
		reset, minutes = a01Now.Add(4*time.Hour), 300
	}
	return quota.Window{Kind: kind, UsedPercent: &used, WindowMinutes: minutes, ResetsAt: &reset, ObservedAt: at, Origin: origin}
}

// a01Readings: one reading of each feed a new build records.
//
//	codex/pro       saved sign-in (codex.account_usage.saved_login)
//	codex/team      the Codex runtime only
//	codex/plus      Codex session logs only
//	claude-code/max Claude's account reader (another scope than the status line)
//	claude-code/    the Claude Code status line (claude.local_history)
func a01Readings(at time.Time, used float64) quota.Report {
	return quota.Report{Accounts: []quota.Account{
		{Source: "codex", Plan: "pro", Windows: []quota.Window{quota.SavedLoginWindowForTest(a01Window("weekly", used, at, ""))}},
		{Source: "codex", Plan: "team", Windows: []quota.Window{a01Window("weekly", used, at, "runtime")}},
		{Source: "codex", Plan: "plus", Windows: []quota.Window{a01Window("weekly", used, at, "local_history")}},
		{Source: "claude-code", Plan: "max", Via: "native", Windows: []quota.Window{a01Window("weekly", used, at, "")}},
		{Source: "claude-code", Windows: []quota.Window{a01Window("five_hour", used, at, "local_history")}},
	}}
}

func a01Record(t *testing.T) string {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	for i, at := range []time.Time{a01Now, a01Now.Add(10 * time.Minute)} {
		if err := history.Observe(cache, a01Readings(at, 10+float64(i)*5), at); err != nil {
			t.Fatal(err)
		}
	}
	return cache
}

// a01Rows lists each ledger's rows as source/plan.
func a01Rows(t *testing.T, cache string) map[string]string {
	t.Helper()
	out := map[string]string{}
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		var got []string
		for _, x := range ledgerRows(t, path) {
			got = append(got, x.Source+"/"+x.Plan)
		}
		sort.Strings(got)
		out[filepath.Base(path)] = strings.Join(got, " ")
	}
	return out
}

func a01Want(t *testing.T, cache string, want string) {
	t.Helper()
	for name, got := range a01Rows(t, cache) {
		if got != want {
			t.Fatalf("%s rows = %q, want %q", name, got, want)
		}
	}
}

// The sidecars name no row a Forget erased.
func a01SidecarsClean(t *testing.T, cache string, gone ...string) {
	t.Helper()
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		b, err := os.ReadFile(quota.LedgerFeedsPath(path))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		var doc struct {
			Cycles []quota.LedgerFeed `json:"cycles"`
		}
		if err := json.Unmarshal(b, &doc); err != nil {
			t.Fatal(err)
		}
		for _, e := range doc.Cycles {
			for _, g := range gone {
				if e.Source+"/"+e.Plan == g {
					t.Fatalf("%s still names erased row %s: %s", filepath.Base(quota.LedgerFeedsPath(path)), g, b)
				}
			}
		}
	}
}

const a01All = "claude-code/ claude-code/max codex/plus codex/pro codex/team"

// The audit's trigger: an unrelated Claude reading taken by the v0.5.82 engine rewrites both ledgers
// and strips the provenance; a Codex saved-sign-in Forget then erases only the saved-sign-in rows.
func TestA01SavedLoginForgetAfterLegacyRewriteKeepsOtherCodexRows(t *testing.T) {
	cache := a01Record(t)
	legacyObserve(t, cache, func(source, plan, _ string) bool { return source == "claude-code" && plan == "" }, a01Now.Add(20*time.Minute))
	a01Want(t, cache, a01All)

	forgetSavedLogin(t, cache)

	a01Want(t, cache, "claude-code/ claude-code/max codex/plus codex/team")
	a01SidecarsClean(t, cache, "codex/pro")
}

// The same for the Claude status line: its Forget keeps the Claude row only another scope fed.
func TestA01ClaudeLocalForgetAfterLegacyRewriteKeepsOtherClaudeRows(t *testing.T) {
	cache := a01Record(t)
	legacyObserve(t, cache, func(source, plan, _ string) bool { return source == "codex" && plan == "plus" }, a01Now.Add(20*time.Minute))

	forgetClaudeLocal(t, cache)

	a01Want(t, cache, "claude-code/max codex/plus codex/pro codex/team")
	a01SidecarsClean(t, cache, "claude-code/")
}

// A new build writing after the rewrite restores the stripped provenance instead of marking the
// cycles unknown, and the Forget is as exact as before.
func TestA01NewWriteAfterLegacyRewriteRestoresProvenance(t *testing.T) {
	cache := a01Record(t)
	legacyObserve(t, cache, func(source, plan, _ string) bool { return source == "claude-code" && plan == "" }, a01Now.Add(20*time.Minute))
	at := a01Now.Add(30 * time.Minute)
	team := quota.Report{Accounts: []quota.Account{{Source: "codex", Plan: "team", Windows: []quota.Window{a01Window("weekly", 40, at, "runtime")}}}}
	if err := history.Observe(cache, team, at); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		b, _ := os.ReadFile(path)
		var doc struct {
			Cycles []struct {
				Source, Plan string
				Feeds        []string
			} `json:"cycles"`
		}
		if err := json.Unmarshal(b, &doc); err != nil {
			t.Fatal(err)
		}
		for _, c := range doc.Cycles {
			if c.Source == "codex" && c.Plan == "team" && fmt.Sprint(c.Feeds) != "[runtime]" {
				t.Fatalf("%s: codex/team feeds = %v, want [runtime]", filepath.Base(path), c.Feeds)
			}
		}
	}

	forgetSavedLogin(t, cache)
	a01Want(t, cache, "claude-code/ claude-code/max codex/plus codex/team")
}

// A row the old engine itself advanced holds a reading of unknown provenance (that engine could read
// the saved sign-in without recording it): the Forget erases it, never leaving possible
// saved-sign-in history behind. Rows it only rewrote stay.
func TestA01RowAdvancedByLegacyEngineIsUntracked(t *testing.T) {
	cache := a01Record(t)
	legacyObserve(t, cache, func(source, plan, _ string) bool { return source == "codex" && plan == "team" }, a01Now.Add(20*time.Minute))

	forgetSavedLogin(t, cache)

	a01Want(t, cache, "claude-code/ claude-code/max codex/plus")
	a01SidecarsClean(t, cache, "codex/pro", "codex/team")
}

// Disconnecting a tool removes its rows from the sidecars with the ledgers.
func TestA01ForgetToolScrubsSidecars(t *testing.T) {
	cache := a01Record(t)
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		if _, err := os.Stat(quota.LedgerFeedsPath(path)); err != nil {
			t.Fatalf("no provenance sidecar for %s: %v", filepath.Base(path), err)
		}
	}
	if err := quota.ForgetTool(quota.Paths{Cache: cache}, "codex"); err != nil {
		t.Fatal(err)
	}
	a01Want(t, cache, "claude-code/ claude-code/max")
	a01SidecarsClean(t, cache, "codex/pro", "codex/team", "codex/plus")
}
