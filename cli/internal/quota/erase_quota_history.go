// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/speed"
)

// AUD-01: the saved-sign-in reading feeds the derived quota-history ledgers (history.Observe:
// cycles.json and pace.json). Forget of codex.account_usage.saved_login erases what it left there
// too, under the same lock files the ledger writers take (history.lockNamed).

// savedLoginReaderSince: no build read Codex by its saved sign-in before #1493 was opened. A Codex
// row written before the ledgers kept provenance, and last written after this, may hold a
// saved-sign-in reading; one last written before cannot.
var savedLoginReaderSince = time.Date(2026, 12, 4, 14, 0, 0, 0, time.UTC)

// The first commit that could carry OAuth windows under the runtime scope (a262515f).
// A cycle that had already reset could never be carried across that boundary.
var mixedCodexWindowsSince = time.Date(2026, 12, 10, 15, 23, 54, 0, time.UTC)

const (
	historyLockStale = 10 * time.Second // as history.lockStale
	historyLockWait  = 3 * time.Second
)

// quotaHistoryLedgers: the derived quota-history ledgers, their writers' lock files and the key of
// a row's last reading.
var quotaHistoryLedgers = []struct{ name, lock, last string }{
	{"cycles.json", "cycles.lock", "lastAt"},
	{"pace.json", "pace.lock", "lastObservedAt"},
}

// lockQuotaHistoryForCleanup takes both quota-history locks before either ledger or its
// source capture changes. Claude local history also erases the speed and perf ledgers.
func lockQuotaHistoryForCleanup(cache string, includeSpeed bool) (func(), bool) {
	observed := filepath.Join(cache, "observed")
	locks := make([]func() (func(), bool), 0, len(quotaHistoryLedgers)+1)
	for _, ledger := range quotaHistoryLedgers {
		path := filepath.Join(observed, ledger.lock)
		locks = append(locks, func() (func(), bool) {
			return lockFile(path, time.Now(), historyLockStale)
		})
	}
	if includeSpeed {
		locks = append(locks, func() (func(), bool) { return speed.LockLedgersForCleanup(cache) })
	}
	return waitForCleanupLocks(historyLockWait, locks...)
}

// filterQuotaHistoryLedgers drops the selected rows and their provenance sidecars.
// The caller holds both ledger locks.
func filterQuotaHistoryLedgers(observed string, drop func(row map[string]json.RawMessage, lastKey string, feeds []string, malformed bool) bool) error {
	for _, f := range quotaHistoryLedgers {
		if err := filterQuotaHistoryRows(filepath.Join(observed, f.name), f.last, drop); err != nil {
			return err
		}
	}
	return nil
}

// readHistoryLedger reads a ledger or its sidecar for filterQuotaHistoryRows; a test replaces it to
// make a read fail.
var readHistoryLedger = readBounded

// savedLoginHistoryRow adapts the ledger's decoded evidence to the same
// provenance rule used when exposing history.
func savedLoginHistoryRow(row map[string]json.RawMessage, lastKey string, feeds []string, malformed bool) bool {
	var source string
	if json.Unmarshal(row["source"], &source) != nil || source != "codex" {
		return false
	}
	var last, reset time.Time
	_ = json.Unmarshal(row[lastKey], &last)
	_ = json.Unmarshal(row["resetsAt"], &reset)
	return malformed || CodexHistoryMayContainSavedLogin(last, reset, feeds)
}

// CodexHistoryMayContainSavedLogin classifies Codex quota history. A legacy
// runtime feed may have carried an OAuth window with its earlier timestamp.
// Treat it as ambiguous when it could still have been live on upgrade. New
// scope-isolated captures have their own runtime feed.
func CodexHistoryMayContainSavedLogin(last, reset time.Time, feeds []string) bool {
	untracked := len(feeds) == 0
	for _, f := range feeds {
		switch f {
		case ProvenanceSavedLogin:
			return true
		case "runtime":
			if (last.IsZero() || !last.Before(savedLoginReaderSince)) &&
				(reset.IsZero() || reset.After(mixedCodexWindowsSince)) {
				return true
			}
		case ProvenanceUnknown:
			untracked = true
		}
	}
	return untracked && (last.IsZero() || !last.Before(savedLoginReaderSince))
}
