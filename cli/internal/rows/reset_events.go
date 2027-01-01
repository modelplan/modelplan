// SPDX-License-Identifier: MIT
package rows

import "time"

type ResetSource struct {
	Kind          string      `json:"kind"`
	PublicationID string      `json:"publicationId"`
	URL           string      `json:"url,omitempty" null:"coalesced"`
	Links         []ResetLink `json:"links,omitempty" null:"coalesced"`
}

// ResetLink is one typed citation. Display order is the client's choice; the
// producer publishes links in a stable type order.
type ResetLink struct {
	Type string `json:"type"`
	URL  string `json:"url"`
}
type ResetSchedule struct {
	Precision string    `json:"precision"`
	From      time.Time `json:"from"`
	Through   time.Time `json:"through"`
}

// Moment places a schedule on the Deck and native Glance: a date at the start of the midpoint's local day,
// an exact deadline as given, else the middle of the window on the day's half-hour grid.
func (s ResetSchedule) Moment(zone *time.Location) time.Time {
	at := s.From
	if !s.Through.IsZero() {
		at = at.Add(s.Through.Sub(s.From) / 2)
	}
	y, m, d := at.In(zone).Date()
	start := time.Date(y, m, d, 0, 0, 0, 0, zone)
	switch {
	case s.Precision == "date":
		return start
	case s.Precision == "deadline" && s.Through.Equal(s.From):
		return s.From
	}
	return start.Add(at.Sub(start).Truncate(30 * time.Minute))
}

// ResetArrival is local to one verified subscription. Omission means unknown.
type ResetArrival struct {
	SubscriptionRef string     `json:"subscriptionRef" schema:"maxLength=160"`
	State           string     `json:"state"`
	ArrivedAt       *time.Time `json:"arrivedAt,omitempty" null:"forbidden"`
}

type ResetEvent struct {
	Arrivals []ResetArrival `json:"arrivals,omitempty" null:"forbidden" schema:"maxItems=128"`
	Version  int            `json:"version"`
	ID       string         `json:"id"`
	Provider string         `json:"provider"`
	RowID    string         `json:"rowId"`
	Status   string         `json:"status"`
	// Kind is "reset_credit" (banked resets issued) or "direct_reset" (usage
	// limits reset). Absent from older producers; clients treat it as direct_reset.
	Kind string `json:"kind,omitempty" null:"coalesced"`
	// ConfirmedAt is present only on a confirmed event: the publication's own
	// confirmation time when it has one, otherwise when this CLI first read the
	// confirmation (ConfirmedAtBasis "observed" after it had read the
	// announcement, "firstSeen" otherwise, which is an upper bound).
	ConfirmedAt      *time.Time     `json:"confirmedAt,omitempty" null:"coalesced"`
	ConfirmedAtBasis string         `json:"confirmedAtBasis,omitempty" null:"coalesced"`
	Confirms         string         `json:"confirms,omitempty" null:"coalesced"`
	PlanIDs          []string       `json:"planIds,omitempty" null:"coalesced"`
	PublishedAt      time.Time      `json:"publishedAt"`
	Schedule         *ResetSchedule `json:"schedule,omitempty" null:"coalesced"`
	ExpiresAt        time.Time      `json:"expiresAt"`
	Source           ResetSource    `json:"source"`
}

// ResetTime is the time a direct reset can show for this subscription.
// The engine's first sight of a confirmation only starts its news clock.
func (e ResetEvent) ResetTime(ref *string) *time.Time {
	if ref != nil && *ref != "" {
		for _, a := range e.Arrivals {
			if a.SubscriptionRef == *ref && a.State == "arrived" && a.ArrivedAt != nil {
				return a.ArrivedAt
			}
		}
	}
	if e.ConfirmedAtBasis == "observed" || e.ConfirmedAtBasis == "firstSeen" {
		return nil
	}
	return e.ConfirmedAt
}
