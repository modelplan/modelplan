package speed

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/historysource"
	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// The performance ledger, <cache>/observed/perf.json, runs beside speed.json and never merges with
// it. Its rows also count every request the parsers saw, keep turn sums and the time of the newest
// sample, and say which parser and which validity rule produced them, so their figures are sums
// that add up across days rather than rates. It starts at Since: only turns that started at or
// after it are counted, so log content read before it can never be counted again. speed.json keeps
// being written as before, by this CLI and older ones. Each write also rolls its days up into
// daily-long.json (daily.go), which keeps them for a year.

const (
	PerfKeep = 35 * 24 * time.Hour // a 30-day view stays complete on any day
	// Parsers and the validity rule of a generation sample; rows of different ones never merge.
	ParserCodex   = historysource.CodexRolloutV1
	ParserClaude  = historysource.ClaudeTranscriptV1
	EligibilityV1 = "gen-v1"
)

// PerfLedger is perf.json's content.
type PerfLedger struct {
	UsageRows []PerfRow `json:"-"` // response accounting, loaded independently of timing samples
	// UsageSessions: the same responses by the log they came from (PerfSession.Key), each counted once.
	UsageSessions map[string][]SessionResponse `json:"-"`
	usageScans    *usageScans                  // what the response accounting has read (accounting.go)
	// subagentImports: the imported rows of subagents' usage, apart from the timing rows (WithImported).
	subagentImports []PerfRow
	SchemaVersion   int               `json:"schemaVersion"`
	Since           time.Time         `json:"since"` // UTC, when the file was created
	Hourly          []Hourly          `json:"hourly,omitempty"`
	Live            []LiveRecord      `json:"live,omitempty"`
	Rows            []PerfRow         `json:"rows"`
	Shed            []ShedDay         `json:"shed,omitempty"`
	Sessions        []PerfSession     `json:"sessions,omitempty"`
	Files           map[string]Cursor `json:"files,omitempty"`
	Counted         []CountedRequest  `json:"counted,omitempty"` // Claude requests already counted (speed.go)
	// Stores: how far each agent database was read (sqlite.go).
	Stores map[string]DBCursor `json:"stores,omitempty"`

	admission         consent.Admission
	project           func(source, cwd string, np nativeProject) projectInfo // while observing: names a session's project
	codexNames        map[string]codexThreadLabels                           // while observing: Codex names and titles read this run
	titles            bool                                                   // while observing: project labels are on, so session titles are kept
	subscription      string                                                 // while observing: the harness account's reference
	subscriptionSince time.Time                                              // while observing: work started earlier does not take subscription (ZC-1)
	codexHold         *CodexHold
	appAway           func(time.Time) bool         // while observing: the app is known not to have run then (app_runs.go)
	endpoint          ClaudeEndpoint               // while observing: where the caller sees Claude Code run
	zcodeAllows       func(time.Time, string) bool // current ZCode attribution gate
	cleared           Cleared                      // while observing: the clear boundaries (cleared.go)
	zsplit            bool                         // saved ZCode /1 usage was normalised on load: the next write keeps it
	titlesDropped     bool                         // stored titles of unstated origin were dropped on load: the next write erases them (#4252)

	recordedDeferredLink bool    // this scan must commit its omission proofs together with its cursor
	removedDays          []Daily // proven removals for this write only
}

// ShedDay: the newest local day of which a size limit removed a row of source. The day's counts cannot tell: the rows
// that stay can grow past what went.
type ShedDay struct {
	Day    string `json:"day"`
	Source string `json:"source"`
}

// shed drops the n oldest rows for a size limit and notes their days.
func (l *PerfLedger) shed(n int) {
	for _, r := range l.Rows[:n] {
		if r.ObservedRequests == 0 {
			continue
		}
		i := slices.IndexFunc(l.Shed, func(s ShedDay) bool { return s.Source == r.Source })
		if i < 0 {
			l.Shed = append(l.Shed, ShedDay{Day: r.Day, Source: r.Source})
		} else if r.Day > l.Shed[i].Day {
			l.Shed[i].Day = r.Day
		}
	}
	l.Rows = l.Rows[n:]
}

// Ingest: what the caller knows while the ledger reads new turns. Labels: project labels are on
// (while off, none is kept). Subscription: the reference of the account the harness is signed in
// to now (quota's identity.go), "" when unknown.
type Ingest struct {
	Labels       bool
	Subscription string
	// SubscriptionSince (ZCode, b11-owner-7 ZC-1): only a request that started at or after it takes
	// Subscription; earlier work may be another account's and stays unbound. Zero binds all.
	SubscriptionSince time.Time
	CodexHold         *CodexHold
	CodexVerification CodexVerification
	// ZCodeAllows tests the recorded turn's start and storefront against the verified subscription.
	ZCodeAllows func(time.Time, string) bool
	// Endpoint: where the caller sees the Claude Code session run. It stands for the turns read now
	// whose log does not say, as Subscription does for the account; unknown leaves them unassigned.
	Endpoint ClaudeEndpoint
}

