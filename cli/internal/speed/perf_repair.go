// SPDX-License-Identifier: MIT
package speed

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// UsageRepairReport contains only counters. A proven row can already be correct.
// Unverified rows have insufficient evidence or numbers outside the known migrations.
type UsageRepairReport struct {
	ProvenRows             int `json:"provenRows"`
	WrongRows              int `json:"wrongRows"`
	ProvenRequests         int `json:"provenRequests"`
	UnverifiedRows         int `json:"unverifiedRows"`
	UnverifiedImportedRows int `json:"unverifiedImportedRows"`
}

// repairRequest is one request of the repair's own read. raw holds a ZCode request's
// counters as the database has them, which is how releases up to v0.5.81 summed them;
// it lives only as long as the repair.
type repairRequest struct {
	dbRow
	raw TokenKinds
}

type repairSource struct {
	name, anchor string
	path         func(string) string
	read         func(*sql.DB, int64, int64, int64) ([]repairRequest, error)
}

var repairSources = []repairSource{
	{"opencode", openCodeAnchor, OpenCodeDB, func(db *sql.DB, from, through, since int64) ([]repairRequest, error) {
		rows, err := queryOpenCodeRows(db, false, `m.rowid > ? AND m.rowid <= ? AND CAST(json_extract(m.data, '$.time.created') AS INTEGER) >= ?`, from, through, since)
		requests := make([]repairRequest, len(rows))
		for i, r := range rows {
			requests[i].dbRow = r
		}
		return requests, err
	}},
	{"zcode", zcodeAnchor, ZCodeDB, func(db *sql.DB, from, through, since int64) ([]repairRequest, error) {
		rows, err := readZCodeRows(db, `mu.rowid > ? AND mu.rowid <= ? AND mu.started_at >= ?`, zcodeSessionID, from, through, since)
		if err != nil {
			return nil, err
		}
		raw, err := zcodeRawKinds(db, from, through)
		requests := make([]repairRequest, len(rows))
		for i, r := range rows {
			requests[i] = repairRequest{r, raw[r.rowid]}
		}
		return requests, err
	}},
}

// zcodeRawKinds reads the counters of the rows in (from, through] without splitting or clamping them.
func zcodeRawKinds(db *sql.DB, from, through int64) (map[int64]TokenKinds, error) {
	columns := []string{"rowid"}
	for _, name := range []string{"input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"} {
		if !hasColumns(db, "model_usage", name) {
			name = "NULL"
		}
		columns = append(columns, name)
	}
	rows, err := db.Query("SELECT "+strings.Join(columns, ", ")+" FROM model_usage WHERE rowid > ? AND rowid <= ?", from, through)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	raw := map[int64]TokenKinds{}
	for rows.Next() {
		var rowid int64
		var input, read, write sql.NullInt64
		if rows.Scan(&rowid, &input, &read, &write) != nil {
			continue // the usage read skips a row it cannot scan as well
		}
		raw[rowid] = TokenKinds{InputTokens: nullCount(input), CacheReadTokens: nullCount(read), CacheWriteTokens: nullCount(write)}
	}
	return raw, rows.Err()
}

// DryRunUsageRepair checks retained database-backed performance rows. It does
// not observe usage, advance cursors, persist a report or write a ledger.
func DryRunUsageRepair(cache, home string) (UsageRepairReport, error) {
	return usageRepair(cache, home, nil)
}

// ApplyUsageRepair publishes the counts before writing anything. Each affected
// aggregate is assigned its recomputed absolute value, so a retry is safe.
func ApplyUsageRepair(cache, home string, report func(UsageRepairReport) error) (UsageRepairReport, error) {
	if report == nil {
		return UsageRepairReport{}, errors.New("usage repair requires a dry-run report")
	}
	return usageRepair(cache, home, report)
}

