package speed

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// LiveWithin is how recently a log must have changed to be tailed, and how long a turn can read as
// running. It does not decide how long a finished session stays listed (D277: idle sessions read "6m
// ago"); LiveIdleKeep and LiveIdleMax do.
const LiveWithin = 5 * time.Minute

// LiveIdleKeep and LiveIdleMax: idle sessions stay listed, newest first, up to LiveIdleMax within LiveIdleKeep.
const LiveIdleKeep = 24 * time.Hour
const LiveIdleMax = 5
const LiveRateWindow = time.Minute
const maxLive = 64
const liveTail = 256 << 10

// zcodeTail is the activity tail of ZCode's shared lifecycle log (Pulse@fd98328
// AgentActivity.swift:141-144): heartbeats and memory samples flood it, so a verbose turn's
// lifecycle records can sit far behind the newest 256 KiB (b11-owner-4).
const zcodeTail = 2 << 20

// LiveLog names a local log to inspect. Paths never leave the parser or its hashed cursor key.
type LiveLog struct {
	Path, Source string
	Sidechain    bool
	// Idle: a log that last changed before LiveWithin but within LiveIdleKeep. It seeds a session the observer
	// never saw while it was active (the app started after it went quiet); b8-owner-64.
	Idle bool
	// Endpoint: where the caller saw this Claude Code session run; used when its log does not say.
	Endpoint ClaudeEndpoint
	// A recent child can bring an older parent into the activity sample alone.
	activityChild bool
}
type liveProbe struct {
	idle        bool // read from an Idle log: recency is LiveIdleKeep and the session never reads as running
	cfg         config
	start, last time.Time
	running     bool
	requests    []request
	asked       []request // requests that only date the effort: one still open, or one whose turn was cut off
	cwd         string
	np          nativeProject
	endpoint    ClaudeEndpoint // Claude Code: where requests go at the end of the tail
}
type liveSample struct {
	At       time.Time `json:"at"`
	Out      int64     `json:"out"`
	GenMs    int64     `json:"genMs"`
	Eligible bool      `json:"eligible"`
}

// LiveRecord is bounded local observation state, not a public session identifier.
type LiveRecord struct {
	GrantEpoch      *GrantEpoch   `json:"grantEpoch,omitempty"`
	Activity        *TurnActivity `json:"activity,omitempty"`
	Key             string        `json:"key"`
	Ref             string        `json:"ref"`
	Source          string        `json:"source"`
	Model           string        `json:"model"`
	Effort          string        `json:"effort"`
	Speed           string        `json:"speed"`
	ProjectRef      string        `json:"projectRef,omitempty"`
	ProjectLabel    string        `json:"projectLabel,omitempty"` // only while project labels are on
	SubscriptionRef string        `json:"subscriptionRef,omitempty"`
	// Endpoint is "other" while a Claude Code session runs on another endpoint than Claude's own.
	Endpoint  ClaudeEndpoint `json:"endpoint,omitempty"`
	StartedAt time.Time      `json:"startedAt"`
	LastAt    time.Time      `json:"lastAt"`
	Running   bool           `json:"running"`
	Samples   []liveSample   `json:"samples,omitempty"`
	// LastRequest is the session's newest request of Model, under the effort that request ran at. LastAt also moves
	// with a turn's completion, so it dates no request (#2288). It is empty when no request is known, and nil in a
	// record from an engine that did not keep it.
	LastRequest *SessionRequest `json:"lastRequest,omitempty"`
}

// newestRequest is the record's newest request. A record from before LastRequest was kept does not date it: it ended
// between since and At. Its newest sample is a request of its configuration, but a request still open can be newer and
// leaves only LastAt, so a sample narrows the span and does not close it.
func (r LiveRecord) newestRequest() (q SessionRequest, since time.Time) {
	if r.LastRequest != nil {
		return *r.LastRequest, time.Time{}
	}
	since = r.StartedAt
	for _, s := range r.Samples {
		if s.At.After(since) && !s.At.After(r.LastAt) {
			since = s.At
		}
	}
	return SessionRequest{Model: r.Model, Effort: r.Effort, At: r.LastAt}, since
}

