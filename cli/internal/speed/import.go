// SPDX-License-Identifier: MIT
package speed

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/klauspost/compress/zstd"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/historysource"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// CodexImportDirs are the Codex stores the import reads under CODEX_HOME; diagnostics detect the same list.
var CodexImportDirs = []string{"sessions", "archived_sessions"}

// The history importer reads the Claude Code and Codex logs written before the live observers
// started, so a later slice can fill charts and the effort suggestion from day one (the cockpit's 7- and 30-day views read it back through speed.PerfView.ImportedRows). It reads what the live
// parsers read (timestamps, token counts, model, effort, speed mode) and nothing else: never a
// prompt, reply, tool input or output, full path or id. Only the project folder name is kept when labels are on. Its ledger is <cache>/observed/
// imported.json; every row in it carries origin "import" and a per-source coverage span. It is
// local only, read-only on the logs and stopped by MODELPLAN_HISTORY=off.
//
// Dedupe: a turn belongs to the span its start time falls in, and the importer never counts a turn
// outside the part of the timeline a source has not covered yet. It stops at the live ledger's
// start (perf.json since): live observers count turns that start at or after it, the importer the
// ones before, so a re-import, an import then live reads and live reads then an import never count
// a turn twice. Quota cycles are not reconstructed: logs hold no meter readings.

const (
	OriginImport      = "import"
	ImportDefaultDays = 30
	ImportMaxDays     = LongDays

	StatusImported      = "imported"
	StatusNoConsent     = "skipped_no_consent"
	StatusNothing       = "nothing_found"
	StatusIncomplete    = "incomplete"
	IncompleteListing   = "listing"
	IncompleteRead      = "read"
	IncompleteMigration = "migration"
	StatusOff           = "off"
	maxImportFiles      = 200000
	importCancelEvery   = 512 // lines between cancel checks
)

// Span is the part of the timeline one source's imported rows cover: turns that started in
// [From, Through).
type Span struct {
	// A partially retained day cannot be replayed into its surviving aggregates.
	PartialDay        string    `json:"partialDay,omitempty"`
	AccountingVersion int       `json:"accountingVersion,omitempty"`
	From              time.Time `json:"from"`
	Through           time.Time `json:"through"`
	// Epoch: the grant the span was imported under. After a revoke and a new grant the span no
	// longer counts and the source is read again.
	Epoch *GrantEpoch `json:"epoch,omitempty"`
	// Retry: logs inside the span that could not be read. The span still counts as covered, but
	// each of these files is read again, alone, on the next import (HIST-IMP-12).
	Retry []RetryFile `json:"retry,omitempty"`
	// Archived: the Codex span also covers archived threads (archived_sessions). An older span
	// without it is imported again from both folders, replacing its rows (glm-967-2).
	Archived bool `json:"archived,omitempty"`
	// Background: the Codex span also covers the usage of the threads Codex runs by itself. An older
	// span without it reads those threads alone once more, within the range already granted (#2660).
	Background bool `json:"background,omitempty"`
	// Subagents: the Claude Code span also covers the usage in subagents' own logs. An older span
	// without it reads its logs once more for that alone, within the range already granted (#4282).
	Subagents bool `json:"subagents,omitempty"`
	// SubagentsOpen: the ID of the records kept for a count of subagents that some log still lacks.
	SubagentsOpen string `json:"subagentsOpen,omitempty"`
	// Complete: an import of the source finished under Epoch, also when the eligible interval was
	// empty (the live ledger or a clear already reaches back past it), so there is no From.
	Complete bool `json:"complete,omitempty"`
	// ProjectsVersion: projectsVersion once the span was read with project names under the live naming rules (HIST-IMP-10, D168). A span
	// without it is read once more in the background, within the range already granted.
	ProjectsVersion int `json:"projectsVersion,omitempty"`
}

// RetryFile is one log whose read failed and the turn spans it still owes.
type RetryFile struct {
	// Key identifies the log by a hash of its path; the ledger never holds a path (it can carry a project name). The
	// path itself lives only in memory and is found again by hash on the next import.
	Key   string `json:"key"`
	Path  string `json:"-"`
	Spans []Span `json:"spans"`
}

// Keep the importer's existing order independent of the cockpit projection order.
var importSources = func() []string {
	var ids []string
	for _, spec := range historysource.All() {
		if spec.Importer != "" {
			ids = append(ids, spec.ID)
		}
	}
	sort.Strings(ids)
	return ids
}()

// logSources are the sources whose history is a folder of logs.
var logSources = func() []string {
	var ids []string
	for _, id := range importSources {
		if historysource.Importer(id) != "model_usage" {
			ids = append(ids, id)
		}
	}
	return ids
}()

// ImportsHistoryScope reports whether the importer has a reader for this scope.
func ImportsHistoryScope(scope string) bool {
	for _, source := range importSources {
		if toolid.LocalHistoryScope(source) == scope {
			return true
		}
	}
	return false
}

// RetryKey is the ledger's identity of an unreadable log.
func RetryKey(path string) string {
	h := sha256.Sum256([]byte(path))
	return hex.EncodeToString(h[:16])
}

// importItem is one log to read and the spans whose turns it may contribute.
type importItem struct {
	path     string
	ranges   []span
	evidence bool // a transcript read only to know the copies in its subagents' logs
}

// codexTurnKey is one turn of a Codex thread, the same in every copy of its log. Kept in memory only.
type codexTurnKey struct {
	thread string
	at     int64
	out    int64
}

// ImportLedger is imported.json's content.
type ImportLedger struct {
	SchemaVersion     int    `json:"schemaVersion"`
	RemovalGeneration uint64 `json:"removalGeneration,omitempty"`
	// AutoRan: when the first-run import ran (also when it skipped every source), so it is not
	// repeated; the Settings action stays available.
	AutoRan *time.Time `json:"autoRan,omitempty"`
	// AutoRequested: when a first-run import was last asked for. With no AutoRan it is owed: the
	// run failed, was interrupted or found no grant, and the engine retries it at launch (G3-112).
	AutoRequested *time.Time `json:"autoRequested,omitempty"`
	// Removed: the grant each source's history was imported under when the user removed it
	// ("Remove imported history"). Under that grant it is not owed again; a revoke and a new
	// grant are a new epoch and owe it again (macrevd-967-1).
	Removed map[string]*GrantMark `json:"removed,omitempty"`
	// Attempts: automatic retries of a source not yet imported, under one grant. They back off
	// and stop at OwedRetryMax; an import of the source or a new grant clears them.
	Attempts map[string]ImportAttempt `json:"attempts,omitempty"`
	// Cancelled: the grant each source was under when the user cancelled an import; no automatic
	// import of it starts again under that grant (macrevd-967-4).
	Cancelled map[string]*GrantMark `json:"cancelled,omitempty"`
	Coverage  map[string]Span       `json:"coverage,omitempty"`
	Rows      []PerfRow             `json:"rows"`
	// Projects: per local day and project folder name, nothing finer (HIST-IMP-10, D168).
	Projects []ImportProject `json:"projects,omitempty"`
}

// ImportPath is the ledger file.
func ImportPath(cache string) string { return filepath.Join(cache, "observed", "imported.json") }

// LoadImported reads the ledger. A missing file is an empty ledger; ok is false when the file is
// there but unusable (unreadable, too large or another schema), and it is then left as it is.
func LoadImported(cache string) (l ImportLedger, ok bool) {
	missing, err := readLedger(ImportPath(cache), maxFile, &l)
	if missing {
		return ImportLedger{SchemaVersion: 1, Rows: []PerfRow{}}, true
	}
	if err != nil || l.SchemaVersion != 1 {
		return ImportLedger{}, false
	}
	if l.Rows == nil {
		l.Rows = []PerfRow{}
	}
	// Older writers advanced From past a partially retained day, or
	// dropped its span entirely. Recover the fence from the saved rows.
	for _, row := range l.Rows {
		c, has := l.Coverage[row.Source]
		if row.GrantEpoch == nil || (has && (!sameEpoch(c.Epoch, row.GrantEpoch) ||
			!c.From.IsZero() && row.Day >= day(c.From))) {
			continue
		}
		if row.Day > c.PartialDay {
			if l.Coverage == nil {
				l.Coverage = map[string]Span{}
			}
			c.PartialDay, c.Epoch = row.Day, row.GrantEpoch
			l.Coverage[row.Source] = c
		}
	}
	l.splitZCodeImported() // saved before the cache split: normalised on load, kept by the next write
	return l, true
}

// GrantMark names one recorded history grant: the scope's epoch and the time the user allowed it.
// A Cancel or Remove made under it suppresses automatic imports until a different grant: a revoke
// and a new allow (new epoch), or a first explicit allow of a scope nobody had answered (new
// time; macrevd-967-6).
type GrantMark struct {
	Epoch *GrantEpoch `json:"epoch"`
	At    time.Time   `json:"at"`
}

