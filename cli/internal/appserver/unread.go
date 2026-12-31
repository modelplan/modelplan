// SPDX-License-Identifier: MIT
package appserver

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/resetevents"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const CapabilityUnreadRecordsV1 = "unreadRecordsV1"

type unreadKey struct {
	source, subscription, window string
	severity                     wire.UnreadSeverity
}

type unreadEntry struct {
	record       wire.UnreadRecord
	observedAt   time.Time
	acknowledged bool
	reset        int64
	scope        string // of the reading behind the record and its reset
}

type unreadLedger struct {
	entries map[unreadKey]unreadEntry
	// A failed write leaves this run's ledger authoritative until saved.
	unsaved bool
}

// A current window can prove recovery even when it has no live reminder.
// Missing windows supply no evidence about a previously acknowledged condition.
type unreadObservation struct {
	record            wire.UnreadRecord
	observedAt        time.Time
	retained          bool
	reset             int64
	scope             string
	remaining         float64
	forecastRecovered bool
}

// Keep the first known reset as the anchor. Comparing consecutive readings
// would let a series of small adjustments drift into a different cycle.
func (entry unreadEntry) sameCycle(reset int64) bool {
	if entry.reset == 0 || reset == 0 {
		return true
	}
	first, current := time.UnixMilli(entry.reset), time.UnixMilli(reset)
	return quota.SameCycle(&first, &current)
}

func (l *unreadLedger) update(now time.Time, observations []unreadObservation) {
	next := make(map[unreadKey]unreadEntry, len(observations))
	for key, entry := range l.entries {
		if entry.acknowledged && (entry.reset == 0 || now.UnixMilli() < entry.reset) {
			next[key] = entry
		}
	}
	for _, observation := range observations {
		record := observation.record
		key := unreadKey{record.Source, record.SubscriptionRef, record.WindowID, wire.UnreadCritical}
		if observation.retained {
			// A pending or failed refresh can only carry the exact reading that lit the lamp.
			if observation.remaining > 25 {
				key.severity = wire.UnreadWarning
			}
			entry, known := l.entries[key]
			if known && !entry.acknowledged && now.Before(entry.record.ExpiresAt) &&
				entry.scope == observation.scope && entry.observedAt.Equal(observation.observedAt) &&
				entry.sameCycle(observation.reset) {
				next[key] = entry
			}
			continue
		}
		for _, severity := range []wire.UnreadSeverity{wire.UnreadCritical, wire.UnreadWarning} {
			key.severity = severity
			previous, known := next[key]
			if !known || !previous.acknowledged {
				continue
			}
			newCycle := !previous.sameCycle(observation.reset)
			recovered := severity == wire.UnreadCritical && observation.remaining > 25 ||
				severity == wire.UnreadWarning && observation.forecastRecovered
			if newCycle || recovered {
				delete(next, key)
			} else if previous.reset == 0 && observation.reset != 0 {
				if previous.scope != observation.scope {
					previous.scope = "" // two scopes' readings: a cleanup of either erases it
				}
				previous.reset = observation.reset
				next[key] = previous
			}
		}
		if record.Severity == "" || !now.Before(record.ExpiresAt) {
			continue
		}
		key.severity = record.Severity
		if next[key].acknowledged {
			continue
		}
		previous, known := l.entries[key]
		if duplicate, ok := next[key]; ok {
			if !record.ExpiresAt.Before(duplicate.record.ExpiresAt) {
				continue
			}
			previous, known = duplicate, true
		}
		anchor := observation.reset
		if known && !previous.acknowledged && now.Before(previous.record.ExpiresAt) && previous.sameCycle(observation.reset) {
			record.ID = previous.record.ID
			if previous.reset != 0 && previous.scope == observation.scope {
				anchor = previous.reset
			}
		} else {
			var id [16]byte
			rand.Read(id[:])
			record.ID = hex.EncodeToString(id[:])
		}
		next[key] = unreadEntry{record: record, reset: anchor, scope: observation.scope, observedAt: observation.observedAt}
	}
	l.entries = next
}

