// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCopilotHomeHistory(t *testing.T) {
	home, moved := t.TempDir(), t.TempDir()
	defaultRoot := filepath.Join(home, ".copilot", "session-state")
	for i, root := range []string{defaultRoot, filepath.Join(moved, "session-state")} {
		fixtureFile(t, filepath.Join(root, "session", "events.jsonl"), fmt.Sprintf(
			`{"type":"session.start","timestamp":"2026-10-23T07:55:00Z"}`+"\n"+
				`{"type":"session.shutdown","timestamp":"2026-10-23T08:05:00Z","data":{"modelMetrics":{"test-model":{"usage":{"inputTokens":%d}}}}}`+"\n", i+1))
	}
	t.Setenv("COPILOT_HOME", moved)
	root := productionHistoryRoot(home, "copilot")
	got := RefreshHistory(context.Background(), "copilot", root, t.TempDir(), historyTestAccess(t), testNow)
	if len(got.Rows) != 1 || copilotNum(got.Rows[0].Input) != 2 {
		t.Fatalf("expected only the moved session, got %+v", got)
	}
	for _, value := range []string{"", "relative", filepath.Join(moved, "missing"), filepath.Join(moved, "session-state", "session", "events.jsonl")} {
		t.Setenv("COPILOT_HOME", value)
		if got := productionHistoryRoot(home, "copilot"); got != defaultRoot {
			t.Fatalf("expected default root for %q, got %q", value, got)
		}
	}
}

func TestCopilotShutdownAcrossLocalMidnight(t *testing.T) {
	oldLocal := time.Local
	time.Local = time.FixedZone("UTC-8", -8*3600)
	t.Cleanup(func() { time.Local = oldLocal })

	root, cache, a := t.TempDir(), t.TempDir(), historyTestAccess(t)
	fixtureFile(t, filepath.Join(root, "session", "events.jsonl"), `{"type":"session.start","timestamp":"2026-10-23T07:55:00Z"}
{"type":"session.shutdown","timestamp":"2026-10-23T08:05:00Z","data":{"modelMetrics":{"test-model":{"usage":{"inputTokens":10}}}}}
`)
	utc := RefreshHistory(context.Background(), "copilot", root, cache, a, testNow)
	if len(utc.Rows) != 1 || utc.Rows[0].Day != "2026-10-23" || copilotNum(utc.Rows[0].Input) != 10 {
		t.Fatalf("expected one UTC day, got %+v", utc)
	}
	local := ReadCockpitHistoryCache(cache, "copilot", a, testNow)
	if len(local.Rows) != 0 || len(local.Unallocated) != 1 || local.Unallocated[0].Day != "" ||
		copilotNum(local.Unallocated[0].Input) != 10 {
		t.Fatalf("expected unallocated usage across local midnight, got %+v", local)
	}
}