// recordedMark: the mark of source's recorded allow in force, or nil (undecided, refused or off).
func recordedMark(a consent.Admission, source string) *GrantMark {
	state := a.State()
	r, decided := state.Scopes[toolid.LocalHistoryScope(source)]
	epoch := currentEpoch(a, source)
	if !decided || !r.Allowed || epoch == nil {
		return nil
	}
	return &GrantMark{Epoch: epoch, At: r.At.UTC()}
}

func (m *GrantMark) same(o *GrantMark) bool {
	return m != nil && o != nil && sameEpoch(m.Epoch, o.Epoch) && m.At.Equal(o.At)
}

// ImportAttempt is one source's automatic retry count, when the next may start, and the grant
// they were made under.
type ImportAttempt struct {
	N     int         `json:"n"`
	Next  time.Time   `json:"next"`
	Epoch *GrantEpoch `json:"epoch,omitempty"`
	// Version: the accounting version the source was owed. A newer version starts the count again.
	Version int `json:"version,omitempty"`
}

// The owner's condition for the retry (2026-11-14): it never disturbs. A source that keeps failing
// is retried at most OwedRetryMax times, OwedRetryBase, then twice as long after each attempt.
const (
	OwedRetryMax  = 5
	OwedRetryBase = time.Hour
)

// OwedSources is OwedSourcesAt now.
func OwedSources(cache string, a consent.Admission) []string {
	return OwedSourcesAt(cache, a, time.Now())
}

// MarkOwedAttempt records an automatic retry of sources: the count under the current grant and
// the backoff before the next one.
func MarkOwedAttempt(cache string, sources []string, a consent.Admission, now time.Time) error {
	unlock, ok := lockWait(cache, "perf.lock")
	if !ok {
		return errors.New("readings busy; retry the import")
	}
	defer unlock()
	led, ok := LoadImported(cache)
	if !ok {
		return errors.New("imported history unreadable; left as it is")
	}
	if led.Attempts == nil {
		led.Attempts = map[string]ImportAttempt{}
	}
	for _, source := range sources {
		epoch := currentEpoch(a, source)
		at := led.Attempts[source]
		if !sameEpoch(at.Epoch, epoch) || at.Version != importAccountingOf(source) {
			at = ImportAttempt{}
		}
		at.N++
		at.Epoch, at.Version = epoch, importAccountingOf(source)
		at.Next = now.UTC().Add(OwedRetryBase << (at.N - 1))
		led.Attempts[source] = at
	}
	return writeImported(cache, led)
}

// OwedSourcesAt: the history sources the engine still owes an import (G3-112). The first-run import
// was requested (or ran under an older build), and the source holds a recorded grant (never a
// default-on scope the user has not answered) but no span under that grant, a span of an older
// accounting version, a Codex span from before archived threads were read, or a Claude Code span from
// before subagents were. A fresh profile owes nothing.
func OwedSourcesAt(cache string, a consent.Admission, now time.Time) []string {
	var owed []string
	for _, source := range importSources {
		if at, ok := owedAt(cache, a, source); ok && !now.Before(at) {
			owed = append(owed, source)
		}
	}
	return owed
}

// NextOwedAt: the earliest time an owed source may be retried (now or later); ok is false when
// no source will be (macrevd-967-5: a running engine wakes for it).
func NextOwedAt(cache string, a consent.Admission, now time.Time) (time.Time, bool) {
	var next time.Time
	found := false
	for _, source := range importSources {
		if at, ok := owedAt(cache, a, source); ok {
			if at.Before(now) {
				at = now
			}
			if !found || at.Before(next) {
				next, found = at, true
			}
		}
	}
	return next, found
}

// owedAt: when source may next be imported automatically (zero: any time); ok is false when it is
// not owed at all: no request, no recorded grant, removed or cancelled by the user under this
// grant, retries used up, or imported.
func owedAt(cache string, a consent.Admission, source string) (time.Time, bool) {
	if Off() {
		return time.Time{}, false
	}
	l, ok := LoadImported(cache)
	if !ok || (l.AutoRequested == nil && l.AutoRan == nil) {
		return time.Time{}, false
	}
	mark := recordedMark(a, source)
	if mark == nil {
		return time.Time{}, false
	}
	epoch := mark.Epoch
	if l.Removed[source].same(mark) {
		return time.Time{}, false // removed by the user under this grant
	}
	if l.Cancelled[source].same(mark) {
		return time.Time{}, false // the user cancelled an import under this grant
	}
	c, has := l.Coverage[source]
	if has && len(c.Retry) == 0 && (c.Complete || !c.From.IsZero()) && c.AccountingVersion >= importAccountingOf(source) && c.ProjectsVersion == projectsVersion && sameEpoch(c.Epoch, epoch) && (historysource.Importer(source) != "rollout" || c.Archived && c.Background) && (historysource.Importer(source) != "transcript" || c.Subagents) {
		return time.Time{}, false // imported
	}
	if at, tried := l.Attempts[source]; tried && sameEpoch(at.Epoch, epoch) && at.Version == importAccountingOf(source) {
		if at.N >= OwedRetryMax {
			return time.Time{}, false // given up under this grant
		}
		return at.Next, true
	}
	return time.Time{}, true
}

// MarkOwedCancelled: the user cancelled an import, so no automatic import of a source with a
// recorded grant starts again under that grant (macrevd-967-4). A new grant, or an import of the
// source, lifts it.
func MarkOwedCancelled(cache string, a consent.Admission) error {
	unlock, ok := lockWait(cache, "perf.lock")
	if !ok {
		return errors.New("readings busy; retry")
	}
	defer unlock()
	led, ok := LoadImported(cache)
	if !ok {
		return errors.New("imported history unreadable; left as it is")
	}
	changed := false
	for _, source := range importSources {
		// Only a recorded allow is marked: an undecided default-on scope was never read
		// automatically, and its later first allow must not be blocked (macrevd-967-6).
		if mark := recordedMark(a, source); mark != nil {
			if led.Cancelled == nil {
				led.Cancelled = map[string]*GrantMark{}
			}
			led.Cancelled[source], changed = mark, true
		}
	}
	if !changed {
		return nil
	}
	return writeImported(cache, led)
}

// MarkAutoRequested records that the first-run import was asked for (kept until it completes).
func MarkAutoRequested(cache string, now time.Time) error {
	unlock, ok := lockWait(cache, "perf.lock")
	if !ok {
		return errors.New("readings busy; retry the import")
	}
	defer unlock()
	led, ok := LoadImported(cache)
	if !ok || led.AutoRan != nil {
		return nil
	}
	t := now.UTC().Truncate(time.Second)
	led.AutoRequested = &t
	return writeImported(cache, led)
}

// NeedsAutoImport: the first-run import has not run yet and recording is on.
func NeedsAutoImport(cache string) bool {
	if Off() {
		return false
	}
	l, ok := LoadImported(cache)
	return ok && l.AutoRan == nil
}

// ImportRoot is one harness's home (Claude Code: ~/.claude or CLAUDE_CONFIG_DIR; Codex: its home).
// A nil root means the caller has no consent for that tool. Background names the Codex threads the
// harness runs by itself: only their usage is imported, never a turn, title or folder name, as the
// live readers do; nil names none.
type ImportRoot struct {
	Dir        string
	Background func(path string) bool
}

// ImportOptions: what to import and under which grants.
type ImportOptions struct {
	Days   int // 0 = ImportDefaultDays; capped at ImportMaxDays
	Claude *ImportRoot
	Codex  *ImportRoot
	// ZCode: Dir is ZCode's database file (ZCodeDB). Its model_usage table keeps every request, so
	// the days before the live ledger started are imported from it (nil: no consent, not read).
	ZCode *ImportRoot
	Now   time.Time
	// Auto marks the run as the first-run import.
	Auto bool
	// Admission: the consent in force; nil reads the current one. A source without its history
	// grant is skipped.
	Admission *consent.Admission
	// Live reads the consent in force now. A source whose history grant is no longer the one the run
	// was admitted under stops before its next log is opened and writes nothing. Nil reads the
	// current consent when Admission is nil too (production), and skips the live check otherwise.
	Live func() consent.Admission
	// Progress, when set, is called with the number of log files read so far and the total to read
	// (counted before the first read), from the importing goroutine.
	Progress func(done, total int)
	// Pause between logs, so an automatic retry stays a light background read (owner condition).
	Pause time.Duration
	// Guard runs a source's write under the caller's consent fence (consent.LocalWrite); nil runs
	// it directly.
	Guard func(source string, write func() error) error
	// NoProjectNames: keep no project folder names (the user turned project labels off).
	NoProjectNames bool
	// ProjectLabelsFile is the live preference rechecked under perf.lock before saving names.
	ProjectLabelsFile string
}

// SourceResult reports one source without any path or id.
type SourceResult struct {
	Source string `json:"source"`
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	Turns  int    `json:"turns"`
}

// ImportResult: what a run did. A cancelled run wrote nothing.
type ImportResult struct {
	Days      int            `json:"days"`
	Cancelled bool           `json:"cancelled,omitempty"`
	Sources   []SourceResult `json:"sources"`
}

