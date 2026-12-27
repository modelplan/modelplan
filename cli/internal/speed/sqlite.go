package speed

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"time"

	_ "modernc.org/sqlite" // pure Go, read-only use

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Agents that keep their history in SQLite rather than in log files: ZCode (zcode.go) and
// OpenCode V2 (opencode.go). Each database is opened read-only (query_only, never created) and
// read incrementally: rows past the last rowid seen, plus the requests that were still running
// last time. Only finished requests count, each once (by a hash of its own id), and only those
// that started after the ledger did. A row that starts long before the newest one counted is a
// copy of history (OpenCode copies messages into a forked session) and is not counted again.
// Prompts and replies are never read into the ledger; a session title is read only while project labels are on (D470); the session id only becomes a
// hashed key, the working directory a project reference.

// DBCursor is how far one database was read.
type DBCursor struct {
	Sig     string           `json:"sig"`               // size and time of the database and its WAL
	RowID   int64            `json:"rowid"`             // the last row read
	Pending []int64          `json:"pending,omitempty"` // rows of requests still running then
	Mark    int64            `json:"mark"`              // newest counted request start, unix ms
	Seen    map[string]int64 `json:"seen,omitempty"`    // hashed ids counted near Mark → start ms
	Day     string           `json:"day"`               // local date of the last read
	Checked time.Time        `json:"checked"`
	More    bool             `json:"more,omitempty"` // the last read stopped at dbBatch rows
	// ZCodeEndpoints: the retained, already indexed cohort was checked once for recorded regional pricing.
	ZCodeEndpoints bool `json:"zcodeEndpoints,omitempty"`
	// ZCodeSessionEndpoints: the same check was also applied to the session days, which releases that set only
	// ZCodeEndpoints never did.
	ZCodeSessionEndpoints bool   `json:"zcodeSessionEndpoints,omitempty"`
	Anchor                string `json:"anchor,omitempty"` // hash of the row at RowID: the same database
	// After a reset, rows up to ResetRow that started no later than ResetMark (the newest request
	// counted before it) are never counted again, except the requests still running then.
	ResetRow     int64   `json:"resetRow,omitempty"`
	ResetMark    int64   `json:"resetMark,omitempty"`
	ResetPending []int64 `json:"resetPending,omitempty"`
	// When the reads passed over rows at a clear (the row at RowID is from before it), the
	// post-clear rows up to RowID are read apart, in row order. Unread: some are still unread, from
	// past row Below on, and the reads past RowID wait. Eligible: how many post-clear rows up to
	// RowID there were once all were read; a different count means the rows changed. Row numbers
	// and a count only: nothing identifies a row.
	Unread   bool  `json:"unread,omitempty"`
	Below    int64 `json:"below,omitempty"`
	Eligible int64 `json:"eligible,omitempty"`
	// File: once the tool's history was cleared, the identity of the database file (device, inode,
	// birth time where the system has it; see fileID). Another file at the path is a replacement:
	// the post-clear reads start over from the clear's watermark. It names the file, nothing in it.
	File string `json:"file,omitempty"`
	// OpenCode requests omitted in favor of Claude, keyed by the OpenCode request hash.
	// The start checks consent and distinguishes reused message identities.
	DeferredLinks     map[string]deferredLink `json:"deferredLinks,omitempty"`
	DeferredLinkEpoch *GrantEpoch             `json:"deferredLinkEpoch,omitempty"`
	DeferredLinkScan  *deferredLinkScan       `json:"deferredLinkScan,omitempty"`
	// OpenCodeLinksIndexed identifies a cursor whose scan tracked linked omissions from the start.
	OpenCodeLinksIndexed bool `json:"openCodeLinksIndexed,omitempty"`
}

type deferredLink struct {
	Start int64 `json:"start"`
}

