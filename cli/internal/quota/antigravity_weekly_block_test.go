package quota

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Fixture shaped like Token Monitor@9a9ac76a tests/electron/edgeDockLimitCard.test.js (antigravityWeeklyBlockNote).
const antigravityWeeklyBlockNote = "You have hit your weekly limit, the 5-hour limit does not currently apply. Your weekly limit will fully refresh in 20 hours, 50 minutes."

func antigravityBlockSummary(weeklyFraction, fiveHourExtra string) string {
	return `{"response":{"groups":[{"displayName":"Claude and GPT models","buckets":[
 {"bucketId":"3p-5h","displayName":"Five Hour Limit","disabled":true` + fiveHourExtra + `},
 {"bucketId":"3p-weekly","displayName":"Weekly Limit","remainingFraction":` + weeklyFraction + `,"resetTime":"2030-06-03T04:00:00Z"}]}]}}`
}

func antigravityKinds(e nativeCacheEntry) string {
	var got []string
	for _, w := range e.Windows {
		reset := "-"
		if w.ResetsAt != nil {
			reset = "reset"
		}
		used := "?"
		if w.UsedPercent != nil {
			used = fmt.Sprintf("%.0f", *w.UsedPercent)
		}
		got = append(got, fmt.Sprintf("%s %s %s", w.Kind, used, reset))
	}
	return strings.Join(got, ",")
}

func TestAntigravityBlockedFiveHourShowsExhausted(t *testing.T) {
	note := `,"description":"` + antigravityWeeklyBlockNote + `"`
	reset := `,"resetTime":"2030-06-03T01:00:00Z"`
	cases := []struct{ name, summary, want string }{
		{"weekly exhausted, blocked note", antigravityBlockSummary("0", note), "five_hour 100 reset,weekly 100 reset"},
		// Was "five_hour ? reset": the service sends a reset time on a blocked bucket too, and Token Monitor@55ea864e
		// no longer asks for its absence (#2861).
		{"five-hour has its own reset", antigravityBlockSummary("0", note+reset), "five_hour 100 reset,weekly 100 reset"},
		{"own reset, other reason", antigravityBlockSummary("0", `,"description":"No five-hour reading."`+reset), "five_hour ? reset,weekly 100 reset"},
		{"own reset, weekly not exhausted", antigravityBlockSummary("0.25", note+reset), "five_hour ? reset,weekly 75 reset"},
		{"own reset, a second five-hour bucket", antigravityBlockSummary("0", note+reset+`},{"bucketId":"3p-5h","remainingFraction":0.5`), "five_hour ? reset,five_hour 50 -,weekly 100 reset"},
		{"no reading, other reason", antigravityBlockSummary("0", `,"description":"No five-hour reading."`), "five_hour ? -,weekly 100 reset"},
		{"weekly not exhausted", antigravityBlockSummary("0.25", note), "five_hour ? -,weekly 75 reset"},
		{"weekly rounds near zero only", antigravityBlockSummary("0.0000004", note), "five_hour ? -,weekly 100 reset"},
		{"weekly has no reading", antigravityBlockSummary("null", note), "five_hour ? -,weekly ? reset"},
		{"no description", antigravityBlockSummary("0", ""), "five_hour ? -,weekly 100 reset"},
		{"a second five-hour bucket", antigravityBlockSummary("0", note+`},{"bucketId":"3p-5h","remainingFraction":0.5`), "five_hour ? -,five_hour 50 -,weekly 100 reset"},
	}
	for _, c := range cases {
		e := parseAntigravitySummary([]byte(c.summary), now)
		if e.Status != "ok" {
			t.Fatalf("%s: %+v", c.name, e)
		}
		if got := antigravityKinds(e); got != c.want {
			t.Fatalf("%s: got %q want %q", c.name, got, c.want)
		}
		for _, w := range e.Windows {
			if w.Kind == "five_hour" && w.Limit != "Claude/GPT" {
				t.Fatalf("%s: limit %q", c.name, w.Limit)
			}
		}
	}
}

func TestAntigravityWeeklyBlockEndsAtReset(t *testing.T) {
	note := `,"description":"` + antigravityWeeklyBlockNote + `"`
	e := parseAntigravitySummary([]byte(antigravityBlockSummary("0", note)), now)
	if e.Status != "ok" || len(e.Windows) != 2 {
		t.Fatal(e)
	}
	session, week := e.Windows[0], e.Windows[1]
	reset := *week.ResetsAt
	evalWindow(&session, reset.Add(-time.Nanosecond))
	if session.RemainingPercent == nil || *session.RemainingPercent != 0 {
		t.Fatalf("before reset: %+v", session)
	}
	evalWindow(&week, reset)
	evalWindow(&session, reset)
	if week.RemainingPercent != nil || session.RemainingPercent != nil || session.UsedPercent != nil {
		t.Fatalf("at reset: week=%v, five-hour=%+v", week.RemainingPercent, session)
	}
}

// The blocked row shows zero left and keeps the reset time the service sent on that bucket, not the weekly one (#2861).
func TestAntigravityBlockedFiveHourKeepsItsOwnReset(t *testing.T) {
	note := `,"description":"` + antigravityWeeklyBlockNote + `"`
	e := parseAntigravitySummary([]byte(antigravityBlockSummary("0", note+`,"resetTime":"2030-06-03T01:00:00Z"`)), now)
	if e.Status != "ok" || len(e.Windows) != 2 {
		t.Fatalf("%+v", e)
	}
	w := e.Windows[0]
	if w.Kind != "five_hour" || !w.Disabled || w.UsedPercent == nil || *w.UsedPercent != 100 {
		t.Fatalf("blocked row: %+v", w)
	}
	if want := time.Date(2030, 6, 3, 1, 0, 0, 0, time.UTC); w.ResetsAt == nil || !w.ResetsAt.Equal(want) {
		t.Fatalf("reset: got %v want %v", w.ResetsAt, want)
	}
	// Once that time passes, the shared evaluation withdraws the figure like any other window's.
	evalWindow(&w, *w.ResetsAt)
	if w.UsedPercent != nil || w.RemainingPercent != nil || w.UnknownReason != "reset_passed" {
		t.Fatalf("passed reset: %+v", w)
	}
}
