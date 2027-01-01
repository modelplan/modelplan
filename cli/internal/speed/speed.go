// Package speed measures, on this machine only, how fast the user's own requests and turns run
// under each configuration (model, effort, speed mode): output tokens per second of generation,
// the time to the first token, and the time and output tokens of a whole turn. It reads only
// timestamps, token counts, model, effort and speed mode from the harness's own session logs (the
// current Claude Code session's transcript, Codex rollouts), never prompts, replies, tool input or
// output, paths or ids, and nothing leaves the machine.
//
// The ledger is <cache>/observed/speed.json: one row per local day and configuration, with sums
// and histograms only. The performance ledger, perf.json (perf.go), is read from the same logs
// beside it. MODELPLAN_HISTORY=off stops both, as it stops the quota history; deleting a file
// clears it.
package speed

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"time"
)

// Ledger is the file's content.
type Ledger struct {
	SchemaVersion int               `json:"schemaVersion"`
	Rows          []Row             `json:"rows"`
	Files         map[string]Cursor `json:"files,omitempty"` // by a hash of the log's path
	Counted       []CountedRequest  `json:"counted,omitempty"`

	Newer   bool    `json:"-"` // the file on disk is of a newer schema: read as empty, never written over
	cleared Cleared // while observing: the clear boundaries (cleared.go)
}

// Row is one local day of one configuration.
type Row struct {
	Day    string `json:"day"`              // local date, YYYY-MM-DD
	Source string `json:"source"`           // claude-code | codex
	Model  string `json:"model"`            // as the harness reports it
	Effort string `json:"effort,omitempty"` // "" = the harness default
	Speed  string `json:"speed,omitempty"`  // "" = standard; fast, …
	// Requests whose first token is known: their output tokens and generation time (first token to
	// the last output), the basis of tokens per second.
	Requests     int   `json:"requests"`
	OutputTokens int64 `json:"outputTokens"`
	GenMs        int64 `json:"genMs"`
	TTFTMs       Hist  `json:"ttftMs,omitempty"` // from the request (prompt or tool result) to the first token
	// Turns: from the user's prompt to the turn's last output, tools included.
	Turns      int  `json:"turns"`
	TurnMs     Hist `json:"turnMs,omitempty"`
	TurnTokens Hist `json:"turnTokens,omitempty"` // output tokens per turn
}

// Cursor is how far a log has been read: up to the end of its last finished turn.
type Cursor struct {
	Offset int64  `json:"offset"`
	Seen   string `json:"seen"`           // local date of the last read
	Skip   bool   `json:"skip,omitempty"` // a thread Codex runs by itself
	// Source: the ledger source whose log this is, so clearing that tool removes its cursors.
	Source string `json:"source,omitempty"`
	// Total: Codex's cumulative token usage at Offset, so a cumulative-only usage record read in a
	// later run still has the baseline its request's delta is taken from.
	Total     *cxUsage `json:"total,omitempty"`
	CodexTier string   `json:"codexTier,omitempty"` // thread settings at Offset
	// Endpoint: where Claude Code's requests went at Offset, so a turn read in a later run still has it.
	Endpoint ClaudeEndpoint `json:"endpoint,omitempty"`
}

// CountedRequest: a Claude Code request already counted, by a keyed hash of its id and the file
// key of the transcript it was counted from. A resumed session copies its earlier messages into a
// new transcript; observing that one skips the requests another transcript already counted.
type CountedRequest struct {
	ID   string `json:"id"`
	File string `json:"file"`
}

// maxCounted: the most recent counted requests kept per ledger (about 200 KB).
const maxCounted = 4096

func requestKey(id string) string {
	h := sha256.Sum256([]byte("claude-request\x00" + id))
	return hex.EncodeToString(h[:8])
}

// claudeObserver: a Claude Code parser that skips the requests other transcripts already counted.
func claudeObserver(now time.Time, counted []CountedRequest, path string, cleared Cleared) *claudeParser {
	p, key := newClaude(now), fileKey(path)
	p.cleared = cleared.floor("claude-code")
	p.elsewhere = map[string]bool{}
	for _, c := range counted {
		if c.File != key {
			p.elsewhere[c.ID] = true
		}
	}
	return p
}

