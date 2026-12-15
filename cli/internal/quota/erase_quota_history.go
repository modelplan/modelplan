// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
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

// forgetSavedLoginQuotaHistory removes the Codex rows a saved-sign-in reading fed. Other tools'
// rows, and Codex rows fed only by the runtime or the session logs, stay. The caller holds the
// reader lock.
func forgetSavedLoginQuotaHistory(cache string) error {
	observed := filepath.Join(cache, "observed")
	if _, err := os.Stat(observed); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	return filterQuotaHistoryLedgers(observed, savedLoginHistoryRow)
}

// quotaHistoryLedgers: the derived quota-history ledgers, their writers' lock files and the key of
// a row's last reading.
var quotaHistoryLedgers = []struct{ name, lock, last string }{
	{"cycles.json", "cycles.lock", "lastAt"},
	{"pace.json", "pace.lock", "lastObservedAt"},
}

// filterQuotaHistoryLedgers drops the rows drop selects from both ledgers and their provenance
// sidecars, each under its writer's lock.
func filterQuotaHistoryLedgers(observed string, drop func(row map[string]json.RawMessage, lastKey string, feeds []string, malformed bool) bool) error {
	for _, f := range quotaHistoryLedgers {
		unlock, err := lockHistoryLedger(filepath.Join(observed, f.lock))
		if err != nil {
			return err
		}
		err = filterQuotaHistoryRows(filepath.Join(observed, f.name), f.last, drop)
		unlock()
		if err != nil {
			return err
		}
	}
	return nil
}

// lockHistoryLedger takes a ledger's lock file the way its writer does (history.lockNamed), waiting
// briefly for a writer to finish. A writer skips its reading while the lock is held.
func lockHistoryLedger(path string) (func(), error) {
	deadline := time.Now().Add(historyLockWait)
	for {
		if fi, err := os.Stat(path); err == nil && time.Since(fi.ModTime()) > historyLockStale {
			_ = os.Remove(path) // left behind by a killed process
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			f.Close()
			return func() { _ = os.Remove(path) }, nil
		}
		if !errors.Is(err, os.ErrExist) || time.Now().After(deadline) {
			return nil, errors.New("readings busy; retry cleanup")
		}
		time.Sleep(25 * time.Millisecond)
	}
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
