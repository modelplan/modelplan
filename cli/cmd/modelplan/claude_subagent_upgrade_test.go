// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/snapshot"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// beforeSubagents is the home as the version before #4282 left it: the stored ledgers know nothing of
// subagents, and nothing is in memory. record is what that version recorded while no subagent's log
// was there to read.
func (h subagentHome) beforeSubagents(record func()) subagentHome {
	h.t.Helper()
	projects := filepath.Join(h.claude, "projects")
	aside := filepath.Join(h.t.TempDir(), "projects")
	logs, err := filepath.Glob(filepath.Join(projects, "p", "*", "subagents"))
	if err != nil || len(logs) == 0 {
		h.t.Fatal("no subagents' logs", err)
	}
	move := func(from, to string) {
		h.t.Helper()
		if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
			h.t.Fatal(err)
		}
		if err := os.Rename(from, to); err != nil {
			h.t.Fatal(err)
		}
	}
	at := func(dir string) string {
		rel, _ := filepath.Rel(projects, dir)
		return filepath.Join(aside, rel)
	}
	for _, dir := range logs {
		move(dir, at(dir))
	}
	record()
	for _, dir := range logs {
		move(at(dir), dir)
	}
	h = h.restarted()

	path := filepath.Join(h.st.Dir, "observed", "accounting.json.gz")
	raw, err := os.ReadFile(path)
	if err != nil {
		h.t.Fatal(err)
	}
	z, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		h.t.Fatal(err)
	}
	if raw, err = io.ReadAll(z); err != nil {
		h.t.Fatal(err)
	}
	var zipped bytes.Buffer
	w := gzip.NewWriter(&zipped)
	w.Write(h.without(raw, "message", "progress", "copies", "transcript", "subagents"))
	w.Close()
	if err := os.WriteFile(path, zipped.Bytes(), 0o600); err != nil {
		h.t.Fatal(err)
	}
	if raw, err = os.ReadFile(speed.ImportPath(h.st.Dir)); err == nil {
		if err := os.WriteFile(speed.ImportPath(h.st.Dir), h.without(raw, "subagents"), 0o600); err != nil {
			h.t.Fatal(err)
		}
	}
	return h
}

// without removes the keys from a JSON document at any depth.
func (h subagentHome) without(raw []byte, keys ...string) []byte {
	h.t.Helper()
	var doc any
	if err := json.Unmarshal(raw, &doc); err != nil {
		h.t.Fatal(err)
	}
	var strip func(any)
	strip = func(v any) {
		switch v := v.(type) {
		case map[string]any:
			for _, k := range keys {
				delete(v, k)
			}
			for _, x := range v {
				strip(x)
			}
		case []any:
			for _, x := range v {
				strip(x)
			}
		}
	}
	strip(doc)
	out, err := json.Marshal(doc)
	if err != nil {
		h.t.Fatal(err)
	}
	return out
}

func (h subagentHome) catchUp() {
	h.t.Helper()
	for range 3 {
		catchUpSubagents(h.st, h.now, consent.Capture().Fence())
	}
}

// History recorded and imported before the change takes in the subagents' logs after the update, once,
// and the sessions and speed figures it holds stay as they were.
func TestUpdateCountsSubagentsOfRecordedHistory(t *testing.T) {
	h := newSubagentHome(t)
	h.agent("live", "fixture-live", 1, h.now.Add(-3*time.Minute), 400)
	h.agent("live", "fixture-live", 2, h.now.Add(-time.Minute), 5000)
	h.append("session", reply("main-2", "fixture-main", h.now.Add(-3*time.Minute), 2000), h.now.Add(-3*time.Minute))
	h = h.beforeSubagents(func() {
		h.pass(h.now.Add(-2 * time.Minute))
		h.importHistory()
	})
	if owed := speed.OwedSources(h.st.Dir, consent.Capture()); len(owed) != 0 && owed[0] != "claude-code" {
		t.Fatalf("owed %v", owed)
	}
	before := h.surfaces()
	if got := before["usage total, 7 days"]; got != "3200 tokens" {
		t.Fatalf("fixture: %s before the update", got)
	}
	counts := []surfaceCounts{
		{"usage total, today", "2100 tokens", "7700 tokens"},
		{"usage total, 7 days", "3200 tokens", "8930 tokens"},
		{"account's usage by model, today", "fixture-main 2100", "fixture-live 5600, fixture-main 2100"},
		{"account's usage by model, 7 days", "fixture-main 3200", "fixture-done 130, fixture-live 5600, fixture-main 3200"},
		{"account's usage, today", "2100 tokens", "7700 tokens"},
		{"account's Today figure", "2100 tokens", "7700 tokens"},
		{"history, 7 days", "2 requests, 3000 output", "5 requests, 8430 output"},
		{"history by model, 7 days", "fixture-main 3000", "fixture-done 30, fixture-live 5400, fixture-main 3000"},
		{"history by day", "1000 + 2000 output", "1030 + 7400 output"},
		{"history by hour, summed", "2000 output", "7400 output"},
	}
	for _, same := range []string{"live sessions", "session list, today", "turns behind the speed figures"} {
		counts = append(counts, surfaceCounts{same, before[same], before[same]})
	}
	counts[len(counts)-3].want = "fixture-live, fixture-main" // the subagent works on
	h.pass(h.now)
	h.catchUp()
	h.importHistory()
	h.check("after the update", counts)
	h = h.restarted()
	h.pass(h.now)
	h.catchUp()
	h.importHistory()
	h.check("after a restart and a second import", counts)
}