func TestCopilotReceiptsAndRecordedCredits(t *testing.T) {
	// Receipt and cumulative shutdown shape from ccusage's
	// session-recorded-credits and session-receipts fixtures.
	root := filepath.Join(t.TempDir(), "session-state")
	a, cache := historyTestAccess(t), t.TempDir()
	receipt := `{"type":"session.usage_record","id":"record-1","timestamp":"2026-10-23T09:00:05.000Z","data":{"usage":{"model":"gpt-5.4","inputTokens":16476,"outputTokens":5,"cacheReadTokens":0,"cacheWriteTokens":16473,"reasoningTokens":0,"cost":1.0,"accounting":{"sourceSessionId":"receipt-private-canary","sequence":1},"apiCallId":"response-private-canary","serviceRequestId":"service-private-canary","copilotUsage":{"totalNanoAiu":371236500}}}}`
	fixtureFile(t, filepath.Join(root, "receipt-private-canary", "events.jsonl"),
		`{"type":"session.start","timestamp":"2026-10-23T09:00:00Z"}`+"\n"+receipt+"\n"+
			`{"type":"session.usage_record","id":"record-2","timestamp":"2026-10-23T09:01:05.000Z","data":{"usage":{"model":"gpt-5.4","inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0,"reasoningTokens":0,"accounting":{"sourceSessionId":"receipt-private-canary","sequence":2},"copilotUsage":{"totalNanoAiu":0}}}}`+"\n"+
			`{"type":"session.usage_checkpoint","id":"checkpoint-1","timestamp":"2026-10-23T09:01:05.010Z","data":{"totalNanoAiu":371236500,"usageAccountingWatermarks":{"receipt-private-canary":2}}}`+"\n"+
			`{"type":"session.shutdown","id":"shutdown-1","timestamp":"2026-10-23T09:01:05.020Z","data":{"totalNanoAiu":371236500,"modelMetrics":{"gpt-5.4":{"requests":{"count":2,"cost":2},"usage":{"inputTokens":16476,"outputTokens":5,"cacheReadTokens":0,"cacheWriteTokens":16473,"reasoningTokens":0},"totalNanoAiu":371236500}},"usageAccountingWatermarks":{"receipt-private-canary":2}}}`+"\n")
	fixtureFile(t, filepath.Join(root, "copy", "events.jsonl"), receipt+"\n")
	got := RefreshHistory(context.Background(), "copilot", root, cache, a, testNow)
	if got.Availability != "ok" || len(got.Rows) != 1 || len(got.Unallocated) != 0 {
		t.Fatalf("unexpected receipt report: %+v", got)
	}
	row := got.Rows[0]
	if row.Model != "gpt-5.4" || row.Day != "2026-10-23" || copilotNum(row.Calls) != 2 ||
		copilotNum(row.Input) != 16476 || row.Total != nil ||
		row.RecordedCostUSD == nil || math.Abs(*row.RecordedCostUSD-0.003712365) > 1e-12 {
		t.Fatalf("wrong receipt accounting: %+v", row)
	}
	b, err := os.ReadFile(historyPath(cache, "copilot", a))
	if err != nil || strings.Contains(string(b), "private-canary") {
		t.Fatalf("cached raw accounting identity, read error: %v", err)
	}
}

func TestCopilotRecoversOnlyVerifiedResidualCredits(t *testing.T) {
	for _, tc := range []struct {
		name, watermark string
		wantResidual    bool
	}{
		{"verified partial export", "1", true},
		{"missing sequence", "2", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "session-state")
			a := historyTestAccess(t)
			// A second process keeps the session total and loses the earlier model
			// breakdown. As in ccusage@3f1c6fea, the watermark proves what was
			// covered by the first receipt, while the remaining credits have no model.
			fixtureFile(t, filepath.Join(root, "session-1", "events.jsonl"), fmt.Sprintf(`{"type":"session.start","timestamp":"2026-10-23T09:00:00Z"}
{"type":"session.usage_record","id":"receipt","timestamp":"2026-10-23T09:01:00Z","data":{"usage":{"model":"gpt-5.4","inputTokens":100,"outputTokens":15,"accounting":{"sourceSessionId":"session-1","sequence":1},"copilotUsage":{"totalNanoAiu":10000000000}}}}
{"type":"session.usage_checkpoint","id":"checkpoint","timestamp":"2026-10-23T09:02:00Z","data":{"totalNanoAiu":15000000000,"usageAccountingWatermarks":{"session-1":%s}}}
{"type":"session.shutdown","id":"shutdown","timestamp":"2026-10-23T09:03:00Z","data":{"totalNanoAiu":15000000000,"modelMetrics":{},"usageAccountingWatermarks":{"session-1":%s}}}
`, tc.watermark, tc.watermark))
			r := RefreshHistory(context.Background(), "copilot", root, t.TempDir(), a, testNow)
			want := 1
			if tc.wantResidual {
				want++
			}
			if r.Availability != "ok" || len(r.Rows) != want || copilotNum(r.Rows[0].Calls) != 1 {
				t.Fatalf("unexpected credit report: %+v", r)
			}
			if tc.wantResidual {
				row := r.Rows[1]
				if row.Model != "unknown" || row.RecordedCostUSD == nil || *row.RecordedCostUSD != .05 || row.Total == nil || *row.Total != 0 {
					t.Fatalf("wrong residual: %+v", row)
				}
			}
		})
	}
}

