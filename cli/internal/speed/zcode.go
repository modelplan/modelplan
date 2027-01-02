package speed

import (
	"database/sql"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/historysource"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"github.com/modelplan/modelplan/cli/internal/zcodepath"
)

// ZCode (Z.ai's coding agent, github.com/zai-org/ZCode) records one row per model call in
// ~/.zcode/cli/db/db.sqlite, table model_usage: session, turn, model, token counts and the call's
// start and end in unix ms; output_tokens includes reasoning. The session table names its
// working directory. Read as tokei (github.com/cclank/tokei, MIT) and Tokscale
// (github.com/junhoyeo/tokscale, MIT) read it; no transcript is read.

// zcode-db/2: input_tokens is split from the cache counters (b10-owner-112). Usage saved as /1 is
// normalised in place when it is loaded (splitZCodeKinds), never dropped or read again, so a database
// that was pruned or recreated cannot erase it.
const ParserZCode = "zcode-db/2"

const parserZCodeV1 = historysource.ZCodeDBV1

var legacyZCodeSource = historysource.LegacySource(parserZCodeV1)

// ZCodeDB: $MODELPLAN_ZCODE_DB, else the selected installation's CLI database.
func ZCodeDB(home string) string {
	if p := envPath("MODELPLAN_ZCODE_DB"); p != "" {
		return p
	}
	return zcodeInstallationDB(zcodepath.BaseDir(home))
}

func zcodeInstallationDB(base string) string {
	return filepath.Join(base, ".zcode", "cli", "db", "db.sqlite")
}

// The installation may sit under a linked home. Below that base, a link
// can redirect the database to another installation with its own account.
func zcodeOwnDatabase(home, path string) bool {
	base := filepath.Clean(zcodepath.BaseDir(home))
	if path != zcodeInstallationDB(base) {
		return false
	}
	for p := path; p != base; p = filepath.Dir(p) {
		info, err := os.Lstat(p)
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return false
		}
	}
	return true
}

// zcodeFields: what a read of model_usage takes from the request's session. Each level adds to the one
// before; a field not named is not selected, so it is never read into memory (F07). A field left out
// reads as empty.
type zcodeFields int

const (
	zcodeUsage     zcodeFields = iota // usage only, no session field (the history import)
	zcodeSessionID                    // + the session id, which only becomes a hashed key (the price backfill)
	zcodeFolders                      // + the session's folder and project, which become a project reference
	zcodeTitles                       // + its title: only while project labels are on (D470)
)

// zcodeScanFields: what the live scan reads, by the project label setting.
func zcodeScanFields(titles bool) zcodeFields {
	if titles {
		return zcodeTitles
	}
	return zcodeFolders
}

// readZCode: a reader of the rows past after and the pending ones, taking fields from their sessions.
func readZCode(fields zcodeFields) func(db *sql.DB, after int64, pending []int64) ([]dbRow, error) {
	return func(db *sql.DB, after int64, pending []int64) ([]dbRow, error) {
		return readZCodeRows(db, "mu.rowid > ?"+inRowIDs("mu.rowid", pending), fields, after)
	}
}

func readZCodeRows(db *sql.DB, predicate string, fields zcodeFields, args ...any) ([]dbRow, error) {
	rows, _, err := readZCodePage(db, predicate, fields, args...)
	return rows, err
}

