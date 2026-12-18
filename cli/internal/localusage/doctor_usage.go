// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// CheckUsage runs the production history decoder with a fresh, in-memory
// checkpoint. The caller receives only session counts and observed model IDs.
func CheckUsage(ctx context.Context, home, tool string, now time.Time, admission consent.Admission) (int, []string, string) {
	if admission.CleanupPending(tool) || admission.CleanupPending(tool+".local_history") {
		return 0, nil, "SKIP"
	}
	root, access := ProductionHistoryAccessWithAdmission(home, tool, false, admission)
	if !access.Allowed || access.Privacy == consent.Off || !HistoryToolRootLive(tool, root) {
		return 0, nil, "SKIP"
	}
	if historyAdmission(tool, access) != "" {
		return 0, nil, "SKIP"
	}
	cutoff := now.AddDate(0, 0, -30)
	sessions, models := map[string]bool{}, map[string]bool{}
	status := ""
	if tool == antigravityTool {
		result := readAntigravityUsage(ctx, AntigravityDatabases(root), access, now, 30)
		status = result.Availability
		for _, session := range result.Sessions {
			if !session.ObservedAt.Before(cutoff) {
				sessions[session.SessionRef] = true
			}
		}
		for _, row := range result.Rows {
			if row.Model != "" {
				models[row.Model] = true
			}
		}
	} else {
		var state historyState
		result := refreshHistory(ctx, tool, root, "", access, now, nil, &state)
		status = result.Availability
		emit := func(entry historyStored) {
			if entry.At.IsZero() || entry.At.Before(cutoff) || entry.At.After(now) {
				return
			}
			if tool == "grok" && !historyGrokScopeEligible(state, entry) {
				return
			}
			if entry.diagnosticSession != "" {
				sessions[entry.diagnosticSession] = true
			}
			if entry.Model != "" {
				models[entry.Model] = true
			}
		}
		if tool == "copilot" {
			for _, entry := range reconcileCopilot(state.Entries) {
				emit(entry)
			}
		} else {
			for _, entry := range state.Entries {
				emit(entry)
			}
		}
	}
	if consent.Capture().Fence() != admission.Fence() {
		return 0, nil, "SKIP"
	}
	if status == "not_detected" || status == "consent_required" || status == "off" {
		return 0, nil, "SKIP"
	}
	result := ""
	if status != "ok" {
		result = "FAIL"
	}
	ids := make([]string, 0, len(models))
	for id := range models {
		ids = append(ids, id)
	}
	return len(sessions), ids, result
}