type span struct{ lo, hi time.Time }

func (s span) has(t time.Time) bool { return !t.Before(s.lo) && t.Before(s.hi) }
func (s span) empty() bool          { return !s.lo.Before(s.hi) }

type importJob struct {
	cache       string
	usage       map[string]usageFile
	usageRanges map[string][]span
	now         time.Time
	pause       time.Duration
	source      string
	root        *ImportRoot
	dirs        []string // under the root
	// reread: the source's older span is replaced, rows included, by this run's (glm-967-2).
	reread   bool
	keepDays map[string]bool // saved days without a replacement in a migration
	// recount: the reread settles a span that may hold turns twice (import_recount.go). again: the
	// turns of its logs that the record no longer owes.
	recount bool
	again   *PerfLedger
	db      bool   // the source is a database file (root.Dir), not a folder of logs
	prefix  string // file name prefix, "" for any
	newP    func() parser
	parser  string
	ranges  []span
	list    []string
	pend    []RetryFile // unreadable logs of an earlier run, read again alone
	failed  []RetryFile // logs of this run that could not be read
	rows    []PerfRow
	turns   int
	status  string
	// epoch: the grant the run was admitted under; live reads the grant in force now (nil: no
	// live check). withdrawn: the grant changed mid-run, so nothing of this source is written.
	epoch         *GrantEpoch
	live          func() consent.Admission
	walkAdmission func() error
	withdrawn     bool
	// An incomplete listing cannot establish a span. A failed read can be
	// retried alone only when its turns have never been counted.
	incomplete        string
	unreadable        bool // absent database or unsupported layout (AUD-06)
	baseCoverage      Span
	removalGeneration uint64
	// cleared: the source's clear boundary (cleared.go) when the run started; nothing before it
	// is read, and a clear during the run withdraws the source as a grant change does.
	cleared time.Time
	// projects: this run's per-day, per-folder sums; noProjects keeps none.
	projects          map[importProjectKey]*ImportProject
	noProjects        bool
	projectLabelsFile string
	projectRescan     span // covered time read solely for folder names
	namer             func(source, cwd string, np nativeProject) projectInfo
	namerReady        bool
	names             map[string]string // cwd -> label, so a folder is resolved once per run
	namesUnread       bool              // a log could not be read while names were owed: the migration is not done
	// backgroundRescan: covered time read again solely for the usage of background threads.
	backgroundRescan span
	backgroundUnread bool // a log could not be read during that rescan: it is not done
	backgroundUsage  bool // a background thread's or subagent's usage was read
	// subagentRescans: covered time read again solely for the usage of Claude Code subagents. open: what
	// an earlier import that could not read every log kept of it.
	subagentRescans []span
	open            *openSubagents
	copiesOf        map[string]bool // logs whose records are in copies, by file key
	subagentsUnread bool            // a log could not be read while subagents were counted: they are counted again
	unread          bool            // a log with turns could not be read
	copies          []countedRecord
	sideMessages    map[string]bool // the messages of side records read so far
}

var errGrantWithdrawn = errors.New("history grant withdrawn during the import")

var errImportCancelled = errors.New("import cancelled before its commit")

var errClearedDuringImport = errors.New("history cleared during the import")

// Import reads the older logs of the sources the caller holds consent for and merges their turns
// into imported.json. Cancelling ctx before the read finishes leaves the ledger untouched.
func Import(ctx context.Context, cache string, o ImportOptions) (ImportResult, error) {
	resets := ledgerResets(cache)
	days := o.Days
	if days <= 0 {
		days = ImportDefaultDays
	}
	if days > ImportMaxDays {
		days = ImportMaxDays
	}
	res := ImportResult{Days: days, Sources: []SourceResult{}}
	now := o.Now
	if now.IsZero() {
		now = time.Now()
	}
	adm := consent.Capture()
	if o.Admission != nil {
		adm = *o.Admission
	}
	live := o.Live
	if live == nil && o.Admission == nil {
		live = consent.Capture
	}
	var jobs []*importJob
	for _, source := range importSources {
		switch historysource.Importer(source) {
		case "transcript":
			jobs = append(jobs, &importJob{source: source, root: o.Claude, dirs: []string{"projects"}, newP: func() parser { return newClaude(now) }, parser: ParserClaude})
		case "rollout":
			// G3-112: Codex moves archived threads to archived_sessions; their turns are history too.
			jobs = append(jobs, &importJob{source: source, root: o.Codex, dirs: CodexImportDirs, prefix: "rollout-", newP: func() parser { return newCodex() }, parser: ParserCodex})
		case "model_usage":
			if o.ZCode != nil {
				jobs = append(jobs, &importJob{source: source, root: o.ZCode, parser: ParserZCode, db: true})
			}
		}
	}
	if Off() {
		for _, j := range jobs {
			res.Sources = append(res.Sources, SourceResult{Source: j.source, Status: StatusOff})
		}
		return res, nil
	}
	led, ok := LoadImported(cache)
	if !ok {
		return res, errors.New("imported history unreadable; left as it is")
	}
	// The live ledger starts at its own since: the importer stops there.
	cutoff := now
	p, ok := loadPerf(cache)
	if !ok {
		return res, errors.New("performance history unreadable; retry import")
	}
	if !p.Since.IsZero() && p.Since.Before(cutoff) {
		cutoff = p.Since
	}
	from := dayStart(now.AddDate(0, 0, -days))
	clr := LoadCleared(cache)
	if err := clr.check(); err != nil {
		return res, err
	}
	var active []*importJob
	for _, j := range jobs {
		if j.root == nil || j.root.Dir == "" || currentEpoch(adm, j.source) == nil {
			j.status = StatusNoConsent
			continue
		}
		c := led.Coverage[j.source]
		j.baseCoverage = c
		j.removalGeneration = led.RemovalGeneration
		if !sameEpoch(c.Epoch, currentEpoch(adm, j.source)) {
			c = Span{}
		}
		jfrom := from
		if c.PartialDay != "" {
			if cut := mustDay(nextDay(c.PartialDay)); cut.After(jfrom) {
				jfrom = cut
			}
		}
		if c.AccountingVersion < responseAccounting && c.PartialDay == "" && !c.From.IsZero() {
			if c.From.Before(jfrom) {
				jfrom = c.From
			}
			c, j.reread = Span{}, true
		}
		if j.isRollout() && !c.From.IsZero() && !c.Archived && c.PartialDay == "" {
			// Written before archived threads were read: import the whole span again from both
			// folders and replace its rows, so each turn counts once wherever its log now lies.
			if c.From.Before(jfrom) {
				jfrom = c.From
			}
			c, j.reread = Span{}, true
		}
		if j.planRecount(c) {
			if c.From.Before(jfrom) && (c.PartialDay == "" || day(c.From) > c.PartialDay) {
				jfrom = c.From
			}
			c, j.reread = Span{}, true
		}
		if j.isTranscript() && sameEpoch(j.baseCoverage.Epoch, currentEpoch(adm, j.source)) {
			j.open = loadOpenSubagents(cache, j.baseCoverage)
		}
		j.noProjects, j.projectLabelsFile = o.NoProjectNames, o.ProjectLabelsFile
		j.cleared = clr.tool(j.source)
		if j.cleared.After(jfrom) {
			jfrom = j.cleared // a cleared history is not imported again
		}
		j.ranges = missing(c, jfrom, cutoff)
		if c.ProjectsVersion < projectsVersion && !j.noProjects && !j.db && !c.From.IsZero() {
			// The existing span already owns its usage totals. Read it for names only, so
			// vanished or rotated logs cannot erase or duplicate established usage.
			j.projectRescan = span{c.From, c.Through}
		}
		j.planBackgroundRescan(c, cutoff)
		j.planSubagentRescan(c, cutoff)
		if j.projectRescan.lo.Before(j.cleared) {
			j.projectRescan.lo = j.cleared
		}
		if j.projectRescan.hi.After(cutoff) {
			j.projectRescan.hi = cutoff
		}
		j.pend = append([]RetryFile(nil), c.Retry...)
		j.cache = cache
		j.now = now
		j.epoch, j.live, j.pause = currentEpoch(adm, j.source), live, o.Pause
		active = append(active, j)
	}
	// One pass per source: files that may hold turns of a missing range.
	prog := &importProgress{fn: o.Progress}
	for _, j := range active {
		if len(j.ranges) > 0 && j.db {
			prog.total++
		} else if len(j.ranges) > 0 || !j.projectRescan.empty() || !j.backgroundRescan.empty() || len(j.subagentRescans) > 0 {
			var complete bool
			j.list, complete = j.walk(ctx, j.earliest())
			if !complete {
				j.incomplete = IncompleteListing
				continue
			}
		}
		if len(j.pend) > 0 { // find the unreadable logs again by their hash (no path is stored)
			byKey := map[string]string{}
			found, complete := j.walk(ctx, time.Time{})
			if !complete {
				j.incomplete = IncompleteListing
				continue
			}
			for _, f := range found {
				// Codex may have compressed (or restored) the log since it failed: it is still owed.
				if other := otherRolloutEncoding(f); other != "" && j.isRollout() {
					byKey[RetryKey(other)] = f
				}
			}
			for _, f := range found { // a log still under its own name wins
				byKey[RetryKey(f)] = f
			}
			// Only a complete scan can establish that a pending log is gone.
			for i := range j.pend {
				j.pend[i].Path = byKey[j.pend[i].Key]
			}
		}
		prog.total += len(j.list) + len(j.pend)
	}
	prog.report()
	for _, j := range active {
		if j.incomplete != "" {
			continue
		}
		if len(j.ranges) == 0 && len(j.pend) == 0 && j.projectRescan.empty() && j.backgroundRescan.empty() && len(j.subagentRescans) == 0 {
			j.status = StatusImported
			continue
		}
		if err := j.read(ctx, prog); err != nil {
			if ctx.Err() != nil {
				res.Cancelled = true
				return res, nil
			}
			return res, err
		}
		if j.recount && !j.withdrawn {
			j.settle(led.Rows)
		} else if j.reread && !j.withdrawn && !j.unreadable {
			if j.incomplete != "" {
				// An additive retry would count the saved turns again.
				j.turns = 0
				continue
			}
			j.keepDays = map[string]bool{}
			for _, r := range led.Rows {
				if r.Source == j.source && sameEpoch(r.GrantEpoch, j.epoch) {
					j.keepDays[r.Day] = true
				}
			}
			for _, r := range j.rows {
				if !subagentImport(&r) {
					delete(j.keepDays, r.Day)
				}
			}
			if len(j.keepDays) > 0 {
				j.incomplete = IncompleteMigration
			}
		}
		if j.subagentsUnread && !j.withdrawn && j.incomplete == "" {
			j.incomplete = IncompleteRead
		}
	}
	for _, j := range jobs {
		if j.incomplete != "" && !j.withdrawn {
			j.status = StatusIncomplete
		} else if j.status == "" {
			j.status = StatusImported
			if j.turns == 0 && !j.backgroundUsage && len(j.ranges) > 0 && !j.recount {
				j.status = StatusNothing
			}
		}
		res.Sources = append(res.Sources, SourceResult{Source: j.source, Status: j.status, Reason: j.incomplete, Turns: j.turns})
	}
	// A cancel that arrives after the reads and before the first write still writes nothing.
	if ctx.Err() != nil {
		res.Cancelled = true
		return res, nil
	}
	// Commit, source by source, each under its own consent fence. A source whose grant changed
	// after its read (revoked, or revoked and granted again) writes nothing; the others go on.
	skip := func(j *importJob) {
		j.withdrawn, j.status, j.rows, j.turns = true, StatusNoConsent, nil, 0
		for i := range res.Sources {
			if res.Sources[i].Source == j.source {
				res.Sources[i].Status, res.Sources[i].Reason, res.Sources[i].Turns = StatusNoConsent, "", 0
			}
		}
	}
	grantChanged := func(j *importJob) bool {
		return j.live != nil && !sameEpoch(currentEpoch(j.live(), j.source), j.epoch)
	}
	committed := false
	for i, j := range active {
		j := j
		if j.withdrawn || j.unreadable || j.incomplete == IncompleteListing || (j.reread && !j.recount && j.unread) {
			if !j.withdrawn && grantChanged(j) {
				skip(j)
			}
			continue
		}
		write := func() error {
			if !committed && ctx.Err() != nil { // checked again under the fence, just before the write
				res.Cancelled = true
				return nil
			}
			if grantChanged(j) { // under the fence: the live grant is not the one this read was made under
				skip(j)
				return nil
			}
			err := commitImport(ctx, cache, j, o.Auto, now, adm, &committed, active[i+1:]...)
			if errors.Is(err, errImportCancelled) {
				res.Cancelled = true
				return nil
			}
			if errors.Is(err, errClearedDuringImport) {
				skip(j)
				return nil
			}
			return err
		}
		var err error
		if o.Guard != nil {
			err = o.Guard(consentTool(j.source), write)
		} else {
			err = write()
		}
		if err != nil {
			if grantChanged(j) { // the guard refused because consent was withdrawn: not a failure
				skip(j)
				continue
			}
			return res, err
		}
	}
	if res.Cancelled {
		return res, nil
	}
	// G3-112: a first-run import that could read no source (no history grant yet) stays pending, so
	// it runs when a grant arrives; once a source was admitted the first run is done.
	// glm-967-4: only a source that finished under its grant completes it; a run whose every
	// source was withdrawn before its commit stays owed.
	finished := false
	for _, j := range active {
		finished = finished || (!j.withdrawn && !j.unreadable && j.incomplete == "")
	}
	if !committed && o.Auto && finished {
		return res, markAutoRan(cache, now, resets)
	}
	return res, nil
}

