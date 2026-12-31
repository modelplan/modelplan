// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	osexec "os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

const (
	canaryPrompt = "CANARY-PROMPT-TEXT-7731"
	canaryID     = "CANARY-SESSION-ID-4410"
	canaryPath   = "CANARY-PROJECT-DIR-9902"
	// canaryParent lies above a project folder in a log's working directory: it must never be kept.
	canaryParent = "CANARY-PARENT-DIR-5521"
)

func admitted(sources ...string) *consent.Admission {
	state := consent.Empty()
	state.StoreEpoch = "0123456789abcdef0123456789abcdef"
	for _, s := range sources {
		state.Scopes[s] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	}
	for _, s := range []string{consent.ScopeClaudeLocalHistory, consent.ScopeCodexLocalHistory, consent.ScopeZaiLocalHistory} {
		if _, ok := state.Scopes[s]; !ok { // undecided scopes would be implicit grants: deny explicitly
			state.Scopes[s] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
		}
	}
	a := consent.NewAdmission(state, consent.Automatic)
	return &a
}

func both() *consent.Admission {
	return admitted(consent.ScopeClaudeLocalHistory, consent.ScopeCodexLocalHistory)
}

const dayS = 86400.0

// claudeTurnAt: one Claude Code turn (prompt, one reply) starting s seconds after t0.
func claudeTurnAt(s float64, req, model string) []string {
	return []string{
		strings.Replace(ccPrompt(s), "a question", canaryPrompt, 1),
		strings.Replace(ccReply(s+2, req, model, "high", "", 400, 0, "end_turn", false), `"text":"answer"`, `"text":"`+canaryPrompt+`"`, 1),
	}
}

type fixture struct {
	t            *testing.T
	cache        string
	claude, home string
	now          time.Time
}

func newFixture(t *testing.T) *fixture {
	utc(t)
	root := t.TempDir()
	f := &fixture{t: t, cache: filepath.Join(root, "cache"), claude: filepath.Join(root, "claude"), home: filepath.Join(root, "codex"), now: t0.Add(2 * 24 * time.Hour)}
	os.MkdirAll(filepath.Join(f.claude, "projects", canaryPath), 0o700)
	os.MkdirAll(filepath.Join(f.home, "sessions", "2026", "10"), 0o700)
	return f
}

// claudeLog writes a transcript whose turns start at the given day offsets (negative = before t0).
func (f *fixture) claudeLog(name string, offsets ...float64) string {
	var lines []string
	for i, o := range offsets {
		lines = append(lines, claudeTurnAt(o*dayS, fmt.Sprintf("%s-%d", canaryID, i), "claude-fixture")...)
	}
	p := filepath.Join(f.claude, "projects", canaryPath, name)
	writeLines(f.t, p, lines...)
	os.Chtimes(p, f.now, f.now)
	return p
}

func (f *fixture) codexLog(name string, offsets ...float64) string {
	var lines []string
	for _, o := range offsets {
		lines = append(lines, cxTurnLines(o*dayS, `{"model":"codex-fixture","effort":"high","cwd":"/`+canaryParent+`/codex-proj"}`, 30, req{out: 300, gen: 10, ttft: 1})...)
	}
	p := filepath.Join(f.home, "sessions", "2026", "10", name)
	writeLines(f.t, p, lines...)
	os.Chtimes(p, f.now, f.now)
	return p
}

func (f *fixture) run(days int, adm *consent.Admission) ImportResult {
	f.t.Helper()
	res, err := Import(context.Background(), f.cache, ImportOptions{Days: days, Claude: &ImportRoot{Dir: f.claude}, Codex: &ImportRoot{Dir: f.home}, Now: f.now, Admission: adm})
	if err != nil {
		f.t.Fatal(err)
	}
	return res
}

func total(l ImportLedger, source string) (reqs int, out int64) {
	for _, r := range l.Rows {
		if r.Source == source {
			reqs += r.ObservedRequests
			out += r.ObservedOutputTokens
		}
	}
	return
}

