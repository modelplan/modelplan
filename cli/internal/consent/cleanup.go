// SPDX-License-Identifier: MIT
package consent

import (
	"slices"
	"sort"
	"strings"
	"time"
)

// EraseGuard fences one erasure at the point of deletion (macrevb-1218-5). An eraser calls it
// after it has taken the reader lock, which every private capture holds while it commits, and
// erases nothing unless it returns nil. While the eraser keeps the reader lock no capture can
// land, so whatever it then deletes predates the check. A nil guard means the caller already
// holds the consent lock (a foreground Deny or Forget finalizing its own commit).
type EraseGuard func() error

// Check runs the guard; a nil guard always passes.
func (g EraseGuard) Check() error {
	if g == nil {
		return nil
	}
	return g()
}

// Eraser is a fenced erasure hook: it must call guard.Check under the reader lock before each
// destructive step and stop when it fails.
type Eraser func(scope string, forget bool, guard EraseGuard) error

// disconnectReceiptID is reserved like owedReceiptID. Keep standalone cleanup
// separate so each erasure knows which disconnect asked for it (Receipt.RevokedAt).
// Only a finished erasure retires it: a new grant never does. Until then the tool is not
// admitted (State.owedErasures), so a late erasure finds nothing recorded after that grant.
var disconnectReceiptID = strings.Repeat("~", 129) + "disconnect"

func (s *State) clearDisconnectCleanup(tool string) {
	key := ReceiptKey(s.StoreEpoch, disconnectReceiptID)
	receipt := s.Requests[key]
	receipt.PendingForget = slices.DeleteFunc(receipt.PendingForget, func(id string) bool { return id == tool })
	delete(receipt.RevokedAt, tool)
	if len(receipt.PendingForget) == 0 {
		delete(s.Requests, key)
	} else {
		s.Requests[key] = receipt
	}
}

// QueueDisconnectCleanup records cleanup in the same transaction as the tool denial, after it.
func (s *State) QueueDisconnectCleanup(tool string) {
	if s.StoreEpoch == "" {
		s.StoreEpoch = newEpoch()
	}
	if s.Requests == nil {
		s.Requests = map[string]Receipt{}
	}
	key := ReceiptKey(s.StoreEpoch, disconnectReceiptID)
	receipt := owe(s.Requests[key], tool, false)
	receipt.RequestHash, receipt.Result = owedReceiptHash, []byte(`{}`)
	if receipt.RevokedAt == nil {
		receipt.RevokedAt = map[string]time.Time{}
	}
	receipt.RevokedAt[tool] = s.Tools[tool].At
	s.Requests[key] = receipt
}

// owedErasures lists the tools and scopes whose committed Deny, Forget or Disconnect still owes
// erasure; nil when there is none. A whole tool in it is not admitted, whatever was granted since:
// what its late erasure deletes is then all from before that grant, and nothing recorded under the
// grant is lost. This does not hold for a single scope in it: that one is admitted as soon as it is
// granted again. Its captures from before the denial stay hidden by their stamp (CaptureAllowed).
func (s State) owedErasures() map[string]bool {
	if s.Requests == nil {
		return s.owed // a permissionCopy carries no receipts
	}
	var owed map[string]bool
	for _, receipt := range s.Requests {
		for _, id := range receipt.PendingForget {
			if owed == nil {
				owed = map[string]bool{}
			}
			owed[id] = true
		}
	}
	return owed
}

// HistoryBoundary is the time through which an erasure of the whole tool clears its history: now,
// or, when the tool was granted again before its disconnect's erasure could run, that disconnect.
// The tool's own logs written since then stay countable, as they would after a prompt erasure.
func HistoryBoundary(tool string, now time.Time) time.Time {
	s, err := loadAuthoritative(Path())
	if err != nil || !s.Tools[tool].Allowed {
		return now
	}
	if at := s.Requests[ReceiptKey(s.StoreEpoch, disconnectReceiptID)].RevokedAt[tool]; !at.IsZero() && at.Before(now) {
		return at
	}
	return now
}

// FinishDisconnectCleanup clears the standalone obligation only for the denial that
// was just erased. Updating cleanup metadata does not invalidate other readings.
func FinishDisconnectCleanup(file, tool string, revokedAt time.Time) error {
	unlock, err := lockConsent(file)
	if err != nil {
		return err
	}
	defer unlock()
	state, err := loadLocked(file)
	if err != nil {
		return err
	}
	if err := state.CheckDisconnectRevocation(tool, revokedAt); err != nil {
		return err
	}
	state.clearDisconnectCleanup(tool)
	record := state.Tools[tool]
	record.BrowserCookieCache = false
	state.Tools[tool] = record
	return save(file, state)
}

