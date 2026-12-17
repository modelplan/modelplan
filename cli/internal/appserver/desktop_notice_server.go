// SPDX-License-Identifier: MIT
package appserver

import (
	"encoding/json"
	"errors"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

const maxNoticeMarksBytes = 512 << 10

func loadNoticeMarks(path string) (noticeMarks, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return noticeMarks{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxNoticeMarksBytes+1))
	if err != nil {
		return nil, err
	}
	var marks noticeMarks
	if len(data) > maxNoticeMarksBytes || json.Unmarshal(data, &marks) != nil || marks == nil {
		return nil, errors.New("invalid desktop notice marks")
	}
	return marks, nil
}

func saveNoticeMarks(path string, marks noticeMarks) error {
	data, err := json.Marshal(marks)
	if err != nil {
		return err
	}
	if len(data) > maxNoticeMarksBytes {
		return errors.New("desktop notice marks exceed limit")
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".desktop-notices-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func (s *Server) desktopNoticeClock() time.Time {
	if s.config.Now != nil {
		return s.config.Now()
	}
	return time.Now()
}

func (s *Server) dispatchDesktopNoticeSettings(r wire.Request) {
	if !s.clientCapabilities[CapabilityDesktopNoticesV1] || s.config.DesktopNoticeMarksPath == "" {
		s.sendError(r.ID, wire.CodeMethodNotFound)
		return
	}
	p, err := params[wire.DesktopNoticeSettings](r.Params)
	if err != nil || p.HiddenSubscriptions == nil || len(p.HiddenSubscriptions) > 256 {
		s.sendError(r.ID, wire.CodeInvalidParams)
		return
	}
	slices.Sort(p.HiddenSubscriptions)
	if len(slices.Compact(slices.Clone(p.HiddenSubscriptions))) != len(p.HiddenSubscriptions) {
		s.sendError(r.ID, wire.CodeInvalidParams)
		return
	}
	for _, ref := range p.HiddenSubscriptions {
		if !verifiedUnreadSubscription.MatchString(ref) {
			s.sendError(r.ID, wire.CodeInvalidParams)
			return
		}
	}
	// Apply updates in input order, including when a refresh is pending.
	s.mu.Lock()
	if _, busy := s.active[requestKey(r.ID)]; busy {
		s.mu.Unlock()
		s.sendError(r.ID, wire.CodeInvalidRequest)
		return
	}
	s.noticeSettings = &p
	stamp, session := s.view.Stamp, s.session
	s.mu.Unlock()
	s.out.controlMessage(success(session, r.ID, stamp, nil, wire.Empty{}))
	s.scheduleRefresh()
}

func (s *Server) updateDesktopNoticesLocked(view View) bool {
	if !s.subscribed || s.noticeSettings == nil {
		return false
	}
	now := s.desktopNoticeClock()
	previous := s.notices
	marks := previous.marks
	var err error
	if marks == nil {
		marks, err = loadNoticeMarks(s.config.DesktopNoticeMarksPath)
	}
	candidates := desktopNoticeCandidates(view, *s.noticeSettings, now, s.config.DesktopPaceRule)
	next := stepNotices(previous, marks, now, candidates)
	if err == nil && !maps.Equal(marks, next.marks) {
		err = saveNoticeMarks(s.config.DesktopNoticeMarksPath, next.marks)
	}
	if err != nil {
		// Fail closed on a missing durable claim; continue to cancel notices.
		next.marks = previous.marks
		next.at = previous.at
		next.active = slices.DeleteFunc(next.active, func(n wire.DesktopNotice) bool {
			return !slices.ContainsFunc(previous.active, func(old wire.DesktopNotice) bool { return old.ID == n.ID })
		})
		next.next = now.Add(time.Minute)
	}
	s.notices = next
	if s.noticeTimer != nil {
		s.noticeTimer.Stop()
		s.noticeTimer = nil
	}
	if !next.next.IsZero() || len(next.active) != 0 {
		// Timers use a monotonic clock. Recheck active and scheduled episodes
		// so a wall-clock correction cannot keep an invalid notice alive.
		delay := time.Minute
		if !next.next.IsZero() {
			delay = min(next.next.Sub(now), delay)
		}
		s.noticeTimer = time.AfterFunc(delay, func() {
			if s.ctx.Err() == nil {
				s.scheduleRefresh()
			}
		})
	}
	return !slices.EqualFunc(previous.active, next.active, equalDesktopNotice)
}

func equalDesktopNotice(a, b wire.DesktopNotice) bool {
	// Active copy can change with each fresh observation even when its ID holds.
	return a.ID == b.ID && a.TextKey == b.TextKey && a.Text == b.Text && sameTime(a.ExpiresAt, b.ExpiresAt) && sameTime(a.RunsOutAt, b.RunsOutAt) &&
		sameValue(a.UsedPercent, b.UsedPercent) && sameValue(a.DaysBegun, b.DaysBegun)
}

func sameTime(a, b *time.Time) bool {
	return a == b || a != nil && b != nil && a.Equal(*b)
}

func sameValue[T comparable](a, b *T) bool {
	return a == b || a != nil && b != nil && *a == *b
}

func (s *Server) desktopNoticesLocked() *[]wire.DesktopNotice {
	if s.noticeSettings == nil {
		return nil
	}
	now := s.desktopNoticeClock()
	active := make([]wire.DesktopNotice, 0, len(s.notices.active))
	for _, notice := range s.notices.active {
		if notice.ExpiresAt == nil || notice.ExpiresAt.After(now) {
			active = append(active, notice)
		}
	}
	return &active
}

var errDesktopNoticeSuperseded = errors.New("desktop notice frame superseded")

// Recheck notices at the actual fenced write, including after queue delay.
func (s *Server) desktopNoticeFrameCheck(sequence uint64, notices *[]wire.DesktopNotice) func() bool {
	if notices == nil || len(*notices) == 0 {
		return nil
	}
	return func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.sequence != sequence || s.noticeSettings == nil || !s.noticeSettings.Enabled {
			return false
		}
		now := s.desktopNoticeClock()
		for _, n := range *notices {
			if (n.Kind == wire.DesktopNoticeForecast && !s.noticeSettings.Forecast) ||
				(n.Kind == wire.DesktopNoticeExpiring && !s.noticeSettings.Expiring) ||
				(n.Kind == wire.DesktopNoticeStale && !s.noticeSettings.Stale) ||
				slices.Contains(s.noticeSettings.HiddenSubscriptions, n.SubscriptionRef) ||
				n.ExpiresAt != nil && !now.Before(*n.ExpiresAt) {
				return false
			}
		}
		return true
	}
}
