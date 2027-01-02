// SPDX-License-Identifier: MIT
package advise

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// #4668: the advice reckons to the latest moment an announcement names.
func TestAnnouncedResetLatestMoment(t *testing.T) {
	record := func(schedule string) json.RawMessage {
		return json.RawMessage(`{"id":"reset","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-10-14T09:00:00Z","schedule":` + schedule + `}`)
	}
	at := func(day, hour int) time.Time { return time.Date(2026, 10, day, hour, 0, 0, 0, time.UTC) }
	for _, tc := range []struct {
		name, schedule string
		want           time.Time // zero: no announced time, so the regular reset counts
		dated          bool
	}{
		{"exact time", `{"precision":"deadline","from":"2026-10-15T06:00:00Z","through":"2026-10-15T06:00:00Z"}`, at(15, 6), false},
		{"window of hours", `{"precision":"window","from":"2026-10-14T22:00:00Z","through":"2026-10-15T06:00:00Z"}`, at(15, 6), false},
		{"one time without an end", `{"precision":"approximate","from":"2026-10-15T06:00:00Z"}`, at(15, 6), false},
		{"date only: the end of that day", `{"precision":"date","from":"2026-10-14T00:00:00Z","through":"2026-10-14T00:00:00Z"}`, at(15, 0), true},
		{"no time", `{"precision":"window"}`, time.Time{}, false},
		{"passed", `{"precision":"deadline","through":"2026-10-14T09:30:00Z"}`, time.Time{}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := announcedDigest(record(tc.schedule))
			a := announcedAccount("medium", now, 53, now.Add(6*24*time.Hour))
			es := derive(t, nil, d, a)
			i := slices.IndexFunc(es, func(e Event) bool { return e.AnnouncedAt != nil })
			if tc.want.IsZero() {
				if i >= 0 {
					t.Fatalf("no announced time, got %+v", es[i])
				}
				return
			}
			if i < 0 || !es[i].AnnouncedAt.Equal(tc.want) || es[i].AnnouncedDate != tc.dated {
				t.Fatalf("events = %+v, want %v (date only %t)", es, tc.want, tc.dated)
			}
			boundaries := Boundaries(Input{Report: quota.Report{Accounts: []quota.Account{a}}, Digest: d, Now: now})
			if !slices.ContainsFunc(boundaries, tc.want.Equal) {
				t.Errorf("no boundary at %v: %v", tc.want, boundaries)
			}
		})
	}
}

// A date-only announcement stays news until its day is over.
func TestDateOnlyAnnouncementIsNewsThroughItsDay(t *testing.T) {
	d := announcedDigest(json.RawMessage(`{"id":"reset","provider":"openai","eventType":"direct_reset_announced","status":"upstream-announced","publishedAt":"2026-10-14T09:00:00Z","schedule":{"precision":"date","from":"2026-10-14T00:00:00Z","through":"2026-10-14T00:00:00Z"}}`))
	// A window that resets before the day ends takes no hint, so the announcement is listed as news.
	a := announcedAccount("medium", now, 53, now.Add(8*time.Hour))
	es := derive(t, nil, d, a)
	if !slices.ContainsFunc(es, func(e Event) bool { return e.Type == PublicReset }) {
		t.Fatalf("events = %+v", es)
	}
}