// addCounted records the requests p counted from path, keeping the most recent maxCounted.
func addCounted(counted []CountedRequest, p *claudeParser, path string) []CountedRequest {
	if len(p.counted) == 0 {
		return counted
	}
	key := fileKey(path)
	for _, id := range p.counted {
		counted = append(counted, CountedRequest{ID: id, File: key})
	}
	if n := len(counted); n > maxCounted {
		counted = append([]CountedRequest(nil), counted[n-maxCounted:]...)
	}
	return counted
}

// A sample is either one request or one finished turn of one configuration.
type config struct{ model, effort, speed string }

type request struct {
	TokenKinds
	out           int64
	gen, ttft     time.Duration // 0 when unknown
	e2e           time.Duration // start to end with the first-token wait included; set only without gen
	cfg           config        // Claude Code: the request's own; Codex: the turn's
	end           time.Time     // when its last output was logged
	slot          bool          // a database source whose price depends on the request's time: the row keeps it in a CostSlot
	priceProvider string        // verified request-time endpoint used by the published price
}

type turn struct {
	zcodeUnattributed bool // this ZCode request cannot be filed under the current account
	cfg               config
	at                time.Time
	dur               time.Duration
	out               int64
	reqs              []request // the requests under cfg
	// all: every request of the turn under its own configuration; mixed: they were not all under
	// cfg (Claude Code can change model within a turn).
	all   []request
	mixed bool
	cwd   string        // the working directory its log records, "" when none
	np    nativeProject // the tool's own project, when its store names one
	// endpoint: where a Claude Code turn's requests went, as its log records it.
	endpoint ClaudeEndpoint
}

const (
	Keep       = 28 * 24 * time.Hour
	maxRows    = 3000
	maxFile    = 2 << 20  // the loader refuses a file above this
	fileMargin = 64 << 10 // the writer stays this far under maxFile, so a write is never one byte from being unreadable
	writeLimit = maxFile - fileMargin
	recoverMax = 16 << 20         // an over-limit perf.json up to this size is still read by the writer, which then shrinks it
	maxScan    = 8 << 20          // bytes read from one log per run
	maxLine    = 4 << 20          // longer lines (huge tool output) are skipped unread
	statusGap  = 15 * time.Second // the status line refreshes often; read at most this often from it
	MinSamples = 5                // fewer requests or turns than this give no median or rate
)

// Valid samples, as the usual practice for local logs: a request with fewer output tokens, a
// shorter or longer generation, or a faster rate than these says more about the clock than the model.
const (
	minOutput  = 20
	minGen     = 200 * time.Millisecond
	maxGen     = 30 * time.Minute
	maxRate    = 3000.0
	maxTTFT    = 2 * time.Minute
	maxTurn    = 6 * time.Hour
	histFactor = 1.1 // histogram buckets 10% wide
)

// Path is the ledger file.
func Path(cache string) string { return filepath.Join(cache, "observed", "speed.json") }

// Off: the user turned local recording off.
func Off() bool { return os.Getenv("MODELPLAN_HISTORY") == "off" }

// readLedger distinguishes a missing file from a failed read. Writers must
// check the result before treating a ledger as empty.
func readLedger(path string, limit int, dst any) (missing bool, err error) {
	b, missing, err := readLedgerBytes(path, limit)
	if missing || err != nil {
		return missing, err
	}
	return false, json.Unmarshal(b, dst)
}

func readLedgerBytes(path string, limit int) ([]byte, bool, error) {
	b, err := idlework.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, true, nil
	}
	if err != nil {
		return nil, false, err
	}
	if len(b) > limit {
		return nil, false, errors.New("history exceeds cache limit")
	}
	idlework.Decode()
	return b, false, nil
}

// Load keeps the read-only view's empty fallback.
func Load(cache string) Ledger {
	l, _ := loadSpeed(cache)
	return l
}

func loadSpeed(cache string) (Ledger, error) {
	var l Ledger
	missing, err := readLedger(Path(cache), maxFile, &l)
	if missing {
		return Ledger{SchemaVersion: 1}, nil
	}
	if err != nil || l.SchemaVersion != 1 {
		return Ledger{SchemaVersion: 1, Newer: l.SchemaVersion > 1}, errors.New("speed history unreadable; left as it is")
	}
	return l, nil
}