func consentTool(source string) string {
	return sourceTool(source)
}

// missing: the parts of [from, cutoff) a source has not covered. Spans stay contiguous.
func missing(c Span, from, cutoff time.Time) []span {
	if !from.Before(cutoff) {
		return nil
	}
	if c.From.IsZero() {
		return []span{{from, cutoff}}
	}
	var out []span
	if from.Before(c.From) {
		out = append(out, span{from, c.From})
	}
	if cutoff.After(c.Through) {
		out = append(out, span{c.Through, cutoff})
	}
	return out
}

type importProgress struct {
	fn          func(done, total int)
	done, total int
}

func (p *importProgress) report() {
	if p.fn != nil {
		p.fn(p.done, p.total)
	}
}

func (j *importJob) isRollout() bool    { return historysource.Importer(j.source) == "rollout" }
func (j *importJob) isTranscript() bool { return historysource.Importer(j.source) == "transcript" }

func (j *importJob) earliest() time.Time {
	var e time.Time
	for _, r := range append([]span{j.projectRescan, j.backgroundRescan}, j.subagentRanges()...) {
		if !r.empty() && (e.IsZero() || r.lo.Before(e)) {
			e = r.lo
		}
	}
	return e
}

func (j *importJob) read(ctx context.Context, prog *importProgress) error {
	tmp := &PerfLedger{}
	seen := map[string]bool{} // Claude request ids counted so far in this run
	// Codex turns the logs read so far gave the turn rows and the folder names: a copy of a thread
	// (sessions and archived_sessions) repeats them. Within one log nothing is dropped.
	countedTurns, countedNames := map[codexTurnKey]bool{}, map[codexTurnKey]bool{}
	// admitted: still running and still under the grant the run started with. Checked before each
	// log is opened and while one is parsed, so a revoke stops the reads, not only the write.
	admitted := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if j.live != nil && !sameEpoch(currentEpoch(j.live(), j.source), j.epoch) {
			return errGrantWithdrawn
		}
		return nil
	}
	if j.db {
		return j.readDB(admitted, prog)
	}
	var work []importItem
	withdraw := func(i int) error {
		j.withdrawn, j.status, j.rows, j.turns = true, StatusNoConsent, nil, 0
		prog.done += len(work) - i - 1 // the logs left unread
		prog.report()
		return nil
	}
	for _, p := range j.list {
		work = append(work, importItem{path: p, ranges: append([]span(nil), j.ranges...)})
	}
	for _, r := range j.pend {
		if r.Path == "" {
			prog.done++ // gone for good: nothing left to retry
			continue
		}
		if _, err := os.Lstat(r.Path); errors.Is(err, os.ErrNotExist) {
			// Codex may have compressed (or restored) it since the listing: it is read under its new name.
			other := ""
			if j.isRollout() {
				other = otherRolloutEncoding(r.Path)
			}
			if _, err := os.Lstat(other); other == "" || errors.Is(err, os.ErrNotExist) {
				prog.done++ // gone for good: nothing left to retry
				continue
			}
		}
		// A retry log that is also in this run's list is read once with both range sets: reading it
		// twice would let the first pass mark every request id seen and drop the owed turns, and the
		// second replace the first one's usage. The two listings may hold it under either encoding.
		at := -1
		for k := range work {
			if work[k].path == r.Path || j.isRollout() && work[k].path == otherRolloutEncoding(r.Path) {
				at = k
				break
			}
		}
		if at < 0 {
			work = append(work, importItem{path: r.Path})
			at = len(work) - 1
		}
		for _, sp := range r.Spans {
			work[at].ranges = append(work[at].ranges, span{sp.From, sp.Through})
		}
	}
	// Subagents' logs come first: which records of a transcript matter for their copies follows from them.
	slices.SortStableFunc(work, func(a, b importItem) int {
		first := func(it importItem) int {
			if claudeSubagentOf(j.source, it.path) != "" {
				return 0
			}
			return 1
		}
		return first(a) - first(b)
	})
	transcripts := j.unlistedTranscripts(work)
	work, prog.total = append(work, transcripts...), prog.total+len(transcripts)
	for i, it := range work {
		p := it.path
		if err := ctx.Err(); err != nil {
			return err
		}
		prog.done++
		prog.report()
		if err := admitted(); err != nil {
			if errors.Is(err, errGrantWithdrawn) {
				return withdraw(i)
			}
			return err
		}
		if j.pause > 0 && i > 0 {
			select { // a light background read: yield between logs
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(j.pause):
				// Consent may have been withdrawn during the pause, and classifying a log reads it.
				if err := admitted(); errors.Is(err, errGrantWithdrawn) {
					return withdraw(i)
				} else if err != nil {
					return err
				}
			}
		}
		if j.isRollout() {
			p = existingRolloutEncoding(p)
		}
		if j.root.Background != nil && j.isRollout() && j.root.Background(p) {
			if err := j.readBackground(admitted, p, it.ranges); errors.Is(err, errGrantWithdrawn) {
				return withdraw(i)
			} else if err != nil {
				return err
			}
			continue
		}
		if j.isTranscript() && (it.evidence || claudeSubagentOf(j.source, p) != "" || len(it.ranges) == 0 && j.projectRescan.empty()) {
			if len(j.subagentRanges()) == 0 {
				continue // listed for folder names, or beside a log that is retried
			}
			if err := j.readForSubagents(admitted, p); errors.Is(err, errGrantWithdrawn) {
				return withdraw(i)
			} else if err != nil {
				return err
			}
			continue
		}
		if len(it.ranges) == 0 && j.projectRescan.empty() {
			// Listed only for the background rescan, and the user's own thread: already imported.
			if err := j.checkReadable(admitted, p); errors.Is(err, errGrantWithdrawn) {
				return withdraw(i)
			} else if err != nil {
				return err
			}
			continue
		}
		parser := j.newP()
		var cp *claudeParser
		if c, ok := parser.(*claudeParser); ok {
			cp = c
			c.prior, c.mine = seen, map[string]bool{}
		}
		infoBefore, statErr := os.Stat(p)
		usage := newAccountingLogParser(j.source, p)
		turns, err := readWhole(admitted, p, &accountingTee{parser: parser, usage: usage})
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if errors.Is(err, errGrantWithdrawn) {
				return withdraw(i)
			}
			// Unreadable: its span stays covered but the file is retried on the next import.
			if j.projectRescan.lo.Before(j.projectRescan.hi) {
				j.namesUnread = true // a names-only read has no retry record: leave the migration owed
			}
			j.owe(p, it.ranges)
			continue
		}
		if statErr == nil && len(it.ranges) > 0 {
			j.keepUsage(p, infoBefore, usage, it.ranges)
		}
		j.collectCopies(p, usage)
		if cp != nil {
			for id := range cp.mine {
				seen[id] = true
			}
		}
		var newTurns, newNames []codexTurnKey
		again := j.recount && !j.owedBefore(it.path)
		for _, t := range turns {
			if t.at.IsZero() || t.at.Before(j.cleared) {
				continue
			}
			owned := inRange(it.ranges, t.at)
			key := codexTurnKey{t.np.Thread, t.at.UnixNano(), t.out}
			known := j.isRollout() && key.thread != "" // without a thread id nothing proves a copy
			if owned && !(known && countedTurns[key]) {
				tmp.addTurn(j.source, j.parser, t, false)
				if again {
					j.again.addTurn(j.source, j.parser, t, false)
				}
				j.turns++
				newTurns = append(newTurns, key)
			}
			if (owned || j.projectRescan.has(t.at)) && !(known && countedNames[key]) {
				j.addProject(t)
				newNames = append(newNames, key)
			}
		}
		for _, k := range newTurns {
			countedTurns[k] = true
		}
		for _, k := range newNames {
			countedNames[k] = true
		}
	}
	for _, r := range tmp.Rows {
		r.Origin = OriginImport
		j.rows = append(j.rows, r)
	}
	j.addOpenCopies()
	j.rows = append(j.rows, j.subagentRows()...)
	j.dropImportedRepeats()
	return nil
}