func (l *unreadLedger) restore(reads []quota.ReminderRead) {
	next := make(map[unreadKey]unreadEntry, len(l.entries)+len(reads))
	for key, entry := range l.entries {
		if !entry.acknowledged {
			next[key] = entry
		}
	}
	for _, read := range reads {
		key := unreadKey{read.Tool, read.Ref, read.Window, wire.UnreadSeverity(read.Severity)}
		entry := l.entries[key]
		if entry.reset != read.Reset {
			entry.record = wire.UnreadRecord{}
		}
		entry.acknowledged = true
		entry.reset, entry.scope = read.Reset, read.Scope
		next[key] = entry
	}
	l.entries = next
}

func (l *unreadLedger) reads() []quota.ReminderRead {
	var reads []quota.ReminderRead
	for key, entry := range l.entries {
		if entry.acknowledged {
			reads = append(reads, quota.ReminderRead{Tool: key.source, Ref: key.subscription, Window: key.window, Severity: string(key.severity), Reset: entry.reset, Scope: entry.scope})
		}
	}
	slices.SortFunc(reads, func(a, b quota.ReminderRead) int {
		if a.Reset != b.Reset {
			return cmp.Compare(a.Reset, b.Reset)
		}
		return cmp.Or(strings.Compare(a.Tool, b.Tool), strings.Compare(a.Ref, b.Ref),
			strings.Compare(a.Window, b.Window), strings.Compare(a.Severity, b.Severity))
	})
	return reads
}

func (l *unreadLedger) acknowledge(now time.Time, ids []string) bool {
	batch := make(map[string]bool, len(ids))
	for _, id := range ids {
		batch[id] = true
	}
	changed := false
	for key, entry := range l.entries {
		if !entry.acknowledged && now.Before(entry.record.ExpiresAt) && batch[entry.record.ID] {
			entry.acknowledged = true
			l.entries[key] = entry
			changed = true
		}
	}
	return changed
}

func (l *unreadLedger) snapshot(now time.Time) wire.UnreadState {
	state := wire.UnreadState{Records: make([]wire.UnreadRecord, 0, len(l.entries))}
	for _, entry := range l.entries {
		if !entry.acknowledged && now.Before(entry.record.ExpiresAt) {
			state.Records = append(state.Records, entry.record)
		}
	}
	slices.SortFunc(state.Records, compareUnreadRecords)
	if len(state.Records) > wire.UnreadRecordLimit {
		state.Records = state.Records[:wire.UnreadRecordLimit]
	}
	return state
}

// pending is what is left of a captured snapshot: the records that were neither acknowledged nor
// expired since. A condition withdrawn since stays, because the rows captured with it still show it.
func (l *unreadLedger) pending(captured *wire.UnreadState, now time.Time) *wire.UnreadState {
	if captured == nil {
		return nil
	}
	state := wire.UnreadState{Records: make([]wire.UnreadRecord, 0, len(captured.Records))}
	for _, record := range captured.Records {
		entry := l.entries[unreadKey{record.Source, record.SubscriptionRef, record.WindowID, record.Severity}]
		if now.Before(record.ExpiresAt) && !(entry.acknowledged && entry.record.ID == record.ID) {
			state.Records = append(state.Records, record)
		}
	}
	return &state
}

func compareUnreadRecords(a, b wire.UnreadRecord) int {
	if c := strings.Compare(a.Source, b.Source); c != 0 {
		return c
	}
	if c := strings.Compare(a.SubscriptionRef, b.SubscriptionRef); c != 0 {
		return c
	}
	if c := strings.Compare(a.WindowID, b.WindowID); c != 0 {
		return c
	}
	return strings.Compare(string(a.Severity), string(b.Severity))
}

var verifiedUnreadSubscription = regexp.MustCompile(`^[a-f0-9]{16}$`)

