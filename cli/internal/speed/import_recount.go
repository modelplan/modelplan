// SPDX-License-Identifier: MIT
package speed

import (
	"maps"
	"slices"
)

// The accounting versions of an imported span. 1 counts responses instead of turns' last usage. A
// writer of version 1 could keep a day's older row, because it could not read the day's logs, and add
// those logs to it later: their turns then counted twice. Nothing in the record says so, neither
// before nor after. A span of version 2 holds only days to which a retried log may be added.
const (
	responseAccounting = 1
	importAccounting   = 2
)

// importAccountingOf is the version an import of source writes. A database has no logs to retry, so
// its spans of version 1 are right as they are.
func importAccountingOf(source string) int {
	for _, id := range logSources {
		if id == source {
			return importAccounting
		}
	}
	return responseAccounting
}

// dayCount is what tells one reading of a day from another: a sum of milliseconds and tokens is
// hardly ever the same for different turns.
type dayCount struct {
	requests, turns int
	output, ms      int64
}

func (a dayCount) plus(b dayCount) dayCount {
	return dayCount{a.requests + b.requests, a.turns + b.turns, a.output + b.output, a.ms + b.ms}
}

// countDays sums the rows of main sessions by day.
func countDays(rows []PerfRow) map[string]dayCount {
	days := map[string]dayCount{}
	for i := range rows {
		if r := &rows[i]; !subagentImport(r) {
			days[r.Day] = days[r.Day].plus(dayCount{r.ObservedRequests, r.Turns, r.ObservedOutputTokens, r.TurnMs})
		}
	}
	return days
}

// planRecount reads a span of an older version again and settles it day by day (settle).
func (j *importJob) planRecount(c Span) bool {
	j.recount = !j.db && !c.From.IsZero() && c.AccountingVersion < importAccountingOf(j.source)
	if j.recount {
		j.again = &PerfLedger{}
	}
	return j.recount
}

// owedBefore: the span's record still owes this log, so its turns were not added to any day.
func (j *importJob) owedBefore(path string) bool {
	return slices.ContainsFunc(j.baseCoverage.Retry, func(r RetryFile) bool {
		return r.Key == RetryKey(path) || j.isRollout() && r.Key == RetryKey(otherRolloutEncoding(path))
	})
}

// settle decides which saved days a recount leaves alone, and takes them out of what it read. It
// replaces a day when it read at least as much, or when the saved day holds twice the turns of the logs
// that are no longer owed. A saved day that is larger for another reason has lost logs since, and its
// numbers are the better ones.
func (j *importJob) settle(saved []PerfRow) {
	mine := slices.DeleteFunc(slices.Clone(saved), func(r PerfRow) bool {
		return r.Source != j.source || !sameEpoch(r.GrantEpoch, j.epoch)
	})
	read, again := countDays(j.rows), countDays(j.again.Rows)
	j.keepDays = map[string]bool{}
	for d, old := range countDays(mine) {
		now, added := read[d], again[d]
		twice := now.plus(added)
		switch {
		case old.requests <= now.requests && old.turns <= now.turns:
		case added.ms > 0 && old.turns == twice.turns && old.ms == twice.ms:
		case added.output > 0 && old.requests == twice.requests && old.output == twice.output:
		default:
			j.keepDays[d] = true
		}
	}
	j.rows = slices.DeleteFunc(j.rows, func(r PerfRow) bool { return j.keepDays[r.Day] && !subagentImport(&r) })
	maps.DeleteFunc(j.projects, func(k importProjectKey, _ *ImportProject) bool { return j.keepDays[k.day] })
}
