// SPDX-License-Identifier: MIT
package wire

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// SurfacesParamsLimit bounds the preferences of one query.
const SurfacesParamsLimit = 256 << 10

// SurfacesQueryParams are the App's own display preferences. They never widen what is read: the query starts no reader.
type SurfacesQueryParams struct {
	// Order is the one saved order of the Deck, the Glance and the widget (D244); Hidden the members left out of all three.
	Order  []string `json:"order" schema:"maxItems=256"`
	Hidden []string `json:"hidden" schema:"maxItems=256"`
	// Seen (D474) are the members that had a good reading on this Mac. Absent means the host keeps no such memory.
	Seen    *[]string      `json:"seen,omitempty" null:"forbidden"`
	Aliases []SurfaceAlias `json:"aliases" schema:"maxItems=256"`
	Basis   SurfaceBasis   `json:"basis"`
	// TimeZone is the IANA name the clock times are written in.
	TimeZone string `json:"timeZone" schema:"minLength=1,maxLength=64"`
	// GlanceSlots is how many rows the display has room for: floor((usable height - 174) / 48), from 4 to 8 (D880).
	GlanceSlots int `json:"glanceSlots" schema:"minimum=4,maximum=8"`
	// At is the later instant the Deck's time strip previews (#2850): the widget's return times count from it.
	At *time.Time `json:"at,omitempty" null:"forbidden"`
}

type SurfaceAlias struct {
	MemberID string `json:"memberId" schema:"minLength=1,maxLength=256"`
	Alias    string `json:"alias" schema:"minLength=1,maxLength=256"`
}

// Surfaces is the finished content of the two native forms. A client draws it and decides nothing: no ages, resets,
// forecasts, order or wording of its own. Every text is complete in both languages.
type Surfaces struct {
	Glance Surface `json:"glance"`
	Widget Surface `json:"widget"`
	// NextChangeAt is the first instant at which any of this reads differently from the clock alone. Ask again then.
	NextChangeAt *time.Time `json:"nextChangeAt,omitempty" null:"forbidden"`
	// At repeats the query's previewed instant, so the client tells such a reply from one for now.
	At *time.Time `json:"at,omitempty" null:"forbidden"`
}

type Surface struct {
	State SurfaceState `json:"state"`
	Title rows.Text    `json:"title"`
	// Range is the Glance's fixed range, right of the title.
	Range rows.Text `json:"range"`
	// Sentence and Note are the Glance's conclusion and its second line. On the widget Sentence is what VoiceOver says
	// of the tucked-away strip, empty when nothing is remarkable. While a reading is out of date the sentence says so after
	// the strip's marks, and Note is that notice's second line.
	Sentence rows.Text `json:"sentence"`
	Note     rows.Text `json:"note"`
	// Rows is the first view, RestRows the view behind "+N" (empty while everything fits).
	Rows     []SurfaceRow `json:"rows" schema:"maxItems=8"`
	RestRows []SurfaceRow `json:"restRows" schema:"maxItems=8"`
	// Days label the Glance's time strip, left to right. The strip runs from now to seven days later; every instant on it
	// is at (at - now) / 7 days of its width. Empty on the widget.
	Days []SurfaceDay `json:"days" schema:"maxItems=8"`
}

// SurfaceRow is one Glance row or one widget tile.
type SurfaceRow struct {
	Kind SurfaceRowKind `json:"kind"`
	// MemberID opens the Deck on this subscription; empty on "+N", "add" and a tool that has no member yet.
	MemberID string `json:"memberId"`
	// RowID and VendorKey choose the brand mark, as on the Deck.
	RowID     string  `json:"rowId"`
	VendorKey *string `json:"vendorKey,omitempty" null:"forbidden"`
	// MarkDimmed draws the brand mark at 45 %.
	MarkDimmed bool      `json:"markDimmed"`
	Name       rows.Text `json:"name"`
	Plan       rows.Text `json:"plan"`
	// Label is the window column of the Glance and the caption of a widget tile; LabelLong the caption of size L.
	Label     rows.Text `json:"label"`
	LabelLong rows.Text `json:"labelLong"`
	// Value with a unit is a number; without one it is a word or an amount and is set smaller.
	Value  rows.Text   `json:"value"`
	Unit   rows.Text   `json:"unit"`
	Detail rows.Text   `json:"detail"`
	Mark   SurfaceMark `json:"mark"`
	// Emphasis is the one part drawn white; the others are grey. "none" greys the whole reading (an old value).
	Emphasis SurfaceEmphasis `json:"emphasis"`
	Bar      *SurfaceBar     `json:"bar,omitempty" null:"forbidden"`
	// SecondBar is the thin second bar of widget size L: the lit segments of the next plan-wide window.
	SecondBar *int `json:"secondBar,omitempty" null:"forbidden" schema:"minimum=0,maximum=12"`
	// RunningUntil lights the running lamp; it goes out at that instant.
	RunningUntil *time.Time `json:"runningUntil,omitempty" null:"forbidden"`
	Peak         bool       `json:"peak"`
	Spoken       rows.Text  `json:"spoken"`
	// Lane is this subscription on the Glance's time strip; absent on the widget, "+N", "add" and a tool without a member.
	Lane *SurfaceLane `json:"lane,omitempty" null:"forbidden"`
}

// SurfaceDay is one day label. Without At it stands at the left edge, the moment now.
type SurfaceDay struct {
	At    *time.Time `json:"at,omitempty" null:"forbidden"`
	Label rows.Text  `json:"label"`
}

// SurfaceLane is when the subscription can be used in the next seven days, and when its longer windows reset.
type SurfaceLane struct {
	// Bands follow each other from now on without a gap; the last one has no end and runs to the right edge.
	Bands  []SurfaceBand `json:"bands"`
	Resets []time.Time   `json:"resets"`
}

type SurfaceBand struct {
	Usable bool       `json:"usable"`
	Until  *time.Time `json:"until,omitempty" null:"forbidden"`
}

type SurfaceBar struct {
	// Lit of the twelve segments; Needle is the share of the window's time still ahead, absent when its reset is unknown.
	Lit    int      `json:"lit" schema:"minimum=0,maximum=12"`
	Needle *float64 `json:"needle,omitempty" null:"forbidden" schema:"minimum=0,maximum=1"`
}
