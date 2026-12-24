// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestWeeklyReaderFixture(t *testing.T) {
	if os.Getenv("WEEKLY_READER_FILES") == "" {
		t.Skip("weekly fixture checkout required")
	}
	var files []string
	if err := json.Unmarshal([]byte(os.Getenv("WEEKLY_READER_FILES")), &files); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("WEEKLY_READER_PROVIDER") == antigravityTool {
		weeklyAntigravity(t, files[0])
		return
	}
	provider := os.Getenv("WEEKLY_READER_PROVIDER")
	if provider != "copilot" {
		weeklyHistoryDecoder(t, provider, files)
		return
	}
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	models := map[string]bool{}
	tokens := map[string]int64{}
	sessions := 0
	for _, path := range files {
		// Each fixture is a complete isolated session. Keep the emitter's relative layout.
		dir := filepath.Join(root, filepath.Base(filepath.Dir(path)))
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "events.jsonl"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Date(2026, 2, 15, 0, 0, 0, 0, time.UTC)
	result := RefreshHistory(context.Background(), "copilot", root, cache, a, now)
	state := historyReadState(cache, "copilot", a)
	found := map[string]bool{}
	for _, entry := range reconcileCopilot(state.Entries) {
		if entry.Copilot != nil && entry.Copilot.Session != "" {
			found[entry.Copilot.Session] = true
		}
	}
	sessions = len(found)
	for _, row := range result.Rows {
		if row.Model != "" {
			models[row.Model] = true
		}
		for key, value := range map[string]*int64{"input": row.Input, "output": row.Output, "cacheRead": row.CacheRead, "cacheWrite": row.CacheWrite, "total": row.Total} {
			if value != nil {
				tokens[key] += *value
			}
		}
	}
	// ccusage reports uncached input separately from the cache buckets.
	tokens["input"] -= tokens["cacheRead"] + tokens["cacheWrite"]
	ids := []string{}
	for id := range models {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out, err := json.Marshal(map[string]any{"sessions": sessions, "models": ids, "tokens": tokens})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("WEEKLY_READER_OUTPUT"), out, 0600); err != nil {
		t.Fatal(err)
	}
}