func TestImportPruningBetweenSourceCommits(t *testing.T) {
	for _, tc := range []struct {
		name    string
		foreign bool
		want    int
	}{
		{"same import", false, 2},
		{"intervening import", true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			adm := both()
			f.codexLog("rollout-old.jsonl", -4)
			f.claudeLog("old.jsonl", -2)
			f.run(7, adm)
			l, _ := LoadImported(f.cache)
			oldest := day(t0.AddDate(0, 0, -4))
			for len(l.Rows) < maxRows {
				l.Rows = append(l.Rows, PerfRow{Origin: OriginImport, Source: "claude-code",
					GrantEpoch: currentEpoch(*adm, "claude-code"), Day: day(t0.AddDate(0, 0, -2)),
					Model: fmt.Sprint(len(l.Rows)), ObservedRequests: 1})
			}
			if err := writeImported(f.cache, l); err != nil {
				t.Fatal(err)
			}
			f.now = f.now.AddDate(0, 0, 2)
			f.claudeLog("new.jsonl", 3)
			f.codexLog("rollout-new.jsonl", 2.25, 3)
			ctx := context.Background()
			opt := ImportOptions{Days: 7, Now: f.now, Admission: adm, Claude: &ImportRoot{Dir: f.claude}, Codex: &ImportRoot{Dir: f.home}}
			opt.Guard = func(tool string, commit func() error) error {
				if tool == "codex" {
					afterClaude, _ := LoadImported(f.cache)
					if c := afterClaude.Coverage["codex"]; day(c.From) <= oldest || !c.Through.Equal(t0.AddDate(0, 0, 2)) {
						t.Fatalf("Claude did not prune the oldest Codex day: %+v", c)
					}
					if tc.foreign {
						// A second importer owns only the first of the two new requests.
						_, err := Import(ctx, f.cache, ImportOptions{Days: 1, Now: f.now.AddDate(0, 0, -1), Admission: adm, Codex: opt.Codex})
						if err != nil {
							t.Fatal(err)
						}
					}
				}
				return commit()
			}
			_, err := Import(ctx, f.cache, opt)
			if tc.foreign {
				if err == nil || !strings.Contains(err.Error(), "import coverage changed") {
					t.Fatalf("expected coverage conflict, got %v", err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			l, ok := LoadImported(f.cache)
			if !ok || len(l.Rows) != maxRows || !l.Coverage["claude-code"].Through.Equal(f.now) {
				t.Fatal("Claude's extension was not saved at the row cap")
			}
			if n, out := total(l, "codex"); n != tc.want || out != int64(tc.want*300) {
				t.Fatalf("Codex got %d requests and %d output tokens, want %d requests", n, out, tc.want)
			}
		})
	}
}

func TestAuditImportCommitRaces(t *testing.T) {
	if cache := os.Getenv("MODELPLAN_AUDIT_IMPORT_CACHE"); cache != "" {
		utc(t)
		f := fixture{t: t, cache: cache, home: filepath.Join(filepath.Dir(cache), "codex"), now: t0.Add(48 * time.Hour)}
		f.run(30, both())
		return
	}
	for _, remove := range []bool{true, false} {
		f := newFixture(t)
		f.codexLog("rollout-a.jsonl", -1)
		opt := ImportOptions{Days: 30, Codex: &ImportRoot{Dir: f.home}, Now: f.now, Admission: both()}
		if !remove {
			// A first import replaces the legacy span. An extension merges into it.
			f.run(1, both())
		}
		ready, resume := make(chan struct{}), make(chan struct{})
		done := make(chan error, 1)
		go func() {
			pending := opt
			pending.Guard = func(_ string, commit func() error) error {
				close(ready)
				<-resume
				return commit()
			}
			_, err := Import(context.Background(), f.cache, pending)
			done <- err
		}()
		<-ready
		want := 1
		var err error
		if remove {
			want = 0
			err = RemoveImportedUnder(f.cache, *opt.Admission)
		} else {
			child := osexec.Command(os.Args[0], "-test.run=^TestAuditImportCommitRaces$")
			child.Env = append(os.Environ(), "MODELPLAN_AUDIT_IMPORT_CACHE="+f.cache)
			if output, childErr := child.CombinedOutput(); childErr != nil {
				err = fmt.Errorf("second importer: %w: %s", childErr, output)
			}
		}
		close(resume)
		if err != nil {
			t.Fatal(err)
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		l, ok := LoadImported(f.cache)
		if n, _ := total(l, "codex"); !ok || n != want {
			t.Errorf("remove=%v: got %d requests, want %d", remove, n, want)
		}
		if remove {
			usage, ok := loadAccounting(f.cache)
			if !ok || len(usage.Files) != 0 || len(l.Coverage) != 0 {
				t.Error("removed accounting or coverage came back")
			}
		}
	}
}

func TestAuditIncompleteWalk(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-a.jsonl", -1)
	t.Cleanup(func() { importWalkDir = filepath.WalkDir })
	importWalkDir = func(root string, fn fs.WalkDirFunc) error {
		if filepath.Base(root) == "archived_sessions" {
			return fn(root, nil, fs.ErrPermission)
		}
		return filepath.WalkDir(root, fn)
	}
	for attempt := 0; attempt < 2; attempt++ {
		got := f.run(30, both()).Sources[1]
		if got.Status != StatusIncomplete || got.Reason != IncompleteListing {
			t.Errorf("partial listing reported %+v", got)
		}
	}
	if l, _ := LoadImported(f.cache); !l.Coverage["codex"].From.IsZero() {
		t.Error("partial listing claimed coverage")
	}
	importWalkDir = filepath.WalkDir
	f.run(30, both())
	if l, _ := LoadImported(f.cache); len(l.Rows) != 1 || !l.Coverage["codex"].Complete {
		t.Fatal("complete retry did not count the request once")
	}
}

func TestAuditPartialDayPrune(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-a.jsonl", -1)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	row := l.Rows[0]
	for i := 0; i < maxRows; i++ {
		other := row
		other.Model = fmt.Sprint(i)
		l.Rows = append(l.Rows, other)
	}
	l.Rows[0], l.Rows[1] = l.Rows[1], l.Rows[0]
	l.prune(f.now)
	if len(l.Rows) != maxRows || l.Rows[0].Model != row.Model {
		t.Fatal("fixture did not retain the request")
	}
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	for _, c := range ImportStatus(f.cache).Coverage {
		if c.Source == "codex" && c.From != row.Day {
			t.Errorf("partial start = %q, want %s", c.From, row.Day)
		}
	}
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	for _, r := range l.Rows {
		if r.Model == row.Model && r.ObservedRequests != 1 {
			t.Fatalf("surviving request counted %d times", r.ObservedRequests)
		}
	}
}

func TestAuditOlderPartialDay(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-a.jsonl", -1)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	c := l.Coverage["codex"]
	c.From = mustDay(nextDay(l.Rows[0].Day))
	l.Coverage["codex"] = c
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if n, _ := total(l, "codex"); n != 1 {
		t.Fatalf("older partial day counted %d times", n)
	}
}

func TestAuditMigrationPreservesMissingLog(t *testing.T) {
	for _, reason := range []string{IncompleteRead, IncompleteMigration} {
		t.Run(reason, func(t *testing.T) {
			checkIncompleteMigration(t, reason)
		})
	}
}

func checkIncompleteMigration(t *testing.T, reason string) {
	f := newFixture(t)
	path := f.codexLog("rollout-a.jsonl", -1)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	c := l.Coverage["codex"]
	c.AccountingVersion = 0
	l.Coverage["codex"] = c
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	if reason == IncompleteMigration {
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	} else {
		t.Cleanup(func() { importOpen = os.Open })
		importOpen = func(p string) (*os.File, error) {
			if p == path {
				return nil, fs.ErrPermission
			}
			return os.Open(p)
		}
	}
	result := f.run(30, both()).Sources[1]
	if result.Status != StatusIncomplete || result.Reason != reason {
		t.Fatalf("failed migration: %+v", result)
	}
	l, _ = LoadImported(f.cache)
	if n, _ := total(l, "codex"); n != 1 {
		t.Fatalf("migration kept %d of one recorded request", n)
	}
	if c := l.Coverage["codex"]; c.AccountingVersion != 0 || len(c.Retry) != 0 {
		t.Error("migration finished without the log")
	}
	importOpen = os.Open
	if reason == IncompleteMigration {
		f.codexLog("rollout-a.jsonl", -1)
	}
	for attempt := 0; attempt < 2; attempt++ {
		f.run(30, both())
		l, _ = LoadImported(f.cache)
		if n, out := total(l, "codex"); n != 1 || out != 300 {
			t.Errorf("read %d: %d requests, %d output tokens", attempt+1, n, out)
		}
		if c := l.Coverage["codex"]; c.AccountingVersion != importAccounting || !c.Complete {
			t.Errorf("read %d: migration still open", attempt+1)
		}
	}
}

func TestAuditUnknownImportStart(t *testing.T) {
	f := newFixture(t)
	seedPerf(t, f.cache, f.now.AddDate(0, 0, -40))
	f.run(30, both())
	if got := ImportStatus(f.cache).Coverage; len(got) != 0 {
		t.Errorf("empty interval reported coverage %+v", got)
	}
}

func TestAuditFirstLiveDay(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-a.jsonl", 0)
	since := t0.Add(time.Hour)
	seedPerf(t, f.cache, since)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	v := PerfView{OK: true, Ledger: PerfLedger{Since: since, Rows: []PerfRow{{Source: "codex", Day: day(since)}}}}
	if got := v.ImportedRows(l, *both()); len(got) != 1 {
		t.Fatalf("lost earlier request on first live day: %+v", got)
	}
}

func TestImportConsentToolForOpenCode(t *testing.T) {
	if got := consentTool("opencode"); got != "opencodego" {
		t.Fatalf("OpenCode import consent tool = %q, want opencodego", got)
	}
}

func TestImportCodexDesktopWorkOnce(t *testing.T) {
	for _, tc := range []struct {
		name    string
		cliCopy bool
	}{
		{"desktop only", false},
		{"also listed by CLI", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			dir := filepath.Join(f.home, "sessions", "2026", "10")
			header := cx(-dayS, "session_meta", `{"id":"0199aaaa-0000-7000-8000-000000000001","originator":"codex_work_desktop","source":"user"}`)
			turn := cxTurnLines(-dayS, high, 30, req{out: 37, gen: 10, ttft: 1})
			lines := append([]string{header}, turn...)
			writeLines(t, filepath.Join(dir, "rollout-desktop.jsonl"), lines...)
			if tc.cliCopy {
				writeLines(t, filepath.Join(dir, "rollout-cli.jsonl"), lines...)
			}

			f.run(30, both())
			l, _ := LoadImported(f.cache)
			if n, out := total(l, "codex"); n != 1 || out != 37 {
				t.Fatalf("Codex history: %d requests, %d output tokens, want 1 and 37", n, out)
			}
			if n := codexResponses(f.cache); n != 1 {
				t.Fatalf("Codex accounting: %d responses, want 1", n)
			}
		})
	}
}

func TestImportSkipsExternalCodexRolloutLinks(t *testing.T) {
	f := newFixture(t)
	regular := f.codexLog("rollout-regular.jsonl", -1)
	external := t.TempDir()
	for _, dir := range []string{"sessions", "archived_sessions"} {
		folder := filepath.Join(f.home, dir)
		if dir == "sessions" {
			folder = filepath.Dir(regular)
		}
		if err := os.MkdirAll(folder, 0o700); err != nil {
			t.Fatal(err)
		}
		name := "rollout-" + dir + ".jsonl"
		target := filepath.Join(external, name)
		if err := os.Rename(f.codexLog(name, -2), target); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, filepath.Join(folder, name)); err != nil {
			t.Fatal(err)
		}
	}

	open := importOpen
	t.Cleanup(func() { importOpen = open })
	importOpen = func(path string) (*os.File, error) {
		if path != regular {
			t.Errorf("unexpected attempt to open %s", filepath.Base(path))
		}
		return open(path)
	}
	f.run(30, admitted(consent.ScopeCodexLocalHistory))
	if n := importedCodex(f); n != 1 {
		t.Fatalf("imported %d requests, want only the regular rollout", n)
	}
}

func TestImportReadsBothSourcesTaggedAndPrivate(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("s-"+canaryID+".jsonl", -3, -2, -1)
	f.codexLog("rollout-"+canaryID+".jsonl", -5, -1)
	res := f.run(30, both())
	if len(res.Sources) != 2 || res.Sources[0].Status != StatusImported || res.Sources[1].Status != StatusImported {
		t.Fatalf("result: %+v", res)
	}
	l, ok := LoadImported(f.cache)
	if !ok {
		t.Fatal("unreadable")
	}
	if r, o := total(l, "claude-code"); r != 3 || o != 1200 {
		t.Fatalf("claude %d/%d", r, o)
	}
	if r, o := total(l, "codex"); r != 2 || o != 600 {
		t.Fatalf("codex %d/%d", r, o)
	}
	for _, r := range l.Rows {
		if r.Origin != OriginImport || r.GrantEpoch == nil {
			t.Fatalf("untagged row %+v", r)
		}
		if r.Source == "claude-code" && (r.Effort != "high" || r.Model != "claude-fixture") {
			t.Fatalf("config %+v", r)
		}
	}
	b, _ := os.ReadFile(ImportPath(f.cache))
	for _, c := range []string{canaryPrompt, canaryID, canaryPath, canaryParent, f.claude, f.home} {
		if strings.Contains(string(b), c) {
			t.Fatalf("ledger holds %q", c)
		}
	}
	// nothing else was written under the cache either
	filepath.WalkDir(f.cache, func(p string, d os.DirEntry, _ error) error {
		if !d.IsDir() {
			if b, _ := os.ReadFile(p); strings.Contains(string(b), canaryPrompt) || strings.Contains(string(b), canaryPath) || strings.Contains(string(b), canaryParent) {
				t.Fatalf("%s holds a canary", p)
			}
		}
		return nil
	})
}

func TestImportTwiceAddsNothing(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3, -2)
	f.codexLog("rollout-a.jsonl", -4)
	f.run(30, both())
	first, _ := os.ReadFile(ImportPath(f.cache))
	f.run(30, both())
	second, _ := os.ReadFile(ImportPath(f.cache))
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("claude %d", r)
	}
	if string(first) != string(second) {
		// only the coverage end may move (now is the same here, so nothing may change)
		t.Fatalf("re-import changed the ledger:\n%s\n%s", first, second)
	}
}

