// SPDX-License-Identifier: MIT
package speed

// Independent usage accounting, matched to ccusage@58866ba681343634ab6e5add61f18f3b70aa98f7:
// rust/adapters/{codex/src/{parser,aggregate,types},claude/src/lib}.rs (MIT).
// Claude copies and cache writes follow ccusage d1450843, 0720eaef and c0aab394.
// Timing parsers intentionally sample completed turns. These records instead describe
// responses, including responses in turns that have not finished. No transcript text,
// paths, request IDs or session IDs are persisted here; identities are hashed.
import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localday"
	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// Buckets use the shared disjoint accounting contract. Codex output is split
// into ordinary output and reasoning here; legacy output fields still include both.
type usageBuckets = tokenacct.Buckets

func usageKinds(b usageBuckets) TokenKinds {
	total := b.Sum()
	return TokenKinds{InputTokens: &b.Input, CacheReadTokens: &b.CacheRead, CacheWriteTokens: &b.CacheWrite, TotalTokens: &total, ReasoningTokens: &b.Reasoning}
}

type usageRecord struct {
	Imported bool      `json:"imported,omitempty"`
	Key      string    `json:"key"`
	At       time.Time `json:"at"`
	Model    string    `json:"model"`
	usageBuckets
	Sidechain   bool   `json:"sidechain,omitempty"`
	Replay      string `json:"replay,omitempty"`
	Requestless bool   `json:"requestless,omitempty"`
	Response    bool   `json:"response,omitempty"`
	// Tier is the response's recorded speed tier: standard | fast | ultrafast | flex | unknown.
	// It selects a published API price multiplier; it is not a timing sample. Records written
	// before tiers were recorded have none, and responseTier reads that as unknown, never as
	// standard.
	Tier string `json:"tier,omitempty"`
}
type usageFile struct {
	LiveObserved bool          `json:"liveObserved,omitempty"` // Size/Modified describe a real live scan, not an import
	Tiered       bool          `json:"tiered,omitempty"`       // the records carry their speed tier (WP-06); older entries are rescanned
	Pending      bool          `json:"pending,omitempty"`      // the file holds a response dated after the scan; it is read again until the clock passes it
	Session      string        `json:"session,omitempty"`
	Parent       string        `json:"parent,omitempty"`
	Started      time.Time     `json:"started,omitempty"`
	Source       string        `json:"source"`
	Epoch        *GrantEpoch   `json:"epoch"`
	Size         int64         `json:"size"`
	Modified     int64         `json:"modified"`
	Records      []usageRecord `json:"records"`
	// Cutoff: the recording-day start under which this file was scanned. A zone change can
	// make additional responses eligible even when the previous scan already found records.
	Cutoff time.Time `json:"cutoff,omitempty"`
	// Earliest retention day represented by this cached scan. Pruning advances it;
	// a rollback before it must re-read the file even when other records remain.
	RetentionFrom string `json:"retentionFrom,omitempty"`
}
type accountingLedger struct {
	Version int                  `json:"version"`
	Files   map[string]usageFile `json:"files"`
}

func accountingPath(cache string) string {
	return filepath.Join(cache, "observed", "accounting.json.gz")
}

const accountingMax = 64 << 20

func loadAccounting(cache string) (accountingLedger, bool) {
	l := accountingLedger{Version: 1, Files: map[string]usageFile{}}
	path := accountingPath(cache)
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return l, true
	}
	if err != nil {
		return l, false
	}
	defer f.Close()
	info, statErr := f.Stat()
	if statErr == nil {
		if m, ok := accountingMemo.get(path, info); ok {
			return m, true
		}
	}
	idlework.Open()
	idlework.Decode()
	z, err := gzip.NewReader(idlework.Reader(f))
	if err != nil {
		return l, false
	}
	defer z.Close()
	b, err := io.ReadAll(io.LimitReader(z, accountingMax+1))
	if err != nil || len(b) > accountingMax || json.Unmarshal(b, &l) != nil || l.Version != 1 || l.Files == nil {
		return accountingLedger{}, false
	}
	if statErr == nil {
		accountingMemo.put(path, info, l)
	}
	return l, true
}

// sameUsageFile compares entries as they are stored (parsed times carry no location).
func sameUsageFile(a, b usageFile) bool {
	x, errA := json.Marshal(a)
	y, errB := json.Marshal(b)
	return errA == nil && errB == nil && bytes.Equal(x, y)
}

func saveAccounting(cache string, l accountingLedger) error {
	raw, err := json.Marshal(l)
	if err != nil {
		return err
	}
	if len(raw) > accountingMax {
		return errors.New("accounting history exceeds cache limit")
	}
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	if _, err := z.Write(raw); err != nil {
		return err
	}
	if err := z.Close(); err != nil {
		return err
	}
	path := accountingPath(cache)
	info, err := writeInfo(path, b.Bytes())
	if err != nil {
		accountingMemo.forget()
		return err
	}
	// The next load of this very file (same inode, size and time) is served from memory. The
	// stored copy is what decoding the file would give: times are put in their decoded form.
	accountingMemo.put(path, info, canonicalAccounting(l))
	return nil
}
func usageHash(parts ...any) string {
	h := sha256.Sum256([]byte(fmt.Sprint(parts...)))
	return hex.EncodeToString(h[:16])
}

// Sampling 11-22 (1146 A3): scan fingerprints of files whose responses all predate the
// retention window. In memory only, capped, so a long history cannot grow them without bound;
// the key carries the cache, file metadata, grant epoch, eligibility floor, recording-day start,
// and retention boundary, so a clock or policy change invalidates the remembered scan.
var (
	accountingScanMu sync.Mutex
	accountingScans  = map[string]bool{}
)

