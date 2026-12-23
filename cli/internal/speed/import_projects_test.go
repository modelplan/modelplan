// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// HIST-IMP-10 (D168): imported history keeps the project folder name per day, nothing above it.

const secretCwd = "/Users/alice-SECRET-HOME/clients/acme-SECRET-CLIENT/widgets"

// claudeLogIn writes a transcript whose prompts record the working directory cwd.
func (f *fixture) claudeLogIn(name, cwd string, offsets ...float64) {
	var lines []string
	for i, o := range offsets {
		pair := claudeTurnAt(o*dayS, fmt.Sprintf("%s-%s-%d", canaryID, name, i), "claude-fixture")
		pair[0] = strings.Replace(pair[0], `"type":"user"`, `"cwd":"`+cwd+`","type":"user"`, 1)
		lines = append(lines, pair...)
	}
	p := filepath.Join(f.claude, "projects", canaryPath, name)
	writeLines(f.t, p, lines...)
	os.Chtimes(p, f.now, f.now)
}

func projectOf(l ImportLedger, day, source, name string) (ImportProject, bool) {
	for _, p := range l.Projects {
		if p.Day == day && p.Source == source && p.Name == name {
			return p, true
		}
	}
	return ImportProject{}, false
}

func TestImportKeepsOnlyTheLastPathComponent(t *testing.T) {
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	f.codexLog("rollout-a.jsonl", -2)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if _, ok := projectOf(l, day(t0.Add(-3*24*time.Hour)), "claude-code", "widgets"); !ok {
		t.Fatalf("folder name missing: %+v", l.Projects)
	}
	if _, ok := projectOf(l, day(t0.Add(-2*24*time.Hour)), "codex", "codex-proj"); !ok {
		t.Fatalf("codex folder name missing: %+v", l.Projects)
	}
	b, _ := os.ReadFile(ImportPath(f.cache))
	for _, c := range []string{"SECRET-HOME", "SECRET-CLIENT", "clients", "/Users", canaryParent, canaryPath, canaryPrompt, canaryID, ".jsonl"} {
		if strings.Contains(string(b), c) {
			t.Fatalf("ledger holds %q: %s", c, b)
		}
	}
}