func TestImportGrowsIncrementallyWithoutRecounting(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	f.run(30, both())
	// the log grows by a turn that started after the first import's cutoff
	f.now = f.now.Add(time.Hour)
	writeLines(t, filepath.Join(f.claude, "projects", canaryPath, "a.jsonl"), claudeTurnAt(2*dayS+1800, "late", "claude-fixture")...)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("want 2 requests, got %d", r)
	}
}

func TestImportStopsAtLiveLedgerStart(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3, -0.5, 0.5, 1)
	seedPerf(t, f.cache, t0) // live ledger started at t0: it counts turns from there on
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("only turns before the live ledger: got %d", r)
	}
	// live then import: the live observer's own count of the later turns is not repeated here
	if c := l.Coverage["claude-code"]; !c.Through.Equal(t0) {
		t.Fatalf("coverage %+v", c)
	}
}

func TestImportDepthCutoffAndExtension(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -40, -20, -5)
	f.run(7, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 1 {
		t.Fatalf("7 days: %d", r)
	}
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("30 days: %d (40 days back must stay out)", r)
	}
	f.run(90, both())
	l, _ = LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 3 {
		t.Fatalf("90 days: %d", r)
	}
	f.run(5000, both())
	if res := f.run(5000, both()); res.Days != ImportMaxDays {
		t.Fatalf("cap: %d", res.Days)
	}
}