// A session that ended between the start of recording and the update is read by neither the observer nor
// the import. Its subagents' logs are read once, in the background.
func TestCatchUpReadsSubagentsOfFinishedSessions(t *testing.T) {
	h := newSubagentHome(t)
	at := h.now.Add(-40 * time.Minute)
	h.append("quiet", route("anthropic")+reply("quiet-1", "fixture-main", at, 500), at)
	for i := range 70 { // more than one batch
		body := reply(fmt.Sprintf("helper-%d", i), "fixture-live", at.Add(-time.Minute), 10)
		h.append(filepath.Join("quiet", "subagents", fmt.Sprintf("agent-%d", i)), body, at)
	}
	h = h.beforeSubagents(func() { h.observe(at.Add(time.Minute)) })
	// A copied folder of another tool's is no log of this account.
	outside := t.TempDir()
	h.write(filepath.Join(outside, "agent-x.jsonl"), reply("outside", "fixture-live", at, 9000), at)
	if err := os.Symlink(outside, filepath.Join(h.claude, "projects", "p", "quiet", "subagents", "linked")); err != nil {
		t.Fatal(err)
	}
	h.catchUp()
	const want = 600 + 70*110
	if got := h.use(h.now); got.tokens != want || got.total != want || got.sessions != 1 {
		t.Fatalf("after the update: %+v, want %d tokens of one session", got, want)
	}
	h = h.restarted()
	h.catchUp()
	if got := h.use(h.now); got.tokens != want || got.total != want {
		t.Fatalf("after a restart: %+v, want %d tokens", got, want)
	}
}

// Without local history consent nothing of a subagent's log is read.
func TestSubagentLogsNeedConsent(t *testing.T) {
	h := newSubagentHome(t)
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	h.agent("live", "fixture-live", 1, h.now.Add(-time.Minute), 400)
	observeClaudeSpeed(h.st, h.now)
	h.catchUp()
	if _, err := os.Stat(filepath.Join(h.st.Dir, "observed", "accounting.json.gz")); !os.IsNotExist(err) {
		t.Fatalf("a ledger was written without consent: %v", err)
	}
}

// The snapshot's history per account counts them for the account of their session, without a speed.
func TestAccountHistoryCountsSubagents(t *testing.T) {
	h := newSubagentHome(t)
	h.live()
	source := map[string]bool{"claude-code": true}
	usage := sharedCockpit{cache: h.st.Dir}.admittedUsage(source, consent.Capture(), h.now)
	accounts := []quota.Account{{Source: "claude-code", Subscription: &quota.Binding{Ref: endpointRef, Status: "verified", ObservedAt: h.now}}}
	history := snapshot.BuildPerfHistory(usage.merged, accounts, source, h.now)
	if len(history.Subscriptions) != 1 || len(history.Subscriptions[0].Sources) != 1 {
		t.Fatalf("subscriptions %+v", history.Subscriptions)
	}
	if got := history.Subscriptions[0].Sources[0].Recent7d; got.ObservedRequests != 3 || got.OutputTokens != 7400 || got.EligibleRequests != 0 {
		t.Fatalf("account's 7 days: %+v, want 3 requests and 7400 output", got)
	}
}
