// SPDX-License-Identifier: MIT

package rows

import (
	"testing"
	"time"
)

// CodexBar@4f9045bfa: Antigravity's third-party pool is named by the one family its model list holds. The limit key
// and window ID stay the pool's, and only a name an input window of that pool carried is valid.
func TestPoolMemberNamesTheSharedPoolWithoutMovingIt(t *testing.T) {
	in := sampleInput()
	weekly := WindowInput{Kind: "weekly", Limit: "Claude/GPT", ScopeName: "Claude", DurationSeconds: ptr(int64(604800)),
		RemainingPercent: ptr(25.0), ResetMode: "fixed", ResetsAt: ptr(testNow.Add(80 * time.Hour)), ObservedAt: ptr(testNow.Add(-time.Minute))}
	in.Accounts[0].Windows = []WindowInput{weekly}
	got := Build(in)
	if err := Validate(in, got); err != nil {
		t.Fatal(err)
	}
	w := &rowByID(t, got, "codex").Accounts[0].Windows[0]
	if w.Label.EN != "Claude" || w.LimitKey != "claude_gpt" || w.ID != "weekly:604800:claude_gpt:main" {
		t.Fatalf("%+v", w)
	}
	for i := range got.Rows {
		if got.Rows[i].ID == "codex" {
			got.Rows[i].Accounts[0].Windows[0].Label = Text{EN: "GPT", ZH: "GPT"}
		}
	}
	if err := Validate(in, got); err == nil {
		t.Fatal("a member no input window named must not validate")
	}
}
