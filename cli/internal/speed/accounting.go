// SPDX-License-Identifier: MIT
package speed

// Independent usage accounting, matched to ccusage@58866ba681343634ab6e5add61f18f3b70aa98f7:
// rust/adapters/{codex/src/{parser,aggregate,types},claude/src/lib}.rs (MIT).
// Claude cache writes and fork markers follow ccusage d1450843, 0720eaef and c0aab394; copies of one
// response are told apart in claude_copies.go.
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
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localday"
	"github.com/modelplan/modelplan/cli/internal/tokenacct"
	"github.com/modelplan/modelplan/cli/internal/toolid"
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
	// Cumulative preserves the four Codex counters needed to distinguish a short
	// replay from a new response with the same last_token_usage.
	Cumulative [4]int64 `json:"cumulative,omitzero"`
	// Review identifies cumulative and last counters on an automatic review notice.
	// Only an identified response or a possible inherited opening notice carries it.
	Review      string `json:"review,omitempty"`
	ReviewHead  bool   `json:"reviewHead,omitempty"`
	Sidechain   bool   `json:"sidechain,omitempty"`
	Replay      string `json:"replay,omitempty"`
	Requestless bool   `json:"requestless,omitempty"`
	// Message: Claude Code, a hash of the message ID, in any session and under any request ID.
	Message string `json:"message,omitempty"`
	// Progress: the main session's progress record of a subagent's response. No timing row counts it.
	Progress bool `json:"progress,omitempty"`
	// Account: the subscription Claude Code was signed in to when a subagent's response was first read
	// live. It assigns a response that is newer than its session's last finished turn.
	Account  string `json:"account,omitempty"`
	Response bool   `json:"response,omitempty"`
	// Explicit Codex identity on an ordinary token_count (not a fallback key).
	Identified bool `json:"identified,omitempty"`
	// Own: the rollout proves its own thread recorded this Codex response, so it is no fork's
	// replay. Absent when unproven, and in records written before ownership was read.
	Own bool `json:"own,omitempty"`
	// Prior: the fork's log has thread markers and this record precedes the fork's own marker.
	// Copied: it also follows a marker naming another thread, so it is that thread's record.
	// Prior is only written: older engines sharing this cache bound a replay without it by time.
	Prior  bool `json:"prior,omitempty"`
	Copied bool `json:"copied,omitempty"`
	// Compacted: the key of the compaction response this ordinary record was paired with, recorded at
	// CompactedAt (Unix nanoseconds). A fork's copy without that pairing is known by it.
	Compacted   string `json:"compacted,omitempty"`
	CompactedAt int64  `json:"compactedAt,omitempty"`
	// Tier is the response's recorded speed tier: standard | fast | ultrafast | flex | unknown.
	// It selects a published API price multiplier; it is not a timing sample. Records written
	// before tiers were recorded have none, and responseTier reads that as unknown, never as
	// standard.
	Tier string `json:"tier,omitempty"`
}
type usageFile struct {
	LiveObserved  bool          `json:"liveObserved,omitempty"`  // Size/Modified describe a real live scan, not an import
	Tiered        bool          `json:"tiered,omitempty"`        // the records carry their speed tier (WP-06); older entries are rescanned
	Pending       bool          `json:"pending,omitempty"`       // the file holds a response dated after the scan; it is read again until the clock passes it
	Ownership     int           `json:"ownership,omitempty"`     // how far the records' Own is known: ownershipUnread and following (Codex only)
	ReviewScanned bool          `json:"reviewScanned,omitempty"` // Codex fork read with review snapshot evidence
	ReplayScanned bool          `json:"replayScanned,omitempty"` // Codex totals were available to the parser for short fork heads
	Markers       bool          `json:"markers,omitempty"`       // the log's fork header and thread markers were read under the current rules (#2741); older Codex entries are rescanned
	Copies        bool          `json:"copies,omitempty"`        // Claude Code: the records carry what tells copies apart (#4282); older entries are rescanned
	Transcript    string        `json:"transcript,omitempty"`    // a Claude Code subagent's log: the file key of its session's transcript
	Session       string        `json:"session,omitempty"`
	Background    bool          `json:"background,omitempty"`
	Parent        string        `json:"parent,omitempty"`
	Started       time.Time     `json:"started,omitempty"`
	Source        string        `json:"source"`
	Epoch         *GrantEpoch   `json:"epoch"`
	Size          int64         `json:"size"`
	Modified      int64         `json:"modified"`
	Records       []usageRecord `json:"records"`
	// Cutoff: the recording-day start under which this file was scanned. A zone change can
	// make additional responses eligible even when the previous scan already found records.
	Cutoff time.Time `json:"cutoff,omitempty"`
	// Earliest retention day represented by this cached scan. Pruning advances it;
	// a rollback before it must re-read the file even when other records remain.
	RetentionFrom string `json:"retentionFrom,omitempty"`
}

// Codex thread ownership (Own, Prior, Copied) in a stored log. Until every record's was read, a
// missing mark proves nothing and fork replay keeps the rule those records were counted under.
const (
	ownershipUnread  = 0 // scanned before ownership was read: the live observer reads the log again
	ownershipPartial = 1 // read, but the log keeps records the read did not find
	ownershipRead    = 2
)

// keepOwnership gives a stored record the ownership a new read of its log found; false when the
// record's ownership is still unknown. read: the new read's records by key; old: the stored log's state.
func keepOwnership(r *usageRecord, read map[string]usageRecord, old int) bool {
	if now, ok := read[r.Key]; ok {
		r.Own, r.Prior, r.Copied = now.Own, now.Prior, now.Copied
		r.Compacted, r.CompactedAt = now.Compacted, now.CompactedAt
		r.Review, r.ReviewHead = now.Review, now.ReviewHead
		return true
	}
	return old == ownershipRead
}
func readOwnership(records []usageRecord) map[string]usageRecord {
	read := make(map[string]usageRecord, len(records))
	for _, r := range records {
		read[r.Key] = r
	}
	return read
}

type accountingLedger struct {
	Version int `json:"version"`
	// Subagents: the Claude Code logs written since recording began were read for subagents' usage (#4282).
	Subagents bool                 `json:"subagents,omitempty"`
	Files     map[string]usageFile `json:"files"`
}

func accountingPath(cache string) string {
	return filepath.Join(cache, "observed", "accounting.json.gz")
}

