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
//     Since, not at the source's grant, so a span that ends earlier leaves a gap no ledger saw (macrevb-1813-1);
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
	if epoch := currentEpoch(a, source); ok && epoch != nil && sameEpoch(span.Epoch, epoch) && !span.From.IsZero() && !span.Through.Before(start) {
		if d := wholeDayFrom(span.From); d < from {
			from = d
		}
	}
	return max(from, wholeDayFrom(c.floor(source)))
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
