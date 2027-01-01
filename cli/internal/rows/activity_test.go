// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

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

func TestClaudeSubagentActivityWindow(t *testing.T) {
	in := sampleInput()
	in.Catalogue[0].ToolID = "claude"
	in.Consents[0].ToolID = "claude"
	in.Profiles[0].ToolID = "claude"
	in.Accounts[0].ToolID = "claude"
	child := in.Now.Add(-9 * time.Minute)
	v := ActivityInput{ToolID: "claude", SubscriptionRef: *in.Accounts[0].SubscriptionRef, SessionRef: "cccccccccccccccc",
		BindingVerified: true, Phase: ActivityPhaseModel, RecordAt: child.Add(-time.Minute), SubagentAt: &child, ExpiresAt: child.Add(10 * time.Minute)}
	for _, phase := range []ActivityPhase{ActivityPhaseModel, ActivityPhaseTool} {
		v.Phase = phase
		in.Activities = []ActivityInput{v}
		p := Build(in)
		if err := Validate(in, p); err != nil {
			t.Fatal(err)
		}
		activity := rowByID(t, p, "claude").Accounts[0].Activity
		if len(activity) != 1 || !activity[0].WorkingAt(in.Now) || activity[0].WorkingAt(v.ExpiresAt) {
			t.Fatalf("unexpected %s activity: %+v", phase, activity)
		}
		shifted := child.Add(time.Second)
		activity[0].SubagentAt = &shifted
		activity[0].ExpiresAt = shifted.Add(10 * time.Minute)
		if Validate(in, p) == nil {
			t.Fatal("accepted altered child provenance")
		}
	}
	for _, bad := range []ActivityInput{
		{Phase: ActivityPhaseModel, RecordAt: v.RecordAt, ExpiresAt: v.ExpiresAt},
		{Phase: ActivityPhaseTool, RecordAt: v.RecordAt, ExpiresAt: v.ExpiresAt},
		{Phase: ActivityPhaseFinished, RecordAt: v.RecordAt, SubagentAt: &child, ExpiresAt: v.ExpiresAt},
		{Phase: ActivityPhaseFallback, RecordAt: v.RecordAt, SubagentAt: &child, ExpiresAt: v.ExpiresAt},
		{Phase: ActivityPhaseModel, RecordAt: child, SubagentAt: &child, ExpiresAt: v.ExpiresAt},
		{Phase: ActivityPhaseModel, RecordAt: v.RecordAt, SubagentAt: &child, ExpiresAt: v.ExpiresAt.Add(time.Nanosecond)},
	} {
		if bad.accountActivity().validWindow("claude", in.Now) {
			t.Fatalf("accepted %+v", bad)
		}
	}
	if v.accountActivity().validWindow("codex", in.Now) || v.accountActivity().validWindow("claude", child.Add(-time.Second)) {
		t.Fatal("accepted another tool or future child")
	}
}