// owe records an unreadable log and the turn spans it still owes for the next import.
func (j *importJob) owe(path string, ranges []span) {
	j.incomplete, j.unread, j.subagentsUnread = IncompleteRead, true, j.isTranscript()
	if !j.backgroundRescan.empty() {
		j.backgroundUnread = true // it may be a background thread: leave the rescan owed
	}
	rf := RetryFile{Key: RetryKey(path), Path: path}
	for _, r := range ranges {
		rf.Spans = append(rf.Spans, Span{From: r.lo, Through: r.hi})
	}
	if len(rf.Spans) > 0 {
		j.failed = append(j.failed, rf)
	}
}

// keepUsage keeps one log's responses inside ranges for the commit and reports how many.
func (j *importJob) keepUsage(path string, fi os.FileInfo, usage *accountingParser, ranges []span) int {
	if j.usage == nil {
		j.usage = map[string]usageFile{}
		j.usageRanges = map[string][]span{}
	}
	records, read := []usageRecord{}, usage.records
	transcript := claudeSubagentOf(j.source, path)
	if transcript != "" {
		read, transcript = withoutRepeats(read), fileKey(transcript)
	}
	for _, r := range read {
		if inRange(ranges, r.At) && day(r.At) >= windowFrom(j.now, 35) && !r.At.Before(j.cleared) && !r.At.After(j.now) {
			r.Imported = true
			records = append(records, r)
		}
	}
	j.usage[fileKey(path)] = usageFile{Tiered: true, Source: j.source, Epoch: j.epoch, Size: fi.Size(), Modified: fi.ModTime().UnixNano(), Records: records, Session: usageHash(usage.session), Parent: usage.parent, Started: usage.started, Copies: j.isTranscript(), Transcript: transcript}
	j.usageRanges[fileKey(path)] = append([]span(nil), ranges...)
	return len(records)
}

// readDB imports one database's finished requests that started in the job's ranges. Only token
// counts, model and times are read (zcodeUsage: no session field, not even its id); a request
// still running is left to the live reader.
func (j *importJob) readDB(admitted func() error, prog *importProgress) error {
	defer func() { prog.done++; prog.report() }()
	// The other sources' logs were read, with their pauses, since this grant was last checked.
	if err := admitted(); errors.Is(err, errGrantWithdrawn) {
		j.withdrawn, j.status = true, StatusNoConsent
		return nil
	} else if err != nil {
		return err
	}
	db, err := openRO(j.root.Dir)
	if errors.Is(err, os.ErrNotExist) {
		j.unreadable = true
		return nil // no database: nothing to import, and nothing covered
	}
	if err != nil {
		return err
	}
	defer db.Close()
	if !hasColumns(db, "model_usage", "model_id", "started_at", "output_tokens") ||
		(!hasColumns(db, "model_usage", "completed_at") && !hasColumns(db, "model_usage", "status")) {
		j.unreadable = true
		return nil // another layout: the live reader reads it as it can; the span stays owed
	}
	tmp := &PerfLedger{}
	var after int64
	for {
		if err := admitted(); err != nil {
			if errors.Is(err, errGrantWithdrawn) {
				j.withdrawn, j.status, j.rows, j.turns = true, StatusNoConsent, nil, 0
				return nil
			}
			return err
		}
		rows, last, err := readZCodePage(db, "mu.rowid > ?", zcodeUsage, after)
		if err != nil {
			return err
		}
		if last <= after {
			break
		}
		after = last
		for _, r := range rows {
			at := time.UnixMilli(r.start)
			if r.start <= 0 || r.end <= 0 || !inRange(j.ranges, at) || at.Before(j.cleared) || at.After(j.now) {
				continue
			}
			cfg := config{model: clip(r.model)}
			end := time.UnixMilli(r.end)
			q := request{TokenKinds: r.TokenKinds, out: max(r.out, 0), cfg: cfg, end: end, priceProvider: r.priceProvider, slot: r.priceProvider != ""}
			tmp.addTurn(j.source, j.parser, turn{cfg: cfg, at: at, dur: max(end.Sub(at), 0), out: q.out, all: []request{q}}, false)
			j.turns++
		}
	}
	for _, r := range tmp.Rows {
		r.Origin = OriginImport
		j.rows = append(j.rows, r)
	}
	return nil
}

func inRange(ranges []span, t time.Time) bool {
	for _, r := range ranges {
		if r.has(t) {
			return true
		}
	}
	return false
}

// importWalkDir and importOpen are the importer's filesystem calls; tests replace them to fail a
// folder listing or a log read without depending on file permissions (which root ignores).
var (
	importWalkDir = filepath.WalkDir
	importOpen    = openLog
)

// files lists the source's logs that may hold records since `since`, the logs of Claude Code's
// subagents included. Links are not followed.
func (j *importJob) files(ctx context.Context, since time.Time) []string {
	out, _ := j.walk(ctx, since)
	return out
}

// walk is files plus whether the scan saw every log: false when a folder could not be listed or the
// scan stopped at its cap. A missing root is complete (there are no logs).
func (j *importJob) walk(ctx context.Context, since time.Time) ([]string, bool) {
	var out []string
	visited, complete := 0, true
	for _, dir := range j.dirs {
		if j.walkAdmission != nil && j.walkAdmission() != nil {
			return nil, false
		}
		var ok bool
		out, visited, ok = j.walkDir(ctx, filepath.Join(j.root.Dir, dir), since, out, visited)
		complete = complete && ok
	}
	sort.Strings(out)
	return out, complete
}

