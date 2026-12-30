// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// #4282: Claude Code writes a subagent's requests to <session>/subagents/agent-<id>.jsonl. These tests
// read such logs through the production observers and the production import, and state what each
// surface counts.

// subagentHome is a home whose program started an hour ago. Every request used 100 input tokens and
// an output that names it in any sum.
//
//	session.jsonl                      yesterday 1000, today 2000    model fixture-main
//	session/subagents/agent-done.jsonl yesterday 30                  model fixture-done
//	session/subagents/agent-live.jsonl today 400, then 5000          model fixture-live
type subagentHome struct{ endpointHome }

func newSubagentHome(t *testing.T) subagentHome {
	h := subagentHome{newEndpointHome(t)}
	yesterday := h.now.Add(-26 * time.Hour)
	h.append("session", route("anthropic")+reply("main-1", "fixture-main", yesterday, 1000), yesterday)
	h.agent("done", "fixture-done", 1, yesterday.Add(time.Minute), 30)
	return h
}

// agent adds one finished turn to a subagent's log of the session.
func (h subagentHome) agent(id, model string, n int, at time.Time, out int) {
	h.t.Helper()
	body := reply(fmt.Sprintf("%s-%d", id, n), model, at, out)
	body = strings.ReplaceAll(body, `"sessionId":"s"`, fmt.Sprintf(`"isSidechain":true,"agentId":%q,"sessionId":"s"`, id))
	h.append(filepath.Join("session", "subagents", "agent-"+id), body, at)
}

// live is what the running program does while the main session and one subagent work: two passes of
// the 30-second observer, the subagent's log growing between them.
func (h subagentHome) live() {
	h.t.Helper()
	first, second := h.now.Add(-3*time.Minute), h.now.Add(-time.Minute)
	h.append("session", reply("main-2", "fixture-main", first, 2000), first)
	h.agent("live", "fixture-live", 1, first, 400)
	h.pass(h.now.Add(-2 * time.Minute))
	h.agent("live", "fixture-live", 2, second, 5000)
	h.pass(h.now)
}

func (h subagentHome) pass(at time.Time) {
	h.t.Helper()
	h.observe(at)
	refs := func() map[string]string { return cachedSubscriptions(h.st, at) }
	if got := observeLiveLogs(h.st, "", refs, at, observeIndex{}); got != appserver.ObserveRan {
		h.t.Fatalf("live observer: %v", got)
	}
}

func (h subagentHome) importHistory() {
	h.t.Helper()
	res, err := speed.Import(context.Background(), h.st.Dir, importOptions(h.st, 7, false, h.now, manualImport))
	if err != nil {
		h.t.Fatal(err)
	}
	for _, s := range res.Sources {
		if s.Source == "claude-code" && s.Status != speed.StatusImported {
			h.t.Fatalf("import: %+v", s)
		}
	}
}

// restarted is the home as a new process finds it: the same logs and stored ledgers, and nothing in
// memory. The live reader's cursors are kept per cache folder, so a copied folder has none.
func (h subagentHome) restarted() subagentHome {
	h.t.Helper()
	dir := filepath.Join(h.t.TempDir(), "cache")
	if err := os.CopyFS(dir, os.DirFS(h.st.Dir)); err != nil {
		h.t.Fatal(err)
	}
	next := *h.observerHome
	next.st = &store.Store{Dir: dir}
	h.observerHome = &next
	return h
}

// surfaces reads what each surface shows, through the views the cockpit and the snapshot use.
func (h subagentHome) surfaces() map[string]string {
	h.t.Helper()
	const source = "claude-code"
	usage := sharedCockpit{cache: h.st.Dir}.admittedUsage(map[string]bool{source: true}, consent.Capture(), h.now)
	if usage.merged == nil {
		h.t.Fatal("no readable ledger")
	}
	perf := *usage.merged
	got := map[string]string{}
	show := func(surface string, format string, args ...any) { got[surface] = fmt.Sprintf(format, args...) }

	bound := func(ref string) bool { return ref == endpointRef }
	windows := perf.UsageCappedWithProjectScopes(nil, speed.RankCap, bound)
	for name, w := range map[string]speed.UsageWindow{"today": windows.Today, "7 days": windows.Recent7d} {
		show("usage total, "+name, "%d tokens", w.Total.Total)
		models := map[string]int64{}
		for _, scope := range w.ProjectScopes {
			for k, m := range scope.Models {
				models[k.Model] += m.Tokens
			}
		}
		show("account's usage by model, "+name, "%s", perModel(models))
	}
	account := h.use(h.now)
	show("account's usage, today", "%d tokens", account.tokens)
	show("account's Today figure", "%d tokens", account.today)
	for _, w := range perf.HistoryWindows() {
		if w.Source == source {
			show("history, 7 days", "%d requests, %d output", w.Recent7d.ObservedRequests, w.Recent7d.ObservedOutputTokens)
		}
	}
	models := map[string]int64{}
	for _, m := range perf.HistoryRankings(nil).Models.Recent7d.Top {
		models[m.Name] = m.ObservedOutputTokens
	}
	show("history by model, 7 days", "%s", perModel(models))
	_, daily, hourly := cockpitBuckets(*usage.live, usage.imported, map[string]bool{source: true}, h.now)
	var days []string
	for _, d := range daily {
		days = append(days, fmt.Sprint(d.ObservedOutputTokens))
	}
	show("history by day", "%s output", strings.Join(days, " + "))
	var hours int64
	for _, hour := range hourly {
		hours += hour.ObservedOutputTokens
	}
	show("history by hour, summed", "%d output", hours) // an import adds no hours

	var live []string
	for _, s := range perf.LiveSessions() {
		live = append(live, s.Model)
	}
	slices.Sort(live)
	show("live sessions", "%s", strings.Join(live, ", "))
	show("session list, today", "%d session, %d tokens", len(windows.Today.SessionRows), windows.Today.SessionRows[0].Tokens.Total)
	timed := map[string]int64{}
	for _, r := range perf.Ledger.Rows {
		timed[r.Model] += int64(r.Turns)
	}
	show("turns behind the speed figures", "%s", perModel(timed))
	return got
}

