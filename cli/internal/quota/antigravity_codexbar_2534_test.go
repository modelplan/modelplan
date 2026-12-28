// SPDX-License-Identifier: MIT

package quota

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// These cases run the production read (collect, cache, rows projection) on the values of CodexBar's own tests:
// TestsLinux/AntigravityQuotaResetParsingTests.swift@39dbfc2b5 and
// Tests/CodexBarTests/AntigravityQuotaSummaryTests.swift@4f9045bfa.

// antigravityRows collects once and returns the windows the Antigravity row shows.
func antigravityRows(t *testing.T, ctx context.Context) []rows.Window {
	t.Helper()
	cache := t.TempDir()
	if got := collectAntigravity(ctx, nil, cache, now); got.Status != "ok" {
		t.Fatalf("read: %+v", got)
	}
	r := ReadAntigravityCache(ctx, cache, now)
	if r.Reading == nil {
		t.Fatalf("no reading: %+v", r)
	}
	in := rows.Input{Now: now, ConsentGeneration: 1, Consents: []rows.ConsentRecord{{ToolID: "antigravity", Generation: 1, State: rows.ConsentAllowed}}}
	Evaluate(r.Reading, now) // as quota.Read does before the rows projection
	AppendReportRows(&in, Report{Accounts: []Account{*r.Reading}}, false)
	out := rows.Build(in)
	if err := rows.Validate(in, out); err != nil {
		t.Fatal(err)
	}
	for _, row := range out.Rows {
		if row.ID == "antigravity" && len(row.Accounts) == 1 {
			return row.Accounts[0].Windows
		}
	}
	t.Fatalf("no Antigravity row: %+v", out.Rows)
	return nil
}

// agyRows is antigravityRows for a machine where only the agy CLI answers.
func agyRows(t *testing.T, groups string) []rows.Window {
	t.Helper()
	isolateHome(t)
	old := antigravityCommand
	t.Cleanup(func() { antigravityCommand = old })
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return nil, nil } // no language server
	fakeAgy(t, "1.5.22", catUsage(`{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[`+groups+`]}}}`))
	return antigravityRows(t, WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true}))
}

// describeRows lists each window as "limit label role remaining reset", sorted.
func describeRows(windows []rows.Window) string {
	var out []string
	for _, w := range windows {
		left, reset := "?", "-"
		if w.RemainingPercent != nil {
			left = fmt.Sprintf("%.0f", *w.RemainingPercent)
		}
		if w.ResetsAt != nil {
			reset = w.ResetsAt.UTC().Format("2006-01-02T15:04:05.999999Z")
		}
		out = append(out, fmt.Sprintf("%s %s %s %s %s", w.LimitKey, w.Label.EN, w.Role, left, reset))
	}
	sort.Strings(out)
	return strings.Join(out, "\n")
}

// agy sends the Unix epoch or the zero time for an untouched quota with no reset scheduled: the quota stays, with no
// reset. A fractional reset keeps its time.
func TestAntigravityUnscheduledResetKeepsTheQuota(t *testing.T) {
	got := describeRows(agyRows(t, `
 {"name":"Gemini Models","buckets":[
  {"id":"gemini-5h","window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},
  {"id":"gemini-weekly","window":"weekly","remaining_fraction":0.5,"reset_time":"2099-01-08T12:30:00.123456Z"}]},
 {"name":"Claude and GPT models","buckets":[
  {"id":"3p-5h","window":"5h","remaining_fraction":1,"reset_time":"0001-01-01T00:00:00Z"},
  {"id":"3p-weekly","window":"weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00.000Z"}]}`))
	want := strings.Join([]string{
		"claude_gpt C/GPT session 100 -",
		"claude_gpt C/GPT weekly 100 -",
		"main 5 hours session 100 -",
		"main Weekly weekly 50 2099-01-08T12:30:00.123456Z",
	}, "\n")
	if got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}

