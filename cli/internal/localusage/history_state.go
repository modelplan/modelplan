// SPDX-License-Identifier: MIT
package localusage

import (
	"os"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Closed local-usage states beside the reader's own failure codes (historyAdmission, RefreshHistory).
const (
	// UsageNotOffered: ModelPlan has no local usage reader for the tool.
	UsageNotOffered = "not_offered"
	// UsageEmpty: the reader ran and the last 30 days hold no record.
	UsageEmpty = "empty"
	// UsageNotCounted: the reader has records, but the usage totals do not include them. The totals are summed from the
	// history ledgers alone (toolid.LedgerSources); a count adapter's records never enter them.
	UsageNotCounted = "not_counted"
)

// UsageState is the one answer to "what is there of this tool's local usage", for Settings and the cockpit alike (#2991).
// scopes are the admitted consent scopes. Empty means the totals speak for the tool: it feeds the history ledgers.
// It opens ModelPlan's own cache only, and only for an admitted scope.
func UsageState(cache, tool string, scopes []string, admission consent.Admission, now time.Time) string {
	scope := admission.State().ScopeFor(tool, consent.Local)
	if scope == "" {
		return UsageNotOffered
	}
	if _, adapter := historyDepths[tool]; !adapter {
		return ""
	}
	if !slices.Contains(scopes, scope) {
		if admission.Mode() == consent.Off {
			return "off"
		}
		return "consent_required"
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "stale"
	}
	root, access := ProductionHistoryAccessWithAdmission(home, tool, false, admission)
	result := ReadHistoryCache(cache, tool, access, now)
	if result.Availability == "stale" || result.Availability == "privacy_blocked" && len(access.Key) != 32 {
		// Allowed, and nothing read yet (the first read of a store that exists makes the profile key).
		// Only a store gets a read, so without one there is nothing to wait for (#3191).
		if HistoryToolRootLive(tool, root) {
			return "stale"
		}
		return "not_detected"
	}
	if result.Availability != "ok" && result.Availability != "partial" {
		return result.Availability
	}
	from := now.UTC().AddDate(0, 0, -29).Format("2006-01-02")
	inRange := func(row HistoryRow) bool { return row.Day == "" || row.Day >= from }
	if slices.ContainsFunc(result.Unallocated, inRange) || slices.ContainsFunc(result.Rows, inRange) {
		return UsageNotCounted
	}
	if result.Availability == "ok" {
		return UsageEmpty
	}
	return result.Availability
}