// LiveSession contains only local opaque references, configuration and timing evidence.
type LiveSession struct {
	Activity        *TurnActivity `json:"activity,omitempty"`
	Ref             string        `json:"ref"`
	Source          string        `json:"source"`
	Model           string        `json:"model"`
	Effort          string        `json:"effort"`
	EffortStatus    string        `json:"effortStatus"`
	Speed           string        `json:"speed"`
	ProjectRef      *string       `json:"projectRef"`
	ProjectLabel    string        `json:"projectLabel,omitempty"`
	SubscriptionRef *string       `json:"subscriptionRef"`
	StartedAt       time.Time     `json:"startedAt"`
	LastAt          time.Time     `json:"lastAt"`
	Status          string        `json:"status"`
	Rate            Rate          `json:"rate"`
	// InProgress is true while a turn is open: the parser reports one running, or an unexpired activity record says
	// so. It can stay true after Status reads "idle" (activity expiry without a completion event). Totals read from
	// the completed-turn ledger would undercount then, so consumers use this, never the Status word.
	InProgress bool `json:"-"`
	// LastRequest is the newest request of Model and the effort it ran at; its At is zero when none is known. Order
	// efforts by it, never by LastAt. RequestSince is set when an older record cannot date the request exactly: it
	// ended between RequestSince and LastRequest.At.
	LastRequest  SessionRequest `json:"-"`
	RequestSince time.Time      `json:"-"`
}

// turnOpen is the one definition of "a turn is in progress" for a live record at now (macrevb-1024-1).
func (r LiveRecord) turnOpen(now time.Time) bool {
	if r.Running {
		return true
	}
	return r.Activity != nil && r.Activity.Phase != "finished" && now.Before(r.Activity.ExpiresAt)
}

func (p *claudeParser) liveProbe() liveProbe {
	turns := append([]turn(nil), p.done...)
	if p.cur != nil {
		turns = append(turns, ccAsTurn(p.cur))
	}
	x := probeTurns(turns)
	x.endpoint = p.endpoint
	if t := p.cur; t != nil {
		if len(t.reqs) == 0 {
			x.cfg = config{}
		}
		x.running = !t.ended
		x.last = later(x.last, later(t.trigger, t.at))
		x.cwd = t.cwd
	}
	return x
}
func (p *codexParser) liveProbe() liveProbe {
	turns := append([]turn(nil), p.done...)
	if t := p.cur; t != nil {
		qs := append([]request(nil), t.reqs...)
		for i := range qs {
			qs[i].cfg = t.cfg
		}
		turns = append(turns, turn{cfg: t.cfg, at: t.at, all: qs, cwd: t.cwd})
	}
	x := probeTurns(turns)
	if t := p.cur; t != nil {
		x.running = true
		x.cfg = t.cfg
		x.last = later(x.last, t.start)
		x.cwd = t.cwd
	}
	// The newest recorded request stands when its turn was aborted or cut off by a restart. A request still open was
	// asked under the turn's configuration when it started.
	x.asked = append(x.asked, p.asked)
	if t := p.cur; t != nil && !t.used {
		x.asked = append(x.asked, request{cfg: t.cfg, end: t.start})
	}
	return x
}

