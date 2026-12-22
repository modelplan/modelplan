// SPDX-License-Identifier: MIT
package rows

import (
	"reflect"
	"strings"
	"testing"
)

// A row lists its windows short first (session, daily, week, month), other limits last, and the
// plan-wide windows before the per-model ones, whatever order the provider reported them in.
func TestWindowsAreOrderedShortToLongPlanWideFirst(t *testing.T) {
	win := func(kind string, seconds int64, limit string, models ...string) WindowInput {
		w := sampleInput().Accounts[0].Windows[0]
		w.Kind, w.Limit = kind, limit
		w.DurationSeconds = ptr(seconds)
		if len(models) > 0 {
			w.ModelIDs = models
		}
		return w
	}
	session, daily, weekly, monthly := win("five_hour", 18000, ""), win("daily", 86400, ""), win("weekly", 604800, ""), win("monthly", 2592000, "")
	mcp := win("monthly", 2592000, "MCP")
	sonnetSession, sonnetWeek := win("five_hour", 18000, "", "sonnet"), win("weekly", 604800, "", "sonnet")
	other := win("unknown", 7200, "")
	cases := []struct {
		name string
		in   []WindowInput
		want string
	}{
		{"zcode", []WindowInput{mcp, weekly, session}, "session weekly monthly"},
		{"claude", []WindowInput{sonnetWeek, weekly, sonnetSession, session}, "session weekly session weekly"},
		{"daily to month", []WindowInput{monthly, weekly, daily, session}, "session daily weekly monthly"},
		{"other last", []WindowInput{other, monthly, session}, "session monthly other"},
	}
	for _, c := range cases {
		in := sampleInput()
		in.Accounts[0].Windows = c.in
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		var got []string
		for _, w := range rowByID(t, out, "codex").Accounts[0].Windows {
			if w.Role == RoleSession && w.ModelScope == nil && w.Label != (Text{EN: "5 hours", ZH: "5 小时"}) {
				t.Errorf("%s: five-hour label = %+v", c.name, w.Label)
			}
			got = append(got, string(w.Role))
		}
		if strings.Join(got, " ") != c.want {
			t.Errorf("%s: %q, want %q", c.name, strings.Join(got, " "), c.want)
		}
	}
	// Per-model windows come after every plan-wide one, even a longer one.
	in := sampleInput()
	in.Accounts[0].Windows = []WindowInput{sonnetSession, sonnetWeek, weekly, session}
	var got []string
	for _, w := range rowByID(t, Build(in), "codex").Accounts[0].Windows {
		scope := "all"
		if w.ModelScope != nil {
			scope = "scoped"
		}
		got = append(got, string(w.Role)+"/"+scope)
	}
	if want := "session/all weekly/all session/scoped weekly/scoped"; strings.Join(got, " ") != want {
		t.Errorf("scoped: %q, want %q", strings.Join(got, " "), want)
	}
}

// The quota role remains stable for consumers while every provider gets the duration label.
func TestFiveHourWindowLabel(t *testing.T) {
	for _, provider := range []string{"codex", "claude", "zai", "kimi", "minimax", "antigravity"} {
		for _, kind := range []string{"five_hour", "session"} {
			t.Run(provider+"/"+kind, func(t *testing.T) {
				in := sampleInput()
				in.Catalogue[0].ToolID = provider
				in.Consents[0].ToolID = provider
				in.Profiles[0].ToolID = provider
				in.Accounts[0].ToolID = provider
				in.Accounts[0].Windows[0].Kind = kind
				out := Build(in)
				if err := Validate(in, out); err != nil {
					t.Fatal(err)
				}
				w := rowByID(t, out, provider).Accounts[0].Windows[0]
				if w.Role != RoleSession || w.Label != (Text{EN: "5 hours", ZH: "5 小时"}) {
					t.Fatalf("role and label: %s %+v", w.Role, w.Label)
				}
			})
		}
	}
}

func TestSessionWindowLabelUsesMeasuredDuration(t *testing.T) {
	for _, tc := range []struct {
		name     string
		duration *int64
		label    Text
	}{
		{"four hours", ptr(int64(4 * 3600)), Text{EN: "Session", ZH: "会话"}},
		{"five hours", ptr(int64(5 * 3600)), Text{EN: "5 hours", ZH: "5 小时"}},
		{"six hours", ptr(int64(6 * 3600)), Text{EN: "Session", ZH: "会话"}},
		{"unknown duration", nil, Text{EN: "Session", ZH: "会话"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := sampleInput()
			window := &in.Accounts[0].Windows[0]
			window.Kind, window.DurationSeconds = "five_hour", tc.duration
			out := Build(in)
			if err := Validate(in, out); err != nil {
				t.Fatal(err)
			}
			w := rowByID(t, out, "codex").Accounts[0].Windows[0]
			if w.Role != RoleSession || w.Label != tc.label || !reflect.DeepEqual(w.DurationSeconds, tc.duration) {
				t.Fatalf("got role %s, label %+v, and duration %v", w.Role, w.Label, w.DurationSeconds)
			}
		})
	}
}