// Advance by the last physical row, even when a malformed value prevents
// decoding its usage. SQLite's LIMIT applies before the parser skips rows.
func readZCodePage(db *sql.DB, predicate string, fields zcodeFields, args ...any) ([]dbRow, int64, error) {
	join, session, dir, pid, title := "", "''", "''", "''", "''"
	if fields >= zcodeSessionID {
		session = "COALESCE(mu.session_id, '')"
	}
	if fields >= zcodeFolders && hasColumns(db, "session", "id", "directory") {
		join, dir = " LEFT JOIN session s ON s.id = mu.session_id", "COALESCE(s.directory, '')"
		if hasColumns(db, "session", "project_id") {
			pid = "COALESCE(s.project_id, '')"
		}
		if fields >= zcodeTitles && hasColumns(db, "session", "title") {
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
	// A database that records the status but no completion time still says which requests finished:
	// they end where they started, so their usage counts on its day and gives no duration.
	end := "COALESCE(mu.completed_at, 0)"
	if !hasColumns(db, "model_usage", "completed_at") && hasColumns(db, "model_usage", "status") {
		end = "COALESCE(mu.started_at, 0)"
	}
	if hasColumns(db, "model_usage", "status") {
		end = "CASE WHEN mu.status = 'completed' THEN " + end + " ELSE 0 END"
	}
	// The request's own timing (first token, duration), read when the database has it.
	timing := []string{}
	for _, name := range []string{"first_token_at", "time_to_first_token_ms", "duration_ms"} {
		expr := "0"
		if hasColumns(db, "model_usage", name) {
			expr = "COALESCE(mu." + name + ", 0)"
		}
		timing = append(timing, expr)
	}
	provider := "NULL"
	if hasColumns(db, "model_usage", "provider_id") {
		provider = "mu.provider_id"
	}
	// Newer databases also record when the turn began, which can precede the first model call.
	// Older schemas provide only the request's own start.
	turnStart := "0"
	if fields >= zcodeFolders && hasColumns(db, "model_usage", "turn_id") && hasColumns(db, "turn_usage", "session_id", "turn_id", "started_at") {
		turnStart = `COALESCE((SELECT MIN(tu.started_at) FROM turn_usage tu
			WHERE tu.session_id = mu.session_id AND tu.turn_id = mu.turn_id AND tu.started_at > 0), 0)`
	}
	q := `SELECT mu.rowid, CAST(mu.id AS TEXT), ` + session + `, COALESCE(mu.model_id, ''),
		COALESCE(mu.started_at, 0), ` + end + `, COALESCE(mu.output_tokens, 0), ` + dir + `, ` + pid + `, ` + title + `, ` + strings.Join(timing, ",") + `, ` + strings.Join(kinds, ",") + `, ` + provider + ", " + turnStart + `
		FROM model_usage mu` + join + ` WHERE ` + predicate + ` ORDER BY mu.rowid LIMIT ` + itoa64(dbBatch)
	rows, err := db.Query(q, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var out []dbRow
	var last int64
	for rows.Next() {
		var r dbRow
		var id string
		var recordedProvider sql.NullString
		var input, read, write, reported sql.NullInt64
		err := rows.Scan(&r.rowid, &id, &r.session, &r.model, &r.start, &r.end, &r.out, &r.cwd, &r.np.ID, &r.np.Title, &r.firstAt, &r.ttftMs, &r.durMs, &input, &read, &write, &reported, &recordedProvider, &r.turnStart)
		last = r.rowid
		if err != nil {
			continue
		}
		r.timed = true
		r.providerID = recordedProvider.String
		r.priceProvider = zcodePriceProvider(r.providerID)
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
	return out, last, rows.Err()
}

// ZCode's provider inventory pins these request-time coding plan identities to
// api.z.ai and open.bigmodel.cn. User-configurable providers prove neither host.
func zcodePriceProvider(id string) string {
	switch id {
	case "account:zai-individual-coding-plan", "account:zai-team-coding-plan", "builtin:zai-coding-plan":
		return "zai"
	case "account:bigmodel-individual-coding-plan", "account:bigmodel-team-coding-plan", "builtin:bigmodel-coding-plan":
		return "zhipuai"
	default:
		return ""
	}
}

// ZCodeStorefrontForURL maps ZCode's configured or recorded request endpoint to a storefront.
func ZCodeStorefrontForURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	switch {
	case host == "open.bigmodel.cn" || strings.HasSuffix(host, ".bigmodel.cn"):
		return "bigmodel-cn"
	case host == "api.z.ai" || strings.HasSuffix(host, ".z.ai"):
		return "global"
	}
	return ""
}

// A recorded provider takes precedence over the model prefix. Only requests
// with neither can use the configuration cutoff for attribution.
func zcodeRequestStorefront(providerID, modelID string) string {
	if providerID == "" {
		if prefix, _, qualified := strings.Cut(modelID, "/"); qualified {
			providerID = prefix
		}
	}
	if providerID == "" {
		return ""
	}
	switch zcodePriceProvider(providerID) {
	case "zai":
		return "global"
	case "zhipuai":
		return "bigmodel-cn"
	}
	return "other"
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
	if in.Subscription != "" && !zcodeOwnDatabase(home, path) {
		// An override or link identifies usage but cannot prove the selected account.
		in.Subscription = ""
		in.ZCodeAllows = func(time.Time, string) bool { return false }
	}
	if dbSig(path) == "" {
		return nil
	}
	return observePerf(cache, now, in, func(l *PerfLedger) bool {
		migrated := l.reattributeDB(path, "zcode", func(db *sql.DB) ([]dbSession, error) { return zcodeSessions(db, l.titles) })
		backfilled := l.backfillZCodeEndpoints(path, now)
		return l.scanDB(path, "zcode", ParserZCode, zcodeAnchor, zcodePostClear, now, readZCode(zcodeScanFields(l.titles))) || migrated || backfilled
	})
}

// backfillZCodeEndpoints checks the database under the existing ledger lock,
// separately from the cursor's normal scan. It only replaces pricing metadata
// on complete, matching day/model cohorts; vanished requests and unclear
// endpoints remain unpriced.
func (l *PerfLedger) backfillZCodeEndpoints(path string, now time.Time) bool {
	key := "zcode:" + fileKey(path)
	cursor := l.Stores[key]
	scope := toolid.LocalHistoryScope("zcode")
	allowed, _, _, _ := l.admission.ScopeGrant(scope)
	if !allowed || l.admission.CleanupPending(scope) || l.admission.CleanupPending("zai") || cursor.ZCodeSessionEndpoints || cursor.RowID == 0 || cursor.Anchor == "" ||
		cursor.More || cursor.Unread || cursor.ResetRow != 0 || l.cleared.Newer {
		return false
	}
	from, err := time.ParseInLocation(time.DateOnly, windowFrom(now, 30), time.Local)
	if err != nil {
		return false
	}
	type cohort struct{ day, model string }
	type recovery struct {
		row      *PerfRow
		db       PerfRow
		sessions map[string]*SessionDay // by session key: the same requests as the session days hold them
	}
	epoch := currentEpoch(l.admission, "zcode")
	recovered := make(map[cohort]*recovery)
	for i := range l.Rows {
		r := &l.Rows[i]
		if r.Source == "zcode" && r.Origin == "" && r.Parser == ParserZCode && r.Day >= day(from) && r.Day <= day(now) &&
			r.EffortStatus == "unreported" && r.Effort == "" && r.Speed == "" && r.Eligibility == EligibilityV1 && sameEpoch(r.GrantEpoch, epoch) {
			recovered[cohort{r.Day, r.Model}] = &recovery{row: r, sessions: map[string]*SessionDay{}}
		}
	}
	if len(recovered) == 0 {
		return false
	}

	file, sig := fileID(path), dbSig(path)
	if cursor.File != "" && file != cursor.File {
		return false
	}
	db, err := openRO(path)
	if err != nil {
		return false
	}
	defer db.Close()
	if !hasColumns(db, "model_usage", "provider_id") {
		return false
	}
	if anchor, err := anchorOf(db, zcodeAnchor, cursor.RowID); err != nil || anchor != cursor.Anchor {
		return false
	}

	start := from
	for _, boundary := range []time.Time{l.Since, l.start("zcode")} {
		if boundary.After(start) {
			start = boundary
		}
	}
	seen := map[string]bool{}
	for after := int64(0); after < cursor.RowID; {
		batch, err := readZCodeRows(db, "mu.rowid > ? AND mu.rowid <= ? AND mu.started_at >= ?", zcodeSessionID, after, cursor.RowID, start.UnixMilli())
		if err != nil {
			return false
		}
		for _, r := range batch {
			after = r.rowid
			at, end := time.UnixMilli(r.start), time.UnixMilli(r.end)
			key := cohort{day(at), clip(r.model)}
			group := recovered[key]
			if group == nil || r.end <= 0 || at.Before(start) || r.start > cursor.Mark || end.After(now) ||
				slices.Contains(cursor.Pending, r.rowid) || seen[r.key] {
				continue
			}
			if group.db.ObservedRequests >= group.row.ObservedRequests {
				delete(recovered, key) // the database also holds unindexed requests for this cohort
				continue
			}
			seen[r.key] = true
			group.db.TokenKinds.add(r.TokenKinds, group.db.ObservedRequests == 0)
			group.db.ObservedRequests++
			group.db.ObservedOutputTokens = sat(group.db.ObservedOutputTokens, max(r.out, 0))
			group.db.seen(end)
			q := request{TokenKinds: r.TokenKinds, out: max(r.out, 0), end: end, slot: r.priceProvider != "", priceProvider: r.priceProvider}
			group.db.addSlot(q)
			if r.session != "" {
				sk := fileKey("zcode:" + r.session)
				sd := group.sessions[sk]
				if sd == nil {
					sd = &SessionDay{Kinds: &TokenKinds{}}
					group.sessions[sk] = sd
				}
				sd.Kinds.add(r.TokenKinds, sd.ObservedRequests == 0)
				sd.addEndpoint(q)
				sd.ObservedRequests++
				sd.ObservedOutputTokens = sat(sd.ObservedOutputTokens, max(r.out, 0))
			}
		}
		if len(batch) < dbBatch {
			break
		}
	}
	if dbSig(path) != sig || fileID(path) != file {
		return false
	}
	for key, recovered := range recovered {
		r, got := recovered.row, &recovered.db
		if got.ObservedRequests == r.ObservedRequests && got.ObservedOutputTokens == r.ObservedOutputTokens &&
			reflect.DeepEqual(got.LastAt, r.LastAt) && reflect.DeepEqual(got.TokenKinds, r.TokenKinds) &&
			zcodeSlotsCover(got.Slots, r.Slots) {
			r.Slots = got.Slots
			l.backfillSessionEndpoints(epoch, key.day, key.model, recovered.sessions)
		}
	}
	cursor.ZCodeEndpoints, cursor.ZCodeSessionEndpoints = true, true
	l.Stores[key] = cursor
	return true
}

// backfillSessionEndpoints gives the session days of a recovered cohort the endpoints its requests carry,
// so session and project prices follow the day rows (b15-audit1212-f04). A session day is touched
// only when its usage equals what the database holds for that session, day and model.
func (l *PerfLedger) backfillSessionEndpoints(epoch *GrantEpoch, dayKey, model string, found map[string]*SessionDay) {
	for i := range l.Sessions {
		s := &l.Sessions[i]
		sd := found[s.Key]
		if s.Source != "zcode" || sd == nil || !sameEpoch(s.GrantEpoch, epoch) {
			continue
		}
		for j := range s.Days {
			x := &s.Days[j]
			if x.Day != dayKey || x.Model != model || x.EffortStatus != "unreported" || x.Effort != "" || x.Speed != "" ||
				x.ObservedRequests != sd.ObservedRequests || x.ObservedOutputTokens != sd.ObservedOutputTokens || !reflect.DeepEqual(x.Kinds, sd.Kinds) {
				continue
			}
			covers := true
			for _, old := range x.EndpointBuckets {
				if !slices.ContainsFunc(sd.EndpointBuckets, func(b sessionEndpointBucket) bool {
					return b.Provider == old.Provider && b.Input >= old.Input && b.CacheRead >= old.CacheRead && b.CacheWrite >= old.CacheWrite && b.Output >= old.Output
				}) {
					covers = false
				}
			}
			if covers {
				x.EndpointBuckets = sd.EndpointBuckets
			}
		}
	}
}

// A backfill can extend a partially priced day, provided the reconstructed
// day also contains the endpoint evidence already recorded for it.
// The local hour is not compared: a slot saved before it was kept has none, and one saved in another time zone
// names another.
func zcodeSlotsCover(recovered, current []CostSlot) bool {
	recovered, current = hourlessSlots(recovered), hourlessSlots(current)
	for _, old := range current {
		if !slices.ContainsFunc(recovered, func(s CostSlot) bool {
			return s.At == old.At && s.Provider == old.Provider && s.Input >= old.Input &&
				s.CacheRead >= old.CacheRead && s.CacheWrite >= old.CacheWrite && s.Output >= old.Output
		}) {
			return false
		}
	}
	return true
}

// splitZCodeKinds takes the cache out of a stored input that still includes it:
// input := max(0, input - cache read - cache write), as ccusage does. Every stored zcode-db/1 row came
// from the reader before the split: no shipped CLI release has it (v0.5.80, 12-01 08:51Z, was cut before
// ba20ecef9, 12-01 10:09Z; v0.5.81, 12-03, does not contain it either, and desktop/native/consent-cli-pin.json
// pins 0.5.81), so no stored /1 row is already split and there is no guard to apply
// (TestZCodeSplitClampsAtZero, TestZCodeSavedHistoryIsNormalisedInPlaceNotReplayed). Reports whether it changed.
func splitZCodeKinds(k *TokenKinds) bool {
	if k == nil || k.InputTokens == nil {
		return false
	}
	var cache int64
	for _, n := range []*int64{k.CacheReadTokens, k.CacheWriteTokens} {
		if n != nil {
			cache += *n
		}
	}
	if cache == 0 {
		return false
	}
	rest := max(0, *k.InputTokens-cache)
	k.InputTokens = &rest
	return true
}

// splitZCodeV1 normalises, in place, the live ZCode usage saved as /1: days, sessions' days and hourly
// sums. Sessions and hourly sums carry no parser, so they follow the rows: they are touched only
// when a /1 row was found, which is only the first load after the upgrade.
func (l *PerfLedger) splitZCodeV1() bool {
	old := false
	for i := range l.Rows {
		if r := &l.Rows[i]; r.Source == legacyZCodeSource && r.Origin == "" && r.Parser == parserZCodeV1 {
			splitZCodeKinds(&r.TokenKinds)
			r.Parser, old = ParserZCode, true
		}
	}
	if !old {
		return false
	}
	for i := range l.Sessions {
		if l.Sessions[i].Source == legacyZCodeSource {
			for j := range l.Sessions[i].Days {
				splitZCodeKinds(l.Sessions[i].Days[j].Kinds)
			}
		}
	}
	for i := range l.Hourly {
		if l.Hourly[i].Source == legacyZCodeSource {
			splitZCodeKinds(&l.Hourly[i].TokenKinds)
		}
	}
	return true
}

// splitZCodeImported: the same for imported history saved as /1.
func (l *ImportLedger) splitZCodeImported() {
	for i := range l.Rows {
		if r := &l.Rows[i]; r.Source == legacyZCodeSource && r.Parser == parserZCodeV1 {
			splitZCodeKinds(&r.TokenKinds)
			r.Parser = ParserZCode
		}
	}
}

// splitZCodeDaily: the long ledger's ZCode days (they carry no parser, so the ledger is stamped once).
func (l *LongLedger) splitZCodeDaily() {
	for i := range l.Rows {
		if l.Rows[i].Source == legacyZCodeSource {
			splitZCodeKinds(&l.Rows[i].TokenKinds)
		}
	}
}

// zcodeSessions: every session's folder and project, as readZCode joins them, and its title only while project
// labels are on (D470): with them off the title column is not selected.
func zcodeSessions(db *sql.DB, titles bool) ([]dbSession, error) {
	if !hasColumns(db, "session", "id", "directory") {
		return nil, nil
	}
	pid, title := "''", "''"
	if hasColumns(db, "session", "project_id") {
		pid = "COALESCE(project_id, '')"
	}
	if titles && hasColumns(db, "session", "title") {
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