// ObserveClaude reads what is new in the current Claude Code session's transcript, into both
// ledgers, and the logs of the subagents it started for their usage. From the status line (often=true)
// it reads at most every statusGap.
func ObserveClaude(cache, transcript string, often bool, in Ingest, now time.Time) error {
	if transcript == "" || !filepath.IsAbs(transcript) {
		return nil
	}
	if often {
		if fi, err := os.Stat(Path(cache)); err == nil && now.Sub(fi.ModTime()) < statusGap && fi.ModTime().Before(now.Add(time.Minute)) {
			return nil
		}
	}
	if claudeSubagentOf(toolid.ClaudeCodeSource, transcript) != "" {
		// A subagent's log holds usage and no turns: the speed figures are the main session's.
		return observeAccounting(cache, toolid.ClaudeCodeSource, in.Subscription, []string{transcript}, now)
	}
	logs := append([]string{transcript}, claudeSubagentLogs(transcript, now)...)
	accountingErr := observeAccounting(cache, toolid.ClaudeCodeSource, in.Subscription, logs, now)
	err := observe(cache, now, func(l *Ledger) bool {
		p := claudeObserver(now, l.Counted, transcript, l.cleared)
		changed := l.scan(transcript, "claude-code", p, now)
		l.Counted = addCounted(l.Counted, p, transcript)
		return changed
	})
	return errors.Join(accountingErr, err, observePerf(cache, now, in, func(l *PerfLedger) bool {
		p := claudeObserver(now, l.Counted, transcript, l.cleared)
		changed := l.scanFresh(transcript, "claude-code", ParserClaude, p, newClaude(now), now)
		l.Counted = addCounted(l.Counted, p, transcript)
		return changed
	}))
}

// ObserveCodex reads what is new in the most recent Codex rollouts, into both ledgers.
func ObserveCodex(cache string, rollouts []string, background func(string) bool, in Ingest, now time.Time) error {
	if len(rollouts) == 0 {
		return nil
	}
	accountingErr := observeAccounting(cache, toolid.Codex, "", rollouts, now)
	err := observe(cache, now, func(l *Ledger) bool {
		return scanCodex(l.Files, rollouts, background, now, func(p string) bool { return l.scan(p, "codex", newCodex(), now) })
	})
	return errors.Join(accountingErr, err, observePerf(cache, now, in, func(l *PerfLedger) bool {
		changed := scanCodex(l.Files, rollouts, background, now, func(p string) bool { return l.scanFresh(p, "codex", ParserCodex, newCodex(), newCodex(), now) })
		// b11-owner-16: sessions of older or out-of-list rollouts get their title and project from the thread store.
		return l.backfillCodex() || changed
	}))
}

// scanCodex scans the rollouts with their cursors in files, marking the threads Codex runs by
// itself to skip.
func scanCodex(files map[string]Cursor, rollouts []string, background func(string) bool, now time.Time, scan func(string) bool) bool {
	changed := false
	for _, p := range rollouts {
		key := fileKey(p)
		c, seen := files[key]
		if !seen && background(p) {
			files[key] = Cursor{Seen: day(now), Skip: true, Source: "codex"}
			changed = true
			continue
		}
		if c.Skip {
			continue
		}
		changed = scan(p) || changed
	}
	return changed
}

func observe(cache string, now time.Time, f func(*Ledger) bool) error {
	if Off() {
		return nil
	}
	unlock, ok := lock(cache, "speed.lock")
	if !ok {
		return nil // another process is reading; the next run picks up the same lines
	}
	defer unlock()
	l, err := loadSpeed(cache)
	if l.Newer {
		return nil // a newer build's ledger: not ours to overwrite
	}
	if err != nil {
		return err
	}
	if l.Files == nil {
		l.Files = map[string]Cursor{}
	}
	l.cleared = LoadCleared(cache)
	if l.cleared.Newer {
		return nil
	}
	if err := l.cleared.check(); err != nil {
		return err
	}
	if !f(&l) {
		return nil
	}
	l.prune(now)
	return writeLedger(Path(cache), l, maxFile)
}

func writeLedger(path string, ledger any, limit int) error {
	b, err := json.Marshal(ledger)
	if err != nil {
		return err
	}
	if len(b)+1 > limit {
		return errors.New("history exceeds cache limit; left as it is")
	}
	return write(path, append(b, '\n'))
}

// A parser sees each complete line with its offset, buffers a turn until it is finished and returns
// the offset to read from next time: past the last finished turn.
type parser interface {
	line(off, end int64, b []byte)
	finish() (done []turn, commit int64)
}

// carrier: a parser that keeps state across runs in the log's cursor. resume gets the cursor the
// read starts from (empty for a new or rewritten log); carry fills the next one, at commit.
type carrier interface {
	resume(c Cursor)
	carry(next *Cursor, commit int64)
}