const accountingScanCap = 4096

func accountingScanFingerprint(cache, source, path string, epoch *GrantEpoch, size, modified int64, start, floor time.Time, retention string) string {
	epochKey := "<none>"
	if epoch != nil {
		epochKey = epoch.StoreEpoch + "/" + strconv.FormatUint(epoch.RevokedGeneration, 10)
	}
	return usageHash(cache, "\x00", source, "\x00", path, "\x00", size, "\x00", modified, "\x00", epochKey,
		"\x00", start.UTC().Format(time.RFC3339Nano), "\x00", floor.UTC().Format(time.RFC3339Nano), "\x00", retention)
}

func accountingScanRemembered(key string) bool {
	accountingScanMu.Lock()
	defer accountingScanMu.Unlock()
	return accountingScans[key]
}

func accountingScanRemember(key string) {
	accountingScanMu.Lock()
	defer accountingScanMu.Unlock()
	if len(accountingScans) >= accountingScanCap {
		accountingScans = map[string]bool{}
	}
	accountingScans[key] = true
}

// A snapshot replaces a file's prior contribution when a stream is appended or rewritten.
// This also lets a later Claude streaming block replace its earlier, smaller usage.
func observeAccounting(cache, source string, paths []string, now time.Time) error {
	if Off() {
		return nil
	}
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		return nil
	}
	defer unlock()
	l, ok := loadAccounting(cache)
	if !ok {
		return nil
	}
	a := consent.Capture()
	epoch := currentEpoch(a, source)
	if epoch == nil {
		forgetLiveCursors(sourceTool(source))
		return nil
	}
	floor := LoadCleared(cache).floor(source)
	start := accountingLiveStart(cache, now)
	retention := windowFrom(now, 35)
	changed := false
	for _, path := range paths {
		fi, err := os.Stat(path)
		if err != nil || !fi.Mode().IsRegular() {
			continue
		}
		key := fileKey(path)
		old, exists := l.Files[key]
		if exists && old.LiveObserved && old.Source == source && sameEpoch(old.Epoch, epoch) && old.Tiered && !old.Pending && old.Size == fi.Size() && old.Modified == fi.ModTime().UnixNano() && old.Cutoff.Equal(start) && old.RetentionFrom != "" && retention >= old.RetentionFrom {
			continue
		}
		// Sampling 11-22 (1146 A3): a selected file whose responses all predate the retention
		// window is parsed once per process. The ledger cannot keep its entry (archived history
		// is unbounded), so its scan fingerprint lives outside it, bounded; a change to the
		// file's metadata, the grant, eligibility or retention boundary invalidates it.
		fingerprint := accountingScanFingerprint(cache, source, path, epoch, fi.Size(), fi.ModTime().UnixNano(), start, floor, windowFrom(now, 35))
		if !exists && accountingScanRemembered(fingerprint) {
			continue
		}
		// Only the bytes appended since the last observation are parsed (accounting_cursor.go).
		p, err := readAccounting(func() error {
			if !sameEpoch(epoch, currentEpoch(consent.Capture(), source)) {
				return errGrantWithdrawn
			}
			return nil
		}, cache, source, path, epoch, now)
		if err != nil {
			continue
		}
		// A legacy (untiered) file is rescanned once to learn its speed tiers. The recording-day start is
		// computed in today's time zone and may be later than when the file was first recorded, so an
		// unchanged legacy file keeps every record it already has and only gains tiers by response identity.
		legacy := exists && old.LiveObserved && !old.Tiered && old.Source == source && sameEpoch(old.Epoch, epoch) && old.Size == fi.Size() && old.Modified == fi.ModTime().UnixNano()
		// A response this file already recorded live, under this grant, stays eligible on every reparse (an append
		// too, sampling 11-21 S12): the recomputed recording-day start never drops it. Only live records count: an
		// imported copy never makes its response live, so "Remove imported history" still removes it (S11).
		known := map[string]bool{}
		if exists && old.LiveObserved && old.Source == source && sameEpoch(old.Epoch, epoch) {
			for _, r := range old.Records {
				if !r.Imported {
					known[r.Key] = true
				}
			}
		}
		// A response dated ahead of this clock is not recorded yet; the unchanged file must be read
		// again until it is, so it is not skipped by size and time (G3-147 review). Checked
		// before the filter below.
		pending := false
		for _, r := range p.records {
			if r.At.After(now) {
				pending = true
				break
			}
		}
		records := make([]usageRecord, 0, len(p.records)) // p.records stays with the live cursor
		for _, r := range p.records {
			// Sampling 11-22 (1146 A1): the future-time filter applies only to responses never
			// recorded under the current grant; an already recorded live response survives a
			// clock correction that momentarily puts it ahead of the wall clock.
			if day(r.At) >= windowFrom(now, 35) && !r.At.Before(floor) && (known[r.Key] || (!r.At.Before(start) && !r.At.After(now))) {
				records = append(records, r)
			}
		}
		fresh := map[string]bool{}
		for _, r := range records {
			fresh[r.Key] = true
		}
		for _, r := range old.Records {
			keep := r.Imported
			if legacy && !fresh[r.Key] {
				keep = true // no longer parsed (or filtered): never delete a recorded response
			}
			if keep && old.Source == source && sameEpoch(old.Epoch, epoch) && !r.At.Before(floor) && day(r.At) >= windowFrom(now, 35) {
				records = append(records, r)
			}
		}
		next := usageFile{LiveObserved: true, Tiered: true, Pending: pending, Source: source, Epoch: epoch, Size: fi.Size(), Modified: fi.ModTime().UnixNano(), Records: records, Session: usageHash(p.session), Parent: p.parent, Started: p.started, Cutoff: start, RetentionFrom: retention}
		// Re-reading a pending file changes nothing until the clock passes its response; an
		// identical entry is not a change, so the ledger is not rewritten meanwhile.
		if len(records) == 0 {
			next.Session, next.Parent, next.Started = "", "", time.Time{} // as the retention below keeps it
		}
		if !exists || !sameUsageFile(old, next) {
			changed = true
		}
		l.Files[key] = next
		// The retention below keeps no entry for a file this old, so an all-archived scan is
		// remembered outside the ledger instead (1146 A3): the next observation skips the parse
		// and the ledger stops being rewritten every scheduled pass.
		if len(records) == 0 && !pending && day(fi.ModTime()) < windowFrom(now, 35) {
			accountingScanRemember(fingerprint)
		}
	}
	// Retain no expired or revoked observations, even from files no longer present.
	a = consent.Capture()
	for key, f := range l.Files {
		if !sameEpoch(f.Epoch, currentEpoch(a, f.Source)) {
			delete(l.Files, key)
			changed = true
			continue
		}
		records := f.Records[:0]
		floor := LoadCleared(cache).floor(f.Source)
		for _, r := range f.Records {
			if day(r.At) >= windowFrom(now, 35) && !r.At.Before(floor) {
				records = append(records, r)
			}
		}
		if len(records) != len(f.Records) {
			changed = true
			if f.LiveObserved && (f.RetentionFrom == "" || retention > f.RetentionFrom) {
				f.RetentionFrom = retention
			}
		}
		f.Records = records
		if len(records) == 0 && f.LiveObserved && day(time.Unix(0, f.Modified)) >= windowFrom(now, 35) {
			// A live-scanned file with nothing in the window keeps only its size and time, so the
			// next observation skips it while it is unchanged. Dropping it made every 30 s pass
			// parse the whole file again and rewrite the ledger, which woke the change watcher
			// into a new snapshot (G3-147). It holds no record or session reference.
			if f.Session != "" || f.Parent != "" || !f.Started.IsZero() {
				f.Session, f.Parent, f.Started = "", "", time.Time{}
				changed = true
			}
			l.Files[key] = f
		} else if len(records) == 0 {
			delete(l.Files, key)
		} else {
			l.Files[key] = f
		}
	}
	if !changed {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(accountingPath(cache)), 0700); err != nil {
		return err
	}
	return saveAccounting(cache, l)
}

