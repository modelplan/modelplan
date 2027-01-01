// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// #4254: the decided rule of a live output speed, one test a point.

// answer is one eligible request that ended ago before now.
func answer(now time.Time, ago time.Duration, out int64, gen time.Duration) liveSample {
	return liveSample{At: now.Add(-ago), Out: out, GenMs: gen.Milliseconds(), Eligible: true}
}

// liveOf is the view's one session over a running record with these samples.
func liveOf(t *testing.T, now time.Time, samples ...liveSample) Rate {
	t.Helper()
	r := LiveRecord{Source: "codex", Model: "m", Effort: "high", LastAt: now, Running: true, Samples: samples}
	got := PerfView{OK: true, Recording: true, Now: now, Ledger: PerfLedger{Live: []LiveRecord{r}}}.LiveSessions()
	if len(got) != 1 {
		t.Fatal(got)
	}
	return got[0].Rate
}

func wantRate(t *testing.T, got Rate, value float64, n int) {
	t.Helper()
	if got.Value == nil || *got.Value != value || got.N != n || got.Status != "ok" {
		t.Fatalf("want %v from %d requests, got %s value %v", value, n, fmt.Sprintf("%+v", got), deref(got.Value))
	}
}

func wantNoRate(t *testing.T, got Rate, reason string) {
	t.Helper()
	if got.Value != nil || got.Reason != reason || got.LastAt != nil && reason != "too-few-samples" {
		t.Fatalf("want no value (%s), got %+v value %v", reason, got, deref(got.Value))
	}
}

