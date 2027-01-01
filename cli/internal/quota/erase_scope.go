// SPDX-License-Identifier: MIT
package quota

import (
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// ReadSchedulePath is where the engine's read schedule keeps a provider's failure count (P2-30,
// interaction spec #13). The record is derived from reads under the tool's grants, so every
// withdrawal erases it here, not only the running scheduler.
func ReadSchedulePath(cache, tool string) string {
	return filepath.Join(cache, "read-schedule", tool+".json")
}

// eraseReadSchedule removes tool's record; a record that cannot be removed is an error, so a
// withdrawal never reports success while it is on disk. The caller holds the reader lock. The reminder
// acknowledgements go with the readings of the withdrawn scope only ("" is the whole tool).
func eraseReadSchedule(cache, tool, scope string) error {
	if cache == "" || !consent.ValidTool(tool) {
		return nil
	}
	if err := forgetReminderReads(cache, tool, scope, nil); err != nil {
		return err
	}
	for _, path := range []string{ReadSchedulePath(cache, tool), readBeforePath(cache, tool)} {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	// A withdrawal also starts the never-read count again (first_read.go).
	return resetFirstRead(cache, tool, false)
}

// EraseAllReadSchedules drops every tool's record: a confirmed reset of the consent store makes
// the old epoch's reads mean nothing to the next grant.
func EraseAllReadSchedules(cache string) error {
	if cache == "" {
		return nil
	}
	// No reader lock: a reset is the recovery action and must not wait for a read; a read that
	// settles after it finds its grant stamp changed and leaves no record.
	return errors.Join(os.RemoveAll(filepath.Join(cache, "read-schedule")), os.RemoveAll(filepath.Join(cache, firstReadDir)), forgetReminderReads(cache, "", "", nil))
}

// eraseReadScheduleGuarded is eraseReadSchedule for a withdrawal that stores nothing else.
func eraseReadScheduleGuarded(p Paths, tool, scope string) error {
	unlock, err := consent.ReaderLockWait()
	if err != nil {
		return err
	}
	defer unlock()
	if err := p.eraseGuard.Check(); err != nil {
		return err
	}
	if scope == consent.ScopeCodexAccountUsageSavedLogin {
		if err := EraseCodexHolds(p.Cache); err != nil {
			return err
		}
	}
	return eraseReadSchedule(p.Cache, tool, scope)
}

// EraseScope is the engine's cleanup hook. It never reads tool credentials,
// starts a provider, or erases the independent shared request reservations.
func EraseScope(p Paths, scope string, forget bool) error {
	return EraseScopeGuarded(p, scope, forget, nil)
}

// EraseScopeGuarded is EraseScope for a retried obligation: guard is checked after the reader
// lock is held and before anything is deleted, so a retry whose authority lapsed (a confirmed
// reset, or a re-grant after the obligation was met) erases nothing (macrevb-1218-5).
func EraseScopeGuarded(p Paths, scope string, forget bool, guard consent.EraseGuard) error {
	p.eraseGuard = guard
	tool, path, ok := strings.Cut(scope, ".")
	if !ok || !consent.ValidScope(scope) {
		return errors.New("invalid scope")
	}
	if path == "local_history"+consent.QuotaOnlySuffix {
		return forgetTool(p, tool, false, false, consent.Local, scope)
	}
	if path == "local_history" {
		return forgetLocalHistory(p, tool)
	}
	d, known := consent.Definition(scope)
	if scope == consent.ScopeCodexAccountUsageSavedLogin {
		// macrev2-1493-6: unlike a refresh extension, Codex's saved sign-in produces a reading of
		// its own; a revoke withdraws it (codexCaptureAllowed) and Forget erases it.
		if !forget {
			return eraseReadScheduleGuarded(p, tool, scope)
		}
		unlock, err := consent.ReaderLockWait()
		if err != nil {
			return err
		}
		defer unlock()
		if err := p.eraseGuard.Check(); err != nil {
			return err
		}
		// Forget drops the never-read record too (#3001); a reading that stays records it again.
		if err := resetFirstRead(p.Cache, tool, true); err != nil {
			return err
		}
		observed := filepath.Join(p.Cache, "observed")
		if _, err := os.Stat(observed); errors.Is(err, os.ErrNotExist) {
			if err := forgetAdvice(p, tool); err != nil {
				return err
			}
			return eraseReadSchedule(p.Cache, tool, scope)
		} else if err != nil {
			return err
		}
		locks := []string{"codex-account.lock", "cycles.lock", "pace.lock"}
		release, ok := acquireCleanupLocks(p.Cache, observed, locks, historyLockWait)
		if !ok {
			return errors.New("readings busy; retry cleanup")
		}
		defer release()
		if err := p.eraseGuard.Check(); err != nil {
			return err
		}
		if err := eraseReadSchedule(p.Cache, tool, scope); err != nil {
			return err
		}
		if err := speed.EraseCodexHoldsLocked(p.Cache, func() error { return invalidateCodexHoldPeriod(p.Cache) }); err != nil {
			return err
		}
		if err := forgetCodexSavedLoginReading(p.Cache); err != nil {
			return err
		}
		if err := eraseCodexHistory(observed, scope); err != nil {
			return err
		}
		return forgetAdvice(p, tool)
	}
	if known && d.Requires != "" {
		// An extension scope stores nothing: its refreshed token lives only in memory and is
		// keyed to the grant generation, which this revoke changes. The read schedule's count is not.
		return eraseReadScheduleGuarded(p, tool, scope)
	}
	if !known {
		return forgetTool(p, tool, false, forget, "", scope)
	} // Erase established cache formats even after a reader retires.
	return forgetTool(p, tool, false, forget, d.Class, scope)
}

func forgetLocalHistory(p Paths, tool string) error {
	unlock, err := consent.ReaderLockWait()
	if err != nil {
		return err
	}
	defer unlock()
	if err := p.eraseGuard.Check(); err != nil {
		return err
	}
	// The proof may come from this local history. A tool that another grant still reads proves it again.
	if err := eraseReadBefore(p.Cache, tool); err != nil {
		return err
	}
	observed := filepath.Join(p.Cache, "observed")
	if _, err := os.Stat(observed); errors.Is(err, os.ErrNotExist) {
		if tool == "codex" {
			forgetCodexRollouts()
		}
		return forgetAdvice(p, tool)
	} else if err != nil {
		return err
	}
	var release func()
	var ok bool
	if tool == "claude" || tool == toolid.Codex {
		release, ok = lockQuotaHistoryForCleanup(p.Cache, true)
	} else {
		release, ok = speed.LockLedgersForCleanup(p.Cache)
	}
	if !ok {
		return errors.New("readings busy; retry cleanup")
	}
	defer release()
	if err := p.eraseGuard.Check(); err != nil {
		return err
	}
	if err := forgetReminderReads(p.Cache, tool, tool+".local_history", nil); err != nil {
		return err
	}
	// The projection cache has its own try-lock. If it is busy, leave the ledgers alone.
	if err := localusage.ForgetProductionHistoryLocked(p.Cache, tool); err != nil {
		return err
	}
	if tool == "codex" {
		forgetCodexRollouts()
	}
	if err := forgetLocalSpeedLedgers(p, tool); err != nil {
		return err
	}
	// Retired adapters can leave captures in the established cache namespace.
	// Remove those by validated tool ID even when no current parser owns them.
	entries, err := os.ReadDir(observed)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	for _, entry := range entries {
		if owner, valid := localusage.HistoryCacheTool(entry.Name()); valid && owner == tool {
			if err := os.Remove(filepath.Join(observed, entry.Name())); err != nil && !os.IsNotExist(err) {
				return err
			}
		}
	}
	if tool == "claude" {
		if err := os.Remove(filepath.Join(observed, "claude-code.json")); err != nil && !os.IsNotExist(err) {
			return err
		}
		if err := filterQuotaHistoryLedgers(observed, claudeLocalHistoryRow); err != nil {
			return err
		}
	}
	if tool == toolid.Codex {
		if err := eraseCodexHistory(observed, consent.ScopeCodexLocalHistory); err != nil {
			return err
		}
	}
	return forgetAdvice(p, tool)
}

// Caller holds ReaderLock and the speed ledger locks. perf.flock also guards the daily-long rollup.
func forgetLocalSpeedLedgers(p Paths, tool string) error {
	cache := p.Cache
	observed := filepath.Join(cache, "observed")
	if err := markHistoryCleared(cache, tool); err != nil {
		return err
	}
	if err := speed.ForgetAccountingLocked(cache, tool); err != nil {
		return err
	}
	legacy := speed.LegacyCursorSources(cache)
	for _, name := range []string{"speed.json", "perf.json", "daily-long.json", "imported.json"} {
		if err := filterCachedSource(filepath.Join(observed, name), name, tool, true, legacy); err != nil {
			return err
		}
	}
	return nil
}