// deferredLinkScan is the position of a recovery pass, independent of the
// normal ingest watermark. The signature at its start lets a later pass find
// requests moved behind this position while it was in progress.
type deferredLinkScan struct {
	Sig      string `json:"sig"`
	Before   int64  `json:"before"`
	After    int64  `json:"after"`
	Complete bool   `json:"complete,omitempty"`
}

const (
	dbLookback  = 6 * time.Hour // a request runs no longer; older rows past Mark are copies
	dbEvery     = 30 * time.Second
	maxPending  = 500
	maxSeenRows = 20000
	// dbBatch: rows read per run, so a first read of a long history never holds up a hook; the
	// rest follows on the next runs.
	dbBatch = 5000
)

// dbRow is one request as a database reports it.
type dbRow struct {
	rowid         int64
	key           string // the request's own id, or a fingerprint when it has none
	session       string
	model         string
	providerID    string // ZCode's recorded request provider
	priceProvider string // reviewed publication endpoint, when the request records it
	turnStart     int64  // ZCode turn start, when recorded separately from the request
	start, end    int64  // unix ms; end 0 while running
	out           int64
	TokenKinds
	cwd string
	np  nativeProject
	// timed: the database records the request's own timing (ZCode). durMs: its duration, ttftMs: the
	// wait for the first token, firstAt: when the first token came (unix ms); 0 when unrecorded.
	timed                  bool
	durMs, ttftMs, firstAt int64
	// linked: the request also sits in a Claude Code transcript (an OpenCode claude-agent row naming its session), which
	// counts it while the Claude history is admitted: this source then leaves it out, or takes it out when it was
	// counted before its link was written.
	linked bool
	// badTokens: an OpenCode row records a tokens value its decoder cannot read. unscanned: a token
	// count column of that row cannot be scanned as a number, so the ledger leaves the row out.
	badTokens, unscanned bool
}