func TestCopilotOTelCopiesAcrossFiles(t *testing.T) {
	// ccusage@174d0c6c uses the JSONL span representation from the file
	// exporter. The later copy can supply the request ID. The second genuine
	// service call shares a response ID without being a duplicate.
	span := func(id string, secs, input int, extra string) string {
		return fmt.Sprintf(`{"type":"span","traceId":"trace-1","spanId":%q,"name":"chat test-model","endTime":[%d,0],"attributes":{"gen_ai.operation.name":"chat","gen_ai.conversation.id":"session-1","gen_ai.usage.input_tokens":%d,"gen_ai.usage.output_tokens":1%s}}`, id, secs, input, extra)
	}
	sec := int(testNow.Unix()) - 3600
	lines := []string{
		span("span-1", sec, 10, `,"gen_ai.response.model":"test-model","gen_ai.response.id":"response-1"`),
		span("span-1", sec+20, 10, `,"gen_ai.response.id":"response-1","github.copilot.service_request_id":"request-1"`),
		span("span-2", sec+30, 12, `,"gen_ai.response.id":"response-1","github.copilot.service_request_id":"request-2"`),
	}
	for _, split := range []bool{false, true} {
		t.Run(fmt.Sprint("split=", split), func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("COPILOT_HOME", home)
			root := productionHistoryRoot(t.TempDir(), "copilot")
			otel := filepath.Join(home, "otel")
			if split {
				for i, line := range lines {
					fixtureFile(t, filepath.Join(otel, "nested", fmt.Sprintf("%d.jsonl", i)), line+"\n")
				}
			} else {
				fixtureFile(t, filepath.Join(otel, "spans.jsonl"), strings.Join(lines, "\n")+"\n")
			}
			fixtureFile(t, filepath.Join(root, "session-1", "events.jsonl"), `{"type":"session.usage_record","id":"receipt","timestamp":"2026-10-23T09:01:00Z","data":{"usage":{"model":"test-model","inputTokens":100,"outputTokens":10,"accounting":{"sourceSessionId":"session-1","sequence":1},"serviceRequestId":"request-1"}}}`+"\n")
			r := RefreshHistory(context.Background(), "copilot", root, t.TempDir(), historyTestAccess(t), testNow)
			if r.Availability != "ok" || len(r.Rows) != 1 {
				t.Fatalf("unexpected cross-file report: %+v", r)
			}
			row := r.Rows[0]
			if row.Model != "test-model" || copilotNum(row.Calls) != 2 || copilotNum(row.Input) != 112 || row.RecordedCostUSD != nil {
				t.Fatalf("wrong deduplicated usage: %+v", row)
			}
		})
	}
}

func TestCopilotReceiptAndOTelSharedResponse(t *testing.T) {
	for _, tc := range []struct {
		name, receiptService, spanService string
		wantCalls, wantInput              int64
	}{
		{"conflicting service IDs", "request-1", "request-2", 2, 112},
		{"matching service IDs", "request-1", "request-1", 1, 100},
		{"missing receipt service ID", "", "request-2", 1, 100},
		{"missing span service ID", "request-1", "", 1, 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			root := filepath.Join(home, "session-state")
			fixtureFile(t, filepath.Join(root, "session-1", "events.jsonl"), fmt.Sprintf(`{"type":"session.usage_record","id":"receipt","timestamp":"2026-10-23T09:01:00Z","data":{"usage":{"model":"test-model","inputTokens":100,"outputTokens":10,"accounting":{"sourceSessionId":"session-1","sequence":1},"serviceRequestId":%q,"apiCallId":"response-1"}}}`+"\n", tc.receiptService))
			sec := time.Date(2026, time.October, 23, 9, 1, 1, 0, time.UTC).Unix()
			fixtureFile(t, filepath.Join(home, "otel", "spans.jsonl"), fmt.Sprintf(`{"type":"span","traceId":"trace-1","spanId":"span-1","name":"chat test-model","endTime":[%d,0],"attributes":{"gen_ai.operation.name":"chat","gen_ai.conversation.id":"session-1","gen_ai.response.model":"test-model","gen_ai.response.id":"response-1","github.copilot.service_request_id":%q,"gen_ai.usage.input_tokens":12,"gen_ai.usage.output_tokens":1}}`+"\n", sec, tc.spanService))

			r := RefreshHistory(context.Background(), "copilot", root, t.TempDir(), historyTestAccess(t), testNow)
			if r.Availability != "ok" || len(r.Rows) != 1 || r.Rows[0].Model != "test-model" {
				t.Fatalf("unexpected shared response report: %+v", r)
			}
			row := r.Rows[0]
			if calls, input := copilotNum(row.Calls), copilotNum(row.Input); calls != tc.wantCalls || input != tc.wantInput {
				t.Fatalf("got %d calls and %d input tokens, want %d calls and %d input tokens", calls, input, tc.wantCalls, tc.wantInput)
			}
		})
	}
}