func TestImportSkipsUnconsentedAndOff(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	f.codexLog("rollout-a.jsonl", -3)
	res := f.run(30, admitted(consent.ScopeClaudeLocalHistory))
	if res.Sources[0].Status != StatusImported || res.Sources[1].Status != StatusNoConsent {
		t.Fatalf("%+v", res)
	}
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "codex"); r != 0 || len(l.Coverage) != 1 {
		t.Fatalf("codex read without consent: %+v", l.Coverage)
	}
	t.Setenv("MODELPLAN_HISTORY", "off")
	f2 := newFixture(t)
	f2.claudeLog("a.jsonl", -3)
	if res := f2.run(30, both()); res.Sources[0].Status != StatusOff {
		t.Fatalf("%+v", res)
	}
	if _, err := os.Stat(ImportPath(f2.cache)); err == nil {
		t.Fatal("wrote while history is off")
	}
}

func TestImportMalformedUnreadableAndHugeLines(t *testing.T) {
	f := newFixture(t)
	p := f.claudeLog("a.jsonl", -3)
	writeLines(t, p, `{"type":"assistant", broken`, `not json at all`, `{"type":"user"`, `{"type":"assistant","timestamp":"bad","message":{}}`)
	writeLines(t, p, `{"type":"user","message":{"content":"`+strings.Repeat("x", maxLine+10)+`"},"timestamp":"`+at(-2*dayS)+`"}`)
	bad := filepath.Join(f.claude, "projects", canaryPath, "b.jsonl")
	writeLines(t, bad, "x")
	os.Chmod(bad, 0)
	os.Symlink("/nonexistent", filepath.Join(f.claude, "projects", "dangling.jsonl"))
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 1 {
		t.Fatalf("got %d", r)
	}
	// a missing tool is nothing found, not an error
	empty := t.TempDir()
	res, err := Import(context.Background(), filepath.Join(t.TempDir(), "c"), ImportOptions{Claude: &ImportRoot{Dir: empty}, Now: f.now, Admission: both()})
	if err != nil || res.Sources[0].Status != StatusNothing {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestImportCancelLeavesLedgerUntouched(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	f.run(30, both())
	before, _ := os.ReadFile(ImportPath(f.cache))
	f.claudeLog("b.jsonl", -2)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	res, err := Import(ctx, f.cache, ImportOptions{Days: 90, Claude: &ImportRoot{Dir: f.claude}, Codex: &ImportRoot{Dir: f.home}, Now: f.now, Admission: both()})
	if err != nil || !res.Cancelled {
		t.Fatalf("%+v %v", res, err)
	}
	after, _ := os.ReadFile(ImportPath(f.cache))
	if string(before) != string(after) {
		t.Fatal("a cancelled import changed the ledger")
	}
}

func TestRemoveImportedDeletesOnlyImportedRows(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	seedPerf(t, f.cache, t0.Add(-100*24*time.Hour))
	liveBefore, _ := os.ReadFile(PerfPath(f.cache))
	if _, err := Import(context.Background(), f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(), Auto: true}); err != nil {
		t.Fatal(err)
	}
	if err := RemoveImported(f.cache); err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(f.cache)
	if len(l.Rows) != 0 || len(l.Coverage) != 0 || l.AutoRan == nil {
		t.Fatalf("%+v", l)
	}
	if NeedsAutoImport(f.cache) {
		t.Fatal("remove must not re-arm the first-run import")
	}
	liveAfter, _ := os.ReadFile(PerfPath(f.cache))
	if string(liveBefore) != string(liveAfter) {
		t.Fatal("live ledger touched")
	}
}

// G3-112: a first-run import that could read no source (no history grant yet) stays pending, so it
// runs once a grant arrives; one that read a source runs only once.
func TestAutoImportStaysPendingUntilASourceIsAdmitted(t *testing.T) {
	f := newFixture(t)
	if !NeedsAutoImport(f.cache) {
		t.Fatal("first run must need the import")
	}
	if _, err := Import(context.Background(), f.cache, ImportOptions{Now: f.now, Admission: both(), Auto: true}); err != nil {
		t.Fatal(err)
	}
	if !NeedsAutoImport(f.cache) {
		t.Fatal("an import that skipped every source must stay pending")
	}
	if _, err := Import(context.Background(), f.cache, ImportOptions{Now: f.now, Codex: &ImportRoot{Dir: f.home}, Admission: both(), Auto: true}); err != nil {
		t.Fatal(err)
	}
	if NeedsAutoImport(f.cache) {
		t.Fatal("an admitted source with nothing to import still completes the first run")
	}
}

func TestImportLedgerSizeBound(t *testing.T) {
	utc(t)
	now := t0
	l := ImportLedger{SchemaVersion: 1, Coverage: map[string]Span{"codex": {From: now.AddDate(0, 0, -300), Through: now}}}
	for i := 0; i < maxRows+500; i++ {
		d := now.AddDate(0, 0, -(i % 300)).Local().Format("2006-01-02")
		l.Rows = append(l.Rows, PerfRow{Day: d, Source: "codex", Model: fmt.Sprintf("m%d", i), Parser: ParserCodex, Eligibility: EligibilityV1})
	}
	l.prune(now)
	b, _ := marshalLen(l)
	if len(l.Rows) > maxRows || b >= maxFile {
		t.Fatalf("rows %d, bytes %d", len(l.Rows), b)
	}
	if c := l.Coverage["codex"]; !c.From.After(now.AddDate(0, 0, -300)) {
		t.Fatalf("coverage start did not move past the dropped days: %+v", c)
	}
}

func marshalLen(l ImportLedger) (int, error) {
	b, err := json.Marshal(l)
	return len(b), err
}

func TestImportAfterRevokeAndRegrantStartsOver(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3, -2)
	f.run(30, both())
	state := consent.Empty()
	state.StoreEpoch = "0123456789abcdef0123456789abcdef"
	state.Generation = 2
	state.Revoked[consent.ScopeClaudeLocalHistory] = 1
	state.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: t0}
	state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
	regrant := consent.NewAdmission(state, consent.Automatic)
	f.run(30, &regrant)
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("rows doubled or lost after a regrant: %d", r)
	}
	for _, r := range l.Rows {
		if r.GrantEpoch == nil || r.GrantEpoch.RevokedGeneration != 1 {
			t.Fatalf("old epoch row left: %+v", r)
		}
	}
}