// scan reads one log from its cursor into the ledger.
func (l *Ledger) scan(path, source string, p parser, now time.Time) bool {
	done, changed := scanLog(l.Files, path, source, p, now)
	for _, t := range done {
		l.add(source, t)
	}
	return changed
}

// scanLog reads one log from its cursor in files and returns its finished turns. A log seen for
// the first time is read from its last maxScan bytes; a log that shrank (rewritten) starts over.
func scanLog(files map[string]Cursor, path, source string, p parser, now time.Time) ([]turn, bool) {
	fh, err := openLog(path)
	if err != nil {
		return nil, false
	}
	defer fh.Close()
	idlework.Open()
	fi, err := fh.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return nil, false
	}
	key := fileKey(path)
	c, seen := files[key]
	start, partial := c.Offset, false
	if !seen && fi.Size() > maxScan {
		start, partial = fi.Size()-maxScan, true
	}
	base := c
	if start > fi.Size() {
		start, base = 0, Cursor{}
	}
	if !seen {
		base = Cursor{}
	}
	if seen && start == fi.Size() {
		if c.Seen != day(now) || c.Source != source {
			c.Seen, c.Source = day(now), source
			files[key] = c
			return nil, true
		}
		return nil, false
	}
	if _, err := fh.Seek(start, io.SeekStart); err != nil {
		return nil, false
	}
	cr, carries := p.(carrier)
	if carries {
		cr.resume(base)
	}
	idlework.Decode()
	r := bufio.NewReaderSize(idlework.Reader(io.LimitReader(fh, maxScan)), 256<<10)
	off := start
	if partial { // starting inside a line: skip to the next one
		_, n, err := readLine(r)
		if err != nil {
			return nil, false
		}
		off += n
	}
	last := off
	for {
		b, n, err := readLine(r)
		if err != nil {
			break // EOF, or an unfinished last line: it is read again next time
		}
		if b != nil {
			p.line(off, off+n, b)
		}
		off += n
		last = off
	}
	done, commit := p.finish()
	if commit < 0 {
		commit = last
	}
	// A turn (or a line) longer than a whole read never finishes inside one: give up on it.
	if commit <= start && fi.Size()-start >= maxScan {
		commit = last
		if last == start {
			commit = start + maxScan
		}
	}
	next := Cursor{Offset: commit, Seen: day(now), Source: source}
	if carries {
		cr.carry(&next, commit)
	}
	files[key] = next
	return done, true
}

// readLine reads one line through its newline and returns its length, with its bytes unless it is
// longer than maxLine; an unfinished last line is an error.
func readLine(r *bufio.Reader) ([]byte, int64, error) { return readLineInto(r, nil) }

// readLineInto is readLine reusing buf's storage: the line is valid until the next call with the same
// buf. For readers that copy what they keep (json.Unmarshal does).
func readLineInto(r *bufio.Reader, buf []byte) ([]byte, int64, error) {
	buf = buf[:0]
	long := false
	var n int64
	for {
		chunk, err := r.ReadSlice('\n')
		n += int64(len(chunk))
		if n <= maxLine {
			buf = append(buf, chunk...)
		} else {
			long = true
		}
		switch err {
		case nil:
			if long {
				return nil, n, nil
			}
			return buf, n, nil
		case bufio.ErrBufferFull:
			continue
		default:
			return nil, n, err
		}
	}
}

func (l *Ledger) add(source string, t turn) {
	if t.cfg.model == "" || t.at.IsZero() || t.at.Before(l.cleared.floor(source)) {
		return // or from before the tool's history was cleared
	}
	r := l.row(day(t.at), source, t.cfg)
	for _, q := range t.reqs {
		if q.ttft > 0 && q.ttft <= maxTTFT {
			r.TTFTMs = r.TTFTMs.add(float64(q.ttft.Milliseconds()))
		}
		if !q.eligible() {
			continue
		}
		r.Requests++
		r.OutputTokens += q.out
		r.GenMs += q.gen.Milliseconds()
	}
	if t.dur > 0 && t.dur <= maxTurn && len(t.reqs) > 0 {
		r.Turns++
		r.TurnMs = r.TurnMs.add(float64(t.dur.Milliseconds()))
		r.TurnTokens = r.TurnTokens.add(float64(t.out))
	}
}

