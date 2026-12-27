// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// The app's two signals of the read rhythm (#3166; quota decides what they mean). A look is the Deck
// or Glance asking for its content, or a refresh the user asks for; a wake is the app's report. They
// only reach the reader through quota.Paths, so every floor, Retry-After and back-off still holds.

// lookReplan: a shown view asks again on each row change; queued reads are replanned at most this
// often for it, as Pulse's noteLooked has a 30-second cooldown.
const lookReplan = 30 * time.Second

// Looks marks each request h serves as a look at the readings.
func (s *RefreshScheduler) Looks(h Handler) Handler {
	serve := h.Handle
	h.Handle = func(ctx context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
		s.Looked()
		return serve(ctx, raw, stamp)
	}
	return h
}

// Looked records a view's look and has the queued reads replanned. It starts no automatic pass: a
// pass woken beside a request the user is making can finish a read of the same source before that
// request is queued, which then reads it a second time. A source with nothing queued is picked up by
// the next ordinary pass, within a minute.
func (s *RefreshScheduler) Looked() {
	if last := s.noteLook(); last == nil || s.now().Sub(*last) >= lookReplan {
		s.replanAsked.Store(true)
		s.signal()
	}
}

// noteLook records a look alone, for a request that queues its own reads; it returns the one before.
func (s *RefreshScheduler) noteLook() *time.Time {
	now := s.now()
	return s.lookedAt.Swap(&now)
}

// replanLooked moves each queued read up to what the look made due. The worker calls it.
func (s *RefreshScheduler) replanLooked() {
	s.mu.Lock()
	queued := make([]refreshJob, 0, len(s.scheduled))
	for _, job := range s.scheduled {
		queued = append(queued, job)
	}
	s.mu.Unlock()
	if len(queued) == 0 {
		return
	}
	admission, ticket := s.capture()
	now := s.now()
	for _, job := range queued {
		s.replanQueued(admission, ticket, job.scope, job.key, now)
	}
}

func (s *RefreshScheduler) rhythmPaths(p *quota.Paths) {
	if at := s.lookedAt.Load(); at != nil {
		p.LookedAt = *at
	}
	if at := s.wokeAt.Load(); at != nil {
		p.WokeAt = *at
	}
	if at := s.networkReturnedAt.Load(); at != nil {
		p.NetworkReturnedAt = *at
	}
	if at := s.networkAnsweredAt.Load(); at != nil {
		p.NetworkAnsweredAt = *at
	}
}
