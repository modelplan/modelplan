// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

func TestSubagentWindowRequiresClaudeChildProvenance(t *testing.T) {
	now := testNow
	ref := "aaaaaaaaaaaaaaaa"
	input := ActivityInput{ToolID: "claude", SubscriptionRef: ref, SessionRef: "bbbbbbbbbbbbbbbb",
		BindingVerified: true, Phase: ActivityPhaseModel, RecordAt: now.Add(-time.Minute),
		SubagentAt: now, ExpiresAt: now.Add(10 * time.Minute)}
	for _, tc := range []struct {
		name, tool    string
		phase         ActivityPhase
		child, expiry time.Time
	}{
		{"ordinary turn", "claude", ActivityPhaseModel, time.Time{}, input.RecordAt.Add(10 * time.Minute)},
		{"other tool", "codex", ActivityPhaseModel, now, input.ExpiresAt},
		{"finished", "claude", ActivityPhaseFinished, now, input.ExpiresAt},
		{"future", "claude", ActivityPhaseTool, now.Add(time.Second), input.ExpiresAt.Add(time.Second)},
		{"same time", "claude", ActivityPhaseTool, input.RecordAt, input.RecordAt.Add(10 * time.Minute)},
		{"wrong expiry", "claude", ActivityPhaseModel, now, input.ExpiresAt.Add(time.Second)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v := input
			v.ToolID, v.Phase, v.SubagentAt, v.ExpiresAt = tc.tool, tc.phase, tc.child, tc.expiry
			if _, ok := v.accountActivity(tc.tool, ref, now); ok {
				t.Fatal("invalid window accepted")
			}
		})
	}
}

func TestActivityStaysOnItsVerifiedAccountAndExpires(t *testing.T) {
	in := sampleInput()
	ref := "aaaaaaaaaaaaaaaa"
	other := "bbbbbbbbbbbbbbbb"
	in.Accounts[0].SubscriptionRef = &ref
	second := in.Accounts[0]
	second.SubscriptionRef = &other
	in.Accounts = append(in.Accounts, second)
	in.Activities = []ActivityInput{{ToolID: "codex", SubscriptionRef: ref, SessionRef: "cccccccccccccccc", BindingVerified: true, Phase: ActivityPhaseTool, RecordAt: in.Now, ExpiresAt: in.Now.Add(5 * time.Minute)}}
	p := Build(in)
	if err := Validate(in, p); err != nil {
		t.Fatal(err)
	}
	a := rowByID(t, p, "codex").Accounts
	if len(a) != 2 {
		t.Fatal("two accounts required")
	}
	for _, v := range a {
		if *v.SubscriptionRef == ref && len(v.Activity) != 1 {
			t.Fatal("bound account missing activity")
		}
		if *v.SubscriptionRef == other && len(v.Activity) != 0 {
			t.Fatal("peer account borrowed activity")
		}
	}
	in.Activities[0].BindingVerified = false
	for _, v := range rowByID(t, Build(in), "codex").Accounts {
		if len(v.Activity) != 0 {
			t.Fatal("unverified binding displayed")
		}
	}
	in.Activities[0].BindingVerified = true
	in.Now = in.Now.Add(5 * time.Minute)
	for _, v := range rowByID(t, Build(in), "codex").Accounts {
		if len(v.Activity) != 0 {
			t.Fatal("expired activity displayed")
		}
	}
}
