// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// The knob's current effort (knob-unknown-effort-rule-1215). The ledger is filled by the real observers from synthetic
// logs, and the result is read as a client reads it.

type knobModel struct {
	Model   string
	Tokens  int64
	Current *struct {
		Effort, Basis, Source string
		ObservedAt            time.Time
	}
}

type knobLadder struct {
	Model, Current string
	Baseline       *struct{ Effort, Basis string }
	Efforts        []string
	Targets        []struct {
		Effort       string
		AbilityRatio *float64
		CostRatio    *float64
		SpeedRatio   *float64
	}
}

type knobScope struct {
	Scope              string
	Models, LiveModels []knobModel
}

type knobResult struct {
	Today, Recent7d, Recent30d []knobScope
	Ladders, FallbackLadders   []knobLadder
}

func (r knobResult) model(t *testing.T, scope, id string) knobModel {
	t.Helper()
	for _, s := range r.Recent7d {
		if s.Scope != scope {
			continue
		}
		for _, m := range append(append([]knobModel{}, s.Models...), s.LiveModels...) {
			if m.Model == id {
				return m
			}
		}
	}
	t.Fatalf("%s is not in scope %s: %+v", id, scope, r.Recent7d)
	return knobModel{}
}

// known: the model's current effort is effort, from basis, and its ladder compares against it.
func (r knobResult) known(t *testing.T, id, effort, basis string) {
	t.Helper()
	m := r.model(t, "all", id)
	if m.Current == nil || m.Current.Effort != effort || m.Current.Basis != basis {
		t.Fatalf("%s: want %s (%s), got %+v", id, effort, basis, m.Current)
	}
	for _, l := range r.Ladders {
		if l.Model == id && l.Current == effort && l.Baseline == nil && len(l.Targets) == 5 {
			return
		}
	}
	t.Fatalf("%s at %s has no ladder: %+v", id, effort, r.Ladders)
}

// unknown: the model has no current effort, and the ladder Go chose instead is against the recommended one and says so.
func (r knobResult) unknown(t *testing.T, id, recommended string) {
	t.Helper()
	if m := r.model(t, "all", id); m.Current != nil {
		t.Fatalf("%s: want no current effort, got %+v", id, *m.Current)
	}
	for _, l := range r.Ladders {
		if l.Model == id {
			t.Fatalf("%s has a ladder of a current effort: %+v", id, l)
		}
	}
	for _, l := range r.FallbackLadders {
		if l.Model != id {
			continue
		}
		if l.Current != "" || l.Baseline == nil || l.Baseline.Effort != recommended || l.Baseline.Basis != "recommended" || len(l.Targets) != 5 {
			t.Fatalf("%s: %+v", id, l)
		}
		for _, target := range l.Targets {
			if target.Effort == recommended && (target.CostRatio == nil || *target.CostRatio != 1) {
				t.Fatalf("%s is not compared against %s: %+v", id, recommended, l)
			}
		}
		return
	}
	t.Fatalf("%s has no fallback ladder: %+v", id, r.FallbackLadders)
}

type knobRig struct {
	t                    *testing.T
	home, cache          string
	now                  time.Time
	hooks                consent.GrantHooks
	rollouts             []string
	published            *digest.Digest
	failCleanup          bool
	sessions, transcript int
}

// newKnobRig: Codex and Claude Code history are allowed, and the ledger started at since.
func newKnobRig(t *testing.T, since time.Duration) *knobRig {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	r := &knobRig{t: t, home: t.TempDir(), cache: t.TempDir(), now: time.Now().UTC().Truncate(time.Second), published: k2Digest()}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	old := r.now.Add(-60 * 24 * time.Hour)
	r.hooks = consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil },
		Cleanup: func(scope string, forget bool) error {
			if r.failCleanup {
				return errors.New("busy")
			}
			return quota.EraseScope(quota.Paths{Cache: r.cache, CodexHome: r.home}, scope, forget)
		}}
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "allow", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCodexLocalHistory, consent.ScopeClaudeLocalHistory}}, r.hooks); err != nil {
		t.Fatal(err)
	}
	// Granted long ago, so the sessions below count.
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		for _, scope := range []string{consent.ScopeCodexLocalHistory, consent.ScopeClaudeLocalHistory} {
			record := s.Scopes[scope]
			record.At = old
			s.Scopes[scope] = record
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	r.write(speed.PerfPath(r.cache), fmt.Sprintf(`{"schemaVersion":1,"since":%q,"rows":[]}`, r.now.Add(-since).Format(time.RFC3339)))
	return r
}

func (r *knobRig) write(path string, lines ...string) {
	r.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		r.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		r.t.Fatal(err)
	}
}

