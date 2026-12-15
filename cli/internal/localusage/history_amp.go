// SPDX-License-Identifier: MIT
package localusage

import (
	"encoding/json"
	"fmt"
	"strconv"
	"time"
)

// Amp's event ledger and the message counters can describe the same calls.
// Follow ccusage 146aca30/941de4c1: use the ledger when it records usage,
// and keep a recorded total independent of the recorded output count.
func decodeAmpHistory(b []byte) ([]historyDatum, error) {
	var thread struct {
		Ledger   json.RawMessage `json:"usageLedger"`
		Messages []struct {
			Role  string          `json:"role"`
			Model string          `json:"model"`
			At    string          `json:"timestamp"`
			ID    json.RawMessage `json:"messageId"`
			Usage *struct {
				Model      string `json:"model"`
				At         string `json:"timestamp"`
				Input      *int64 `json:"inputTokens"`
				Output     *int64 `json:"outputTokens"`
				CacheRead  *int64 `json:"cacheReadInputTokens"`
				CacheWrite *int64 `json:"cacheCreationInputTokens"`
				Total      *int64 `json:"totalTokens"`
			} `json:"usage"`
		} `json:"messages"`
	}
	if json.Unmarshal(b, &thread) != nil || len(thread.Messages) > 50000 {
		return nil, fmt.Errorf("unsupported history")
	}
	cache := map[int64]HistoryCounts{}
	var messages []historyDatum
	for _, m := range thread.Messages {
		if m.Role != "assistant" || m.Usage == nil || len(m.ID) == 0 {
			continue
		}
		u := m.Usage
		c := HistoryCounts{Input: u.Input, Output: u.Output, CacheRead: u.CacheRead, CacheWrite: u.CacheWrite, Total: u.Total}.valid()
		if id, err := strconv.ParseInt(string(m.ID), 10, 64); err == nil {
			cache[id] = c
		}
		at, err := time.Parse(time.RFC3339Nano, u.At)
		if err != nil {
			at, _ = time.Parse(time.RFC3339Nano, m.At)
		}
		model := u.Model
		if model == "" {
			model = m.Model
		}
		if c.known() {
			messages = append(messages, historyDatum{ID: string(m.ID), Model: historyModel(model), At: at, Counts: c})
		}
	}
	var ledger struct {
		Events []struct {
			ID      string `json:"id"`
			At      string `json:"timestamp"`
			Model   string `json:"model"`
			Message *int64 `json:"toMessageId"`
			Tokens  *struct {
				Input  *int64 `json:"input"`
				Output *int64 `json:"output"`
				Total  *int64 `json:"total"`
			} `json:"tokens"`
		} `json:"events"`
	}
	if json.Unmarshal(thread.Ledger, &ledger) != nil || len(ledger.Events) > 50000 {
		return messages, nil
	}
	var events []historyDatum
	for i, e := range ledger.Events {
		if e.Tokens == nil {
			continue
		}
		u := e.Tokens
		c := HistoryCounts{Input: u.Input, Output: u.Output, Total: u.Total}
		if e.Message != nil {
			match := cache[*e.Message]
			c.CacheRead, c.CacheWrite = match.CacheRead, match.CacheWrite
		}
		c = c.valid()
		at, err := time.Parse(time.RFC3339Nano, e.At)
		model := historyModel(e.Model)
		if err != nil || !c.known() || model == "" {
			continue
		}
		id := e.ID
		if id == "" {
			id = strconv.Itoa(i)
		}
		events = append(events, historyDatum{ID: "ledger/" + id, At: at, Model: model, Counts: c})
	}
	if len(events) == 0 {
		return messages, nil
	}
	return events, nil
}
