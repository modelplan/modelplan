package speed

import (
	"bufio"
	"bytes"
	"cmp"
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

// LiveRateWindow is how far back an account's live speed reaches.
const LiveRateWindow = time.Minute
const maxLive = 64

// #4254, decided on measurement: a session's live reading pools the newest eligible requests of its current model,
// effort and speed mode, newest first, until they hold livePoolGen of generating and liveTokens output tokens; none
// may have ended more than LiveWithin ago. From liveTokens on there is a figure. An account's takes every answer of
// the last LiveRateWindow, with the same floor and no minimum number of requests. Averages keep MinSamples.
const (
	livePoolGen    = 10 * time.Second
	liveTokens     = 100
	maxLiveSamples = 256
)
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
	// Past: from before the session's last change of model, effort or speed mode. It is still an answer of the last
	// minute for the account, never part of the session's figure.
	Past bool `json:"past,omitempty"`
	// Ref: the subscription the session was bound to when the request was first read.
	Ref string `json:"ref,omitempty"`
}

// sameRequest: one request read twice. A later read can see it end later and with more output; its first token
// arrived when it did.
func (a liveSample) sameRequest(b liveSample) bool {
	first := func(s liveSample) time.Time { return s.At.Add(-time.Duration(s.GenMs) * time.Millisecond) }
	return first(a).Sub(first(b)).Abs() < 2*time.Millisecond && (a.GenMs > 0) == (b.GenMs > 0)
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
	// Usual is what the same model, effort and speed mode do over the last 28 days; set only beside a live value.
	Usual *float64 `json:"-"`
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

// runs: whether the record reads as running at now. A finished or expired activity record ends it, and so does a log
// that has not changed for LiveWithin.
func (r LiveRecord) runs(now time.Time) bool {
	if !r.LastAt.After(now.Add(-LiveWithin)) {
		return false
	}
	if r.Activity != nil {
		return r.Activity.Phase != "finished" && now.Before(r.Activity.ExpiresAt)
	}
	return r.Running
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

// changed is when the session last ran under another model, effort or speed mode than now; zero when it has not.
func (x liveProbe) changed(now time.Time) time.Time {
	var at time.Time
	for _, qs := range [][]request{x.requests, x.asked} {
		for _, q := range qs {
			if q.cfg.model != "" && q.cfg != x.cfg && !q.end.After(now) {
				at = later(at, q.end)
			}
		}
	}
	return at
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
		cands = append(cands, liveCandidate{LiveLog{Path: f.Path, Source: f.Source, Sidechain: claudeSubagentOf(f.Source, f.Path) != "", Idle: true}, f.Mod})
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
			parent := claudeSubagentOf(f.Source, f.Path)
			if c != nil && parent != "" && filepath.Base(filepath.Dir(f.Path)) == "subagents" && recentClaudeSubagent(f.Mod, now) {
				until := f.Mod.Add(claudeSubagentWindow)
				if until.After(parents[parent].at) {
					parents[parent] = liveCandidate{LiveLog{Path: parent, Source: f.Source, activityChild: true}, until}
				}
			}
			if f.Mod.Before(now.Add(-LiveWithin)) {
				continue
			}
			cands = append(cands, liveCandidate{LiveLog{Path: f.Path, Source: f.Source, Sidechain: parent != ""}, f.Mod.Add(LiveWithin)})
		}
		if len(parents) > 0 {
			ordinary := cands[:0]
			for _, cand := range cands {
				// A resumed parent can outlast its child's discovery window.
				if child, ok := parents[cand.log.Path]; ok && child.at.After(cand.at) {
					continue
				}
				delete(parents, cand.log.Path)
				ordinary = append(ordinary, cand)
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
	var held LiveRecord
	for i, old := range l.Live {
		if old.Key == key && old.Source == source && sameEpoch(old.GrantEpoch, r.GrantEpoch) {
			at, held = i, old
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
	changed := x.changed(now)
	for _, q := range x.requests {
		if q.cfg.model == "" || q.end.Before(start) || q.end.After(now) || !q.end.After(now.Add(-LiveWithin)) {
			continue
		}
		r.Samples = append(r.Samples, liveSample{At: q.end.UTC(), Out: q.out, GenMs: q.gen.Milliseconds(), Eligible: q.eligible(),
			Past: q.cfg != x.cfg || !q.end.After(changed), Ref: r.SubscriptionRef})
	}
	// A tail no longer holds every request of the last LiveWithin; what an earlier read saw of them stays.
	same := held.Model == r.Model && held.Effort == r.Effort && held.Speed == r.Speed
	for _, h := range held.Samples {
		if h.At.Before(start) || h.At.After(now) || !h.At.After(now.Add(-LiveWithin)) {
			continue
		}
		h.Past = h.Past || !same || !h.At.After(changed)
		if unbound {
			h.Ref = ""
		}
		if i := slices.IndexFunc(r.Samples, h.sameRequest); i >= 0 {
			r.Samples[i].Past = r.Samples[i].Past || h.Past
			if h.Ref != "" {
				r.Samples[i].Ref = h.Ref // an account switch does not move an answer
			}
		} else {
			r.Samples = append(r.Samples, h)
		}
	}
	sort.SliceStable(r.Samples, func(i, j int) bool { return r.Samples[i].At.Before(r.Samples[j].At) })
	if len(r.Samples) > maxLiveSamples {
		r.Samples = r.Samples[len(r.Samples)-maxLiveSamples:]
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
			if r.LastRequest != nil { // a record from before it dates its newest request by its samples
				r.Samples = slices.DeleteFunc(r.Samples, func(s liveSample) bool { return !s.At.After(now.Add(-LiveWithin)) })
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
		if r.runs(v.Now) {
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
		}
		x.Rate = liveRate(r, v.Now, x.Status == "running")
		if x.Rate.Value != nil {
			x.Usual = v.usualRate(r.Source, r.Model, r.Effort, r.Speed)
		}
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

// livePool sums the requests behind one live figure.
type livePool struct{ out, gen int64 }

// add takes an eligible sample. The cached flag is no proof that the persisted numbers are valid: one outside the
// bounds of a generation sample is skipped, so a sum cannot overflow either.
func (p *livePool) add(s liveSample) bool {
	if !s.Eligible || s.Out <= 0 || s.GenMs <= 0 || s.GenMs > maxGen.Milliseconds() || float64(s.Out)*1000 > maxRate*float64(s.GenMs) {
		return false
	}
	p.out, p.gen = p.out+s.Out, p.gen+s.GenMs
	return true
}

// value is the pool's speed, nil below the floor.
func (p livePool) value() *float64 {
	if p.out < liveTokens || p.gen <= 0 {
		return nil
	}
	n := tps(p.out, p.gen)
	return &n
}

// liveRate is a session's live reading at now. An idle session has none. LastAt is when the newest request behind the
// value ended.
func liveRate(r LiveRecord, now time.Time, running bool) Rate {
	rate := Rate{Source: r.Source, Window: "5m", Scope: "session", Min: 1, Status: "insufficient", Reason: "too-few-samples"}
	if !running {
		rate.Status, rate.Reason = "unavailable", "idle"
		return rate
	}
	recent := slices.Clone(r.Samples)
	slices.SortStableFunc(recent, func(a, b liveSample) int { return b.At.Compare(a.At) })
	var pool livePool
	observed := 0
	for _, s := range recent {
		if s.Past || !s.At.After(now.Add(-LiveWithin)) || s.At.After(now) {
			continue
		}
		observed++
		if time.Duration(pool.gen)*time.Millisecond >= livePoolGen && pool.out >= liveTokens {
			break
		}
		if pool.add(s) {
			rate.N++
			if rate.LastAt == nil {
				t := s.At
				rate.LastAt = &t
			}
		}
	}
	if rate.Value = pool.value(); rate.Value != nil {
		rate.Status, rate.Reason = "ok", ""
	} else if observed > 0 && rate.N == 0 {
		rate.Status, rate.Reason = "unavailable", "no-eligible-generation"
	}
	return rate
}

// LiveBoundaries: when the clock alone changes a live speed: an answer leaves the last minute or the pool's reach,
// or a session stops reading as running.
func (v PerfView) LiveBoundaries() []time.Time {
	out := []time.Time{}
	for _, r := range v.Ledger.Live {
		out = append(out, r.LastAt.Add(LiveWithin))
		if r.Activity != nil {
			out = append(out, r.Activity.ExpiresAt)
		}
		for _, s := range r.Samples {
			out = append(out, s.At.Add(LiveRateWindow), s.At.Add(LiveWithin))
		}
	}
	return out
}

// AccountSpeed is one subscription's answers of the last LiveRateWindow over all its sessions, pooled, never a sum
// of their speeds. Value is nil while nothing of it runs or below the floor.
type AccountSpeed struct {
	Tool, SubscriptionRef string
	Running               bool
	Value                 *float64
	At                    time.Time // when the newest request behind Value ended
}

// AccountSpeeds: every subscription a live record names, ordered by tool and reference.
func (v PerfView) AccountSpeeds() []AccountSpeed {
	if !v.OK || !v.Recording {
		return nil
	}
	type key struct{ tool, ref string }
	type pooled struct {
		livePool
		running bool
		at      time.Time
	}
	accounts := map[key]*pooled{}
	account := func(tool, ref string) *pooled {
		k := key{tool, ref}
		if accounts[k] == nil {
			accounts[k] = &pooled{}
		}
		return accounts[k]
	}
	type answer struct{ at, out, gen int64 }
	counted := map[answer]bool{} // a resumed session copies its answers into a second log
	for _, r := range v.Ledger.Live {
		tool := toolid.LedgerTool(r.Source)
		if tool == "" || autoReview(r.Model) || r.LastAt.After(v.Now) || !r.LastAt.After(v.Now.Add(-LiveIdleKeep)) {
			continue
		}
		if r.SubscriptionRef != "" {
			a := account(tool, r.SubscriptionRef)
			a.running = a.running || r.runs(v.Now)
		}
		for _, s := range r.Samples {
			if s.Ref == "" || !s.At.After(v.Now.Add(-LiveRateWindow)) || s.At.After(v.Now) {
				continue
			}
			k := answer{s.At.UnixNano(), s.Out, s.GenMs}
			if a := account(tool, s.Ref); !counted[k] && a.add(s) {
				counted[k] = true
				a.at = later(a.at, s.At)
			}
		}
	}
	out := []AccountSpeed{}
	for k, a := range accounts {
		x := AccountSpeed{Tool: k.tool, SubscriptionRef: k.ref, Running: a.running}
		if value := a.value(); a.running && value != nil {
			x.Value, x.At = value, a.at
		}
		out = append(out, x)
	}
	slices.SortFunc(out, func(a, b AccountSpeed) int {
		return cmp.Or(cmp.Compare(a.Tool, b.Tool), cmp.Compare(a.SubscriptionRef, b.SubscriptionRef))
	})
	return out
}