// codex writes a finished one-request thread whose request ended at at.
func (r *knobRig) codex(model, effort string, at time.Time) string {
	r.t.Helper()
	r.sessions++
	id := fmt.Sprintf("01a18f29-d8d9-7832-84f6-%012d", r.sessions)
	line := func(at time.Time, kind, payload string) string {
		return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, at.Format(time.RFC3339Nano), kind, payload)
	}
	path := filepath.Join(r.home, "sessions", at.Format("2006"), at.Format("01"), at.Format("02"), "rollout-"+at.Format("2006-01-02T15-04-05")+"-"+id+".jsonl")
	usage := `{"input_tokens":50,"output_tokens":20,"total_tokens":70}`
	r.write(path,
		line(at.Add(-2*time.Second), "session_meta", `{"id":"`+id+`","source":"cli"}`),
		line(at.Add(-2*time.Second), "event_msg", `{"type":"task_started"}`),
		line(at.Add(-2*time.Second), "turn_context", fmt.Sprintf(`{"model":%q,"effort":%q}`, model, effort)),
		line(at, "event_msg", `{"type":"token_count","info":{"last_token_usage":`+usage+`,"total_token_usage":`+usage+`}}`),
		line(at, "event_msg", `{"type":"task_complete","duration_ms":2000}`))
	if err := os.Chtimes(path, at, at); err != nil {
		r.t.Fatal(err)
	}
	r.rollouts = append(r.rollouts, path)
	return path
}

// claude writes and observes a finished one-request Claude Code session.
func (r *knobRig) claude(model, effort string, at time.Time) {
	r.t.Helper()
	r.transcript++
	path := filepath.Join(r.home, "claude", "projects", "p", fmt.Sprintf("s%d.jsonl", r.transcript))
	r.write(path,
		fmt.Sprintf(`{"type":"user","timestamp":%q,"message":{"content":"synthetic"}}`, at.Add(-2*time.Second).Format(time.RFC3339Nano)),
		fmt.Sprintf(`{"type":"assistant","timestamp":%q,"requestId":"r%d","effort":%q,"message":{"model":%q,"content":[{"type":"text","text":"x"}],"stop_reason":"end_turn","usage":{"input_tokens":5,"output_tokens":20,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}`,
			at.Format(time.RFC3339Nano), r.transcript, effort, model))
	if err := speed.ObserveClaude(r.cache, path, false, speed.Ingest{}, r.now); err != nil {
		r.t.Fatal(err)
	}
}

func (r *knobRig) observeCodex() {
	r.t.Helper()
	if err := speed.ObserveCodex(r.cache, r.rollouts, func(string) bool { return false }, speed.Ingest{}, r.now); err != nil {
		r.t.Fatal(err)
	}
}

// observeLive is the app's live pass: what changed in the last five minutes and the quiet logs it seeds.
func (r *knobRig) observeLive() {
	r.t.Helper()
	logs := append(speed.ActiveLogs("", r.home, r.now), speed.IdleLogsIn(nil, consent.Fence{}, logindex.Ticket{}, "", r.home, r.now)...)
	if err := speed.ObserveLive(r.cache, logs, false, nil, r.now); err != nil {
		r.t.Fatal(err)
	}
}

func (r *knobRig) read() knobResult {
	r.t.Helper()
	ledger, ok := speed.LoadPerf(r.cache)
	if !ok {
		r.t.Fatal("perf.json unreadable")
	}
	v := (speed.PerfView{Ledger: ledger, OK: true, Recording: true, Now: r.now}).Admitted(consent.Capture())
	b, err := json.Marshal(cockpitComparisons(v, r.published, k2Sources, k2Verified, nil))
	if err != nil {
		r.t.Fatal(err)
	}
	var out knobResult
	if err := json.Unmarshal(b, &out); err != nil {
		r.t.Fatal(err)
	}
	return out
}

func TestKnobCurrentEffortHasNoDayLimit(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	at := r.now.Add(-25 * time.Hour)
	r.codex("alpha-alias", "xhigh", at)
	r.codex("alpha-alias", "low", at.Add(-time.Hour))
	r.observeCodex()
	r.observeLive()
	got := r.read()
	got.known(t, "alpha", "xhigh", "history")
	if m := got.model(t, "all", "alpha"); !m.Current.ObservedAt.Equal(at) || m.Current.Source != "codex" {
		t.Fatalf("evidence: %+v", *m.Current)
	}
}

func TestKnobCurrentEffortHasNoSessionLimit(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	r.codex("alpha-alias", "xhigh", r.now.Add(-6*time.Hour))
	for i := 0; i < 5; i++ {
		r.codex("bravo-alias", "low", r.now.Add(-time.Duration(i+1)*time.Hour))
	}
	r.observeCodex()
	r.observeLive()
	r.read().known(t, "alpha", "xhigh", "history")

	// Six live records of finished threads, and no history yet: the list shows five, the knob reads all six.
	for i := range r.rollouts {
		if err := os.Chtimes(r.rollouts[i], r.now, r.now); err != nil {
			t.Fatal(err)
		}
	}
	live := &knobRig{t: t, home: t.TempDir(), cache: t.TempDir(), now: r.now, published: r.published}
	live.write(speed.PerfPath(live.cache), fmt.Sprintf(`{"schemaVersion":1,"since":%q,"rows":[]}`, r.now.Format(time.RFC3339)))
	live.codex("alpha-alias", "max", r.now.Add(-time.Minute*4))
	for i := 0; i < 5; i++ {
		live.codex("bravo-alias", "low", r.now.Add(-time.Minute*time.Duration(i)/2-time.Second))
	}
	live.observeLive()
	live.read().known(t, "alpha", "max", "live")
}

