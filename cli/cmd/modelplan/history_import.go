// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func historyRepairCmd(stdout, stderr io.Writer, apply bool) int {
	st, err := store.Locate()
	if err == nil {
		home, _ := os.UserHomeDir()
		print := json.NewEncoder(stdout).Encode
		if apply {
			_, err = speed.ApplyUsageRepair(st.Dir, home, func(report speed.UsageRepairReport) error { return print(report) })
		} else {
			var report speed.UsageRepairReport
			report, err = speed.DryRunUsageRepair(st.Dir, home)
			if err == nil {
				err = print(report)
			}
		}
		if err == nil {
			return 0
		}
	}
	fmt.Fprintln(stderr, "Usage repair verification unavailable.")
	return exitErr
}

// historyImportCmd runs `history --import` and `history --remove-imported`: the engine behind the
// first-run import and Settings > Data & Privacy. Interrupting (Ctrl-C) cancels without writing.
func historyImportCmd(stdout, stderr io.Writer, st *store.Store, c common, doImport bool, days int, firstRun bool) int {
	if !doImport {
		if err := speed.RemoveImported(st.Dir); err != nil {
			fmt.Fprintln(stderr, err)
			return exitErr
		}
		if c.json {
			return printJSON(stdout, map[string]any{"schemaVersion": 1, "removed": true})
		}
		fmt.Fprintln(stdout, say(c, "Imported history removed.", "已删除导入的历史。"))
		return 0
	}
	if firstRun && !speed.NeedsAutoImport(st.Dir) {
		if c.json {
			return printJSON(stdout, map[string]any{"schemaVersion": 1, "skipped": "already-ran"})
		}
		return 0
	}
	if firstRun {
		if err := speed.MarkAutoRequested(st.Dir, time.Now()); err != nil {
			fmt.Fprintln(stderr, err)
			return exitErr
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	allow := manualImport
	if firstRun {
		allow = automaticImport(nil)
	}
	opts := importOptions(st, days, firstRun, time.Now(), allow)
	res, err := speed.Import(ctx, st.Dir, opts)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return exitErr
	}
	if c.json {
		return printJSON(stdout, map[string]any{"schemaVersion": 1, "days": res.Days, "cancelled": res.Cancelled, "sources": res.Sources, "file": speed.ImportPath(st.Dir)})
	}
	if res.Cancelled {
		fmt.Fprintln(stdout, say(c, "Import cancelled; nothing was changed.", "导入已取消，未做任何改动。"))
		return 0
	}
	for _, s := range res.Sources {
		printImportSource(stdout, c, s)
	}
	return 0
}

func printImportSource(stdout io.Writer, c common, s speed.SourceResult) {
	if s.Status != speed.StatusIncomplete {
		fmt.Fprintf(stdout, "%s: %s (%d turns)\n", s.Source, s.Status, s.Turns)
		return
	}
	reason := say(c, "Some sessions could not be read. Run modelplan history --import to try again.",
		"有些会话读不出来。请运行“modelplan history --import”再试。")
	switch s.Reason {
	case speed.IncompleteListing:
		reason = say(c, "Some session folders could not be opened. Run modelplan history --import to try again.",
			"有些会话文件夹打不开。请运行“modelplan history --import”再试。")
	case speed.IncompleteMigration:
		reason = say(c, "Older days without sessions keep their old numbers. Nothing to do.",
			"找不到会话的旧日期保留原数字，无需操作。")
	}
	fmt.Fprintf(stdout, "%s: %s\n", s.Source, reason)
}

func say(c common, en, zh string) string {
	if c.lang == "en" {
		return en
	}
	return zh
}

// importOptions: the roots of the tools admitted by allow, each write under the consent fence. A
// tool without it gets no root and is reported as skipped.
func importOptions(st *store.Store, days int, auto bool, now time.Time, allow func(tool string) bool) speed.ImportOptions {
	home, _ := os.UserHomeDir()
	labelsFile := speed.ProjectLabelsFile(home)
	opts := speed.ImportOptions{Days: days, Now: now, Auto: auto,
		Guard: guardLocalWrite, NoProjectNames: !speed.ProjectLabels(labelsFile), ProjectLabelsFile: labelsFile}
	if allow("claude") {
		home, _ := os.UserHomeDir()
		dir := os.Getenv("CLAUDE_CONFIG_DIR")
		if dir == "" {
			dir = filepath.Join(home, ".claude")
		}
		opts.Claude = &speed.ImportRoot{Dir: dir}
	}
	if allow("codex") {
		opts.Codex = &speed.ImportRoot{Dir: quotaPaths(st).CodexHome, Background: func(p string) bool { return quota.Background(quota.ThreadOrigin(p), "") }}
	}
	if allow("zai") {
		home, _ := os.UserHomeDir()
		opts.ZCode = &speed.ImportRoot{Dir: speed.ZCodeDB(home)}
	}
	return opts
}

// manualImport: an explicit "Import" reads every tool whose history the consent in force allows.
func manualImport(tool string) bool { return consent.Allowed(tool, consent.Local) }

// recordedHistoryGrant: the user answered this tool's history scope with an allow that is in
// force. Automatic imports (first run, launch retry) read only such tools, never a default-on
// scope nobody answered (glm-967-1).
func recordedHistoryGrant(a consent.Admission, tool string) bool {
	scope := map[string]string{"claude": consent.ScopeClaudeLocalHistory, "codex": consent.ScopeCodexLocalHistory, "zai": consent.ScopeZaiLocalHistory}[tool]
	s := a.State()
	r, decided := s.Scopes[scope]
	return scope != "" && decided && r.Allowed && s.AllowsScope(scope, a.Mode())
}

// automaticImport admits the tools with a recorded grant, and, when only is set, only those.
func automaticImport(only map[string]bool) func(string) bool {
	a := consent.Capture()
	return func(tool string) bool { return recordedHistoryGrant(a, tool) && (only == nil || only[tool]) }
}

// owedHistoryTools: the consent tools the engine still owes an import (speed.OwedSources), by
// consent tool name; empty when nothing is owed (G3-112).
func owedHistoryTools(cache string) map[string]bool {
	owed := map[string]bool{}
	for _, source := range speed.OwedSources(cache, consent.Capture()) {
		owed[toolid.Canonical(source)] = true
	}
	return owed
}

// importEngine adapts the importer to the app-server's history/import_* methods.
type importEngine struct{ st *store.Store }

func (e importEngine) Run(ctx context.Context, days int, firstRun bool, progress func(done, total int)) ([]wire.HistoryImportSource, error) {
	if firstRun && !speed.NeedsAutoImport(e.st.Dir) {
		return []wire.HistoryImportSource{}, nil
	}
	if firstRun {
		if err := speed.MarkAutoRequested(e.st.Dir, time.Now()); err != nil {
			return nil, err
		}
	}
	allow := manualImport
	if firstRun {
		allow = automaticImport(nil)
	}
	return e.run(ctx, importOptions(e.st, days, firstRun, time.Now(), allow), progress)
}

// RunOwed imports what the engine still owes (failed, interrupted, withdrawn, or cleared and
// granted again): only those sources, and only under a recorded grant (G3-112).
// Each attempt is recorded first (backoff and cap in speed.OwedSourcesAt), and logs are read with
// a pause between them: the retry is a light background read that never disturbs (owner
// condition, 2026-11-14). It opens local logs only and launches no tool.
func (e importEngine) RunOwed(ctx context.Context, days int, progress func(done, total int)) ([]wire.HistoryImportSource, error) {
	owed := owedHistoryTools(e.st.Dir)
	var sources []string
	for _, source := range []string{"claude-code", "codex", "zcode"} {
		if owed[toolid.Canonical(source)] {
			sources = append(sources, source)
		}
	}
	if err := speed.MarkOwedAttempt(e.st.Dir, sources, consent.Capture(), time.Now()); err != nil {
		return nil, err
	}
	opts := importOptions(e.st, days, true, time.Now(), automaticImport(owed))
	opts.Pause = owedImportPause
	return e.run(ctx, opts, progress)
}

// The retry's pacing: it waits after launch and after a grant, and yields between logs.
const (
	owedLaunchDelay = 10 * time.Second
	owedGrantDelay  = 2 * time.Second
	owedImportPause = 20 * time.Millisecond
)

// An automatic import (the first run after Done, an owed retry) is a low-priority background read:
// after each log it rests autoImportRest times as long as that log took, so it uses about a
// seventh of one core however large the history is (first-run-cpu-throttle: the owner's rule is a
// 10 s mean under 35 % on an M1 Air). An import the user starts in Settings runs at full speed.
const (
	autoImportRest    = 6
	autoImportRestMax = 2 * time.Second
)

// pacedImport wraps an import's progress callback, which the importer calls from its own
// goroutine before each log, with the rest that paces the reads. A cancel ends a rest at once.
func pacedImport(ctx context.Context, progress func(done, total int), rest int, most time.Duration) func(done, total int) {
	var last time.Time
	return func(done, total int) {
		if progress != nil {
			progress(done, total)
		}
		if !last.IsZero() {
			timer := time.NewTimer(min(time.Since(last)*time.Duration(rest), most))
			select {
			case <-ctx.Done():
			case <-timer.C:
			}
			timer.Stop()
		}
		last = time.Now()
	}
}

// NextOwedAt: when the next owed retry is due (the running engine wakes for it).
func (e importEngine) NextOwedAt(now time.Time) (time.Time, bool) {
	return speed.NextOwedAt(e.st.Dir, consent.Capture(), now)
}

// CancelOwed: the user cancelled an import; no automatic import starts again under the current
// grants. A failure to record it is left to the in-memory stop (Cancel already stopped the timers).
func (e importEngine) CancelOwed() { _ = speed.MarkOwedCancelled(e.st.Dir, consent.Capture()) }

// Owed: some history source is owed an import (see RunOwed).
func (e importEngine) Owed() bool { return len(owedHistoryTools(e.st.Dir)) > 0 }

func (e importEngine) run(ctx context.Context, opts speed.ImportOptions, progress func(done, total int)) ([]wire.HistoryImportSource, error) {
	opts.Progress = progress
	if opts.Auto {
		opts.Progress = pacedImport(ctx, progress, autoImportRest, autoImportRestMax)
	}
	res, err := speed.Import(ctx, e.st.Dir, opts)
	if err == nil && res.Cancelled {
		err = context.Canceled // nothing was written
	}
	out := make([]wire.HistoryImportSource, 0, len(res.Sources))
	for _, s := range res.Sources {
		out = append(out, wire.HistoryImportSource{Source: s.Source, Status: wire.HistoryImportSourceStatus(s.Status), Reason: s.Reason, Turns: s.Turns})
	}
	return out, err
}

func (e importEngine) State() wire.HistoryImportStatus {
	s := speed.ImportStatus(e.st.Dir)
	out := wire.HistoryImportStatus{FirstRunDone: s.AutoRan, ImportedRows: s.Rows, Coverage: []wire.HistoryImportCoverage{}}
	for _, c := range s.Coverage {
		out.Coverage = append(out.Coverage, wire.HistoryImportCoverage{Source: c.Source, From: c.From, Through: c.Through, Rows: c.Rows})
	}
	return out
}

func (e importEngine) Remove() error { return speed.RemoveImported(e.st.Dir) }

// guardLocalWrite is consent.LocalWrite that waits a few seconds when another reader holds the
// admission lock (the running engine's own observers do, for a moment).
func guardLocalWrite(tool string, write func() error) error {
	var err error
	for i := 0; i < 50; i++ {
		if err = consent.LocalWrite(tool, write); !errors.Is(err, consent.ErrBusy) {
			return err
		}
		time.Sleep(100 * time.Millisecond)
	}
	return err
}

var (
	_ appserver.OwedRunner    = importEngine{}
	_ appserver.OwedScheduler = importEngine{}
)