// The record shapes are those of a synthetic export from Copilot CLI 1.0.129
// (file exporter, a provider that sends no service request ID). The receipt
// leaves usage.apiCallId out and names its call in accounting.usageId.
func copilot4284Receipt(event, source, call string, sequence, input int, fromUsageID bool, service string, at time.Time) string {
	if service != "" {
		service = fmt.Sprintf(`,"serviceRequestId":%q`, service)
	}
	return fmt.Sprintf(`{"type":"session.usage_record","data":{"apiCallIdFromUsageId":%t,"usage":{"accounting":{"sourceSessionId":%q,"sequence":%d,"usageId":%q},"model":"gpt-4.1","inputTokens":%d,"outputTokens":11%s}},"id":%q,"timestamp":%q}`,
		fromUsageID, source, sequence, call, input, service, event, at.Format(time.RFC3339Nano)) + "\n"
}

func copilot4284Span(span, call string, input int, service string, at time.Time) string {
	if service != "" {
		service = fmt.Sprintf(`,"github.copilot.service_request_id":%q`, service)
	}
	return fmt.Sprintf(`{"type":"span","traceId":"trace-1","spanId":%q,"name":"chat gpt-4.1","endTime":[%d,0],"attributes":{"gen_ai.operation.name":"chat","gen_ai.conversation.id":"session-1","gen_ai.response.model":"gpt-4.1","gen_ai.response.id":%q,"gen_ai.usage.input_tokens":%d,"gen_ai.usage.output_tokens":11%s}}`,
		span, at.Unix(), call, input, service) + "\n"
}

func TestCopilot4284ReceiptAndSpanWithoutRequestIDCountOnce(t *testing.T) {
	at := testNow.Add(-time.Hour)
	for _, tc := range []struct {
		name        string
		spanAfter   time.Duration
		source      string
		service     string
		fromUsageID bool
		wantCalls   int64
	}{
		{"span first", -time.Second, "session-1", "", true, 1},
		{"receipt first", time.Second, "session-1", "", true, 1},
		{"sub-agent receipt, span first", -time.Second, "agent-1", "", true, 1},
		{"sub-agent receipt, receipt first", time.Second, "agent-1", "", true, 1},
		{"both named by request, span first", -time.Second, "session-1", "request-1", true, 1},
		{"both named by request, receipt first", time.Second, "session-1", "request-1", true, 1},
		// Without the flag the usage ID may be generated by the runtime, so
		// it names no response.
		{"usage ID is not the response ID", time.Second, "session-1", "", false, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			root := filepath.Join(home, "session-state")
			fixtureFile(t, filepath.Join(root, "session-1", "events.jsonl"),
				copilot4284Receipt("receipt-1", tc.source, "call-1", 1, 101, tc.fromUsageID, tc.service, at))
			fixtureFile(t, filepath.Join(home, "otel", "spans.jsonl"),
				copilot4284Span("span-1", "call-1", 101, tc.service, at.Add(tc.spanAfter)))
			r := RefreshHistory(context.Background(), "copilot", root, t.TempDir(), historyTestAccess(t), testNow)
			if r.Availability != "ok" || len(r.Rows) != 1 {
				t.Fatalf("unexpected report: %+v", r)
			}
			row := r.Rows[0]
			if calls, input := copilotNum(row.Calls), copilotNum(row.Input); calls != tc.wantCalls || input != 101*tc.wantCalls {
				t.Fatalf("got %d calls and %d input tokens, want %d calls", calls, input, tc.wantCalls)
			}
		})
	}
}