// accountingRows merges copies across files. Identical Codex events within one
// file retain an occurrence ordinal; copied files repeat the same ordinal.
func accountingRows(cache string) ([]PerfRow, map[string]bool) {
	rows, sources, _ := accountingRowsBySession(cache)
	return rows, sources
}

// SessionResponse is one counted response and the model and source it ran under, kept per session log
// (the log's file key, as PerfSession.Key) for pricing a session (D470 3).
type SessionResponse struct {
	Source, Model string
	GrantEpoch    *GrantEpoch
	Response
}

func accountingRowsBySession(cache string) ([]PerfRow, map[string]bool, map[string][]SessionResponse) {
	l, ok := loadAccounting(cache)
	if !ok {
		return nil, nil, nil
	}
	clear := LoadCleared(cache)
	type stamped struct {
		usageRecord
		source string
		epoch  *GrantEpoch
		file   string
	}
	seen := map[string]stamped{}
	replayAt, sideAt, replayRequestless, sideRequestless := map[string]string{}, map[string]string{}, map[string]string{}, map[string]string{}
	sources := map[string]bool{}
	keys := make([]string, 0, len(l.Files))
	for key := range l.Files {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		f := l.Files[key]
		sources[f.Source] = true
		for _, r := range withoutForkReplay(f, l) {
			if r.At.Before(clear.floor(f.Source)) {
				continue
			}
			id := usageHash(f.Source, "\x00", f.Epoch, "\x00", r.Key)
			atKey, requestlessKey := "", ""
			if r.Replay != "" {
				requestlessKey = usageHash(f.Source, f.Epoch, r.Replay)
				atKey = usageHash(requestlessKey, r.At)
				alias := sideAt[atKey]
				if r.Sidechain {
					alias = replayAt[atKey]
				}
				if r.Requestless {
					other := sideRequestless[requestlessKey]
					if r.Sidechain {
						other = replayRequestless[requestlessKey]
					}
					if other != "" {
						alias = other
					}
				}
				if alias != "" {
					id = alias
				}
			}
			old, exists := seen[id]
			if !exists || old.Sidechain && !r.Sidechain || old.Sidechain == r.Sidechain && (r.Sum() > old.Sum() || r.Sum() == old.Sum() && old.Imported && !r.Imported) {
				seen[id] = stamped{r, f.Source, f.Epoch, key}
			}
			if atKey != "" {
				replayAt[atKey] = id
				if r.Sidechain {
					sideAt[atKey] = id
				}
				if r.Requestless {
					replayRequestless[requestlessKey] = id
					if r.Sidechain {
						sideRequestless[requestlessKey] = id
					}
				}
			}
		}
	}
	bySession := map[string][]SessionResponse{}
	for _, v := range seen {
		bySession[v.file] = append(bySession[v.file], SessionResponse{Source: v.source, Model: v.Model, GrantEpoch: v.epoch, Response: Response{At: v.At, Tier: responseTier(v.Tier), Buckets: v.usageBuckets}})
	}
	rows := map[string]*PerfRow{}
	for _, v := range seen {
		key := usageHash(v.source, day(v.At), unreviewed(v.Model), v.epoch, v.Imported)
		r := rows[key]
		if r == nil {
			parser := ParserCodex
			if v.source == "claude-code" {
				parser = ParserClaude
			}
			r = &PerfRow{GrantEpoch: v.epoch, Day: day(v.At), Source: v.source, Model: unreviewed(v.Model), EffortStatus: "unreported", Parser: parser, Eligibility: EligibilityV1}
			if v.Imported {
				r.Origin = OriginImport
			}
			rows[key] = r
		}
		r.TokenKinds.add(usageKinds(v.usageBuckets), r.ObservedRequests == 0)
		r.Responses = append(r.Responses, Response{At: v.At, Tier: responseTier(v.Tier), Buckets: v.usageBuckets})
		r.ObservedRequests++
		r.ObservedOutputTokens += v.Output + v.Reasoning
	}
	out := make([]PerfRow, 0, len(rows))
	for _, r := range rows {
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool { a, b := out[i], out[j]; return a.Day+a.Source+a.Model < b.Day+b.Source+b.Model })
	return out, sources, bySession
}
func accountingOverlay(cache string, l PerfLedger) PerfLedger {
	l.UsageRows, _, l.UsageSessions = accountingRowsBySession(cache)
	return l
}

