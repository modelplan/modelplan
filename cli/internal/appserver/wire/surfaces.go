// SPDX-License-Identifier: MIT
package wire

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// SurfacesParamsLimit bounds the preferences of one query.
const SurfacesParamsLimit = 256 << 10

// SurfacesQueryParams carry the App's display preferences and an optional look at the readings.
type SurfacesQueryParams struct {
	// Order is the one saved order of the Deck, the Glance and the widget (D244); Hidden the members left out of all three.
	Order  []string `json:"order" schema:"maxItems=256"`
	Hidden []string `json:"hidden" schema:"maxItems=256"`
	// Seen (D474) are the members that had a good reading on this Mac. Absent means the host keeps no such memory.
	Seen      *[]string         `json:"seen,omitempty" null:"forbidden"`
	LastReads []SurfaceLastRead `json:"lastReads,omitempty" null:"forbidden" schema:"maxItems=256"`
	Aliases   []SurfaceAlias    `json:"aliases" schema:"maxItems=256"`
	Basis     SurfaceBasis      `json:"basis"`
	// TimeZone is the IANA name the clock times are written in.
	TimeZone string `json:"timeZone" schema:"minLength=1,maxLength=64"`
	// GlanceSlots is how many rows the client draws, from 4 to 8 (D880). The 368 x 424 Glance (D925) draws eight.
	GlanceSlots int `json:"glanceSlots" schema:"minimum=4,maximum=8"`
	// GlanceOpened marks the query sent on opening Glance. Background updates and widget previews omit it.
	GlanceOpened *bool `json:"glanceOpened,omitempty" null:"forbidden"`
	// At is the later instant the Deck's time strip previews (#2850): the widget's numbers, bars and return times are those
	// of that instant (#3272). An old reading keeps showing now.
	At *time.Time `json:"at,omitempty" null:"forbidden"`
}

// SurfaceLastRead dates a previously successful reading on this Mac (#3820).
type SurfaceLastRead struct {
	MemberID string    `json:"memberId" schema:"minLength=1,maxLength=256"`
	At       time.Time `json:"at"`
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
	// GlanceExpiries are the successive pictures to use while waiting for a new answer.
	// They change only expired readings and the parts of the Glance that depend on them.
	GlanceExpiries []SurfaceGlanceExpiry `json:"glanceExpiries,omitempty" null:"forbidden"`
	// At repeats the query's previewed instant, so the client tells such a reply from one for now.
	At *time.Time `json:"at,omitempty" null:"forbidden"`
}

type SurfaceGlanceExpiry struct {
	At     time.Time `json:"at"`
	Glance Surface   `json:"glance"`
}

type Surface struct {
	// Unread counts open reminders for subscriptions that are not hidden, including when the strip is tucked away.
	Unread int          `json:"unread,omitempty" null:"forbidden" schema:"minimum=0"`
	State  SurfaceState `json:"state"`
	Title  rows.Text    `json:"title"`
	// Range is the Glance's range, right of the title: seven days, or thirty while every plan has monthly quotas only.
	Range rows.Text `json:"range"`
	// RangeDays is the same in days, the width of the time strip. Absent on the widget; an engine without it means seven.
	RangeDays *int `json:"rangeDays,omitempty" null:"forbidden" schema:"minimum=7,maximum=30"`
	// Columns are the titles over the two quota columns of the Glance. Absent on the widget.
	Columns *SurfaceColumns `json:"columns,omitempty" null:"forbidden"`
	// Sentence and Note are the Glance's conclusion and its second line. On the widget Sentence is what VoiceOver says
	// of the tucked-away strip after its state: the unread count and the visible marks. Note holds the update detail
	// for an expired reading.
	Sentence rows.Text `json:"sentence"`
	Note     rows.Text `json:"note"`
	// NoteDrops: the Glance's note is only what a forecast assumes and goes first when there is no room. Any other note is
	// always written.
	NoteDrops bool `json:"noteDrops,omitempty" null:"forbidden"`
	// Subject is the one subscription the Glance's sentence is about. Absent when the sentence names none, or several.
	Subject *SurfaceSubject `json:"subject,omitempty" null:"forbidden"`
	// Rows is all there is to draw. RestRows is empty on the Glance (D925).
	// On the widget it carries the individual cards and menu lines behind +N.
	Rows     []SurfaceRow `json:"rows" schema:"maxItems=8"`
	RestRows []SurfaceRow `json:"restRows"`
	// Days label the Glance's time strip, left to right. The strip runs from now to RangeDays later; every instant on it
	// is at (at - now) / RangeDays of its width. Empty on the widget.
	Days []SurfaceDay `json:"days" schema:"maxItems=8"`
	// Single is the one listed subscription as one row per window. A client that draws it draws it in place of Rows, without
	// column titles. Absent with more subscriptions, without a readable value, after a failed read and on the widget.
	Single *SurfaceSingle `json:"single,omitempty" null:"forbidden"`
	// Lanes are the lanes of the time strip in the order they are drawn: one per window of Single, else one per
	// subscription, and three of them from five subscriptions on. Where present, a client draws these and not the lanes of
	// Rows. Absent on the widget and without a strip.
	Lanes *[]SurfaceStripLane `json:"lanes,omitempty" null:"forbidden" schema:"maxItems=4"`
	// LanesRest is the one line under the lanes about the subscriptions that have none. Absent when there is nothing to say.
	LanesRest *rows.Text `json:"lanesRest,omitempty" null:"forbidden"`
	// PeakLegend explains the hatching of the one subscription, or says that its peak rules cannot be read. Absent with
	// several subscriptions, on thirty days and on the widget.
	PeakLegend *rows.Text `json:"peakLegend,omitempty" null:"forbidden"`
}