// CheckDisconnectRevocation binds an erase to the tool denial it was asked under.
func (s State) CheckDisconnectRevocation(tool string, revokedAt time.Time) error {
	record, ok := s.Tools[tool]
	if !ok || record.Allowed || !record.At.Equal(revokedAt) {
		return ErrChanged
	}
	return nil
}

// owes reports whether state still owes erasure of scope, and whether any owing receipt asks
// for the stronger Forget erasure.
func owes(state State, scope string) (owed, forget bool) {
	for _, receipt := range state.Requests {
		for _, pending := range receipt.PendingForget {
			if pending == scope {
				owed = true
				forget = forget || receipt.ForgetScopes[scope] || !strings.Contains(scope, ".")
			}
		}
	}
	return owed, forget
}

// RetryCleanup retries durable erasure obligations without replaying a mutation,
// changing permissions, or changing the original receipt returned to a client.
// The engine calls it after in-flight readers drain and on restart.
//
// Erasure runs without the consent lock (macrevb-1218-2): each callback may wait for the reader
// lock, and holding the consent lock across that wait made a foreground Deny or Forget give up
// before it committed. Completed obligations are then cleared under the lock, only if no consent
// commit happened meanwhile; otherwise they stay owed and the next retry erases again, which is
// idempotent. A failed erasure always stays owed.
//
// Erasure authority never outlives the store that granted it (macrevb-1218-5): each callback
// gets a guard that, at the point of deletion, passes only while the authoritative store is
// still the snapshot's epoch and still owes that scope at least as strongly. A confirmed reset,
// or a re-grant after the obligation was met, therefore makes a waiting retry erase nothing,
// so a capture admitted afterwards survives. A re-grant before that leaves the obligation, and
// the retry's authority, in place: a disconnected tool is not admitted until it is met.
func RetryCleanup(file string, cleanup Eraser) error {
	if err := writable(); err != nil {
		return err
	}
	snapshot, err := loadAuthoritative(file)
	if err != nil {
		return err
	}
	owed := map[string]bool{}
	for _, receipt := range snapshot.Requests {
		for _, scope := range receipt.PendingForget {
			owed[scope] = owed[scope] || receipt.ForgetScopes[scope] || !strings.Contains(scope, ".")
		}
	}
	guard := func(scope string, forget bool) EraseGuard {
		return func() error {
			current, err := loadAuthoritative(file)
			if err != nil {
				return err
			}
			still, strong := owes(current, scope)
			if current.StoreEpoch != snapshot.StoreEpoch || !still || (forget && !strong) {
				return ErrChanged
			}
			return nil
		}
	}
	scopes := make([]string, 0, len(owed))
	for scope := range owed {
		scopes = append(scopes, scope)
	}
	sort.Strings(scopes)
	done := map[string]bool{}
	for _, scope := range scopes {
		if cleanup != nil && cleanup(scope, owed[scope], guard(scope, owed[scope])) == nil {
			done[scope] = true
		}
	}
	if len(done) == 0 {
		return nil
	}
	unlock, err := lockConsent(file)
	if err != nil {
		return err
	}
	defer unlock()
	state, err := loadLocked(file)
	if err != nil {
		return err
	}
	if state.Fence() != snapshot.Fence() {
		return nil
	}
	changed := false
	owedKey := ReceiptKey(state.StoreEpoch, owedReceiptID)
	disconnectKey := ReceiptKey(state.StoreEpoch, disconnectReceiptID)
	for id, receipt := range state.Requests {
		pending := []string{}
		for _, scope := range receipt.PendingForget {
			forget := receipt.ForgetScopes[scope] || !strings.Contains(scope, ".")
			// Clear only what was erased at least as strongly as this receipt owes.
			if done[scope] && (owed[scope] || !forget) {
				changed = true
				delete(receipt.RevokedAt, scope)
				continue
			}
			pending = append(pending, scope)
		}
		receipt.PendingForget = pending
		if (id == owedKey || id == disconnectKey) && len(pending) == 0 {
			delete(state.Requests, id)
			changed = true
			continue
		}
		state.Requests[id] = receipt
	}
	if changed {
		return save(file, state)
	}
	return nil
}