// accounted is used by usage views only. Configuration-level timing samples stay
// intact, and their eligible output/timing sums remain the sole basis of t/s.
func (v PerfView) accounted() PerfView {
	sources := map[string]bool{}
	for _, r := range v.Ledger.UsageRows {
		sources[r.Source] = true
	}
	if len(sources) == 0 {
		return v
	}
	rows := append([]PerfRow(nil), v.Ledger.Rows...)
	for i := range rows {
		r := &rows[i]
		if sources[r.Source] {
			r.TokenKinds = TokenKinds{}
			r.ObservedRequests = 0
			r.ObservedOutputTokens = 0
		}
	}
	v.Ledger.Rows = append(rows, v.Ledger.UsageRows...)
	return v
}

type accountingParser struct {
	claudeResponses              claudeResponses
	parent                       string
	started                      time.Time
	pending                      map[string]usageRecord
	pendingTotals                map[string]usageBuckets
	latest                       string
	compacted, emitted           map[string]bool
	source, file, session, model string
	pathSession                  string // Claude: the session the transcript's path names; never persisted
	tier                         string // Codex: the latest thread_settings_applied service tier
	previous                     map[string]int64
	records                      []usageRecord
	occurrences                  map[string]int
	diagnostic                   *usageDiagnostic
}

// The doctor needs decoder failures and recorded session identity, while the
// background accounting reader continues to tolerate unrelated log records.
type usageDiagnostic struct {
	invalid        bool
	claudeSessions []string
}

func newAccountingParser(source, file string) *accountingParser {
	return &accountingParser{source: source, file: file, model: "unknown", occurrences: map[string]int{}, pending: map[string]usageRecord{}, pendingTotals: map[string]usageBuckets{}, compacted: map[string]bool{}, emitted: map[string]bool{}}
}

// newTranscriptParser is newAccountingParser for a log on disk.
func newTranscriptParser(source, path string) *accountingParser {
	p := newAccountingParser(source, fileKey(path))
	p.pathSession = claudePathSession(path)
	return p
}

// claudePathSession: a subagent transcript belongs to the session folder above "subagents", any
// other transcript to the session its file is named after (ccusage extract_session_parts).
func claudePathSession(path string) string {
	parts := strings.Split(filepath.ToSlash(path), "/")
	for i := len(parts) - 2; i > 0; i-- {
		if parts[i] == "subagents" {
			return parts[i-1]
		}
	}
	return strings.TrimSuffix(parts[len(parts)-1], ".jsonl")
}

// claudeForkCopy: an Agent SDK forkSession transcript repeats the parent's entries and marks each
// with the parent's session id (ccusage 0720eaef). A marker of any other shape says nothing.
func claudeForkCopy(forkedFrom json.RawMessage, session string) bool {
	var from struct {
		SessionID string `json:"sessionId"`
	}
	return json.Unmarshal(forkedFrom, &from) == nil && from.SessionID != "" && from.SessionID != session
}
func (p *accountingParser) finish() ([]turn, int64) { return nil, -1 }
func (p *accountingParser) line(off, end int64, b []byte) {
	if p.diagnostic != nil && !json.Valid(b) {
		p.diagnostic.invalid = p.diagnostic.invalid || len(bytes.TrimSpace(b)) != 0
		return
	}
	p.lineDoc(off, end, b, nil)
}

func (p *accountingParser) invalidUsage() {
	if p.diagnostic != nil {
		p.diagnostic.invalid = true
	}
}