// eligible: a valid sample of generation speed (first token known, enough output, a plausible
// generation time and rate).
func (q request) eligible() bool {
	return q.out >= minOutput && q.gen >= minGen && q.gen <= maxGen && float64(q.out)/q.gen.Seconds() <= maxRate
}

// e2eEligible: a valid end-to-end sample (no first token known), same bounds as eligible.
func (q request) e2eEligible() bool {
	return q.gen == 0 && q.out >= minOutput && q.e2e >= minGen && q.e2e <= maxGen && float64(q.out)/q.e2e.Seconds() <= maxRate
}

func (l *Ledger) row(d, source string, c config) *Row {
	for i := range l.Rows {
		r := &l.Rows[i]
		if r.Day == d && r.Source == source && r.Model == c.model && r.Effort == c.effort && r.Speed == c.speed {
			return r
		}
	}
	l.Rows = append(l.Rows, Row{Day: d, Source: source, Model: c.model, Effort: c.effort, Speed: c.speed})
	return &l.Rows[len(l.Rows)-1]
}

func (l *Ledger) prune(now time.Time) {
	from := day(now.Add(-Keep))
	kept := l.Rows[:0]
	for _, r := range l.Rows {
		if r.Day >= from {
			kept = append(kept, r)
		}
	}
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].Day < kept[j].Day })
	if len(kept) > maxRows {
		kept = kept[len(kept)-maxRows:]
	}
	l.Rows = kept
	for k, c := range l.Files {
		if c.Seen < from {
			delete(l.Files, k)
		}
	}
}

func day(t time.Time) string { return localDayName(t) }

// fileKey: the cursor's key, so the ledger holds no paths.
func fileKey(p string) string {
	h := sha256.Sum256([]byte(p))
	return hex.EncodeToString(h[:8])
}

// Hist counts values in buckets histFactor wide (bucket k holds [1.1^k, 1.1^(k+1))), so days and
// configurations merge by adding counts and a median is within 5%.
type Hist map[string]int

func (h Hist) add(v float64) Hist {
	if h == nil {
		h = Hist{}
	}
	k := 0
	if v > 1 {
		k = int(math.Floor(math.Log(v) / math.Log(histFactor)))
	}
	h[strconv.Itoa(k)]++
	return h
}

func (h Hist) merge(o Hist) Hist {
	for k, n := range o {
		if h == nil {
			h = Hist{}
		}
		h[k] += n
	}
	return h
}

// Count is the number of values.
func (h Hist) Count() int {
	n := 0
	for _, c := range h {
		n += c
	}
	return n
}

// Median: the middle bucket's geometric centre.
func (h Hist) Median() float64 {
	n := h.Count()
	if n == 0 {
		return 0
	}
	ks := make([]int, 0, len(h))
	for k := range h {
		if i, err := strconv.Atoi(k); err == nil {
			ks = append(ks, i)
		}
	}
	sort.Ints(ks)
	seen := 0
	for _, k := range ks {
		seen += h[strconv.Itoa(k)]
		if 2*seen >= n {
			return math.Pow(histFactor, float64(k)+0.5)
		}
	}
	return 0
}

// LockLedgersForCleanup uses the same advisory locks and lock order as
// the speed writers. The caller must already hold the consent reader lock.
func LockLedgersForCleanup(cache string) (func(), bool) {
	unlockSpeed, ok := lock(cache, "speed.lock")
	if !ok {
		return nil, false
	}
	unlockPerf, ok := lock(cache, "perf.lock")
	if !ok {
		unlockSpeed()
		return nil, false
	}
	return func() { unlockPerf(); unlockSpeed() }, true
}

func write(p string, b []byte) error {
	_, err := writeInfo(p, b)
	return err
}

// writeInfo is write that also returns the written file's metadata, taken from the temporary
// file before the rename (the rename keeps its inode, size and time), so it describes this
// content even if another process replaces the file right after.
func writeInfo(p string, b []byte) (os.FileInfo, error) {
	f, err := os.CreateTemp(filepath.Dir(p), ".speed-*")
	if err != nil {
		return nil, err
	}
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(f.Name(), 0o600)
	}
	var info os.FileInfo
	if err == nil {
		info, err = os.Stat(f.Name())
	}
	if err == nil {
		err = os.Rename(f.Name(), p)
	}
	if err != nil {
		os.Remove(f.Name())
		return nil, err
	}
	return info, nil
}