// openRO opens an existing database for reading only.
func openRO(path string) (*sql.DB, error) {
	if fi, err := os.Stat(path); err != nil || !fi.Mode().IsRegular() {
		return nil, os.ErrNotExist
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_pragma=query_only(1)&_pragma=busy_timeout(1000)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// dbSig: the database and WAL sizes and times; unchanged means nothing new to read.
func dbSig(path string) string {
	s := ""
	for _, p := range []string{path, path + "-wal"} {
		if fi, err := os.Stat(p); err == nil {
			s += strconv.FormatInt(fi.Size(), 10) + "@" + strconv.FormatInt(fi.ModTime().UnixNano(), 10) + ";"
		}
	}
	return s
}

// anchorOf: the hashed identity of the row with this rowid, "" when there is none.
func anchorOf(db *sql.DB, query string, rowid int64) (string, error) {
	var id string
	switch err := db.QueryRow(query, rowid).Scan(&id); {
	case errors.Is(err, sql.ErrNoRows):
		return "", nil
	case err != nil:
		return "", err
	}
	return hashID("anchor:" + id), nil
}

// preClear: whether the row with this rowid counts as from before the tool's clear (cleared, unix
// ms; 0: none). It is the one test of that for a row by number, made with the same clause
// (postClear) as the count and read of post-clear rows below a skipped row: a row is post-clear
// only when that clause selects it, so a missing or non-numeric start (read as 0) is pre-clear,
// and so is a missing row.
func preClear(db *sql.DB, postClear string, rowid, cleared int64) (bool, error) {
	if cleared <= 0 {
		return false, nil
	}
	n, err := countPostClear(db, postClear+" AND rowid >= ?", rowid, cleared, rowid)
	return n == 0, err
}

// countPostClear: how many rows a postClear clause (with any extra condition) selects.
func countPostClear(db *sql.DB, clause string, args ...any) (int64, error) {
	var n int64
	err := db.QueryRow("SELECT COUNT(*) "+clause, args...).Scan(&n)
	return n, err
}

// rowIDs: the row numbers a query selects.
func rowIDs(db *sql.DB, query string, args ...any) ([]int64, error) {
	rows, err := db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// fileIDOf: a file identity from its device, inode and birth time (unix ns; 0: unknown).
func fileIDOf(dev, ino uint64, birth int64) string {
	return strconv.FormatUint(dev, 10) + ":" + strconv.FormatUint(ino, 10) + ":" + strconv.FormatInt(birth, 10)
}

func hashID(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:8])
}

// scanDB reads what is new in one database with read (rows past a rowid, plus listed rowids) and
// adds the finished requests to the ledger under source. anchor selects a stable identity of the
// row with the given rowid (its own id and start), so a replaced database is recognised.
// postClear is the FROM … WHERE clause of the requests at or below a row number (first parameter)
// that started at or after a time (second parameter, unix ms): see preClear and below.
func (l *PerfLedger) scanDB(path, source, parser, anchor, postClear string, now time.Time, read func(db *sql.DB, after int64, pending []int64) ([]dbRow, error), relink ...func(db *sql.DB, after int64) ([]dbRow, error)) bool {
	if l.Stores == nil {
		l.Stores = map[string]DBCursor{}
	}
	key := source + ":" + fileKey(path)
	c := l.Stores[key]
	sig := dbSig(path)
	// The file's identity is read before the signature gate and before the database is opened.
	// Another file at the path (another identity) is always read, even with the same sizes and
	// times: a replacement can keep both. A file swapped in after this is then a replacement next
	// time and read again, never taken for the file that was read.
	file := fileID(path)
	sameFile := c.File == "" || file == "" || file == c.File
	if sig == "" || now.Sub(c.Checked) < dbEvery {
		return false
	}
	var linkFloor time.Time
	var linkBefore int64
	var recoverLinks, prunedLinks bool
	if len(relink) != 0 && relink[0] != nil {
		var ready bool
		linkFloor, linkBefore, ready, prunedLinks = l.deferredLinkWindow(&c, source, now)
		scan := c.DeferredLinkScan
		recoverLinks = ready && (scan == nil || scan.Before != linkBefore || !scan.Complete || scan.Sig != sig || !sameFile)
	}
	if sig == c.Sig && sameFile && len(c.Pending) == 0 && !c.More && !recoverLinks {
		if prunedLinks {
			l.Stores[key] = c
		}
		return prunedLinks
	}
	db, err := openRO(path)
	if err != nil {
		return false
	}
	defer db.Close()
	var cleared int64
	if f := l.cleared.floor(source); !f.IsZero() {
		cleared = f.UnixMilli()
	}
	// atClear: the row at RowID is from before the tool's clear, so the reads went on past it and
	// the rows below it without reading them; the post-clear rows among those are read apart below.
	atClear := false
	_, had := l.Stores[key]
	// After a clear, another database file at the path (another identity: a replacement, whatever
	// its rows) starts the post-clear reads over, as a first read after the clear would: only Mark
	// and Seen (the post-clear requests counted, by their hashed ids) are kept, so those are not
	// counted again; the old file's row numbers, pending rows and lower progress mean nothing in
	// the new file. The same file changed in place (appends, WAL) keeps its cursor.
	if had && cleared > 0 && file != "" && c.File != "" && file != c.File {
		c, had = DBCursor{
			Mark: c.Mark, Seen: c.Seen,
			DeferredLinks: c.DeferredLinks, DeferredLinkEpoch: c.DeferredLinkEpoch,
		}, false
	}
	if !had && cleared > 0 {
		// Only the admitted scan can settle the gap between the cached cursor and the clear.
		// Find the last old row in this file, including after a replacement. The bounded
		// scan below it still selects every eligible row, even when timestamps run backwards.
		n := l.cleared.dbRows(source)
		if n > 0 {
			at, err := anchorOf(db, anchor, n)
			if err != nil {
				return false
			}
			pre, err := preClear(db, postClear, n, cleared)
			if err != nil {
				return false
			}
			if at == "" || !pre {
				n = 0
			}
		}
		query := `SELECT COALESCE(MAX(rowid), ?) FROM model_usage WHERE rowid > ? AND CAST(COALESCE(started_at, 0) AS INTEGER) < ?`
		if source == toolid.OpenCodeSource {
			query = `SELECT COALESCE(MAX(rowid), ?) FROM session_message WHERE rowid > ? AND CAST(COALESCE(json_extract(data, '$.time.created'), 0) AS INTEGER) < ?`
		}
		if err := db.QueryRow(query, n, n, cleared).Scan(&n); err != nil {
			return false
		}
		c.RowID, atClear = n, n > 0
	} else if c.RowID > 0 {
		// A database recreated (or emptied, or renumbered) at the same path numbers its rows from 1
		// again: past the old watermark its first rows would never be read. When the row at the
		// watermark is gone or is another request, start over. A cursor saved without an anchor
		// (by an earlier build) cannot be matched to this database and is read again once too.
		at, err := anchorOf(db, anchor, c.RowID)
		if err != nil {
			return false
		}
		// No anchor is kept for a row from before the tool's clear (see below). While that row is
		// still there and still from before the clear, the reads go on past it: going back to row
		// zero would only skip the same pre-clear rows again, and with a full batch of them would
		// never get past them.
		if c.Anchor == "" && at != "" {
			if atClear, err = preClear(db, postClear, c.RowID, cleared); err != nil {
				return false
			}
		}
		if !atClear && (at == "" || c.Anchor == "" || at != c.Anchor) {
			// Every request counted so far started no later than Mark, so the re-read counts only
			// rows that started after it (or were still running): nothing counts twice, however
			// many ids Seen has dropped. While post-clear rows below RowID were still unread, the
			// rows read reach only Below (the reads past RowID waited for them).
			upTo := c.RowID
			if c.Unread {
				upTo = c.Below
			}
			c.ResetRow, c.ResetMark = max(c.ResetRow, upTo), max(c.ResetMark, c.Mark)
			c.ResetPending = append(c.ResetPending, c.Pending...)
			if len(c.ResetPending) > maxPending {
				c.ResetPending = c.ResetPending[len(c.ResetPending)-maxPending:]
			}
			c.RowID, c.Pending, c.Unread, c.Below = 0, nil, false, 0
		}
	}
	// The row at a clear's watermark being from before the clear proves neither that the rows below
	// it are old nor that this is the database that was cleared: a replacement can number a
	// post-clear request lower. So, at such a row, the rows up to it are counted by the one
	// eligibility clause (postClear, the same test as preClear) and only those are read, never a
	// pre-clear one. They are read once, in row order, a batch per scan: Below is how far, and the
	// reads past RowID wait until all are read (More meanwhile), so the two reads never overlap.
	// Once all are read, Eligible keeps their count; a later scan that counts a different number
	// reads them again from the start, and requests already counted are known by Seen. A
	// replacement by another file is noticed by its identity (above), whatever the count; the count
	// covers the same file changed in place and systems without a file identity.
	var below []dbRow
	held := false
	if atClear {
		if !c.Unread {
			n, err := countPostClear(db, postClear, c.RowID, cleared)
			if err != nil {
				return false
			}
			if n != c.Eligible {
				c.Unread, c.Below = true, 0
			}
		}
		if c.Unread {
			ids, err := rowIDs(db, "SELECT rowid "+postClear+" AND rowid > ? ORDER BY rowid LIMIT "+itoa64(dbBatch), c.RowID, cleared, c.Below)
			if err != nil {
				return false
			}
			if below, err = read(db, math.MaxInt64, ids); err != nil {
				return false
			}
			if held = len(ids) >= dbBatch; held {
				c.Below = ids[len(ids)-1]
			} else {
				c.Unread, c.Below = false, 0
			}
		}
	}
	var rows []dbRow
	more := held
	if held {
		// Only the requests still running last time are read again, beside the batch below RowID.
		if len(c.Pending) > 0 {
			if rows, err = read(db, math.MaxInt64, c.Pending); err != nil {
				return false
			}
		}
	} else {
		if rows, err = read(db, c.RowID, c.Pending); err != nil {
			return false
		}
		more = len(rows) >= dbBatch
	}
	inRows := make(map[int64]bool, len(rows))
	for _, r := range rows {
		inRows[r.rowid] = true
	}
	for _, r := range below {
		if !inRows[r.rowid] {
			rows = append(rows, r)
		}
	}
	var recovered []dbRow
	if recoverLinks && !more {
		// Finish the ordinary backfill first. Any rows it processes in this
		// batch will be counted or deferred before applying the recovery page.
		upTo := c.RowID
		for _, r := range rows {
			upTo = max(upTo, r.rowid)
		}
		scan := c.DeferredLinkScan
		if scan == nil || scan.Before != linkBefore || scan.Complete {
			scan = &deferredLinkScan{Sig: sig, Before: linkBefore}
		}
		var after int64
		recovered, after, err = readOpenCodeRecovery(db, scan.After, upTo, linkFloor, linkBefore)
		if err != nil {
			return false
		}
		c.DeferredLinkScan = &deferredLinkScan{
			Sig: scan.Sig, Before: linkBefore, After: after, Complete: after >= upTo,
		}
	}
	if c.Seen == nil {
		c.Seen = map[string]int64{}
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].rowid < rows[j].rowid })
	since := l.Since.UnixMilli()
	look := dbLookback.Milliseconds()
	var pending []int64
	liveSeen := map[string]bool{}
	for _, r := range rows {
		if r.rowid > c.RowID {
			c.RowID = r.rowid
		}
		if r.start <= 0 || r.start < cleared {
			// No readable start, or from before the tool's history was cleared: only the row
			// position moves on. No id hash, start or mark is kept, so the clear's erasure holds.
			continue
		}
		fromReset := r.rowid <= c.ResetRow && r.start <= c.ResetMark && !slices.Contains(c.ResetPending, r.rowid)
		copied := c.Mark > 0 && r.start < c.Mark-look
		if r.linked && l.claudeCounts(r) {
			id := hashID(r.key)
			_, seen := c.Seen[id]
			removed := l.uncountLinked(&c, source, parser, r, since)
			if r.end <= 0 {
				if len(pending) < maxPending && now.UnixMilli()-r.start < look {
					pending = append(pending, r.rowid)
				}
			} else if removed || (!seen && !fromReset && !copied) {
				l.deferLink(&c, r, linkFloor)
			}
			continue
		}
		if fromReset || copied {
			continue
		}
		id := hashID(r.key)
		_, already := c.Seen[id]
		if !already && !liveSeen[id] {
			l.liveDB(source, r, now)
		}
		liveSeen[id] = true
		if r.end <= 0 {
			if len(pending) < maxPending && now.UnixMilli()-r.start < look {
				pending = append(pending, r.rowid)
			}
			continue
		}
		if r.start < since {
			c.Seen[id] = r.start
			if r.start > c.Mark {
				c.Mark = r.start
			}
			continue
		}
		if _, done := c.Seen[id]; done {
			continue
		}
		c.Seen[id] = r.start
		c.Mark = max(c.Mark, r.start)
		delete(c.DeferredLinks, id)
		l.addDBRow(source, parser, r)
	}
	// A link can be written after the request was counted, without touching its row: the recent rows are asked again.
	if len(relink) != 0 && relink[0] != nil && len(c.Seen) > 0 && c.RowID > 0 {
		if late, err := relink[0](db, c.RowID); err == nil {
			for _, r := range late {
				if l.uncountLinked(&c, source, parser, r, since) {
					l.deferLink(&c, r, linkFloor)
				}
			}
		}
	}
	// A saved omission proves that ordinary cursors passed this request without
	// counting it. Verify the DB still holds that same OpenCode request.
	for _, r := range recovered {
		id := hashID(r.key)
		link, deferred := c.DeferredLinks[id]
		if !deferred || link.Start != r.start || !r.linked || r.end <= 0 || clip(r.model) == "" {
			continue
		}
		if _, counted := c.Seen[id]; !counted {
			c.Seen[id] = r.start
			c.Mark = max(c.Mark, r.start)
			l.addDBRow(source, parser, r)
		}
		delete(c.DeferredLinks, id)
	}
	if len(c.DeferredLinks) == 0 {
		c.DeferredLinkScan = nil
	}
	for id, at := range c.Seen {
		if at < c.Mark-look || len(c.Seen) > maxSeenRows {
			delete(c.Seen, id)
		}
	}
	if c.RowID >= c.ResetRow && !more {
		c.ResetRow, c.ResetMark, c.ResetPending = 0, 0, nil // the re-read is complete
	}
	// The anchor is the identity of the request at the watermark. One that counts as from before
	// the tool's clear (preClear: also one without a readable start) is not kept: the clear erased
	// it. Until a post-clear request is at the watermark, the reads go on from the row number alone
	// (above), with Eligible, a count, to notice a change below it; the first post-clear request
	// then becomes the anchor.
	c.Anchor, c.Eligible = "", 0
	if c.RowID > 0 {
		at, err := anchorOf(db, anchor, c.RowID)
		pre, perr := preClear(db, postClear, c.RowID, cleared)
		switch {
		case err != nil || perr != nil || at == "":
		case !pre:
			c.Anchor = at
		case !c.Unread:
			if c.Eligible, err = countPostClear(db, postClear, c.RowID, cleared); err != nil {
				c.Eligible = -1 // unknown: the next scan reads the post-clear rows below again
			}
		}
	}
	c.File = ""
	if cleared > 0 {
		c.File = file
	}
	c.Pending, c.Sig, c.Day, c.Checked, c.More = pending, sig, day(now), now.UTC().Truncate(time.Second), more
	if source == "opencode" {
		c.OpenCodeLinksIndexed = true
	}
	l.Stores[key] = c
	return true
}

