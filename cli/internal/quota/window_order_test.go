// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Every surface lists a row's windows in the order the engine's rows give them, so the order is decided
// once: the short window first, then the week, then the month, then other limits (for ZCode / GLM the
// approved order is 5 hours, week, MCP). It used to be the alphabetical order of the window ids (monthly,
// session, weekly), which put the 30-day MCP allowance in front of the 5-hour window.
func TestZCodeWindowsListFiveHoursWeekMCP(t *testing.T) {
	isolateHome(t)
	now := zaiNow
	five, week, mcp := now.Add(3*time.Hour).UnixMilli(), now.Add(4*24*time.Hour).UnixMilli(), now.Add(20*24*time.Hour).UnixMilli()
	// The reply's own order: the 5-hour tokens limit, the weekly one, then the MCP time limit.
	entry := zaiParse(t, `{"code":200,"success":true,"data":{"level":"pro","limits":[
		{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":47,"nextResetTime":`+itoa64(five)+`},
		{"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":22,"nextResetTime":`+itoa64(week)+`},
		{"type":"TIME_LIMIT","unit":5,"number":1,"usage":10,"currentValue":7,"remaining":3,"percentage":0,"nextResetTime":`+itoa64(mcp)+`}]}}`)
	if entry.Status != "ok" {
		t.Fatalf("entry = %+v", entry)
	}
	if count := entry.Windows[2].MCPRemaining; count == nil || *count != 3 {
		t.Fatalf("MCP remaining = %v, want 3", count)
	}
	for i := range entry.Windows {
		remaining := 100 - *entry.Windows[i].UsedPercent
		entry.Windows[i].RemainingPercent = &remaining
	}
	account := Account{Source: "zai", Plan: "pro", ObservedAt: now, Windows: entry.Windows}
	in := rows.Input{Now: now, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "zai", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "zai", Generation: 1, State: rows.ConsentAllowed}}}
	AppendReportRows(&in, Report{Accounts: []Account{account}}, false)
	out := rows.Build(in)
	if err := rows.Validate(in, out); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, row := range out.Rows {
		if row.ID != "zai" {
			continue
		}
		for _, a := range row.Accounts {
			for _, w := range a.Windows {
				if w.Role == rows.RoleSession && w.Label.ZH != "5 小时" {
					t.Errorf("five-hour Chinese label = %q", w.Label.ZH)
				}
				data, err := json.Marshal(w)
				if err != nil {
					t.Fatal(err)
				}
				var wire map[string]any
				if err := json.Unmarshal(data, &wire); err != nil {
					t.Fatal(err)
				}
				if w.LimitKey == "mcp" {
					if wire["mcpRemaining"] != float64(3) || wire["remainingPercent"] != float64(30) {
						t.Errorf("MCP wire window = %s", data)
					}
				} else if _, ok := wire["mcpRemaining"]; ok {
					t.Errorf("unexpected MCP count on token window: %s", data)
				}
				got = append(got, string(w.Role)+"/"+w.Label.EN)
			}
		}
	}
	if want := "session/5 hours weekly/Weekly monthly/MCP"; strings.Join(got, " ") != want {
		t.Fatalf("windows = %q, want %q", strings.Join(got, " "), want)
	}
}

func TestZCodeMCPRemaining(t *testing.T) {
	for _, tc := range []struct {
		name, counters string
		want           int64
	}{
		{"remaining", `"usage":10,"remaining":3`, 3},
		{"remaining with percentage", `"percentage":70,"remaining":3`, 3},
		{"used", `"usage":10,"currentValue":7`, 3},
		{"conflict", `"usage":10,"remaining":8,"currentValue":7`, 3},
		{"exhausted", `"usage":10,"remaining":0`, 0},
		{"percentage only", `"percentage":70`, -1},
		{"total and percentage", `"usage":10,"percentage":70`, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := zaiParse(t, `{"code":200,"success":true,"data":{"limits":[{"type":"TIME_LIMIT","unit":5,"number":1,`+tc.counters+`}]}}`)
			if e.Status != "ok" {
				t.Fatal(e.Error)
			}
			got := e.Windows[0].MCPRemaining
			if tc.want == -1 && got != nil || tc.want >= 0 && (got == nil || *got != tc.want) {
				t.Fatalf("MCP remaining = %v, want %d", got, tc.want)
			}
		})
	}
}
