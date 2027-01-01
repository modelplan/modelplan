// SPDX-License-Identifier: MIT
package history

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

func inZone(t *testing.T, name string) *time.Location {
	t.Helper()
	zone, err := time.LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	old := time.Local
	time.Local = zone
	t.Cleanup(func() { time.Local = old })
	return zone
}

type seen struct {
	at    time.Time
	used  float64
	reset time.Time
	plan  string
}

// watching is an empty ledger that admits the test's readings: it admits none older than itself.
func watching(t *testing.T) string {
	t.Helper()
	cache := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(PacePath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(PacePath(cache), []byte(`{"schemaVersion":1,"since":"2026-01-01T00:00:00Z","cycles":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	return cache
}

func observeSeen(t *testing.T, cache string, r seen, change ...func(*quota.Window)) {
	t.Helper()
	report := boundPaceReport(reading("codex", "m", "high", "", r.used, r.at, r.reset))
	report.Accounts[0].Plan = r.plan
	for _, f := range change {
		f(&report.Accounts[0].Windows[0])
	}
	if err := Observe(cache, report, r.at); err != nil {
		t.Fatal(err)
	}
}

func daysLedger(t *testing.T, readings ...seen) PaceLedger {
	t.Helper()
	cache := watching(t)
	for _, r := range readings {
		observeSeen(t, cache, r)
	}
	return mustPace(t, cache)
}

// daysText writes one day as "date state used since", for one comparison of the whole list.
func daysText(days []QuotaDay) string {
	var out []string
	for _, d := range days {
		line := d.Day + " " + string(d.State)
		if d.UsedPercent != nil {
			line += fmt.Sprintf(" %g", *d.UsedPercent)
		}
		if d.Since != nil {
			line += " " + d.Since.In(time.Local).Format("15:04")
		}
		if d.Today {
			line += " today"
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

func weekQuery(reset time.Time) QuotaDaysQuery {
	return QuotaDaysQuery{SubscriptionRef: "account-a", Source: "codex", Kind: "weekly", Limit: func(raw string) bool { return raw == "" },
		ResetsAt: reset, Length: 7 * 24 * time.Hour}
}

func wantDays(t *testing.T, l PaceLedger, q QuotaDaysQuery, now time.Time, want ...string) {
	t.Helper()
	if got := daysText(l.QuotaDays(q, now)); got != strings.Join(want, "\n") {
		t.Errorf("days:\n%s\nwant:\n%s", got, strings.Join(want, "\n"))
	}
}

func TestQuotaDaysAcrossMidnight(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 11, day, hour, minute, 0, 0, zone) }
	reset := at(9, 0, 0)
	l := daysLedger(t,
		seen{at(2, 0, 30), 0, reset, ""}, seen{at(2, 5, 0), 4, reset, ""}, seen{at(2, 10, 0), 9, reset, ""},
		// The rise from 9 to 15 across midnight belongs to neither day.
		seen{at(3, 0, 20), 15, reset, ""}, seen{at(3, 5, 0), 18, reset, ""},
		seen{at(4, 0, 20), 18, reset, ""}, seen{at(4, 4, 0), 18, reset, ""},
	)
	wantDays(t, l, weekQuery(reset), at(5, 9, 0),
		"2026-11-02 complete 9",
		"2026-11-03 complete 3",
		"2026-11-04 nothing_used 0",
		"2026-11-05 no_reading today")
}

func TestQuotaDaysLateFirstReadingAndSingleReading(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 11, day, hour, minute, 0, 0, zone) }
	reset := at(9, 0, 0)
	l := daysLedger(t,
		seen{at(2, 9, 10), 20, reset, ""}, seen{at(2, 11, 0), 32, reset, ""},
		// The night's silence sets the ledger's cross-midnight gap mark; it is not a gap inside this day.
		seen{at(3, 1, 1), 40, reset, ""}, seen{at(3, 2, 0), 40, reset, ""},
		seen{at(4, 13, 0), 55, reset, ""},
		seen{at(5, 1, 0), 60, reset, ""}, seen{at(5, 2, 0), 61, reset, ""},
	)
	wantDays(t, l, weekQuery(reset), at(5, 3, 0),
		"2026-11-02 since 12 09:10",
		"2026-11-03 since 0 01:01",
		"2026-11-04 not_enough_readings",
		"2026-11-05 complete 1 today")
}

func TestQuotaDaysGapAndDropInsideADay(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(day, hour int) time.Time { return time.Date(2026, 11, day, hour, 0, 0, 0, zone) }
	reset := at(9, 0)
	l := daysLedger(t,
		seen{at(2, 0), 1, reset, ""}, seen{at(2, 8), 5, reset, ""}, // 8 h of silence inside the day
		seen{at(3, 0), 10, reset, ""}, seen{at(3, 2), 30, reset, ""}, seen{at(3, 3), 25, reset, ""}, seen{at(3, 4), 35, reset, ""},
		// The meter fell between two days: each day's own readings are on one side of it.
		seen{at(4, 0), 2, reset, ""}, seen{at(4, 3), 8, reset, ""},
	)
	wantDays(t, l, weekQuery(reset), at(4, 4),
		"2026-11-02 not_enough_readings",
		"2026-11-03 not_enough_readings",
		"2026-11-04 complete 6 today")
}

func TestQuotaDaysResetInsideADayAndFirstDayOfACycle(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 11, day, hour, minute, 0, 0, zone) }
	old, next := at(3, 10, 40), at(10, 10, 40)
	l := daysLedger(t,
		seen{at(2, 0, 10), 70, old, ""}, seen{at(2, 5, 0), 80, old, ""},
		seen{at(3, 8, 0), 90, old, ""}, seen{at(3, 11, 0), 1, next, ""}, seen{at(3, 15, 0), 7, next, ""},
		seen{at(4, 0, 10), 10, next, ""}, seen{at(4, 1, 0), 12, next, ""},
	)
	// The cycle's first day has readings on both sides of the reset; no earlier day is listed.
	wantDays(t, l, weekQuery(next), at(4, 2, 0),
		"2026-11-03 not_enough_readings",
		"2026-11-04 complete 2 today")
	// An early reset, with no reading of the old cycle that day: both readings are on the new side.
	early := at(12, 9, 0)
	l = daysLedger(t,
		seen{at(4, 1, 0), 60, old.AddDate(0, 0, 7), ""},
		seen{at(5, 9, 30), 0, early, ""}, seen{at(5, 12, 0), 5, early, ""},
	)
	wantDays(t, l, weekQuery(early), at(5, 13, 0), "2026-11-05 since 5 09:30 today")
}

func TestQuotaDaysNeverSubtractAcrossAPlanChange(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(hour int) time.Time { return time.Date(2026, 11, 3, hour, 0, 0, 0, zone) }
	reset := at(0).AddDate(0, 0, 6)
	// The plan changed during the day: only the present plan's readings count, and not as a whole day.
	l := daysLedger(t, seen{at(0), 10, reset, "plus"}, seen{at(2), 20, reset, "plus"}, seen{at(3), 5, reset, "pro"}, seen{at(4), 8, reset, "pro"})
	wantDays(t, l, weekQuery(reset), at(5), "2026-11-02 no_reading", "2026-11-03 since 3 03:00 today")
	// It changed and changed back: the present plan's two readings have another plan between them.
	l = daysLedger(t, seen{at(0), 10, reset, "pro"}, seen{at(2), 3, reset, "plus"}, seen{at(4), 30, reset, "pro"})
	wantDays(t, l, weekQuery(reset), at(5), "2026-11-02 no_reading", "2026-11-03 not_enough_readings today")
}

// The clock moves by an hour: the day of 23 hours and the day of 25 are each one day.
func TestQuotaDaysAcrossTheClockChange(t *testing.T) {
	zone := inZone(t, "America/Los_Angeles")
	for _, change := range []struct {
		month time.Month
		day   int
		hours time.Duration
	}{{time.March, 8, 23}, {time.November, 1, 25}} {
		at := func(day, hour, minute int) time.Time {
			return time.Date(2026, change.month, day, hour, minute, 0, 0, zone)
		}
		if got := at(change.day+1, 0, 0).Sub(at(change.day, 0, 0)); got != change.hours*time.Hour {
			t.Fatalf("day is %v", got)
		}
		reset := at(change.day+3, 0, 0)
		var readings []seen
		used := 10.0
		for when := at(change.day, 0, 30); when.Before(at(change.day, 23, 30)); when = when.Add(2 * time.Hour) {
			readings = append(readings, seen{when, used, reset, ""})
			used++
		}
		last := at(change.day, 23, 30)
		readings = append(readings, seen{last, used, reset, ""},
			seen{at(change.day+1, 0, 30), used + 4, reset, ""}, seen{at(change.day+1, 1, 0), used + 5, reset, ""})
		l := daysLedger(t, readings...)
		var days []QuotaDay
		for _, d := range l.QuotaDays(weekQuery(reset), at(change.day+1, 2, 0)) {
			if d.State != DayNoReading {
				days = append(days, d)
			}
		}
		want := fmt.Sprintf("%s complete %g\n%s complete 1 today",
			at(change.day, 12, 0).Format(time.DateOnly), used-10, at(change.day+1, 12, 0).Format(time.DateOnly))
		if got := daysText(days); got != want {
			t.Errorf("%v: days:\n%s\nwant:\n%s", change.month, got, want)
		}
		// Every date of the cycle once, whatever its length.
		all := l.QuotaDays(weekQuery(reset), at(change.day+1, 2, 0))
		for i := 1; i < len(all); i++ {
			previous, _ := time.Parse(time.DateOnly, all[i-1].Day)
			if previous.AddDate(0, 0, 1).Format(time.DateOnly) != all[i].Day {
				t.Errorf("%v: %s follows %s", change.month, all[i].Day, all[i-1].Day)
			}
		}
	}
}

// The clock's time zone moved back: one date then holds readings of more than one day.
func TestQuotaDaysAfterAMoveWest(t *testing.T) {
	tokyo := inZone(t, "Asia/Tokyo")
	first := time.Date(2026, 11, 3, 0, 30, 0, 0, tokyo)
	reset := first.Add(5 * 24 * time.Hour)
	readings := []seen{}
	for i := range 6 {
		readings = append(readings, seen{first.Add(time.Duration(i) * 5 * time.Hour), float64(i), reset, ""})
	}
	cache := watching(t)
	for _, r := range readings {
		observeSeen(t, cache, r)
	}
	inZone(t, "America/Los_Angeles")
	for i := 6; i < 9; i++ {
		observeSeen(t, cache, seen{first.Add(time.Duration(i) * 5 * time.Hour), float64(i), reset, ""})
	}
	l := mustPace(t, cache)
	days := l.QuotaDays(weekQuery(reset), first.Add(41*time.Hour))
	for _, d := range days {
		if d.Day == "2026-11-03" && d.State != DayNotEnough {
			t.Errorf("a date of %v is read as one day: %s", 40*time.Hour, daysText(days))
		}
	}
}

func TestQuotaDaysOnlyThisSubscriptionCycleAndLimit(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(hour int) time.Time { return time.Date(2026, 11, 3, hour, 0, 0, 0, zone) }
	reset := at(0).AddDate(0, 0, 6)
	l := daysLedger(t, seen{at(0), 1, reset, ""}, seen{at(2), 4, reset, ""})
	for name, change := range map[string]func(*QuotaDaysQuery){
		"another subscription": func(q *QuotaDaysQuery) { q.SubscriptionRef = "account-b" },
		"another source":       func(q *QuotaDaysQuery) { q.Source = "claude-code" },
		"another window kind":  func(q *QuotaDaysQuery) { q.Kind = "monthly" },
		"another limit":        func(q *QuotaDaysQuery) { q.Limit = func(raw string) bool { return raw == "Opus" } },
		"another cycle":        func(q *QuotaDaysQuery) { q.ResetsAt = reset.AddDate(0, 0, 7) },
	} {
		q := weekQuery(reset)
		change(&q)
		for _, d := range l.QuotaDays(q, at(3)) {
			if d.UsedPercent != nil {
				t.Errorf("%s: %+v", name, d)
			}
		}
	}
	// A length the source does not report: the list starts at the first day the cycle was seen.
	q := weekQuery(reset)
	q.Kind, q.Length = "weekly", 0
	wantDays(t, l, q, at(3), "2026-11-03 complete 3 today")
	// A cycle whose reset has passed is no longer the present one.
	if got := l.QuotaDays(weekQuery(reset), reset); len(got) != 0 {
		t.Errorf("after the reset: %+v", got)
	}
}

func TestQuotaDaysMonthly(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(day, hour int) time.Time { return time.Date(2026, 11, day, hour, 0, 0, 0, zone) }
	reset := at(28, 0)
	cache := watching(t)
	for _, r := range []seen{{at(2, 0), 3, reset, ""}, {at(2, 20), 9, reset, ""}} {
		observeSeen(t, cache, r, func(w *quota.Window) { w.Kind, w.WindowMinutes = "monthly", 43200 })
	}
	q := weekQuery(reset)
	q.Kind, q.Length = "monthly", 30*24*time.Hour
	days := mustPace(t, cache).QuotaDays(q, at(3, 0))
	if len(days) != 6 || days[0].Day != "2026-10-29" || days[4].State != DayComplete || *days[4].UsedPercent != 6 {
		t.Fatalf("monthly days: %s", daysText(days))
	}
}

// A reset before its time shows in no percentage that fell, only in the boundary that moved.
func TestQuotaDaysEarlyResetBetweenTwoReadings(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(hour int) time.Time { return time.Date(2026, 11, 3, hour, 0, 0, 0, zone) }
	old, next := at(0).AddDate(0, 0, 4), at(2).AddDate(0, 0, 7)
	l := daysLedger(t, seen{at(0), 5, old, ""}, seen{at(2), 8, next, ""})
	wantDays(t, l, weekQuery(next), at(3), "2026-11-03 not_enough_readings today")
	// A window nobody has used yet moves its boundary with every reading: nothing was used, then something was.
	l = daysLedger(t, seen{at(0), 0, at(0).AddDate(0, 0, 7), ""}, seen{at(2), 0, next, ""})
	wantDays(t, l, weekQuery(next), at(3), "2026-11-03 nothing_used 0 today")
	l = daysLedger(t, seen{at(0), 0, at(0).AddDate(0, 0, 7), ""}, seen{at(2), 3, next, ""})
	wantDays(t, l, weekQuery(next), at(3), "2026-11-03 complete 3 today")
}

// A ledger written before the mark of a break inside a day existed: a marked day stays unknown.
func TestQuotaDaysOfAnOlderLedger(t *testing.T) {
	zone := inZone(t, "UTC")
	at := func(day, hour int) time.Time { return time.Date(2026, 11, day, hour, 0, 0, 0, zone) }
	reset := at(9, 0)
	l := daysLedger(t, seen{at(2, 0), 1, reset, ""}, seen{at(2, 1), 4, reset, ""}, seen{at(3, 0), 6, reset, ""}, seen{at(3, 1), 7, reset, ""})
	for i := range l.Days {
		l.Days[i].Broken = nil
	}
	wantDays(t, l, weekQuery(reset), at(3, 2),
		"2026-11-02 complete 3",
		"2026-11-03 not_enough_readings today") // the night's gap mark, with no way to tell where the gap was
}

func TestQuotaDaysOfAnOlderLedgerAfterEarlyReset(t *testing.T) {
	inZone(t, "UTC")
	start := time.Date(2026, 11, 3, 0, 0, 0, 0, time.UTC)
	end := start.Add(2 * time.Hour)
	old, next := start.AddDate(0, 0, 4), end.AddDate(0, 0, 7)
	l := daysLedger(t, seen{start, 5, old, ""}, seen{end, 8, next, ""})
	l.Days[0].Broken = nil
	wantDays(t, l, weekQuery(next), end, "2026-11-03 not_enough_readings today")
	// Returning to the original boundary makes its cycle span both readings.
	l = daysLedger(t, seen{start, 5, next, ""}, seen{start.Add(time.Hour), 6, old, ""}, seen{end, 8, next, ""})
	l.Days[0].Broken = nil
	wantDays(t, l, weekQuery(next), end, "2026-11-03 not_enough_readings today")
	l.Cycles = nil
	wantDays(t, l, weekQuery(next), end, "2026-11-03 not_enough_readings today")
}
