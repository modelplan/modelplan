// SPDX-License-Identifier: MIT
package speed

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// SourceCoverageFrom is the first local day from which the ledgers hold all of source's turns up to now, or "" when
// they do not (F03, D794). Each source has its own start; the earliest day of any source's data (the cockpit's
// dailyFrom) is not it:
//   - the live ledgers hold source's turns from liveStart: the latest of where they began (Since), the source's
//     current grant and the tool's last clear (the recorder counts nothing before any of them, PerfLedger.start);
//   - the import of source under its current grant covers its own span (ImportLedger.Coverage), which may lie before
//     the grant. It extends coverage back only when it reaches liveStart: the importer stops at the live ledger's
//     Since, not at the source's grant, so a span that ends earlier leaves a gap no ledger saw (macrevb-1813-1). It
//     bridges only to a liveStart at local midnight: ImportedRows drops a source's imported day once the source has a
//     live row on it, so an import ending at a mid-day liveStart loses that morning. Coverage then begins at the next
//     midnight (ruling 1813-r2; counting both halves of that day is follow-up usage-consent-day-undercount);
//   - after a size trim the retained start (LongCoverage) is the live start: an import that ends before it leaves the
//     trimmed days missing, so the range stays partial;
//   - nothing counts from before the tool's last clear, live or imported.
//
// A start inside a day leaves that day partial, so coverage begins on the next day; only a local-midnight start
// covers its own day (macrevb-1813-2).
func SourceCoverageFrom(live PerfView, imp ImportLedger, a consent.Admission, c Cleared, source string) string {
	f := live.LongCoverage().From
	if f == nil {
		return ""
	}
	since := live.Ledger.Since
	if live.longUsable() {
		since = live.Long.Since
	}
	start := since
	for _, b := range []time.Time{grantStart(a, source), c.floor(source)} {
		if b.After(start) {
			start = b
		}
	}
	from := max(*f, wholeDayFrom(since), wholeDayFrom(start))
	span, ok := imp.Coverage[source]
	// The live data the views still hold begins at the retained start from, not at the ledger's Since: after a size
	// trim the days between are gone, so an import must reach from, not Since, to bridge (D794).
	if t, err := time.ParseInLocation("2006-01-02", *f, time.Local); err == nil {
		if r := dayStart(t); r.After(start) {
			start = r
		}
	}
	bridge := dayStart(start).Equal(start.UTC()) // only a midnight live start: see above
	if epoch := currentEpoch(a, source); bridge && ok && epoch != nil && sameEpoch(span.Epoch, epoch) && !span.From.IsZero() && !span.Through.Before(start) {
		if d := wholeDayFrom(span.From); d < from {
			from = d
		}
	}
	return max(from, wholeDayFrom(c.floor(source)))
}

// CostCoverageFrom is the first local day from which the rows Costs prices still hold all of source's live use, or ""
// when none was lost. perf.json has its own size limit and sheds its oldest rows sooner than the long ledger, which is
// rolled up before that (observePerf), so a range the long ledger covers can have lost part of its cost rows (AUD-03).
// The ledger names the newest day each source lost a row of (PerfLedger.Shed). One trimmed before it did so is compared
// with the long ledger.
// Only the oldest rows are shed, of every source together: a day after the oldest one kept is whole. That day and
// everything before it is whole only while the rows still hold what the long ledger counted. A source priced from its
// responses (accounting.go) does not use these rows.
func CostCoverageFrom(live PerfView, source string) string {
	for _, r := range live.Ledger.UsageRows {
		if r.Source == source {
			return ""
		}
	}
	lost := ""
	for _, s := range live.Ledger.Shed {
		if s.Source == source {
			lost = s.Day
		}
	}
	oldest, held := "", map[string]int{}
	for i := range live.Ledger.Rows {
		r := &live.Ledger.Rows[i]
		if oldest == "" || r.Day < oldest {
			oldest = r.Day
		}
		if r.Source == source {
			held[r.Day] += r.ObservedRequests
		}
	}
	counted := map[string]int{}
	for _, r := range live.Long.Rows {
		if live.longUsable() && r.Source == source && (oldest == "" || r.Day <= oldest) {
			counted[r.Day] += r.ObservedRequests
		}
	}
	for d, n := range counted {
		if n > held[d] && d > lost {
			lost = d
		}
	}
	if lost == "" {
		return ""
	}
	return nextDay(lost)
}

// wholeDayFrom: the first local day that lies wholly at or after t ("" for no boundary).
func wholeDayFrom(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	if dayStart(t).Equal(t.UTC()) {
		return day(t)
	}
	return nextDay(day(t))
}
