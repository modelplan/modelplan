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
		s.looked()
		return serve(ctx, raw, stamp)
	}
	return h
}

func (s *RefreshScheduler) looked() {
	now := s.now()
	if last := s.lookedAt.Swap(&now); last == nil || now.Sub(*last) >= lookReplan {
		select {
		case s.autoWake <- struct{}{}:
		default:
		}
	}
}

func (s *RefreshScheduler) rhythmPaths(p *quota.Paths) {
	if at := s.lookedAt.Load(); at != nil {
		p.LookedAt = *at
	}
	if at := s.wokeAt.Load(); at != nil {
		p.WokeAt = *at
	}
}