func TestKnobAutoReviewTakesNoIdlePlace(t *testing.T) {
	r := newKnobRig(t, 0)
	r.codex("alpha-alias", "xhigh", r.now.Add(-6*time.Hour))
	for i := 0; i < 7; i++ {
		r.codex("codex-auto-review", "low", r.now.Add(-time.Duration(i+1)*30*time.Minute))
	}
	r.observeLive()
	got := r.read()
	got.known(t, "alpha", "xhigh", "live")
	b, _ := os.ReadFile(speed.PerfPath(r.cache))
	if strings.Contains(string(b), "auto-review") {
		t.Fatalf("the review thread was recorded: %s", b)
	}
}

// The first minutes after install or a grant: every turn began before the ledger did, so no session is recorded. The
// live record is what the knob has. It ranks nothing and has no tokens.
func TestKnobLiveRecordWithAnEmptyLedger(t *testing.T) {
	r := newKnobRig(t, 0)
	r.codex("alpha-alias", "medium", r.now.Add(-time.Minute))
	r.observeCodex()
	r.observeLive()
	got := r.read()
	got.known(t, "alpha", "medium", "live")
	for _, s := range got.Recent7d {
		if s.Scope == "all" && (len(s.Models) != 0 || len(s.LiveModels) != 1 || s.LiveModels[0].Tokens != 0) {
			t.Fatalf("a live record entered the ranking: %+v", s)
		}
	}
}

func TestKnobNothingKnownFallsBackToTheRecommendedEffort(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	r.codex("alpha-alias", "", r.now.Add(-2*time.Hour))      // the harness reported no effort
	r.codex("bravo-alias", "ultra", r.now.Add(-2*time.Hour)) // an effort its published ladder lacks
	r.codex("charlie-alias", "", r.now.Add(-2*time.Hour))
	r.published.Models[2].Recommended = ""
	r.observeCodex()
	r.observeLive()
	got := r.read()
	got.unknown(t, "alpha", "high")
	got.unknown(t, "bravo", "medium")
	for _, ladder := range got.FallbackLadders {
		if ladder.Model != "bravo" {
			continue
		}
		for _, target := range ladder.Targets {
			switch target.Effort {
			case "medium":
				if target.AbilityRatio == nil || *target.AbilityRatio != 1 || target.SpeedRatio == nil || *target.SpeedRatio != 1 {
					t.Fatalf("recommended effort must compare as one: %+v", target)
				}
			case "max":
				if target.AbilityRatio == nil || *target.AbilityRatio != 47.58/40 ||
					target.CostRatio == nil || *target.CostRatio != 4.0/1.5 ||
					target.SpeedRatio == nil || *target.SpeedRatio != 0.25 {
					t.Fatalf("MAX must use the recommended tier's within-model score, cost and time: %+v", target)
				}
			case "low":
				if target.AbilityRatio != nil {
					t.Fatalf("missing within-model score must omit the ratio: %+v", target)
				}
			}
		}
	}

	if got.model(t, "all", "charlie").Current != nil {
		t.Fatal("Charlie has no dated effort")
	}
	for _, ladder := range got.FallbackLadders {
		if ladder.Model == "charlie" {
			// No ★: the baseline is the effort the page shows for it (highest ability), never a current one.
			if ladder.Current != "" || ladder.Baseline == nil || ladder.Baseline.Effort != "xhigh" || ladder.Baseline.Basis != "fallback" ||
				len(ladder.Efforts) == 0 || len(ladder.Targets) != len(ladder.Efforts) {
				t.Fatalf("Charlie should compare against its fallback effort: %+v", ladder)
			}
			for _, target := range ladder.Targets {
				if target.Effort == "xhigh" && (target.AbilityRatio == nil || *target.AbilityRatio != 1 || target.CostRatio == nil || *target.CostRatio != 1 ||
					target.SpeedRatio == nil || *target.SpeedRatio != 1) {
					t.Fatalf("the fallback effort must compare as one: %+v", target)
				}
			}
			return
		}
	}
	t.Fatal("Charlie lost its published detents")
}

