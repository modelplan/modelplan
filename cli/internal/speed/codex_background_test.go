// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #2660: a thread Codex runs by itself is imported for its usage alone.

func isBackgroundLog(p string) bool { return strings.Contains(filepath.Base(p), "background") }

func (f *fixture) backgroundOptions(adm *consent.Admission) ImportOptions {
	return ImportOptions{Days: 7, Codex: &ImportRoot{Dir: f.home, Background: isBackgroundLog}, Now: f.now, Admission: adm}
}

func (f *fixture) importBackground(adm *consent.Admission) ImportResult {
	f.t.Helper()
	res, err := Import(context.Background(), f.cache, f.backgroundOptions(adm))
	if err != nil {
		f.t.Fatal(err)
	}
	return res
}

// backgroundLog: a subagent thread with one 300-token response on day offset, and canaries in every
// field that is not usage. The folder is under the Codex home.
func (f *fixture) backgroundLog(folder, name string, offset float64) string {
	lines := []string{cx(offset*dayS-1, "session_meta", `{"id":"`+canaryID+`","cwd":"/`+canaryParent+`/`+canaryPath+`","source":{"subagent":"review"}}`)}
	lines = append(lines, cx(offset*dayS, "response_item", `{"type":"message","role":"user","content":[{"type":"input_text","text":"`+canaryPrompt+`"}]}`))
	lines = append(lines, cxTurnLines(offset*dayS, `{"model":"codex-fixture","effort":"high","cwd":"/`+canaryParent+`/`+canaryPath+`"}`, 30, req{out: 300, gen: 10, ttft: 1})...)
	p := filepath.Join(f.home, folder, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		f.t.Fatal(err)
	}
	writeLines(f.t, p, lines...)
	os.Chtimes(p, f.now, f.now)
	return p
}

// codexUsage is the output the usage views count for Codex.
func (f *fixture) codexUsage() (out int64) {
	rows, _ := accountingRows(f.cache)
	for _, r := range rows {
		if r.Source == "codex" {
			out += r.ObservedOutputTokens
		}
	}
	return out
}

func (f *fixture) wantUsage(want int64, when string) {
	f.t.Helper()
	if got := f.codexUsage(); got != want {
		f.t.Fatalf("%s: Codex usage is %d output tokens, want %d", when, got, want)
	}
}

func countOpens(t *testing.T, fail func(string) bool) map[string]int {
	opened, old := map[string]int{}, importOpen
	importOpen = func(p string) (*os.File, error) {
		opened[filepath.Base(p)]++
		if fail != nil && fail(p) {
			return nil, errors.New("fixture: unreadable")
		}
		return old(p)
	}
	t.Cleanup(func() { importOpen = old })
	return opened
}

func TestImportCountsBackgroundThreadUsageOnce(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-user.jsonl", -1)
	f.backgroundLog("sessions", "rollout-background.jsonl", -2)
	f.backgroundLog("archived_sessions", "rollout-background.jsonl", -2) // the same thread, archived meanwhile
	f.importBackground(both())
	f.wantUsage(600, "first import")
	f.importBackground(both())
	f.wantUsage(600, "repeated import")

	l, _ := LoadImported(f.cache)
	if reqs, out := total(l, "codex"); reqs != 1 || out != 300 {
		t.Fatalf("a background turn became a timing row: %d requests, %d tokens", reqs, out)
	}
	if err := RemoveImportedUnder(f.cache, *both()); err != nil {
		t.Fatal(err)
	}
	f.wantUsage(0, "after Remove imported history")
}

// The live accounting and the import may both see a background log of the day recording began.
func TestImportAndLiveCountABackgroundThreadOnce(t *testing.T) {
	f := newFixture(t)
	seedPerf(t, f.cache, t0.Add(time.Hour)) // recording began an hour after the response below
	p := f.backgroundLog("sessions", "rollout-background.jsonl", 0)
	observe := func() {
		t.Helper()
		if err := ObserveCodex(f.cache, []string{p}, isBackgroundLog, Ingest{}, f.now); err != nil {
			t.Fatal(err)
		}
	}
	config := t.TempDir() // the live reader needs a stored grant
	t.Setenv("HOME", config)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(config, "config"))
	if err := os.MkdirAll(filepath.Dir(consent.Path()), 0o700); err != nil {
		t.Fatal(err)
	}
	state := both().State()
	raw, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(consent.Path(), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	live := consent.Capture()
	observe()
	f.wantUsage(300, "live only")
	f.importBackground(&live)
	f.wantUsage(300, "import after live")
	observe()
	f.wantUsage(300, "live after import")
}

func TestImportOfOnlyBackgroundThreadsIsNotNothing(t *testing.T) {
	f := newFixture(t)
	f.backgroundLog("sessions", "rollout-background.jsonl", -2)
	for _, s := range f.importBackground(both()).Sources {
		if s.Source == "codex" && (s.Status != StatusImported || s.Turns != 0) {
			t.Fatalf("%+v", s)
		}
	}
}