// walkDir adds one folder's logs to out; visited counts entries across all of a source's folders.
func (j *importJob) walkDir(ctx context.Context, root string, since time.Time, out []string, visited int) ([]string, int, bool) {
	if !filepath.IsAbs(root) {
		return out, visited, true
	}
	complete := true
	walkErr := importWalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if visited++; visited > maxImportFiles || ctx.Err() != nil || (j.walkAdmission != nil && j.walkAdmission() != nil) {
			complete = false
			return fs.SkipAll
		}
		if err != nil {
			if !(path == root && errors.Is(err, fs.ErrNotExist)) {
				complete = false
			}
			return nil
		}
		if d.IsDir() {
			if d.Name() == "subagents" && !j.isTranscript() {
				return fs.SkipDir
			}
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 || !strings.HasPrefix(d.Name(), j.prefix) {
			return nil
		}
		if !strings.HasSuffix(path, ".jsonl") {
			// ccusage codex reader.rs: Codex compresses cold rollouts to .jsonl.zst. The plain copy
			// wins while both exist (resuming restores it before the .zst is removed).
			if !j.isRollout() || !isZstRollout(path) {
				return nil
			}
			if twin, e := os.Lstat(strings.TrimSuffix(path, ".zst")); e == nil && twin.Mode().IsRegular() && !twin.ModTime().Before(since) {
				return nil
			}
		}
		fi, err := d.Info()
		if err != nil {
			complete = false
			return nil
		}
		if !fi.Mode().IsRegular() {
			return nil
		}
		if fi.ModTime().Before(since) {
			if historysource.Importer(j.source) != "transcript" {
				return nil
			}
			if (j.walkAdmission != nil && j.walkAdmission() != nil) ||
				(j.live != nil && !sameEpoch(currentEpoch(j.live(), j.source), j.epoch)) {
				complete = false
				return fs.SkipAll
			}
			if newest := claudeTailTimestamp(root, path); !newest.IsZero() && newest.Before(since) {
				return nil
			}
		}
		out = append(out, path)
		return nil
	})
	return out, visited, complete && walkErr == nil
}

// readWhole streams one log line by line through a parser and returns its finished turns. A line
// that is too long or does not parse is skipped by the parser; an unfinished last turn is dropped.
func readWhole(admitted func() error, path string, p parser) ([]turn, error) {
	if err := admitted(); err != nil {
		return nil, err
	}
	fh, err := importOpen(path)
	if err != nil {
		return nil, err
	}
	defer fh.Close()
	fi, err := fh.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	if isZstRollout(fh.Name()) && fi.Size() == 0 {
		return nil, io.ErrUnexpectedEOF // even an empty log has a zstd frame: the write was cut off
	}
	var src io.Reader = fh
	if isZstRollout(fh.Name()) {
		dec, err := zstd.NewReader(fh, zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxMemory(256<<20))
		if err != nil {
			return nil, err
		}
		defer dec.Close()
		src = dec
	}
	// The read buffer and the line buffer are reused from log to log: a first-run import opens
	// hundreds of logs, and fresh 256 KB buffers for each were a fifth of its allocations.
	buf := wholeBufs.Get().(*wholeBuf)
	defer buf.put()
	buf.r.Reset(src)
	r := buf.r
	var off int64
	line := buf.line
	defer func() { buf.line = line }()
	for n := 0; ; n++ {
		if n%importCancelEvery == 0 {
			if err := admitted(); err != nil {
				return nil, err
			}
		}
		b, size, err := readLineInto(r, line)
		if b != nil {
			line = b
		}
		if err != nil {
			if errors.Is(err, io.EOF) || (!isZstRollout(fh.Name()) && errors.Is(err, io.ErrUnexpectedEOF)) {
				break
			}
			return nil, err
		}
		if b != nil {
			p.line(off, off+size, b)
		} else if accounting, ok := p.(*accountingParser); ok && accounting.diagnostic != nil {
			accounting.diagnostic.invalid = true
		}
		off += size
	}
	done, _ := p.finish()
	return done, nil
}

type wholeBuf struct {
	r    *bufio.Reader
	line []byte
}

var wholeBufs = sync.Pool{New: func() any { return &wholeBuf{r: bufio.NewReaderSize(nil, 256<<10)} }}

func (b *wholeBuf) put() {
	b.r.Reset(nil)
	if cap(b.line) > 1<<20 {
		b.line = nil // one huge line is not kept for the next log
	}
	wholeBufs.Put(b)
}

// commitImport merges one source's rows and coverage into imported.json under perf.lock.
func commitImport(ctx context.Context, cache string, j *importJob, auto bool, now time.Time, adm consent.Admission, committed *bool, following ...*importJob) error {
	epoch := currentEpoch(adm, j.source) // re-checked inside the consent fence
	if epoch == nil {
		j.status = StatusNoConsent
		return nil
	}
	unlock, ok := lockWait(cache, "perf.lock")
	if !ok {
		return errors.New("readings busy; retry the import")
	}
	defer unlock()
	if !*committed && ctx.Err() != nil { // a cancel that arrived while waiting for perf.lock
		return errImportCancelled
	}
	clr := LoadCleared(cache)
	if err := clr.check(); err != nil {
		return err
	}
	if !clr.tool(j.source).Equal(j.cleared) { // under perf.lock, as the clear writes it
		return errClearedDuringImport
	}
	led, ok := LoadImported(cache)
	if !ok {
		return errors.New("imported history unreadable; left as it is")
	}
	if led.RemovalGeneration != j.removalGeneration {
		return errClearedDuringImport
	}
	c := led.Coverage[j.source]
	if !reflect.DeepEqual(c, j.baseCoverage) {
		// Another importer finished while we were reading. Its aggregate rows
		// cannot be split into overlapping and still missing requests.
		if sameEpoch(c.Epoch, epoch) && len(c.Retry) == 0 && c.Complete {
			covered := true
			for _, r := range j.ranges {
				if r.lo.Before(c.From) || r.hi.After(c.Through) {
					covered = false
				}
			}
			if covered {
				j.turns = 0
				return nil
			}
		}
		return errors.New("import coverage changed; retry import")
	}
	if led.Coverage == nil {
		led.Coverage = map[string]Span{}
	}
	// Keep unreplaced days under the old version so the next run replaces
	// them too, even if the log was absent from this listing altogether.
	keepDays := j.keepDays
	if !sameEpoch(c.Epoch, epoch) || j.reread {
		kept := led.Rows[:0]
		for _, r := range led.Rows {
			if r.Source != j.source || sameEpoch(r.GrantEpoch, epoch) && (keepDays[r.Day] || subagentImport(&r)) {
				kept = append(kept, r)
			}
		}
		led.Rows, c = kept, Span{}
		if j.recount {
			c.PartialDay = j.baseCoverage.PartialDay
		}
		keptProjects := led.Projects[:0]
		for _, p := range led.Projects {
			if p.Source != j.source || keepDays[p.Day] && sameEpoch(p.GrantEpoch, epoch) {
				keptProjects = append(keptProjects, p)
			}
		}
		led.Projects = keptProjects
	}
	var keptSubagents map[string]bool
	if j.isTranscript() {
		first := ""
		if d := j.baseCoverage.PartialDay; d != "" {
			first = nextDay(d)
		}
		keptSubagents = j.settleSubagents(&led, epoch, first)
	}
	for _, r := range j.rows {
		r.GrantEpoch = epoch
		led.merge(r)
	}
	if !j.noProjects && (j.projectLabelsFile == "" || ProjectLabels(j.projectLabelsFile)) {
		if c.ProjectsVersion < projectsVersion {
			// The names are read again for the whole span: what is stored was named under older rules, or by
			// an earlier rescan that failed in part. Keeping it would keep a wrong name or count a log twice.
			kept := led.Projects[:0]
			for _, p := range led.Projects {
				if p.Source != j.source || p.Day == c.PartialDay || keepDays[p.Day] {
					kept = append(kept, p)
				}
			}
			led.Projects = kept
		}
		for _, p := range j.projectRows() {
			p.GrantEpoch = epoch
			led.mergeProject(p)
		}
	}
	for _, r := range j.ranges {
		if c.From.IsZero() {
			c.From, c.Through = r.lo, r.hi
			continue
		}
		if r.lo.Before(c.From) {
			c.From = r.lo
		}
		if r.hi.After(c.Through) {
			c.Through = r.hi
		}
	}
	c.Epoch = epoch
	c.AccountingVersion = importAccountingOf(j.source)
	if !j.namesUnread && j.incomplete != IncompleteMigration {
		c.ProjectsVersion = projectsVersion
	}
	c.Archived = j.isRollout()
	c.Background = j.isRollout() && !j.backgroundUnread
	c.Subagents = j.isTranscript() && !j.subagentsUnread
	if j.incomplete == IncompleteMigration {
		c.Subagents = j.baseCoverage.Subagents
		c.AccountingVersion = j.baseCoverage.AccountingVersion
		c.Archived = j.baseCoverage.Archived
		c.Background = j.baseCoverage.Background
	}
	c.SubagentsOpen = ""
	if j.isTranscript() && !c.Subagents {
		id, err := j.saveOpenSubagents(epoch, keptSubagents)
		if err != nil {
			return err
		}
		c.SubagentsOpen = id
	}
	c.Complete = j.incomplete == ""
	// Every pending log was tried this run: the ones that read are done, the ones that failed
	// again (and new failures) are in j.failed.
	tried := map[string]bool{}
	for _, r := range j.pend {
		tried[r.Key] = true
	}
	var retry []RetryFile
	for _, r := range c.Retry {
		if !tried[r.Key] {
			retry = append(retry, r)
		}
	}
	for _, f := range j.failed {
		merged := false
		for i := range retry {
			if retry[i].Key == f.Key {
				retry[i].Spans = append(retry[i].Spans, f.Spans...)
				merged = true
			}
		}
		if !merged {
			retry = append(retry, f)
		}
	}
	c.Retry = retry
	if j.recount && j.unread && len(j.keepDays) > 0 {
		// A kept day may hold the turns of a log that could not be read now. The span stays of the old
		// version, with the logs that version owed, and the next import settles it.
		c.AccountingVersion, c.Retry = j.baseCoverage.AccountingVersion, j.baseCoverage.Retry
	}
	led.Coverage[j.source] = c
	delete(led.Removed, j.source) // imported again on purpose
	if j.incomplete == "" {       // still owed: the retries keep their backoff and cap
		delete(led.Attempts, j.source)
	}
	delete(led.Cancelled, j.source)
	if auto && led.AutoRan == nil {
		t := now.UTC().Truncate(time.Second)
		led.AutoRan = &t
	}
	beforePrune := maps.Clone(led.Coverage)
	led.prune(now)
	*committed = true
	if len(j.usage) > 0 {
		usage, ok := loadAccounting(cache)
		if !ok {
			return errors.New("accounting history unreadable; left as it is")
		}
		window := windowFrom(j.now, 35)
		expired := func(r usageRecord) bool { return day(r.At) < window || r.At.Before(j.cleared) }
		var originals []countedRecord // those that leave with an entry replaced here
		for key, f := range j.usage {
			originals = usage.Files[key].leavingOriginals(originals, j.source, epoch, expired)
			usage.Files[key] = mergeImportedUsage(usage.Files[key], f, j.usageRanges[key])
		}
		usage.dropRepeats(j.source, epoch, expired, originals)
		if err := saveAccounting(cache, usage); err != nil {
			return err
		}
	}
	if err := writeImported(cache, led); err != nil {
		return err
	}
	if j.isTranscript() && c.SubagentsOpen == "" {
		if err := removeOpenSubagents(cache); err != nil {
			return err
		}
	}
	// Pruning can advance or remove another source's span. Carry forward
	// only this commit's changes, under the same lock as the write. A span
	// already changed by another importer must still fail the later check.
	for _, next := range following {
		if reflect.DeepEqual(beforePrune[next.source], next.baseCoverage) {
			next.baseCoverage = led.Coverage[next.source]
		}
	}
	return nil
}