func usageRepair(cache, home string, beforeWrite func(UsageRepairReport) error) (UsageRepairReport, error) {
	a := consent.Capture()
	allowed := func(source string) bool {
		_, _, ok := sourceAdmitted(a, source)
		return ok
	}
	if Off() || !slices.ContainsFunc(repairSources, func(s repairSource) bool { return allowed(s.name) }) {
		if beforeWrite != nil {
			return UsageRepairReport{}, beforeWrite(UsageRepairReport{})
		}
		return UsageRepairReport{}, nil
	}
	if beforeWrite != nil {
		unlockReaders, err := consent.ReaderLock()
		if err != nil {
			return UsageRepairReport{}, err
		}
		defer unlockReaders()
		unlock, ok := lock(cache, "perf.lock")
		if !ok {
			return UsageRepairReport{}, errors.New("saved usage is busy")
		}
		defer unlock()
	}
	live := func() bool {
		current := consent.Capture()
		return !Off() && a.Fence() == current.Fence() && a.Mode() == current.Mode()
	}
	if !live() {
		return UsageRepairReport{}, consent.ErrChanged
	}
	l, ok := loadPerf(cache)
	long, longOK := LoadLong(cache)
	if !ok || !longOK || l.zsplit || long.zsplit {
		return UsageRepairReport{}, errors.New("saved usage is unavailable")
	}
	l.admission, l.cleared = a, LoadCleared(cache)
	var report UsageRepairReport
	// The current import ledger has no database identity or request hashes.
	// Its aggregate numbers alone cannot authorize a rewrite.
	if allowed("zcode") && live() {
		imported, ok := LoadImported(cache)
		if !ok {
			return report, errors.New("imported usage is unavailable")
		}
		epoch := currentEpoch(a, "zcode")
		for _, row := range imported.Rows {
			if row.Source == "zcode" && sameEpoch(epoch, row.GrantEpoch) {
				report.UnverifiedImportedRows++
			}
		}
	}
	var validSources []func() bool
	for _, source := range repairSources {
		if allowed(source.name) && live() {
			if valid := l.planUsageRepair(&long, home, source, live, &report); valid != nil {
				validSources = append(validSources, valid)
			}
		}
	}
	if !live() {
		return UsageRepairReport{}, consent.ErrChanged
	}
	if beforeWrite == nil {
		return report, nil
	}
	if err := beforeWrite(report); err != nil || report.WrongRows == 0 {
		return report, err
	}
	perfBytes, err := repairBytes(l, maxFile)
	if err != nil {
		return report, err
	}
	longBytes, err := repairBytes(long, maxLongFile)
	if err != nil {
		return report, err
	}
	err = consent.Publish(a.Fence(), func() error {
		if !live() {
			return consent.ErrChanged
		}
		for _, valid := range validSources {
			if !valid() {
				return errors.New("source usage changed during verification")
			}
		}
		// Keep the evidence in perf.json available until its long roll-up
		// is correct. A second attempt accepts an already corrected roll-up.
		if !long.Since.IsZero() {
			if err := write(LongPath(cache), longBytes); err != nil {
				return err
			}
		}
		return write(PerfPath(cache), perfBytes)
	})
	return report, err
}

func repairBytes(ledger any, limit int) ([]byte, error) {
	b, err := json.Marshal(ledger)
	if err != nil || len(b)+1 > limit {
		return nil, errors.New("repaired usage exceeds its ledger limit")
	}
	return append(b, '\n'), nil
}

type repairCohort struct{ day, model string }

func (l *PerfLedger) planUsageRepair(long *LongLedger, home string, source repairSource, live func() bool, report *UsageRepairReport) func() bool {
	epoch := currentEpoch(l.admission, source.name)
	saved := map[repairCohort][]*PerfRow{}
	for i := range l.Rows {
		row := &l.Rows[i]
		if row.Source == source.name && row.Origin == "" && row.ObservedRequests > 0 && sameEpoch(epoch, row.GrantEpoch) {
			key := repairCohort{row.Day, row.Model}
			saved[key] = append(saved[key], row)
		}
	}
	if len(saved) == 0 {
		return nil
	}
	requests, valid := l.repairRequests(home, source, live)
	sessions := l.repairSessionCounts(source.name, epoch)
	changes := map[repairCohort][]repairRequest{}
	var patches []func()
	wrongRequests := 0
	for key, rows := range saved {
		group := requests[key]
		if len(rows) != 1 || len(group) != rows[0].ObservedRequests || !sameRepairSessions(group, sessions[key]) ||
			slices.ContainsFunc(l.Shed, func(d ShedDay) bool { return d.Source == source.name && key.day <= d.Day }) {
			report.UnverifiedRows += len(rows)
			continue
		}
		wrong, known := compareRepairUsage(*rows[0], group)
		if !known {
			report.UnverifiedRows++
			continue
		}
		if !wrong {
			report.ProvenRows++
			report.ProvenRequests += len(group)
			continue
		}
		row := rows[0]
		usage := sumRepairUsage(group)
		if !repairSlotsMatch(row, group) {
			report.UnverifiedRows++
			continue
		}
		patches = append(patches, func() {
			usage.apply(source.name, &row.ObservedOutputTokens, &row.TokenKinds)
			if source.name == "opencode" {
				row.Parser = ParserOpenCode
			}
		})
		changes[key] = group
		wrongRequests += len(group)
	}
	if len(changes) == 0 {
		return nil
	}
	derived, ok := l.planRepairViews(long, source.name, epoch, changes)
	if !ok {
		report.UnverifiedRows += len(changes)
		return nil
	}
	for _, apply := range append(patches, derived...) {
		apply()
	}
	report.WrongRows += len(changes)
	report.ProvenRows += len(changes)
	report.ProvenRequests += wrongRequests
	return valid
}