// dbRequest: a finished request. Tokens, days, sessions and projects count as for the logs. Time,
// two tiers (Tokei docs/output-speed.md): a database that records the first token (ZCode
// first_token_at, time_to_first_token_ms) gives generation time = duration - wait, an eligible
// generation sample; a timed row without a usable first token keeps only the end-to-end time
// (start to end, the wait included), which is never a generation sample. A database that records
// no timing (OpenCode) gives neither.
func dbRequest(r dbRow, cfg config, end time.Time) request {
	q := request{TokenKinds: r.TokenKinds, out: max(r.out, 0), cfg: cfg, end: end, priceProvider: r.priceProvider}
	if !r.timed {
		return q
	}
	dur := time.Duration(r.durMs) * time.Millisecond
	if dur <= 0 {
		dur = end.Sub(time.UnixMilli(r.start))
	}
	ttft := time.Duration(r.ttftMs) * time.Millisecond
	if ttft <= 0 && r.firstAt >= r.start && r.firstAt > 0 {
		ttft = time.Duration(r.firstAt-r.start) * time.Millisecond
	}
	if ttft > 0 && dur > ttft {
		q.ttft, q.gen = ttft, dur-ttft
	} else if dur > 0 {
		q.e2e = dur
	}
	return q
}

func (l *PerfLedger) addDBRow(source, parser string, r dbRow) {
	at, end := time.UnixMilli(r.start), time.UnixMilli(r.end)
	cfg := config{model: clip(r.model)}
	q := dbRequest(r, cfg, end)
	q.slot = slotted(source) || q.priceProvider != ""
	t := turn{cfg: cfg, at: at, dur: max(end.Sub(at), 0), out: q.out, all: []request{q}, cwd: r.cwd, np: r.np}
	l.add(source, parser, t)
	if r.session != "" {
		if source == "zcode" && l.zcodeAllows != nil {
			start := at
			if r.turnStart > 0 && r.turnStart < r.start {
				start = time.UnixMilli(r.turnStart)
			}
			t.zcodeUnattributed = !l.zcodeAllows(start, zcodeRequestStorefront(r.providerID, r.model))
		}
		l.addSession(fileKey(source+":"+r.session), source, t)
	}
}

