// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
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

const historyLockWait = 3 * time.Second

// Percentage history uses exact scope names from its first version, so it
// needs neither a provenance sidecar nor the old ledgers' inference rules.
const (
	PercentLedgerFile = "percentages.json"
	PercentLedgerLock = "percentages.lock"
)

// Caller holds PercentLedgerLock. An empty scope forgets the whole tool.
func erasePercentHistory(observed, tool, scope string) error {
	return filterQuotaHistoryRows(filepath.Join(observed, PercentLedgerFile), "", func(row map[string]json.RawMessage, _ string, feeds []string, malformed bool) bool {
		var source string
		if json.Unmarshal(row["source"], &source) != nil {
			return true
		}
		return toolid.Canonical(source) == tool && (scope == "" || malformed || len(feeds) != 1 || feeds[0] == scope)
	})
}

// quotaHistoryLedgers: the derived quota-history ledgers, their writers' lock files and the key of
// a row's last reading.
var quotaHistoryLedgers = []struct{ name, lock, last string }{
	{"cycles.json", "cycles.lock", "lastAt"},
	{"pace.json", "pace.lock", "lastObservedAt"},
}

// lockQuotaHistoryForCleanup takes all quota-history locks before any ledger or its
// source capture changes. Claude local history also erases the speed and perf ledgers.
func lockQuotaHistoryForCleanup(cache string, includeSpeed bool) (func(), bool) {
	observed := filepath.Join(cache, "observed")
	locks := make([]func() (func(), bool), 0, len(quotaHistoryLedgers)+1)
	locks = append(locks, func() (func(), bool) {
		return consent.TryCacheLock(filepath.Join(observed, PercentLedgerLock))
	})
	for _, ledger := range quotaHistoryLedgers {
		path := filepath.Join(observed, ledger.lock)
		locks = append(locks, func() (func(), bool) {
			return consent.TryCacheLock(path)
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

func eraseCodexHistory(observed, scope string) error {
	return filterQuotaHistoryLedgers(observed, func(row map[string]json.RawMessage, lastKey string, feeds []string, malformed bool) bool {
		var source string
		if json.Unmarshal(row["source"], &source) != nil || source != toolid.Codex {
			return false
		}
		var last, reset time.Time
		_ = json.Unmarshal(row[lastKey], &last)
		_ = json.Unmarshal(row["resetsAt"], &reset)
		return malformed || CodexHistoryWithdrawn(last, reset, feeds, func(id string) bool { return scope == id })
	})
}

// CodexHistoryWithdrawn reports whether a withdrawn scope may have contributed to a cycle.
// Untracked readings could come from either established feed and, once available,
// saved login. Legacy runtime windows could also carry OAuth data across an upgrade.
func CodexHistoryWithdrawn(last, reset time.Time, feeds []string, withdrawn func(string) bool) bool {
	untracked := len(feeds) == 0
	var local, runtime, saved bool
	savedPossible := last.IsZero() || !last.Before(savedLoginReaderSince)
	for _, f := range feeds {
		switch f {
		case "local_history":
			local = true
		case ProvenanceCodexRuntime:
			runtime = true
		case ProvenanceSavedLogin:
			saved = true
		case "runtime":
			runtime = true
			saved = saved || savedPossible && (reset.IsZero() || reset.After(mixedCodexWindowsSince))
		default:
			untracked = true
		}
	}
	return (local || untracked) && withdrawn(consent.ScopeCodexLocalHistory) ||
		(runtime || untracked) && withdrawn(consent.ScopeCodexRuntimeUsage) ||
		(saved || untracked && savedPossible) && withdrawn(consent.ScopeCodexAccountUsageSavedLogin)
}