// An unused model (no scope lists it) still gets a fallback ladder whose numbers are Go's own K1 comparison, within the
// budget, so a client can select its hollow ring without computing a step itself.
func TestKnobUnusedModelsPublishFallbackLadders(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	r.codex("alpha-alias", "high", r.now.Add(-2*time.Hour))
	f := func(v float64) *float64 { return &v }
	r.published.Models = append(r.published.Models,
		digest.Model{ID: "delta", Name: "Delta", DeveloperID: "openai", Recommended: "medium", Efforts: k2Digest().Models[0].Efforts},
		digest.Model{ID: "echo", Name: "Echo", DeveloperID: "openai", Efforts: []digest.Effort{
			{Effort: "low", Label: "low", Ability: f(30), Cost: f(1), Time: f(1)},
			{Effort: "high", Label: "high", Ability: f(30), Cost: f(2), Time: f(3)}}})
	r.observeCodex()
	r.observeLive()
	got := r.read()
	for _, id := range []string{"delta", "echo"} {
		if got.model(t, "all", "alpha").Current == nil {
			t.Fatal("alpha is used")
		}
		var ladder *knobLadder
		for i := range got.FallbackLadders {
			if got.FallbackLadders[i].Model == id {
				ladder = &got.FallbackLadders[i]
			}
		}
		if ladder == nil || ladder.Current != "" || ladder.Baseline == nil || len(ladder.Targets) != len(ladder.Efforts) {
			t.Fatalf("%s: unused model without a comparison: %+v", id, ladder)
		}
	}
	for _, ladder := range got.FallbackLadders {
		switch ladder.Model {
		case "delta":
			if ladder.Baseline.Effort != "medium" || ladder.Baseline.Basis != "recommended" {
				t.Fatalf("delta baseline: %+v", ladder.Baseline)
			}
			for _, target := range ladder.Targets {
				if target.Effort == "max" && (target.AbilityRatio == nil || *target.AbilityRatio != 47.58/40) {
					t.Fatalf("delta MAX must use the within-model chain: %+v", target)
				}
			}
		case "echo":
			// Equal ability: the cheaper effort is the baseline.
			if ladder.Baseline.Effort != "low" || ladder.Baseline.Basis != "fallback" {
				t.Fatalf("echo baseline: %+v", ladder.Baseline)
			}
		}
	}
}

func TestKnobTwoThreadsInTheNewestMinute(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	minute := r.now.Add(-30 * time.Hour).Truncate(time.Minute)
	r.codex("alpha-alias", "xhigh", minute.Add(40*time.Second))
	r.codex("alpha-alias", "low", minute.Add(20*time.Second))
	r.codex("alpha-alias", "low", minute.Add(-time.Hour))
	r.codex("bravo-alias", "low", minute.Add(40*time.Second))
	r.codex("bravo-alias", "low", minute.Add(20*time.Second))
	r.observeCodex()
	got := r.read()
	got.known(t, "alpha", "xhigh", "history")
	got.known(t, "bravo", "low", "history") // two threads that agree
}

func TestKnobTwoLiveThreadsInTheNewestMinute(t *testing.T) {
	r := newKnobRig(t, 0)
	minute := r.now.Add(-2 * time.Minute).Truncate(time.Minute)
	r.codex("alpha-alias", "xhigh", minute.Add(40*time.Second))
	r.codex("alpha-alias", "low", minute.Add(20*time.Second))
	r.observeLive()
	r.read().known(t, "alpha", "xhigh", "live")
}

func TestKnobLiveOrHistoryWhicheverIsNewer(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	minute := r.now.Add(-2 * time.Hour).Truncate(time.Minute)
	quiet := r.codex("alpha-alias", "low", minute.Add(20*time.Second))
	if err := speed.ObserveLive(r.cache, []speed.LiveLog{{Path: quiet, Source: "codex", Idle: true}}, false, nil, r.now); err != nil {
		t.Fatal(err)
	}
	newer := r.codex("alpha-alias", "max", minute.Add(40*time.Second))
	r.observeCodex()
	r.read().known(t, "alpha", "max", "history")
	// The same request as a live record: as new as the history, so live is the basis.
	if err := speed.ObserveLive(r.cache, []speed.LiveLog{{Path: newer, Source: "codex", Idle: true}}, false, nil, r.now); err != nil {
		t.Fatal(err)
	}
	r.read().known(t, "alpha", "max", "live")
}

// A lifecycle record can update the session's display time without dating a new model request.
func TestKnobActivityDoesNotRedateAnOlderRequest(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	old := now.Add(-50 * time.Second)
	newer := now.Add(-30 * time.Second)
	s := k2Session("1000000000000001", "codex", k2X, "alpha-alias", "max", newer, 100)
	s.LastRequests = []speed.SessionRequest{{Model: "alpha-alias", Effort: "max", At: newer, Exact: true}}
	view := k2View(now, s)
	live := k2Live("1000000000000002", k2X, "alpha-alias", "low", old)
	live.Activity = &speed.TurnActivity{Phase: "waiting", RecordAt: now.Add(-time.Second), ExpiresAt: now.Add(time.Minute)}
	view.Ledger.Live = []speed.LiveRecord{live}
	got := cockpitComparisons(view, k2Digest(), k2Sources, k2Verified, nil)
	for _, scope := range []string{"all", k2X} {
		k2Current(t, k2Scope(t, got.Today, scope), "alpha", "max", "history")
	}
}