const accountingMax = 128 << 20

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
//
// account is the subscription the tool is signed in to now, "" when unknown.
func observeAccounting(cache, source, account string, paths []string, now time.Time) error {
	if Off() {
		return nil
	}
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		return errors.New("accounting busy; retry observation")
	}
	defer unlock()
	if source == toolid.ClaudeCodeSource {
		if err := removeOpenSubagentsWithPaths(cache); err != nil {
			return err
		}
	}
	l, ok := loadAccounting(cache)
	if !ok {
		return errors.New("accounting history unreadable; retry observation")
	}
	a := consent.Capture()
	epoch := currentEpoch(a, source)
	if epoch == nil {
		forgetLiveCursors(sourceTool(source))
		return nil
	}
	cleared := LoadCleared(cache)
	if cleared.Newer {
		return nil
	}
	if err := cleared.check(); err != nil {
		return err
	}
	floor := cleared.floor(source)
	perf, ok := loadPerf(cache)
	if !ok {
		return errors.New("performance history unreadable; retry accounting")
	}
	start := dayStart(now)
	if !perf.Since.IsZero() {
		start = dayStart(perf.Since)
	}
	retention := windowFrom(now, 35)
	leaving := leavingSubagentDays(l, source, epoch, perf.Since, floor, retention)
	expired := func(r usageRecord) bool { return day(r.At) < retention || r.At.Before(floor) }
	var originals []countedRecord // those that leave with an entry replaced below
	changed := false
	var failed error
	admitted := func() error {
		if !sameEpoch(epoch, currentEpoch(consent.Capture(), source)) {
			return errGrantWithdrawn
		}
		return nil
	}
	transcripts := map[string][]usageRecord{} // of the subagents' logs read here, nil when unreadable
	for _, path := range paths {
		key := fileKey(path)
		old, exists := l.Files[key]
		fi, err := os.Stat(path)
		if errors.Is(err, os.ErrNotExist) && exists {
			continue // a removed transcript still has saved usage
		}
		if err != nil || !fi.Mode().IsRegular() {
			failed = errors.New("accounting log unavailable; retry observation")
			continue
		}
		unread := source == toolid.Codex && (old.Ownership == ownershipUnread || !old.Markers || !old.ReplayScanned || old.Parent != "" && !old.ReviewScanned) ||
			source == toolid.ClaudeCodeSource && !old.Copies
		if exists && old.LiveObserved && old.Source == source && sameEpoch(old.Epoch, epoch) && old.Tiered && !unread && !old.Pending && old.Size == fi.Size() && old.Modified == fi.ModTime().UnixNano() && old.Cutoff.Equal(start) && old.RetentionFrom != "" && retention >= old.RetentionFrom {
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
		p, err := readAccounting(admitted, cache, source, path, epoch, now)
		if err != nil {
			failed = errors.New("accounting log unreadable; retry observation")
			continue
		}
		// Rescan older files once for tiers, thread ownership, marker rules, review snapshots or copies.
		// Today's time zone can move the recording-day start forward. An unchanged legacy file
		// therefore keeps its recorded responses and adds new ones by identity.
		legacy := exists && old.LiveObserved && (!old.Tiered || unread) && old.Source == source && sameEpoch(old.Epoch, epoch) && old.Size == fi.Size() && old.Modified == fi.ModTime().UnixNano()
		// A response this file already recorded live, under this grant, stays eligible on every reparse (an append
		// too, sampling 11-21 S12): the recomputed recording-day start never drops it. Only live records count: an
		// imported copy never makes its response live, so "Remove imported history" still removes it (S11).
		known, accounts := map[string]bool{}, map[string]string{}
		observed := exists && old.LiveObserved && old.Source == source && sameEpoch(old.Epoch, epoch)
		if observed {
			for _, r := range old.Records {
				if !r.Imported {
					known[r.Key] = true
					if r.Account != "" {
						accounts[r.Key] = r.Account
					}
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
		transcript := claudeSubagentOf(source, path)
		read := p.records
		if transcript != "" {
			read = withoutRepeats(read)
			session, done := transcripts[transcript]
			if !done {
				if s, err := readAccounting(admitted, cache, source, transcript, epoch, now); err == nil {
					session = withoutRepeats(s.records)
				}
				transcripts[transcript] = session
			}
			read = withoutGone(read, session, func(r usageRecord) bool {
				return day(r.At) >= retention && !r.At.Before(floor) && !r.At.Before(start)
			})
			if session == nil && observed {
				// Nothing shows the copies now: what the earlier read of this log left out stays out.
				read = slices.DeleteFunc(read, func(r usageRecord) bool {
					return !known[r.Key] && !r.At.After(time.Unix(0, old.Modified))
				})
			}
		}
		records := make([]usageRecord, 0, len(read)) // p.records stays with the live cursor
		for _, r := range read {
			// Sampling 11-22 (1146 A1): the future-time filter applies only to responses never
			// recorded under the current grant; an already recorded live response survives a
			// clock correction that momentarily puts it ahead of the wall clock.
			if day(r.At) >= windowFrom(now, 35) && !r.At.Before(floor) && (known[r.Key] || (!r.At.Before(start) && !r.At.After(now))) {
				if transcript != "" {
					if r.Account = account; known[r.Key] {
						r.Account = accounts[r.Key]
					}
				}
				records = append(records, r)
			}
		}
		fresh := map[string]bool{}
		for _, r := range records {
			fresh[r.Key] = true
		}
		ownership := ownershipUnread
		var owned map[string]usageRecord
		if source == toolid.Codex {
			ownership, owned = ownershipRead, readOwnership(p.records)
		}
		for _, r := range old.Records {
			keep := r.Imported
			if legacy && !fresh[r.Key] {
				keep = true // no longer parsed (or filtered): never delete a recorded response
			}
			if keep && old.Source == source && sameEpoch(old.Epoch, epoch) && !r.At.Before(floor) && day(r.At) >= windowFrom(now, 35) {
				if source == toolid.Codex && !keepOwnership(&r, owned, old.Ownership) {
					ownership = ownershipPartial
				}
				records = append(records, r)
			}
		}
		next := usageFile{LiveObserved: true, Tiered: true, Ownership: ownership, Markers: source == toolid.Codex, ReviewScanned: p.parent != "", Pending: pending, Source: source, Epoch: epoch, Size: fi.Size(), Modified: fi.ModTime().UnixNano(), Records: records, Session: usageHash(p.session), Parent: p.parent, Started: p.started, Cutoff: start, RetentionFrom: retention}
		next.ReplayScanned = source == toolid.Codex
		next.Background = p.background
		next.Copies = source == toolid.ClaudeCodeSource
		if transcript != "" {
			next.Transcript = fileKey(transcript)
		}
		// Re-reading a pending file changes nothing until the clock passes its response; an
		// identical entry is not a change, so the ledger is not rewritten meanwhile.
		if len(records) == 0 {
			next.Session, next.Parent, next.Started = "", "", time.Time{} // as the retention below keeps it
		}
		if !exists || !sameUsageFile(old, next) {
			changed = true
		}
		originals = old.leavingOriginals(originals, source, epoch, expired)
		l.Files[key] = next
		// The retention below keeps no entry for a file this old, so an all-archived scan is
		// remembered outside the ledger instead (1146 A3): the next observation skips the parse
		// and the ledger stops being rewritten every scheduled pass.
		if len(records) == 0 && !pending && day(fi.ModTime()) < windowFrom(now, 35) {
			accountingScanRemember(fingerprint)
		}
	}
	// Only this source's grant authorizes changes to its saved history.
	// Forget handles explicit erasure, including stopped sources.
	a = consent.Capture()
	if !sameEpoch(epoch, currentEpoch(a, source)) {
		return errGrantWithdrawn
	}
	if l.dropRepeats(source, epoch, expired, originals) {
		changed = true
	}
	for key, f := range l.Files {
		if f.Source != source {
			continue
		}
		if !sameEpoch(f.Epoch, epoch) {
			delete(l.Files, key)
			changed = true
			continue
		}
		records := f.Records[:0]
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
		return failed
	}
	if err := os.MkdirAll(filepath.Dir(accountingPath(cache)), 0700); err != nil {
		return err
	}
	if err := keepSubagentDays(cache, leaving, now); err != nil {
		return err
	}
	return errors.Join(failed, saveAccounting(cache, l))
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
	RequestKey    string `json:"-"` // hashed explicit identity only
	Source, Model string
	GrantEpoch    *GrantEpoch
	sidechain     bool // a side conversation's: no timing row holds it
	// untimed: no timing row of the session's log holds it: a subagent's response, also one read from
	// the main session's records.
	untimed bool
	// agent: read from a subagent's own log. It is filed under the session that started the subagent and
	// counts for that session's account, but not in the session's own figures.
	agent   bool
	account string // agent: the subscription signed in to when it was first read live
	Response
}

// covered: the response counts for its session's account ref, whose evidence reaches end.
func (r SessionResponse) covered(end, now time.Time, ref string) bool {
	return !r.At.After(end) || r.agent && r.account != "" && r.account == ref && !r.At.After(now)
}

func accountingRowsBySession(cache string) ([]PerfRow, map[string]bool, map[string][]SessionResponse) {
	l, ok := loadAccounting(cache)
	if !ok {
		return nil, nil, nil
	}
	counted, sources := countedResponses(l, LoadCleared(cache))
	bySession := map[string][]SessionResponse{}
	for _, v := range counted {
		request := v.Compacted
		if v.Response || v.Identified || v.source == toolid.ClaudeCodeSource && v.Replay != "" && !v.Requestless {
			request = v.Key
		}
		log := v.file
		if v.transcript != "" {
			log = v.transcript
		}
		bySession[log] = append(bySession[log], SessionResponse{RequestKey: request, Source: v.source, Model: v.Model, GrantEpoch: v.epoch, sidechain: v.Sidechain || v.transcript != "",
			untimed: v.source == toolid.ClaudeCodeSource && !v.timed, agent: v.transcript != "", account: v.Account,
			Response: Response{At: v.At, Tier: responseTier(v.Tier), Buckets: v.usageBuckets}})
	}
	rows := map[string]*PerfRow{}
	for _, v := range counted {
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

// countedResponses gives every response of the ledger once, and the sources that have a log in it.
func countedResponses(l accountingLedger, clear Cleared) ([]countedRecord, map[string]bool) {
	seen := map[string]countedRecord{}
	var claude []countedRecord
	owners := map[string]string{} // the first thread that claims a response as its own
	sources := map[string]bool{}
	keys := make([]string, 0, len(l.Files))
	for key := range l.Files {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	reviews := reviewResponses(l, clear.floor(toolid.Codex))
	for _, key := range keys {
		f := l.Files[key]
		sources[f.Source] = true
		for _, r := range withoutForkReplay(f, l) {
			if r.At.Before(clear.floor(f.Source)) || r.ReviewHead && reviews.replayed(f, r) {
				continue
			}
			record := countedRecord{usageRecord: r, source: f.Source, epoch: f.Epoch, file: key, session: f.Session, transcript: f.Transcript}
			if f.Source == toolid.ClaudeCodeSource {
				claude = append(claude, record)
				continue
			}
			id := usageHash(f.Source, "\x00", f.Epoch, "\x00", r.Key)
			// A fork that carries its parent's header shares the parent's keys. Two threads that
			// each own an equal response made two responses; an unclaimed copy joins the first.
			if r.Own && !r.Response {
				if owner, claimed := owners[id]; !claimed {
					owners[id] = f.Session
				} else if owner != f.Session {
					id = usageHash(id, "\x00", f.Session)
				}
			}
			old, exists := seen[id]
			better := !exists || r.Sum() > old.Sum() || r.Sum() == old.Sum() && old.Imported && !r.Imported
			if exists && old.session != f.Session && old.Own != r.Own {
				better = r.Own // credit the thread that recorded it, not a copy
			}
			if better {
				seen[id] = record
			}
		}
	}
	counted := claudeResponsesOnce(claude)
	for _, v := range seen {
		counted = append(counted, v)
	}
	return counted, sources
}
func accountingOverlay(cache string, l PerfLedger) PerfLedger {
	l.UsageRows, _, l.UsageSessions = accountingRowsBySession(cache)
	l.usageScans = scannedUsage(cache, l.Sessions)
	return l
}

// usageScans says what the response accounting has read, so usage views replace timing usage only there.
type usageScans struct {
	codex    map[string]codexRollout
	live     map[string]string          // log key -> source: logs the live observer read for usage
	imported map[string]bool            // sources whose import read usage; it replaced their timing rows in the same run
	ended    map[string]map[string]bool // log key -> older sessions it carries to their end (endedIn)
}

type codexRollout struct {
	thread     string
	epoch      *GrantEpoch
	background bool
}

func scannedUsage(cache string, sessions []PerfSession) *usageScans {
	l, ok := loadAccounting(cache)
	if !ok {
		return nil
	}
	s := &usageScans{live: map[string]string{}, imported: map[string]bool{}, ended: endedIn(l, sessions)}
	missingThread := usageHash("")
	for key, f := range l.Files {
		if f.Source == toolid.Codex {
			if s.codex == nil {
				s.codex = map[string]codexRollout{}
			}
			thread := f.Session
			if thread == missingThread {
				thread = "" // a missing header ID cannot link two rollouts
			}
			s.codex[key] = codexRollout{thread, f.Epoch, f.Background}
		}
		// An import reads a log only up to the live ledger's start, so its records say nothing about
		// the log's live turns; records without a live scan are taken for imported, as elsewhere. A
		// log without a record has no usage that could repeat its turns.
		live := false
		for _, r := range f.Records {
			if r.Imported || !f.LiveObserved {
				s.imported[f.Source] = true
			} else {
				live = true
			}
		}
		if live {
			s.live[key] = f.Source
		}
	}
	return s
}

// scanned: the session's log was read for usage, so its timing usage repeats counted responses.
func (l *PerfLedger) scanned(s *PerfSession) bool {
	if l.usageScans != nil {
		return l.usageScans.live[s.Key] == s.Source
	}
	for _, r := range l.UsageSessions[s.Key] {
		if r.Source == s.Source {
			return true
		}
	}
	return false
}

// accounted is used by usage views only. Configuration-level timing samples stay
// intact, and their eligible output/timing sums remain the sole basis of t/s.
//
// Accounting replaces a timing row's usage only where it read the same logs. The sessions tell a
// live row's logs apart: usage of a log never read for accounting stays, usage of a read one is
// dropped, and so is the part of an unread log that a read one copied (accounting_legacy.go). Live
// usage no session explains (a pruned session) stays only on days without any accounted response;
// elsewhere it may be a repeat.
func (v PerfView) accounted() PerfView {
	sources, days := map[string]bool{}, map[[2]string]bool{}
	for _, r := range v.Ledger.UsageRows {
		sources[r.Source] = true
		days[[2]string{r.Source, r.Day}] = true
	}
	if len(sources) == 0 {
		return v
	}
	read, unread := map[bindingDayKey]PerfRow{}, map[bindingDayKey]PerfRow{}
	stays := v.unreadDays()
	for i := range v.Ledger.Sessions {
		s := &v.Ledger.Sessions[i]
		if !sources[s.Source] {
			continue
		}
		left, legacy := stays[i]
		for n, d := range s.Days {
			key := bindingDayKey{source: s.Source, day: d.Day, model: d.Model, effortStatus: d.EffortStatus, effort: d.Effort, speed: d.Speed, epoch: bindingDayEpoch(s.GrantEpoch)}
			day := d.usage()
			if legacy && left != nil && left[n].ObservedRequests > 0 {
				kept, sum := left[n].usage(), unread[key]
				sum.addUsage(kept)
				unread[key] = sum
				day.TokenKinds = bindingDayRemainingKinds(day.TokenKinds, kept.TokenKinds)
				day.ObservedRequests -= kept.ObservedRequests
				day.ObservedOutputTokens -= kept.ObservedOutputTokens
			}
			sum := read[key]
			sum.addUsage(day)
			read[key] = sum
		}
	}
	rows := append([]PerfRow(nil), v.Ledger.Rows...)
	first := map[bindingDayKey]int{} // several parsers can have rows of one configuration: the first takes their usage
	for i := range rows {
		r := &rows[i]
		if !sources[r.Source] {
			continue
		}
		if r.Origin == OriginImport {
			continue
		}
		key := r.bindingDayKey()
		if j, ok := first[key]; ok {
			sum := rows[j]
			sum.addUsage(*r)
			rows[j].setUsage(sum)
			r.setUsage(PerfRow{})
			continue
		}
		first[key] = i
	}
	v.dropReadImports(rows, sources)
	for key, i := range first {
		r, legacy := &rows[i], unread[key]
		if legacy.ObservedRequests >= r.ObservedRequests {
			continue // no read log contributed
		}
		if !days[[2]string{r.Source, r.Day}] {
			repeated := read[key]
			if repeated.ObservedRequests == 0 {
				continue
			}
			legacy = PerfRow{}
			if r.ObservedRequests > repeated.ObservedRequests {
				legacy.TokenKinds = bindingDayRemainingKinds(r.TokenKinds, repeated.TokenKinds)
				legacy.ObservedRequests = r.ObservedRequests - repeated.ObservedRequests
				legacy.ObservedOutputTokens = max(0, r.ObservedOutputTokens-repeated.ObservedOutputTokens)
			}
		}
		r.setUsage(legacy)
	}
	for i := range rows {
		// Timing rows record the parts only; without their total a kept row would hide the counted one.
		r := &rows[i]
		if !sources[r.Source] || r.ObservedRequests == 0 {
			continue
		}
		if total, ok := (SessionDay{Kinds: &r.TokenKinds, ObservedOutputTokens: r.ObservedOutputTokens}).CompleteTotal(); ok {
			r.TotalTokens = &total
		}
	}
	v.Ledger.Rows = append(rows, v.Ledger.UsageRows...)
	return v
}

// addUsage adds b's observed usage; a token kind either side does not know stays unknown.
func (r *PerfRow) addUsage(b PerfRow) {
	if b.ObservedRequests == 0 {
		return
	}
	r.TokenKinds.add(b.TokenKinds, r.ObservedRequests == 0)
	r.ObservedRequests += b.ObservedRequests
	r.ObservedOutputTokens = sat(r.ObservedOutputTokens, b.ObservedOutputTokens)
}

func (d SessionDay) usage() PerfRow {
	r := PerfRow{ObservedRequests: d.ObservedRequests, ObservedOutputTokens: d.ObservedOutputTokens}
	if d.Kinds != nil {
		r.TokenKinds = *d.Kinds
	}
	return r
}

// setUsage replaces the row's observed usage and leaves its timing samples.
func (r *PerfRow) setUsage(b PerfRow) {
	r.TokenKinds, r.ObservedRequests, r.ObservedOutputTokens = b.TokenKinds, b.ObservedRequests, b.ObservedOutputTokens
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
	header                       string                    // Codex: the latest session_meta id; a fork can carry its parent's after its own
	owned                        bool                      // Codex: a marker naming this thread was read; what follows is no replay
	marked                       bool                      // Codex: any thread marker was read
	name                         string                    // Codex: the log's file name; it tells a rotated rollout
	lines                        int                       // the lines read so far: only a header on the first one names a fork's parent
	headed                       bool                      // Codex: a header was read
	paired                       map[string]pairedResponse // Codex: the ordinary records that response records were paired with
	spawned                      bool                      // Codex: the header names the thread that spawned this subagent
	background                   bool                      // Codex: the header identifies a background thread
	foreign                      int                       // Codex: 1 + the records read before the first marker naming another thread; 0 none
	tier                         string                    // Codex: the latest thread_settings_applied service tier
	reviewStartBlocked           bool
	reviewStart                  [6]int64
	reviewStartKey               string
	previous                     map[string]int64
	records                      []usageRecord
	occurrences                  map[string]int
	diagnostic                   *usageDiagnostic
}

type pairedResponse struct {
	record int
	at     time.Time // the response record's
}

// The doctor needs decoder failures and recorded session identity, while the
// background accounting reader continues to tolerate unrelated log records.
type usageDiagnostic struct {
	invalid        bool
	claudeSessions []string
}

func newAccountingParser(source, file string) *accountingParser {
	return &accountingParser{source: source, file: file, model: "unknown", occurrences: map[string]int{}, pending: map[string]usageRecord{}, pendingTotals: map[string]usageBuckets{}, compacted: map[string]bool{}, emitted: map[string]bool{}, paired: map[string]pairedResponse{}}
}

// newAccountingLogParser is newAccountingParser for the log at path.
func newAccountingLogParser(source, path string) *accountingParser {
	p := newAccountingParser(source, fileKey(path))
	p.name = filepath.Base(path)
	return p
}

// rotatedRollout: a rollout continued in a further file is named by its thread and by the new file's
// own id. It goes on where the earlier file ended and replays nothing.
var rotatedRollout = regexp.MustCompile(`^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(` + rolloutID + `)_(` + rolloutID + `)\.jsonl(?:\.zst)?$`)

const rolloutID = `[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}`

func isRotatedRollout(name, thread string) bool {
	m := rotatedRollout.FindStringSubmatch(name)
	return m != nil && m[1] == thread && m[2] != thread
}

// claudeForkCopy: an Agent SDK forkSession transcript repeats the parent's entries and marks each
// with the parent's session id (ccusage 0720eaef). A marker of any other shape says nothing, and
// neither does a record without a session id of its own: usage is dropped only on positive evidence.
func claudeForkCopy(forkedFrom json.RawMessage, session string) bool {
	var from struct {
		SessionID string `json:"sessionId"`
	}
	return session != "" && json.Unmarshal(forkedFrom, &from) == nil && from.SessionID != "" && from.SessionID != session
}
func (p *accountingParser) finish() ([]turn, int64) { return nil, -1 }
func (p *accountingParser) line(off, end int64, b []byte) {
	p.lines++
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
			ThreadSettings       *CodexThreadSettings `json:"thread_settings"`
			ThreadID             string               `json:"thread_id"`
			ForkedFrom           string               `json:"forked_from_id"`
			HistoryBase          json.RawMessage      `json:"history_base"`
			Source               json.RawMessage      `json:"source"`
			Type                 string               `json:"type"`
			ID                   string               `json:"id"`
			Model                string               `json:"model"`
			CompactionResponseID string               `json:"compaction_response_id"`
			ThreadUsage          map[string]int64     `json:"thread_token_usage"`
			ResponseID           string               `json:"response_id"`
			RateLimits           struct {
				ID   string `json:"limit_id"`
				Name string `json:"limit_name"`
			} `json:"rate_limits"`
			Usage map[string]int64 `json:"usage"`
			Info  *struct {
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
	if p.source == toolid.Codex && p.parent != "" && len(p.records) == 0 && !p.reviewStartBlocked {
		p.reviewStartBlocked = reviewBoundary(b)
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
			} else if pair, ok := p.paired[id]; ok {
				p.records[pair.record].Compacted = usageHash("response:", id)
				p.records[pair.record].CompactedAt = pair.at.UnixNano()
			}
		}
		return
	}
	if p.source == "claude-code" {
		responseID := p.claudeResponses.request(b)
		owner := e.SessionID // the fork marker's line, before a nested progress record replaces it
		progress := false
		if nested := e.Data.Message; e.Type == "progress" && nested != nil && len(nested.Message.Usage) > 0 {
			e.Type, e.Timestamp, e.Message = "assistant", nested.Timestamp, nested.Message
			e.RequestID, progress = nested.RequestID, true
			// The flag lives on the nested assistant record (ccusage 45ab8193 record.rs:187).
			e.Sidechain = nested.Sidechain
			if nested.SessionID != "" {
				e.SessionID = nested.SessionID
			}
		}
		if e.Type == "" && e.Message.ID != "" && e.Message.Model != "" {
			e.Type = "assistant" // ccusage counts a response's usage without a record type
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
		replay, message := "", ""
		if e.Message.ID != "" {
			message = usageHash("message:", e.Message.ID)[:16]
			replay = usageHash(session, "\x00", e.Message.ID)
		}
		p.records = append(p.records, usageRecord{Key: key, At: e.Timestamp, Model: e.Message.Model, usageBuckets: buckets, Sidechain: e.Sidechain, Replay: replay, Requestless: e.RequestID == "", Message: message, Progress: progress, Tier: storedTier(claudeTier(u.Speed))})
		if p.diagnostic != nil {
			p.diagnostic.claudeSessions = append(p.diagnostic.claudeSessions, session)
		}
		return
	}
	if e.Type == "session_meta" {
		// The first header is the rollout's own. A header copied from the parent names neither
		// this thread, its parent nor its start; it only stays in the response keys.
		p.header = e.Payload.ID
		if p.headed {
			return
		}
		p.headed = true
		p.session = e.Payload.ID
		p.started = e.Timestamp
		parent := e.Payload.ForkedFrom
		var source struct {
			Subagent json.RawMessage `json:"subagent"`
			Internal json.RawMessage `json:"internal"`
		}
		var origin string
		_ = json.Unmarshal(e.Payload.Source, &origin)
		_ = json.Unmarshal(e.Payload.Source, &source)
		p.background = origin == "subagent" || origin == "internal" || source.Subagent != nil || source.Internal != nil
		var subagent struct {
			ThreadSpawn struct {
				Parent string `json:"parent_thread_id"`
			} `json:"thread_spawn"`
		}
		if json.Unmarshal(source.Subagent, &subagent) == nil {
			p.spawned = subagent.ThreadSpawn.Parent != ""
			if parent == "" {
				parent = subagent.ThreadSpawn.Parent
			}
		}
		// A fork that refers to its history by a history_base object, and a rotated rollout, hold no
		// copy of the parent's usage: they are read as logs without a parent. So is a log whose header
		// is not its first line.
		if p.lines > 1 || bytes.HasPrefix(e.Payload.HistoryBase, []byte("{")) || isRotatedRollout(p.name, p.session) {
			parent = ""
		}
		if parent != "" {
			p.parent = usageHash(parent)
		}
		return
	}
	settings := e.Type == "event_msg" && e.Payload.Type == "thread_settings_applied"
	responseUsage := e.Type == "token_usage_record" || e.Type == "event_msg" && e.Payload.Type == "token_usage_record"
	if settings || e.Type == "token_usage_record" {
		p.observeThread(e.Payload.ThreadID, settings)
	}
	if settings {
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
	review := autoReview(model) && p.parent != "" && p.session != "" && p.header == p.session
	if autoReview(model) {
		model = "" // the tokens stay in the Codex total; the reviewer id is not a model
	}
	session := p.header
	if session == "" {
		session = p.file
	}
	own := p.owned && (e.Payload.ThreadID == "" || e.Payload.ThreadID == p.session) ||
		p.parent == "" && p.session != "" && p.header == p.session
	key := usageHash(session, "\x00", e.Timestamp, "\x00", model, "\x00", buckets)
	occurrence := p.occurrences[key]
	p.occurrences[key]++
	key = usageHash(key, ":", occurrence)
	if e.Payload.ResponseID != "" {
		key = usageHash("response:", e.Payload.ResponseID)
	}
	record := usageRecord{Key: key, At: e.Timestamp, Model: model, usageBuckets: buckets, Response: e.Type == "token_usage_record" || e.Payload.Type == "token_usage_record", Own: own, Prior: p.parent != "" && p.marked && !p.owned, Tier: storedTier(p.tier)}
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
		identified := e.Payload.ResponseID != ""
		record.Identified = identified
		if pending, ok := p.pending[p.latest]; ok {
			matches := pending.usageBuckets == buckets
			if totals, ok := p.pendingTotals[p.latest]; ok && e.Payload.Info != nil && e.Payload.Info.Total != nil {
				matches = matches || totals == codexBuckets(e.Payload.Info.Total)
			}
			if matches {
				identified = identified || pending.Own && pending.Model == "" && pending.usageBuckets == buckets
				delete(p.pending, p.latest)
				p.emitted[p.latest] = true
				p.paired[p.latest] = pairedResponse{record: len(p.records), at: pending.At}
			}
		}
		if len(p.records) == 1 && p.reviewStartKey != "" {
			// A second event must confirm the opening snapshot, even on an append.
			p.records[0].Review, p.records[0].ReviewHead = "", false
		}
		limits := e.Payload.RateLimits
		if countUsage && !identified && !review && !strings.EqualFold(limits.ID, "base_model_inference") &&
			!strings.EqualFold(limits.Name, "gpt-reserve") && !strings.EqualFold(filepath.Base(model), "gpt-reserve") {
			record.Cumulative = replayTotals(e.Payload.Info.Total, e.Payload.Info.Last)
		}
		if review && countUsage && len(e.Payload.Info.Total) > 0 && len(e.Payload.Info.Last) > 0 {
			p.reviewNotice(&record, e.Payload.Info.Total, e.Payload.Info.Last, identified)
		}
		p.records = append(p.records, record)
	}
}

func replayTotals(total, last map[string]int64) [4]int64 {
	if len(total) == 0 || len(last) == 0 {
		return [4]int64{}
	}
	var counters [4]int64
	for i, key := range []string{"input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens"} {
		if last[key] < 0 || total[key] < last[key] {
			return [4]int64{}
		}
		counters[i] = total[key]
	}
	if last["cached_input_tokens"] > last["input_tokens"] || last["reasoning_output_tokens"] > last["output_tokens"] {
		return [4]int64{}
	}
	return counters
}

// observeThread reads a marker naming the thread that wrote it. A fork's own marker ends the
// replay: every earlier record precedes it, and those after another thread's marker are copies.
// A typed usage record without a thread is a spawned subagent's own; it ends the replay too, but
// says nothing about the records before it.
func (p *accountingParser) observeThread(thread string, settings bool) {
	blank := strings.TrimSpace(thread) == ""
	unnamed := blank && !settings && p.spawned
	if p.owned || !unnamed && (blank || p.session == "") {
		return
	}
	p.owned = unnamed || thread == p.session
	if p.parent != "" {
		if !p.marked {
			for i := range p.records {
				p.records[i].Prior = true
			}
		}
		if p.owned && !unnamed && p.foreign > 0 {
			for i := p.foreign - 1; i < len(p.records); i++ {
				p.records[i].Copied = true
			}
		} else if !p.owned && p.foreign == 0 {
			p.foreign = len(p.records) + 1
		}
	}
	p.marked = true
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
	if tool == sourceTool(toolid.ClaudeCodeSource) {
		if err := removeOpenSubagents(cache); err != nil {
			return err
		}
	}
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

// Tokei 505b5e7, usage.30s.py: _codex_initial_notification. A request or
// output before the first count rules out an inherited opening notification.
func reviewBoundary(line []byte) bool {
	header := cxHeader.FindSubmatch(line[:min(len(line), 512)])
	if header == nil {
		return false
	}
	switch string(header[3]) {
	case "user_message", "function_call_output", "custom_tool_call_output", "task_started":
		return true
	case "item_completed":
		return bytes.Contains(line, []byte(`"type":"AgentMessage"`)) || bytes.Contains(line, []byte(`"type":"Reasoning"`))
	}
	return false
}

// Tokei 505b5e7, usage.30s.py: _codex_review_head. A notification alone
// can be an independent request. A second identified response must extend
// the opening counters by exactly its own usage.
func (p *accountingParser) reviewNotice(r *usageRecord, total, last map[string]int64, identified bool) {
	cumulative, delta := codexCumulative(total), codexCumulative(last)
	// The reported total_tokens is derived. Compare the individual counters.
	if len(p.records) == 1 && p.reviewStartKey != "" {
		extends := identified
		for i := range cumulative[:5] {
			extends = extends && cumulative[i]-delta[i] == p.reviewStart[i]
		}
		if extends {
			p.records[0].Review, p.records[0].ReviewHead = p.reviewStartKey, true
		}
	}
	if identified {
		r.Review = usageHash(cumulative[:5], "/", delta[:5])
	} else if len(p.records) == 0 && !p.reviewStartBlocked {
		p.reviewStart = cumulative
		p.reviewStartKey = usageHash(cumulative[:5], "/", delta[:5])
		if !slices.Equal(cumulative[:5], delta[:5]) {
			r.Review, r.ReviewHead = p.reviewStartKey, true
		}
	}
}

// Tokei 505b5e7, usage.30s.py: _codex_review_replays.
// A review can open with a sibling's last notification. Keep the evidence on the
// original records so that a later import or removal can change the match.
type reviewSnapshot struct {
	parent, counters string
	epoch            GrantEpoch
}

type reviewIndex map[reviewSnapshot]map[string]time.Time

func reviewResponses(l accountingLedger, floor time.Time) reviewIndex {
	index := reviewIndex{}
	for _, f := range l.Files {
		if f.Source != toolid.Codex || f.Parent == "" || f.Parent == f.Session {
			continue
		}
		for _, r := range f.Records {
			if r.Review == "" || r.ReviewHead || r.Copied || r.At.Before(floor) {
				continue
			}
			key := reviewSnapshot{f.Parent, r.Review, bindingDayEpoch(f.Epoch)}
			if index[key] == nil {
				index[key] = map[string]time.Time{}
			}
			if at, ok := index[key][f.Session]; !ok || r.At.Before(at) {
				index[key][f.Session] = r.At
			}
		}
	}
	return index
}

func (index reviewIndex) replayed(f usageFile, r usageRecord) bool {
	key := reviewSnapshot{f.Parent, r.Review, bindingDayEpoch(f.Epoch)}
	for session, at := range index[key] {
		if session != f.Session && at.Before(r.At) {
			return true
		}
	}
	return false
}

// Forks replay the parent's usage: from its first record, or from a later one when the
// parent's earlier history was compacted away. Usage no parent usage matches is the fork's own,
// however close to the fork instant it was written (ccusage 9ac3e355).
func withoutForkReplay(f usageFile, l accountingLedger) []usageRecord {
	if f.Source != "codex" || f.Parent == "" || f.Parent == f.Session {
		return f.Records
	}
	replayed, responses := 0, map[string]bool(nil)
	if f.Ownership == ownershipRead {
		f.Records = inLogOrder(f.Records)
		replayed, responses = matchedReplay(f, l)
	} else {
		replayed = unprovenReplay(f, l)
	}
	own := make([]usageRecord, 0, len(f.Records))
	for _, r := range f.Records {
		if r.Response {
			if !responses[r.Key] { // else the parent's compaction response
				own = append(own, r)
			}
			continue
		}
		if replayed > 0 {
			replayed--
			continue
		}
		if !r.Copied { // the markers alone prove a copy, whatever its time or counters
			own = append(own, r)
		}
	}
	return own
}

// inLogOrder returns the records of a log that was both observed live and imported as one read of it
// gives them. Such a log stores the two reads one after the other, so a response both found is there
// twice, and an earlier day can follow a later one. The live copy stands for both. The records of
// one instant keep their order: a read holds all of them, or the first ones when the log has grown.
func inLogOrder(records []usageRecord) []usageRecord {
	live := map[string]usageRecord{}
	for _, r := range records {
		if !r.Imported {
			live[r.Key] = r
		}
	}
	if len(live) == 0 || !slices.ContainsFunc(records, func(r usageRecord) bool { return r.Imported }) {
		return records // one kind of read: as it is stored
	}
	one, seen := make([]usageRecord, 0, len(records)), map[string]bool{}
	for _, r := range records {
		if seen[r.Key] {
			continue
		}
		seen[r.Key] = true
		if observed, ok := live[r.Key]; ok {
			r = observed
		}
		one = append(one, r)
	}
	slices.SortStableFunc(one, func(a, b usageRecord) int { return a.At.Compare(b.At) })
	return one
}

// matchedReplay counts the fork's leading ordinary records that repeat its parent's usage, and
// returns the parent's compaction responses up to the fork by key.
func matchedReplay(f usageFile, l accountingLedger) (replayed int, responses map[string]bool) {
	// Replay ends at the first record the fork is known to own; without one the whole log may match,
	// whatever its times. Compaction responses neither match nor end the replay; their response ID
	// identifies them.
	var leading []usageBuckets
	for _, r := range f.Records {
		if r.Own {
			break
		}
		if !r.Response {
			leading = append(leading, r.usageBuckets)
		}
	}
	// back[i]: the longest proper prefix of leading that also ends at i (Knuth-Morris-Pratt), so
	// the parent's end is matched in one pass.
	back := make([]int, len(leading))
	for i, n := 1, 0; i < len(leading); i++ {
		for n > 0 && leading[i] != leading[n] {
			n = back[n-1]
		}
		if leading[i] == leading[n] {
			n++
		}
		back[i] = n
	}
	replayed, responses = 0, map[string]bool{}
	var parent []usageRecord
	parents, children := 0, 0
	for _, candidate := range l.Files {
		if candidate.Source != f.Source {
			continue
		}
		if candidate.Session == f.Session {
			children++
		}
		if candidate.Session != f.Parent {
			continue
		}
		parents++
		parent = inLogOrder(candidate.Records)
		// prefix: how far the replay follows the parent from its first record. tail: how much of
		// the replay the parent's usage ends with. Both see the parent's usage before its first
		// record later than the fork; a fork without a time sees all of it.
		prefix, tail, compared, cut := 0, 0, 0, false
		for _, r := range parent {
			later := !f.Started.IsZero() && r.At.After(f.Started)
			if r.Response {
				if !later {
					responses[r.Key] = true
				}
				continue
			}
			if r.Compacted != "" && (f.Started.IsZero() || !time.Unix(0, r.CompactedAt).After(f.Started)) {
				responses[r.Compacted] = true
			}
			cut = cut || later
			if cut || len(leading) == 0 {
				continue
			}
			if compared == prefix && prefix < len(leading) && leading[prefix] == r.usageBuckets {
				prefix++
			}
			compared++
			for tail > 0 && (tail == len(leading) || leading[tail] != r.usageBuckets) {
				tail = back[tail-1]
			}
			if leading[tail] == r.usageBuckets {
				tail++
			}
		}
		replayed = max(replayed, prefix, tail)
	}
	if replayed == 0 && parents == 1 && children == 1 && len(f.Records) > 0 && f.Records[0].Cumulative != [4]int64{} {
		replayed = shortForkHead(f.Records, parent)
	}
	return replayed, responses
}

// Tokei dc2251e, usage.30s.py: _codex_fork_replays. Only a short burst with
// unique, consecutive positions in the earlier parent can prove a middle copy.
func shortForkHead(child, parent []usageRecord) int {
	for _, r := range child {
		if r.Own || r.Prior || r.Copied || r.Response || r.ReviewHead {
			return 0
		}
	}
	first := child[0].At
	head := 0
	for _, r := range child[:min(5, len(child))] {
		elapsed := r.At.Sub(first)
		if r.Cumulative == [4]int64{} || r.Cumulative[0] <= r.Input+r.CacheRead+r.CacheWrite ||
			elapsed < 0 || elapsed >= time.Second || day(r.At) != day(first) {
			break
		}
		head++
	}
	if head == 0 || head > 4 {
		return 0
	}
	// One pass over the parent, tracking only the candidate keys.
	var positions [4]int
	for i, r := range parent {
		for j, candidate := range child[:head] {
			if r.Cumulative != candidate.Cumulative || r.usageBuckets != candidate.usageBuckets {
				continue
			}
			if positions[j] != 0 || !r.At.Before(candidate.At) {
				positions[j] = -1
			} else {
				positions[j] = i + 1
			}
		}
	}
	n := 0
	for n < head && positions[n] > 0 && (n == 0 || positions[n] == positions[n-1]+1) {
		n++
	}
	if n > 0 && n < len(child) {
		next := child[n]
		delta := [4]int64{next.Input + next.CacheRead + next.CacheWrite, next.CacheRead, next.Output + next.Reasoning, next.Reasoning}
		for i, total := range next.Cumulative {
			if total-delta[i] != child[n-1].Cumulative[i] {
				return 0
			}
		}
	}
	return n
}

// unprovenReplay is the rule for a log whose thread ownership was not read yet: replay is the
// parent's prefix only. The wider matchedReplay would take a response the fork owns, and that was
// counted, for a copy.
func unprovenReplay(f usageFile, l accountingLedger) int {
	var parent []usageRecord
	first := ""
	for key, candidate := range l.Files { // of several parent logs, always the one with the first key
		if candidate.Source == f.Source && candidate.Session == f.Parent && (first == "" || key < first) {
			first, parent = key, candidate.Records
		}
	}
	n := 0
	for n < len(f.Records) && n < len(parent) && !f.Records[n].Response && !f.Records[n].Own && f.Records[n].usageBuckets == parent[n].usageBuckets {
		n++
	}
	return n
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

func removeImportedAccountingLocked(cache string) error {
	if err := removeOpenSubagents(cache); err != nil {
		return err
	}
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

// claudeIterationSplit is an iteration's split. A counter that is present but null or negative
// leaves the iteration without a split (ccusage 0720eaef iterations.rs), it is not a zero.
func claudeIterationSplit(raw json.RawMessage) claudeSplit {
	var s map[string]json.RawMessage
	if json.Unmarshal(raw, &s) != nil {
		return claudeSplit{}
	}
	for _, key := range []string{"ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"} {
		if n, present := s[key]; present && (string(n) == "null" || n[0] == '-') {
			return claudeSplit{}
		}
	}
	return claudeWriteSplit(raw)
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
			s := claudeIterationSplit(item.Split)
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
		if claudeIterationSplit(item.Split).n > 0 {
			return true
		}
	}
	return false
}

// A partial import replaces only its own intervals. Live observations are an
// independent contribution and must survive both imports and import removal.
func mergeImportedUsage(old, incoming usageFile, ranges []span) usageFile {
	// The import just parsed the log, so its records carry their thread ownership.
	var owned map[string]usageRecord
	if incoming.Source == toolid.Codex {
		incoming.Ownership, owned = ownershipRead, readOwnership(incoming.Records)
		incoming.Markers = true
		incoming.ReviewScanned = incoming.Parent != ""
	}
	if old.Source != incoming.Source || !sameEpoch(old.Epoch, incoming.Epoch) {
		return incoming
	}
	incoming.LiveObserved = old.LiveObserved
	if old.LiveObserved {
		incoming.Background = old.Background
		incoming.Size, incoming.Modified = old.Size, old.Modified
		// The live records kept below are as tier-aware as the live scan that wrote them; an import
		// must not mark an older scan's records as tiered, or the next observation skips the rescan.
		incoming.Tiered = old.Tiered
		incoming.Pending = old.Pending
		incoming.ReviewScanned = old.ReviewScanned
		incoming.ReplayScanned = old.ReplayScanned
		incoming.Copies, incoming.Transcript = old.Copies, old.Transcript
		incoming.Markers = old.Markers // as Tiered: the next observation still reads an older scan again
	}
	for _, r := range old.Records {
		// Pre-release caches without live-scan provenance cannot prove live ownership.
		if !old.LiveObserved {
			r.Imported = true
		}
		if !r.Imported || !inRange(ranges, r.At) {
			if incoming.Source == toolid.Codex && !keepOwnership(&r, owned, old.Ownership) {
				incoming.Ownership = ownershipPartial
			}
			incoming.Records = append(incoming.Records, r)
		}
	}
	if incoming.Source == toolid.Codex && old.LiveObserved && old.Ownership == ownershipUnread {
		incoming.Ownership = ownershipUnread // the live observer still owes the log a full read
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
