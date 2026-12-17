// SPDX-License-Identifier: MIT
package blackbox

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestD702DailyHealthUsesExistingPreviewAndExport(t *testing.T) {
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

	// The first existing round the following day closes out the summary on disk.
	record(at.AddDate(0, 0, 1), "saved-login", "", "", "not_due", false, 0)
	b, err := os.ReadFile(filepath.Join(Dir(cache), "daily-health.json"))
	if err != nil || !bytes.Contains(b, []byte(`"2026-12-10"`)) {
		t.Fatalf("no completed local diagnostic summary: %v", err)
	}
	if _, err := os.Stat(filepath.Join(Dir(cache), "notice-days.json")); !os.IsNotExist(err) {
		t.Fatalf("a separate notice file exists: %v", err)
	}
	id, preview, err := Preview(cache, clock)
	if err != nil {
		t.Fatal(err)
	}
	var shown struct {
		DailyHealth []HealthReport
		Records     []Record
	}
	if err := json.Unmarshal(preview, &shown); err != nil {
		t.Fatal(err)
	}
	var day HealthReport
	for _, report := range shown.DailyHealth {
		if report.Day == "2026-12-10" {
			day = report
		}
	}
	saved := day.Routes["zai/saved-login"]
	if saved.Rounds != 3 || saved.FieldTypeDrift != 1 || saved.WindowCountDrift != 1 ||
		saved.ValueRangeDrift != 2 || saved.Notice == nil || saved.Notice.Reason != "parse_failures" {
		t.Fatalf("saved login summary: %+v", saved)
	}
	key := day.Routes["zai/provider-file"]
	if key.Notice == nil || key.Notice.Reason != "stale_only" || key.Notice.Sample == saved.Notice.Sample {
		t.Fatalf("provider-file summary: %+v", key)
	}
	found := false
	for _, row := range shown.Records {
		if row.ID == saved.Notice.Sample && row.At.Equal(at.Add(2*time.Minute)) {
			found = true
		}
	}
	if !found || bytes.Contains(preview, []byte("private-canary")) {
		t.Fatal("preview lacks the linked sample or exposes vendor text")
	}
	record(clock.Add(time.Minute), "saved-login", `{"data":null}`, "unreadable", "", true, 0)
	export, err := Previewed(cache, id, clock)
	var compact bytes.Buffer
	if err != nil || json.Compact(&compact, preview) != nil || !bytes.Equal(export, compact.Bytes()) {
		t.Fatalf("approved diagnostics export differs from the preview: %v", err)
	}
	edited := bytes.Replace(b, []byte(`"rounds":3`), []byte(`"rounds":4`), 1)
	if bytes.Equal(edited, b) {
		t.Fatal("test did not change the stored summary")
	}
	if err := os.WriteFile(dailyHealthPath(cache), edited, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Previewed(cache, id, clock); err == nil {
		t.Fatal("approved export accepted a changed daily summary")
	}
	if err := Disable(cache); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(Dir(cache), "daily-health.json")); !os.IsNotExist(err) {
		t.Fatalf("turning black-box recording off retained the summary: %v", err)
	}
}

func TestD702PreviewClosesDayBeforeNextRound(t *testing.T) {
	fixedNow(t, t0)
	cache := t.TempDir()
	if err := Enable(cache); err != nil {
		t.Fatal(err)
	}
	round(t, cache, "saved-login", zaiBody(zaiLimits), "", false, 1)

	_, body, err := Preview(cache, t0.AddDate(0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	var preview Export
	if err := json.Unmarshal(body, &preview); err != nil {
		t.Fatal(err)
	}
	if len(preview.DailyHealth) != 1 || preview.DailyHealth[0].Day != t0.Format(time.DateOnly) ||
		preview.DailyHealth[0].Routes["zai/saved-login"].Rounds != 1 {
		t.Fatalf("the first preview after midnight omitted the completed report: %+v", preview.DailyHealth)
	}
}
