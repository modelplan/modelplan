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
	for _, f := range []struct{ name, lock, last string }{
		{"cycles.json", "cycles.lock", "lastAt"},
		{"pace.json", "pace.lock", "lastObservedAt"},
	} {
		unlock, err := lockHistoryLedger(filepath.Join(observed, f.lock))
		if err != nil {
			return err
		}
		err = filterSavedLoginHistory(filepath.Join(observed, f.name), f.last)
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

// readHistoryLedger reads a ledger for filterSavedLoginHistory; a test replaces it to make a read
// fail.
var readHistoryLedger = readBounded

func filterSavedLoginHistory(path, lastKey string) error {
	b, status := readHistoryLedger(path, 4<<20)
	if status == "missing" {
		return nil
	}
	if status == "unreadable" {
		// macrevb-1569-1: a read that failed (permission, I/O) says nothing about the contents; the
		// ledger may be a valid one holding other tools' history. It stays byte for byte and the
		// cleanup obligation stays owed, so a retry filters it once it reads again.
		return errors.New("quota history unreadable; retry cleanup")
	}
	var doc map[string]json.RawMessage
	var version int
	var rows []map[string]json.RawMessage
	if status != "" || json.Unmarshal(b, &doc) != nil || json.Unmarshal(doc["schemaVersion"], &version) != nil || version != 1 ||
		(doc["cycles"] != nil && string(doc["cycles"]) != "null" && json.Unmarshal(doc["cycles"], &rows) != nil) {
		// The bytes were read (or the entry is not a regular file, or is over every reader's
		// limit) and no build can use them (history.Load and LoadPace ignore it), and it may hold
		// a saved-sign-in reading that cannot be told apart: it goes.
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	kept := make([]map[string]json.RawMessage, 0, len(rows))
	for _, row := range rows {
		if !savedLoginHistoryRow(row, lastKey) {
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

// savedLoginHistoryRow: a Codex row a saved-sign-in reading fed, or one that may have been (written
// before provenance was kept, last written once the saved-sign-in reader existed).
func savedLoginHistoryRow(row map[string]json.RawMessage, lastKey string) bool {
	var source string
	if json.Unmarshal(row["source"], &source) != nil || source != "codex" {
		return false
	}
	var feeds []string
	if raw := row["feeds"]; raw != nil && string(raw) != "null" && json.Unmarshal(raw, &feeds) != nil {
		return true
	}
	untracked := len(feeds) == 0
	for _, f := range feeds {
		if f == ProvenanceSavedLogin {
			return true
		}
		untracked = untracked || f == ProvenanceUnknown
	}
	if !untracked {
		return false
	}
	var last time.Time
	if json.Unmarshal(row[lastKey], &last) != nil {
		return true
	}
	return !last.Before(savedLoginReaderSince)
}
