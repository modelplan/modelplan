// SPDX-License-Identifier: MIT
package resetevents

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// MP-04: a date-only window ends with that whole day, so the wire keeps an unconfirmed announcement until 24 h past
// the END of that day (marker + 48 h), the deadline the cockpit's pendingBound and the widget card use. Any earlier
// wire expiry would hide the notice from both before they would retire it.
func TestDateOnlyAnnouncementLivesToTheEndOfItsDayPlus24h(t *testing.T) {
	marker := time.Date(2026, 11, 14, 8, 0, 0, 0, time.UTC)
	projection := rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool}}}
	r := record{ID: "date1", Provider: "openai", EventType: "direct_reset_announced", Status: "upstream-announced",
		PublishedAt: marker.Add(-48 * time.Hour), Schedule: &Schedule{Precision: "date", From: marker.Add(-24 * time.Hour), Through: marker}}
	exact := record{ID: "exact1", Provider: "openai", EventType: "direct_reset_announced", Status: "upstream-announced",
		PublishedAt: marker.Add(-48 * time.Hour), Schedule: &Schedule{Precision: "deadline", From: marker, Through: marker}}
	for _, c := range []struct {
		name   string
		r      record
		expiry time.Time
	}{{"date", r, marker.Add(48 * time.Hour)}, {"deadline", exact, marker.Add(24 * time.Hour)}} {
		for _, at := range []time.Duration{30 * time.Hour, 47 * time.Hour, 24*time.Hour - time.Second} {
			events, _ := Project(publication(t, c.r), projection, marker.Add(at))
			want := marker.Add(at).Before(c.expiry)
			if (len(events) == 1) != want {
				t.Errorf("%s at marker+%v: %d events, want present=%v", c.name, at, len(events), want)
			}
			if len(events) == 1 && !events[0].ExpiresAt.Equal(c.expiry) {
				t.Errorf("%s: ExpiresAt = %v, want %v", c.name, events[0].ExpiresAt, c.expiry)
			}
		}
		if events, _ := Project(publication(t, c.r), projection, c.expiry); len(events) != 0 {
			t.Errorf("%s: still emitted at its expiry", c.name)
		}
	}
	// The AIhot fallback uses the same projector.
	d := publication(t, r)
	if events := ProjectFallback(d.Resets, projection, marker.Add(30*time.Hour), NewMemo()); len(events) != 1 || !events[0].ExpiresAt.Equal(marker.Add(48*time.Hour)) {
		t.Errorf("fallback: %+v", events)
	}
}

func TestMP10DateAnnouncementsPublishedOnTheirLastDay(t *testing.T) {
	marker := time.Date(2026, 12, 11, 0, 0, 0, 0, time.FixedZone("fixture", 8*3600))
	end := marker.AddDate(0, 0, 1)
	expiry := end.Add(awaitingLifetime)
	projection := rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool}}}
	for _, tc := range []struct {
		name          string
		from, publish time.Time
		want          bool
	}{
		{"multi-day", marker.AddDate(0, 0, -1), marker.Add(12 * time.Hour), true},
		{"single-day", marker, marker.Add(12 * time.Hour), true},
		{"at the effective end", marker, end, false},
		{"reversed dates", marker.AddDate(0, 0, 1), marker.Add(12 * time.Hour), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := record{ID: "same-day", Provider: "openai", EventType: "direct_reset_announced", Status: "upstream-announced",
				PublishedAt: tc.publish, Schedule: &Schedule{Precision: "date", From: tc.from, Through: marker}}
			d := publication(t, r)
			for _, now := range []time.Time{tc.publish, expiry.Add(-time.Second)} {
				events, _ := Project(d, projection, now)
				fallback := ProjectFallback(d.Resets, projection, now, NewMemo())
				if (len(events) == 1) != tc.want || (len(fallback) == 1) != tc.want {
					t.Errorf("at %s: %d published and %d fallback events, want present=%v", now, len(events), len(fallback), tc.want)
				}
				if len(events) == 1 && (!events[0].ExpiresAt.Equal(expiry) || !events[0].Schedule.Through.Equal(marker)) {
					t.Errorf("date marker or expiry changed: %+v", events[0])
				}
			}
			if events, _ := Project(d, projection, expiry); len(events) != 0 {
				t.Errorf("event still present at %s expiry: %+v", expiry, events)
			}
		})
	}
}
