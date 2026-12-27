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

	"github.com/modelplan/modelplan/cli/internal/consent"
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
	// This legacy runtime cycle had reset before cross-scope retention shipped.
	reset := a01Now.Add(24 * time.Hour)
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

func TestCodexScopeHistoryForget(t *testing.T) {
	for _, tc := range []struct{ scope, gone, keep string }{
		{consent.ScopeCodexLocalHistory, "codex/plus", "codex/pro codex/team"},
		{consent.ScopeCodexRuntimeUsage, "codex/team", "codex/plus codex/pro"},
		{consent.ScopeCodexAccountUsageSavedLogin, "codex/pro", "codex/plus codex/team"},
	} {
		t.Run(tc.scope, func(t *testing.T) {
			cache := a01Record(t)
			legacyObserve(t, cache, func(source, plan, _ string) bool { return source == "claude-code" && plan == "" }, a01Now.Add(20*time.Minute))
			a01Want(t, cache, a01All)
			// An older writer advances a separate cycle without recording the new feed.
			at := a01Now.Add(30 * time.Minute)
			mixed := a01Readings(at, 20).Accounts[2]
			mixed.Plan = "mixed"
			if err := history.Observe(cache, quota.Report{Accounts: []quota.Account{mixed}}, at); err != nil {
				t.Fatal(err)
			}
			legacyObserve(t, cache, func(source, plan, _ string) bool { return plan == "mixed" }, at.Add(10*time.Minute))
			a01Want(t, cache, "claude-code/ claude-code/max codex/mixed codex/plus codex/pro codex/team")
			if err := quota.EraseScope(quota.Paths{Cache: cache}, tc.scope, true); err != nil {
				t.Fatal(err)
			}
			a01Want(t, cache, "claude-code/ claude-code/max "+tc.keep)
			a01SidecarsClean(t, cache, tc.gone, "codex/mixed")
		})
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

// legacyRead is v0.5.82 taking one reading of a row, with that build's own comparisons
// (history.go and pace.go at v0.5.82): cycles.json takes it when the untruncated reading time is
// after the row's second-truncated lastAt and the meter rose, then stores the truncated time;
// pace.json truncates first and needs a later second. It reports which ledger it rewrote.
func legacyRead(t *testing.T, cache, source, plan, kind string, windowMinutes int, resetsAt time.Time, used float64, observedAt time.Time) (cycles, pace bool) {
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
	near := func(a time.Time) bool { d := a.Sub(resetsAt); return d < 2*time.Minute && d > -2*time.Minute }
	for i := range l.Cycles {
		c := &l.Cycles[i]
		if c.Source != source || c.Plan != plan || c.Limit != "" || c.Kind != kind || c.WindowMinutes != windowMinutes || !near(c.ResetsAt) {
			continue
		}
		if !observedAt.After(c.LastAt) || used <= c.LastUsed {
			break
		}
		c.Spent = append(c.Spent, legacyShare{Points: used - c.LastUsed})
		c.LastAt, c.LastUsed, cycles = observedAt.UTC().Truncate(time.Second), used, true
		break
	}
	at := observedAt.UTC().Truncate(time.Second)
	for i := range p.Cycles {
		c := &p.Cycles[i]
		if c.Source != source || c.Plan != plan || c.Limit != "" || c.Kind != kind || c.WindowMinutes != windowMinutes || !near(c.ResetsAt) {
			continue
		}
		gap := at.Sub(c.LastObservedAt)
		if gap <= 0 || (used == c.LastUsed && gap < 2*time.Minute) {
			break
		}
		if d := used - c.LastUsed; d > 0 {
			c.Points += d
			c.Spent = append(c.Spent, legacyShare{Points: d})
		}
		c.LastObservedAt, c.LastUsed, pace = at, used, true
		c.Readings++
		break
	}
	if cycles {
		b, _ := json.MarshalIndent(l, "", " ")
		if err := os.WriteFile(history.Path(cache), append(b, '\n'), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if pace {
		b, _ := json.Marshal(p)
		if err := os.WriteFile(history.PacePath(cache), append(b, '\n'), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return cycles, pace
}

// macrev2-1665-1: v0.5.82 adds a saved-sign-in reading to the runtime-only codex/team cycle half a
// second after the new build's last reading. cycles.json takes it (the untruncated time is later)
// and stores the same second-truncated lastAt the sidecar entry has, so only the meter tells the
// entry is stale: the row is then untracked and the saved-sign-in Forget erases it. pace.json's
// own comparison truncates first and refuses the reading, so its runtime-only row stays tracked
// and is kept. Unrelated rows stay in both.
func TestA01LegacyAdvanceWithinTheSameSecondIsUntracked(t *testing.T) {
	cache := a01Record(t)
	last := a01Now.Add(10 * time.Minute)
	cycles, pace := legacyRead(t, cache, "codex", "team", "weekly", 10080, a01Now.Add(24*time.Hour), 25, last.Add(500*time.Millisecond))
	if !cycles || pace {
		t.Fatalf("legacy same-second reading: cycles.json rewritten %v (want true), pace.json %v (want false)", cycles, pace)
	}
	for _, x := range ledgerRowsAt(t, history.Path(cache)) {
		if x.Source == "codex" && x.Plan == "team" && (!x.LastAt.Equal(last) || x.LastUsed != 25) {
			t.Fatalf("codex/team after the legacy reading: lastAt %v lastUsed %v; want %v and 25 (same second, meter moved)", x.LastAt, x.LastUsed, last)
		}
	}

	forgetSavedLogin(t, cache)

	got := a01Rows(t, cache)
	if want := "claude-code/ claude-code/max codex/plus"; got["cycles.json"] != want {
		t.Fatalf("cycles.json rows = %q, want %q", got["cycles.json"], want)
	}
	if want := "claude-code/ claude-code/max codex/plus codex/team"; got["pace.json"] != want {
		t.Fatalf("pace.json rows = %q, want %q", got["pace.json"], want)
	}
	b, err := os.ReadFile(quota.LedgerFeedsPath(history.Path(cache)))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), `"plan":"team"`) || strings.Contains(string(b), `"plan":"pro"`) {
		t.Fatalf("cycles-feeds.json still names an erased row: %s", b)
	}
}

type a01MeterRow struct {
	Source   string    `json:"source"`
	Plan     string    `json:"plan"`
	LastAt   time.Time `json:"lastAt"`
	LastUsed float64   `json:"lastUsed"`
}

func ledgerRowsAt(t *testing.T, path string) []a01MeterRow {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Cycles []a01MeterRow `json:"cycles"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	return doc.Cycles
}