func TestImportKeepsNoTextOfABackgroundThread(t *testing.T) {
	f := newFixture(t)
	f.backgroundLog("sessions", "rollout-background.jsonl", -2)
	f.importBackground(both())
	f.wantUsage(300, "import")
	for _, file := range []string{ImportPath(f.cache), accountingPath(f.cache)} {
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if file == accountingPath(f.cache) {
			l, ok := loadAccounting(f.cache)
			if !ok {
				t.Fatal("accounting unreadable")
			}
			b, _ = json.Marshal(l) // the file itself is compressed
		}
		for _, canary := range []string{canaryPrompt, canaryID, canaryPath, canaryParent} {
			if strings.Contains(string(b), canary) {
				t.Fatalf("%s holds %s", filepath.Base(file), canary)
			}
		}
	}
}

// No grant, a refused grant, and a grant withdrawn right after the thread was classified: the log
// is not opened and nothing is kept.
func TestImportReadsNoBackgroundThreadWithoutConsent(t *testing.T) {
	f := newFixture(t)
	f.backgroundLog("sessions", "rollout-background.jsonl", -2)
	opened := countOpens(t, nil)
	f.importBackground(admitted(consent.ScopeClaudeLocalHistory))
	if len(opened) != 0 {
		t.Fatalf("opened without consent: %v", opened)
	}
	live := both()
	o := f.backgroundOptions(both())
	o.Live = func() consent.Admission { return *live }
	o.Codex.Background = func(p string) bool {
		live = admitted(consent.ScopeClaudeLocalHistory)
		return isBackgroundLog(p)
	}
	res, err := Import(context.Background(), f.cache, o)
	if err != nil {
		t.Fatal(err)
	}
	if len(opened) != 0 || res.Sources[1].Status != StatusNoConsent {
		t.Fatalf("read after the revoke: opened %v, %+v", opened, res.Sources)
	}
	f.wantUsage(0, "revoked")
	if l, _ := LoadImported(f.cache); len(l.Coverage) != 0 {
		t.Fatalf("a withdrawn read counts as covered: %+v", l.Coverage)
	}
}

// legacySpan leaves the ledger the version before #2660 left: f's logs imported, the span unmarked.
// extra then adds the background logs that version had skipped.
func (f *fixture) legacySpan(extra func()) {
	f.t.Helper()
	f.importBackground(both())
	l, ok := LoadImported(f.cache)
	if !ok {
		f.t.Fatal("no ledger")
	}
	c := l.Coverage["codex"]
	c.Background = false
	l.Coverage["codex"] = c
	if err := writeImported(f.cache, l); err != nil {
		f.t.Fatal(err)
	}
	extra()
}

func (f *fixture) markRequested() {
	f.t.Helper()
	if err := MarkAutoRequested(f.cache, f.now); err != nil {
		f.t.Fatal(err)
	}
}

func TestLegacySpanReadsOnlyItsBackgroundThreadsOnce(t *testing.T) {
	f := newFixture(t)
	gone := f.codexLog("rollout-gone.jsonl", -3)
	f.codexLog("rollout-user.jsonl", -1)
	f.legacySpan(func() {
		f.backgroundLog("sessions", "rollout-background.jsonl", -2)
		os.Remove(gone) // usage already imported from a log that is gone must survive
	})
	f.markRequested()
	if owed := OwedSourcesAt(f.cache, *both(), f.now); len(owed) != 2 { // claude-code was never imported here
		t.Fatalf("the legacy Codex span is not owed: %v", owed)
	}
	opened := countOpens(t, nil)
	f.importBackground(both())
	f.wantUsage(900, "rescan")
	l, _ := LoadImported(f.cache)
	if reqs, out := total(l, "codex"); reqs != 2 || out != 600 {
		t.Fatalf("the rescan changed the timing rows: %d requests, %d tokens", reqs, out)
	}
	if _, owed := owedAt(f.cache, *both(), "codex"); owed {
		t.Fatal("still owed after the rescan")
	}
	clear(opened)
	f.importBackground(both())
	if len(opened) != 0 {
		t.Fatalf("rescanned again: %v", opened)
	}
	f.wantUsage(900, "after the rescan")
}

// A legacy span of an older grant, a removed import and a cleared history give no rescan of their own.
func TestLegacyRescanStaysInsideTheGrantAndTheClear(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-user.jsonl", -1)
	f.legacySpan(func() { f.backgroundLog("sessions", "rollout-background.jsonl", -2) })
	opened := countOpens(t, nil)

	f.importBackground(admitted(consent.ScopeClaudeLocalHistory))
	if len(opened) != 0 {
		t.Fatalf("a revoked grant's span was rescanned: %v", opened)
	}
	j := &importJob{source: "codex", root: &ImportRoot{Background: isBackgroundLog}, now: f.now, cleared: t0.Add(-24 * time.Hour)}
	c := Span{From: t0.Add(-5 * 24 * time.Hour), Through: f.now}
	j.planBackgroundRescan(c, t0)
	if !j.backgroundRescan.lo.Equal(j.cleared) || !j.backgroundRescan.hi.Equal(t0) {
		t.Fatalf("rescan reaches past the clear or into live time: %+v", j.backgroundRescan)
	}

	f.markRequested()
	if err := RemoveImportedUnder(f.cache, *both()); err != nil {
		t.Fatal(err)
	}
	if _, owed := owedAt(f.cache, *both(), "codex"); owed {
		t.Fatal("a removed import is owed again")
	}
}