// lineDoc is line with a Claude Code line's reduced form (claudeDoc) already made, or nil.
func (p *accountingParser) lineDoc(_, _ int64, b, doc []byte) {
	type claudeUsageMessage struct {
		ID    string          `json:"id"`
		Model string          `json:"model"`
		Usage json.RawMessage `json:"usage"`
	}
	var e struct {
		Type      string    `json:"type"`
		Timestamp time.Time `json:"timestamp"`
		RequestID string    `json:"requestId"`
		SessionID string    `json:"sessionId"`
		Sidechain bool      `json:"isSidechain"`
		// Claude: kept raw, so an odd shape never rejects the line.
		ForkedFrom json.RawMessage `json:"forkedFrom"`
		Payload    struct {
			ThreadSettings *struct {
				ServiceTier *string `json:"service_tier"`
			} `json:"thread_settings"`
			ForkedFrom           string           `json:"forked_from_id"`
			Source               json.RawMessage  `json:"source"`
			Type                 string           `json:"type"`
			ID                   string           `json:"id"`
			Model                string           `json:"model"`
			CompactionResponseID string           `json:"compaction_response_id"`
			ThreadUsage          map[string]int64 `json:"thread_token_usage"`
			ResponseID           string           `json:"response_id"`
			Usage                map[string]int64 `json:"usage"`
			Info                 *struct {
				Last  map[string]int64 `json:"last_token_usage"`
				Total map[string]int64 `json:"total_token_usage"`
			} `json:"info"`
		} `json:"payload"`
		Message claudeUsageMessage `json:"message"`
		Data    struct {
			Message *struct {
				Timestamp time.Time          `json:"timestamp"`
				RequestID string             `json:"requestId"`
				SessionID string             `json:"sessionId"`
				Sidechain bool               `json:"isSidechain"`
				Message   claudeUsageMessage `json:"message"`
			} `json:"message"`
		} `json:"data"`
	}
	if p.source == "codex" && !bytes.Contains(b, []byte("token_count")) && !bytes.Contains(b, []byte("token_usage_record")) && !bytes.Contains(b, []byte("turn_context")) && !bytes.Contains(b, []byte("session_meta")) && !bytes.Contains(b, []byte("compacted")) && !bytes.Contains(b, []byte("thread_settings_applied")) {
		return
	}
	if p.source == "claude-code" {
		if doc == nil {
			doc = claudeDoc(b)
		}
		b = doc
	}
	if b == nil || json.Unmarshal(b, &e) != nil {
		p.invalidUsage()
		return
	}
	if e.Type == "compacted" {
		id := e.Payload.CompactionResponseID
		if id != "" {
			p.compacted[id] = true
			if r, ok := p.pending[id]; ok && !p.emitted[id] {
				p.records = append(p.records, r)
				p.emitted[id] = true
				delete(p.pending, id)
			}
		}
		return
	}
	if p.source == "claude-code" {
		responseID := p.claudeResponses.request(b)
		// The fork marker and the session it is compared with are the outer line's.
		owner := e.SessionID
		if owner == "" {
			owner = p.pathSession
		}
		if nested := e.Data.Message; e.Type == "progress" && nested != nil && len(nested.Message.Usage) > 0 {
			e.Type, e.Timestamp, e.Message = "assistant", nested.Timestamp, nested.Message
			e.RequestID = nested.RequestID
			// The flag lives on the nested assistant record (ccusage 45ab8193 record.rs:187).
			e.Sidechain = nested.Sidechain
			if nested.SessionID != "" {
				e.SessionID = nested.SessionID
			}
		}
		if e.Type != "assistant" || len(e.Message.Usage) == 0 || e.Message.Model == "<synthetic>" {
			return
		}
		if e.Timestamp.IsZero() {
			p.invalidUsage()
			return
		}
		if claudeForkCopy(e.ForkedFrom, owner) {
			return // the parent session's usage, counted from its own transcript
		}
		var u struct {
			Speed  string `json:"speed"`
			Input  *int64 `json:"input_tokens"`
			Read   int64  `json:"cache_read_input_tokens"`
			Write  *int64 `json:"cache_creation_input_tokens"`
			Output *int64 `json:"output_tokens"`
		}
		if json.Unmarshal(e.Message.Usage, &u) != nil || u.Input == nil || u.Output == nil {
			p.invalidUsage()
			return
		}
		write, ok := claudeCacheWrites(e.Message.Usage, u.Write)
		if !ok {
			p.invalidUsage()
			return
		}
		buckets := usageBuckets{Input: max(0, *u.Input), CacheRead: max(0, u.Read), CacheWrite: write, Output: max(0, *u.Output)}
		buckets.Total = buckets.Sum()
		if buckets.Total == 0 && claudeIterationsReportUsage(e.Message.Usage) {
			return // a compaction copy: no response, so no request either
		}
		key := usageHash(p.file, len(p.records))
		if e.Message.ID != "" {
			key = usageHash(e.Message.ID, "\x00", e.RequestID)
			if e.RequestID == "" {
				session := e.SessionID
				if session == "" {
					session = p.file
				}
				key = usageHash(key, session)
				if !strings.HasPrefix(e.Message.ID, "msg_") && !strings.HasPrefix(e.Message.ID, "resp_") {
					key = usageHash(key, e.Timestamp)
				}
			}
		}
		if responseID != "" {
			key = responseID
		}
		session := e.SessionID
		if session == "" {
			session = p.file
		}
		replay := ""
		if e.Message.ID != "" {
			replay = usageHash(session, "\x00", e.Message.ID)
		}
		p.records = append(p.records, usageRecord{Key: key, At: e.Timestamp, Model: e.Message.Model, usageBuckets: buckets, Sidechain: e.Sidechain, Replay: replay, Requestless: e.RequestID == "", Tier: storedTier(claudeTier(u.Speed))})
		if p.diagnostic != nil {
			p.diagnostic.claudeSessions = append(p.diagnostic.claudeSessions, session)
		}
		return
	}
	if e.Type == "session_meta" {
		p.session = e.Payload.ID
		p.started = e.Timestamp
		parent := e.Payload.ForkedFrom
		if parent == "" {
			var source struct {
				Subagent struct {
					ThreadSpawn struct {
						Parent string `json:"parent_thread_id"`
					} `json:"thread_spawn"`
				} `json:"subagent"`
			}
			if json.Unmarshal(e.Payload.Source, &source) == nil {
				parent = source.Subagent.ThreadSpawn.Parent
			}
		}
		if parent != "" {
			p.parent = usageHash(parent)
		}
		return
	}
	if e.Type == "event_msg" && e.Payload.Type == "thread_settings_applied" {
		// ccusage codex/src/parser.rs: an event without service_tier says nothing about the tier.
		if s := e.Payload.ThreadSettings; s != nil && s.ServiceTier != nil {
			p.tier = codexTier(*s.ServiceTier)
		}
		return
	}
	if e.Type == "turn_context" && e.Payload.Model != "" {
		p.model = e.Payload.Model
		return
	}
	if e.Type != "event_msg" && e.Type != "token_usage_record" {
		return
	}
	responseUsage := e.Type == "token_usage_record" || e.Payload.Type == "token_usage_record"
	countUsage := e.Payload.Type == "token_count" && e.Payload.Info != nil
	if e.Timestamp.IsZero() {
		if responseUsage || countUsage {
			p.invalidUsage()
		}
		return
	}
	var u map[string]int64
	if countUsage {
		info := e.Payload.Info
		same := info.Total != nil && p.previous != nil && codexCumulative(info.Total) == codexCumulative(p.previous)
		if !same {
			u = info.Last
		}
		if u == nil && info.Total != nil {
			u = map[string]int64{}
			cur, prev := codexCumulative(info.Total), codexCumulative(p.previous)
			for i, key := range []string{"input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"} {
				u[key] = max(0, cur[i]-prev[i])
			}
		}
		if info.Total != nil {
			p.previous = info.Total
		}
	} else if responseUsage {
		u = e.Payload.Usage
	} else {
		return
	}
	if u == nil {
		p.invalidUsage()
		return
	}
	if p.diagnostic != nil {
		hasTokenKind := false
		for _, key := range []string{
			"input_tokens", "prompt_tokens", "input", "cached_input_tokens", "cache_read_input_tokens", "cached_tokens",
			"cache_write_input_tokens", "cache_creation_input_tokens", "output_tokens", "completion_tokens", "output",
			"reasoning_output_tokens", "reasoning_tokens", "total_tokens",
		} {
			if _, ok := u[key]; ok {
				hasTokenKind = true
				break
			}
		}
		if !hasTokenKind {
			p.invalidUsage()
			return
		}
	}
	buckets := codexBuckets(u)
	if buckets.Sum() == 0 && buckets.Reasoning == 0 {
		return
	}
	model := p.model
	if e.Payload.Model != "" {
		model = e.Payload.Model
	}
	if autoReview(model) {
		model = "" // the tokens stay in the Codex total; the reviewer id is not a model
	}
	session := p.session
	if session == "" {
		session = p.file
	}
	key := usageHash(session, "\x00", e.Timestamp, "\x00", model, "\x00", buckets)
	occurrence := p.occurrences[key]
	p.occurrences[key]++
	key = usageHash(key, ":", occurrence)
	if e.Payload.ResponseID != "" {
		key = usageHash("response:", e.Payload.ResponseID)
	}
	record := usageRecord{Key: key, At: e.Timestamp, Model: model, usageBuckets: buckets, Response: e.Type == "token_usage_record" || e.Payload.Type == "token_usage_record", Tier: storedTier(p.tier)}
	if e.Type == "token_usage_record" || e.Payload.Type == "token_usage_record" {
		id := e.Payload.ResponseID
		if id == "" {
			p.invalidUsage()
			return
		}
		if p.emitted[id] {
			return
		}
		p.latest = id
		if p.compacted[id] {
			p.records = append(p.records, record)
			p.emitted[id] = true
		} else {
			p.pending[id] = record
			if e.Payload.ThreadUsage != nil {
				p.pendingTotals[id] = codexBuckets(e.Payload.ThreadUsage)
			}
		}
	} else {
		if pending, ok := p.pending[p.latest]; ok {
			matches := pending.usageBuckets == buckets
			if totals, ok := p.pendingTotals[p.latest]; ok && e.Payload.Info != nil && e.Payload.Info.Total != nil {
				matches = matches || totals == codexBuckets(e.Payload.Info.Total)
			}
			if matches {
				delete(p.pending, p.latest)
				p.emitted[p.latest] = true
			}
		}
		p.records = append(p.records, record)
	}
}
func usageNumber(u map[string]int64, keys ...string) int64 {
	for _, key := range keys {
		if n, ok := u[key]; ok {
			return max(0, n)
		}
	}
	return 0
}

