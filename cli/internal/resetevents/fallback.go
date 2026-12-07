// SPDX-License-Identifier: MIT
package resetevents

import (
	"encoding/json"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// SourceKindFallback marks an event read straight from the AIhot public API while the
// ModelPlan publication is stale or failing. It is a report, not a ModelPlan confirmation.
// Clients receive it only when they declare resetEventFallbackV1.
const SourceKindFallback = "aihot-fallback"

// fallbackPublicationID fills the required publicationId of a source that has no publication.
const fallbackPublicationID = "000000000000000000000000"

// FallbackRoutes maps the provider of an AIhot reset feed to the tool row that shows it
// (Antigravity's feed covers Gemini on Antigravity, so it shows on the antigravity row). A
// provider whose row the user does not have projects nothing.
var FallbackRoutes = map[string]string{"openai": "codex", "google": "antigravity", "anthropic": "claude", "xai": "grok"}

// ProjectFallback projects publication-shaped records built from the AIhot API through the
// same admission rules as a verified publication (schedule checks, lifetimes, links, the
// user's codex row), then marks every event as a fallback report. The records carry the AIhot
// event id, so an event the publication later carries keeps one identity.
func ProjectFallback(records []json.RawMessage, projection rows.Projection, now time.Time, memo *Memo) []Event {
	events, _ := projectRoutes(&digest.Digest{PublicationID: fallbackPublicationID, Resets: records}, projection, now, memo, FallbackRoutes)
	for i := range events {
		events[i].Source.Kind = SourceKindFallback
	}
	return events
}

// MergeFallback adds fallback events to the publication's events. The publication always
// wins: a fallback event is dropped when the publication carries the same id, or when it was
// published no later than the publication itself (the publication has already seen that time
// and chose not to carry the event).
func MergeFallback(published, fallback []Event, publicationAt time.Time) []Event {
	have := make(map[string]bool, len(published))
	for _, e := range published {
		have[e.ID] = true
	}
	// Never nil: a negotiated empty list is [] on the wire, not null (macrev2-1484-2).
	out := append(make([]Event, 0, len(published)+len(fallback)), published...)
	for _, e := range fallback {
		if have[e.ID] || (!publicationAt.IsZero() && !e.PublishedAt.After(publicationAt)) {
			continue
		}
		out = append(out, e)
	}
	if len(out) > 64 {
		out = out[:64]
	}
	return out
}
