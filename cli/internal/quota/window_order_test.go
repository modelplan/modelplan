// SPDX-License-Identifier: MIT
package quota

import (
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
		{"type":"TIME_LIMIT","unit":5,"number":1,"percentage":0,"nextResetTime":`+itoa64(mcp)+`}]}}`)
	if entry.Status != "ok" {
		t.Fatalf("entry = %+v", entry)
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
				got = append(got, string(w.Role)+"/"+w.Label.EN)
			}
		}
	}
	if want := "session/5 hours weekly/Weekly monthly/MCP"; strings.Join(got, " ") != want {
		t.Fatalf("windows = %q, want %q", strings.Join(got, " "), want)
	}
}