// PerfSession is one harness session (a Claude Code transcript, a Codex thread), known only by a
// random reference. It holds no title, path or session id: Key is the log's file key, as the
// cursors use, and never leaves this file.
type PerfSession struct {
	GrantEpoch *GrantEpoch `json:"grantEpoch,omitempty"`
	Ref        string      `json:"ref"`
	Key        string      `json:"key"`
	Source     string      `json:"source"`
	// ProjectRef: the opaque reference of the session's project (project.go), "" when its log
	// records no working directory. ProjectLabel: the project folder's name, only while project
	// labels are on.
	ProjectRef   string `json:"projectRef,omitempty"`
	ProjectLabel string `json:"projectLabel,omitempty"`
	// ProjectRule: the project rule that set ProjectRef (0 = the old git-root grouping, 1 = each tool's own
	// definition, G3-100, 2 = the repository root with worktrees merged, then a workspace, then a bucket, D470). An older session is re-attributed once on its next observation.
	ProjectRule int `json:"projectRule,omitempty"`
	// ProjectKind: repo | workspace | independent | home | none (projectid.go); "" for a session recorded before it.
	ProjectKind string `json:"projectKind,omitempty"`
	// Title: the title the person or the tool gave the session, only while project labels are on (D470 3), and
	// TitleOrigin what is known about it (titleorigin.go). A first message or a title of unknown origin is never kept
	// (#4252). Read it through StatedTitle. Local only, like the label.
	Title       string      `json:"title,omitempty"`
	TitleOrigin TitleOrigin `json:"titleOrigin,omitempty"`
	// SubscriptionRef: the account the harness was signed in to when the session's first turn
	// with a known one was read; "" when unknown.
	SubscriptionRef string `json:"subscriptionRef,omitempty"`
	// Unbound prevents older engines from assigning a held session. Only
	// settlement of an explicit hold can reverse this mark.
	Unbound       bool          `json:"unbound,omitempty"`
	Held          *CodexHold    `json:"held,omitempty"`
	BindingReason BindingReason `json:"bindingReason,omitempty"`
	// AppNotRunning: the record that found the session before_cutoff was made while the app was not running. An older
	// engine drops it and keeps the reason it knows.
	AppNotRunning bool `json:"appNotRunning,omitempty"`
	// Endpoint says why a Claude Code session is unbound: "other", it did not all run on Claude's own
	// endpoint; "unrecorded", nothing says where it ran.
	Endpoint ClaudeEndpoint `json:"endpoint,omitempty"`
	FirstAt  time.Time      `json:"firstAt"` // its first counted turn's start, to the minute
	LastAt   time.Time      `json:"lastAt"`  // its newest sample's completion, to the minute
	Days     []SessionDay   `json:"days"`
	// LastRequests: the newest request of each model (perf_session_request.go). Absent in an older ledger: nothing known.
	LastRequests []SessionRequest `json:"lastRequests,omitempty"`
}

// SessionDay: what one configuration of a session produced on one local day.
type SessionDay struct {
	Day                  string `json:"day"`
	Model                string `json:"model"`
	EffortStatus         string `json:"effortStatus"`
	Effort               string `json:"effort,omitempty"`
	Speed                string `json:"speed,omitempty"`
	ObservedRequests     int    `json:"observedRequests"`
	ObservedOutputTokens int64  `json:"observedOutputTokens"`
	// Kinds are the day's input, cache-read and cache-write sums (CKP-STRIP-16): each is unknown, never zero, unless
	// every recorded request supplied it. Absent for days recorded before they were kept, which read as unknown.
	Kinds *TokenKinds `json:"tokenKinds,omitempty"`
	// EndpointBuckets record only the portion read with a verified provider.
	EndpointBuckets []sessionEndpointBucket `json:"endpointBuckets,omitempty"`
	// Slots record the known time buckets for sources with time-sensitive pricing.
	Slots []CostSlot `json:"slots,omitempty"`
}

type sessionEndpointBucket struct {
	Provider string `json:"provider"`
	tokenacct.Buckets
}