// rollout writes a Codex thread from whole rollout lines, last changed at changed.
func (r *knobRig) rollout(changed time.Time, lines ...string) string {
	r.t.Helper()
	path := r.codex("alpha-alias", "low", changed) // for its name and place only
	r.write(path, lines...)
	if err := os.Chtimes(path, changed, changed); err != nil {
		r.t.Fatal(err)
	}
	return path
}

func rolloutLine(at time.Time, kind, payload string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, at.Format(time.RFC3339Nano), kind, payload)
}

// openTurn is a turn that started at started and has recorded one request, which ended at asked.
func openTurn(effort string, started, asked time.Time) []string {
	return []string{
		rolloutLine(started, "event_msg", `{"type":"task_started"}`),
		rolloutLine(started, "turn_context", fmt.Sprintf(`{"model":"alpha-alias","effort":%q}`, effort)),
		rolloutLine(asked, "event_msg", `{"type":"token_count","info":{"last_token_usage":{"input_tokens":50,"output_tokens":20,"total_tokens":70}}}`),
	}
}

func turnEnds(at time.Time) string {
	return rolloutLine(at, "event_msg", `{"type":"task_complete"}`)
}

// #2288: High asks first, Low asks second, and High's turn finishes last. Low is the newest request.
func TestKnobLateCompletionDoesNotRedateAnOlderRequest(t *testing.T) {
	for _, recorded := range []bool{false, true} { // whether the turns are in the recorded history too
		r := newKnobRig(t, time.Hour)
		at := func(s int) time.Time { return r.now.Add(time.Duration(s-120) * time.Second) }
		r.rollout(at(90), append(openTurn("high", at(0), at(10)), turnEnds(at(90)))...)
		r.rollout(at(31), append(openTurn("low", at(20), at(30)), turnEnds(at(31)))...)
		if recorded {
			r.observeCodex()
		}
		r.observeLive()
		got := r.read()
		got.known(t, "alpha", "low", "live")
		if m := got.model(t, "all", "alpha"); !m.Current.ObservedAt.Equal(at(30)) {
			t.Fatalf("observedAt is the request's time, want %s, got %s", at(30), m.Current.ObservedAt)
		}
	}
}

// A compaction that ends late, and a turn cut off by a restart, date no request either.
func TestKnobCompactionAndRestartDoNotRedateARequest(t *testing.T) {
	for _, c := range []struct {
		name string
		high func(at func(int) time.Time) []string
	}{
		{"compaction", func(at func(int) time.Time) []string {
			return append(openTurn("high", at(0), at(10)), turnEnds(at(11)),
				rolloutLine(at(12), "event_msg", `{"type":"task_started"}`),
				rolloutLine(at(80), "compacted", `{"message":""}`),
				turnEnds(at(90)))
		}},
		{"restart", func(at func(int) time.Time) []string {
			return append(openTurn("high", at(0), at(10)), // never finished
				rolloutLine(at(60), "event_msg", `{"type":"task_started"}`),
				rolloutLine(at(60), "turn_context", `{"model":"alpha-alias","effort":"high"}`),
				rolloutLine(at(61), "event_msg", `{"type":"turn_aborted"}`),
				rolloutLine(at(90), "session_meta", `{"id":"x","source":"cli"}`))
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newKnobRig(t, 0)
			at := func(s int) time.Time { return r.now.Add(time.Duration(s-120) * time.Second) }
			r.rollout(at(90), c.high(at)...)
			r.rollout(at(31), append(openTurn("low", at(20), at(30)), turnEnds(at(31)))...)
			r.observeLive()
			r.read().known(t, "alpha", "low", "live")
		})
	}
}

// A request asked before midnight stays current when its turn finishes after it and nothing is recorded yet.
func TestKnobCompletionAfterMidnightKeepsTheEffort(t *testing.T) {
	now := time.Date(2026, 12, 14, 0, 10, 0, 0, time.Local)
	asked := now.Add(-15 * time.Minute)
	live := k2Live("1000000000000001", k2X, "alpha-alias", "low", now.Add(-time.Minute))
	live.LastRequest = &speed.SessionRequest{Model: "alpha-alias", Effort: "low", At: asked, Exact: true}
	view := k2View(now)
	view.Ledger.Live = []speed.LiveRecord{live}
	got := cockpitComparisons(view, k2Digest(), k2Sources, k2Verified, nil)
	for _, m := range k2Scope(t, got.Today, "all").LiveModels {
		if m.Model == "alpha" && m.Current != nil && m.Current.Effort == "low" && m.Current.ObservedAt.Equal(asked) {
			return
		}
	}
	t.Fatalf("low is not current: %+v", got.Today)
}

