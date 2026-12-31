// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"slices"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// PerfReadMemo reuses the engine's decoded ledger and response rollup while
// the ledgers and clear watermark have the same file identity, size and
// modification time. Writers replace them atomically. Each result is filtered
// under current admission.
type PerfReadMemo struct {
	mu     sync.Mutex
	cache  string
	fence  consent.Fence
	mode   string
	files  [5]os.FileInfo
	ledger PerfLedger
	saved  map[string]bool
	valid  bool
}

func (m *PerfReadMemo) Read(cache string, admission consent.Admission, now time.Time) PerfView {
	view, _ := m.ReadWithHistory(cache, admission, now)
	return view
}

// ReadWithHistory also reports which scopes have saved usage. Only the presence
// bit survives a stop. The view still requires current permission for every row.
func (m *PerfReadMemo) ReadWithHistory(cache string, admission consent.Admission, now time.Time) (PerfView, map[string]bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if cache == "" || Off() || admission.Mode() == consent.Off {
		m.valid = false
		m.ledger = PerfLedger{}
		m.saved = nil
		return PerfView{}, nil
	}
	paths := [5]string{PerfPath(cache), accountingPath(cache), ClearedPath(cache), ImportPath(cache), LongPath(cache)}
	files, cacheable := perfFileInfo(paths)
	ledger, ok := m.ledger, m.valid
	if !ok || !cacheable || m.cache != cache || m.fence != admission.Fence() ||
		m.mode != admission.Mode() || !samePerfFiles(m.files, files) {
		m.valid = false
		m.ledger = PerfLedger{}
		ledger, ok = LoadPerf(cache)
		m.saved = savedHistory(cache, admission, ledger)
		// The engine's Today projection only needs these aggregates and rows.
		// Keep no ledger cursors, project maps or file enumeration state.
		ledger = PerfLedger{SchemaVersion: ledger.SchemaVersion, Since: ledger.Since,
			Rows: ledger.Rows, UsageRows: ledger.UsageRows, UsageSessions: ledger.UsageSessions, usageScans: ledger.usageScans, Live: ledger.Live, Sessions: ledger.Sessions}
		if after, complete := perfFileInfo(paths); ok && cacheable && complete && samePerfFiles(files, after) {
			m.cache, m.fence, m.mode = cache, admission.Fence(), admission.Mode()
			m.files, m.ledger, m.valid = files, ledger, true
		}
	}
	return (PerfView{Ledger: ledger, OK: ok, Recording: true, Now: now}).Admitted(admission), m.saved
}

func savedHistory(cache string, admission consent.Admission, ledger PerfLedger) map[string]bool {
	state := admission.State()
	saved := map[string]bool{}
	eligible := func(source string) bool {
		scope := toolid.LocalHistoryScope(source)
		return scope != "" && !admission.CleanupPending(scope) && !admission.CleanupPending(toolid.LedgerTool(source)) &&
			(state.HistoryStopped(scope) || state.AllowsScope(scope, admission.Mode()))
	}
	record := func(rows []PerfRow) {
		for _, row := range rows {
			scope := toolid.LocalHistoryScope(row.Source)
			if saved[scope] || row.ObservedRequests <= 0 || !eligible(row.Source) {
				continue
			}
			epoch := &GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: state.Revoked[scope]}
			if sameEpoch(row.GrantEpoch, epoch) {
				saved[scope] = true
			}
		}
	}
	record(ledger.Rows)
	record(ledger.UsageRows)
	if imported, ok := LoadImported(cache); ok {
		record(imported.Rows)
	}
	// Long-term daily totals carry no grant stamp. Forget clears them under
	// the ledger lock and advances the tool's clear watermark.
	if long, ok := LoadLong(cache); ok {
		cleared := LoadCleared(cache)
		for _, row := range slices.Concat(long.Rows, long.Subagents) {
			scope := toolid.LocalHistoryScope(row.Source)
			if !saved[scope] && row.ObservedRequests > 0 && eligible(row.Source) &&
				row.Day >= wholeDayFrom(cleared.floor(row.Source)) {
				saved[scope] = true
			}
		}
	}
	return saved
}

func perfFileInfo(paths [5]string) (files [5]os.FileInfo, cacheable bool) {
	for i, path := range paths {
		info, err := os.Stat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() {
			return files, false
		}
		files[i] = info
	}
	return files, true
}

func samePerfFiles(a, b [5]os.FileInfo) bool {
	for i, prior := range a {
		current := b[i]
		if prior == nil && current == nil {
			continue
		}
		if prior == nil || current == nil || !os.SameFile(prior, current) ||
			prior.Size() != current.Size() || !prior.ModTime().Equal(current.ModTime()) || prior.Mode() != current.Mode() {
			return false
		}
	}
	return true
}
