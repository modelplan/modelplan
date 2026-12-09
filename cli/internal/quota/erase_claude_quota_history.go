// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// PRIV-09: the Claude Code status line (claude.local_history) feeds the derived quota-history ledgers
// (history.Observe: cycles.json and pace.json). Forget of that scope erases what it left there, under
// the ledger writers' lock files, as AUD-01 does for Codex's saved sign-in (erase_quota_history.go).

// forgetClaudeLocalQuotaHistory removes the claude-code rows a status-line reading fed. Rows of other
// tools, and claude-code rows fed only by another scope (Claude's saved-login reader), stay. The caller
// holds the reader lock.
func forgetClaudeLocalQuotaHistory(cache string) error {
	observed := filepath.Join(cache, "observed")
	if _, err := os.Stat(observed); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	for _, f := range []struct{ name, lock string }{{"cycles.json", "cycles.lock"}, {"pace.json", "pace.lock"}} {
		unlock, err := lockHistoryLedger(filepath.Join(observed, f.lock))
		if err != nil {
			return err
		}
		err = filterQuotaHistoryRows(filepath.Join(observed, f.name), claudeLocalHistoryRow)
		unlock()
		if err != nil {
			return err
		}
	}
	return nil
}

// errUnreadableQuotaLedger: a ledger exists but could not be read now; the cleanup is retried.
var errUnreadableQuotaLedger = errors.New("quota history unreadable; retry cleanup")

// filterQuotaHistoryRows rewrites a quota-history ledger without the rows drop selects. A ledger that
// was read and no build can parse (history.Load and LoadPace ignore it) may hold such rows that cannot
// be told apart: it goes, as in filterSavedLoginHistory. One that could not be read stays, and the
// cleanup is retried.
func filterQuotaHistoryRows(path string, drop func(map[string]json.RawMessage) bool) error {
	b, status := readHistoryLedger(path, 4<<20)
	if status == "missing" {
		return nil
	}
	if status == "unreadable" {
		// macrevb-1569-1, macrevb-1583-2: a read that failed (permission, I/O) says nothing about the
		// contents; the ledger may be a valid one holding other tools' history. It stays byte for byte
		// and the cleanup obligation stays owed, so a retry filters it once it reads again.
		return errUnreadableQuotaLedger
	}
	var doc map[string]json.RawMessage
	var version int
	var rows []map[string]json.RawMessage
	if status != "" || json.Unmarshal(b, &doc) != nil || json.Unmarshal(doc["schemaVersion"], &version) != nil || version != 1 ||
		(doc["cycles"] != nil && string(doc["cycles"]) != "null" && json.Unmarshal(doc["cycles"], &rows) != nil) {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	kept := make([]map[string]json.RawMessage, 0, len(rows))
	for _, row := range rows {
		if !drop(row) {
			kept = append(kept, row)
		}
	}
	if len(kept) == len(rows) {
		return nil
	}
	doc["cycles"], _ = json.Marshal(kept)
	out, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	return writeAtomic(path, append(out, '\n'))
}

// claudeLocalHistoryRow: a claude-code row a status-line reading fed, or one that may have been. The
// status line has fed these ledgers since they began, so a row written before provenance was kept
// (no feeds, or "unknown" first) goes whatever its date; a row fed only by another scope stays.
func claudeLocalHistoryRow(row map[string]json.RawMessage) bool {
	var source string
	if json.Unmarshal(row["source"], &source) != nil || source != "claude-code" {
		return false
	}
	var feeds []string
	if raw := row["feeds"]; raw != nil && string(raw) != "null" && json.Unmarshal(raw, &feeds) != nil {
		return true
	}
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