func (l *PerfLedger) repairSessionCounts(source string, epoch *GrantEpoch) map[repairCohort]map[string]int {
	counts := map[repairCohort]map[string]int{}
	for _, s := range l.Sessions {
		if s.Source != source || !sameEpoch(s.GrantEpoch, epoch) {
			continue
		}
		for _, day := range s.Days {
			key := repairCohort{day.Day, day.Model}
			if counts[key] == nil {
				counts[key] = map[string]int{}
			}
			counts[key][s.Key] += day.ObservedRequests
		}
	}
	return counts
}

func sameRepairSessions(requests []repairRequest, saved map[string]int) bool {
	counts := map[string]int{}
	for _, r := range requests {
		if r.session == "" {
			return false
		}
		counts[r.session]++
	}
	if len(counts) != len(saved) {
		return false
	}
	for key, count := range counts {
		if saved[key] != count {
			return false
		}
	}
	return true
}

func (l *PerfLedger) repairRequests(home string, source repairSource, live func() bool) (map[repairCohort][]repairRequest, func() bool) {
	if !live() || l.cleared.Newer {
		return nil, nil
	}
	path := source.path(home)
	key := source.name + ":" + fileKey(path)
	for other := range l.Stores {
		if other != key && strings.HasPrefix(other, source.name+":") {
			return nil, nil // aggregates can mix databases
		}
	}
	c := l.Stores[key]
	if c.Anchor == "" || c.RowID <= 0 || len(c.Seen) == 0 || c.Unread || c.More || c.ResetRow != 0 {
		return nil, nil
	}
	sig, file := dbSig(path), fileID(path)
	if sig == "" || sig != c.Sig || (c.File != "" && file != c.File) || !live() {
		return nil, nil
	}
	db, err := openRO(path)
	if err != nil {
		return nil, nil
	}
	defer db.Close()
	if anchor, err := anchorOf(db, source.anchor, c.RowID); err != nil || anchor != c.Anchor {
		return nil, nil
	}
	floor := l.Since
	if start := l.start(source.name); start.After(floor) {
		floor = start
	}
	byCohort := map[repairCohort][]repairRequest{}
	seen := map[string]bool{}
	// Older cursor evidence is pruned. Bound work to the tail and require
	// positive proof for every saved request, even if the database is sparse.
	for after := max(0, c.RowID-maxSeenRows); after < c.RowID; {
		if !live() {
			return nil, nil
		}
		through := after + min(dbBatch, c.RowID-after)
		rows, err := source.read(db, after, through, max(floor.UnixMilli(), c.Mark-dbLookback.Milliseconds()))
		if err != nil {
			return nil, nil
		}
		after = through
		for _, r := range rows {
			id, at := hashID(r.key), time.UnixMilli(r.start)
			model := clip(r.model)
			if r.start <= 0 || at.Before(floor) || r.end <= 0 || c.Seen[id] != r.start || model == "" ||
				slices.Contains(c.Pending, r.rowid) || r.linked && l.claudeCounts(r.dbRow) {
				continue
			}
			if seen[id] {
				return nil, nil // competing values for the same saved request
			}
			seen[id] = true
			if r.session != "" {
				r.session = fileKey(source.name + ":" + r.session)
			}
			key := repairCohort{day(at), model}
			byCohort[key] = append(byCohort[key], r)
		}
	}
	valid := func() bool { return dbSig(path) == sig && fileID(path) == file }
	if !valid() {
		return nil, nil
	}
	return byCohort, valid
}