func markAutoRan(cache string, now time.Time, resets int64) error {
	unlock, ok := lockWaitSince(cache, "perf.lock", resets)
	if !ok {
		return errors.New("readings busy; retry the import")
	}
	defer unlock()
	led, ok := LoadImported(cache)
	if !ok {
		return nil
	}
	if led.AutoRan == nil {
		t := now.UTC().Truncate(time.Second)
		led.AutoRan = &t
		return writeImported(cache, led)
	}
	return nil
}

func writeImported(cache string, led ImportLedger) error {
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		return err
	}
	return writeLedger(ImportPath(cache), led, maxFile)
}

// RemoveImported deletes exactly the imported rows and their coverage ("Remove imported history").
// The first-run marker stays so the import is not started again on its own.
func RemoveImported(cache string) error { return RemoveImportedUnder(cache, consent.Capture()) }

// RemoveImportedUnder is RemoveImported under the consent a.
func RemoveImportedUnder(cache string, a consent.Admission) error {
	unlock, ok := lockWait(cache, "perf.lock")
	if !ok {
		return errors.New("readings busy; retry")
	}
	defer unlock()
	led, ok := LoadImported(cache)
	if !ok {
		return errors.New("imported history unreadable; retry removal")
	}
	if err := removeImportedAccountingLocked(cache); err != nil {
		return err
	}
	// Every source with a recorded allow now is marked, imported or still owed: the user asked
	// for no imported history under these grants (macrevd-967-1).
	removed := led.Removed
	for _, source := range importSources {
		if mark := recordedMark(a, source); mark != nil {
			if removed == nil {
				removed = map[string]*GrantMark{}
			}
			removed[source] = mark
		}
	}
	// The user's earlier Cancel and the retry counts stay: a removal never re-arms an import.
	return writeImported(cache, ImportLedger{SchemaVersion: 1, RemovalGeneration: led.RemovalGeneration + 1,
		AutoRan: led.AutoRan, AutoRequested: led.AutoRequested, Removed: removed,
		Cancelled: led.Cancelled, Attempts: led.Attempts, Rows: []PerfRow{}})
}

// merge adds a row's sums into the ledger's row of the same configuration.
func (l *ImportLedger) merge(r PerfRow) {
	for i := range l.Rows {
		x := &l.Rows[i]
		if x.Day == r.Day && x.Source == r.Source && x.Model == r.Model && x.EffortStatus == r.EffortStatus && x.Effort == r.Effort &&
			x.Speed == r.Speed && x.Parser == r.Parser && x.Eligibility == r.Eligibility && sameEpoch(x.GrantEpoch, r.GrantEpoch) {
			if r.ObservedRequests > 0 {
				x.TokenKinds.add(r.TokenKinds, x.ObservedRequests == 0)
			}
			x.ObservedRequests += r.ObservedRequests
			x.ObservedOutputTokens += r.ObservedOutputTokens
			for _, slot := range r.Slots {
				x.mergeSlot(slot)
			}
			x.EligibleRequests += r.EligibleRequests
			x.EligibleOutputTokens += r.EligibleOutputTokens
			x.GenMs += r.GenMs
			x.Turns += r.Turns
			x.TurnMs += r.TurnMs
			x.TurnOutputTokens += r.TurnOutputTokens
			x.MixedConfigTurnsExcluded += r.MixedConfigTurnsExcluded
			x.TTFTMs = x.TTFTMs.merge(r.TTFTMs)
			x.TurnMsHist = x.TurnMsHist.merge(r.TurnMsHist)
			x.TurnTokensHist = x.TurnTokensHist.merge(r.TurnTokensHist)
			if r.LastAt != nil && (x.LastAt == nil || r.LastAt.After(*x.LastAt)) {
				t := *r.LastAt
				x.LastAt = &t
			}
			return
		}
	}
	l.Rows = append(l.Rows, r)
}

// prune keeps ImportMaxDays local days, at most maxRows rows and less than maxFile bytes, dropping
// the oldest days first and moving each source's coverage start past what went.
func (l *ImportLedger) prune(now time.Time) {
	from := windowFrom(now, ImportMaxDays)
	kept := l.Rows[:0]
	droppedDay := ""
	for _, r := range l.Rows {
		if r.Day >= from {
			kept = append(kept, r)
		} else if r.Day > droppedDay {
			droppedDay = r.Day
		}
	}
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].Day < kept[j].Day })
	if len(kept) > maxRows {
		if d := kept[len(kept)-maxRows-1].Day; d > droppedDay {
			droppedDay = d
		}
		kept = kept[len(kept)-maxRows:]
	}
	l.Rows = kept
	l.pruneProjects(from)
	// The file must stay readable: shrink whichever of the rows and the project entries takes more bytes,
	// oldest first, until it fits. Names alone cannot make the usage rows unreadable.
	for {
		b, _ := json.Marshal(l)
		if len(b) < maxFile || len(l.Rows) == 0 && len(l.Projects) == 0 {
			break
		}
		rows, _ := json.Marshal(l.Rows)
		projects, _ := json.Marshal(l.Projects)
		if len(l.Projects) > 0 && (len(l.Rows) == 0 || len(projects) >= len(rows)) {
			n := len(l.Projects) / 10
			if n == 0 {
				n = 1
			}
			l.Projects = l.Projects[n:]
			continue
		}
		n := len(l.Rows) / 10
		if n == 0 {
			n = 1
		}
		if d := l.Rows[n-1].Day; d > droppedDay {
			droppedDay = d
		}
		l.Rows = l.Rows[n:]
	}
	if droppedDay == "" {
		return
	}
	cut := dayStart(mustDay(nextDay(droppedDay)))
	partial := map[string]bool{}
	for _, row := range l.Rows {
		if row.Day == droppedDay {
			partial[row.Source] = true
		}
	}
	for s, c := range l.Coverage {
		if partial[s] {
			c.PartialDay = droppedDay
		}
		if c.From.Before(cut) {
			c.From = cut
		}
		if !c.From.Before(c.Through) {
			if !partial[s] {
				delete(l.Coverage, s)
				continue
			}
			c.From = time.Time{}
			c.Complete = false
		}
		l.Coverage[s] = c
	}
	// A day that is no longer covered is read again by the next import, which adds its names again:
	// the project entries leave with the usage rows of their days.
	covered := l.Projects[:0]
	for _, p := range l.Projects {
		if c, ok := l.Coverage[p.Source]; ok && (p.Day == c.PartialDay || !c.From.IsZero() && p.Day >= day(c.From)) {
			covered = append(covered, p)
		}
	}
	l.Projects = covered
}