// lastRequest is the newest request of the probe's model from start to now, empty when there is none.
func (x liveProbe) lastRequest(start, now time.Time) *SessionRequest {
	last := &SessionRequest{}
	for _, qs := range [][]request{x.requests, x.asked} {
		for _, q := range qs {
			if q.cfg.model != x.cfg.model || q.end.IsZero() || q.end.Before(start) || q.end.After(now) || q.end.Before(last.At) {
				continue
			}
			last = &SessionRequest{Model: clip(q.cfg.model), Effort: clip(q.cfg.effort), At: q.end.UTC(), Exact: true}
		}
	}
	return last
}
func probeTurns(turns []turn) liveProbe {
	x := liveProbe{}
	for _, t := range turns {
		if x.start.IsZero() || t.at.Before(x.start) {
			x.start = t.at
		}
		x.last = later(x.last, t.at.Add(t.dur))
		if t.cfg.model != "" {
			x.cfg = t.cfg
		}
		if t.cwd != "" {
			x.cwd = t.cwd
		}
		for _, q := range t.all {
			x.last = later(x.last, q.end)
			x.requests = append(x.requests, q)
		}
	}
	return x
}

// ActiveLogs discovers only regular JSONL files under the harness's history roots, including
// separate Claude subagent files. It follows no symlinks, keeps at most 20,000 entries per root,
// and returns at most 64 newest logs changed in the last five minutes. Each read is a 256 KiB tail.
func ActiveLogs(claudeHome, codexHome string, now time.Time) []LiveLog {
	return ActiveLogsIn(nil, consent.Fence{}, logindex.Ticket{}, claudeHome, codexHome, now)
}

// ActiveLogsIn is ActiveLogs from the app-server's shared history inventory, under the caller's
// consent fence and the withdrawal ticket it took with it; a nil inventory scans afresh.
func ActiveLogsIn(inv *logindex.Inventory, fence consent.Fence, ticket logindex.Ticket, claudeHome, codexHome string, now time.Time) []LiveLog {
	if inv == nil {
		inv = &logindex.Inventory{}
	}
	return recentLogsCached(inv, fence, activityRoots(claudeHome, codexHome, ""), now, now, nil, ticket)
}

// codexIdleLogs: the quiet Codex logs offered to ObserveLive, which gives out the LiveIdleMax places. Only the log says
// that a thread is Codex's own auto-review, and such a thread takes none.
const codexIdleLogs = maxLive

// IdleLogsIn selects, per harness, the newest logs that changed after LiveIdleKeep ago but before LiveWithin
// (LiveIdleMax of them; for Codex codexIdleLogs): sessions that went quiet before this observer started. A session
// recorded while it was active is already in the ledger and is not re-read (ObserveLive). b8-owner-64: the strip listed two of three recent Codex
// sessions because only logs changed in the last five minutes were ever tailed.
func IdleLogsIn(inv *logindex.Inventory, fence consent.Fence, ticket logindex.Ticket, claudeHome, codexHome string, now time.Time) []LiveLog {
	if inv == nil {
		inv = &logindex.Inventory{}
	}
	roots := activityRoots(claudeHome, codexHome, "")
	var want []logindex.Root
	for _, root := range roots {
		if root.enabled && filepath.IsAbs(root.dir) {
			want = append(want, logindex.Root{Dir: root.dir, Source: root.source})
		}
	}
	if len(want) == 0 {
		return []LiveLog{}
	}
	files, gen, _ := inv.FilesIfChanged(fence, want, now, now, 0, ticket)
	if gen == 0 {
		return []LiveLog{}
	}
	var cands []liveCandidate
	for _, f := range files {
		if f.Mod.Before(now.Add(-LiveIdleKeep)) || !f.Mod.Before(now.Add(-LiveWithin)) {
			continue
		}
		cands = append(cands, liveCandidate{LiveLog{Path: f.Path, Source: f.Source, Sidechain: filepath.Base(filepath.Dir(f.Path)) == "subagents", Idle: true}, f.Mod})
	}
	sort.Slice(cands, func(i, j int) bool {
		if cands[i].at.Equal(cands[j].at) {
			return cands[i].log.Path < cands[j].log.Path
		}
		return cands[i].at.After(cands[j].at)
	})
	out, per := []LiveLog{}, map[string]int{}
	for _, c := range cands {
		limit := LiveIdleMax
		if c.log.Source == "codex" {
			limit = codexIdleLogs
		}
		if c.log.Sidechain || per[c.log.Source] == limit {
			continue
		}
		per[c.log.Source]++
		out = append(out, c.log)
	}
	return out
}

