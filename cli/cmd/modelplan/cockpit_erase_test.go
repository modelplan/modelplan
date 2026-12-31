//go:build darwin || linux

// SPDX-License-Identifier: MIT
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/snapshot"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func TestRemoveSubscriptionKeepsLocalUsage(t *testing.T) {
	t.Run("Codex", testRemoveCodexSubscription)
	t.Run("ClaudeCode", testRemoveClaudeSubscription)
	for _, removed := range []string{"codex", "claude-code"} {
		t.Run("Desktop/"+removed, func(t *testing.T) { testRemovedSubscriptionLeavesTheViews(t, removed) })
	}
}

// #3621: two tools record usage in every ledger, then one is removed as the app removes it. The desktop snapshot
// and the Deck's history hold nothing of it, their totals are the other tool's parts alone, and reconnecting its
// history brings every record back.
func testRemovedSubscriptionLeavesTheViews(t *testing.T, removed string) {
	consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	tools := []struct {
		source, tool, history, ref string
		tokens                     int64
	}{
		{"codex", "codex", consent.ScopeCodexLocalHistory, "1111111111111111", 100},
		{"claude-code", "claude", consent.ScopeClaudeLocalHistory, "2222222222222222", 7000},
	}
	apply := subscriptionGrants(t, st.Dir)
	apply(consent.Grant{RequestID: "connect", Allow: []string{consent.ScopeCodexLocalHistory, consent.ScopeClaudeLocalHistory}})

	now := time.Now().UTC()
	day := func(back int) string { return now.Local().AddDate(0, 0, -back).Format(time.DateOnly) }
	epoch := &speed.GrantEpoch{StoreEpoch: consent.Capture().State().StoreEpoch}
	since := now.AddDate(0, 0, -10)
	ledger := speed.Ledger{SchemaVersion: 1}
	perf := speed.PerfLedger{SchemaVersion: 1, Since: since}
	long := speed.LongLedger{SchemaVersion: 1, Since: since}
	imported := speed.ImportLedger{SchemaVersion: 1}
	for _, x := range tools {
		model, project := "model-of-"+x.source, "project-of-"+x.source
		ledger.Rows = append(ledger.Rows, speed.Row{Source: x.source, Day: day(0), Model: model, Requests: 5, OutputTokens: x.tokens, GenMs: 1000})
		perf.Rows = append(perf.Rows, speed.PerfRow{GrantEpoch: epoch, Source: x.source, Day: day(0), Model: model,
			ObservedRequests: 1, ObservedOutputTokens: x.tokens})
		perf.Hourly = append(perf.Hourly, speed.Hourly{GrantEpoch: epoch, Source: x.source, Model: model,
			Hour: now.Local().Truncate(time.Hour).Format(time.RFC3339), ObservedRequests: 1, ObservedOutputTokens: x.tokens})
		perf.Live = append(perf.Live, speed.LiveRecord{GrantEpoch: epoch, Ref: x.ref, Source: x.source, Model: model,
			ProjectRef: project, StartedAt: now.Add(-time.Minute), LastAt: now.Add(-time.Second)})
		perf.Sessions = append(perf.Sessions, speed.PerfSession{GrantEpoch: epoch, Ref: x.ref, Key: x.ref, Source: x.source,
			ProjectRef: project, FirstAt: now.Add(-time.Minute), LastAt: now.Add(-time.Second),
			Days: []speed.SessionDay{{Day: day(0), Model: model, ObservedRequests: 1, ObservedOutputTokens: x.tokens}}})
		long.Rows = append(long.Rows, speed.Daily{Source: x.source, Day: day(0), Model: model, ObservedRequests: 1, ObservedOutputTokens: x.tokens})
		imported.Rows = append(imported.Rows, speed.PerfRow{GrantEpoch: epoch, Source: x.source, Day: day(3), Model: "imported-" + model,
			Origin: speed.OriginImport, ObservedRequests: 1, ObservedOutputTokens: x.tokens})
		imported.Projects = append(imported.Projects, speed.ImportProject{GrantEpoch: epoch, Source: x.source, Day: day(3),
			Name: "imported-" + project, ObservedOutputTokens: x.tokens, Turns: 1})
	}
	if err := os.MkdirAll(filepath.Join(st.Dir, "observed"), 0700); err != nil {
		t.Fatal(err)
	}
	for path, value := range map[string]any{speed.Path(st.Dir): ledger, speed.PerfPath(st.Dir): perf,
		speed.LongPath(st.Dir): long, speed.ImportPath(st.Dir): imported} {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}

	check := func(removedShown bool) {
		t.Helper()
		var output bytes.Buffer
		if code := desktopCmd(&output, st, common{offline: true}, true, false); code != 0 {
			t.Fatalf("desktop exit %d", code)
		}
		var desktop snapshot.Snapshot
		if err := json.Unmarshal(output.Bytes(), &desktop); err != nil {
			t.Fatal(err)
		}
		admission := consent.Capture()
		var scopes []string
		for _, x := range tools {
			if admission.State().AllowsScope(x.history, admission.Mode()) {
				scopes = append(scopes, x.history)
			}
		}
		fence := admission.Fence()
		var models []digest.Model // published, so the Deck's model ranking names them
		for _, x := range tools {
			models = append(models, digest.Model{ID: "model-of-" + x.source}, digest.Model{ID: "imported-model-of-" + x.source})
		}
		deck, err := (sharedCockpit{cache: st.Dir}).cockpitHistory(context.Background(), appserver.View{PublicModels: models},
			queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}, Scopes: scopes},
			map[string][]wire.CockpitAccount{})
		if err != nil {
			t.Fatal(err)
		}
		sections := map[string]any{
			"measured speed": desktop.Measured, "live sessions": desktop.LiveSessions, "today's totals": desktop.TodayTotals,
			"hourly": desktop.Hourly, "performance figures": desktop.PerfStats, "daily": desktop.Daily, "long daily": desktop.DailyLong,
			"session ranking": desktop.SessionRanking, "project ranking": desktop.ProjectRanking,
			"Deck daily": deck.Daily, "Deck hourly": deck.Hourly, "Deck models": deck.Models, "Deck tools": deck.Tools,
			"Deck projects": deck.Projects,
		}
		for name, section := range sections {
			data, err := json.Marshal(section)
			if err != nil {
				t.Fatal(err)
			}
			for _, x := range tools {
				// A project ranking names no source, so each tool is also known by its model, project and session.
				traced := false
				for _, mark := range []string{`"` + x.source + `"`, "model-of-" + x.source, "project-of-" + x.source, x.ref} {
					traced = traced || strings.Contains(string(data), mark)
				}
				if want := x.source != removed || removedShown; traced != want {
					t.Errorf("%s: %s shown = %v, want %v: %s", name, x.source, traced, want, data)
				}
			}
		}
		var want int64
		var projects int
		for _, x := range tools {
			if x.source != removed || removedShown {
				want, projects = want+x.tokens, projects+1
			}
		}
		for name, got := range map[string]int64{
			"session ranking": desktop.SessionRanking.Recent7d.TotalObservedOutputTokens,
			"project ranking": desktop.ProjectRanking.Recent7d.TotalObservedOutputTokens,
		} {
			if got != want {
				t.Errorf("%s: total %d, want %d, the tools it lists", name, got, want)
			}
		}
		if got := desktop.ProjectRanking.Recent7d.Projects; got != projects {
			t.Errorf("project ranking: %d projects, want %d", got, projects)
		}
		// The Deck counts the imported day too, once per tool it shows.
		var got int64
		for _, project := range deck.Projects.Recent7d {
			got += project.ObservedOutputTokens
		}
		for name, got := range map[string]int64{
			"Deck projects": got,
			"Deck models":   deck.Models.Recent7d.TotalObservedOutputTokens,
			"Deck tools":    deck.Tools.Recent7d.TotalObservedOutputTokens,
		} {
			if got != 2*want {
				t.Errorf("%s: total %d, want %d, live and imported of the tools it lists", name, got, 2*want)
			}
		}
	}

	check(true)
	var forget, stop []string
	for _, definition := range consent.Definitions() {
		for _, x := range tools {
			if x.source != removed || definition.Tool != x.tool {
				continue
			}
			if definition.ID == x.history {
				stop = append(stop, definition.ID)
			} else {
				forget = append(forget, definition.ID)
			}
		}
	}
	apply(consent.Grant{RequestID: "remove", Forget: forget, StopHistory: stop})
	check(false)
	apply(consent.Grant{RequestID: "reconnect", Allow: stop})
	check(true)
}