func TestImportReportsProgressAndStatusWithoutReadingLogs(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	f.claudeLog("b.jsonl", -2)
	f.codexLog("rollout-a.jsonl", -2)
	var last [2]int
	calls := 0
	_, err := Import(context.Background(), f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Codex: &ImportRoot{Dir: f.home}, Now: f.now, Admission: both(), Auto: true,
		Progress: func(done, total int) { calls++; last = [2]int{done, total} }})
	if err != nil || last != [2]int{3, 3} || calls < 4 {
		t.Fatalf("progress %v after %d calls, %v", last, calls, err)
	}
	// status reads only imported.json: remove the logs and it still answers
	os.RemoveAll(f.claude)
	os.RemoveAll(f.home)
	st := ImportStatus(f.cache)
	if !st.AutoRan || st.Rows == 0 || len(st.Coverage) != 2 || st.Coverage[0].Source != "claude-code" || st.Coverage[0].Through != day(f.now.Add(-time.Second)) {
		t.Fatalf("%+v", st)
	}
}

func TestImportCancelledAfterReadsBeforeCommitWritesNothing(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	ctx, cancel := context.WithCancel(context.Background())
	// the cancel arrives after every read and before the write: Progress reports the last file, Guard runs at commit
	res, err := Import(ctx, f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(), Auto: true,
		Guard: func(tool string, write func() error) error { cancel(); return write() }})
	if err != nil || !res.Cancelled {
		t.Fatalf("%+v %v", res, err)
	}
	if _, err := os.Stat(ImportPath(f.cache)); err == nil {
		t.Fatal("a cancelled import wrote imported.json")
	}
	if !NeedsAutoImport(f.cache) {
		t.Fatal("a cancelled first-run import must not count as run")
	}
	// cancelled before the first write, between reads and commit
	ctx2, cancel2 := context.WithCancel(context.Background())
	res, err = Import(ctx2, f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(),
		Progress: func(done, total int) {
			if done == total && total > 0 {
				cancel2()
			}
		}})
	if err != nil || !res.Cancelled {
		t.Fatalf("%+v %v", res, err)
	}
	if _, err := os.Stat(ImportPath(f.cache)); err == nil {
		t.Fatal("wrote after a late cancel")
	}
}