type liveRoot struct {
	dir, source string
	enabled     bool
}

// ActivityLogs shares the existing bounded discovery with the ZCode lifecycle root.
func ActivityLogs(claudeHome, codexHome, zcodeHome string, now time.Time) []LiveLog {
	return recentLogs(&logindex.Inventory{}, consent.Fence{}, activityRoots(claudeHome, codexHome, zcodeHome), now, now)
}
func activityRoots(claudeHome, codexHome, zcodeHome string) []liveRoot {
	homes := map[string]string{toolid.Claude: claudeHome, toolid.Codex: codexHome, toolid.Zai: zcodeHome}
	var roots []liveRoot
	for _, signal := range activitySignals {
		if signal.Implemented {
			home := homes[toolid.LedgerTool(signal.Source)]
			roots = append(roots, liveRoot{filepath.Join(home, signal.Root), signal.Source, home != ""})
		}
	}
	return roots
}

// recentLogs uses the activity selection even for a one-shot sample.
func recentLogs(inv *logindex.Inventory, fence consent.Fence, roots []liveRoot, now, elapsed time.Time) []LiveLog {
	return recentLogsCached(inv, fence, roots, now, elapsed, &liveSelection{}, logindex.Ticket{})
}

// liveCandidate is ordered by the end of its discovery window.
type liveCandidate struct {
	log LiveLog
	at  time.Time
}

// liveSelection caches the candidates selected at an inventory generation. The window only moves
// forward with now, so the candidates of an unchanged inventory stay a superset of the logs
// that are still recent, and each tick filters only them (#1222 sampling P2).
type liveSelection struct {
	gen   uint64
	want  []logindex.Root
	fence consent.Fence
	built time.Time
	cands []liveCandidate
}

func recentLogsCached(inv *logindex.Inventory, fence consent.Fence, roots []liveRoot, now, elapsed time.Time, c *liveSelection, ticket logindex.Ticket) []LiveLog {
	var want []logindex.Root
	for _, root := range roots {
		if root.enabled && filepath.IsAbs(root.dir) {
			want = append(want, logindex.Root{Dir: root.dir, Source: root.source})
		}
	}
	if len(want) == 0 {
		// Every source withdrawn (or the consent store unavailable): a withdrawal. Forget the
		// cached selection and the roots it came from, and record it, so a read or commit under
		// a ticket from before it is refused (macrev2-1261-2).
		var dirs []string
		if c != nil {
			for _, r := range c.want {
				dirs = append(dirs, r.Dir)
			}
			*c = liveSelection{}
		}
		inv.Withdraw(dirs...)
		return []LiveLog{}
	}
	have := uint64(0)
	if c != nil && c.gen != 0 && c.fence == fence && slices.Equal(c.want, want) && !now.Before(c.built) {
		have = c.gen
	}
	files, gen, changed := inv.FilesIfChanged(fence, want, now, elapsed, have, ticket)
	if changed && gen == 0 { // refused: a withdrawal since the ticket; keep nothing
		return []LiveLog{}
	}
	var cands []liveCandidate
	if changed {
		// Only activity needs a parent beyond the ordinary live window. Keep the
		// newest direct child per parent and use its deadline for cached selection.
		parents := map[string]liveCandidate{}
		for _, f := range files {
			sidechain := filepath.Base(filepath.Dir(f.Path)) == "subagents"
			if c != nil && sidechain && recentClaudeSubagent(f.Mod, now) {
				parent := claudeSubagentOf(f.Source, f.Path)
				until := f.Mod.Add(claudeSubagentWindow)
				if parent != "" && until.After(parents[parent].at) {
					parents[parent] = liveCandidate{LiveLog{Path: parent, Source: f.Source, activityChild: true}, until}
				}
			}
			if f.Mod.Before(now.Add(-LiveWithin)) {
				continue
			}
			cands = append(cands, liveCandidate{LiveLog{Path: f.Path, Source: f.Source, Sidechain: sidechain}, f.Mod.Add(LiveWithin)})
		}
		if len(parents) > 0 {
			ordinary := cands[:0]
			for _, cand := range cands {
				if _, ok := parents[cand.log.Path]; !ok {
					ordinary = append(ordinary, cand)
				}
			}
			cands = ordinary
			for _, parent := range parents {
				cands = append(cands, parent)
			}
		}
		sort.Slice(cands, func(i, j int) bool {
			if cands[i].at.Equal(cands[j].at) {
				return cands[i].log.Path < cands[j].log.Path
			}
			return cands[i].at.After(cands[j].at)
		})
		if c != nil {
			next := liveSelection{gen: gen, want: want, fence: fence, built: now, cands: cands}
			// Under the lock Withdraw takes: a withdrawal since the ticket drops the result.
			if !inv.CommitIf(ticket, func() { *c = next }) {
				return []LiveLog{}
			}
		} else if !inv.CommitIf(ticket, func() {}) {
			return []LiveLog{}
		}
	} else {
		cands = c.cands
	}
	// Newest first: the first expired candidate ends the recent ones, so a tick visits at most
	// maxLive+1 of them however many have aged out under an unchanged inventory (macrev2-1261-1).
	out := []LiveLog{}
	for _, cand := range cands {
		liveCandidateVisits.Add(1)
		if len(out) == maxLive || cand.at.Before(now) {
			break
		}
		out = append(out, cand.log)
	}
	return out
}

