// SPDX-License-Identifier: MIT
package localusage

import (
	"os"
	"path/filepath"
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

// SavedUsage checks the count adapters' retained profiles, including days
// outside the display window. It never looks at the tool's original logs.
func SavedUsage(cache string, admission consent.Admission) map[string]bool {
	saved := map[string]bool{}
	if cache == "" || admission.Mode() == consent.Off || os.Getenv("MODELPLAN_HISTORY") == "off" {
		return saved
	}
	state := admission.State()
	dir := filepath.Join(cache, "observed")
	files, err := os.ReadDir(dir)
	if err != nil {
		return saved
	}
	for _, file := range files {
		tool, valid := HistoryCacheTool(file.Name())
		if _, supported := historyDepths[tool]; !valid || !supported {
			continue
		}
		scope := state.ScopeFor(tool, consent.Local)
		if saved[scope] || admission.CleanupPending(scope) || admission.CleanupPending(tool) ||
			(!state.HistoryStopped(scope) && !state.AllowsScope(scope, admission.Mode())) {
			continue
		}
		path := filepath.Join(dir, file.Name())
		if tool == antigravityTool {
			profile, ok := loadAntigravityCache(path)
			if ok && state.CaptureAllowed(profile.Admission, scope) {
				saved[scope] = slices.ContainsFunc(profile.Rows, func(row HistoryRow) bool {
					return row.HistoryCounts.valid().known()
				})
			}
			continue
		}
		var profile historyState
		if !historyLoad(path, &profile, 8<<20) || profile.SchemaVersion != 1 ||
			!state.CaptureAllowed(profile.Admission, scope) {
			continue
		}
		for _, entry := range profile.Entries {
			if entry.HistoryCounts.valid().known() || entry.CostUSD != nil {
				saved[scope] = true
				break
			}
		}
	}
	return saved
}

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