func subscriptionGrants(t *testing.T, cache string) func(consent.Grant) {
	t.Helper()
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	hooks := consent.GrantHooks{
		Admit: func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil },
		Cleanup: func(scope string, forget bool) error {
			return quota.EraseScope(quota.Paths{Cache: cache}, scope, forget)
		},
	}
	return func(g consent.Grant) {
		t.Helper()
		state := consent.Capture().State()
		g.ExpectStoreEpoch, g.ExpectGeneration = state.StoreEpoch, state.Generation
		g.ConsentTextVersion = consent.TextVersion
		if receipt, err := consent.ApplyGrant(consent.Path(), g, hooks); err != nil || !receipt.Committed || len(receipt.CleanupPending) != 0 {
			t.Fatalf("%s: %+v, %v", g.RequestID, receipt, err)
		}
	}
}

func testRemoveCodexSubscription(t *testing.T) {
	home := consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
	cache := filepath.Join(home, "modelplan-cache")
	dir := filepath.Join(home, ".codex", "sessions")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	apply := subscriptionGrants(t, cache)
	scopes := []string{consent.ScopeCodexRuntimeUsage, consent.ScopeCodexAccountUsageSavedLogin, consent.ScopeCodexLocalHistory}
	apply(consent.Grant{RequestID: "connect", Allow: scopes[:1]})
	apply(consent.Grant{RequestID: "login", Allow: scopes[1:2]})
	apply(consent.Grant{RequestID: "history", Allow: scopes[2:]})
	now := time.Now().UTC()
	writeTurn := func(name string, at time.Time, tokens int) string {
		t.Helper()
		path := filepath.Join(dir, "rollout-"+name+".jsonl")
		event := func(seconds int, kind, payload string) string {
			return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, at.Add(time.Duration(seconds)*time.Second).Format(time.RFC3339Nano), kind, payload)
		}
		lines := []string{
			event(0, "event_msg", `{"type":"task_started"}`),
			event(0, "turn_context", `{"model":"synthetic","effort":"high"}`),
			event(2, "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"last_token_usage":{"output_tokens":%d}}}`, tokens)),
			event(3, "event_msg", `{"type":"task_complete","duration_ms":3000}`),
		}
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	importUsage := func(until time.Time) {
		t.Helper()
		opts := speed.ImportOptions{Now: until, Days: 7, Codex: &speed.ImportRoot{Dir: filepath.Dir(dir)}, NoProjectNames: true}
		if _, err := speed.Import(context.Background(), cache, opts); err != nil {
			t.Fatal(err)
		}
	}
	checkUsage := func(requests, tokens int64) {
		t.Helper()
		ledger, ok := speed.LoadImported(cache)
		if !ok {
			t.Fatal("unreadable imported history")
		}
		var count, output int64
		for _, row := range (speed.PerfView{}).ImportedRows(ledger, consent.Capture()) {
			count += int64(row.ObservedRequests)
			output += row.ObservedOutputTokens
		}
		if count != requests || output != tokens {
			t.Fatalf("usage %d requests, %d tokens, want %d and %d", count, output, requests, tokens)
		}
	}
	old := writeTurn("old", now.Add(-48*time.Hour), 37)
	importUsage(now.Add(-24 * time.Hour))
	checkUsage(1, 37)
	if err := os.Remove(old); err != nil {
		t.Fatal(err)
	}
	quotaPath := filepath.Join(cache, "observed", "codex-account.json")
	if err := os.WriteFile(quotaPath, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(speed.ImportPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	apply(consent.Grant{RequestID: "remove", Forget: scopes[:2], StopHistory: scopes[2:]})
	if _, err := os.Stat(quotaPath); !os.IsNotExist(err) {
		t.Fatalf("quota survived removal: %v", err)
	}
	for _, id := range scopes {
		if consent.Capture().State().AllowsScope(id, consent.Automatic) {
			t.Fatalf("still admitted: %s", id)
		}
	}
	writeTurn("new", now.Add(-time.Hour), 53)
	importUsage(now)
	checkUsage(0, 0)
	if after, err := os.ReadFile(speed.ImportPath(cache)); err != nil || !bytes.Equal(before, after) {
		t.Fatalf("removal changed local usage: %v", err)
	}
	apply(consent.Grant{RequestID: "reconnect", Allow: scopes[2:]})
	checkUsage(1, 37)
	importUsage(now)
	importUsage(now)
	checkUsage(2, 90)
}

func testRemoveClaudeSubscription(t *testing.T) {
	cache := filepath.Join(consentFixtureHome(t), "modelplan-cache")
	apply := subscriptionGrants(t, cache)
	history := consent.ScopeClaudeLocalHistory
	login := consent.ScopeClaudeAccountUsageSavedLogin
	apply(consent.Grant{RequestID: "connect", Allow: []string{login, history}})
	now := time.Now().UTC()
	var input quota.StatuslineInput
	if err := json.Unmarshal([]byte(`{"session_id":"synthetic","rate_limits":{"five_hour":{"used_percentage":30}}}`), &input); err != nil {
		t.Fatal(err)
	}
	if err := quota.RecordClaudeCode(cache, input, now); err != nil {
		t.Fatal(err)
	}
	observed := filepath.Join(cache, "observed")
	write := func(name string, data []byte) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(observed, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	read := func(name string) []byte {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(observed, name))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	for _, name := range []string{"native.json", "codexbar.json"} {
		write(name, []byte(`{"schemaVersion":1,"providers":[{"provider":"claude"},{"provider":"codex"}]}`))
	}
	for _, name := range []string{"cycles.json", "pace.json"} {
		write(name, []byte(`{"schemaVersion":1,"cycles":[{"source":"claude-code"},{"source":"native:claude"},{"source":"codexbar:claude"},{"source":"codex"}]}`))
	}
	epoch := &speed.GrantEpoch{StoreEpoch: consent.Capture().State().StoreEpoch}
	row := speed.PerfRow{Source: "claude-code", Day: now.Local().Format("2006-01-02"), Model: "synthetic",
		Origin: speed.OriginImport, GrantEpoch: epoch, ObservedRequests: 1, ObservedOutputTokens: 37}
	usage, err := json.Marshal(speed.ImportLedger{SchemaVersion: 1, Rows: []speed.PerfRow{row}})
	if err != nil {
		t.Fatal(err)
	}
	write("imported.json", usage)
	write("perf.json", []byte(`{"schemaVersion":1,"rows":[{"source":"claude-code"}],"files":{"synthetic":{"offset":42}}}`))
	if err := speed.MarkCleared(cache, "claude", now.Add(-48*time.Hour)); err != nil {
		t.Fatal(err)
	}
	before := map[string][]byte{}
	for _, name := range []string{"imported.json", "perf.json", "cleared.json"} {
		before[name] = read(name)
	}
	checkQuota := func() {
		t.Helper()
		if _, err := os.Stat(filepath.Join(observed, "claude-code.json")); !os.IsNotExist(err) {
			t.Errorf("status-line quota survived: %v", err)
		}
		for _, name := range []string{"native.json", "codexbar.json", "cycles.json", "pace.json"} {
			data := read(name)
			if bytes.Contains(data, []byte("claude")) || !bytes.Contains(data, []byte(`"codex"`)) {
				t.Errorf("unexpected quota records in %s: %s", name, data)
			}
		}
	}
	apply(consent.Grant{RequestID: "remove", Forget: []string{login}, StopHistory: []string{history}})
	checkQuota()
	for name, data := range before {
		if !bytes.Equal(read(name), data) {
			t.Errorf("removal changed %s", name)
		}
	}
	apply(consent.Grant{RequestID: "reconnect", Allow: []string{history}})
	checkQuota()
	ledger, ok := speed.LoadImported(cache)
	rows := (speed.PerfView{}).ImportedRows(ledger, consent.Capture())
	if !ok || len(rows) != 1 || rows[0].ObservedOutputTokens != 37 {
		t.Fatalf("unexpected restored usage: %+v", rows)
	}
}

func TestHistoryRevokeAndForgetEraseAllLedgersAndDesktop(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "revoke-with-retry", true: "forget"}[forget], func(t *testing.T) {
			consentFixtureHome(t)
			t.Setenv("MODELPLAN_HISTORY", "")
			t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
			t.Setenv("MODELPLAN_CODEXBAR", "off")
			st, err := store.Locate()
			if err != nil {
				t.Fatal(err)
			}
			state, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil }, Cleanup: func(scope string, forget bool) error {
				return quota.EraseScope(quota.Paths{Cache: st.Dir}, scope, forget)
			}}
			_, err = consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "allow", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCodexLocalHistory, consent.ScopeClaudeLocalHistory}}, hooks)
			if err != nil {
				t.Fatal(err)
			}
			now := time.Now().UTC()
			day := now.Local().Format("2006-01-02")
			ledger := speed.Ledger{SchemaVersion: 1, Rows: []speed.Row{{Source: "codex", Day: day, Model: "synthetic", Requests: 5, OutputTokens: 100, GenMs: 1000}, {Source: "claude-code", Day: day, Model: "synthetic", Requests: 5, OutputTokens: 100, GenMs: 1000}}}
			perf := speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-time.Hour), Rows: []speed.PerfRow{{Source: "codex", Day: day, Model: "synthetic", ObservedRequests: 1, ObservedOutputTokens: 50}, {Source: "claude-code", Day: day, Model: "synthetic", ObservedRequests: 1, ObservedOutputTokens: 50}}, Live: []speed.LiveRecord{{Ref: "1111111111111111", Source: "codex", Model: "synthetic", LastAt: now.Add(-time.Second)}, {Ref: "2222222222222222", Source: "claude-code", Model: "synthetic", LastAt: now.Add(-time.Second)}}}
			long := speed.LongLedger{SchemaVersion: 1, Since: now.Add(-time.Hour), Rows: []speed.Daily{{Source: "codex", Day: day, Model: "synthetic", ObservedOutputTokens: 50, ObservedRequests: 1}, {Source: "claude-code", Day: day, Model: "synthetic", ObservedOutputTokens: 50, ObservedRequests: 1}}}
			if err := os.MkdirAll(filepath.Join(st.Dir, "observed"), 0700); err != nil {
				t.Fatal(err)
			}
			for path, value := range map[string]any{speed.Path(st.Dir): ledger, speed.PerfPath(st.Dir): perf, speed.LongPath(st.Dir): long} {
				b, err := json.Marshal(value)
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, b, 0600); err != nil {
					t.Fatal(err)
				}
			}
			desktop := func() snapshot.Snapshot {
				var output bytes.Buffer
				if code := desktopCmd(&output, st, common{offline: true}, true, false); code != 0 {
					t.Fatalf("desktop exit %d", code)
				}
				var result snapshot.Snapshot
				if err := json.Unmarshal(output.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				return result
			}
			check := func(result snapshot.Snapshot, codex bool) {
				b, err := json.Marshal([]any{result.Measured, result.LiveSessions, result.TodayTotals, result.Hourly, result.PerfStats, result.Daily, result.DailyLong, result.SessionRanking, result.ProjectRanking})
				if err != nil {
					t.Fatal(err)
				}
				if strings.Contains(string(b), `"source":"codex"`) != codex || !strings.Contains(string(b), `"source":"claude-code"`) {
					t.Fatalf("unexpected desktop sources: %s", b)
				}
			}
			check(desktop(), true)
			lock := filepath.Join(st.Dir, "observed", "perf.flock")
			var held *os.File
			if !forget {
				held = holdTestLedgerLock(t, lock)
				defer held.Close()
			}
			state = consent.Capture().State()
			grant := consent.Grant{RequestID: "remove", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation}
			if forget {
				grant.Forget = []string{consent.ScopeCodexLocalHistory}
			} else {
				grant.Deny = []string{consent.ScopeCodexLocalHistory}
			}
			receipt, err := consent.ApplyGrant(consent.Path(), grant, hooks)
			if err != nil && !receipt.Committed {
				t.Fatal(err)
			}
			if !forget && len(receipt.CleanupPending) == 0 {
				t.Fatal("busy cleanup was not retained")
			}
			check(desktop(), false)
			if !forget {
				if err := syscall.Flock(int(held.Fd()), syscall.LOCK_UN); err != nil {
					t.Fatal(err)
				}
				if err := held.Close(); err != nil {
					t.Fatal(err)
				}
				if err := consent.RetryCleanup(consent.Path(), func(scope string, forget bool, _ consent.EraseGuard) error { return hooks.Cleanup(scope, forget) }); err != nil {
					t.Fatal(err)
				}
			}
			for _, path := range []string{speed.Path(st.Dir), speed.PerfPath(st.Dir), speed.LongPath(st.Dir)} {
				b, err := os.ReadFile(path)
				if err != nil || strings.Contains(string(b), `"source":"codex"`) || !strings.Contains(string(b), `"source":"claude-code"`) {
					t.Fatalf("ledger cleanup %s: %s, %v", path, b, err)
				}
			}
			state = consent.Capture().State()
			_, err = consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "regrant", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCodexLocalHistory}}, hooks)
			if err != nil {
				t.Fatal(err)
			}
			check(desktop(), false)
		})
	}
}