// ccusage constructs the SQLite fixture in its Rust test source. Extract its
// literal numeric fields, then use the same database fixture builder as the
// Antigravity publication-backed model regression. No upstream code executes.
func weeklyAntigravity(t *testing.T, source string) {
	t.Helper()
	data, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	_, test, ok := strings.Cut(string(data), "fn decodes_model_id_without_counting_it_as_input_tokens() {")
	if !ok {
		t.Fatal("upstream Antigravity fixture changed")
	}
	test, _, _ = strings.Cut(test, "#[test]")
	field := func(pattern string) uint64 {
		match := regexp.MustCompile(pattern).FindStringSubmatch(test)
		if len(match) != 2 {
			t.Fatal("upstream Antigravity fixture field changed")
		}
		value, err := strconv.ParseUint(strings.ReplaceAll(match[1], "_", ""), 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	usage := agFix{modelID: field(`model_id: Some\(([0-9_]+)\)`), input: field(`input_tokens: ([0-9_]+)`), totalOut: field(`total_output_tokens: ([0-9_]+)`), visibleOut: field(`visible_output_tokens: ([0-9_]+)`), response: "fixture-response"}
	timestamp := field(`Some\(\(([0-9_]+), 0\)\)`)
	a := agAccess(t)
	path := filepath.Join(t.TempDir(), "session.db")
	agSingleUsageFixture(t, path, "", usage, timestamp)
	result := ReadAntigravityUsage(context.Background(), []string{path}, a, time.Unix(int64(timestamp)+3600, 0))
	models := []string{}
	tokens := map[string]int64{}
	for _, row := range result.Rows {
		models = append(models, row.Model)
		tokens["input"] += n64(row.Input)
		tokens["output"] += n64(row.Output)
	}
	sort.Strings(models)
	out, err := json.Marshal(map[string]any{"sessions": len(result.Sessions), "models": models, "tokens": tokens})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("WEEKLY_READER_OUTPUT"), out, 0600); err != nil {
		t.Fatal(err)
	}
}

func weeklyHistoryDecoder(t *testing.T, tool string, files []string) {
	t.Helper()
	models := map[string]bool{}
	tokens := map[string]int64{}
	sessions := 0
	for _, path := range files {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var rows []historyDatum
		if filepath.Ext(path) == ".jsonl" {
			rows = weeklyHistoryJSONL(t, tool, filepath.Base(path), string(data))
		} else {
			rows, err = decodeHistory(tool, data, false, &historyDecodeState{})
			if err != nil {
				t.Fatal(err)
			}
		}
		if len(rows) > 0 {
			sessions++
		}
		for _, row := range rows {
			if row.Model != "" {
				models[row.Model] = true
			}
			for key, value := range map[string]*int64{"input": row.Counts.Input, "output": row.Counts.Output, "cacheRead": row.Counts.CacheRead, "cacheWrite": row.Counts.CacheWrite, "total": row.Counts.Total} {
				if value != nil {
					tokens[key] += *value
				}
			}
			if (tool == "gemini" || tool == "qwen") && row.Counts.Reasoning != nil {
				tokens["output"] += *row.Counts.Reasoning
			}
		}
	}
	ids := []string{}
	for id := range models {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out, err := json.Marshal(map[string]any{"sessions": sessions, "models": ids, "tokens": tokens})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("WEEKLY_READER_OUTPUT"), out, 0600); err != nil {
		t.Fatal(err)
	}
}

func weeklyHistoryJSONL(t *testing.T, tool, name, data string) []historyDatum {
	t.Helper()
	var rel string
	state := historyDecodeState{}
	switch tool {
	case "qwen":
		rel = filepath.Join("fixture", "chats", name)
	case "kimi":
		rel = "fixture/session/agents/agent/wire.jsonl"
		state.Protocol = "kimi-code"
	case "cursor":
		rel = "usage.jsonl"
	default:
		t.Fatalf("no weekly JSONL fixture layout for %s", tool)
	}

	// Anchor the history window to the fixture's records so old fixtures
	// still exercise the reducer. Only the production refresh supplies totals.
	var now time.Time
	decoded := 0
	for _, line := range strings.Split(data, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		rows, err := decodeHistory(tool, []byte(line), true, &state)
		if err != nil {
			t.Fatal(err)
		}
		decoded += len(rows)
		for _, row := range rows {
			if row.At.After(now) {
				now = row.At
			}
		}
	}
	if now.IsZero() {
		now = testNow
	}
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	// A production JSONL scan consumes only complete, newline-terminated lines.
	fixtureFile(t, filepath.Join(root, rel), strings.TrimRight(data, "\n")+"\n")
	RefreshHistory(context.Background(), tool, root, cache, a, now)
	entries := historyReadState(cache, tool, a).Entries
	// A record the production decoder rejects, such as a Qwen record with
	// neither a uuid nor a time, is an observed zero and is still compared. Rows that
	// decode but never reach the store mean there is nothing to compare.
	if decoded > 0 && len(entries) == 0 {
		t.Fatalf("%s fixture decoded %d rows but the history reducer stored none", tool, decoded)
	}
	if tool == "kimi" {
		entries = kimiUnpairedEntries(entries, now.AddDate(0, 0, -35), now)
	}
	rows := make([]historyDatum, 0, len(entries))
	for _, entry := range entries {
		rows = append(rows, historyDatum{Model: entry.Model, Counts: entry.HistoryCounts})
	}
	return rows
}

func TestWeeklyHistoryFixtureReplacesQwenMessage(t *testing.T) {
	fixture := filepath.Join(t.TempDir(), "session.jsonl")
	fixtureFile(t, fixture, qwenHistoryLine("same", 10)+qwenHistoryLine("same", 25))
	output := filepath.Join(t.TempDir(), "output.json")
	t.Setenv("WEEKLY_READER_OUTPUT", output)
	weeklyHistoryDecoder(t, "qwen", []string{fixture})
	got, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"models":["qwen-test"],"sessions":1,"tokens":{"input":25,"output":0}}`
	if string(got) != want {
		t.Fatalf("weekly summary = %s, want %s", got, want)
	}
}

func TestWeeklyHistoryFixtureReportsUnidentifiedQwenRecord(t *testing.T) {
	fixture := filepath.Join(t.TempDir(), "session.jsonl")
	fixtureFile(t, fixture, qwenUnkeyedLine("", "10"))
	output := filepath.Join(t.TempDir(), "output.json")
	t.Setenv("WEEKLY_READER_OUTPUT", output)
	weeklyHistoryDecoder(t, "qwen", []string{fixture})
	got, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"models":[],"sessions":0,"tokens":{}}`
	if string(got) != want {
		t.Fatalf("weekly summary = %s, want %s", got, want)
	}
}