func mustDay(d string) time.Time {
	t, err := time.ParseInLocation("2006-01-02", d, time.Local)
	if err != nil {
		return time.Now()
	}
	return t
}

// ImportCoverage is what the importer has covered for one source: local days, no paths.
type ImportCoverage struct {
	Source  string
	From    string // first local day, YYYY-MM-DD
	Through string // last local day, YYYY-MM-DD
	Rows    int
}

// ImportState is the read-only view Settings shows: nothing is read from the logs.
type ImportState struct {
	AutoRan  bool
	Rows     int
	Coverage []ImportCoverage
}

// ImportedCoverage is one source's coverage end and imported row count; ok is false when the
// source has none. It reads imported.json only.
func ImportedCoverage(cache, source string) (through time.Time, rows int, ok bool) {
	l, readable := LoadImported(cache)
	if !readable {
		return time.Time{}, 0, false
	}
	c, has := l.Coverage[source]
	if !has || c.Through.IsZero() {
		return time.Time{}, 0, false
	}
	for _, r := range l.Rows {
		if r.Source == source {
			rows++
		}
	}
	return c.Through, rows, true
}

// ImportStatus reads imported.json only.
func ImportStatus(cache string) ImportState {
	l, ok := LoadImported(cache)
	st := ImportState{Coverage: []ImportCoverage{}}
	if !ok {
		return st
	}
	st.AutoRan, st.Rows = l.AutoRan != nil, len(l.Rows)
	for _, src := range importSources {
		c, has := l.Coverage[src]
		if !has {
			continue
		}
		n := 0
		for _, r := range l.Rows {
			if r.Source == src {
				n++
			}
		}
		start := c.PartialDay
		if start == "" && !c.From.IsZero() {
			start = day(c.From)
		}
		if start == "" || c.Through.IsZero() {
			continue
		}
		st.Coverage = append(st.Coverage, ImportCoverage{Source: src, From: start, Through: day(c.Through.Add(-time.Second)), Rows: n})
	}
	return st
}

// lockWait: the live observers hold perf.lock only for a moment, so an import waits a few seconds for
// it instead of failing.
func lockWait(cache, name string) (func(), bool) {
	return lockWaitSince(cache, name, ledgerResets(cache))
}

// lockWaitSince refuses a writer that has seen fewer resets than the ledgers: `modelplan reset` ran
// after it started, and what it is about to write belongs to the erased profile.
func lockWaitSince(cache, name string, resets int64) (func(), bool) {
	for i := 0; i < 50; i++ {
		if unlock, ok := lock(cache, name); ok {
			if ledgerResets(cache) != resets {
				unlock()
				return nil, false
			}
			return unlock, true
		}
		time.Sleep(100 * time.Millisecond)
	}
	return nil, false
}

// CheckUsage uses the same log discovery and accounting parsers as history
// import, and the same database readers as live observation. No ledger is saved.
func CheckUsage(ctx context.Context, source, home, codexHome string, now time.Time, admission consent.Admission) (int, []string, string) {
	_, _, allowed := sourceAdmitted(admission, source)
	if Off() || !allowed {
		return 0, nil, "SKIP"
	}
	_, _, live := sourceAdmitted(consent.Capture(), source)
	if !live || !consent.CurrentFence(admission.Fence()) {
		return 0, nil, "SKIP"
	}
	admitted := func() error {
		if !consent.CurrentFence(admission.Fence()) {
			return errGrantWithdrawn
		}
		return ctx.Err()
	}
	cutoff := now.AddDate(0, 0, -30)
	sessions, models := map[string]bool{}, map[string]bool{}
	state := ""
	add := func(session, model string, at time.Time) {
		if at.Before(cutoff) || at.After(now) {
			return
		}
		if session != "" {
			sessions[session] = true
		}
		if model != "" && model != "unknown" {
			models[model] = true
		}
	}
	switch source {
	case toolid.ClaudeCodeSource, toolid.Codex:
		root := os.Getenv("CLAUDE_CONFIG_DIR")
		if root == "" {
			root = filepath.Join(home, ".claude")
		}
		job := importJob{source: source, root: &ImportRoot{Dir: root}, dirs: []string{"projects"}, walkAdmission: admitted}
		if source == toolid.Codex {
			job.root.Dir, job.dirs, job.prefix = codexHome, CodexImportDirs, "rollout-"
		}
		files, complete := job.walk(ctx, cutoff)
		if !complete {
			if errors.Is(admitted(), errGrantWithdrawn) {
				return 0, nil, "SKIP"
			}
			return 0, nil, "FAIL"
		}
		for _, path := range files {
			if err := admitted(); err != nil {
				return 0, nil, "SKIP"
			}
			if source == toolid.Codex {
				path = existingRolloutEncoding(path)
			}
			p := newAccountingLogParser(source, path)
			p.diagnostic = &usageDiagnostic{}
			if _, err := readWhole(admitted, path, p); err != nil {
				if errors.Is(err, errGrantWithdrawn) {
					return 0, nil, "SKIP"
				}
				return 0, nil, "FAIL"
			}
			if p.diagnostic.invalid {
				return 0, nil, "FAIL"
			}
			session := p.session
			if session == "" {
				session = fileKey(path)
			}
			for i, record := range p.records {
				recorded := session
				if source == toolid.ClaudeCodeSource {
					recorded = p.diagnostic.claudeSessions[i]
				}
				add(recorded, record.Model, record.At)
			}
		}
	case toolid.OpenCodeSource, toolid.ZCodeSource:
		path := ZCodeDB(home)
		read := readZCode(zcodeSessionID)
		lastRowQuery := "SELECT COALESCE(MAX(rowid), 0) FROM model_usage"
		if source == toolid.OpenCodeSource {
			path = OpenCodeDB(home)
			read = func(db *sql.DB, after int64, _ []int64) ([]dbRow, error) {
				return queryOpenCodeAll(db, true, "m.rowid > ?", after)
			}
			lastRowQuery = "SELECT COALESCE(MAX(rowid), 0) FROM session_message WHERE type IN ('assistant', 'compaction')"
		}
		if err := admitted(); err != nil {
			return 0, nil, "SKIP"
		}
		if _, err := os.Stat(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return 0, nil, "FAIL"
		}
		db, err := openRO(path)
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil, "SKIP"
		}
		if err != nil {
			return 0, nil, "FAIL"
		}
		defer db.Close()
		if err := admitted(); err != nil {
			return 0, nil, "SKIP"
		}
		var last, after int64
		unreadable := false
		if err := db.QueryRowContext(ctx, lastRowQuery).Scan(&last); err != nil {
			return 0, nil, "FAIL"
		}
		for after < last {
			if err := admitted(); err != nil {
				return 0, nil, "SKIP"
			}
			rows, err := read(db, after, nil)
			if err != nil || len(rows) == 0 {
				return 0, nil, "FAIL"
			}
			for _, r := range rows {
				after = max(after, r.rowid)
				if r.rowid <= last && r.end > 0 {
					at := time.UnixMilli(r.start)
					if r.badTokens && !at.Before(cutoff) && !at.After(now) {
						unreadable = true // #2894: the later records are still read
						continue
					}
					add(r.session, r.model, at)
				}
			}
		}
		if unreadable {
			state = "FAIL"
		}
	}
	if err := admitted(); err != nil {
		return 0, nil, "SKIP"
	}
	ids := make([]string, 0, len(models))
	for id := range models {
		ids = append(ids, id)
	}
	return len(sessions), ids, state
}

// isZstRollout: a Codex rollout Codex compressed (name.jsonl.zst).
func isZstRollout(path string) bool { return strings.HasSuffix(path, ".jsonl.zst") }

// otherRolloutEncoding is the same rollout in its other encoding ("" for any other file).
func otherRolloutEncoding(path string) string {
	switch {
	case isZstRollout(path):
		return strings.TrimSuffix(path, ".zst")
	case strings.HasSuffix(path, ".jsonl"):
		return path + ".zst"
	}
	return ""
}

// existingRolloutEncoding resolves a rollout moved between discovery and reading.
func existingRolloutEncoding(path string) string {
	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		if other := otherRolloutEncoding(path); other != "" {
			return other
		}
	}
	return path
}