// A log that cannot be read during the rescan keeps it owed under the retry backoff, and its usage
// is counted once when it can be read.
func TestLegacyRescanStaysOwedWhileALogIsUnreadable(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-user.jsonl", -1)
	f.legacySpan(func() { f.backgroundLog("sessions", "rollout-background.jsonl", -2) })
	f.markRequested()
	for name, classified := range map[string]bool{"known background": true, "unclassified": false} {
		if err := MarkOwedAttempt(f.cache, []string{"codex"}, *both(), f.now); err != nil {
			t.Fatal(err)
		}
		restore := importOpen
		importOpen = func(p string) (*os.File, error) {
			if isBackgroundLog(p) {
				return nil, errors.New("fixture: unreadable")
			}
			return restore(p)
		}
		o := f.backgroundOptions(both())
		if !classified { // the classifier cannot open it either
			o.Codex.Background = func(string) bool { return false }
		}
		_, err := Import(context.Background(), f.cache, o)
		importOpen = restore
		if err != nil {
			t.Fatal(err)
		}
		at, owed := owedAt(f.cache, *both(), "codex")
		if !owed || !at.After(f.now) {
			t.Fatalf("%s: owed %v at %v, want owed after a backoff", name, owed, at)
		}
		f.wantUsage(300, name)
	}
	f.importBackground(both())
	f.wantUsage(600, "readable again")
	if _, owed := owedAt(f.cache, *both(), "codex"); owed {
		t.Fatal("still owed")
	}
}

// A background log that could not be read in a first import is retried alone.
func TestImportRetriesAnUnreadableBackgroundThread(t *testing.T) {
	f := newFixture(t)
	f.backgroundLog("sessions", "rollout-background.jsonl", -2)
	fail := true
	countOpens(t, func(string) bool { return fail })
	f.importBackground(both())
	f.wantUsage(0, "unreadable")
	fail = false
	f.importBackground(both())
	f.wantUsage(300, "retry")
}

// withdrawAfterNextCheck is a live consent that stays granted for one more check once armed and is
// withdrawn right after it: a withdrawal that lands between that check and whatever follows it.
func withdrawAfterNextCheck(withdrawn *consent.Admission) (live func() consent.Admission, arm func()) {
	current, armed := both(), false
	return func() consent.Admission {
		now := *current
		if armed {
			current = withdrawn
		}
		return now
	}, func() { armed = true }
}

// An automatic import pauses between logs. Consent withdrawn during the pause: the next log is
// neither classified (which reads its first line) nor opened.
func TestImportWithdrawnDuringThePauseOpensNoFurtherLog(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-a.jsonl", -3)
	f.backgroundLog("sessions", "rollout-background.jsonl", -2)
	opened := countOpens(t, nil)
	live, arm := withdrawAfterNextCheck(admitted(consent.ScopeClaudeLocalHistory))
	o := f.backgroundOptions(both())
	o.Live, o.Pause = live, time.Millisecond
	o.Progress = func(done, _ int) {
		if done == 2 { // the check before the second log's pause is the last one that is granted
			arm()
		}
	}
	var classified []string
	o.Codex.Background = func(p string) bool {
		classified = append(classified, filepath.Base(p))
		return isBackgroundLog(p)
	}
	res, err := Import(context.Background(), f.cache, o)
	if err != nil {
		t.Fatal(err)
	}
	if len(classified) != 1 || classified[0] != "rollout-a.jsonl" || opened["rollout-background.jsonl"] != 0 {
		t.Fatalf("read after the withdrawal: classified %v, opened %v", classified, opened)
	}
	if res.Sources[1].Status != StatusNoConsent {
		t.Fatalf("%+v", res.Sources)
	}
	f.wantUsage(0, "withdrawn")
}

// ZCode's database is read after the logs: its grant is checked before it is opened, not only
// between its batches. A missing database would otherwise be reported as nothing found.
func TestImportChecksTheGrantBeforeOpeningTheZCodeDatabase(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-a.jsonl", -3)
	all := admitted(consent.ScopeCodexLocalHistory, consent.ScopeZaiLocalHistory)
	live := all
	o := f.backgroundOptions(all)
	o.ZCode = &ImportRoot{Dir: filepath.Join(f.home, "missing.sqlite")}
	o.Live = func() consent.Admission { return *live }
	o.Codex.Background = func(string) bool {
		live = admitted(consent.ScopeCodexLocalHistory) // withdrawn while the logs are read
		return false
	}
	res, err := Import(context.Background(), f.cache, o)
	if err != nil {
		t.Fatal(err)
	}
	if s := res.Sources[2]; s.Source != "zcode" || s.Status != StatusNoConsent {
		t.Fatalf("the database was opened after its grant was withdrawn: %+v", res.Sources)
	}
}