// SurfaceSubject is whose sentence it is. Sentence is Name followed by Rest, after what a forecast assumes, so a client
// can cut the name alone and leave that lead out first.
type SurfaceSubject struct {
	// MemberID opens the Deck on this subscription.
	MemberID string `json:"memberId"`
	// ResetEventID identifies the announcement used in this conclusion, including a conditional deadline.
	ResetEventID *string   `json:"resetEventId,omitempty" null:"forbidden"`
	Name         rows.Text `json:"name"`
	Rest         rows.Text `json:"rest"`
	// Mark is "warning" before a run-out, else "none".
	Mark   SurfaceMark `json:"mark"`
	Spoken rows.Text   `json:"spoken"`
}

// SurfaceSingle is the Glance of exactly one subscription. Its name stands in Title.
type SurfaceSingle struct {
	// MemberID opens the Deck on this subscription.
	MemberID string `json:"memberId"`
	// Plan stands beside the title: the plan's name, or how old an old reading is.
	Plan rows.Text `json:"plan"`
	// SpokenRead gives each window the read time shown once in the header of an expiry picture.
	SpokenRead *rows.Text      `json:"spokenRead,omitempty" null:"forbidden"`
	Windows    []SurfaceWindow `json:"windows" schema:"minItems=1,maxItems=3"`
	// Reserve is the row of banked resets, under the windows.
	Reserve *SurfaceReserve `json:"reserve,omitempty" null:"forbidden"`
}

// SurfaceWindow is one window's row: its share and bar, the time until something happens to it, its period and pace.
type SurfaceWindow struct {
	Hover *SurfaceHoverLine `json:"hover,omitempty" null:"forbidden"`
	// The compact card's second line and its typography travel together.
	Second *SurfaceSecondLine `json:"second,omitempty" null:"forbidden"`
	// The continuous fill on a card, independent of the percentage basis.
	RemainingFraction *float64 `json:"remainingFraction,omitempty" null:"forbidden" schema:"minimum=0,maximum=1"`
	// DetailOnly marks a count that is listed on the hover card and is never the main quota: ZCode's MCP calls.
	DetailOnly bool      `json:"detailOnly,omitempty" null:"forbidden"`
	WindowID   string    `json:"windowId,omitempty" null:"forbidden"`
	Name       rows.Text `json:"name"`
	// Value with a unit is a number; without one it is "used up". Detail is the time.
	Value  rows.Text `json:"value"`
	Unit   rows.Text `json:"unit"`
	Detail rows.Text `json:"detail"`
	// Period is how often the window refills; empty when it does not or its length is unknown.
	Period rows.Text `json:"period"`
	// Pace compares what is used with the time gone by, or says when the window runs out; empty when neither is known.
	// PaceBasis is what a run-out assumes, drawn smaller and dropped first.
	Pace      rows.Text       `json:"pace"`
	PaceBasis rows.Text       `json:"paceBasis"`
	Mark      SurfaceMark     `json:"mark"`
	Emphasis  SurfaceEmphasis `json:"emphasis"`
	Bar       *SurfaceBar     `json:"bar,omitempty" null:"forbidden"`
	// Tooltip is what pointing at the row shows.
	Tooltip *rows.Text `json:"tooltip,omitempty" null:"forbidden"`
}

