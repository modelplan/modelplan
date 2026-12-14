// SPDX-License-Identifier: MIT
package speed

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// SourceCoverageFrom is the first local day from which the ledgers hold all of source's turns, or "" when they hold
// none (F03, D794). Each source has its own start; the earliest day of any source's data (the cockpit's dailyFrom) is
// not it:
//   - live rows start where the ledgers do (LongCoverage) and never before the source's current grant: the recorder
//     counts nothing of source before it (PerfLedger.start);
//   - imported rows of source (already admitted and guarded, ImportedRows) reach back to their first day, before the
//     grant, which is what the import is for;
//   - nothing counts from before the tool's last clear (Cleared), live or imported.
//
// A grant or clear inside a day leaves that day partial, so coverage starts on the next day.
func SourceCoverageFrom(live PerfView, imported []PerfRow, a consent.Admission, c Cleared, source string) string {
	from := ""
	if f := live.LongCoverage().From; f != nil {
		from = max(*f, wholeDayFrom(grantStart(a, source)))
	}
	for _, r := range imported {
		if r.Source == source && (from == "" || r.Day < from) {
			from = r.Day
		}
	}
	if from == "" {
		return ""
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
