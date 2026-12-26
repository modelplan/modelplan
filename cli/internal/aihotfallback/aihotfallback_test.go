// SPDX-License-Identifier: MIT
package aihotfallback

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/resetevents"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
)

var now0 = time.Date(2026, 12, 3, 6, 0, 0, 0, time.UTC)

// body is a trimmed AIhot feed document (shape of /api/v1/<feed>-resets/recent, 2026-12-04):
// one announced direct reset, one confirmed credit, one withdrawn and one unknown event.
func body(slug, author string) string {
	page := "https://aihot.news/" + slug + "-reset"
	post := "https://x.com/" + author + "/status/2127987172976529572"
	return fmt.Sprintf(`{"schemaVersion":1,"timezone":"Asia/Shanghai","count":4,"events":[
{"id":"%[1]s-reset-1","type":"direct_reset","status":"announced","createdAt":"2026-12-02T12:44:12.000+08:00","confirmedAt":null,
 "schedule":{"precision":"deadline","from":"2026-12-03T16:00:00.000+08:00","through":"2026-12-03T16:00:00.000+08:00","label":"x"},
 "posts":[{"id":"1","url":"%[3]s"}],"url":"%[2]s"},
{"id":"%[1]s-credit-1","type":"reset_credit","status":"confirmed","createdAt":"2026-12-03T10:00:00.000+08:00","confirmedAt":"2026-12-03T10:00:00.000+08:00","posts":[],"url":"%[2]s"},
{"id":"withdrawn-1","type":"direct_reset","status":"announced","createdAt":"2026-12-03T10:00:00.000+08:00","withdrawnAt":"2026-12-03T11:00:00.000+08:00","url":"%[2]s"},
{"id":"odd-1","type":"mystery","status":"announced","createdAt":"2026-12-03T10:00:00.000+08:00"}]}`, slug, page, post)
}

type feedServer struct {
	mu     sync.Mutex
	hits   map[string]int
	inm    map[string]string // last If-None-Match seen per path
	reply  func(path string, hit int, w http.ResponseWriter, r *http.Request)
	server *httptest.Server
}

func newFeedServer(t *testing.T, reply func(path string, hit int, w http.ResponseWriter, r *http.Request)) *feedServer {
	t.Helper()
	fs := &feedServer{hits: map[string]int{}, inm: map[string]string{}, reply: reply}
	fs.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.URL.RawQuery != "" || r.Method != http.MethodGet {
			t.Errorf("request is more than an anonymous GET: %v %q", r.Header, r.URL.RawQuery)
		}
		fs.mu.Lock()
		fs.hits[r.URL.Path]++
		fs.inm[r.URL.Path] = r.Header.Get("If-None-Match")
		hit := fs.hits[r.URL.Path]
		fs.mu.Unlock()
		reply(r.URL.Path, hit, w, r)
	}))
	t.Cleanup(fs.server.Close)
	return fs
}

func (fs *feedServer) count(path string) int {
	fs.mu.Lock()
	defer fs.mu.Unlock()
	return fs.hits[path]
}
func (fs *feedServer) total() int {
	fs.mu.Lock()
	defer fs.mu.Unlock()
	n := 0
	for _, c := range fs.hits {
		n += c
	}
	return n
}