// SurfaceReserve is the banked resets: "Reserve", how many, and when the first one lapses (empty when unknown). On a hover
// card it holds the credits too, and Expiry also says what limits the figures.
type SurfaceReserve struct {
	Name   rows.Text `json:"name"`
	Value  rows.Text `json:"value"`
	Expiry rows.Text `json:"expiry"`
}

// SurfaceStripLane is one lane of the time strip with whose it is. Name is the subscription's name, or the window's under
// Single.
type SurfaceStripLane struct {
	MemberID  string      `json:"memberId"`
	RowID     string      `json:"rowId"`
	VendorKey *string     `json:"vendorKey,omitempty" null:"forbidden"`
	Name      rows.Text   `json:"name"`
	Lane      SurfaceLane `json:"lane"`
}

// SurfaceColumns name what stands in each column of the Glance: "5h", and "Week", "Month" or "Week / Month" (#2607). A title
// is empty when no drawn row has such a window.
type SurfaceColumns struct {
	Short rows.Text `json:"short"`
	Long  rows.Text `json:"long"`
}

// SurfaceCell is one quota of a Glance row, under its column title. A window the title does not name, and a month beside
// weeks, begin their small text with their own name.
type SurfaceCell struct {
	// Value with a unit is a number; without one it is "used up".
	Value rows.Text `json:"value"`
	Unit  rows.Text `json:"unit"`
	// Detail is the small text, DetailShort what to write when it does not fit. Up to four subscriptions every cell says
	// what comes next; from five on only the main number and a used-up quota do, in one rounded-up unit.
	Detail      rows.Text   `json:"detail"`
	DetailShort rows.Text   `json:"detailShort"`
	Mark        SurfaceMark `json:"mark"`
	// Emphasis is "none" for the cell that is not the main number, and for an old value.
	Emphasis SurfaceEmphasis `json:"emphasis"`
	Bar      *SurfaceBar     `json:"bar,omitempty" null:"forbidden"`
}

type SurfaceHoverLine struct {
	Age    *rows.Text `json:"age,omitempty" null:"forbidden"`
	Name   rows.Text  `json:"name"`
	Value  rows.Text  `json:"value"`
	Detail rows.Text  `json:"detail"`
}

type SurfaceSecondLine struct {
	Kind string    `json:"kind"`
	Text rows.Text `json:"text"`
}

