package speed

import (
	"database/sql"
	"path/filepath"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// OpenCode V2 (github.com/sst/opencode) keeps assistant messages in opencode.db, table
// session_message (type "assistant"), as JSON: time.created and time.completed in unix ms,
// model.id, and tokens with output and reasoning apart (both count as output here, as Codex and
// Claude Code report them). Sessions name their working directory in session or session_v2. A
// forked session copies earlier messages with their own JSON id and times, so a message is known
// by that id (else by its time, model and tokens). Read as tokei (github.com/cclank/tokei, MIT)
// and Tokscale (github.com/junhoyeo/tokscale, MIT) read it. The V1 message table and JSON
// storage are not read.
//
// Token accounting matches ccusage (tokenacct, ccusage@58866ba6 rust/adapters/opencode): a
// completed compaction is billed usage of its own; rows a fork copied from its parent (seq at
// or below the fork boundary) are not counted again; output is output + reasoning, and the part of a
// reported total the other buckets leave unexplained is kept apart in the recorded total.
//
// opencode-db/2: the part of a reported total that the classified buckets leave unexplained is no longer
// counted as generated output (#1433). Rows saved by the earlier definition keep their /1 stamp, so the two
// definitions never merge into one row; they are not rewritten.
const ParserOpenCode = "opencode-db/2"

// parserOpenCodeV1 is the earlier definition's stamp.
const parserOpenCodeV1 = "opencode-db/1"

// OpenCodeDB: $MODELPLAN_OPENCODE_DB, else <data home>/opencode/opencode.db, else the first
// release channel's opencode-<channel>.db there.
func OpenCodeDB(home string) string {
	if p := envPath("MODELPLAN_OPENCODE_DB"); p != "" {
		return p
	}
	dir := filepath.Join(dataHome(home), "opencode")
	p := filepath.Join(dir, "opencode.db")
	if dbSig(p) != "" {
		return p
	}
	chans, _ := filepath.Glob(filepath.Join(dir, "opencode-*.db"))
	sort.Strings(chans)
	if len(chans) > 0 {
		return chans[0]
	}
	return p
}

// openCodeCounted: the session_message rows that carry billed usage (ccusage's
// SessionMessageKind: assistant steps and completed compactions).
const openCodeCounted = `(type = 'assistant' OR (type = 'compaction' AND json_extract(data, '$.status') = 'completed'))`

func readOpenCode(db *sql.DB, after int64, pending []int64) ([]dbRow, error) {
	return queryOpenCode(db, "(m.rowid > ?"+inRowIDs("m.rowid", pending)+")", after)
}

// openCodeLinkedExpr: 1 for a claude-agent row whose usage is in a Claude Code transcript (tokenacct.OpenCodeLinkedSQL);
// 0 when the database cannot say (no id to join session_part by).
func openCodeLinkedExpr(db *sql.DB) string {
	if !hasColumns(db, "session_message", "id", "data") {
		return "0"
	}
	return tokenacct.OpenCodeLinkedSQL(hasColumns(db, "session_part", "message_id", "data"))
}

// readOpenCodeLinked: the recently read linked rows (rowid in (after-dbBatch, after]), which may already be counted
// from before their link was written.
func readOpenCodeLinked(db *sql.DB, after int64) ([]dbRow, error) {
	expr := openCodeLinkedExpr(db)
	if expr == "0" {
		return nil, nil
	}
	return queryOpenCode(db, "(m.rowid > ? AND m.rowid <= ? AND "+expr+" = 1)", max(after-dbBatch, 0), after)
}

// readOpenCodeRecovery examines one physical row page before filtering by
// start and link status, keeping the read bounded even with sparse matches.
func readOpenCodeRecovery(db *sql.DB, after, upTo int64, floor time.Time, before int64) ([]dbRow, int64, error) {
	var end sql.NullInt64
	err := db.QueryRow(`SELECT MAX(rowid) FROM (
		SELECT rowid FROM session_message WHERE rowid > ? AND rowid <= ? ORDER BY rowid LIMIT ?
	)`, after, upTo, dbBatch).Scan(&end)
	if err != nil || !end.Valid {
		return nil, upTo, err
	}
	start := floor.UnixMilli()
	if time.UnixMilli(start).Before(floor) {
		start++
	}
	const created = "CAST(COALESCE(json_extract(m.data, '$.time.created'), 0) AS INTEGER)"
	rows, err := queryOpenCode(db, "m.rowid > ? AND m.rowid <= ? AND "+created+" >= ? AND "+created+" < ?", after, end.Int64, start, before)
	return rows, end.Int64, err
}

// queryOpenCode reads the counted-kind rows of session_message that where selects; where takes its arguments from args.
func queryOpenCode(db *sql.DB, where string, args ...any) ([]dbRow, error) {
	dir, join, pid, pname, seq := "''", "", "''", "''", "NULL"
	forks := map[string]int64{}
	if hasColumns(db, "session_message", "seq") {
		seq = "m.seq"
		if hasColumns(db, "session_v2", "id", "fork_session_id", "fork_boundary") {
			forks = tokenacct.OpenCodeForkCutoffs(db)
		}
	}
	for _, t := range []string{"session_v2", "session"} {
		if hasColumns(db, t, "id", "directory") {
			join, dir = " LEFT JOIN "+t+" s ON s.id = m.session_id", "COALESCE(s.directory, '')"
			if hasColumns(db, t, "project_id") {
				pid = "COALESCE(s.project_id, '')"
				if hasColumns(db, "project", "id", "worktree") {
					join += " LEFT JOIN project p ON p.id = s.project_id"
					pname = "COALESCE(NULLIF(" + projectNameExpr(db) + ", ''), p.worktree, '')"
				}
			}
			break
		}
	}
	// Read unfinished compactions too, with end=0, so scanDB keeps them Pending
	// when a later row advances the cursor. Only completed status makes them count.
	q := `SELECT m.rowid,
		COALESCE(json_extract(m.data, '$.id'), ''),
		COALESCE(m.session_id, ''),
		COALESCE(json_extract(m.data, '$.model.id'), json_extract(m.data, '$.modelID'), ''),
		CAST(COALESCE(json_extract(m.data, '$.time.created'), 0) AS INTEGER),
		CAST(CASE WHEN m.type = 'compaction' THEN
            CASE WHEN json_extract(m.data, '$.status') = 'completed'
                THEN COALESCE(json_extract(m.data, '$.time.completed'), json_extract(m.data, '$.time.created'), 0)
                ELSE 0 END
            ELSE COALESCE(json_extract(m.data, '$.time.completed'), 0) END AS INTEGER),
		COALESCE(json_extract(m.data, '$.tokens'), ''),
		` + dir + `, ` + pid + `, ` + pname + `,
        json_extract(m.data, '$.tokens.input'), json_extract(m.data, '$.tokens.cache.read'), json_extract(m.data, '$.tokens.cache.write'), ` + seq + `,
		` + openCodeLinkedExpr(db) + `
        FROM session_message m` + join + ` WHERE m.type IN ('assistant', 'compaction') AND ` + where + ` ORDER BY m.rowid LIMIT ` + itoa64(dbBatch)
	rows, err := db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []dbRow
	for rows.Next() {
		var r dbRow
		var id, tokens string
		var input, read, write, at sql.NullInt64
		var linked int
		if rows.Scan(&r.rowid, &id, &r.session, &r.model, &r.start, &r.end, &tokens, &r.cwd, &r.np.ID, &r.np.Name, &input, &read, &write, &at, &linked) != nil {
			continue
		}
		r.TokenKinds = TokenKinds{InputTokens: nullCount(input), CacheReadTokens: nullCount(read), CacheWriteTokens: nullCount(write)}
		if b, reportedTotal, ok := tokenacct.OpenCodeTokens(tokens); ok {
			r.out = sat(b.Output, b.Reasoning)
			// Keep the recorded total for ranking and unpriced-token coverage.
			total := max(reportedTotal, b.Total)
			r.TotalTokens = &total
		}
		if cut, ok := forks[r.session]; ok && at.Valid && at.Int64 <= cut {
			r.start = 0 // copied parent history: the row position moves on, nothing counts
		}
		r.linked = linked == 1 // its usage is in the Claude transcript: scanDB leaves it out while the Claude history is admitted
		r.key = "opencode:" + id
		if id == "" {
			r.key = "opencode~" + itoa64(r.start) + "|" + r.model + "|" + tokens
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ObserveOpenCode reads what is new in OpenCode's database into the performance ledger.
func ObserveOpenCode(cache, home string, in Ingest, now time.Time) error {
	path := OpenCodeDB(home)
	if dbSig(path) == "" {
		return nil
	}
	return observePerf(cache, now, in, func(l *PerfLedger) bool {
		if _, _, admitted := sourceAdmitted(l.admission, "opencode"); !admitted {
			return false
		}
		migrated := l.reattributeDB(path, "opencode", func(db *sql.DB) ([]dbSession, error) { return openCodeSessions(db, l.titles) })
		return l.scanDB(path, "opencode", ParserOpenCode, openCodeAnchor, openCodePostClear, now, readOpenCode, readOpenCodeLinked) || migrated
	})
}

// openCodeSessions: every session's folder and project, as readOpenCode joins them, and its title only while project
// labels are on (D470): with them off the title column is not selected, so no title is ever read into memory.
func openCodeSessions(db *sql.DB, titles bool) ([]dbSession, error) {
	for _, t := range []string{"session_v2", "session"} {
		if !hasColumns(db, t, "id", "directory") {
			continue
		}
		query := openCodeSessionsQuery(db, t, titles)
		rows, err := db.Query(query)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []dbSession
		for rows.Next() {
			var s dbSession
			if rows.Scan(&s.id, &s.cwd, &s.np.ID, &s.np.Name, &s.name) == nil && s.id != "" {
				out = append(out, s)
			}
		}
		return out, rows.Err()
	}
	return nil, nil
}

// openCodeSessionsQuery: the SELECT over session table t; the title column appears only when titles is set.
func openCodeSessionsQuery(db *sql.DB, t string, titles bool) string {
	join, pid, pname := "", "''", "''"
	if hasColumns(db, t, "project_id") {
		pid = "COALESCE(s.project_id, '')"
		if hasColumns(db, "project", "id", "worktree") {
			join = " LEFT JOIN project p ON p.id = s.project_id"
			pname = "COALESCE(NULLIF(" + projectNameExpr(db) + ", ''), p.worktree, '')"
		}
	}
	title := "''" // b11-owner-16: OpenCode keeps a generated or user-set title on the session
	if titles && hasColumns(db, t, "title") {
		title = "COALESCE(s.title, '')"
	}
	return "SELECT COALESCE(s.id, ''), COALESCE(s.directory, ''), " + pid + ", " + pname + ", " + title + " FROM " + t + " s" + join
}

// openCodeAnchor: a message's own id and creation time, which a replaced database does not repeat.
const openCodeAnchor = `SELECT COALESCE(json_extract(data, '$.id'), '') || '|' || COALESCE(json_extract(data, '$.time.created'), 0) FROM session_message WHERE rowid = ?`

// openCodePostClear: the counted messages (openCodeCounted) up to a row created at or after a time, by the start
// readOpenCode reads (a missing or non-numeric creation time is 0).
const openCodePostClear = `FROM session_message WHERE ` + openCodeCounted + ` AND rowid <= ? AND CAST(COALESCE(json_extract(data, '$.time.created'), 0) AS INTEGER) >= ?`

// projectNameExpr: OpenCode's project name column when the table has one.
func projectNameExpr(db *sql.DB) string {
	if hasColumns(db, "project", "name") {
		return "p.name"
	}
	return "''"
}