// PerfRow is one local day of one configuration, as one parser read it.
type PerfRow struct {
	GrantEpoch *GrantEpoch `json:"grantEpoch,omitempty"`
	TokenKinds
	Day          string `json:"day"` // local date of the turns' start, YYYY-MM-DD
	Source       string `json:"source"`
	Model        string `json:"model"`
	EffortStatus string `json:"effortStatus"`     // reported | unreported
	Effort       string `json:"effort,omitempty"` // native key; "" when unreported
	Speed        string `json:"speed,omitempty"`
	Parser       string `json:"parser"`
	Eligibility  string `json:"eligibility"`
	// Every request the parser saw in a finished turn, counted once, eligible or not.
	ObservedRequests     int   `json:"observedRequests"`
	ObservedOutputTokens int64 `json:"observedOutputTokens"`
	// The requests that pass Eligibility: the basis of the generation rate.
	EligibleRequests     int   `json:"eligibleRequests"`
	EligibleOutputTokens int64 `json:"eligibleOutputTokens"`
	GenMs                int64 `json:"genMs"`
	// End to end: requests whose first token is unknown, timed from start to end with the wait
	// included. Never part of the generation rate above.
	EndToEndRequests     int   `json:"endToEndRequests,omitempty"`
	EndToEndOutputTokens int64 `json:"endToEndOutputTokens,omitempty"`
	EndToEndMs           int64 `json:"endToEndMs,omitempty"`
	// Finished turns under this one configuration, tools included; a turn whose requests ran under
	// more than one configuration is only counted as excluded.
	Turns                    int   `json:"turns"`
	TurnMs                   int64 `json:"turnMs"`
	TurnOutputTokens         int64 `json:"turnOutputTokens"`
	MixedConfigTurnsExcluded int   `json:"mixedConfigTurnsExcluded"`
	TTFTMs                   Hist  `json:"ttftMs,omitempty"`
	TurnMsHist               Hist  `json:"turnMsHist,omitempty"`
	TurnTokensHist           Hist  `json:"turnTokensHist,omitempty"`
	// LastAt: when the newest sample in the row completed (UTC, to the minute).
	LastAt *time.Time `json:"lastAt,omitempty"`
	// Origin: "import" on rows the history importer made (import.go); empty on live rows.
	Origin string `json:"origin,omitempty"`
	// Responses: on response-accounting rows only, each counted response in the row, so a
	// price can be applied per request (cost.go). Never stored; rebuilt from the ledger.
	Responses []Response `json:"-"`
	// Slots retain known token kinds by half hour of the request's end and, for
	// ZCode, by verified price provider. Older rows have day totals only.
	Slots []CostSlot `json:"slots,omitempty"`
}

// PerfPath is the ledger file.
func PerfPath(cache string) string { return filepath.Join(cache, "observed", "perf.json") }

// LoadPerf reads the ledger. A missing file is a new, empty ledger (zero Since). ok is false when
// the file is there but cannot be used (unreadable, too large, another schema or no Since); it is
// then left as it is and nothing is reported from it.
func LoadPerf(cache string) (PerfLedger, bool) {
	l, ok := loadPerf(cache)
	if ok {
		l = accountingOverlay(cache, l)
	}
	return l, ok
}
func loadPerf(cache string) (l PerfLedger, ok bool) {
	return loadPerfUpTo(cache, maxFile, false)
}

func loadPerfForWrite(cache string) (PerfLedger, bool) {
	return loadPerfUpTo(cache, recoverMax, true)
}