// A live record written before request times were kept dates its request only between the session's start and its last
// activity. It is evidence, but it cannot be ordered against another effort inside that span.
func TestKnobLiveRecordFromBeforeRequestTimes(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	at := func(s int) time.Time { return now.Add(time.Duration(s-120) * time.Second) }
	record := func(ref, effort string, start, last time.Time, asked *time.Time) speed.LiveRecord {
		r := k2Live(ref, k2X, "alpha-alias", effort, last)
		r.StartedAt = start
		if asked != nil {
			r.LastRequest = &speed.SessionRequest{Model: "alpha-alias", Effort: effort, At: *asked, Exact: true}
		}
		return r
	}
	asked, none := at(30), time.Time{}
	for _, c := range []struct {
		name, want string
		live       []speed.LiveRecord
	}{
		{"alone", "high", []speed.LiveRecord{record("1", "high", at(0), at(90), nil)}},
		{"span covers the newer request", "", []speed.LiveRecord{record("1", "high", at(0), at(90), nil), record("2", "low", at(20), at(31), &asked)}},
		{"span is after the other request", "high", []speed.LiveRecord{record("1", "high", at(40), at(90), nil), record("2", "low", at(20), at(31), &asked)}},
		{"span is before the other request", "low", []speed.LiveRecord{record("1", "high", at(0), at(29), nil), record("2", "low", at(20), at(31), &asked)}},
		{"both old, spans overlap", "", []speed.LiveRecord{record("1", "high", at(0), at(90), nil), record("2", "low", at(20), at(31), nil)}},
		{"a new record without a request says nothing", "low", []speed.LiveRecord{record("1", "high", at(0), at(90), &none), record("2", "low", at(20), at(31), &asked)}},
	} {
		t.Run(c.name, func(t *testing.T) {
			view := k2View(now)
			view.Ledger.Live = c.live
			got := cockpitComparisons(view, k2Digest(), k2Sources, k2Verified, nil)
			effort := ""
			for _, m := range k2Scope(t, got.Today, "all").LiveModels {
				if m.Model == "alpha" && m.Current != nil {
					effort = m.Current.Effort
				}
			}
			if effort != c.want {
				t.Fatalf("got %q, want %q", effort, c.want)
			}
		})
	}
}

// Every imprecise time is a span, and spans of different efforts that overlap order nothing (#2288).
func TestNewestEffortComparesSpans(t *testing.T) {
	noon := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	at := func(s int) time.Time { return noon.Add(time.Duration(s) * time.Second) }
	exact := func(effort string, s int) comparisonEvidence { return comparisonEvidence{effort: effort, at: at(s)} }
	minute := func(effort string, m int) comparisonEvidence {
		return comparisonEvidence{effort: effort, at: at(60 * m), minuteOnly: true}
	}
	span := func(effort string, from, to int) comparisonEvidence {
		return comparisonEvidence{effort: effort, since: at(from), at: at(to)}
	}
	type list = []comparisonEvidence
	for _, c := range []struct {
		name, want    string
		live, history list
	}{
		{"span overlaps a rounded minute", "", list{span("high", 45, 70)}, list{minute("low", 0)}},
		{"span starts as the rounded minute is over", "high", list{span("high", 60, 70)}, list{minute("low", 0)}},
		{"rounded minute is after the span", "low", list{span("high", 45, 59)}, list{minute("low", 1)}},
		{"rounded minute overlaps the end of a span", "", list{span("high", 45, 60)}, list{minute("low", 1)}},
		{"spans touch", "", list{span("high", 45, 70), span("low", 10, 45)}, nil},
		{"span inside another", "", list{span("high", 10, 90), span("low", 40, 50)}, nil},
		{"a later exact request of the same effort settles an overlap", "high", list{span("high", 10, 90), exact("low", 50)}, list{exact("high", 60)}},
		{"a later rounded minute of the same effort settles an overlap", "high", list{span("high", 10, 90), exact("low", 50)}, list{minute("high", 1)}},
		{"an earlier request of the same effort settles nothing", "", list{span("high", 10, 90), exact("low", 50)}, list{exact("high", 40)}},
		{"an unknown effort inside the span", "", list{span("high", 10, 90), exact("", 50)}, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := ""
			if e := newestEffort(c.live, c.history); e != nil {
				got = e.effort
			}
			if got != c.want {
				t.Fatalf("got %q, want %q", got, c.want)
			}
		})
	}
}

// A span that began before the newest recorded day may date a request of the day before, so that day's request can be
// newer than it.
func TestKnobSpanAcrossMidnightDoesNotAnswerForTheNewDay(t *testing.T) {
	midnight := time.Date(2026, 12, 14, 0, 0, 0, 0, time.Local)
	for _, c := range []struct {
		since time.Time
		known bool
	}{{midnight.Add(-time.Hour), false}, {midnight.Add(time.Minute), true}} {
		e := effortEvidence{live: map[string]map[string][]comparisonEvidence{"all": {"alpha": {{effort: "high", since: c.since, at: midnight.Add(time.Hour)}}}}}
		if got := e.current("all", "alpha", midnight.Add(30*time.Minute)); (got != nil) != c.known {
			t.Fatalf("since %s: %+v", c.since, got)
		}
	}
}

