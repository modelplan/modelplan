// SPDX-License-Identifier: MIT
package blackbox

import (
	"bytes"
	"context"
	"os"
	"testing"
	"time"
)

func TestD702DailyHealthFromLocalRounds(t *testing.T) {
	cache := t.TempDir()
	at := time.Date(2026, 12, 10, 0, 4, 0, 0, time.FixedZone("local", -8*60*60))
	clock := at.Add(-time.Hour)
	old := now
	now = func() time.Time { return clock }
	t.Cleanup(func() { now = old })
	if err := Enable(cache); err != nil {
		t.Fatal(err)
	}
	record := func(when time.Time, route, body, card, skip string, parse bool, windows int) {
		t.Helper()
		clock = when
		_, round := Begin(context.Background(), cache, "zai", TriggerAuto)
		round.Route(route)
		if skip != "" {
			round.Skip(skip)
		} else {
			round.Response("zai.quota_limit", 200, "application/json", []byte(body))
			round.Result("", false, windows)
			round.Card(card, 1)
			if parse {
				round.ParseFailure()
			}
			round.Commit()
		}
		round.Finish()
	}
	record(at.Add(-time.Hour), "saved-login", `{"data":{"limits":[{"percentage":25}]}}`, "fresh", "", false, 1)
	record(at.Add(-time.Minute*5), "saved-login", `{"data":{"limits":[{"percentage":"unknown"}]}}`, "stale", "", true, 0)
	record(at, "provider-file", `{"data":{"limits":[{"percentage":30}]}}`, "stale", "", false, 0)
	record(at.Add(time.Minute), "saved-login", "", "", "not_due", false, 0)
	record(at.Add(2*time.Minute), "saved-login", `{"data":{"limits":[{"percentage":120}]}}`, "stale", "", true, 0)
	record(at.Add(3*time.Minute), "saved-login", `{"data":{"limits":[{"percentage":-1}]}}`, "stale", "", true, 0)
	record(at.Add(4*time.Minute), "saved-login", `{"data":{"limits":[{"percentage":30}],"new_unknown_field":"private-canary"}}`, "fresh", "", false, 2)
	record(at.Add(5*time.Minute), "provider-file", `{"data":{"limits":[{"percentage":30}]}}`, "stale", "", false, 0)

	got := DailyHealth(cache, clock)
	saved := got.Routes["zai/saved-login"]
	if got.Day != "2026-12-10" || saved.Rounds != 3 || saved.FieldTypeDrift != 1 ||
		saved.WindowCountDrift != 1 || saved.ValueRangeDrift != 2 || saved.Notice == nil ||
		saved.Notice.Reason != "parse_failures" {
		t.Fatalf("saved login summary: %+v (day %s)", saved, got.Day)
	}
	key := got.Routes["zai/provider-file"]
	if key.Notice == nil || key.Notice.Reason != "stale_only" || key.Notice.Sample == saved.Notice.Sample {
		t.Fatalf("provider-file summary: %+v", key)
	}
	var notices int
	for _, row := range Records(cache, clock) {
		if row.Route == "saved-login" && row.Notice != "" {
			notices++
			if row.ID != saved.Notice.Sample || !row.At.Equal(at.Add(2*time.Minute)) {
				t.Fatalf("notice does not name the second failed round: %+v", row)
			}
		}
	}
	if notices != 1 {
		t.Fatalf("saved sign-in emitted %d notices, want 1", notices)
	}
	if bytes.Contains(readAll(t, Dir(cache)), []byte("private-canary")) {
		t.Fatal("daily health recorded a response value")
	}
	// Recording starts a new session after off/on, even on the same local day.
	if err := Disable(cache); err != nil {
		t.Fatal(err)
	}
	if err := Enable(cache); err != nil {
		t.Fatal(err)
	}
	record(at.Add(6*time.Minute), "saved-login", `{"data":null}`, "unreadable", "", true, 0)
	if DailyHealth(cache, clock).Routes["zai/saved-login"].Notice != nil {
		t.Fatal("a round from a previous recording session extended the streak")
	}
	record(at.Add(7*time.Minute), "saved-login", `{"data":null}`, "unreadable", "", true, 0)
	if DailyHealth(cache, clock).Routes["zai/saved-login"].Notice == nil {
		t.Fatal("the previous session suppressed the new session's notice")
	}
	Maintain(cache, clock.Add(KeepFor+time.Minute))
	if _, err := os.Stat(noticeDaysPath(cache)); !os.IsNotExist(err) {
		t.Fatalf("old notice dates survived ring maintenance: %v", err)
	}
}
