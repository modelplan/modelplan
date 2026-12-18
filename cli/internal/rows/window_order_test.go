// SPDX-License-Identifier: MIT
package rows

import (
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