func TestFolderNameRejectsWhatIsNotAFolder(t *testing.T) {
	for in, want := range map[string]string{
		secretCwd: "widgets", "/a/b/": "b", "/": "", "": "", "relative/dir": "", "/a/b\nc": "", "/a/\x00b": "",
	} {
		if got := FolderName(in); got != want {
			t.Fatalf("FolderName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestImportSumsProjectsPerDay(t *testing.T) {
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3, -2.9, -2)
	f.claudeLogIn("b.jsonl", "/x/other", -3)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	d3, d2 := day(t0.Add(-3*24*time.Hour)), day(t0.Add(-2*24*time.Hour))
	if p, ok := projectOf(l, d3, "claude-code", "widgets"); !ok || p.Turns != 2 || p.ObservedOutputTokens != 800 {
		t.Fatalf("widgets day -3: %+v", p)
	}
	if p, ok := projectOf(l, d2, "claude-code", "widgets"); !ok || p.Turns != 1 || p.ObservedOutputTokens != 400 {
		t.Fatalf("widgets day -2: %+v", p)
	}
	if p, ok := projectOf(l, d3, "claude-code", "other"); !ok || p.Turns != 1 {
		t.Fatalf("other: %+v", p)
	}
	if len(l.Projects) != 3 {
		t.Fatalf("one entry per day and project: %+v", l.Projects)
	}
	f.run(30, both()) // an import again adds nothing
	l2, _ := LoadImported(f.cache)
	if len(l2.Projects) != 3 {
		t.Fatalf("doubled: %+v", l2.Projects)
	}
}

func TestImportKeepsNoNamesWhenProjectLabelsAreOff(t *testing.T) {
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	if _, err := Import(context.Background(), f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(), NoProjectNames: true}); err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(f.cache)
	if len(l.Projects) != 0 || len(l.Rows) == 0 || l.Coverage["claude-code"].ProjectsVersion != projectsVersion {
		t.Fatalf("%+v", l)
	}
}

func TestRemoveImportedDeletesTheProjectNames(t *testing.T) {
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	if _, err := Import(context.Background(), f.cache, ImportOptions{Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(), Auto: true}); err != nil {
		t.Fatal(err)
	}
	if l, _ := LoadImported(f.cache); len(l.Projects) == 0 {
		t.Fatal("nothing to remove")
	}
	if err := RemoveImported(f.cache); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(ImportPath(f.cache)); strings.Contains(string(b), "widgets") {
		t.Fatalf("project name survived the removal: %s", b)
	}
	if l, _ := LoadImported(f.cache); len(l.Projects) != 0 {
		t.Fatalf("%+v", l.Projects)
	}
}

func TestTurningProjectLabelsOffDeletesImportedNamesNotRows(t *testing.T) {
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	f.run(30, both())
	if err := SetProjectLabels(filepath.Join(t.TempDir(), "labels.json"), f.cache, false); err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(f.cache)
	if len(l.Projects) != 0 || len(l.Rows) == 0 {
		t.Fatalf("%+v", l)
	}
}

// An import made before project names were kept is read once more, within its granted span, and not
// again after that.
func TestImportRescansAnOlderImportOnce(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("old.jsonl", -3)
	f.claudeLogIn("a.jsonl", secretCwd, -2)
	adm := both()
	f.run(30, adm)
	// Make it look like an earlier build's import: no names, no projects version.
	l, _ := LoadImported(f.cache)
	rows := total2(l)
	span := l.Coverage["claude-code"]
	span.ProjectsVersion, l.Projects = 0, nil
	l.Coverage["claude-code"] = span
	at := f.now
	l.AutoRan = &at
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	if owed := OwedSourcesAt(f.cache, *adm, f.now); len(owed) != 1 || owed[0] != "claude-code" {
		t.Fatalf("the rescan is owed once: %v", owed)
	}
	f.run(30, adm)
	l, _ = LoadImported(f.cache)
	if len(l.Projects) == 0 || l.Coverage["claude-code"].ProjectsVersion != projectsVersion {
		t.Fatalf("not rescanned: %+v", l)
	}
	if got := total2(l); got != rows {
		t.Fatalf("rows changed by the rescan: %d != %d", got, rows)
	}
	if owed := OwedSourcesAt(f.cache, *adm, f.now); len(owed) != 0 {
		t.Fatalf("the rescan runs once: still owed %v", owed)
	}
	// A second run reads nothing: with the log gone, the names stay.
	os.RemoveAll(filepath.Join(f.claude, "projects"))
	f.run(30, adm)
	if l2, _ := LoadImported(f.cache); len(l2.Projects) != len(l.Projects) {
		t.Fatalf("rescanned twice: %+v", l2.Projects)
	}
}

func TestProjectRescanPreservesUsageWhenLogsDisappear(t *testing.T) {
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	want := total2(l)
	coverage := l.Coverage["claude-code"]
	coverage.ProjectsVersion = 0
	l.Coverage["claude-code"] = coverage
	l.Projects = nil
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(f.claude, "projects")); err != nil {
		t.Fatal(err)
	}
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if want == 0 || total2(l) != want || l.Coverage["claude-code"].ProjectsVersion != projectsVersion {
		t.Fatalf("migration lost established usage: %+v", l)
	}
}