func deref(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

func TestLivePoolTakesTheNewestRequestsUntilTenSecondsAndAHundredTokens(t *testing.T) {
	now := t0.Add(time.Hour)
	// Ten newest requests hold the 10 s; the older, slower ones are not pooled.
	var s []liveSample
	for i := range 20 {
		out := int64(100)
		if i >= 10 {
			out = 20
		}
		s = append(s, answer(now, time.Duration(i)*time.Second, out, time.Second))
	}
	wantRate(t, liveOf(t, now, s...), 100, 10)
	// 10 s of generating hold only 60 tokens: the pool goes on to the hundred.
	s = nil
	for i := range 6 {
		s = append(s, answer(now, time.Duration(i)*10*time.Second, 30, 5*time.Second))
	}
	wantRate(t, liveOf(t, now, s...), 6, 4)
	// One request is enough, and an old one inside five minutes counts.
	wantRate(t, liveOf(t, now, answer(now, LiveWithin-time.Second, 100, 2*time.Second)), 50, 1)
}

func TestLiveFigureNeedsAHundredTokensWithinFiveMinutes(t *testing.T) {
	now := t0.Add(time.Hour)
	wantNoRate(t, liveOf(t, now, answer(now, time.Second, 99, time.Second)), "too-few-samples")
	wantNoRate(t, liveOf(t, now, answer(now, time.Second, 60, time.Second), answer(now, LiveWithin, 60, time.Second)), "too-few-samples")
	untimed := answer(now, time.Second, 500, 0)
	untimed.Eligible = false
	wantNoRate(t, liveOf(t, now, untimed), "no-eligible-generation")
}

func TestLiveValueCarriesTheEndOfItsNewestRequest(t *testing.T) {
	now := t0.Add(time.Hour)
	untimed := answer(now, time.Second, 500, 0)
	untimed.Eligible = false
	got := liveOf(t, now, answer(now, 90*time.Second, 60, time.Second), answer(now, 40*time.Second, 60, time.Second), untimed)
	wantRate(t, got, 60, 2)
	if got.LastAt == nil || !got.LastAt.Equal(now.Add(-40*time.Second)) {
		t.Fatalf("newest pooled request: %v", got.LastAt)
	}
}

func TestIdleSessionHasNoLiveValue(t *testing.T) {
	now := t0.Add(time.Hour)
	r := LiveRecord{Source: "codex", Model: "m", LastAt: now, Samples: []liveSample{answer(now, time.Second, 500, time.Second)}}
	got := PerfView{OK: true, Recording: true, Now: now, Ledger: PerfLedger{Live: []LiveRecord{r}}}.LiveSessions()
	wantNoRate(t, got[0].Rate, "idle")
}

// Codex rollout lines of one request: its first token and its usage record.
func cxFirstToken(s float64) string {
	return cx(s, "event_msg", fmt.Sprintf(`{"type":"item_completed","item":{"type":"Reasoning"},"started_at_ms":%d}`, t0.UnixMilli()+int64(s*1000)))
}

func cxRequest(s, seconds float64, out int) []string {
	return []string{cx(s, "response_item", `{"type":"function_call_output"}`), cxFirstToken(s + 1),
		cx(s+1+seconds, "token_usage_record", fmt.Sprintf(`{"usage":{"output_tokens":%d}}`, out))}
}

func cxStart(s float64, effort string) []string {
	return []string{cx(s, "event_msg", `{"type":"task_started"}`), cx(s, "turn_context", fmt.Sprintf(`{"model":"m","effort":%q}`, effort))}
}

func observeSessions(t *testing.T, cache string, at float64, logs ...LiveLog) []LiveSession {
	t.Helper()
	now := t0.Add(time.Duration(at * float64(time.Second)))
	subs := map[string]string{"codex": "1111111111111111", "claude-code": "2222222222222222"}
	if err := ObserveLive(cache, logs, false, subs, now); err != nil {
		t.Fatal(err)
	}
	return view(t, cache, now).LiveSessions()
}

func TestLiveSamplesAreKeptAcrossPasses(t *testing.T) {
	utc(t)
	cache, path := t.TempDir(), filepath.Join(t.TempDir(), "rollout.jsonl")
	seedPerf(t, cache, t0.Add(-time.Minute))
	writeLines(t, path, append(cxStart(0, "high"), cxRequest(0, 1, 60)...)...)
	log := LiveLog{Path: path, Source: "codex"}
	wantNoRate(t, observeSessions(t, cache, 5, log)[0].Rate, "too-few-samples")
	// Enough output pushes the first request out of the tail the next pass reads.
	writeLines(t, path, cx(6, "response_item", `{"type":"message","content":"`+strings.Repeat("x", liveTail)+`"}`))
	writeLines(t, path, append(cxStart(7, "high"), cxRequest(7, 1, 80)...)...)
	wantRate(t, observeSessions(t, cache, 12, log)[0].Rate, 70, 2)
	// Read again, each request still counts once.
	wantRate(t, observeSessions(t, cache, 14, log)[0].Rate, 70, 2)
}

func TestARequestThatGrowsBetweenPassesCountsOnce(t *testing.T) {
	utc(t)
	cache, path := t.TempDir(), filepath.Join(t.TempDir(), "cc.jsonl")
	seedPerf(t, cache, t0.Add(-time.Minute))
	writeLines(t, path, ccPrompt(0), ccReply(10, "r", "m", "high", "", 100, 4000, "tool_use", false))
	log := LiveLog{Path: path, Source: "claude-code"}
	wantRate(t, observeSessions(t, cache, 10, log)[0].Rate, 25, 1)
	writeLines(t, path, ccReply(11, "r", "m", "high", "", 150, 0, "tool_use", false))
	wantRate(t, observeSessions(t, cache, 12, log)[0].Rate, 30, 1)
}

func TestAChangeOfConfigurationStartsANewPool(t *testing.T) {
	utc(t)
	cache, path := t.TempDir(), filepath.Join(t.TempDir(), "rollout.jsonl")
	seedPerf(t, cache, t0.Add(-time.Minute))
	log := LiveLog{Path: path, Source: "codex"}
	writeLines(t, path, append(cxStart(0, "high"), cxRequest(0, 2, 400)...)...)
	wantRate(t, observeSessions(t, cache, 5, log)[0].Rate, 200, 1)
	// Another effort, no reply yet: the old speed is not this configuration's.
	writeLines(t, path, cx(8, "event_msg", `{"type":"task_complete"}`))
	writeLines(t, path, cxStart(10, "low")...)
	s := observeSessions(t, cache, 11, log)[0]
	if s.Effort != "low" {
		t.Fatal(s.Effort)
	}
	wantNoRate(t, s.Rate, "too-few-samples")
	writeLines(t, path, cxRequest(12, 4, 200)...)
	wantRate(t, observeSessions(t, cache, 18, log)[0].Rate, 50, 1)
	// Back to the first configuration: a new pool, not the one from before the change.
	writeLines(t, path, cx(19, "event_msg", `{"type":"task_complete"}`))
	writeLines(t, path, cxStart(20, "high")...)
	s = observeSessions(t, cache, 21, log)[0]
	wantNoRate(t, s.Rate, "too-few-samples")
	// The account's last minute keeps the answers of every configuration.
	got := view(t, cache, t0.Add(21*time.Second)).AccountSpeeds()
	if len(got) != 1 || got[0].Value == nil || *got[0].Value != 100 {
		t.Fatalf("account: %+v", got)
	}
}

func TestAccountSpeedPoolsTheLastMinuteOfAllItsSessions(t *testing.T) {
	now := t0.Add(time.Hour)
	rec := func(source, ref string, running bool, samples ...liveSample) LiveRecord {
		for i := range samples {
			samples[i].Ref = ref
		}
		return LiveRecord{Source: source, Model: "m", LastAt: now.Add(-time.Second), Running: running, SubscriptionRef: ref, Samples: samples}
	}
	const a, b, c, d = "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc", "dddddddddddddddd"
	fast := answer(now, 2*time.Second, 300, time.Second)
	v := PerfView{OK: true, Recording: true, Now: now, Ledger: PerfLedger{Live: []LiveRecord{
		// Two sessions of one account, one of them finished; its answer of the last minute still counts.
		rec("codex", a, true, fast, answer(now, LiveRateWindow, 1000, time.Second)),
		rec("codex", a, false, answer(now, 30*time.Second, 100, 9*time.Second)),
		rec("codex", a, true, fast), // a resumed session holds a copy
		rec("codex", b, true, answer(now, time.Second, 99, time.Second)),
		rec("codex", c, false, answer(now, time.Second, 500, time.Second)),
		rec("claude-code", d, true, answer(now, time.Second, 100, 2*time.Second)),
	}}}
	got := map[string]AccountSpeed{}
	for _, x := range v.AccountSpeeds() {
		got[x.SubscriptionRef] = x
	}
	// 400 tokens over 10 s, not 300 t/s + 11 t/s.
	if x := got[a]; x.Tool != "codex" || !x.Running || x.Value == nil || *x.Value != 40 || !x.At.Equal(now.Add(-2*time.Second)) {
		t.Fatalf("pooled: %+v %v", x, deref(x.Value))
	}
	if x := got[b]; !x.Running || x.Value != nil {
		t.Fatalf("below the floor: %+v", x)
	}
	if x := got[c]; x.Running || x.Value != nil {
		t.Fatalf("idle: %+v", x)
	}
	if x := got[d]; x.Tool != "claude" || x.Value == nil || *x.Value != 50 {
		t.Fatalf("one request: %+v", x)
	}
}

func TestAnAccountSwitchDoesNotMoveEarlierAnswers(t *testing.T) {
	utc(t)
	cache, path := t.TempDir(), filepath.Join(t.TempDir(), "rollout.jsonl")
	seedPerf(t, cache, t0.Add(-time.Minute))
	log := LiveLog{Path: path, Source: "codex"}
	writeLines(t, path, append(cxStart(0, "high"), cxRequest(0, 2, 400)...)...)
	observeSessions(t, cache, 5, log)
	now := t0.Add(10 * time.Second)
	if err := ObserveLive(cache, []LiveLog{log}, false, map[string]string{"codex": "3333333333333333"}, now); err != nil {
		t.Fatal(err)
	}
	for _, x := range view(t, cache, now).AccountSpeeds() {
		if x.SubscriptionRef == "3333333333333333" && x.Value != nil {
			t.Fatalf("an answer of the first account counted for the second: %+v", x)
		}
	}
}

func TestUsualSpeedIsTheSameConfigurationOver28Days(t *testing.T) {
	now := t0.Add(time.Hour)
	row := func(day string, requests int, tokens, ms int64, edit func(*PerfRow)) PerfRow {
		r := PerfRow{Day: day, Source: "codex", Model: "m", Effort: "high", EffortStatus: "reported", Parser: ParserCodex, Eligibility: EligibilityV1}
		r.EligibleRequests, r.EligibleOutputTokens, r.GenMs = requests, tokens, ms
		if edit != nil {
			edit(&r)
		}
		return r
	}
	rows := []PerfRow{
		row(windowFrom(now, 28), 3, 600, 6000, nil),
		row(day(now), 2, 260, 4000, nil),
		row(windowFrom(now, 29), 100, 100000, 1000, nil),                                   // too old
		row(day(now), 100, 100000, 1000, func(r *PerfRow) { r.Effort = "low" }),            // another effort
		row(day(now), 100, 100000, 1000, func(r *PerfRow) { r.Speed = speedMode("fast") }), // another speed mode
		row(day(now), 100, 100000, 1000, func(r *PerfRow) { r.Model = "other" }),           // another model
	}
	v := PerfView{OK: true, Recording: true, Now: now, Ledger: PerfLedger{Rows: rows, Live: []LiveRecord{{Source: "codex", Model: "m", Effort: "high", LastAt: now, Running: true, Samples: []liveSample{answer(now, time.Second, 100, time.Second)}}}}}
	if u := v.LiveSessions()[0].Usual; u == nil || *u != 86 {
		t.Fatalf("usual: %v", deref(u))
	}
	// Averages keep MinSamples.
	v.Ledger.Rows = []PerfRow{row(day(now), MinSamples-1, 600, 6000, nil)}
	s := v.LiveSessions()[0]
	if s.Usual != nil || s.Rate.Value == nil {
		t.Fatalf("no usual value, the live value alone: %v %v", deref(s.Usual), deref(s.Rate.Value))
	}
	// An unreported effort is no proof of the same configuration.
	v.Ledger.Rows = rows
	v.Ledger.Live[0].Effort = ""
	if u := v.LiveSessions()[0].Usual; u != nil {
		t.Fatalf("usual of an unreported effort: %v", *u)
	}
}