// Quota colours are independent of the lamp. Only a critical reading or the
// trusted display verdict for an early run-out creates an unread record.
func projectUnread(projection rows.Projection, now time.Time) []unreadObservation {
	var observations []unreadObservation
	for _, row := range projection.Rows {
		if row.Consent == rows.ConsentDenied || row.Kind != rows.KindTool || len(row.ID) == 0 || len(row.ID) > 32 || !slices.Contains(row.Surfaces, rows.SurfaceDock) {
			continue
		}
		for _, account := range row.Accounts {
			// Starting a retry clears LastFailure while the previous reading stays on display.
			retained := account.ValueState == rows.ValueStateRetained && row.Reason.Code != rows.CodeNotSignedIn &&
				(account.LastFailure == nil || rows.Describe(account.LastFailure.Code).State == rows.StateFailed)
			if (account.ValueState != rows.ValueStateCurrent && !retained) || account.SubscriptionRef == nil ||
				!verifiedUnreadSubscription.MatchString(*account.SubscriptionRef) {
				continue
			}
			for _, window := range account.Windows {
				if window.RemainingPercent == nil || (!retained && (!window.Current || window.ValidUntil == nil || !now.Before(*window.ValidUntil))) ||
					len(window.ID) == 0 || len(window.ID) > 128 {
					continue
				}
				deadline := window.DisplayUntil
				if deadline == nil {
					deadline = window.ValidUntil
				}
				if deadline == nil || !now.Before(*deadline) || retained && (window.ObservedAt == nil || window.ObservedAt.After(now)) {
					continue
				}
				remaining := *window.RemainingPercent
				full := window.Full || (window.Forecast != nil && window.Forecast.Pace == string(wire.ForecastFull))
				if math.IsNaN(remaining) || remaining < 0 || remaining > 100 || (remaining == 0 && full) {
					continue
				}
				expires := *deadline
				if window.ResetsAt != nil && window.ResetsAt.Before(expires) {
					expires = *window.ResetsAt
				}
				if !now.Before(expires) {
					continue
				}
				// D26 §7.4: only the trusted early run-out of the display object counts (reset known, reading not old).
				var forecastUntil *time.Time
				if !retained {
					forecastUntil = account.TrustedRunOutUntil(window.ID, now)
				}
				var severity wire.UnreadSeverity
				switch {
				case remaining <= 25:
					severity = wire.UnreadCritical
				case forecastUntil != nil:
					severity = wire.UnreadWarning
					if forecastUntil.Before(expires) {
						expires = *forecastUntil
					}
				}
				observation := unreadObservation{
					retained:  retained,
					remaining: remaining,
					scope:     window.ReadScope,
					record: wire.UnreadRecord{Source: row.ID, SubscriptionRef: *account.SubscriptionRef,
						WindowID: window.ID, Severity: severity, ExpiresAt: expires},
				}
				if window.ObservedAt != nil {
					observation.observedAt = *window.ObservedAt
				}
				// A paused forecast has no verdict. Require a current, positive
				// recovery signal before rearming an acknowledged run-out.
				if f := window.Forecast; f != nil && remaining > 50 && forecastUntil == nil {
					observation.forecastRecovered = f.Pace == string(wire.ForecastOnTrack) || f.Pace == string(wire.ForecastSurplus) || full
				}
				// A rolling horizon moves with each reading. Its deadline still
				// limits display, but only recovery rearms the same severity.
				if window.ResetsAt != nil && window.ResetMode != rows.ResetModeRolling {
					observation.reset = window.ResetsAt.UnixMilli()
				}
				observations = append(observations, observation)
			}
		}
	}
	return observations
}

// The file holds only acknowledgements. Apply each change once, even when
// the cache is unavailable. A changed consent fence must never commit it.
func (l *unreadLedger) change(view View, apply func(*unreadLedger)) error {
	if view.unreadCache == "" {
		apply(l)
		return nil
	}
	next := *l
	applied := false
	err := quota.UpdateReminderReads(view.unreadCache, fenceOf(view.Stamp), func(reads []quota.ReminderRead) []quota.ReminderRead {
		if !next.unsaved {
			next.restore(reads)
		}
		apply(&next)
		applied = true
		return next.reads()
	})
	if errors.Is(err, consent.ErrChanged) {
		return ProtocolError{wire.CodeConsentChanged}
	}
	if !applied {
		apply(&next)
	}
	next.unsaved = err != nil
	*l = next
	return nil
}

func (s *Server) updateUnreadLocked(view View, now time.Time) bool {
	if !s.clientCapabilities[CapabilityUnreadRecordsV1] {
		return false
	}
	before := s.unread.snapshot(time.Time{})
	if s.view.Stamp != view.Stamp {
		s.unread = unreadLedger{}
	}
	observations := projectUnread(view.Projection, now)
	if view.ResetEvents != nil {
		observations = slices.DeleteFunc(observations, func(o unreadObservation) bool {
			for _, event := range *view.ResetEvents {
				if event.RowID != o.record.Source || event.Kind == resetevents.KindResetCredit {
					continue
				}
				for _, arrival := range event.Arrivals {
					if arrival.SubscriptionRef == o.record.SubscriptionRef && arrival.State == resetevents.Arrived &&
						arrival.ArrivedAt != nil && !arrival.ArrivedAt.After(now) && arrival.ArrivedAt.After(o.observedAt) {
						return true
					}
				}
			}
			return false
		})
	}
	err := s.unread.change(view, func(ledger *unreadLedger) { ledger.update(now, observations) })
	if err != nil {
		return false
	}
	return !reflect.DeepEqual(before, s.unread.snapshot(now))
}