func TestImportRechecksProjectLabelsBeforeCommit(t *testing.T) {
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	file := filepath.Join(t.TempDir(), "labels.json")
	_, err := Import(context.Background(), f.cache, ImportOptions{
		Days: 30, Claude: &ImportRoot{Dir: f.claude}, Now: f.now, Admission: both(),
		ProjectLabelsFile: file, Guard: func(_ string, write func() error) error {
			if err := SetProjectLabels(file, f.cache, false); err != nil {
				return err
			}
			return write()
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(f.cache)
	if len(l.Projects) != 0 || total2(l) == 0 {
		t.Fatalf("labels-off commit: %+v", l)
	}
}

func total2(l ImportLedger) (n int) {
	for _, r := range l.Rows {
		n += r.ObservedRequests
	}
	return
}

func TestImportedProjectsFeedTheRankingBeforeTheLiveDays(t *testing.T) {
	cache := t.TempDir()
	a := both()
	epoch := currentEpoch(*a, "claude-code")
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local)
	imp := ImportLedger{SchemaVersion: 1, Projects: []ImportProject{
		{Day: "2026-11-18", Source: "claude-code", Name: "widgets", ObservedOutputTokens: 300, Turns: 1, GrantEpoch: epoch},
		{Day: "2026-11-17", Source: "claude-code", Name: "docs", ObservedOutputTokens: 100, Turns: 1, GrantEpoch: epoch},
		{Day: "2026-11-19", Source: "claude-code", Name: "live-day", ObservedOutputTokens: 900, Turns: 1, GrantEpoch: epoch},
		{Day: "2026-11-18", Source: "claude-code", Name: "stale", ObservedOutputTokens: 900, Turns: 1, GrantEpoch: &GrantEpoch{StoreEpoch: "other"}},
	}}
	live := PerfView{OK: true, Ledger: PerfLedger{Rows: []PerfRow{{Day: "2026-11-19", Source: "claude-code"}}}}
	ps := live.ImportedProjects(imp, *a)
	if len(ps) != 2 {
		t.Fatalf("only admitted days before the first live day count: %+v", ps)
	}
	r := (PerfView{Now: now}).Projects().WithImportedProjects(cache, now, ps, nil)
	top := r.Recent7d.Top
	if len(top) != 2 || *top[0].Label != "widgets" || top[0].Share != 0.75 || *top[1].Label != "docs" || top[1].Share != 0.25 {
		t.Fatalf("%+v", top)
	}
	if top[0].Ref == "" || strings.Contains(top[0].Ref, "widgets") {
		t.Fatalf("ref: %q", top[0].Ref)
	}
}

// Names alone must not make the file unreadable: their bytes are pruned too, and the usage rows stay.
func TestPruneShrinksProjectEntriesToTheByteLimit(t *testing.T) {
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local)
	led := ImportLedger{Coverage: map[string]Span{}}
	led.Rows = []PerfRow{{Day: day(now), Source: "claude", Model: "claude-fixture", ObservedRequests: 1, ObservedOutputTokens: 10}}
	name := strings.Repeat("&", maxFolderName-1)
	for i := 0; i < maxImportProjects; i++ {
		led.Projects = append(led.Projects, ImportProject{Day: day(now), Source: "claude",
			Name: fmt.Sprintf("%s%d", name[:maxFolderName-6], i), ObservedOutputTokens: 1, Turns: 1})
	}
	if b, _ := json.Marshal(led); len(b) < maxFile {
		t.Fatalf("fixture too small to prove the limit: %d bytes", len(b))
	}
	led.prune(now)
	b, _ := json.Marshal(led)
	if len(b) >= maxFile {
		t.Fatalf("the pruned ledger is still %d bytes, the loader refuses %d", len(b), maxFile)
	}
	if len(led.Rows) != 1 || len(led.Projects) == 0 {
		t.Fatalf("pruning kept %d usage rows and %d project entries; the rows must stay", len(led.Rows), len(led.Projects))
	}
}

// A names-only rescan that cannot read a log must stay owed, so a later import retries it.
func TestFailedNamesOnlyRescanStaysOwed(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file permissions do not stop root")
	}
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	adm := both()
	f.run(30, adm)
	l, _ := LoadImported(f.cache)
	coverage := l.Coverage["claude-code"]
	coverage.ProjectsVersion = 0
	l.Coverage["claude-code"], l.Projects = coverage, nil
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(f.claude, "projects", canaryPath, "a.jsonl")
	if err := os.Chmod(log, 0); err != nil {
		t.Fatal(err)
	}
	f.run(30, adm)
	if l, _ = LoadImported(f.cache); l.Coverage["claude-code"].ProjectsVersion != 0 || len(l.Projects) != 0 {
		t.Fatalf("a failed read finished the migration: %+v", l.Coverage["claude-code"])
	}
	if err := os.Chmod(log, 0o644); err != nil {
		t.Fatal(err)
	}
	f.run(30, adm)
	if l, _ = LoadImported(f.cache); l.Coverage["claude-code"].ProjectsVersion != projectsVersion || len(l.Projects) == 0 {
		t.Fatalf("the retry did not recover the names: %+v", l)
	}
}