func serveFeeds(path string, hit int, w http.ResponseWriter, r *http.Request) {
	for _, feed := range Feeds {
		if feed.Path == path {
			slug := strings.TrimSuffix(strings.TrimPrefix(feed.Page, "https://aihot.news/"), "-reset")
			w.Header().Set("ETag", `W/"v1-`+slug+`"`)
			if r.Header.Get("If-None-Match") == `W/"v1-`+slug+`"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Write([]byte(body(slug, "poster")))
			return
		}
	}
	http.NotFound(w, r)
}

func newFallback(fs *feedServer, now *time.Time) *Fallback {
	f := New("modelplan-test")
	f.Base = fs.server.URL
	f.Now = func() time.Time { return *now }
	return f
}

func all(string) bool { return true }

func settle(t *testing.T, f *Fallback) {
	t.Helper()
	for i := 0; i < 1000; i++ {
		f.mu.Lock()
		busy := false
		for _, s := range f.feeds {
			busy = busy || s.running
		}
		f.mu.Unlock()
		if !busy {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("fetch did not finish")
}

func rowsFor(ids ...string) rows.Projection {
	var p rows.Projection
	for _, id := range ids {
		p.Rows = append(p.Rows, rows.Row{ID: id, Kind: rows.KindTool})
	}
	return p
}

func TestFeedMappingsPerProvider(t *testing.T) {
	for _, feed := range Feeds {
		t.Run(feed.Row, func(t *testing.T) {
			slug := strings.TrimSuffix(strings.TrimPrefix(feed.Page, "https://aihot.news/"), "-reset")
			recs, err := Records([]byte(body(slug, "poster")), feed)
			if err != nil || len(recs) != 2 {
				t.Fatalf("records = %d, err %v; want the announced reset and the credit only", len(recs), err)
			}
			events := resetevents.ProjectFallback(recs, rowsFor(feed.Row), now0, resetevents.NewMemo())
			if len(events) != 2 {
				t.Fatalf("events = %d, want 2", len(events))
			}
			for _, e := range events {
				if e.RowID != feed.Row || e.Provider != feed.Provider || e.Source.Kind != resetevents.SourceKindFallback {
					t.Errorf("event %+v not mapped to %s/%s as a fallback", e, feed.Provider, feed.Row)
				}
				links := map[string]string{}
				for _, l := range e.Source.Links {
					links[l.Type] = l.URL
				}
				if links["aihot"] != feed.Page {
					t.Errorf("%s: AIhot link = %q, want the canonical page %q", e.ID, links["aihot"], feed.Page)
				}
				if strings.HasSuffix(e.ID, "reset-1") && links["original"] != "https://x.com/poster/status/2127987172976529572" {
					t.Errorf("%s: original post link = %q", e.ID, links["original"])
				}
			}
			// A user without that tool sees nothing from this feed.
			if got := resetevents.ProjectFallback(recs, rowsFor("zai"), now0, resetevents.NewMemo()); len(got) != 0 {
				t.Errorf("events shown for a user without the %s row: %d", feed.Row, len(got))
			}
		})
	}
	if _, err := Records([]byte(`{"schemaVersion":2}`), Feeds[0]); err == nil {
		t.Fatal("an unknown schema version must be an error")
	}
	if _, err := Records([]byte("<html>"), Feeds[0]); err == nil {
		t.Fatal("a non-JSON body must be an error")
	}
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

func TestFreshPublicationMakesNoRequest(t *testing.T) {
	now := now0
	fs := newFeedServer(t, serveFeeds)
	f := newFallback(fs, &now)
	for i := 0; i < 3; i++ {
		if f.Records(false, all) != nil {
			t.Fatal("fresh publication returned fallback records")
		}
	}
	settle(t, f)
	if fs.total() != 0 {
		t.Fatalf("aihot was called %d times while the publication was fresh", fs.total())
	}
}

func TestOnlyFeedsOfProvidersTheUserHasAreQueried(t *testing.T) {
	now := now0
	fs := newFeedServer(t, serveFeeds)
	f := newFallback(fs, &now)
	has := func(row string) bool { return row == "codex" || row == "claude" }
	f.Records(true, has)
	settle(t, f)
	if fs.count(Feeds[0].Path) != 1 || fs.count(Feeds[2].Path) != 1 || fs.count(Feeds[1].Path) != 0 || fs.count(Feeds[3].Path) != 0 {
		t.Fatalf("hits = %v, want only the codex and claude feeds", fs.hits)
	}
}

func TestD559_StaleQueriesPerFeedAtMostEvery15Minutes(t *testing.T) {
	now := now0
	fs := newFeedServer(t, serveFeeds)
	f := newFallback(fs, &now)
	changed := make(chan struct{}, 16)
	f.OnChange = func() { changed <- struct{}{} }
	f.Records(true, all)
	settle(t, f)
	if len(changed) != 4 {
		t.Fatalf("changes = %d, want one per feed", len(changed))
	}
	recs := f.Records(true, all)
	events := resetevents.ProjectFallback(recs, rowsFor("codex", "antigravity", "claude", "grok"), now, resetevents.NewMemo())
	if len(events) != 8 {
		t.Fatalf("events = %d, want 2 per feed", len(events))
	}
	now = now.Add(14 * time.Minute)
	f.Records(true, all)
	settle(t, f)
	if fs.total() != 4 {
		t.Fatalf("hits = %d within 15 minutes, want 4", fs.total())
	}
	now = now.Add(2 * time.Minute)
	f.Records(true, all)
	settle(t, f)
	if fs.total() != 8 {
		t.Fatalf("hits = %d after 15 minutes, want 8", fs.total())
	}
	if f.Records(false, all) != nil {
		t.Fatal("records served again after the publication recovered")
	}
}

func TestNotModifiedKeepsRecordsAndSendsETag(t *testing.T) {
	now := now0
	fs := newFeedServer(t, serveFeeds)
	f := newFallback(fs, &now)
	changed := make(chan struct{}, 16)
	f.OnChange = func() { changed <- struct{}{} }
	f.Records(true, all)
	settle(t, f)
	first := len(changed)
	now = now.Add(16 * time.Minute)
	f.Records(true, all)
	settle(t, f)
	for _, feed := range Feeds {
		if fs.count(feed.Path) != 2 || fs.inm[feed.Path] == "" {
			t.Fatalf("%s: hits %d, If-None-Match %q; want a conditional second request", feed.Path, fs.count(feed.Path), fs.inm[feed.Path])
		}
	}
	if len(changed) != first {
		t.Fatal("a 304 reported a change")
	}
	if got := f.Records(true, all); len(got) != 8 {
		t.Fatalf("records after 304 = %d, want the cached 8", len(got))
	}
}

func TestRateLimitedHonoursRetryAfter(t *testing.T) {
	now := now0
	fs := newFeedServer(t, func(path string, hit int, w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "3600")
		w.WriteHeader(http.StatusTooManyRequests)
	})
	f := newFallback(fs, &now)
	f.Records(true, all)
	settle(t, f)
	if got := f.Records(true, all); len(got) != 0 {
		t.Fatalf("%d records shown after a 429", len(got))
	}
	now = now.Add(59 * time.Minute)
	f.Records(true, all)
	settle(t, f)
	if fs.total() != 4 {
		t.Fatalf("hits = %d before Retry-After elapsed, want 4", fs.total())
	}
	now = now.Add(2 * time.Minute)
	f.Records(true, all)
	settle(t, f)
	if fs.total() != 8 {
		t.Fatalf("hits = %d after Retry-After, want 8", fs.total())
	}
}

func TestBlock566And567SilenceEveryFeedForAnHour(t *testing.T) {
	for _, status := range []int{566, 567} {
		now := now0
		fs := newFeedServer(t, func(path string, hit int, w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) })
		f := newFallback(fs, &now)
		// One feed first, so the block, not the schedule, keeps the others quiet.
		f.Records(true, func(row string) bool { return row == "codex" })
		settle(t, f)
		now = now.Add(20 * time.Minute)
		f.Records(true, all)
		settle(t, f)
		if fs.total() != 1 {
			t.Fatalf("%d: %d requests within the hour, want only the first", status, fs.total())
		}
		now = now.Add(41 * time.Minute)
		f.Records(true, all)
		settle(t, f)
		if fs.total() < 4 {
			t.Fatalf("%d: no requests after the hour, hits %v", status, fs.hits)
		}
	}
}

func TestServerErrorShowsNothingAndBacksOff(t *testing.T) {
	now := now0
	fs := newFeedServer(t, func(path string, hit int, w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) })
	f := newFallback(fs, &now)
	f.Records(true, all)
	settle(t, f)
	if got := f.Records(true, all); len(got) != 0 {
		t.Fatalf("%d records shown after an error", len(got))
	}
	now = now.Add(29 * time.Minute)
	f.Records(true, all)
	settle(t, f)
	if fs.total() != 4 {
		t.Fatalf("retried inside the backoff, hits %d", fs.total())
	}
	now = now.Add(2 * time.Minute)
	f.Records(true, all)
	settle(t, f)
	if fs.total() != 8 {
		t.Fatalf("no retry after the backoff, hits %d", fs.total())
	}
}

func TestD559_PublicationLaterConfirmsWithoutDuplicate(t *testing.T) {
	recs, _ := Records([]byte(body("codex", "poster")), Feeds[0])
	proj := rowsFor("codex")
	fallback := resetevents.ProjectFallback(recs, proj, now0, resetevents.NewMemo())
	pubAt := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	if merged := resetevents.MergeFallback(resetevents.Reports{}, resetevents.Reports{Events: fallback}, pubAt).Events; len(merged) != 2 {
		t.Fatalf("merged = %d, want 2", len(merged))
	}
	published := resetevents.ProjectFallback(recs, proj, now0, resetevents.NewMemo())
	for i := range published {
		published[i].Source.Kind = "publication"
	}
	merged := resetevents.MergeFallback(resetevents.Reports{Events: published}, resetevents.Reports{Events: fallback}, pubAt).Events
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

// macrev2-1484-4: a Retry-After longer than the two-hour backoff cap is AIhot's stated minimum
// and wins over the cap, for 429 and 503 alike.
func TestRetryAfterBeyondTheBackoffCapIsHonoured(t *testing.T) {
	for _, status := range []int{http.StatusTooManyRequests, http.StatusServiceUnavailable} {
		now := now0
		fs := newFeedServer(t, func(path string, hit int, w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Retry-After", "10800")
			w.WriteHeader(status)
		})
		f := newFallback(fs, &now)
		f.Records(true, all)
		settle(t, f)
		for _, step := range []time.Duration{MaxBackoff + time.Minute, 50 * time.Minute} {
			now = now.Add(step)
			f.Records(true, all)
			settle(t, f)
			if fs.total() != 4 {
				t.Fatalf("%d: hits = %d at %v, before Retry-After (3h) elapsed", status, fs.total(), now.Sub(now0))
			}
		}
		now = now.Add(10 * time.Minute)
		f.Records(true, all)
		settle(t, f)
		if fs.total() != 8 {
			t.Fatalf("%d: hits = %d after Retry-After, want 8", status, fs.total())
		}
	}
}

func TestRetryAfterDayBoundaries(t *testing.T) {
	for _, status := range []int{http.StatusTooManyRequests, http.StatusServiceUnavailable} {
		for _, days := range []int{6, 7, 30} {
			t.Run(fmt.Sprintf("%d/%dd", status, days), func(t *testing.T) {
				wait := time.Duration(days) * 24 * time.Hour
				now := now0
				fs := newFeedServer(t, func(path string, hit int, w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Retry-After", fmt.Sprint(int64(wait/time.Second)))
					w.WriteHeader(status)
				})
				f := newFallback(fs, &now)
				has := func(row string) bool { return row == "codex" }
				f.Records(true, has)
				settle(t, f)
				if fs.total() != 1 {
					t.Fatalf("initial requests = %d, want 1", fs.total())
				}
				// Include the old seven-day cap when it falls inside the requested wait.
				for _, elapsed := range []time.Duration{min(wait-time.Second, 7*24*time.Hour), wait - time.Second} {
					now = now0.Add(elapsed)
					f.Records(true, has)
					settle(t, f)
					if fs.total() != 1 {
						t.Fatalf("requests = %d after %v, before Retry-After %v", fs.total(), elapsed, wait)
					}
				}
				if due, ok := f.NextDue(); !ok || !due.Equal(now0.Add(wait)) {
					t.Fatalf("next due = %v (%v), want %v", due, ok, now0.Add(wait))
				}
				now = now0.Add(wait)
				f.Records(true, has)
				settle(t, f)
				if fs.total() != 2 {
					t.Fatalf("requests = %d at Retry-After deadline, want 2", fs.total())
				}
			})
		}
	}
}

// The ordinary exponential backoff (no Retry-After) stays capped at two hours.
func TestOrdinaryBackoffStaysCappedAtTwoHours(t *testing.T) {
	now := now0
	fs := newFeedServer(t, func(path string, hit int, w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) })
	f := newFallback(fs, &now)
	f.Records(true, all)
	settle(t, f)
	for i := 2; i <= 7; i++ {
		now = now.Add(MaxBackoff + time.Minute)
		f.Records(true, all)
		settle(t, f)
		if fs.total() != 4*i {
			t.Fatalf("failure %d: hits = %d, want %d: the backoff exceeded two hours", i, fs.total(), 4*i)
		}
	}
}

// macrev2-1484-3: a publication the engine cannot use calls for the fallback, whatever its
// state's timestamps say; a usable, recently checked one does not.
func TestNeededWhenThePublicationIsUnusable(t *testing.T) {
	fresh := store.State{CheckedAt: now0.Add(-time.Minute), VerifiedAt: now0.Add(-time.Minute)}
	if Needed(&digest.Digest{}, fresh, nil, now0) {
		t.Fatal("a usable, fresh publication called for the fallback")
	}
	if Needed(nil, store.State{}, publication.ErrNoData, now0) {
		t.Fatal("a fresh install called for the fallback before its first sync had an outcome")
	}
	if !Needed(nil, store.State{LastError: "offline", Failures: 1}, publication.ErrNoData, now0) {
		t.Fatal("a failed first sync did not call for the fallback")
	}
	for name, c := range map[string]struct {
		d   *digest.Digest
		st  store.State
		err error
	}{
		"object missing, recent check": {nil, fresh, errors.New("publication: no verified data")},
		"cache unreadable, zero state": {nil, store.State{}, errors.New("state unreadable")},
		"no digest without an error":   {nil, fresh, nil},
		"stale":                        {&digest.Digest{}, store.State{CheckedAt: now0.Add(-3 * time.Hour)}, nil},
	} {
		if !Needed(c.d, c.st, c.err, now0) {
			t.Errorf("%s: fallback not used", name)
		}
	}
}
