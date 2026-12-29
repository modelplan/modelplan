// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"errors"
	"os"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// PRIV-09: the Claude Code status line (claude.local_history) feeds the derived quota-history ledgers
// (history.Observe: cycles.json and pace.json). Forget of that scope erases what it left there, under
// the ledger writers' lock files, as AUD-01 does for Codex's saved sign-in (erase_quota_history.go).

// errUnreadableQuotaLedger: a ledger exists but could not be read now; the cleanup is retried.
var errUnreadableQuotaLedger = errors.New("quota history unreadable; retry cleanup")

// filterQuotaHistoryRows rewrites a quota-history ledger without the rows drop selects, and its
// provenance sidecar (ledger_feeds.go) with only the entries of the rows kept. A ledger that was
// read and no build can parse (history.Load and LoadPace ignore it) may hold such rows that cannot be
// told apart: it goes, with its sidecar. One that could not be read stays, and the cleanup is
// retried; so does everything when the sidecar could not be read.
//
// drop gets each row's provenance: the sidecar's entry for the row's identity and last reading
// (lastKey) when there is one, which survives an older build's rewrite, else the row's own feeds;
// malformed when those are not a list of names.
func filterQuotaHistoryRows(path, lastKey string, drop func(row map[string]json.RawMessage, lastKey string, feeds []string, malformed bool) bool) error {
	sidecar := LedgerFeedsPath(path)
	entries, sideStatus := LoadLedgerFeeds(sidecar)
	if sideStatus == "unreadable" {
		return errUnreadableQuotaLedger
	}
	b, status := readHistoryLedger(path, 4<<20)
	if status == "missing" {
		return WriteLedgerFeeds(sidecar, nil) // an orphan: its rows are gone
	}
	if status == "unreadable" {
		// macrevb-1569-1, macrevb-1583-2: a read that failed (permission, I/O) says nothing about the
		// contents; the ledger may be a valid one holding other tools' history. It stays byte for byte
		// and the cleanup obligation stays owed, so a retry filters it once it reads again.
		return errUnreadableQuotaLedger
	}
	var doc map[string]json.RawMessage
	var version int
	var rows, days []map[string]json.RawMessage
	if status != "" || json.Unmarshal(b, &doc) != nil || json.Unmarshal(doc["schemaVersion"], &version) != nil || version != 1 ||
		(doc["days"] != nil && json.Unmarshal(doc["days"], &days) != nil) ||
		(doc["cycles"] != nil && string(doc["cycles"]) != "null" && json.Unmarshal(doc["cycles"], &rows) != nil) {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return WriteLedgerFeeds(sidecar, nil)
	}
	kept := make([]map[string]json.RawMessage, 0, len(rows))
	var keptFeeds []LedgerFeed
	ids, readable := make([]LedgerFeed, len(rows)), make([]bool, len(rows))
	for i, row := range rows {
		ids[i], readable[i] = ledgerRowFeed(row, lastKey)
	}
	for i, row := range rows {
		id, ok := ids[i], readable[i]
		var feeds []string
		if ok {
			feeds = MatchLedgerFeed(entries, ids, id)
		}
		feeds, malformed := historyRowFeeds(row, feeds)
		if drop(row, lastKey, feeds, malformed) {
			continue
		}
		kept = append(kept, row)
		if ok && len(feeds) > 0 {
			id.Feeds = feeds
			keptFeeds = append(keptFeeds, id)
		}
	}
	// Daily entries keep provenance inline. Older writers that strip fields
	// from cycles discard the entire days array, so it needs no sidecar.
	keptDays := make([]map[string]json.RawMessage, 0, len(days))
	for _, row := range days {
		feeds, malformed := historyRowFeeds(row, nil)
		if !drop(row, lastKey, feeds, malformed) {
			keptDays = append(keptDays, row)
		}
	}
	if len(keptDays) != len(days) {
		doc["days"], _ = json.Marshal(keptDays)
	}
	if len(kept) != len(rows) {
		doc["cycles"], _ = json.Marshal(kept)
	}
	if len(kept) != len(rows) || len(keptDays) != len(days) {
		out, err := json.Marshal(doc)
		if err != nil {
			return err
		}
		if err := writeAtomic(path, append(out, '\n')); err != nil {
			return err
		}
	}
	// The sidecar keeps only what describes a kept row; an entry of a dropped row (its identity and
	// reset are that scope's history), an orphan, or a sidecar this build cannot read goes.
	if sideStatus == "missing" && len(keptFeeds) == 0 {
		return nil
	}
	return WriteLedgerFeeds(sidecar, keptFeeds)
}

func historyRowFeeds(row map[string]json.RawMessage, matched []string) ([]string, bool) {
	if matched != nil || row["feeds"] == nil {
		return matched, false
	}
	var feeds []string
	if json.Unmarshal(row["feeds"], &feeds) != nil {
		return nil, true
	}
	return feeds, false
}

// claudeLocalHistoryRow: a claude-code row a status-line reading fed, or one that may have been. The
// status line has fed these ledgers since they began, so a row written before provenance was kept
// (no feeds, or "unknown" first) goes whatever its date; a row fed only by another scope stays.
func claudeLocalHistoryRow(row map[string]json.RawMessage, _ string, feeds []string, malformed bool) bool {
	var source string
	if json.Unmarshal(row["source"], &source) != nil || source != "claude-code" {
		return false
	}
	return malformed || ClaudeHistoryMayContainLocal(feeds)
}

// ClaudeHistoryMayContainLocal: a claude-code history row with these feeds may hold status-line
// readings. Forget erases such rows and a withdrawn scope hides them.
func ClaudeHistoryMayContainLocal(feeds []string) bool {
	if len(feeds) == 0 {
		return true
	}
	for _, f := range feeds {
		if f == "local_history" || f == ProvenanceUnknown {
			return true
		}
	}
	return false
}

// Before the saved-login reader stamped its windows, its feed was "other".
// A row with no provenance could have come from either Claude reader.
func ClaudeHistoryMayContainSavedLogin(feeds []string) bool {
	for _, feed := range feeds {
		if feed != "local_history" {
			return true
		}
	}
	return len(feeds) == 0
}

func claudeSavedLoginRow(row map[string]json.RawMessage, _ string, feeds []string, malformed bool) bool {
	var source string
	return json.Unmarshal(row["source"], &source) == nil && source == toolid.ClaudeCodeSource &&
		(malformed || ClaudeHistoryMayContainSavedLogin(feeds))
}