// A rescan that read one log twice (once in a failed run, once in the retry) counts it once.
func TestRepeatedNamesRescanDoesNotCountAReadableLogTwice(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file permissions do not stop root")
	}
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	f.claudeLogIn("b.jsonl", secretCwd, -2)
	adm := both()
	f.run(30, adm)
	l, _ := LoadImported(f.cache)
	var tokens int64
	var turns int
	for _, p := range l.Projects {
		tokens, turns = tokens+p.ObservedOutputTokens, turns+p.Turns
	}
	if tokens == 0 || turns == 0 {
		t.Fatalf("the fixture recorded no project sums: %+v", l.Projects)
	}
	coverage := l.Coverage["claude-code"]
	coverage.ProjectsVersion = 0
	l.Coverage["claude-code"], l.Projects = coverage, nil
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	broken := filepath.Join(f.claude, "projects", canaryPath, "b.jsonl")
	for i := 0; i < 2; i++ { // two failed retries must not inflate what the readable log gave
		if err := os.Chmod(broken, 0); err != nil {
			t.Fatal(err)
		}
		f.run(30, adm)
	}
	if err := os.Chmod(broken, 0o644); err != nil {
		t.Fatal(err)
	}
	f.run(30, adm)
	l, _ = LoadImported(f.cache)
	var gotTokens int64
	var gotTurns int
	for _, p := range l.Projects {
		gotTokens, gotTurns = gotTokens+p.ObservedOutputTokens, gotTurns+p.Turns
	}
	if gotTokens != tokens || gotTurns != turns || l.Coverage["claude-code"].ProjectsVersion != projectsVersion {
		t.Fatalf("project sums %d tokens, %d turns, want %d, %d (version %d)", gotTokens, gotTurns, tokens, turns,
			l.Coverage["claude-code"].ProjectsVersion)
	}
}

// A folder that cannot be listed must not finish the names migration, and the retry then recovers the names.
func TestUnlistedFolderKeepsTheNamesMigrationOwed(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file permissions do not stop root")
	}
	f := newFixture(t)
	f.claudeLogIn("a.jsonl", secretCwd, -3)
	adm := both()
	f.run(30, adm)
	l, _ := LoadImported(f.cache)
	coverage := l.Coverage["claude-code"]
	coverage.ProjectsVersion = 0
	l.Coverage["claude-code"], l.Projects = coverage, nil
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(f.claude, "projects", canaryPath)
	if err := os.Chmod(dir, 0); err != nil {
		t.Fatal(err)
	}
	f.run(30, adm)
	l, _ = LoadImported(f.cache)
	os.Chmod(dir, 0o755)
	if l.Coverage["claude-code"].ProjectsVersion != 0 {
		t.Fatalf("an unlisted folder finished the migration: %+v", l.Coverage["claude-code"])
	}
	f.run(30, adm)
	if l, _ = LoadImported(f.cache); l.Coverage["claude-code"].ProjectsVersion != projectsVersion || len(l.Projects) == 0 {
		t.Fatalf("the retry did not recover the names: %+v", l)
	}
}

// Names leave with the usage days that the row limit drops, so a later import cannot add them twice.
func TestPruneDropsProjectEntriesOfUncoveredDays(t *testing.T) {
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local)
	older, newer := day(now.AddDate(0, 0, -3)), day(now.AddDate(0, 0, -2))
	led := ImportLedger{Coverage: map[string]Span{"claude-code": {From: dayStart(mustDay(older)), Through: now}}}
	led.Rows = append(led.Rows, PerfRow{Day: older, Source: "claude-code", Model: "m-old", ObservedRequests: 1})
	for i := 0; i < maxRows; i++ {
		led.Rows = append(led.Rows, PerfRow{Day: newer, Source: "claude-code", Model: fmt.Sprintf("m%d", i), ObservedRequests: 1})
	}
	led.Projects = []ImportProject{
		{Day: older, Source: "claude-code", Name: "widgets", ObservedOutputTokens: 400, Turns: 1},
		{Day: newer, Source: "claude-code", Name: "widgets", ObservedOutputTokens: 100, Turns: 1},
	}
	led.prune(now)
	if len(led.Rows) != maxRows || day(led.Coverage["claude-code"].From) != newer {
		t.Fatalf("the fixture did not drop the older day: %d rows, covered from %v", len(led.Rows), led.Coverage["claude-code"].From)
	}
	if len(led.Projects) != 1 || led.Projects[0].Day != newer {
		t.Fatalf("project entries of an uncovered day were kept: %+v", led.Projects)
	}
}