// SurfaceRow is one Glance row or one widget tile.
type SurfaceRow struct {
	// The same underlying reason as the card and the Deck, even when the
	// compact layout uses a number in its place.
	Reason *rows.Text `json:"reason,omitempty" null:"forbidden"`
	// Card and Speech belong to the widget's subscription tiles. Neither is needed to read older rows.
	Card   *SurfaceCard       `json:"card,omitempty" null:"forbidden"`
	Speech *SurfaceSpeech     `json:"speech,omitempty" null:"forbidden"`
	Refill *rows.WidgetRefill `json:"refill,omitempty" null:"forbidden"`
	Kind   SurfaceRowKind     `json:"kind"`
	// MemberID opens the Deck on this subscription; empty on "rest", "add", "subscriptions" and a tool that has no member yet. "rest" opens
	// the Deck on all of them; on the Glance its Name says how many and its Plan names them.
	MemberID string `json:"memberId"`
	// RowID and VendorKey choose the brand mark, as on the Deck.
	RowID     string  `json:"rowId"`
	VendorKey *string `json:"vendorKey,omitempty" null:"forbidden"`
	// MarkDimmed draws the brand mark at 45 %.
	MarkDimmed bool      `json:"markDimmed"`
	Name       rows.Text `json:"name"`
	// Plan on the widget is the word that tells two subscriptions of one provider apart, and empty without a second one.
	Plan rows.Text `json:"plan"`
	// PlanIsAge puts the kept reading's time beside the name in dense Glance rows, even when another window is current.
	PlanIsAge bool `json:"planIsAge,omitempty" null:"forbidden"`
	// Label is the window column of the Glance and the word of a widget tile. LabelLong is the one-line caption of a large
	// tile in clients before Reset; no present client draws it.
	Label     rows.Text `json:"label"`
	LabelLong rows.Text `json:"labelLong"`
	// Counted stands under Label while a tile's percentage counts what is used ("已用" / "used"), on a kept reading too.
	// Absent on every other tile, on the Glance and from an older engine.
	Counted *rows.Text `json:"counted,omitempty" null:"forbidden"`
	// Value to Bar are the main number: the plan's quota that stops the user first, never ZCode's MCP call count. Value with
	// a unit is a number; without one it is a word or an amount and is set smaller.
	Value rows.Text `json:"value"`
	Unit  rows.Text `json:"unit"`
	// Detail on a tile in paid use and on one with an amount of money is the word under the figure.
	Detail rows.Text   `json:"detail"`
	// Recovery is the action beside a withheld key on the Glance.
	Recovery *rows.Text `json:"recovery,omitempty" null:"forbidden"`
	Mark   SurfaceMark `json:"mark"`
	// Emphasis is the one part drawn white; the others are grey. "none" greys the whole reading (an old value).
	Emphasis SurfaceEmphasis `json:"emphasis"`
	Bar      *SurfaceBar     `json:"bar,omitempty" null:"forbidden"`
	// Short and Long are the two quota columns of the Glance: five hours, and the week or the month, whichever blocks first.
	// Absent without such a quota, on a row that shows no quota, and on the widget.
	Short *SurfaceCell `json:"short,omitempty" null:"forbidden"`
	Long  *SurfaceCell `json:"long,omitempty" null:"forbidden"`
	// Tile is the state of a widget tile; absent on the Glance.
	Tile SurfaceTile `json:"tile,omitempty" null:"forbidden"`
	// Reset is when the window of a tile starts again, in finished words ("4天后" / "in 4d"). Absent when that
	// is unknown, on every other tile and on the Glance.
	Reset *rows.Text `json:"reset,omitempty" null:"forbidden"`
	// NeedsUser: the last read of this tile's subscription failed for a cause the user has to act on. Absent means no.
	NeedsUser bool `json:"needsUser,omitempty" null:"forbidden"`
	// SpokenPlain is Spoken without the tile's number, for a client that hides percentages. Absent when the tile has none.
	// In paid use it still says when the quota is back.
	SpokenPlain *rows.Text `json:"spokenPlain,omitempty" null:"forbidden"`
	// RunningUntil lights the running lamp; it goes out at that instant.
	RunningUntil *time.Time `json:"runningUntil,omitempty" null:"forbidden"`
	Peak         bool       `json:"peak"`
	Spoken       rows.Text  `json:"spoken"`
	// Lane is this subscription on the Glance's time strip; absent on the widget, "+N", "add", a tool without a member and
	// an account without a quota window, such as a prepaid balance.
	Lane *SurfaceLane `json:"lane,omitempty" null:"forbidden"`
	// Tooltip is what pointing at a Glance row shows: the full sentence behind a short form, and when it was read. Absent on
	// the widget, "add" and a first read.
	Tooltip *rows.Text `json:"tooltip,omitempty" null:"forbidden"`
}

// SurfaceDay is one day label. Without At it stands at the left edge, the moment now.
// SurfaceOldAmount is the month's credit use once its own reading is old (#4697): Text is the whole line, and Read the
// read time that ends it, which may take the next line.
type SurfaceOldAmount struct {
	Text rows.Text `json:"text"`
	Read rows.Text `json:"read"`
}