// liveCandidateVisits counts cached candidates visited by the activity selection (tests).
var liveCandidateVisits atomic.Int64

// ObserveLive reads only bounded local log tails. It neither adds historical token counts nor
// asks an account endpoint. Existing normal observations provide subscription references.
func ObserveLive(cache string, logs []LiveLog, labels bool, subscriptions map[string]string, now time.Time) error {
	return observePerf(cache, now, Ingest{Labels: labels}, func(l *PerfLedger) bool {
		changed := false
		active, idle := 0, map[string]int{}
		for _, log := range logs {
			if log.Idle && idle[log.Source] == LiveIdleMax {
				continue
			}
			if !log.Idle {
				if active == maxLive {
					continue
				}
				active++
			}
			fi, err := os.Stat(log.Path)
			if err != nil || !fi.Mode().IsRegular() {
				continue
			}
			if log.Idle && l.hasLive(fileKey(log.Path), log.Source) {
				idle[log.Source]++
				continue // already recorded while it was active; its record only ages
			}
			if log.Idle && reviewLogs.has(log.Path, fi) {
				continue
			}
			x, ok := probeLog(log, now)
			if log.Idle && ok && autoReview(x.cfg.model) {
				reviewLogs.add(log.Path, fi)
				continue
			}
			if log.Idle {
				idle[log.Source]++
			}
			if !ok {
				continue
			}
			x.idle = log.Idle
			if log.Source == toolid.ClaudeCodeSource {
				x.endpoint = l.liveEndpoint(log, x.endpoint)
			} else {
				x.endpoint = ClaudeEndpointOwn
			}
			changed = l.setLive(fileKey(log.Path), log.Source, x, subscriptions[log.Source], now) || changed
			if log.Idle {
				continue
			}
			// Reuse the decisive lifecycle parser without changing token/rate eligibility.
			if verdicts, _, err := readActivityTail(log, fi, now); err == nil && len(verdicts) == 1 && !verdicts[0].RecordAt.Before(l.start(log.Source)) {
				for j := range l.Live {
					if l.Live[j].Key == fileKey(log.Path) && l.Live[j].Source == log.Source && sameEpoch(l.Live[j].GrantEpoch, currentEpoch(l.admission, log.Source)) {
						v := verdicts[0].TurnActivity
						if !now.Before(v.ExpiresAt) {
							v.Phase = "finished"
						}
						l.Live[j].Activity = &v
					}
				}
			}
		}
		return changed
	})
}