// Imported tokens of turns without a working directory stay in the share denominator, as for live sessions.
func TestImportedSharesCountTokensWithoutAFolder(t *testing.T) {
	cache := t.TempDir()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local)
	ps := []ImportProject{{Day: "2026-11-18", Source: "claude-code", Name: "widgets", ObservedOutputTokens: 100, Turns: 1}}
	rows := []PerfRow{{Day: "2026-11-18", Source: "claude-code", ObservedOutputTokens: 1000}}
	w := (PerfView{Now: now}).Projects().WithImportedProjects(cache, now, ps, rows).Recent7d
	if w.TotalObservedOutputTokens != 1000 || w.UnattributedOutputTokens != 900 {
		t.Fatalf("total %d, unattributed %d; want 1000 and 900", w.TotalObservedOutputTokens, w.UnattributedOutputTokens)
	}
	if len(w.Top) != 1 || w.Top[0].Share != 0.1 {
		t.Fatalf("the folder's share must be 10%%: %+v", w.Top)
	}
	// Usage with no named folder at all still counts as unattributed.
	if w := (PerfView{Now: now}).Projects().WithImportedProjects(cache, now, nil, rows).Recent7d; w.TotalObservedOutputTokens != 1000 || w.UnattributedOutputTokens != 1000 {
		t.Fatalf("unnamed imported usage: %+v", w)
	}
}

// Imported names follow the live resolver's rules (D470): no home, account, temp or id-like name is kept, a
// linked worktree counts under its repository and a generic checkout takes its origin's name.
func TestImportedNamesFollowTheLiveNamingRules(t *testing.T) {
	f := newFixture(t)
	root := t.TempDir()
	home := filepath.Join(root, "alice-account")
	t.Setenv("HOME", home)
	mk := func(path, content string) {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	dir := func(parts ...string) string {
		d := filepath.Join(parts...)
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
		return d
	}
	repo := filepath.Join(root, "repos", "widgets")
	dir(repo, ".git")
	worktree := dir(root, "trees", "feature-x")
	mk(filepath.Join(repo, ".git", "worktrees", "feature-x", "commondir"), "../..\n")
	mk(filepath.Join(worktree, ".git"), "gitdir: "+filepath.Join(repo, ".git", "worktrees", "feature-x")+"\n")
	checkout := filepath.Join(root, "checkouts", "src")
	mk(filepath.Join(checkout, ".git", "config"), "[remote \"origin\"]\n\turl = git@example.com:acme/gadgets.git\n")
	// A temp base folder that happens to hold a .git is still no project.
	scratch := dir(root, "scratch")
	dir(scratch, ".git")
	t.Setenv("TMPDIR", scratch)
	cwds := []string{dir(home), dir(home, "Desktop"), "/tmp", scratch, dir(root, "3f2b8c1e-1111-2222-3333-444455556666"),
		"/srv/gone/deadbeefcafe", "/srv/gone/alice-account", worktree, checkout}
	for i, cwd := range cwds {
		f.claudeLogIn(fmt.Sprintf("s%d.jsonl", i), cwd, -3)
	}
	adm := both()
	f.run(30, adm)
	l, _ := LoadImported(f.cache)
	got := map[string]int{}
	for _, p := range l.Projects {
		got[p.Name] += p.Turns
	}
	if !reflect.DeepEqual(got, map[string]int{"widgets": 1, "gadgets": 1}) {
		t.Fatalf("kept names: %v", got)
	}
	// Nothing learned from the import is written beside imported.json, which is what Remove deletes.
	if _, err := os.Stat(rememberPath(f.cache)); !os.IsNotExist(err) {
		t.Fatalf("the import persisted worktree labels: %v", err)
	}
	live := projector(f.cache, true)
	for _, cwd := range cwds {
		if _, label := live("claude-code", cwd, nativeProject{}); label != "" && got[label] == 0 {
			t.Fatalf("the live label %q of %s is not the imported name: %v", label, cwd, got)
		}
	}

	// An import named under the older rule is read once more and its wrong names go.
	span := l.Coverage["claude-code"]
	span.ProjectsVersion = 1
	l.Coverage["claude-code"] = span
	l.Projects = append(l.Projects, ImportProject{Day: day(span.From), Source: "claude-code", Name: "alice-account",
		ObservedOutputTokens: 1, Turns: 1, GrantEpoch: l.Projects[0].GrantEpoch})
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	f.run(30, adm)
	l, _ = LoadImported(f.cache)
	b, _ := json.Marshal(l.Projects)
	if strings.Contains(string(b), "alice-account") || len(l.Projects) != 2 || l.Coverage["claude-code"].ProjectsVersion != projectsVersion {
		t.Fatalf("the rescan kept an old name: %s (version %d)", b, l.Coverage["claude-code"].ProjectsVersion)
	}
}

// Unnamed imported usage lowers the shares of the live projects too.
func TestUnnamedImportedUsageRecomputesLiveShares(t *testing.T) {
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local)
	label := "widgets"
	live := ProjectRanking{Recent7d: ProjectWindow{TotalObservedOutputTokens: 100,
		Top: []RankedProject{{Ref: "r", Label: &label, ObservedOutputTokens: 100, Share: 1}}}}
	rows := []PerfRow{{Day: "2026-11-18", Source: "claude-code", ObservedOutputTokens: 900}}
	w := live.WithImportedProjects(t.TempDir(), now, nil, rows).Recent7d
	if w.TotalObservedOutputTokens != 1000 || len(w.Top) != 1 || w.Top[0].Share != 0.1 {
		t.Fatalf("total %d, top %+v; want 1000 and a 10%% share", w.TotalObservedOutputTokens, w.Top)
	}
	if live.Recent7d.Top[0].Share != 1 {
		t.Fatal("the live ranking passed in was changed")
	}
}