type repairUsage struct {
	kinds             TokenKinds
	raw               TokenKinds // ZCode only: what releases up to v0.5.81 summed for the same requests
	output, oldOutput int64
}

func sumRepairUsage(requests []repairRequest) (u repairUsage) {
	for i, r := range requests {
		u.kinds.add(r.TokenKinds, i == 0)
		u.raw.add(r.raw, i == 0)
		u.output = sat(u.output, max(r.out, 0))
		classified := max(r.out, 0)
		for _, count := range []*int64{r.InputTokens, r.CacheReadTokens, r.CacheWriteTokens} {
			if count != nil {
				classified = sat(classified, *count)
			}
		}
		u.oldOutput = sat(u.oldOutput, max(r.out, 0))
		if r.TotalTokens != nil && *r.TotalTokens > classified {
			u.oldOutput = sat(u.oldOutput, *r.TotalTokens-classified)
		}
	}
	return u
}

func compareRepairUsage(saved PerfRow, requests []repairRequest) (wrong, known bool) {
	u := sumRepairUsage(requests)
	if !u.matches(saved.Source, saved.ObservedOutputTokens, &saved.TokenKinds) {
		return false, false
	}
	switch saved.Source {
	case "opencode":
		if saved.Parser == ParserOpenCode {
			return false, saved.ObservedOutputTokens == u.output && sameCount(saved.TotalTokens, u.kinds.TotalTokens)
		}
		return true, saved.Parser == parserOpenCodeV1 && saved.ObservedOutputTokens == u.oldOutput
	case "zcode":
		return !sameCount(saved.InputTokens, u.kinds.InputTokens), saved.Parser == ParserZCode
	}
	return false, false
}

// sameCount keeps an unknown count distinct from zero.
func sameCount(a, b *int64) bool {
	return a == b || a != nil && b != nil && *a == *b
}

// matches reports whether a saved sum describes the same version of its requests as the
// database does now. A nil k is a sum saved without token buckets: only its output can agree.
func (u repairUsage) matches(source string, out int64, k *TokenKinds) bool {
	if out != u.output && (source != toolid.OpenCodeSource || out != u.oldOutput) {
		return false
	}
	if k == nil {
		return true
	}
	// Releases up to v0.5.81 kept no total.
	if k.TotalTokens != nil && !sameCount(k.TotalTokens, u.kinds.TotalTokens) || !sameCount(k.ReasoningTokens, u.kinds.ReasoningTokens) {
		return false
	}
	sameCache := func(want TokenKinds) bool {
		return sameCount(k.CacheReadTokens, want.CacheReadTokens) && sameCount(k.CacheWriteTokens, want.CacheWriteTokens)
	}
	if source == "opencode" {
		return sameCache(u.kinds) && sameCount(k.InputTokens, u.kinds.InputTokens)
	}
	if k.InputTokens == nil || u.kinds.InputTokens == nil {
		return false
	}
	// input reports whether the saved input is the current sum (also what a repair leaves), or
	// what splitZCodeKinds left when it took the cache out of a saved sum once.
	input := func(saved TokenKinds) bool {
		splitZCodeKinds(&saved)
		return sameCount(k.InputTokens, u.kinds.InputTokens) || sameCount(k.InputTokens, saved.InputTokens)
	}
	// Those releases summed ZCode's counters raw, and the upgrade split that sum. Development builds
	// had already split each request, so the upgrade split their sum a second time.
	return sameCache(u.raw) && input(u.raw) || sameCache(u.kinds) && input(u.kinds)
}

// apply corrects a sum that matches. One saved without buckets gains none.
func (u repairUsage) apply(source string, out *int64, k *TokenKinds) {
	if source == "opencode" {
		*out = u.output
		if k != nil {
			k.TotalTokens = u.kinds.TotalTokens
		}
	} else if k != nil {
		k.InputTokens = u.kinds.InputTokens
	}
}