// reviewLogs remembers the quiet auto-review logs this process read, as they were then, so the next pass does not read
// them again. Keys are the ledger's path hashes; nothing is stored.
var reviewLogs reviewLogMemo

type reviewLogMemo struct {
	mu   sync.Mutex
	seen map[string]reviewLog
}

type reviewLog struct {
	size     int64
	modified int64
}

func reviewLogOf(fi os.FileInfo) reviewLog { return reviewLog{fi.Size(), fi.ModTime().UnixNano()} }

func (m *reviewLogMemo) has(path string, fi os.FileInfo) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	old, ok := m.seen[fileKey(path)]
	return ok && old == reviewLogOf(fi)
}

func (m *reviewLogMemo) add(path string, fi os.FileInfo) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.seen == nil || len(m.seen) >= 4*codexIdleLogs {
		m.seen = map[string]reviewLog{}
	}
	m.seen[fileKey(path)] = reviewLogOf(fi)
}

func (l *PerfLedger) hasLive(key, source string) bool {
	for _, r := range l.Live {
		if r.Key == key && r.Source == source {
			return true
		}
	}
	return false
}

// liveTailMax bounds the total bytes read to find a live turn's configuration.
const liveTailMax = 8 << 20

// probeLog widens the initial 256 KiB tail for a verbose turn whose context was pushed out of it.
func probeLog(log LiveLog, now time.Time) (liveProbe, bool) {
	fh, err := openLog(log.Path)
	if err != nil {
		return liveProbe{}, false
	}
	defer fh.Close()
	idlework.Open()
	fi, err := fh.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return liveProbe{}, false
	}

	size := fi.Size()
	limit := min(size, liveTailMax)
	var data []byte
	for tail := min(limit, liveTail); ; tail = min(limit, 4*tail) {
		start := size - tail
		prefix := tail - int64(len(data))
		wider := make([]byte, tail)
		// Freeze the end at the original size and read only the newly exposed prefix.
		if _, err := io.ReadFull(idlework.Reader(io.NewSectionReader(fh, start, prefix)), wider[:prefix]); err != nil {
			return liveProbe{}, false
		}
		copy(wider[prefix:], data)
		data = wider

		var x liveProbe
		switch log.Source {
		case "claude-code":
			p := newClaude(now)
			p.sidechains = log.Sidechain
			scanLiveTail(data, start, p)
			x = p.probe
		case "codex":
			p := newCodex()
			p.liveOnly = true
			scanLiveTail(data, start, p)
			x = p.probe
			x.np.Thread = codexThreadOfPath(log.Path)
		default:
			return x, false
		}
		if x.cfg.model != "" || tail == limit {
			return x, true
		}
	}
}

func scanLiveTail(data []byte, offset int64, p parser) {
	if offset > 0 {
		firstEnd := bytes.IndexByte(data, '\n')
		if firstEnd < 0 {
			return
		}
		data = data[firstEnd+1:]
		offset += int64(firstEnd + 1)
	}
	idlework.Decode()
	r := bufio.NewReaderSize(bytes.NewReader(data), liveTail)
	for {
		line, n, err := readLine(r)
		if err != nil {
			break
		}
		if line != nil {
			p.line(offset, offset+n, line)
		}
		offset += n
	}
	p.finish()
}