// viewWithUnread reads the view a query answers from, together with the reminders of exactly that
// view. refreshMu orders it with every other view read, so the ledger never goes back to an older view.
// A reminder that this view changes is due to the subscriber as well, like an acknowledgement.
func (s *Server) viewWithUnread(ctx context.Context) (View, *wire.UnreadState, error) {
	if !s.clientCapabilities[CapabilityUnreadRecordsV1] {
		v, err := s.backend.Get(ctx)
		return v, nil, err
	}
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	v, err := s.backend.Get(ctx)
	if err != nil {
		return View{}, nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if v.Stamp != s.view.Stamp {
		return View{}, nil, ProtocolError{wire.CodeConsentChanged}
	}
	now := time.Now()
	if s.updateUnreadLocked(v, now) {
		// A subscription can publish before the refresh. Install the full capture with
		// its reminders and retain the last refreshed view for notification comparisons.
		if s.viewBeforeQuery == nil {
			previous := s.view
			s.viewBeforeQuery = &previous
		}
		s.view, s.viewToken = v, nil
		s.sequence++
		s.rowsPending = s.subscribed
		s.scheduleRefresh()
	}
	return v, s.unreadSnapshotLocked(now), nil
}

func (s *Server) unreadSnapshotLocked(now time.Time) *wire.UnreadState {
	if !s.clientCapabilities[CapabilityUnreadRecordsV1] {
		return nil
	}
	state := s.unread.snapshot(now)
	return &state
}

func (s *Server) armUnreadDeadlineLocked(now time.Time) {
	if s.unreadTimer != nil {
		s.unreadTimer.Stop()
		s.unreadTimer = nil
	}
	if !s.subscribed || !s.clientCapabilities[CapabilityUnreadRecordsV1] {
		return
	}
	var earliest time.Time
	for _, entry := range s.unread.entries {
		if !entry.acknowledged && now.Before(entry.record.ExpiresAt) &&
			(earliest.IsZero() || entry.record.ExpiresAt.Before(earliest)) {
			earliest = entry.record.ExpiresAt
		}
	}
	if !earliest.IsZero() {
		s.unreadTimer = time.AfterFunc(time.Until(earliest), s.scheduleRefresh)
	}
}

var unreadIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

func (s *Server) dispatchUnreadAcknowledgement(r wire.Request) {
	if !s.clientCapabilities[CapabilityUnreadRecordsV1] {
		s.sendError(r.ID, wire.CodeMethodNotFound)
		return
	}
	p, err := params[wire.UnreadAcknowledgeParams](r.Params)
	if err != nil || len(p.IDs) == 0 || len(p.IDs) > wire.UnreadRecordLimit {
		s.sendError(r.ID, wire.CodeInvalidParams)
		return
	}
	seen := make(map[string]bool, len(p.IDs))
	for _, id := range p.IDs {
		if !unreadIDPattern.MatchString(id) || seen[id] {
			s.sendError(r.ID, wire.CodeInvalidParams)
			return
		}
		seen[id] = true
	}
	stamp := s.currentStamp()
	s.start(r, false, false, false, func(ctx context.Context) (Reply, error) {
		changed := false
		err := s.backend.Publish(ctx, stamp, func() error {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.view.Stamp != stamp {
				return ProtocolError{wire.CodeConsentChanged}
			}
			now := time.Now()
			if err := s.unread.change(s.view, func(ledger *unreadLedger) {
				changed = ledger.acknowledge(now, p.IDs)
			}); err != nil {
				return err
			}
			if changed {
				s.sequence++
				s.rowsPending, s.unreadAcknowledged = s.subscribed, s.subscribed
			}
			return nil
		})
		if err != nil {
			return Reply{}, err
		}
		if changed {
			s.scheduleRefresh()
		}
		return Reply{Stamp: stamp, Data: wire.Empty{}, Receipt: true}, nil
	})
}
