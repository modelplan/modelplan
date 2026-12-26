// SPDX-License-Identifier: MIT
package resetevents

import (
	"encoding/json"
	"slices"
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

// Reports is what one source says about resets: the records it carries, which the arrival
// assessment reads, and the events projected from them.
type Reports struct {
	Events  []Event
	Records []json.RawMessage
}

// MergeFallback is the one merge of the publication and the fallback feed. The publication
// always wins: a fallback event or record is dropped when the publication carries the same id,
// or when it was published no later than the publication itself (the publication has already
// seen that time and chose not to carry it). All of the publication's own items stay, also
// the records it no longer shows as events.
func MergeFallback(published, fallback Reports, publicationAt time.Time) Reports {
	have := map[string]bool{}
	for _, e := range published.Events {
		have[e.ID] = true
	}
	for _, raw := range published.Records {
		if _, id, ok := identify(raw); ok {
			have[id] = true
		}
	}
	admits := func(id string, at time.Time) bool {
		return !have[id] && (publicationAt.IsZero() || at.After(publicationAt))
	}
	// Never nil: a negotiated empty list is [] on the wire, not null (macrev2-1484-2).
	events := append(make([]Event, 0, len(published.Events)+len(fallback.Events)), published.Events...)
	for _, e := range fallback.Events {
		if admits(e.ID, e.PublishedAt) {
			events = append(events, e)
		}
	}
	if len(events) > 64 {
		events = events[:64]
	}
	records := slices.Clone(published.Records)
	for _, raw := range fallback.Records {
		if r, id, ok := identify(raw); ok && admits(id, r.PublishedAt) {
			records = append(records, raw)
		}
	}
	return Reports{Events: events, Records: records}
}

func identify(raw json.RawMessage) (record, string, bool) {
	var r record
	if json.Unmarshal(raw, &r) != nil {
		return r, "", false
	}
	id, ok := eventID(r)
	return r, id, ok
}
