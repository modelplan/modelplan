// SPDX-License-Identifier: MIT
// Ported from ccusage (github.com/ccusage/ccusage, MIT, Copyright (c) 2025
// ryoppippi; LICENSES/ccusage-MIT.txt) at
// 58866ba681343634ab6e5add61f18f3b70aa98f7: rust/adapters/qwen/src/parser.rs
// (read_chat_file, parse_line, entry_id, the first-wins dedupe in
// load_entries) and rust/adapters/qwen/src/paths.rs (session fallback).
// Accounting, timestamps and replay identity follow parse_line and entry_id
// in the same parser at ccusage@63eef166ff5f89757a9bd64f882a4384bc359c4f.

package tokenacct

import (
	"bytes"
	"encoding/json"
	"time"
)

const QwenReference = "ccusage@63eef166ff5f89757a9bd64f882a4384bc359c4f"

type qwenLine struct {
	Type      json.RawMessage `json:"type"`
	Usage     *qwenUsage      `json:"usageMetadata"`
	Timestamp json.RawMessage `json:"timestamp"`
	Session   json.RawMessage `json:"sessionId"`
	Model     json.RawMessage `json:"model"`
}

type qwenUsage struct {
	Prompt     json.RawMessage `json:"promptTokenCount"`
	Candidates json.RawMessage `json:"candidatesTokenCount"`
	Thoughts   json.RawMessage `json:"thoughtsTokenCount"`
	Cached     json.RawMessage `json:"cachedContentTokenCount"`
	Total      json.RawMessage `json:"totalTokenCount"`
}

// QwenEntry retains the reported total and whether output was absent for replay matching.
type QwenEntry struct {
	Entry
	key           qwenKey
	reportedTotal int64
	missingOutput bool
}

type qwenAnswer struct {
	session, timestamp, model string
	input, cacheRead          int64
}

type qwenKey struct {
	qwenAnswer
	output, extra int64
}

func (u *qwenUsage) buckets() Buckets {
	prompt, total := u64(u.Prompt), u64(u.Total)
	cached := min(prompt, u64(u.Cached))
	b := Buckets{Input: prompt - cached, CacheRead: cached}
	// An explicit zero (or invalid candidate field) differs from an absent one.
	if u.Candidates != nil {
		b.Output = u64(u.Candidates)
		if total > prompt {
			b.Output = min(b.Output, total-prompt)
		}
	} else if isCount(u.Prompt) {
		b.Output = max(0, total-prompt)
	}
	// Thoughts can already be inside the candidates. Only the remainder
	// establishes separate reasoning, except for standalone thoughts.
	remaining := max(0, total-b.Sum())
	thoughts := u64(u.Thoughts)
	if u.Candidates == nil && total == 0 {
		b.Reasoning = thoughts
	} else {
		b.Reasoning = min(thoughts, remaining)
		b.Unclassified = remaining - b.Reasoning
	}
	return b
}

// Qwen reads one Qwen Code chats/*.jsonl file the way ccusage does. Only
// assistant records with usageMetadata count. Input excludes cached prompt tokens;
// cachedContentTokenCount is cache read. A valid source timestamp is required.
// The project directory name and file stem name the session when a record
// has no sessionId.
func Qwen(b []byte, project, stem string, _ time.Time) []QwenEntry {
	out := []QwenEntry{}
	for _, line := range lines(b) {
		if !bytes.Contains(line, []byte(`"usageMetadata"`)) {
			continue
		}
		var r qwenLine
		if json.Unmarshal(line, &r) != nil || r.Usage == nil || nonEmpty(r.Type) != "assistant" {
			continue
		}
		u := r.Usage
		usage := u.buckets()
		if usage.Zero() {
			continue
		}
		stamp := nonEmpty(r.Timestamp)
		at, ok := parseTS(stamp)
		if !ok {
			continue
		}
		session := nonEmpty(r.Session)
		if session == "" {
			if project == "" {
				project = "unknown"
			}
			session = project + "-" + stem
		}
		model := nonEmpty(r.Model)
		if model == "" {
			model = "unknown"
		}
		answer := qwenAnswer{session, stamp, model, usage.Input, usage.CacheRead}
		key := qwenKey{answer, usage.Output, usage.Reasoning + usage.Unclassified}
		total := u64(u.Total)
		// A partial record can match a complete copy without treating its
		// unexplained total as output in the report.
		if u.Candidates == nil && total > 0 && key.output == 0 {
			key.output, key.extra = key.extra, 0
		}
		out = append(out, QwenEntry{entry(at, usage), key, total, u.Candidates == nil})
	}
	return out
}

// DedupeQwen keeps the first record of each identity across files.
func DedupeQwen(files ...[]QwenEntry) []Entry {
	type replay struct {
		qwenAnswer
		total int64
	}
	seen := map[qwenKey]bool{}
	partialByTotal := map[replay]bool{}
	out := []Entry{}
	for _, file := range files {
		for _, e := range file {
			if seen[e.key] {
				continue
			}
			seen[e.key] = true
			// A missing candidate count makes the output/reasoning split
			// ambiguous. Compare the reported total only for such copies.
			if e.reportedTotal > 0 {
				id := replay{e.key.qwenAnswer, e.reportedTotal}
				partial, found := partialByTotal[id]
				partialByTotal[id] = e.missingOutput
				if found && (partial || e.missingOutput) {
					continue
				}
			}
			out = append(out, e.Entry)
		}
	}
	return out
}