// A cache written before the reader took the call ID from usageId holds
// receipts without one. One refresh reads the unchanged files again.
func TestCopilot4284CachedReceiptsAreReadAgain(t *testing.T) {
	home, cache, a := t.TempDir(), t.TempDir(), historyTestAccess(t)
	root := filepath.Join(home, "session-state")
	at := testNow.Add(-time.Hour)
	fixtureFile(t, filepath.Join(root, "session-1", "events.jsonl"),
		copilot4284Receipt("receipt-1", "session-1", "call-1", 1, 101, true, "", at)+
			copilot4284Receipt("receipt-2", "session-1", "call-2", 2, 102, true, "", at.Add(time.Minute)))
	fixtureFile(t, filepath.Join(home, "otel", "spans.jsonl"),
		copilot4284Span("span-1", "call-1", 101, "", at)+copilot4284Span("span-2", "call-2", 102, "", at.Add(time.Minute)))
	RefreshHistory(context.Background(), "copilot", root, cache, a, testNow)

	s := historyReadState(cache, "copilot", a)
	s.CopilotCallIDs = false
	for _, e := range s.Entries {
		if e.Copilot != nil && e.Copilot.Kind == "receipt" {
			e.Copilot.Response = ""
		}
	}
	if !historySave(historyPath(cache, "copilot", a), s) {
		t.Fatal("could not write the older cache")
	}
	old := ReadHistoryCache(cache, "copilot", a, testNow)
	if len(old.Rows) != 1 || copilotNum(old.Rows[0].Calls) != 4 {
		t.Fatalf("the older cache should count each call twice: %+v", old)
	}

	r := RefreshHistory(context.Background(), "copilot", root, cache, a, testNow.Add(time.Hour))
	if r.Availability != "ok" || len(r.Rows) != 1 || copilotNum(r.Rows[0].Calls) != 2 || copilotNum(r.Rows[0].Input) != 203 {
		t.Fatalf("unchanged files were not read again: %+v", r)
	}
}

func TestCopilotResidualCreditsAreNotATokenObservation(t *testing.T) {
	// The residual is keyed as model "unknown". A receipt under the same day
	// and model key keeps its counts.
	for _, model := range []string{"gpt-5.4", "unknown"} {
		t.Run(model, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "session-state")
			a := historyTestAccess(t)
			fixtureFile(t, filepath.Join(root, "session-1", "events.jsonl"), fmt.Sprintf(`{"type":"session.start","timestamp":"2026-10-23T09:00:00Z"}
{"type":"session.usage_record","id":"receipt","timestamp":"2026-10-23T09:01:00Z","data":{"usage":{"model":%q,"inputTokens":100,"outputTokens":15,"accounting":{"sourceSessionId":"session-1","sequence":1},"copilotUsage":{"totalNanoAiu":10000000000}}}}
{"type":"session.usage_checkpoint","id":"checkpoint","timestamp":"2026-10-23T09:02:00Z","data":{"totalNanoAiu":15000000000,"usageAccountingWatermarks":{"session-1":1}}}
`, model))
			r := RefreshHistory(context.Background(), "copilot", root, t.TempDir(), a, testNow)
			observed, creditOnly := 0, 0
			for _, row := range r.Rows {
				if row.CreditOnly {
					creditOnly++
					continue
				}
				observed++
				if copilotNum(row.Input) != 100 || copilotNum(row.Output) != 15 {
					t.Fatalf("receipt counts were blanked: %+v", row)
				}
			}
			wantCreditOnly := 1
			if model == "unknown" {
				wantCreditOnly = 0
			}
			if r.Availability != "ok" || observed != 1 || creditOnly != wantCreditOnly {
				t.Fatalf("observed %d credit-only %d: %+v", observed, creditOnly, r)
			}
		})
	}
}

func TestCreditOnlyMergeKeepsObservedCountsInEitherOrder(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	observed := HistoryCounts{Input: n(100), Output: n(15)}
	credit := HistoryCounts{Total: n(0)}
	after := HistoryRow{HistoryCounts: observed}
	after.merge(credit, true)
	before := HistoryRow{CreditOnly: true, HistoryCounts: credit}
	before.merge(observed, false)
	for name, row := range map[string]HistoryRow{"credits last": after, "credits first": before} {
		if row.CreditOnly || copilotNum(row.Input) != 100 || copilotNum(row.Output) != 15 || row.Total != nil {
			t.Errorf("%s: %+v", name, row)
		}
	}
}