// holdTestLedgerLock holds a real advisory lock on the persistent inode.
func holdTestLedgerLock(t *testing.T, path string) *os.File {
	t.Helper()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		t.Fatal(err)
	}
	return f
}

func TestHistoryCleanupNeverStealsSlowWriterLocks(t *testing.T) {
	for _, name := range []string{"speed.flock", "perf.flock"} {
		for _, forget := range []bool{false, true} {
			t.Run(name+map[bool]string{false: "-revoke", true: "-forget"}[forget], func(t *testing.T) {
				consentFixtureHome(t)
				st, err := store.Locate()
				if err != nil {
					t.Fatal(err)
				}
				state, err := consent.EnsureStore(consent.Path())
				if err != nil {
					t.Fatal(err)
				}
				hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil }, Cleanup: func(scope string, forget bool) error {
					return quota.EraseScope(quota.Paths{Cache: st.Dir}, scope, forget)
				}}
				_, err = consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "allow", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCodexLocalHistory}}, hooks)
				if err != nil {
					t.Fatal(err)
				}
				dir := filepath.Join(st.Dir, "observed")
				if err := os.MkdirAll(dir, 0700); err != nil {
					t.Fatal(err)
				}
				for _, file := range []string{"speed.json", "perf.json", "daily-long.json"} {
					b := []byte(`{"schemaVersion":1,"rows":[{"source":"codex"},{"source":"claude-code"}]}`)
					if file == "perf.json" {
						b = []byte(`{"schemaVersion":1,"rows":[{"source":"codex"},{"source":"claude-code"}],"live":[{"source":"codex"},{"source":"claude-code"}]}`)
					}
					if err := os.WriteFile(filepath.Join(dir, file), b, 0600); err != nil {
						t.Fatal(err)
					}
				}
				path := filepath.Join(dir, name)
				held := holdTestLedgerLock(t, path)
				defer held.Close()
				inode, err := os.Stat(path)
				if err != nil {
					t.Fatal(err)
				}
				old := time.Now().Add(-time.Hour)
				if err := os.Chtimes(path, old, old); err != nil {
					t.Fatal(err)
				}
				state = consent.Capture().State()
				request := consent.Grant{RequestID: "remove", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation}
				if forget {
					request.Forget = []string{consent.ScopeCodexLocalHistory}
				} else {
					request.Deny = []string{consent.ScopeCodexLocalHistory}
				}
				receipt, err := consent.ApplyGrant(consent.Path(), request, hooks)
				if err != nil && !receipt.Committed {
					t.Fatal(err)
				}
				if len(receipt.CleanupPending) != 1 {
					t.Fatalf("slow live lock stolen: %#v", receipt)
				}
				if err := consent.RetryCleanup(consent.Path(), func(scope string, forget bool, _ consent.EraseGuard) error { return hooks.Cleanup(scope, forget) }); err != nil {
					t.Fatal(err)
				}
				if !consent.Capture().CleanupPending(consent.ScopeCodexLocalHistory) {
					t.Fatal("live lock did not preserve pending cleanup")
				}
				after, err := os.Stat(path)
				if err != nil || !os.SameFile(inode, after) {
					t.Fatal("live lock inode replaced", err)
				}
				// Simulate the writer completing its delayed read-modify-write while
				// still holding the lock. Cleanup must run only after this write.
				target := "speed.json"
				if name == "perf.flock" {
					target = "perf.json"
				}
				if err := os.WriteFile(filepath.Join(dir, target), []byte(`{"rows":[{"source":"codex"},{"source":"claude-code"}]}`), 0600); err != nil {
					t.Fatal(err)
				}
				if err := syscall.Flock(int(held.Fd()), syscall.LOCK_UN); err != nil {
					t.Fatal(err)
				}
				if err := held.Close(); err != nil {
					t.Fatal(err)
				}
				if err := consent.RetryCleanup(consent.Path(), func(scope string, forget bool, _ consent.EraseGuard) error { return hooks.Cleanup(scope, forget) }); err != nil {
					t.Fatal(err)
				}
				if consent.Capture().CleanupPending(consent.ScopeCodexLocalHistory) {
					t.Fatal("released lock left cleanup pending")
				}
				after, err = os.Stat(path)
				if err != nil || !os.SameFile(inode, after) {
					t.Fatal("cleanup removed persistent lock", err)
				}
				for _, file := range []string{"speed.json", "perf.json", "daily-long.json"} {
					b, err := os.ReadFile(filepath.Join(dir, file))
					if err != nil || strings.Contains(string(b), `"source":"codex"`) || !strings.Contains(string(b), `"source":"claude-code"`) {
						t.Fatalf("bad cleanup for %s: %s, %v", file, b, err)
					}
				}
			})
		}
	}
}