func TestImportCountsAResumedSessionsRequestOnceAcrossFiles(t *testing.T) {
	f := newFixture(t)
	// the same assistant request id appears in both files (a resumed session copies its messages)
	f.claudeLog("a.jsonl", -3)
	f.claudeLog("b.jsonl", -3)
	// and a request with a fresh id only in b
	writeLines(t, filepath.Join(f.claude, "projects", canaryPath, "b.jsonl"), claudeTurnAt(-2*dayS, "fresh-request", "claude-fixture")...)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("want 2 requests (one shared, one fresh), got %d", r)
	}
}

// Audit D finding 2: a history grant revoked while the import runs stops it before the next log is
// opened, and nothing already read for that source is written; other sources still import.
func TestImportStopsReadingASourceWhoseGrantIsRevokedMidRun(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	f.codexLog("rollout-a.jsonl", -3)
	f.codexLog("rollout-b.jsonl", -2)
	live := both()
	var opened []string
	res, err := Import(context.Background(), f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(),
		Codex: &ImportRoot{Dir: f.home, Background: func(p string) bool { opened = append(opened, filepath.Base(p)); return false }},
		Live:  func() consent.Admission { return *live },
		Progress: func(done, total int) {
			if done == total && total > 0 { // paused before the last codex log opens: the codex grant is revoked
				live = admitted(consent.ScopeClaudeLocalHistory)
			}
		}})
	if err != nil {
		t.Fatal(err)
	}
	if len(opened) != 1 || opened[0] != "rollout-a.jsonl" {
		t.Fatalf("logs opened after the revoke: %v", opened)
	}
	got := map[string]string{}
	for _, s := range res.Sources {
		got[s.Source] = s.Status
	}
	if got["codex"] != StatusNoConsent || got["claude-code"] != StatusImported {
		t.Fatalf("%+v", res.Sources)
	}
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "codex"); r != 0 {
		t.Fatalf("codex rows written after the revoke: %d", r)
	}
	if _, has := l.Coverage["codex"]; has {
		t.Fatal("codex coverage written after the revoke")
	}
	if r, _ := total(l, "claude-code"); r != 1 {
		t.Fatalf("claude import lost: %d", r)
	}
}