// dataHome: $XDG_DATA_HOME, else ~/.local/share (OpenCode uses it on macOS too).
func dataHome(home string) string {
	if d := os.Getenv("XDG_DATA_HOME"); d != "" && filepath.IsAbs(d) {
		return d
	}
	return filepath.Join(home, ".local", "share")
}

// envPath: an absolute path from the environment, "" otherwise.
func envPath(k string) string {
	if p := os.Getenv(k); p != "" && filepath.IsAbs(p) {
		return p
	}
	return ""
}

func itoa64(v int64) string { return strconv.FormatInt(v, 10) }

func (l *PerfLedger) liveDB(source string, r dbRow, now time.Time) {
	if r.session == "" {
		return
	}
	at := time.UnixMilli(r.start)
	last := at
	if r.end > 0 {
		last = time.UnixMilli(r.end)
	}
	cfg := config{model: clip(r.model)}
	q := dbRequest(r, cfg, last)
	var qs, open []request
	if r.end > 0 {
		qs = []request{q}
	} else {
		open = []request{{cfg: cfg, end: at}}
	}
	l.setLive(fileKey(source+":"+r.session), source, liveProbe{cfg: cfg, start: at, last: last, running: r.end <= 0, requests: qs, asked: open, cwd: r.cwd, np: r.np}, "", now)
}
func nullCount(n sql.NullInt64) *int64 {
	if !n.Valid || n.Int64 < 0 {
		return nil
	}
	x := n.Int64
	return &x
}

