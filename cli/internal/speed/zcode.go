package speed

import (
	"database/sql"
	"path/filepath"
	"strings"
	"time"
)

// ZCode (Z.ai's coding agent, github.com/zai-org/ZCode) records one row per model call in
// ~/.zcode/cli/db/db.sqlite, table model_usage: session, turn, model, token counts and the call's
// start and end in unix ms; output_tokens includes reasoning. The session table names its
// working directory. Read as tokei (github.com/cclank/tokei, MIT) and Tokscale
// (github.com/junhoyeo/tokscale, MIT) read it; no transcript is read.

// zcode-db/2: input_tokens is split from the cache counters (b10-owner-112). Rows recorded as /1
// kept the raw input and showed the cache twice; they are dropped and read again (resetZCodeV1).
const ParserZCode = "zcode-db/2"

const parserZCodeV1 = "zcode-db/1"

// ZCodeDB: $MODELPLAN_ZCODE_DB, else ~/.zcode/cli/db/db.sqlite.
func ZCodeDB(home string) string {
	if p := envPath("MODELPLAN_ZCODE_DB"); p != "" {
		return p
	}
	return filepath.Join(home, ".zcode", "cli", "db", "db.sqlite")
}

func readZCode(db *sql.DB, after int64, pending []int64) ([]dbRow, error) {
	join, dir, pid, title := "", "''", "''", "''"
	if hasColumns(db, "session", "id", "directory") {
		join, dir = " LEFT JOIN session s ON s.id = mu.session_id", "COALESCE(s.directory, '')"
		if hasColumns(db, "session", "project_id") {
			pid = "COALESCE(s.project_id, '')"
		}
		if hasColumns(db, "session", "title") {
			title = "COALESCE(s.title, '')"
		}
	}
	kinds := []string{}
	for _, name := range []string{"input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "computed_total_tokens"} {
		expr := "NULL"
		if hasColumns(db, "model_usage", name) {
			expr = "mu." + name
		}
		kinds = append(kinds, expr)
	}
	// Only completed requests count (ccusage zcode loader.rs:136 reads status = 'completed'). A
	// request in any other state reads as still running (end 0): it is looked at again while it
	// can finish, and a failed one is never counted.
	end := "COALESCE(mu.completed_at, 0)"
	if hasColumns(db, "model_usage", "status") {
		end = "CASE WHEN mu.status = 'completed' THEN COALESCE(mu.completed_at, 0) ELSE 0 END"
	}
	q := `SELECT mu.rowid, CAST(mu.id AS TEXT), COALESCE(mu.session_id, ''), COALESCE(mu.model_id, ''),
		COALESCE(mu.started_at, 0), ` + end + `, COALESCE(mu.output_tokens, 0), ` + dir + `, ` + pid + `, ` + title + `, ` + strings.Join(kinds, ",") + `
		FROM model_usage mu` + join + ` WHERE mu.rowid > ?` + inRowIDs("mu.rowid", pending) + ` ORDER BY mu.rowid LIMIT ` + itoa64(dbBatch)
	rows, err := db.Query(q, after)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []dbRow
	for rows.Next() {
		var r dbRow
		var id string
		var input, read, write, reported sql.NullInt64
		if rows.Scan(&r.rowid, &id, &r.session, &r.model, &r.start, &r.end, &r.out, &r.cwd, &r.np.ID, &r.np.Title, &input, &read, &write, &reported) != nil {
			continue
		}
		r.TokenKinds = zcodeKinds(nullCount(input), nullCount(read), nullCount(write))
		if reported.Valid && reported.Int64 > 0 {
			// ccusage 941de4c1: a residual in the recorded total never
			// becomes generated output. Keep all explicitly classified tokens.
			classified := max(0, r.out)
			for _, n := range []*int64{r.InputTokens, r.CacheReadTokens, r.CacheWriteTokens} {
				if n != nil {
					classified = sat(classified, *n)
				}
			}
			total := max(reported.Int64, classified)
			r.TotalTokens = &total
		}
		r.key = "zcode:" + id
		out = append(out, r)
	}
	return out, rows.Err()
}

// zcodeKinds: ZCode's input_tokens includes the cache counters, so the cache is taken out of
// input the way ccusage (zcode parser.rs:45-59) and Pulse (ZCodeReader.swift:17-21) do, clamped
// so a counter beyond the input never makes it negative. Counters the database lacks stay unknown.
func zcodeKinds(input, read, write *int64) TokenKinds {
	k := TokenKinds{InputTokens: input, CacheReadTokens: read, CacheWriteTokens: write}
	if input == nil {
		return k
	}
	r, w := int64(0), int64(0)
	if read != nil {
		r = min(*read, *input)
		k.CacheReadTokens = &r
	}
	if write != nil {
		w = min(*write, *input-r)
		k.CacheWriteTokens = &w
	}
	rest := *input - r - w
	k.InputTokens = &rest
	return k
}

// ObserveZCode reads what is new in ZCode's database into the performance ledger.
func ObserveZCode(cache, home string, in Ingest, now time.Time) error {
	path := ZCodeDB(home)
	if dbSig(path) == "" {
		return nil
	}
	return observePerf(cache, now, in, func(l *PerfLedger) bool {
		scan := func(at time.Time) bool {
			return l.scanDB(path, "zcode", ParserZCode, zcodeAnchor, zcodePostClear, at, readZCode)
		}
		migrated := l.replaceZCodeV1(path, now, scan)
		migrated = l.reattributeDB(path, "zcode", zcodeSessions) || migrated
		return scan(now) || migrated
	})
}

