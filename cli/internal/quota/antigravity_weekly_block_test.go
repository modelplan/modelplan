package quota

import (
	"fmt"
	"strings"
	"testing"
)

// Fixture shaped like Token Monitor@9a9ac76a tests/electron/edgeDockLimitCard.test.js (antigravityWeeklyBlockNote).
const antigravityWeeklyBlockNote = "You have hit your weekly limit, the 5-hour limit does not currently apply. Your weekly limit will fully refresh in 20 hours, 50 minutes."

func antigravityBlockSummary(weeklyFraction, fiveHourExtra string) string {
	return `{"response":{"groups":[{"displayName":"Claude and GPT models","buckets":[
 {"bucketId":"3p-5h","displayName":"Five Hour Limit","disabled":true` + fiveHourExtra + `},
 {"bucketId":"3p-weekly","displayName":"Weekly Limit","remainingFraction":` + weeklyFraction + `,"resetTime":"2030-06-03T04:00:00Z"}]}]}}`
}

func antigravityKinds(e codexbarEntry) string {
	var got []string
	for _, w := range e.Windows {
		reset := "-"
		if w.ResetsAt != nil {
			reset = "reset"
		}
		got = append(got, fmt.Sprintf("%s %.0f %s", w.Kind, *w.UsedPercent, reset))
	}
	return strings.Join(got, ",")
}

func TestAntigravityBlockedFiveHourShowsExhausted(t *testing.T) {
	note := `,"description":"` + antigravityWeeklyBlockNote + `"`
	cases := []struct{ name, summary, want string }{
		{"weekly exhausted, blocked note", antigravityBlockSummary("0", note), "five_hour 100 -,weekly 100 reset"},
		{"five-hour has its own reset", antigravityBlockSummary("0", note+`,"resetTime":"2030-06-03T01:00:00Z"`), "weekly 100 reset"},
		{"no reading, other reason", antigravityBlockSummary("0", `,"description":"No five-hour reading."`), "weekly 100 reset"},
		{"weekly not exhausted", antigravityBlockSummary("0.25", note), "weekly 75 reset"},
		{"weekly rounds near zero only", antigravityBlockSummary("0.0000004", note), "weekly 100 reset"},
		{"no description", antigravityBlockSummary("0", ""), "weekly 100 reset"},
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
