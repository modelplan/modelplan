// SPDX-License-Identifier: MIT
package aihotfallback

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/resetevents"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// A trimmed copy of https://aihot.news/api/v1/codex-resets/recent (2026-12-04).
const sample = `{"schemaVersion":1,"timezone":"Asia/Shanghai","count":2,"events":[
{"id":"reset-2127987172976529572-2-1","type":"direct_reset","status":"announced","title":"Codex reset announced","createdAt":"2026-12-02T12:44:12.000+08:00","updatedAt":"2026-12-02T12:44:12.000+08:00","confirmedAt":null,
 "schedule":{"precision":"deadline","from":"2026-12-03T16:00:00.000+08:00","through":"2026-12-03T16:00:00.000+08:00","label":"x"},
 "posts":[{"id":"2127987172976529572","url":"https://x.com/thsottiaux/status/2127987172976529572"}],"url":"https://aihot.news/codex-reset"},
{"id":"banked-1","type":"reset_credit","status":"confirmed","createdAt":"2026-12-03T10:00:00.000+08:00","confirmedAt":"2026-12-03T10:00:00.000+08:00","posts":[],"url":"https://aihot.news/codex-reset"},
{"id":"withdrawn-1","type":"direct_reset","status":"announced","createdAt":"2026-12-03T10:00:00.000+08:00","withdrawnAt":"2026-12-03T11:00:00.000+08:00","url":"https://aihot.news/codex-reset"},
{"id":"odd-1","type":"mystery","status":"announced","createdAt":"2026-12-03T10:00:00.000+08:00"}]}`

var codexRow = rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool}}}

func server(t *testing.T, hits *atomic.Int32, status int, retryAfter string) *Fallback {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.URL.RawQuery != "" {
			t.Errorf("request carries more than an anonymous GET: %v %q", r.Header, r.URL.RawQuery)
		}
		if retryAfter != "" {
			w.Header().Set("Retry-After", retryAfter)
		}
		w.WriteHeader(status)
		if status == 200 {
			w.Write([]byte(sample))
		}
	}))
	t.Cleanup(srv.Close)
	f := New("modelplan-test")
	f.URL = srv.URL
	return f
}