func TestHistoryLedgerLockChildProcess(t *testing.T) {
	path := os.Getenv("MODELPLAN_TEST_LEDGER_LOCK_CHILD")
	if path == "" {
		return
	}
	f := holdTestLedgerLock(t, path)
	defer f.Close()
	fmt.Println("locked")
	time.Sleep(time.Hour)
}

func TestKilledWriterReleasesLedgerLockForCleanup(t *testing.T) {
	for _, name := range []string{"speed.flock", "perf.flock"} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			cache := t.TempDir()
			dir := filepath.Join(cache, "observed")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			for _, file := range []string{"speed.json", "perf.json", "daily-long.json"} {
				if err := os.WriteFile(filepath.Join(dir, file), []byte(`{"rows":[{"source":"codex"},{"source":"claude-code"}]}`), 0600); err != nil {
					t.Fatal(err)
				}
			}
			exe, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			path := filepath.Join(dir, name)
			cmd := exec.CommandContext(ctx, exe, "-test.run=^TestHistoryLedgerLockChildProcess$")
			cmd.Env = append(os.Environ(), "MODELPLAN_TEST_LEDGER_LOCK_CHILD="+path)
			out, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if cmd.ProcessState == nil {
					_ = cmd.Process.Kill()
					_ = cmd.Wait()
				}
			}()
			scanner := bufio.NewScanner(out)
			if !scanner.Scan() || scanner.Text() != "locked" {
				t.Fatal("child did not acquire ledger lock")
			}
			inode, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := quota.EraseScope(quota.Paths{Cache: cache}, consent.ScopeCodexLocalHistory, false); err == nil {
				t.Fatal("live child lock was ignored")
			}
			if err := cmd.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			_ = cmd.Wait()
			if err := quota.EraseScope(quota.Paths{Cache: cache}, consent.ScopeCodexLocalHistory, false); err != nil {
				t.Fatal("dead child left cleanup locked", err)
			}
			after, err := os.Stat(path)
			if err != nil || !os.SameFile(inode, after) {
				t.Fatal("lock inode changed", err)
			}
			for _, file := range []string{"speed.json", "perf.json", "daily-long.json"} {
				b, err := os.ReadFile(filepath.Join(dir, file))
				if err != nil || strings.Contains(string(b), `"source":"codex"`) || !strings.Contains(string(b), `"source":"claude-code"`) {
					t.Fatalf("bad cleanup %s: %s, %v", file, b, err)
				}
			}
		})
	}
}

func TestReview1905DisconnectCannotEraseAfterConsentReset(t *testing.T) {
	consentFixtureHome(t)
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(st.Dir, "observed")
	if err := os.MkdirAll(cache, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(cache, "copilot-v1.json")
	capture := []byte("{\"pools\":[],\"goodGeneration\":1}\n")
	old := changeDisconnectConsent
	t.Cleanup(func() { changeDisconnectConsent = old })
	changeDisconnectConsent = func(file string, change func(*consent.State) error) error {
		if err := old(file, change); err != nil {
			return err
		}
		if _, err := consent.Reset(file); err != nil {
			return err
		}
		if err := consent.Change(file, func(s *consent.State) error {
			return consent.Set(s, "copilot", true, "native:copilot", "native", time.Now())
		}); err != nil {
			return err
		}
		return os.WriteFile(path, capture, 0600)
	}
	code, _, stderr := consentRun([]string{"disconnect", "copilot"}, "")
	got, err := os.ReadFile(path)
	if code == 0 || !bytes.Equal(got, capture) || err != nil {
		t.Fatalf("stale disconnect returned %d (%s) and left %q, %v", code, stderr, got, err)
	}
}