// dbSession: a tool database's own record of one session: where it ran and the tool's project.
type dbSession struct {
	id, cwd string
	np      nativeProject
	name    string // the tool's own session title when it keeps one apart from np.Title (OpenCode)
}

// title: the session's own title, "" for none or a placeholder the tool gives an unnamed session.
func (s dbSession) title() string {
	if s.np.Title != "" {
		return s.np.Title
	}
	if openCodePlaceholder(s.name) {
		return ""
	}
	return s.name
}

// reattributeDB recomputes, once, the project of this source's sessions recorded under an older project rule,
// from the tool's session table (macrevb-1299-4): a session with no new requests is migrated too, and its counts
// and the database cursor are untouched. A session the table no longer names has no project.
func (l *PerfLedger) reattributeDB(path, source string, sessions func(db *sql.DB) ([]dbSession, error)) bool {
	if l.project == nil {
		return false
	}
	stale := map[string][]*PerfSession{}
	lacking := map[string][]*PerfSession{} // b11-owner-16: current-rule sessions with no title or project yet
	for i := range l.Sessions {
		s := &l.Sessions[i]
		switch {
		case s.Source != source:
		default:
			if s.ProjectRule < projectRule {
				stale[s.Key] = append(stale[s.Key], s)
			}
			if l.needsBackfill(s) {
				lacking[s.Key] = append(lacking[s.Key], s)
			}
		}
	}
	if len(stale) == 0 && len(lacking) == 0 {
		return false
	}
	db, err := openRO(path)
	if err != nil {
		return false
	}
	defer db.Close()
	rows, err := sessions(db)
	if err != nil {
		return false
	}
	changed := false
	for _, r := range rows {
		key := fileKey(source + ":" + r.id)
		for _, s := range stale[key] {
			l.attribute(s, key, source, r.cwd, r.np, s.GrantEpoch)
		}
		for _, s := range lacking[key] {
			changed = l.backfillSession(s, sessionHint{cwd: r.cwd, np: r.np, title: r.title()}) || changed
		}
	}
	for key, ss := range stale {
		for _, s := range ss {
			if s.ProjectRule < projectRule {
				l.dropStale(s, key, source)
			}
		}
	}
	return changed || len(stale) > 0
}