func (l *PerfLedger) setLive(key, source string, x liveProbe, subscription string, now time.Time) bool {
	start := l.start(source)
	window := LiveWithin
	if x.idle {
		window, x.running = LiveIdleKeep, false
	}
	if x.cfg.model == "" || autoReview(x.cfg.model) || x.last.IsZero() || x.last.Before(start) || !x.last.After(now.Add(-window)) || x.last.After(now) || x.start.IsZero() {
		return false
	}
	if x.endpoint != ClaudeEndpointOwn {
		subscription = "" // only what ran on Claude's own endpoint is the account's
	}
	r := LiveRecord{GrantEpoch: currentEpoch(l.admission, source), Key: key, Ref: newRef(), Source: source, Model: clip(x.cfg.model), Effort: clip(x.cfg.effort), Speed: speedMode(x.cfg.speed), StartedAt: x.start.UTC(), LastAt: x.last.UTC(), Running: x.running, SubscriptionRef: subscription, LastRequest: x.lastRequest(start, now)}
	recorded := false // the recorded session is the authority on its project, even when it has none
	unbound := false  // ZC-1b: a session filed under no account for good keeps its live record unbound too
	for _, s := range l.Sessions {
		if s.Key == key && s.Source == source && sameEpoch(s.GrantEpoch, r.GrantEpoch) {
			recorded = true
			r.Ref = s.Ref
			r.ProjectRef = s.ProjectRef
			r.SubscriptionRef, unbound = s.SubscriptionRef, s.Unbound
			if s.FirstAt.Before(r.StartedAt) {
				r.StartedAt = s.FirstAt
			}
			break
		}
	}
	if x.endpoint == ClaudeEndpointOther {
		r.SubscriptionRef, r.Endpoint, unbound = "", x.endpoint, true
	}
	at := -1
	for i, old := range l.Live {
		if old.Key == key && old.Source == source && sameEpoch(old.GrantEpoch, r.GrantEpoch) {
			at = i
			r.Ref = old.Ref
			if old.StartedAt.Before(r.StartedAt) {
				r.StartedAt = old.StartedAt
			}
			// macrevb-909-1: a session the tool's own rule moved to no project must not get back the old
			// live record's guess; only a live record with no recorded session keeps its earlier project.
			if r.ProjectRef == "" && !recorded {
				r.ProjectRef = old.ProjectRef
			}
			if r.SubscriptionRef == "" && !unbound {
				r.SubscriptionRef = old.SubscriptionRef
			}
			break
		}
	}
	if (x.cwd != "" || x.np.ID != "" || x.np.Thread != "") && l.project != nil {
		p := l.project(source, x.cwd, x.np)
		ref, label := p.Ref, p.Label
		if r.ProjectRef == "" {
			r.ProjectRef = ref
		}
		if ref == r.ProjectRef {
			r.ProjectLabel = label
		}
	}
	for _, q := range x.requests {
		if q.cfg != x.cfg || q.end.Before(start) || q.end.After(now) || !q.end.After(now.Add(-LiveRateWindow)) {
			continue
		}
		r.Samples = append(r.Samples, liveSample{At: q.end.UTC(), Out: q.out, GenMs: q.gen.Milliseconds(), Eligible: q.eligible()})
	}
	if len(r.Samples) > 256 {
		r.Samples = r.Samples[len(r.Samples)-256:]
	}
	if at < 0 {
		l.Live = append(l.Live, r)
	} else {
		l.Live[at] = r
	}
	return true
}
func (l *PerfLedger) pruneLive(now time.Time) {
	kept := l.Live[:0]
	for _, r := range l.Live {
		if autoReview(r.Model) {
			continue // a record cached before the auto-review rule
		}
		if r.LastAt.After(now.Add(-LiveIdleKeep)) && !r.LastAt.After(now) {
			if !r.LastAt.After(now.Add(-LiveWithin)) {
				r.Running, r.Activity = false, nil // a kept idle session never reads as running
			}
			kept = append(kept, r)
		}
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].LastAt.After(kept[j].LastAt) })
	if len(kept) > maxLive {
		kept = kept[:maxLive]
	}
	for len(kept) > 0 {
		b, _ := json.Marshal(kept)
		if len(b) <= 512<<10 {
			break
		}
		kept = kept[:len(kept)*9/10]
	}
	l.Live = kept
}