// A live project below the top ten can enter the ranking after its imported totals are added.
func TestImportedProjectsMergeBeforeRankingCut(t *testing.T) {
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.Local)
	v := PerfView{Now: now, OK: true}
	for i := 0; i < 11; i++ {
		v.Ledger.Sessions = append(v.Ledger.Sessions, PerfSession{
			ProjectRef: fmt.Sprintf("ref-%d", i), ProjectLabel: fmt.Sprintf("project-%d", i),
			LastAt: now, Days: []SessionDay{{Day: "2026-11-20", ObservedOutputTokens: int64(190 - 10*i)}},
		})
	}
	live := v.Projects()
	ps := []ImportProject{{Day: "2026-11-18", Name: "project-10", ObservedOutputTokens: 20}}
	rows := []PerfRow{{Day: "2026-11-18", ObservedOutputTokens: 20}}
	merged := live.WithImportedProjects(t.TempDir(), now, ps, rows)
	for _, w := range []ProjectWindow{merged.Recent7d, merged.Recent30d} {
		if w.Projects != 11 {
			t.Errorf("Projects = %d, want 11", w.Projects)
		}
		if len(w.Top) != 10 {
			t.Fatalf("Top length = %d, want 10", len(w.Top))
		}
		matches := 0
		for _, p := range w.Top {
			if p.Label != nil && *p.Label == "project-10" {
				matches++
				if p.Ref != "ref-10" || p.ObservedOutputTokens != 110 || p.Sessions != 1 {
					t.Errorf("merged project = %+v, want live ref, 110 tokens and one session", p)
				}
			}
		}
		if matches != 1 {
			t.Errorf("project-10 appears %d times in merged top ten, want once", matches)
		}
	}
	if live.Recent7d.Projects != 11 || len(live.Recent7d.Top) != 10 || live.Recent7d.Top[9].Ref != "ref-9" {
		t.Fatalf("live ranking = %+v", live.Recent7d)
	}
}