// HIST-IMP-12: a log that cannot be read is never marked covered; it is retried alone.
func TestImportRetriesAnUnreadableLogWithoutRecountingTheRest(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	b := f.claudeLog("b.jsonl", -2)
	open := importOpen
	t.Cleanup(func() { importOpen = open })
	importOpen = func(path string) (*os.File, error) { // an injected open error, which root cannot bypass
		if path == b {
			return nil, fs.ErrPermission
		}
		return open(path)
	}
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 1 {
		t.Fatalf("first run: %d", r)
	}
	if c := l.Coverage["claude-code"]; len(c.Retry) != 1 || c.Retry[0].Key != RetryKey(b) {
		t.Fatalf("unreadable log not queued for retry: %+v", c)
	}
	// The retry queue names the log by hash: no path (it can carry a project name) reaches the ledger file.
	if raw, err := os.ReadFile(ImportPath(f.cache)); err != nil || strings.Contains(string(raw), b) || strings.Contains(string(raw), `"path"`) {
		t.Fatalf("ledger holds a path: %s %v", raw, err)
	}
	// still unreadable: stays queued, nothing double counted
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 1 || len(l.Coverage["claude-code"].Retry) != 1 {
		t.Fatalf("second run: %d %+v", r, l.Coverage)
	}
	importOpen = open
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("after restore: %d", r)
	}
	if len(l.Coverage["claude-code"].Retry) != 0 {
		t.Fatalf("retry not cleared: %+v", l.Coverage)
	}
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("recounted: %d", r)
	}
}

