// SPDX-License-Identifier: MIT
package consent

import (
	"maps"
	"slices"
	"time"
)

// Admission is the immutable permission input for one snapshot attempt. Copies
// share no mutable permission state with callers. Live generation checks remain
// separate: this value never makes a revoked reader or publication valid.
type Admission struct {
	state State
	mode  string
}

func Capture() Admission {
	state, mode := Current()
	return NewAdmission(state, mode)
}

func NewAdmission(state State, mode string) Admission {
	switch mode {
	case Automatic, Passive, Off:
	default:
		mode = Off
	}
	return Admission{state: permissionCopy(state), mode: mode}
}

// State returns a detached copy for projection adapters. Receipts and hints are
// intentionally excluded: they are mutation metadata, not admission facts.
func (a Admission) State() State { return permissionCopy(a.state) }
func (a Admission) CleanupPending(id string) bool {
	return a.state.cleanupPending[id] || a.state.cleanupPending[quotaCleanupID(id)]
}
func (a Admission) Fence() Fence       { return a.state.Fence() }
func (a Admission) Generation() uint64 { return a.state.Generation }
func (a Admission) Mode() string {
	if a.mode == "" {
		return Off
	}
	return a.mode
}
func (a Admission) Allows(tool, class string) bool {
	return a.state.Allows(tool, class, a.Mode())
}
func (a Admission) KeychainStatus(tool string) string {
	return a.state.KeychainStatus(tool, a.Mode())
}

func (a Admission) ScopeKeychainStatus(scope string) string {
	return a.state.ScopeKeychainStatus(scope, a.Mode())
}

func permissionCopy(state State) State {
	copy := State{SchemaVersion: state.SchemaVersion, Generation: state.Generation, ReadingGeneration: state.ReadingGeneration, StoreEpoch: state.StoreEpoch, RequireConsent: state.RequireConsent, Revoked: map[string]uint64{}, Scopes: make(map[string]Record, len(state.Scopes)), Privacy: state.Privacy, Tools: make(map[string]Record, len(state.Tools))}
	if state.RetainedGeneration != nil {
		retained := *state.RetainedGeneration
		copy.RetainedGeneration = &retained
	}
	copy.NeedsConsent = maps.Clone(state.NeedsConsent)
	copy.CookieCleanup = maps.Clone(state.CookieCleanup)
	copy.AllowedGenerations = maps.Clone(state.AllowedGenerations)
	copy.cleanupPending = maps.Clone(state.cleanupPending)
	if len(state.Requests) > 0 && copy.cleanupPending == nil {
		copy.cleanupPending = make(map[string]bool)
	}
	for _, receipt := range state.Requests {
		for _, id := range receipt.PendingForget {
			copy.cleanupPending[id] = true
		}
	}
	copy.disconnectPending = slices.Clone(state.disconnectPending)
	if receipt, ok := state.Requests[ReceiptKey(state.StoreEpoch, disconnectReceiptID)]; ok {
		copy.disconnectPending = slices.Clone(receipt.PendingForget)
	}
	for scope, generation := range state.Revoked {
		copy.Revoked[scope] = generation
	}
	for id, record := range state.Scopes {
		copy.Scopes[id] = cloneRecord(record)
	}
	for id, record := range state.Tools {
		copy.Tools[id] = cloneRecord(record)
	}
	return copy
}

// BuildStable fences the complete publication, including projections built
// after the reader report. A changed generation discards the entire result and
// retries once. The second change calls failClosed with the newest permission
// input; the caller retains only declarations and marks publication pending.
// Neither callback may print a result: only the returned value is publishable.
func BuildStable[T any](build func(Admission) T, failClosed func(Admission) T) T {
	for attempt := 0; attempt < 2; attempt++ {
		admission := Capture()
		result := build(admission)
		if CurrentFence(admission.state.Fence()) {
			return result
		}
	}
	return failClosed(Capture())
}

func cloneRecord(record Record) Record {
	record.Profiles = append([]string(nil), record.Profiles...)
	if record.DeniedSources != nil {
		m := map[string]bool{}
		for k, v := range record.DeniedSources {
			m[k] = v
		}
		record.DeniedSources = m
	}
	return record
}

// AnyCleanupPending is true while some committed Deny or Forget still owes erasure.
func (a Admission) AnyCleanupPending() bool { return len(a.state.cleanupPending) > 0 }

// ScopeGrant reads one scope's admission facts without copying the state: whether the scope is
// allowed in this mode, the store epoch, the scope's revoke watermark and when it was allowed.
// It is State().AllowsScope and friends for a per-row caller (speed's grant epoch).
func (a Admission) ScopeGrant(scope string) (allowed bool, storeEpoch string, revoked uint64, at time.Time) {
	return a.state.AllowsScope(scope, a.Mode()), a.state.StoreEpoch, a.state.Revoked[scope], a.state.Scopes[scope].At
}
