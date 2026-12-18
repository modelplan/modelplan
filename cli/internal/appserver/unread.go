// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const CapabilityUnreadRecordsV1 = "unreadRecordsV1"

type unreadKey struct {
	source, subscription, window string
	severity                     wire.UnreadSeverity
}

type unreadEntry struct {
	record       wire.UnreadRecord
	acknowledged bool
}

type unreadLedger struct {
	entries map[unreadKey]unreadEntry
}

// update withdraws records independently of acknowledgement. An active
// condition keeps its ID through refreshes. A condition observed again after
// withdrawal gets a new ID, so a previously opened list cannot clear it.
func (l *unreadLedger) update(now time.Time, candidates []wire.UnreadRecord) {
	next := make(map[unreadKey]unreadEntry, len(candidates))
	for _, record := range candidates {
		if !now.Before(record.ExpiresAt) {
			continue
		}
		key := unreadKey{record.Source, record.SubscriptionRef, record.WindowID, record.Severity}
		previous, known := next[key]
		if !known {
			previous, known = l.entries[key]
		}
		if known && now.Before(previous.record.ExpiresAt) {
			record.ID = previous.record.ID
		} else {
			var id [16]byte
			rand.Read(id[:])
			record.ID = hex.EncodeToString(id[:])
			previous.acknowledged = false
		}
		next[key] = unreadEntry{record: record, acknowledged: previous.acknowledged}
	}
	l.entries = next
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

// These are the default D539 quota colours. The registry handles the identity
// and lifetime of a condition independently of the choice of thresholds.
func projectUnreadCandidates(projection rows.Projection, now time.Time) []wire.UnreadRecord {
	candidates := map[unreadKey]wire.UnreadRecord{}
	for _, row := range projection.Rows {
		if row.Kind != rows.KindTool || len(row.ID) == 0 || len(row.ID) > 32 || !slices.Contains(row.Surfaces, rows.SurfaceDock) {
			continue
		}
		for _, account := range row.Accounts {
			if account.ValueState != rows.ValueStateCurrent || account.SubscriptionRef == nil ||
				!verifiedUnreadSubscription.MatchString(*account.SubscriptionRef) {
				continue
			}
			for _, window := range account.Windows {
				if !window.Current || window.ValidUntil == nil || !now.Before(*window.ValidUntil) || window.RemainingPercent == nil ||
					len(window.ID) == 0 || len(window.ID) > 128 {
					continue
				}
				remaining := *window.RemainingPercent
				full := window.Full || (window.Forecast != nil && window.Forecast.Pace == string(wire.ForecastFull))
				if math.IsNaN(remaining) || remaining < 0 || remaining > 100 || (remaining == 0 && full) {
					continue
				}
				expires := *window.ValidUntil
				if window.ResetsAt != nil && window.ResetsAt.Before(expires) {
					expires = *window.ResetsAt
				}
				if !now.Before(expires) {
					continue
				}
				forecast := window.Forecast != nil && window.Forecast.RunsOutAt != nil && now.Before(*window.Forecast.RunsOutAt) &&
					(window.ResetsAt == nil || window.Forecast.RunsOutAt.Before(*window.ResetsAt))
				var severity wire.UnreadSeverity
				switch {
				case remaining <= 25:
					severity = wire.UnreadCritical
				case remaining <= 50:
					severity = wire.UnreadWarning
				case forecast:
					severity = wire.UnreadWarning
					if window.Forecast.RunsOutAt.Before(expires) {
						expires = *window.Forecast.RunsOutAt
					}
				default:
					continue
				}
				key := unreadKey{row.ID, *account.SubscriptionRef, window.ID, severity}
				if previous, duplicate := candidates[key]; !duplicate || expires.Before(previous.ExpiresAt) {
					candidates[key] = wire.UnreadRecord{Source: row.ID, SubscriptionRef: *account.SubscriptionRef,
						WindowID: window.ID, Severity: severity, ExpiresAt: expires}
				}
			}
		}
	}
	records := make([]wire.UnreadRecord, 0, len(candidates))
	for _, record := range candidates {
		records = append(records, record)
	}
	return records
}

func (s *Server) updateUnreadLocked(view View, now time.Time) bool {
	if !s.clientCapabilities[CapabilityUnreadRecordsV1] {
		return false
	}
	before := s.unread.snapshot(time.Time{})
	if s.view.Stamp != view.Stamp {
		s.unread = unreadLedger{}
	}
	s.unread.update(now, projectUnreadCandidates(view.Projection, now))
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
			changed = s.unread.acknowledge(time.Now(), p.IDs)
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