// A log queued for retry that the next run also lists (deeper history) is read once, so its owed turns count.
func TestImportRetryWithExtendedDepth(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	// b carries its own request id: a shared id would be deduped across files for another reason.
	b := filepath.Join(f.claude, "projects", canaryPath, "b.jsonl")
	writeLines(t, b, claudeTurnAt(-2*dayS, "other-request-id", "claude-fixture")...)
	os.Chtimes(b, f.now, f.now)
	if err := os.Chmod(b, 0); err != nil {
		t.Fatal(err)
	}
	f.run(30, both())
	if err := os.Chmod(b, 0o644); err != nil {
		t.Fatal(err)
	}
	f.run(60, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 2 {
		t.Fatalf("owed turns lost after a deeper import: %d", r)
	}
	if c := l.Coverage["claude-code"]; len(c.Retry) != 0 {
		t.Fatalf("retry not cleared: %+v", c)
	}
}

// macrevb-874-1 / glm-874-3: a log whose folder cannot be listed is not deleted. Its retry stays owed
// while the folder is unreadable, and the log is read exactly once after the folder is restored. The
// failures are injected (not chmod) so the test means the same when run as root.
func TestImportRetrySurvivesAnUnreadableFolder(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	b := filepath.Join(f.claude, "projects", "synthetic-retry-folder", "b.jsonl")
	if err := os.MkdirAll(filepath.Dir(b), 0o755); err != nil {
		t.Fatal(err)
	}
	writeLines(t, b, claudeTurnAt(-2*dayS, "synthetic-unique-request", "claude-fixture")...)
	dir := filepath.Dir(b)
	unreadable, unlistable := false, false
	t.Cleanup(func() { importWalkDir, importOpen = filepath.WalkDir, os.Open })
	importOpen = func(p string) (*os.File, error) {
		if unreadable && p == b {
			return nil, fs.ErrPermission
		}
		return os.Open(p)
	}
	importWalkDir = func(root string, fn fs.WalkDirFunc) error {
		return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if unlistable && err == nil && d.IsDir() && p == dir {
				if r := fn(p, d, nil); r != nil {
					return r
				}
				if r := fn(p, d, fs.ErrPermission); r != nil {
					return r
				}
				return fs.SkipDir
			}
			return fn(p, d, err)
		})
	}
	retries := func() int { l, _ := LoadImported(f.cache); return len(l.Coverage["claude-code"].Retry) }
	turns := func() int { l, _ := LoadImported(f.cache); n, _ := total(l, "claude-code"); return n }
	unreadable = true
	f.run(30, both())
	if retries() != 1 {
		t.Fatal("precondition: retry not queued")
	}
	unlistable = true
	f.run(30, both())
	if retries() != 1 {
		t.Fatal("retry dropped while its folder is unreadable")
	}
	unreadable, unlistable = false, false
	f.run(30, both())
	if turns() != 2 || retries() != 0 {
		t.Fatalf("restored log: turns=%d want 2, retries=%d", turns(), retries())
	}
	f.run(30, both())
	if turns() != 2 {
		t.Fatal("restored log counted twice")
	}
}

// Post-merge sampling 2026-11-12 (#858): the consent fence around a source's commit, as LocalWrite
// applies it in production (it refuses a source the live consent no longer permits).
func localWriteGuard(live **consent.Admission) func(string, func() error) error {
	return func(tool string, write func() error) error {
		source := "codex"
		if tool == "claude" {
			source = "claude-code"
		}
		if currentEpoch(**live, source) == nil {
			return errors.New("local reader not permitted")
		}
		return write()
	}
}

// Item 1: a source that finished reading, then was revoked and regranted while another source is
// still importing, must not have its rows written back under the revoked epoch.
func TestImportDropsASourceRevokedAndRegrantedBetweenReadAndCommit(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	f.codexLog("rollout-a.jsonl", -3)
	live := both()
	regrant := func() *consent.Admission {
		state := consent.Empty()
		state.StoreEpoch = "0123456789abcdef0123456789abcdef"
		state.Generation = 3
		state.Revoked[consent.ScopeClaudeLocalHistory] = 1
		state.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: t0}
		state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: t0}
		a := consent.NewAdmission(state, consent.Automatic)
		return &a
	}
	res, err := Import(context.Background(), f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(),
		Codex: &ImportRoot{Dir: f.home, Background: func(string) bool { live = regrant(); return false }}, // claude is already read
		Live:  func() consent.Admission { return *live }, Guard: localWriteGuard(&live)})
	if err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "claude-code"); r != 0 {
		t.Fatalf("claude rows written under the revoked epoch: %d (%+v)", r, res.Sources)
	}
	if _, has := l.Coverage["claude-code"]; has {
		t.Fatal("claude coverage written under the revoked epoch")
	}
}

// Item 2: revoking a source that already finished reading must not abort the other source's import.
func TestImportRevokeOfAFinishedSourceDoesNotAbortTheOtherSource(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	f.codexLog("rollout-a.jsonl", -3)
	live := both()
	res, err := Import(context.Background(), f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(),
		Codex: &ImportRoot{Dir: f.home, Background: func(string) bool { live = admitted(consent.ScopeCodexLocalHistory); return false }},
		Live:  func() consent.Admission { return *live }, Guard: localWriteGuard(&live)})
	if err != nil {
		t.Fatalf("one source's revoke aborted the import: %v", err)
	}
	got := map[string]string{}
	for _, s := range res.Sources {
		got[s.Source] = s.Status
	}
	if got["claude-code"] != StatusNoConsent {
		t.Fatalf("%+v", res.Sources)
	}
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "codex"); r != 1 {
		t.Fatalf("codex import lost: %d", r)
	}
	if r, _ := total(l, "claude-code"); r != 0 {
		t.Fatalf("claude rows written after the revoke: %d", r)
	}
}