// ForgetAccountingLocked erases only this tool's snapshots. Caller holds perf.lock.
func ForgetAccountingLocked(cache, tool string) error {
	forgetLiveCursors(tool)
	l, ok := loadAccounting(cache)
	if !ok {
		return errors.New("accounting history unreadable; retry cleanup")
	}
	changed := false
	for key, f := range l.Files {
		if sourceTool(f.Source) == tool {
			delete(l.Files, key)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return saveAccounting(cache, l)
}

// accountingTee shares the importer's cancellation/consent checks and file read.
type accountingTee struct {
	parser
	usage *accountingParser
}

func (p *accountingTee) line(start, end int64, b []byte) {
	// A Claude Code line is validated and reduced once for both readers.
	if c, ok := p.parser.(*claudeParser); ok && p.usage.source == "claude-code" {
		c.noteTitle(b)
		doc := claudeDoc(b)
		if doc == nil {
			return // not JSON: both readers skip it
		}
		c.lineDoc(start, end, b, doc)
		p.usage.lineDoc(start, end, b, doc)
		return
	}
	p.parser.line(start, end, b)
	p.usage.line(start, end, b)
}
func (p *accountingTee) finish() ([]turn, int64) { p.usage.finish(); return p.parser.finish() }

// Forks replay a parent prefix. If the parent is unavailable, ccusage recognizes
// the leading usage burst rewritten to the fork instant (at most 1 s between events).
func withoutForkReplay(f usageFile, l accountingLedger) []usageRecord {
	if f.Source != "codex" || f.Parent == "" || f.Parent == f.Session {
		return f.Records
	}
	var parent []usageRecord
	for _, candidate := range l.Files {
		if candidate.Session == f.Parent {
			parent = candidate.Records
			break
		}
	}
	n := 0
	for n < len(f.Records) && n < len(parent) && !f.Records[n].Response && f.Records[n].usageBuckets == parent[n].usageBuckets {
		n++
	}
	if n > 0 {
		return f.Records[n:]
	}
	if len(f.Records) < 2 || f.Records[0].Response || f.Records[1].Response {
		return f.Records
	}
	first, second := f.Records[0].At, f.Records[1].At
	dense := !second.Before(first) && second.Sub(first) <= time.Second
	if !dense || !f.Started.IsZero() && absDuration(first.Sub(f.Started)) > time.Second {
		return f.Records
	}
	n = 1
	for n < len(f.Records) && !f.Records[n].Response && !f.Records[n].At.Before(f.Records[n-1].At) && f.Records[n].At.Sub(f.Records[n-1].At) <= time.Second {
		n++
	}
	return f.Records[n:]
}
func absDuration(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

func codexBuckets(u map[string]int64) usageBuckets {
	input := usageNumber(u, "input_tokens", "prompt_tokens", "input")
	read := min(input, usageNumber(u, "cached_input_tokens", "cache_read_input_tokens", "cached_tokens"))
	write := min(input-read, usageNumber(u, "cache_write_input_tokens", "cache_creation_input_tokens"))
	output := usageNumber(u, "output_tokens", "completion_tokens", "output")
	reasoning := min(output, usageNumber(u, "reasoning_output_tokens", "reasoning_tokens"))
	// Codex reasoning is a subset of output, not additional consumption.
	b := usageBuckets{Input: input - read - write, CacheRead: read, CacheWrite: write, Output: output - reasoning, Reasoning: reasoning}
	b.Total = b.Sum()
	return b
}

// A live observer backfills its local starting day, never silently importing
// older days on a later hook. Import ownership is independent of this boundary.
func accountingLiveStart(cache string, now time.Time) time.Time {
	if l, ok := loadPerf(cache); ok && !l.Since.IsZero() {
		return dayStart(l.Since)
	}
	return dayStart(now)
}
func removeImportedAccountingLocked(cache string) error {
	l, ok := loadAccounting(cache)
	if !ok {
		return errors.New("accounting history unreadable; retry removal")
	}
	changed := false
	for key, f := range l.Files {
		records := f.Records[:0]
		for _, r := range f.Records {
			if r.Imported || !f.LiveObserved {
				changed = true
			} else {
				records = append(records, r)
			}
		}
		f.Records = records
		l.Files[key] = f
	}
	if !changed {
		return nil
	}
	return saveAccounting(cache, l)
}

func codexCumulative(u map[string]int64) [6]int64 {
	return [6]int64{usageNumber(u, "input_tokens", "prompt_tokens", "input"), usageNumber(u, "cached_input_tokens", "cache_read_input_tokens", "cached_tokens"), usageNumber(u, "cache_write_input_tokens", "cache_creation_input_tokens"), usageNumber(u, "output_tokens", "completion_tokens", "output"), usageNumber(u, "reasoning_output_tokens", "reasoning_tokens"), usageNumber(u, "total_tokens")}
}

// AccountingWindows publishes the common family-neutral contract. Timing and
// request eligibility are deliberately absent from these usage-only windows.
func (v PerfView) AccountingWindows() map[string]tokenacct.Windows {
	if !v.OK || !v.Recording {
		return nil
	}
	by := map[string][]tokenacct.Entry{}
	for _, r := range v.Ledger.UsageRows {
		if r.TotalTokens == nil || r.InputTokens == nil || r.CacheReadTokens == nil || r.CacheWriteTokens == nil || r.ReasoningTokens == nil {
			continue
		}
		date, err := time.Parse("2006-01-02", r.Day)
		if err != nil {
			continue
		}
		y, m, d := date.Date()
		at := localday.Start(y, m, d, time.Local)
		b := tokenacct.Buckets{Input: *r.InputTokens, CacheRead: *r.CacheReadTokens, CacheWrite: *r.CacheWriteTokens, Output: r.ObservedOutputTokens - *r.ReasoningTokens, Reasoning: *r.ReasoningTokens}
		b.Total = b.Sum()
		by[r.Source] = append(by[r.Source], tokenacct.Entry{At: at, Buckets: b})
	}
	out := map[string]tokenacct.Windows{}
	for source, entries := range by {
		out[source] = tokenacct.Summarize(entries, v.Now)
	}
	return out
}

// claudeCount reads one token counter of a split or iteration: absent, null and negative are zero,
// an integer past int64 overflows, and anything else is not a count.
func claudeCount(raw json.RawMessage) (n int64, overflow, ok bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, false, true
	}
	n, err := strconv.ParseInt(string(raw), 10, 64)
	if errors.Is(err, strconv.ErrRange) {
		return max(0, n), n > 0, true
	}
	if err != nil {
		return 0, false, false
	}
	return max(0, n), false, true
}

type claudeSplit struct {
	n            int64
	overflow, ok bool
}

func (s *claudeSplit) add(n int64, overflow bool) {
	sum := tokenacct.Buckets{CacheWrite: s.n}
	sum.Add(tokenacct.Buckets{CacheWrite: n})
	s.overflow = s.overflow || overflow || n > math.MaxInt64-s.n
	s.n = sum.CacheWrite
}

// claudeWriteSplit sums a cache_creation object's 5-minute and 1-hour counts.
func claudeWriteSplit(raw json.RawMessage) (out claudeSplit) {
	var s struct {
		Five json.RawMessage `json:"ephemeral_5m_input_tokens"`
		Hour json.RawMessage `json:"ephemeral_1h_input_tokens"`
	}
	if len(raw) == 0 || string(raw) == "null" || json.Unmarshal(raw, &s) != nil {
		return out
	}
	for _, part := range []json.RawMessage{s.Five, s.Hour} {
		n, overflow, ok := claudeCount(part)
		if !ok {
			return claudeSplit{}
		}
		out.add(n, overflow)
	}
	out.ok = true
	return out
}

// claudeCacheWrites is a response's cache-write count. A stated cache_creation_input_tokens is the
// count (ccusage d1450843): compaction copies keep the original split beside a zero total, and an
// advisor turn's top-level split covers only its first message. Without a total, the split is the
// count: the message iterations' splits when every message has one (they can split an advisor
// request's writes), else the top-level split. ok is false when that sum does not fit a count
// (ccusage c0aab394). No ModelPlan price tells the 1-hour share apart, so only the count is kept.
func claudeCacheWrites(raw json.RawMessage, total *int64) (writes int64, ok bool) {
	if total != nil {
		return max(0, *total), true
	}
	var u struct {
		Split      json.RawMessage `json:"cache_creation"`
		Iterations json.RawMessage `json:"iterations"`
	}
	if json.Unmarshal(raw, &u) != nil {
		return 0, true
	}
	var iterations []json.RawMessage
	if json.Unmarshal(u.Iterations, &iterations) == nil {
		has, complete := false, true
		sum := claudeSplit{}
		for _, raw := range iterations {
			var item struct {
				Type  string          `json:"type"`
				Split json.RawMessage `json:"cache_creation"`
			}
			if json.Unmarshal(raw, &item) != nil || item.Type != "message" {
				continue
			}
			has = true
			s := claudeWriteSplit(item.Split)
			complete = complete && s.ok
			sum.add(s.n, s.overflow)
		}
		if has && complete {
			return sum.n, !sum.overflow
		}
	}
	s := claudeWriteSplit(u.Split)
	return s.n, !s.overflow
}

// claudeIterationsReportUsage: a message iteration reports tokens. Beside all-zero top-level
// counters that marks the copy auto-compact writes into the continued transcript; a real response
// never looks like that (ccusage d1450843).
func claudeIterationsReportUsage(raw json.RawMessage) bool {
	var u struct {
		Iterations []json.RawMessage `json:"iterations"`
	}
	if json.Unmarshal(raw, &u) != nil {
		return false
	}
	for _, raw := range u.Iterations {
		var item struct {
			Type   string          `json:"type"`
			Input  json.RawMessage `json:"input_tokens"`
			Output json.RawMessage `json:"output_tokens"`
			Write  json.RawMessage `json:"cache_creation_input_tokens"`
			Read   json.RawMessage `json:"cache_read_input_tokens"`
			Split  json.RawMessage `json:"cache_creation"`
		}
		if json.Unmarshal(raw, &item) != nil || item.Type != "message" {
			continue
		}
		for _, counter := range []json.RawMessage{item.Input, item.Output, item.Write, item.Read} {
			if n, _, _ := claudeCount(counter); n > 0 {
				return true
			}
		}
		if claudeWriteSplit(item.Split).n > 0 {
			return true
		}
	}
	return false
}

// A partial import replaces only its own intervals. Live observations are an
// independent contribution and must survive both imports and import removal.
func mergeImportedUsage(old, incoming usageFile, ranges []span) usageFile {
	if old.Source != incoming.Source || !sameEpoch(old.Epoch, incoming.Epoch) {
		return incoming
	}
	incoming.LiveObserved = old.LiveObserved
	if old.LiveObserved {
		incoming.Size, incoming.Modified = old.Size, old.Modified
		// The live records kept below are as tier-aware as the live scan that wrote them; an import
		// must not mark an older scan's records as tiered, or the next observation skips the rescan.
		incoming.Tiered = old.Tiered
		incoming.Pending = old.Pending
	}
	for _, r := range old.Records {
		// Pre-release caches without live-scan provenance cannot prove live ownership.
		if !old.LiveObserved {
			r.Imported = true
		}
		if !r.Imported || !inRange(ranges, r.At) {
			incoming.Records = append(incoming.Records, r)
		}
	}
	return incoming
}

// unreviewed maps records stored before the auto-review rule to the same unnamed model.
func unreviewed(model string) string {
	if autoReview(model) {
		return ""
	}
	return model
}