func perModel(sums map[string]int64) string {
	var out []string
	for _, model := range slices.Sorted(maps.Keys(sums)) {
		out = append(out, fmt.Sprintf("%s %d", model, sums[model]))
	}
	return strings.Join(out, ", ")
}

// surfaceCounts: what a surface counts today, before the change, and what it should count.
type surfaceCounts struct{ surface, today, want string }

func (h subagentHome) check(stage string, counts []surfaceCounts) {
	h.t.Helper()
	got := h.surfaces()
	if len(got) != len(counts) {
		h.t.Errorf("%s: %d surfaces read, %d expected", stage, len(got), len(counts))
	}
	for _, c := range counts {
		switch got[c.surface] {
		case c.want:
		case c.today:
			h.t.Errorf("%s: %s leaves out subagent requests\n\tcounts %s\n\twant   %s", stage, c.surface, c.today, c.want)
		default:
			h.t.Errorf("%s: %s\n\tcounts %q\n\twant   %q\n\tbefore the change %q", stage, c.surface, got[c.surface], c.want, c.today)
		}
	}
}

// Every surface counts each request once, live and imported, before and after a restart, whichever
// of the import and the live reader comes first, and a second import changes nothing. The live
// sessions, the session list and the speed figures stay as they are.
func TestSubagentRequestsCountOnceOnEverySurface(t *testing.T) {
	const allToday, allWeek = "fixture-live 5600, fixture-main 2100", "fixture-done 130, fixture-live 5600, fixture-main 3200"
	counts := []surfaceCounts{
		{"usage total, today", "2100 tokens", "7700 tokens"},
		{"usage total, 7 days", "3200 tokens", "8930 tokens"},
		{"account's usage by model, today", "fixture-main 2100", allToday},
		{"account's usage by model, 7 days", "fixture-main 3200", allWeek},
		{"account's usage, today", "2100 tokens", "7700 tokens"},
		{"account's Today figure", "2100 tokens", "7700 tokens"},
		{"history, 7 days", "2 requests, 3000 output", "5 requests, 8430 output"},
		{"history by model, 7 days", "fixture-main 3000", "fixture-done 30, fixture-live 5400, fixture-main 3000"},
		{"history by day", "1000 + 2000 output", "1030 + 7400 output"},
		{"history by hour, summed", "2000 output", "7400 output"},
		{"live sessions", "fixture-live, fixture-main", "fixture-live, fixture-main"},
		{"session list, today", "1 session, 2100 tokens", "1 session, 2100 tokens"},
		{"turns behind the speed figures", "fixture-main 2", "fixture-main 2"},
	}
	for name, run := range map[string]func(subagentHome){
		"import first": func(h subagentHome) { h.importHistory(); h.live() },
		"live first":   func(h subagentHome) { h.live(); h.importHistory() },
	} {
		t.Run(name, func(t *testing.T) {
			h := newSubagentHome(t)
			run(h)
			h.check("before a restart", counts)
			h = h.restarted()
			h.pass(h.now)
			h.check("after a restart", counts)
			h.importHistory()
			h.check("after a second import", counts)
		})
	}
}

// The live reading alone, before any import: the running subagent counts, the finished one waits
// for the import.
func TestLiveReadingCountsARunningSubagent(t *testing.T) {
	const all = "fixture-live 5600, fixture-main 2100"
	h := newSubagentHome(t)
	h.live()
	h.check("live only", []surfaceCounts{
		{"usage total, today", "2100 tokens", "7700 tokens"},
		{"usage total, 7 days", "2100 tokens", "7700 tokens"},
		{"account's usage by model, today", "fixture-main 2100", all},
		{"account's usage by model, 7 days", "fixture-main 2100", all},
		{"account's usage, today", "2100 tokens", "7700 tokens"},
		{"account's Today figure", "2100 tokens", "7700 tokens"},
		{"history, 7 days", "1 requests, 2000 output", "3 requests, 7400 output"},
		{"history by model, 7 days", "fixture-main 2000", "fixture-live 5400, fixture-main 2000"},
		{"history by day", "2000 output", "7400 output"},
		{"history by hour, summed", "2000 output", "7400 output"},
		{"live sessions", "fixture-live, fixture-main", "fixture-live, fixture-main"},
		{"session list, today", "1 session, 2100 tokens", "1 session, 2100 tokens"},
		{"turns behind the speed figures", "fixture-main 1", "fixture-main 1"},
	})
}

// "Used the most tokens … (subagents not counted)": a session with 3100 tokens of its own leads one
// with 2100 of its own and 5600 of its subagent's. It does so before the change and must after it.
func TestTopSessionSentenceLeavesSubagentsOut(t *testing.T) {
	h := newSubagentHome(t)
	at := h.now.Add(-4 * time.Minute)
	h.append("other", route("anthropic")+strings.ReplaceAll(reply("other", "fixture-main", at, 3000), `"sessionId":"s"`, `"sessionId":"o"`), at)
	h.live()
	h.importHistory()
	for session, leads := range map[string]bool{"session": false, "other": true} {
		top, ok := speed.TopSessionSince(h.st.Dir, "claude-code", h.transcript(session), endpointRef, h.now.Add(-time.Hour), consent.Capture(), h.now)
		if !ok || top.This != leads {
			t.Errorf("asked from %s: known %v, leads %v, want %v", session, ok, top.This, leads)
		}
	}
}