// replaceZCodeV1 reads the database again for what an earlier build recorded with the cache counted
// twice (live rows, sessions, hourly sums, live records, the read position). The saved /1 data is set
// aside and the database read from the start, as the first read did (only requests since the ledger
// began count). Only when every batch was read does the replacement stand; a missing, unreadable or
// locked database, or a failed batch, puts the saved data back untouched, to be tried again later.
func (l *PerfLedger) replaceZCodeV1(path string, now time.Time, read func(now time.Time) bool) bool {
	old := false
	for _, r := range l.Rows {
		if r.Source == "zcode" && r.Origin == "" && r.Parser == parserZCodeV1 {
			old = true
			break
		}
	}
	if !old {
		return false
	}
	rows, sessions, hourly, live, stores := l.Rows, l.Sessions, l.Hourly, l.Live, l.Stores
	key := "zcode:" + fileKey(path)
	saved, had := stores[key]
	// Fresh slices and map: the saved ones are never written to while the replacement is built.
	l.Rows, l.Sessions, l.Hourly, l.Live = nil, nil, nil, nil
	for _, r := range rows {
		if !(r.Source == "zcode" && r.Origin == "" && r.Parser == parserZCodeV1) {
			l.Rows = append(l.Rows, r)
		}
	}
	for _, s := range sessions {
		if s.Source != "zcode" {
			l.Sessions = append(l.Sessions, s)
		}
	}
	for _, h := range hourly {
		if h.Source != "zcode" {
			l.Hourly = append(l.Hourly, h)
		}
	}
	for _, r := range live {
		if r.Source != "zcode" {
			l.Live = append(l.Live, r)
		}
	}
	l.Stores = map[string]DBCursor{}
	for k, v := range stores {
		if k != key {
			l.Stores[k] = v
		}
	}
	ok := true
	for i := 0; ok; i++ {
		if i > 10000 {
			ok = false
			break
		}
		// Each batch is a scan a gate apart, as separate runs would be.
		ok = read(now.Add(time.Duration(i) * dbEvery))
		if c, found := l.Stores[key]; !found || !ok {
			ok = false
		} else if !c.More {
			break
		}
	}
	if !ok {
		l.Rows, l.Sessions, l.Hourly, l.Live, l.Stores = rows, sessions, hourly, live, stores
		if had {
			l.Stores[key] = saved
		}
		return false
	}
	if l.replaced == nil {
		l.replaced = map[string]bool{}
	}
	l.replaced["zcode"] = true
	return true
}

// importedBy: the imported ledger holds rows of this source from this parser.
func importedBy(led ImportLedger, source, parser string) bool {
	for _, r := range led.Rows {
		if r.Source == source && r.Parser == parser {
			return true
		}
	}
	return false
}

// zcodeSessions: every session's folder, project and title, as readZCode joins them.
func zcodeSessions(db *sql.DB) ([]dbSession, error) {
	if !hasColumns(db, "session", "id", "directory") {
		return nil, nil
	}
	pid, title := "''", "''"
	if hasColumns(db, "session", "project_id") {
		pid = "COALESCE(project_id, '')"
	}
	if hasColumns(db, "session", "title") {
		title = "COALESCE(title, '')"
	}
	rows, err := db.Query(`SELECT CAST(id AS TEXT), COALESCE(directory, ''), ` + pid + `, ` + title + ` FROM session`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []dbSession
	for rows.Next() {
		var s dbSession
		if rows.Scan(&s.id, &s.cwd, &s.np.ID, &s.np.Title) == nil && s.id != "" {
			out = append(out, s)
		}
	}
	return out, rows.Err()
}

// hasColumns: the table exists with these columns.
func hasColumns(db *sql.DB, table string, cols ...string) bool {
	rows, err := db.Query("SELECT name FROM pragma_table_info(?)", table)
	if err != nil {
		return false
	}
	defer rows.Close()
	have := map[string]bool{}
	for rows.Next() {
		var n string
		if rows.Scan(&n) == nil {
			have[n] = true
		}
	}
	for _, c := range cols {
		if !have[c] {
			return false
		}
	}
	return len(have) > 0
}

// inRowIDs: " OR <col> IN (…)" for the pending rows, "" for none. Integers only.
func inRowIDs(col string, ids []int64) string {
	if len(ids) == 0 {
		return ""
	}
	parts := make([]string, len(ids))
	for i, id := range ids {
		parts[i] = itoa64(id)
	}
	return " OR " + col + " IN (" + strings.Join(parts, ",") + ")"
}

// zcodeAnchor: a request's own id and start, which a replaced database does not repeat.
const zcodeAnchor = `SELECT CAST(id AS TEXT) || '|' || COALESCE(started_at, 0) FROM model_usage WHERE rowid = ?`

// zcodePostClear: the requests up to a row that started at or after a time, by the start
// readZCode reads (a missing or non-numeric start is 0).
const zcodePostClear = `FROM model_usage WHERE rowid <= ? AND CAST(COALESCE(started_at, 0) AS INTEGER) >= ?`