// The language server's per-model quota with an unscheduled reset stays too.
func TestAntigravityUnscheduledResetKeepsThePerModelQuota(t *testing.T) {
	isolateHome(t)
	s, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[{"modelOrAlias":{"model":"MODEL_GEMINI"},"quotaInfo":{"remainingFraction":1,"resetTime":"1970-01-01T00:00:00Z"}}]}}}`))
	})
	ctx := WithManualRefresh(WithAntigravityServer(WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true}), s))
	got := antigravityRows(t, ctx)
	if len(got) != 1 || got[0].RemainingPercent == nil || *got[0].RemainingPercent != 100 || got[0].ResetsAt != nil {
		t.Fatalf("%+v", got)
	}
}

// An unscheduled reset is no reset of the bucket's own, so the weekly block still applies.
func TestAntigravityBlockedFiveHourWithUnscheduledReset(t *testing.T) {
	isolateHome(t)
	e, _ := parseAntigravityAgy(agyWeeklyExhausted(`"disabled":true,"reset_time":"1970-01-01T00:00:00Z","description":"`+antigravityWeeklyBlockNote+`"`), now)
	if got, want := antigravityKinds(e), "five_hour 100 reset,weekly 100 reset"; e.Status != "ok" || got != want {
		t.Fatalf("status %q, got %q want %q", e.Status, got, want)
	}
}

// CodexBar@7c8d56de6 MenuCardAntigravityTests: a disabled five-hour bucket that still carries a fraction, beside a
// used-up week, is never shown as usable. Without the service's note it stays unknown.
func TestAntigravityDisabledFiveHourWithAFractionStaysUnknown(t *testing.T) {
	isolateHome(t)
	e, _ := parseAntigravityAgy(agyWeeklyExhausted(`"disabled":true,"remaining_fraction":0.75`), now)
	if got, want := antigravityKinds(e), "five_hour ? -,weekly 100 reset"; e.Status != "ok" || got != want {
		t.Fatalf("status %q, got %q want %q", e.Status, got, want)
	}
}

// The model list the report gives for a group names it. The limit key and window ID stay those of the shared pool.
func TestAntigravityGroupNamedFromTheReportedModelList(t *testing.T) {
	const roster = "Models within this group: "
	for _, c := range []struct{ name, group, description, limit, label string }{
		{"claude only", "Claude and GPT models", `"` + roster + `Claude Opus 5.5, Claude Sonnet 5.5"`, "claude_gpt", "Claude"},
		{"gpt only", "Claude and GPT models", `"` + roster + `GPT-OSS"`, "claude_gpt", "GPT"},
		{"openai only", "Claude and GPT models", `"` + roster + `OpenAI OSS"`, "claude_gpt", "GPT"},
		{"both", "Claude and GPT models", `"` + roster + `Claude Opus, GPT-OSS"`, "claude_gpt", "C/GPT"},
		{"an unknown entry", "Claude and GPT models", `"` + roster + `Claude Sonnet, Fictional Fable"`, "claude_gpt", "C/GPT"},
		{"not a model list", "Claude and GPT models", `"Usage example: Claude Opus"`, "claude_gpt", "C/GPT"},
		{"no description", "Claude and GPT models", `""`, "claude_gpt", "C/GPT"},
		{"not text", "Claude and GPT models", `{"text":"` + roster + `GPT-OSS"}`, "claude_gpt", "C/GPT"},
		{"claude group name", "Claude models", `""`, "claude_gpt", "Claude"},
		{"gpt group name", "GPT models", `null`, "claude_gpt", "GPT"},
		{"unnamed group with a list", "Third-party models", `"` + roster + `Claude Opus"`, "claude_gpt", "Claude"},
		{"list wins over the name", "Claude models", `"` + roster + `Claude Opus, GPT-OSS"`, "claude_gpt", "C/GPT"},
		{"an unknown entry under a Claude name", "Claude models", `"` + roster + `Claude Sonnet, Fictional Fable"`, "claude_gpt", "C/GPT"},
		{"an unknown entry under a GPT name", "GPT models", `"` + roster + `GPT-OSS, Fictional Fable"`, "claude_gpt", "C/GPT"},
		{"an unreadable list under a Claude name", "Claude models", `"` + roster + `Fictional Fable"`, "claude_gpt", "C/GPT"},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := agyRows(t, `{"name":"`+c.group+`","description":`+c.description+`,"buckets":[{"id":"3p-weekly","window":"weekly","remaining_fraction":0.25}]}`)
			if len(got) != 1 || got[0].LimitKey != c.limit || got[0].Label.EN != c.label || got[0].Label.ZH != c.label || got[0].ID != "weekly:604800:claude_gpt:main" {
				t.Fatalf("%+v", got)
			}
		})
	}
}

// A list that cannot be read in full says nothing about a group the name does not place in the shared pool.
func TestAntigravityUnknownListDoesNotMoveAnUnnamedGroup(t *testing.T) {
	got := agyRows(t, `{"name":"Third-party models","description":"Models within this group: Claude Sonnet, Fictional Fable","buckets":[{"id":"3p-weekly","window":"weekly","remaining_fraction":0.25}]}`)
	if len(got) != 1 || got[0].LimitKey != "other" {
		t.Fatalf("%+v", got)
	}
}

// The Gemini pool is the account's main pool whatever its description says.
func TestAntigravityGeminiGroupIgnoresTheModelList(t *testing.T) {
	got := agyRows(t, `{"name":"Gemini Models","description":"Models within this group: Claude Opus","buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.25}]}`)
	if len(got) != 1 || got[0].LimitKey != "main" || got[0].Label.EN != "Weekly" {
		t.Fatalf("%+v", got)
	}
}

// Two groups never move into one pool: a second group that would share the key and window IDs stays where it was.
func TestAntigravitySeparateThirdPartyGroupsAreNotMerged(t *testing.T) {
	got := agyRows(t, `
 {"name":"Claude models","buckets":[{"id":"claude-weekly","window":"weekly","remaining_fraction":0.25}]},
 {"name":"GPT models","buckets":[{"id":"gpt-weekly","window":"weekly","remaining_fraction":0.5}]}`)
	for _, w := range got {
		if w.LimitKey != "other" {
			t.Fatalf("%+v", got)
		}
	}
}

// The app's RetrieveUserQuotaSummary reply carries the same group description.
func TestAntigravitySummaryGroupNamedFromTheModelList(t *testing.T) {
	e := parseAntigravitySummary([]byte(`{"response":{"groups":[{"displayName":"Claude and GPT models","description":"Models within this group: Claude Opus, Claude Sonnet","buckets":[{"bucketId":"3p-5h","window":"5h","remainingFraction":0.8}]}]}}`), now)
	if e.Status != "ok" || len(e.Windows) != 1 || e.Windows[0].Limit != "Claude/GPT" || e.Windows[0].ScopeName != "Claude" {
		t.Fatalf("%+v", e)
	}
}