// SurfaceCard holds the facts of one subscription, including a failure even when its last figures are still valid.
type SurfaceCard struct {
	HeaderAge rows.Text `json:"headerAge"`
	// The native hover reserve uses a duration, unlike the Glance clock.
	HoverReserve *SurfaceReserve `json:"hoverReserve,omitempty" null:"forbidden"`
	// OldMonthly stands in place of the client's own line for the month's credit use. Absent while that amount is
	// current, and from an older engine.
	OldMonthly       *SurfaceOldAmount `json:"oldMonthly,omitempty" null:"forbidden"`
	HeldNote         rows.Text         `json:"heldNote"`
	ReadingState     string            `json:"readingState"`
	Reason           rows.Text         `json:"reason"`
	Guidance         rows.Text         `json:"guidance"`
	CooldownGuidance *rows.Text        `json:"cooldownGuidance,omitempty" null:"forbidden"`
	ActionLabel      rows.Text         `json:"actionLabel"`
	KeptReason       rows.Text         `json:"keptReason"`
	LegendQuota      rows.Text         `json:"legendQuota"`
	LegendTime       rows.Text         `json:"legendTime"`
	StateLabel       rows.Text         `json:"stateLabel"`
	Dimmed           bool              `json:"dimmed"`
	DimmedHeadline   bool              `json:"dimmedHeadline"`
	WrapBasis        bool              `json:"wrapBasis"`
	// The menu can keep this line while the host holds a reading across a restart.
	HeldMenuLine rows.Text `json:"heldMenuLine"`
	// The preference can change even while the engine is restarting.
	UsedMenuLine     rows.Text `json:"usedMenuLine"`
	HeldUsedMenuLine rows.Text `json:"heldUsedMenuLine"`
	// The hover card and menu use the same admitted reading as the tile.
	Conclusion rows.Text `json:"conclusion"`
	Basis      rows.Text `json:"basis"`
	MenuLine   rows.Text `json:"menuLine"`
	// The host selects this alternative only for the admitted starting-balance ring.
	WalletMenu   *SurfaceWalletMenu `json:"walletMenu,omitempty" null:"forbidden"`
	MainWindowID string             `json:"mainWindowId,omitempty" null:"forbidden"`
	Name         rows.Text          `json:"name"`
	Plan         rows.Text          `json:"plan"`
	Windows      []SurfaceWindow    `json:"windows"`
	Reserve      *SurfaceReserve    `json:"reserve,omitempty" null:"forbidden"`
	PeakUntil    *time.Time         `json:"peakUntil,omitempty" null:"forbidden"`
	LastOK       rows.Text          `json:"lastOk"`
	Cause        rows.Text          `json:"cause"`
	NextStep     rows.Text          `json:"nextStep"`
	Today        rows.Text          `json:"today"`
	SevenDays    rows.Text          `json:"sevenDays"`
	Balance      rows.Text          `json:"balance"`
	ResetEvent   rows.Text          `json:"resetEvent"`
}

// SurfaceWalletMenu carries the two finished descriptions and the figures they require.
type SurfaceWalletMenu struct {
	StartingBalance string    `json:"startingBalance"`
	Percent         int       `json:"percent" schema:"minimum=0,maximum=100"`
	Remaining       rows.Text `json:"remaining"`
	Used            rows.Text `json:"used"`
}

// SurfaceSpeech gives the parts in reading order. A hidden percentage can be omitted independently of the state.
type SurfaceSpeech struct {
	Name     rows.Text `json:"name"`
	Tag      rows.Text `json:"tag"`
	Window   rows.Text `json:"window"`
	Value    rows.Text `json:"value"`
	State    rows.Text `json:"state"`
	Timing   rows.Text `json:"timing"`
	Running  rows.Text `json:"running"`
	LastRead rows.Text `json:"lastRead"`
	NextStep rows.Text `json:"nextStep"`
}

type SurfaceDay struct {
	At    *time.Time `json:"at,omitempty" null:"forbidden"`
	Label rows.Text  `json:"label"`
}

// SurfaceLane is when the subscription can be used in the range of the strip, and when its longer windows reset.
type SurfaceLane struct {
	// Bands follow each other from now on without a gap; the last one has no end and runs to the right edge.
	Bands  []SurfaceBand `json:"bands"`
	Resets []time.Time   `json:"resets"`
	// Announced are the places of official resets that are announced and not yet confirmed.
	Announced []time.Time `json:"announced,omitempty" null:"forbidden" schema:"maxItems=8"`
	// Peaks are the official peak hours in which the subscription can be used, or all of them on an old reading. None on
	// thirty days.
	Peaks []SurfacePeak `json:"peaks,omitempty" null:"forbidden" schema:"maxItems=32"`
}

// SurfacePeak is a hatched part of a lane. Without Until it goes on to the right edge.
type SurfacePeak struct {
	From      time.Time  `json:"from"`
	Until     *time.Time `json:"until,omitempty" null:"forbidden"`
	Tentative bool       `json:"tentative"`
}

type SurfaceBand struct {
	Usable bool       `json:"usable"`
	Until  *time.Time `json:"until,omitempty" null:"forbidden"`
	// Time is the end of the segment, or the return past the strip's range, as finished text; TimeShort is what to write
	// when it does not fit; it never leaves out another day. Both absent without a known end and on an old reading.
	Time      *rows.Text `json:"time,omitempty" null:"forbidden"`
	TimeShort *rows.Text `json:"timeShort,omitempty" null:"forbidden"`
}

type SurfaceBar struct {
	// Lit of the twelve segments; Needle is the share of the window's time still ahead, absent when its reset is unknown.
	Lit    int      `json:"lit" schema:"minimum=0,maximum=12"`
	Needle *float64 `json:"needle,omitempty" null:"forbidden" schema:"minimum=0,maximum=1"`
}
