// SPDX-License-Identifier: MIT
package speed

import (
	"path/filepath"
	"testing"
	"time"
)

// liveRequest reads lines through the live observer and the stored ledger, as a restarted engine does.
func liveRequest(t *testing.T, now time.Time, lines ...string) LiveSession {
	t.Helper()
	utc(t)
	cache, dir := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	p := filepath.Join(dir, "rollout-a.jsonl")
	writeLines(t, p, lines...)
	if err := ObserveLive(cache, []LiveLog{{Path: p, Source: "codex"}}, false, nil, now); err != nil {
		t.Fatal(err)
	}
	got := view(t, cache, now).LiveEvidence()
	if len(got) != 1 {
		t.Fatalf("sessions = %+v", got)
	}
	return got[0]
}

// #2288: what moves a session's LastAt without a request does not move the request it is ordered by.
func TestLiveRequestIsDatedApartFromTheSession(t *testing.T) {
	const low = `{"model":"fixture-model","effort":"low"}`
	const other = `{"model":"other-model","effort":"max"}`
	start := func(s float64, cfg string) []string {
		return []string{cx(s, "event_msg", `{"type":"task_started"}`), cx(s, "turn_context", cfg)}
	}
	join := func(parts ...[]string) (out []string) {
		for _, p := range parts {
			out = append(out, p...)
		}
		return out
	}
	open := cxTurnLines(0, high, 50, req{40, 1, 2}) // one request, ended at 3 s
	open = open[:len(open)-1]
	aborted := []string{cx(20, "event_msg", `{"type":"turn_aborted"}`)}
	for _, c := range []struct {
		name   string
		lines  []string
		effort string
		at     float64 // the request; below zero: none known
		last   float64 // the session's last activity
	}{
		{"late completion", cxTurnLines(0, high, 50, req{40, 1, 2}), "high", 3, 50},
		{"late compaction", join(cxTurnLines(0, high, 5, req{40, 1, 2}), []string{cx(10, "event_msg", `{"type":"task_started"}`), cx(50, "event_msg", `{"type":"task_complete"}`)}), "high", 3, 50},
		{"request still open", join(cxTurnLines(0, high, 5, req{40, 1, 2}), start(20, low)), "low", 20, 20},
		{"open turn between requests", open, "high", 3, 3},
		{"aborted turn after its request", join(cxTurnLines(0, low, 1, req{40, 0.25, 0.25}), start(5, high), cxTurnLines(5, high, 9, req{40, 1, 2})[2:4], aborted), "high", 8, 1},
		{"restart cut the turn off", join(open, start(30, `{"model":"fixture-model","effort":"low"}`), aborted, cxTurnLines(40, other, 5, req{40, 1, 2})), "max", 43, 45},
		{"no request of the model", join(cxTurnLines(0, high, 5, req{40, 1, 2}), cxTurnLines(20, other, 30)), "", -1, 50},
	} {
		t.Run(c.name, func(t *testing.T) {
			s := liveRequest(t, t0.Add(time.Minute), c.lines...)
			sec := func(v float64) time.Time { return t0.Add(time.Duration(v * float64(time.Second))) }
			if !s.LastAt.Equal(sec(c.last)) {
				t.Errorf("lastAt = %s, want %s", s.LastAt, sec(c.last))
			}
			want := SessionRequest{}
			if c.at >= 0 {
				want = SessionRequest{Model: s.Model, Effort: c.effort, At: sec(c.at).UTC(), Exact: true}
			}
			if got := s.LastRequest; got.Model != want.Model || got.Effort != want.Effort || !got.At.Equal(want.At) || got.Exact != want.Exact || !s.RequestSince.IsZero() {
				t.Errorf("request = %+v since %s, want %+v", got, s.RequestSince, want)
			}
		})
	}
}

// A request from before the ledger's start (a grant) or after now dates nothing.
func TestLiveRequestStaysInsideTheObservedTime(t *testing.T) {
	cfg := config{model: "m", effort: "high"}
	x := liveProbe{cfg: cfg, requests: []request{{cfg: cfg, end: t0.Add(-time.Hour)}, {cfg: cfg, end: t0.Add(time.Hour)}}}
	if got := x.lastRequest(t0, t0.Add(time.Minute)); *got != (SessionRequest{}) {
		t.Fatalf("request = %+v", *got)
	}
}

// Records written before request times were kept: only a span is known, from the newest sample or the start.
func TestLiveRequestOfAnOlderRecord(t *testing.T) {
	r := LiveRecord{Model: "m", Effort: "high", StartedAt: t0, LastAt: t0.Add(time.Minute)}
	if q, since := r.newestRequest(); q != (SessionRequest{Model: "m", Effort: "high", At: r.LastAt}) || !since.Equal(t0) {
		t.Fatalf("without samples: %+v since %s", q, since)
	}
	// A sample only bounds it from below: a request still open under the same effort moved LastAt without leaving one.
	r.Samples = []liveSample{{At: t0.Add(20 * time.Second)}, {At: t0.Add(10 * time.Second)}}
	if q, since := r.newestRequest(); !q.At.Equal(r.LastAt) || q.Effort != "high" || !since.Equal(t0.Add(20*time.Second)) {
		t.Fatalf("with samples: %+v since %s", q, since)
	}
	r.LastAt = t0.Add(20 * time.Second)
	if q, since := r.newestRequest(); !q.At.Equal(r.LastAt) || !since.Equal(r.LastAt) {
		t.Fatalf("a sample at the last activity is the request: %+v since %s", q, since)
	}
	r.LastRequest = &SessionRequest{}
	if q, since := r.newestRequest(); q != (SessionRequest{}) || !since.IsZero() {
		t.Fatalf("no known request: %+v since %s", q, since)
	}
}

// A database request still open is dated by its start, a finished one by its end.
func TestLiveRequestOfADatabaseRow(t *testing.T) {
	now := t0.Add(time.Minute)
	for _, c := range []struct {
		end  int64
		want time.Time
	}{{0, t0}, {t0.Add(20 * time.Second).UnixMilli(), t0.Add(20 * time.Second)}} {
		l := PerfLedger{}
		l.liveDB("zcode", dbRow{session: "s", model: "m", start: t0.UnixMilli(), end: c.end}, now)
		if len(l.Live) != 1 || l.Live[0].LastRequest == nil || !l.Live[0].LastRequest.At.Equal(c.want) {
			t.Fatalf("end %d: %+v", c.end, l.Live)
		}
	}
}