// The stored records of the review of #2663: a High live span over 12:00:45 to 12:01:10 and a Low request rounded down
// to 12:00.
func TestKnobOldLiveRecordAgainstARoundedRequest(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 5, 0, 0, time.Local)
	noon := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	s := k2Session("2", "codex", k2X, "alpha-alias", "low", noon, 100)
	s.LastRequests = []speed.SessionRequest{{Model: "alpha-alias", Effort: "low", At: noon}}
	view := k2View(now, s)
	live := k2Live("1", k2X, "alpha-alias", "high", noon.Add(70*time.Second))
	live.StartedAt = noon.Add(45 * time.Second)
	view.Ledger.Live = []speed.LiveRecord{live}
	k2Current(t, k2Scope(t, cockpitComparisons(view, k2Digest(), k2Sources, k2Verified, nil).Today, "all"), "alpha", "", "")
}

func TestKnobLegacyMinuteRemainsReadableUntilItCannotOrderConflictingEfforts(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	minute := r.now.Add(-30 * time.Hour).Truncate(time.Minute)
	r.codex("alpha-alias", "low", minute.Add(20*time.Second))
	r.observeCodex()
	ledger, ok := speed.LoadPerf(r.cache)
	if !ok || len(ledger.Sessions) != 1 || len(ledger.Sessions[0].LastRequests) != 1 {
		t.Fatal("missing session request")
	}
	request := &ledger.Sessions[0].LastRequests[0]
	request.At, request.Exact = minute, false
	legacy, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	r.write(speed.PerfPath(r.cache), string(legacy))
	r.read().known(t, "alpha", "low", "history")

	r.codex("alpha-alias", "xhigh", minute.Add(40*time.Second))
	r.observeCodex()
	r.read().unknown(t, "alpha", "high")

	r.codex("alpha-alias", "max", minute.Add(time.Minute))
	r.observeCodex()
	got := r.read()
	got.known(t, "alpha", "max", "history")
	if at := got.model(t, "all", "alpha").Current.ObservedAt; !at.Equal(minute.Add(time.Minute)) {
		t.Fatalf("the request at the exact minute boundary was lost: %s", at)
	}
}

func TestKnobExactTieWithConflictingEffortsIsUnknown(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	at := r.now.Add(-30 * time.Hour)
	r.codex("alpha-alias", "xhigh", at)
	r.codex("alpha-alias", "low", at)
	r.observeCodex()
	r.read().unknown(t, "alpha", "high")
}

// A removed source takes its evidence with it, in the write that removes the rest. Claude Code's older request is then
// the newest one the knob may read.
// Live and recorded evidence of one time cannot be ordered either (review remark on #1975).
func TestKnobExactTieAcrossLiveAndHistory(t *testing.T) {
	at := time.Date(2026, 12, 16, 10, 0, 20, 0, time.UTC)
	live := []comparisonEvidence{{effort: "low", basis: "live", at: at}}
	if got := newestEffort(live, []comparisonEvidence{{effort: "high", basis: "history", at: at}}); got != nil {
		t.Fatalf("conflicting efforts at one time gave %q", got.effort)
	}
	got := newestEffort(live, []comparisonEvidence{{effort: "low", basis: "history", at: at}})
	if got == nil || got.effort != "low" || got.basis != "live" {
		t.Fatalf("the same request in both gave %+v, want low from live", got)
	}
}