// A schema 1 watermark contains only database cursors. Decode the narrow
// format strictly so a writer cannot discard unknown data as an empty ledger.
func legacyWatermarks(data []byte, l PerfLedger) bool {
	if l.SchemaVersion != 1 || l.Stores == nil {
		return false
	}
	var legacy struct {
		SchemaVersion int                  `json:"schemaVersion"`
		Stores        map[string]*DBCursor `json:"stores"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&legacy) != nil {
		return false
	}
	for _, cursor := range legacy.Stores {
		if cursor == nil || cursor.RowID < 0 {
			return false
		}
	}
	return true
}

// loadPerfUpTo reads perf.json up to limit bytes. Readers use maxFile; the writer uses recoverMax, so a file that grew past the
// reader limit is read whole and shrunk by the next write instead of staying unreadable for good.
func loadPerfUpTo(cache string, limit int, allowWatermarks bool) (l PerfLedger, ok bool) {
	data, missing, err := readLedgerBytes(PerfPath(cache), limit)
	if missing {
		return PerfLedger{SchemaVersion: LedgerSchema}, true
	}
	if err != nil || json.Unmarshal(data, &l) != nil || l.SchemaVersion < 1 || l.SchemaVersion > LedgerSchema {
		return PerfLedger{}, false // another schema (a newer build's) is not ours to read or overwrite
	}
	if l.Since.IsZero() && (!allowWatermarks || !legacyWatermarks(data, l)) {
		return PerfLedger{}, false
	}
	// The ZCode split of saved /1 usage runs only for a schema 1 file (a later one is never split again). The next
	// write keeps it and stamps LedgerSchema.
	split := l.SchemaVersion == 1 && l.splitZCodeV1()
	if l.SchemaVersion < 3 {
		// ZC-1b: before schema 3 ZCode usage was recorded with no verified account and no mark saying so.
		for i := range l.Sessions {
			if s := &l.Sessions[i]; s.Source == legacyZCodeSource && s.SubscriptionRef == "" {
				s.Unbound = true
			}
		}
	}
	l.zsplit = split || l.SchemaVersion != LedgerSchema // readers see it at once; the next write keeps it
	l.titlesDropped = l.dropUnstatedTitles()
	l.SchemaVersion = LedgerSchema
	return l, true
}

// observePerf: as observe, for perf.json. A new ledger is written even with nothing in it yet, so
// that its Since holds.
func observePerf(cache string, now time.Time, in Ingest, f func(*PerfLedger) bool) error {
	labels := in.Labels
	if Off() {
		return nil
	}
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		return nil
	}
	defer unlock()
	l, ok := loadPerfForWrite(cache)
	if !ok {
		return nil // not ours to overwrite
	}
	oversize := false
	if fi, err := os.Stat(PerfPath(cache)); err == nil && fi.Size() > maxFile {
		oversize = true // written by an older build or grown past the limit: the next write shrinks it
	}
	created := l.Since.IsZero()
	if created {
		l.Since = now.UTC().Truncate(time.Second)
	}
	if l.Files == nil {
		l.Files = map[string]Cursor{}
	}
	l.project, l.subscription, l.subscriptionSince, l.titles = projectorInfo(cache, labels), in.Subscription, in.SubscriptionSince, labels
	l.zcodeAllows, l.endpoint = in.ZCodeAllows, in.Endpoint
	l.codexHold = in.CodexHold
	l.appAway = func(at time.Time) bool { return appNotRunning(cache, at) }
	l.admission = consent.Capture()
	l.cleared = LoadCleared(cache)
	if l.cleared.Newer {
		return nil
	}
	if err := l.cleared.check(); err != nil {
		return err
	}
	var previous []Daily
	if len(l.Shed) > 0 {
		previous = rollup(l.Rows, "")
	}
	// A verification can be published while this ledger is unreadable. Settle every hold it
	// covers, also of idle sessions. Without a verification the holds wait for the next one.
	changed := in.CodexHold == nil && in.CodexVerification.Ref != "" && l.settleCodexSessions(in.CodexVerification)
	for i := range l.Sessions {
		if s := &l.Sessions[i]; !labels {
			changed = s.clearTitle() || s.ProjectLabel != "" || changed
			s.ProjectLabel = ""
		}
	}
	for i := range l.Live {
		if !labels && l.Live[i].ProjectLabel != "" {
			l.Live[i].ProjectLabel, changed = "", true
		}
	}
	if !f(&l) && !created && !changed && !oversize && !l.zsplit && !l.titlesDropped {
		return nil
	}
	roll := rollup(l.Rows, "") // before pruning, so days perf.json lets go are kept in daily-long.json
	if len(l.Shed) > 0 {
		long, ok := LoadLong(cache)
		if !ok {
			return errors.New("daily history unreadable; retry observation")
		}
		long.subtractRemoved(l.removedDays)
		prior := LongLedger{Rows: previous}
		prior.subtractRemoved(l.removedDays)
		carryPrunedDays(roll, prior.Rows, long.Rows, l.Shed)
	}
	b := l.prune(now)
	if b == nil {
		if l.recordedDeferredLink {
			return errors.New("performance ledger is full; OpenCode deferred requests will be retried")
		}
		// nothing fits under the load limit: keep the old file rather than write one the loader would refuse.
		// Normalised ZCode usage still reaches the long ledger, which is not bound by that limit.
		if l.zsplit {
			return observeLong(cache, now, l.Since, roll)
		}
		return nil
	}
	if err := write(PerfPath(cache), b); err != nil {
		return err
	}
	return observeLong(cache, now, l.Since, roll, l.removedDays...)
}

func (l *PerfLedger) scan(path, source, parser string, p parser, now time.Time) bool {
	return l.scanFresh(path, source, parser, p, nil, now)
}

// scanFresh is scan with a second, unused parser for the once-only re-attribution of an older session (nil: none).
func (l *PerfLedger) scanFresh(path, source, parser string, p, fresh parser, now time.Time) bool {
	migrated := l.reattribute(path, source, fresh, now)
	if cp, ok := p.(*claudeParser); ok {
		migrated = l.recallEndpoint(path, cp, now) || migrated
	}
	done, changed := scanLog(l.Files, path, source, p, now)
	changed = changed || migrated
	thread := ""
	if source == "codex" {
		thread = codexThreadOfPath(path)
	}
	for _, t := range done {
		l.add(source, parser, t)
		if thread != "" {
			t.np.Thread = thread
		}
		l.addSession(fileKey(path), source, t)
	}
	// b11-owner-16: a session already recorded that this read gave no turn to is still given the title and project
	// its tool keeps (a Codex thread by the id in the file name; a Claude title written after the last turn).
	if thread != "" && l.backfillCodexThread(fileKey(path), thread) {
		changed = true
	}
	if cp, ok := p.(*claudeParser); ok && l.titles && l.titleSessions(fileKey(path), source, cp.customTitle, cp.aiTitle) {
		changed = true
	}
	return changed
}

// titleSessions: a transcript's own title entries, read in this pass, reach the sessions of that transcript even when
// no turn finished in it. A user-set title replaces the stored one; a generated one only fills an empty title.
func (l *PerfLedger) titleSessions(key, source, custom, ai string) bool {
	changed := false
	for i := range l.Sessions {
		s := &l.Sessions[i]
		if s.Key != key || s.Source != source {
			continue
		}
		if cleanTitle(custom) != "" {
			changed = s.noteTitle(custom, titleOriginOf(source)) || changed
		} else if s.StatedTitle() == "" {
			changed = s.noteTitle(ai, titleOriginOf(source)) || changed
		}
	}
	return changed
}

// attribute names a session's project from a turn's working directory and the tool's own project. The first
// working directory names the project; a label comes once labels are on. A session recorded under an older rule
// is recomputed once under the current one, dropping a guessed project.
func (l *PerfLedger) attribute(s *PerfSession, key, source, cwd string, np nativeProject, epoch *GrantEpoch) {
	if (cwd == "" && np.ID == "" && np.Thread == "") || l.project == nil || !(s.ProjectRule < projectRule || s.ProjectRef == "" || s.ProjectLabel == "" || s.ProjectKind == "") {
		return
	}
	p := l.project(source, cwd, np)
	ref, label := p.Ref, p.Label
	if s.ProjectRule < projectRule {
		// macrevb-909-1: the live record of the same session carries the old guess too; it follows the
		// recomputed project at once instead of waiting for (or outliving) its next live observation.
		for i := range l.Live {
			if l.Live[i].Key == key && l.Live[i].Source == source && sameEpoch(l.Live[i].GrantEpoch, epoch) && l.Live[i].ProjectRef == s.ProjectRef {
				l.Live[i].ProjectRef, l.Live[i].ProjectLabel = ref, label
			}
		}
		s.ProjectRef, s.ProjectLabel, s.ProjectKind, s.ProjectRule = ref, label, p.Kind, projectRule
	} else if s.ProjectRef == "" {
		s.ProjectRef, s.ProjectLabel, s.ProjectKind = ref, label, p.Kind
	} else if ref == s.ProjectRef {
		s.ProjectLabel, s.ProjectKind = label, p.Kind
	}
}

// stale: the sessions of a log (by key) recorded under an older project rule.
func (l *PerfLedger) stale(key, source string) []*PerfSession {
	var out []*PerfSession
	for i := range l.Sessions {
		if s := &l.Sessions[i]; s.Key == key && s.Source == source && s.ProjectRule < projectRule {
			out = append(out, s)
		}
	}
	return out
}

// reattribute re-reads a log whose session was recorded under an older project rule, only for the working
// directory and the tool's project of its first turn, and recomputes the project once (macrevb-1299-4). The
// session's counts are untouched and the log's cursor is not moved: a session with no new turns is migrated too.
func (l *PerfLedger) reattribute(path, source string, fresh parser, now time.Time) bool {
	key := fileKey(path)
	stale := l.stale(key, source)
	if len(stale) == 0 || l.project == nil || fresh == nil {
		return false
	}
	if fi, err := os.Stat(path); err != nil || !fi.Mode().IsRegular() {
		return false // not readable now: tried again on a later run
	}
	done, _ := scanLog(map[string]Cursor{}, path, source, fresh, now)
	thread := ""
	if source == "codex" {
		thread = codexThreadOfPath(path)
	}
	for _, t := range done {
		if thread != "" {
			t.np.Thread = thread
		}
		if t.cwd == "" && t.np.ID == "" && t.np.Thread == "" {
			continue
		}
		np := t.np
		if np.Title == "" && source == "codex" && np.Thread != "" {
			np.Title = l.codexLabels(np.Thread).name
		}
		for _, s := range stale {
			l.attribute(s, key, source, t.cwd, np, s.GrantEpoch)
		}
		break
	}
	for _, s := range stale {
		if s.ProjectRule < projectRule {
			// The log no longer says where the session ran: the older rule's guess is dropped, not kept.
			l.dropStale(s, key, source)
		}
	}
	return true
}

// dropStale ends an older session's guessed project when the current rule cannot recompute it: no project.
func (l *PerfLedger) dropStale(s *PerfSession, key, source string) {
	for i := range l.Live {
		if l.Live[i].Key == key && l.Live[i].Source == source && sameEpoch(l.Live[i].GrantEpoch, s.GrantEpoch) && l.Live[i].ProjectRef == s.ProjectRef {
			l.Live[i].ProjectRef, l.Live[i].ProjectLabel = "", ""
		}
	}
	s.ProjectRef, s.ProjectLabel, s.ProjectKind, s.ProjectRule = "", "", KindNone, projectRule
}

// maxSessions: the sessions kept; the ones last active longest ago go first.
const maxSessions = 2000

func (l *PerfLedger) addSession(key, source string, t turn) {
	if t.at.IsZero() || t.at.Before(l.Since) || t.at.Before(l.start(source)) || len(t.all) == 0 {
		return
	}
	epoch := currentEpoch(l.admission, source)
	var s *PerfSession
	for i := range l.Sessions {
		if l.Sessions[i].Key == key && l.Sessions[i].Source == source && sameEpoch(l.Sessions[i].GrantEpoch, epoch) {
			s = &l.Sessions[i]
		}
	}
	start := t.at.UTC().Truncate(time.Minute)
	first := s == nil // this request is the session's first: its own start is exact, FirstAt is to the minute
	if s == nil {
		ref := newRef()
		for _, r := range l.Live {
			if r.Key == key && r.Source == source && sameEpoch(r.GrantEpoch, epoch) {
				ref = r.Ref
				break
			}
		}
		l.Sessions = append(l.Sessions, PerfSession{GrantEpoch: epoch, Ref: ref, Key: key, Source: source, FirstAt: start, LastAt: start})
		s = &l.Sessions[len(l.Sessions)-1]
	}
	if start.Before(s.FirstAt) {
		s.FirstAt = start
	}
	if e := l.turnEndpoint(source, t); e == ClaudeEndpointOwn {
		l.bindSession(s, t.at, first, t.zcodeUnattributed)
	} else {
		l.disown(s, e)
	}
	// The project label guard uses the tool's own title regardless of display settings and of its origin.
	np, origin := t.np, titleOriginOf(source)
	if np.Title == "" && source == "codex" && np.Thread != "" {
		labels := l.codexLabels(np.Thread)
		np.Title, origin = labels.name, labels.origin()
	}
	l.attribute(s, key, source, t.cwd, np, epoch)
	if l.titles {
		s.noteTitle(np.Title, origin)
	}
	d := day(t.at)
	for _, q := range t.all {
		if q.cfg.model == "" {
			continue
		}
		status := "reported"
		if q.cfg.effort == "" {
			status = "unreported"
		}
		var x *SessionDay
		for i := range s.Days {
			y := &s.Days[i]
			if y.Day == d && y.Model == q.cfg.model && y.EffortStatus == status && y.Effort == q.cfg.effort && y.Speed == q.cfg.speed {
				x = y
			}
		}
		if x == nil {
			s.Days = append(s.Days, SessionDay{Day: d, Model: q.cfg.model, EffortStatus: status, Effort: q.cfg.effort, Speed: q.cfg.speed})
			x = &s.Days[len(s.Days)-1]
		}
		if x.Kinds == nil {
			x.Kinds = &TokenKinds{}
		}
		x.Kinds.add(q.TokenKinds, x.ObservedRequests == 0)
		if source == "zcode" && q.priceProvider != "" {
			x.addEndpoint(q)
		}
		if slotted(source) {
			row := PerfRow{Slots: x.Slots}
			row.addSlot(q)
			x.Slots = row.Slots
		}
		x.ObservedRequests++
		x.ObservedOutputTokens += q.out
		s.noteRequest(q)
		if e := q.end.UTC().Truncate(time.Minute); e.After(s.LastAt) {
			s.LastAt = e
		}
	}
	if e := t.at.Add(t.dur).UTC().Truncate(time.Minute); t.dur > 0 && e.After(s.LastAt) {
		s.LastAt = e
	}
}

func (d *SessionDay) addEndpoint(q request) {
	slot, ok := slotOf(q)
	if !ok {
		return
	}
	for i := range d.EndpointBuckets {
		if bucket := &d.EndpointBuckets[i]; bucket.Provider == slot.Provider {
			bucket.Add(slot.buckets())
			return
		}
	}
	d.EndpointBuckets = append(d.EndpointBuckets, sessionEndpointBucket{Provider: slot.Provider, Buckets: slot.buckets()})
}

// start: the earliest time a live turn of source counts from: its grant, or the tool's last clear.
func (l *PerfLedger) start(source string) time.Time {
	at := grantStart(l.admission, source)
	if f := l.cleared.floor(source); f.After(at) {
		at = f
	}
	return at
}

// newRef: a random reference, so a session is known here without any id of its own.
func newRef() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (l *PerfLedger) add(source, parser string, t turn) {
	if t.at.IsZero() || t.at.Before(l.Since) || t.at.Before(l.start(source)) {
		return // started before the ledger did
	}
	l.addTurn(source, parser, t, true)
}

// addTurn counts one finished turn without the live ledger's start and grant checks; the history
// importer (import.go) uses it for turns that predate both. hourly: also feed the hourly view.
func (l *PerfLedger) addTurn(source, parser string, t turn, hourly bool) {
	d := day(t.at)
	for _, q := range t.all {
		if q.cfg.model == "" {
			continue
		}
		r := l.row(d, source, parser, q.cfg)
		r.TokenKinds.add(q.TokenKinds, r.ObservedRequests == 0)
		r.ObservedRequests++
		r.ObservedOutputTokens += q.out
		if q.slot {
			r.addSlot(q)
		}
		if hourly {
			l.addHourly(source, q, t.at)
		}
		if q.ttft > 0 && q.ttft <= maxTTFT {
			r.TTFTMs = r.TTFTMs.add(float64(q.ttft.Milliseconds()))
		}
		if q.eligible() {
			r.EligibleRequests++
			r.EligibleOutputTokens += q.out
			r.GenMs += q.gen.Milliseconds()
		} else if q.e2eEligible() {
			r.EndToEndRequests++
			r.EndToEndOutputTokens += q.out
			r.EndToEndMs += q.e2e.Milliseconds()
		}
		r.seen(q.end)
	}
	if t.cfg.model == "" {
		return
	}
	r := l.row(d, source, parser, t.cfg)
	if t.mixed {
		r.MixedConfigTurnsExcluded++
		return
	}
	if t.dur > 0 && t.dur <= maxTurn && len(t.reqs) > 0 {
		r.Turns++
		r.TurnMs += t.dur.Milliseconds()
		r.TurnOutputTokens += t.out
		r.TurnMsHist = r.TurnMsHist.add(float64(t.dur.Milliseconds()))
		r.TurnTokensHist = r.TurnTokensHist.add(float64(t.out))
		r.seen(t.at.Add(t.dur))
	}
}

func (r *PerfRow) seen(t time.Time) {
	if t.IsZero() {
		return
	}
	t = t.UTC().Truncate(time.Minute)
	if r.LastAt == nil || t.After(*r.LastAt) {
		r.LastAt = &t
	}
}

func (l *PerfLedger) row(d, source, parser string, c config) *PerfRow {
	epoch := currentEpoch(l.admission, source)
	status := "reported"
	if c.effort == "" {
		status = "unreported"
	}
	for i := range l.Rows {
		r := &l.Rows[i]
		if r.Day == d && r.Source == source && r.Model == c.model && r.EffortStatus == status && r.Effort == c.effort && r.Speed == c.speed &&
			r.Parser == parser && r.Eligibility == EligibilityV1 && sameEpoch(r.GrantEpoch, epoch) {
			return r
		}
	}
	l.Rows = append(l.Rows, PerfRow{GrantEpoch: epoch, Day: d, Source: source, Model: c.model, EffortStatus: status, Effort: c.effort, Speed: c.speed, Parser: parser, Eligibility: EligibilityV1})
	return &l.Rows[len(l.Rows)-1]
}

// prune keeps PerfKeep, at most maxRows rows and under writeLimit bytes (dropping the oldest days first),
// and returns the file's content, or nil when it cannot get under maxFile.
func (l *PerfLedger) prune(now time.Time) []byte {
	l.pruneLive(now)
	l.pruneHourly(now)
	from := day(now.Add(-PerfKeep))
	kept := l.Rows[:0]
	for _, r := range l.Rows {
		if r.Day >= from {
			kept = append(kept, r)
		}
	}
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].Day < kept[j].Day })
	l.Rows = kept
	l.Shed = slices.DeleteFunc(l.Shed, func(s ShedDay) bool { return s.Day < from })
	l.shed(max(len(kept)-maxRows, 0))
	sessions := l.Sessions[:0]
	for _, x := range l.Sessions {
		days := x.Days[:0]
		for _, d := range x.Days {
			if d.Day >= from {
				days = append(days, d)
			}
		}
		x.LastRequests = slices.DeleteFunc(x.LastRequests, func(r SessionRequest) bool { return day(r.At) < from })
		if x.Days = days; len(days) > 0 {
			sessions = append(sessions, x)
		}
	}
	sort.SliceStable(sessions, func(i, j int) bool { return sessions[i].LastAt.Before(sessions[j].LastAt) })
	if len(sessions) > maxSessions {
		sessions = sessions[len(sessions)-maxSessions:]
	}
	// At most maxProjects projects: the ones last active longest ago lose their reference (their
	// sessions stay). A reference lives only on its sessions, so it goes with the last of them.
	seen := map[string]bool{}
	for i := len(sessions) - 1; i >= 0; i-- {
		x := &sessions[i]
		if x.ProjectRef == "" {
			continue
		}
		if !seen[x.ProjectRef] && len(seen) == maxProjects {
			x.ProjectRef, x.ProjectLabel = "", ""
			continue
		}
		seen[x.ProjectRef] = true
	}
	l.Sessions = sessions
	for k, c := range l.Files {
		if c.Seen < from {
			delete(l.Files, k)
		}
	}
	for k, c := range l.Stores {
		if c.Day < from {
			delete(l.Stores, k)
		}
	}
	// The encoded file is under writeLimit (maxFile minus a margin) whenever it can be, and never at or above maxFile (nil is
	// returned instead, and the caller keeps the old file), so the loader never refuses what this writes.
	// Shed order: whole oldest hourly days, the oldest rows and sessions, the hourly rows that are left (a derived view), then
	// counted requests. Cursors are not shed, see below.
	for {
		b, _ := json.Marshal(l)
		if len(b) < writeLimit {
			return append(b, '\n')
		}
		if h, ok := dropOldestHourlyDay(l.Hourly, now); ok {
			l.Hourly = h
			continue
		}
		if len(l.Rows) > 0 || len(l.Sessions) > 0 {
			l.shed(len(l.Rows) / 10)
			l.Sessions = l.Sessions[len(l.Sessions)/10:]
			if len(l.Rows) < 10 && len(l.Sessions) < 10 {
				l.shed(len(l.Rows))
				l.Rows, l.Sessions = nil, nil
			}
			continue
		}
		if len(l.Hourly) > 0 { // hourly is a derived view, so it can go down to none
			i := 1
			for i < len(l.Hourly) && l.Hourly[i].Hour == l.Hourly[0].Hour {
				i++
			}
			l.Hourly = l.Hourly[i:]
			continue
		}
		if len(l.Counted) > 0 {
			l.Counted = l.Counted[len(l.Counted)/10+1:]
			continue
		}
		// Cursors are never shed here: a cursor whose log can still be read again vouches for rows already counted, and losing it
		// would count that log twice. (The day pruning above already drops cursors older than every retained row.) Over writeLimit
		// but under maxFile the file is still written; at or over maxFile prune returns nil and the caller keeps the old file.
		if len(b) >= maxFile {
			return nil
		}
		return append(b, '\n')
	}
}

// LedgerSchema is the schema of perf.json and daily-long.json this build writes; it also reads 1 through 3. An engine
// that does not know a ledger's schema neither reads nor writes it.
//
//	1: before the ZCode cache split and the source-row reconciliation, which are not idempotent.
//	2: after them. v0.5.83 to v0.5.89 read it and write 1 back, so it does not keep an older engine out.
//	3: perf.json holds PerfSession.Unbound (#1641 ZC-1b). Every older engine refuses it, so none can erase the mark.
//	4: permanent unbinding and BindingReason apply across local-history sources (#2106). Schema 3 writers
//	   could rebind non-ZCode sessions and discard the reason, so they must refuse both ledgers.
//
// The app's bundled engine and the plugins (consent-cli-pin.json, cli-pin.json) must name an engine that reads 4 in
// the release that ships it. After cutting that CLI release, run scripts/pin-cli.mjs with its tag and --native
// to update all pins together; an older engine stops updating history until upgraded.
const LedgerSchema = 4

// projectRule is the current project attribution rule (see PerfSession.ProjectRule).
const projectRule = 2

// CurrentProjectRule is projectRule, for callers outside the package.
const CurrentProjectRule = projectRule

// CompleteTotal is the day's total: input, cache reads, cache writes and output, each counted once (the ccusage
// definition; reasoning is part of output). It is unknown unless every part is, and never falls back to output alone.
func (d SessionDay) CompleteTotal() (int64, bool) {
	total := d.ObservedOutputTokens
	if total < 0 {
		return 0, false
	}
	if d.Kinds == nil {
		return 0, false
	}
	// The accounting total of every recorded request (TOK-50, ccusage-aligned) wins when it is known.
	if t := d.Kinds.TotalTokens; t != nil && *t >= 0 {
		return *t, true
	}
	for _, part := range []*int64{d.Kinds.InputTokens, d.Kinds.CacheReadTokens, d.Kinds.CacheWriteTokens} {
		if part == nil || *part < 0 || *part > math.MaxInt64-total {
			return 0, false
		}
		total += *part
	}
	return total, true
}

// maxTitle: the longest session title kept, in characters.
const maxTitle = 96

// cleanTitle puts an authorized session title on one line and bounds its display length.
func cleanTitle(t string) string {
	t = strings.Join(strings.Fields(t), " ")
	if r := []rune(t); len(r) > maxTitle {
		t = string(r[:maxTitle-1]) + "…"
	}
	return t
}