// LiveSessions is the session list: every running session and the newest LiveIdleMax idle ones.
func (v PerfView) LiveSessions() []LiveSession { return v.liveSessions(LiveIdleMax, false) }

// LiveEvidence is every live record, for reading what each thread last ran under. It is not a list to show.
func (v PerfView) LiveEvidence() []LiveSession { return v.liveSessions(maxLive, true) }

func (v PerfView) liveSessions(idleMax int, requestTime bool) []LiveSession {
	out := []LiveSession{}
	if !v.OK || !v.Recording {
		return out
	}
	recs := slices.Clone(v.Ledger.Live)
	sort.SliceStable(recs, func(i, j int) bool { return recs[i].LastAt.After(recs[j].LastAt) })
	for _, r := range recs {
		// A record cached before the auto-review rule is never published (the model is not a session).
		if autoReview(r.Model) || r.LastAt.After(v.Now) || !r.LastAt.After(v.Now.Add(-LiveIdleKeep)) {
			continue
		}
		if !r.LastAt.After(v.Now.Add(-LiveWithin)) {
			r.Running, r.Activity = false, nil // past the live window: idle by definition
		}
		x := LiveSession{Ref: r.Ref, Source: r.Source, Model: r.Model, Effort: r.Effort, EffortStatus: "unreported", Speed: r.Speed, StartedAt: r.StartedAt, LastAt: r.LastAt, Status: "idle", ProjectRef: refOrNil(r.ProjectRef), ProjectLabel: r.ProjectLabel, SubscriptionRef: refOrNil(r.SubscriptionRef), InProgress: r.turnOpen(v.Now)}
		x.LastRequest, x.RequestSince = r.newestRequest()
		if r.Effort != "" {
			x.EffortStatus = "reported"
		}
		if r.Running {
			x.Status = "running"
		}
		if r.Activity != nil {
			a := *r.Activity
			if !v.Now.Before(a.ExpiresAt) {
				a.Phase = "finished"
			}
			x.Activity = &a
			// Lifecycle records can date a status change without recording a request.
			if !requestTime {
				x.LastAt = a.RecordAt
			}
			if a.Phase == "finished" {
				x.Status = "idle"
			} else {
				x.Status = "running"
			}
		}
		rate := Rate{Source: r.Source, Window: "60s", Scope: "session", Min: MinSamples, Status: "insufficient", Reason: "too-few-samples"}
		var output, gen int64
		const maxInt64 = int64(^uint64(0) >> 1)
		observed := 0
		for _, s := range r.Samples {
			if !s.At.After(v.Now.Add(-LiveRateWindow)) || s.At.After(v.Now) {
				continue
			}
			observed++
			if rate.LastAt == nil || s.At.After(*rate.LastAt) {
				t := s.At
				rate.LastAt = &t
			}
			// Cached eligibility is not proof that the persisted numbers are
			// valid. Skip non-positive or overflowing samples before summing.
			if s.Eligible && s.Out > 0 && s.GenMs > 0 && s.Out <= maxInt64-output && s.GenMs <= maxInt64-gen {
				rate.N++
				output += s.Out
				gen += s.GenMs
			}
		}
		if rate.N >= MinSamples && gen > 0 {
			n := tps(output, gen)
			rate.Value = &n
			rate.Status = "ok"
			rate.Reason = ""
		} else if observed > 0 && rate.N == 0 {
			rate.Status = "unavailable"
			rate.Reason = "no-eligible-generation"
		}
		x.Rate = rate
		out = append(out, x)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].LastAt.Equal(out[j].LastAt) {
			return out[i].Ref < out[j].Ref
		}
		return out[i].LastAt.After(out[j].LastAt)
	})
	// Running rows are never cut; only the newest idleMax idle rows stay, however recently they finished.
	idle := 0
	kept := out[:0]
	for _, x := range out {
		if x.Status != "running" {
			if idle == idleMax {
				continue
			}
			idle++
		}
		kept = append(kept, x)
	}
	return kept
}