func TestKnobForgetsARemovedSource(t *testing.T) {
	grant := func(r *knobRig, change func(*consent.Grant)) {
		r.t.Helper()
		state := consent.Capture().State()
		g := consent.Grant{RequestID: "remove", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation}
		change(&g)
		if receipt, err := consent.ApplyGrant(consent.Path(), g, r.hooks); err != nil && !receipt.Committed {
			r.t.Fatal(err)
		}
	}
	codex := []string{consent.ScopeCodexLocalHistory}
	for _, c := range []struct {
		name   string
		remove func(r *knobRig)
		kept   bool // the cleanup has not run yet: only the admission holds the records back
	}{
		{name: "withdrawn", remove: func(r *knobRig) { grant(r, func(g *consent.Grant) { g.Deny = codex }) }},
		{name: "withdrawn, cleanup pending", remove: func(r *knobRig) {
			r.failCleanup = true
			grant(r, func(g *consent.Grant) { g.Deny = codex })
		}, kept: true},
		{name: "forgotten", remove: func(r *knobRig) { grant(r, func(g *consent.Grant) { g.Forget = codex }) }},
		{name: "cleared", remove: func(r *knobRig) {
			if err := quota.EraseScope(quota.Paths{Cache: r.cache, CodexHome: r.home}, consent.ScopeCodexLocalHistory, false); err != nil {
				r.t.Fatal(err)
			}
			// Still allowed: the next read of the same logs brings nothing back.
			r.observeCodex()
			r.observeLive()
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newKnobRig(t, 10*24*time.Hour)
			r.claude("alpha-cc", "low", r.now.Add(-30*time.Hour))
			r.codex("alpha-alias", "xhigh", r.now.Add(-26*time.Hour))
			r.codex("bravo-alias", "max", r.now.Add(-26*time.Hour))
			r.observeCodex()
			before := r.read()
			before.known(t, "alpha", "xhigh", "history")
			before.known(t, "bravo", "max", "history")
			c.remove(r)
			got := r.read()
			got.known(t, "alpha", "low", "history")
			if m := got.model(t, "all", "alpha"); m.Current.Source != "claude-code" {
				t.Fatalf("%+v", *m.Current)
			}
			// Fallback ladders are the publication's own and list every listed model whatever was used, so they say
			// nothing about a source; everything the history decides must hold no trace of it.
			shown := got
			shown.FallbackLadders = nil
			b, err := json.Marshal(shown)
			ids := func(r knobResult) (out []string) {
				for _, l := range r.FallbackLadders {
					out = append(out, l.Model)
				}
				return out
			}
			if !slices.Equal(ids(before), ids(got)) {
				t.Fatalf("which fallback ladders are published follows what was used: %v, then %v", ids(before), ids(got))
			}
			if err != nil || strings.Contains(string(b), "bravo") || strings.Contains(string(b), "codex") {
				t.Fatalf("the removed source is still shown: %s, %v", b, err)
			}
			raw, err := os.ReadFile(speed.PerfPath(r.cache))
			if err != nil || !c.kept && (strings.Contains(string(raw), "xhigh") || strings.Contains(string(raw), "bravo-alias")) {
				t.Fatalf("perf.json keeps the removed source: %s, %v", raw, err)
			}
		})
	}
}

// A ledger written before the record existed has day totals with efforts in them. They date nothing.
func TestKnobOldLedgerKnowsNothing(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	day, at := r.now.Add(-26*time.Hour).Local().Format(time.DateOnly), r.now.Add(-26*time.Hour).Format(time.RFC3339)
	epoch, _ := json.Marshal(r.epoch())
	r.write(speed.PerfPath(r.cache), fmt.Sprintf(`{"schemaVersion":1,"since":%q,"rows":[],"sessions":[{"grantEpoch":%s,"ref":"1000000000000001","key":"k","source":"codex","firstAt":%q,"lastAt":%q,
"days":[{"day":%q,"model":"alpha-alias","effortStatus":"reported","effort":"xhigh","observedRequests":1,"observedOutputTokens":20,"tokenKinds":{"totalTokens":70}}]}]}`,
		r.now.Add(-10*24*time.Hour).Format(time.RFC3339), epoch, at, at, day))
	got := r.read()
	got.unknown(t, "alpha", "high")
	if got.model(t, "all", "alpha").Tokens != 70 {
		t.Fatalf("%+v", got.Recent7d)
	}
	// A request dated before the model's newest day is not its newest: that one's effort is unknown.
	older := r.now.Add(-5 * 24 * time.Hour)
	r.codex("alpha-alias", "low", older)
	r.observeCodex()
	r.read().unknown(t, "alpha", "high")
}

// epoch is the stamp the observers give a Codex record now.
func (r *knobRig) epoch() *speed.GrantEpoch {
	state := consent.Capture().State()
	return &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: state.Revoked[consent.ScopeCodexLocalHistory]}
}

// An account's evidence stays in its own scope and in "all"; a thread bound to an account the cockpit no longer
// verifies (another sign-in) reaches neither.
func TestKnobEvidenceFollowsTheAccount(t *testing.T) {
	r := newKnobRig(t, 10*24*time.Hour)
	observe := func(ref, model, effort string, at time.Time) {
		path := r.codex(model, effort, at)
		if err := speed.ObserveCodex(r.cache, []string{path}, func(string) bool { return false }, speed.Ingest{Subscription: ref}, r.now); err != nil {
			t.Fatal(err)
		}
	}
	observe(k2X, "alpha-alias", "low", r.now.Add(-30*time.Hour))
	observe(k2Y, "alpha-alias", "max", r.now.Add(-28*time.Hour))
	observe(k2Hidden, "alpha-alias", "xhigh", r.now.Add(-26*time.Hour))
	got := r.read()
	got.known(t, "alpha", "max", "history")
	for scope, effort := range map[string]string{k2X: "low", k2Y: "max"} {
		if m := got.model(t, scope, "alpha"); m.Current == nil || m.Current.Effort != effort {
			t.Fatalf("%s: %+v", scope, m.Current)
		}
	}
}