func wait(t *testing.T, f *Fallback) {
	t.Helper()
	for i := 0; i < 500; i++ {
		f.mu.Lock()
		running := f.running
		f.mu.Unlock()
		if !running {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("fetch did not finish")
}

func TestStale(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name string
		st   store.State
		want bool
	}{
		{"fresh", store.State{CheckedAt: now.Add(-20 * time.Minute)}, false},
		{"old success", store.State{CheckedAt: now.Add(-3 * time.Hour)}, true},
		{"failed sync", store.State{CheckedAt: now.Add(-5 * time.Minute), LastError: "x", Failures: 1}, true},
		{"never synced", store.State{}, false},
	}
	for _, c := range cases {
		if got := Stale(c.st, now); got != c.want {
			t.Errorf("%s: Stale = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestRecordsMapsOnlyReviewedEvents(t *testing.T) {
	recs, err := Records([]byte(sample))
	if err != nil || len(recs) != 2 {
		t.Fatalf("records = %d, err %v; want the announced reset and the credit only", len(recs), err)
	}
	if _, err := Records([]byte(`{"schemaVersion":2}`)); err == nil {
		t.Fatal("an unknown schema version must be an error")
	}
	if _, err := Records([]byte("<html>")); err == nil {
		t.Fatal("a non-JSON body must be an error")
	}
}

func TestFreshPublicationMakesNoRequest(t *testing.T) {
	var hits atomic.Int32
	f := server(t, &hits, 200, "")
	for i := 0; i < 3; i++ {
		if f.Records(false) != nil {
			t.Fatal("fresh publication returned fallback records")
		}
	}
	wait(t, f)
	if hits.Load() != 0 {
		t.Fatalf("aihot was called %d times while the publication was fresh", hits.Load())
	}
}

func TestStaleQueriesOnceAndShowsEvent(t *testing.T) {
	var hits atomic.Int32
	f := server(t, &hits, 200, "")
	changed := make(chan struct{}, 4)
	f.OnChange = func() { changed <- struct{}{} }
	now := time.Date(2026, 12, 3, 6, 0, 0, 0, time.UTC)
	f.Now = func() time.Time { return now }
	f.Records(true) // starts the fetch, nothing cached yet
	select {
	case <-changed:
	case <-time.After(5 * time.Second):
		t.Fatal("no change notification after the fetch")
	}
	wait(t, f)
	recs := f.Records(true)
	events := resetevents.ProjectFallback(recs, codexRow, now, resetevents.NewMemo())
	if len(events) != 2 {
		t.Fatalf("events = %d, want 2", len(events))
	}
	for _, e := range events {
		if e.Source.Kind != resetevents.SourceKindFallback {
			t.Errorf("event %s kind %q, want the fallback kind", e.ID, e.Source.Kind)
		}
	}
	// Within MinInterval no second request, even though still stale.
	now = now.Add(14 * time.Minute)
	f.Records(true)
	wait(t, f)
	if hits.Load() != 1 {
		t.Fatalf("hits = %d within 15 minutes, want 1", hits.Load())
	}
	now = now.Add(2 * time.Minute)
	f.Records(true)
	wait(t, f)
	if hits.Load() != 2 {
		t.Fatalf("hits = %d after 15 minutes, want 2", hits.Load())
	}
	// Back to fresh: nothing is served any more.
	if f.Records(false) != nil {
		t.Fatal("records served again after the publication recovered")
	}
}

func TestErrorShowsNothingAndBacksOff(t *testing.T) {
	for _, tc := range []struct {
		status int
		retry  string
		min    time.Duration
	}{{500, "", 30 * time.Minute}, {429, "3600", time.Hour}} {
		var hits atomic.Int32
		f := server(t, &hits, tc.status, tc.retry)
		now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
		f.Now = func() time.Time { return now }
		if f.Records(true) != nil {
			t.Fatal("records before any fetch")
		}
		wait(t, f)
		if got := f.Records(true); len(got) != 0 {
			t.Fatalf("status %d: %d records shown after an error", tc.status, len(got))
		}
		wait(t, f)
		now = now.Add(tc.min - time.Minute)
		f.Records(true)
		wait(t, f)
		if hits.Load() != 1 {
			t.Fatalf("status %d: retried after %v, hits %d", tc.status, tc.min-time.Minute, hits.Load())
		}
		now = now.Add(2 * time.Minute)
		f.Records(true)
		wait(t, f)
		if hits.Load() != 2 {
			t.Fatalf("status %d: no retry after the backoff, hits %d", tc.status, hits.Load())
		}
	}
}

func TestD559_PublicationLaterConfirmsWithoutDuplicate(t *testing.T) {
	recs, _ := Records([]byte(sample))
	now := time.Date(2026, 12, 3, 6, 0, 0, 0, time.UTC)
	fallback := resetevents.ProjectFallback(recs, codexRow, now, resetevents.NewMemo())
	// Publication stale: the fallback event shows, once.
	merged := resetevents.MergeFallback(nil, fallback, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
	if len(merged) != 2 {
		t.Fatalf("merged = %d, want 2", len(merged))
	}
	// The publication now carries the same record (same id) as a normal event.
	var pubRecs []json.RawMessage
	for _, r := range recs {
		pubRecs = append(pubRecs, r)
	}
	published := resetevents.ProjectFallback(pubRecs, codexRow, now, resetevents.NewMemo())
	for i := range published {
		published[i].Source.Kind = "publication"
	}
	merged = resetevents.MergeFallback(published, fallback, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC))
	seen := map[string]int{}
	for _, e := range merged {
		seen[e.ID]++
		if e.Source.Kind != "publication" {
			t.Errorf("event %s still shows as a fallback after the publication carries it", e.ID)
		}
	}
	for id, n := range seen {
		if n != 1 {
			t.Errorf("event %s appears %d times: a second notification", id, n)
		}
	}
}
