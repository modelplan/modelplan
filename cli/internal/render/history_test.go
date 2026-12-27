package render

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestHistoryShowsLatestFiveHourAccount(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	start := time.Date(2026, 10, 14, 10, 0, 0, 0, time.UTC)
	reset := start.Add(4 * time.Hour)
	observe := func(ref string, used float64, at, end time.Time) {
		t.Helper()
		account := quota.Account{Source: "codex", Plan: "pro", Windows: []quota.Window{{
			Kind: "five_hour", WindowMinutes: 300, UsedPercent: &used, ObservedAt: at, ResetsAt: &end,
		}}}
		if ref != "" {
			account.Subscription = &quota.Binding{Ref: ref, Status: "verified"}
		}
		if err := history.Observe(cache, quota.Report{Accounts: []quota.Account{account}}, at); err != nil {
			t.Fatal(err)
		}
	}
	check := func(at time.Time, want string) {
		t.Helper()
		var b bytes.Buffer
		Style{T: EN}.History(&b, history.Load(cache), nil, history.Path(cache), at)
		got := b.String()
		if strings.Count(got, "running,") != 1 || !strings.Contains(got, want) {
			t.Fatalf("want one running cycle with %q, got:\n%s", want, got)
		}
	}
	observe("", 5, start, reset)
	observe("account-a", 10, start.Add(time.Minute), reset)
	observe("account-a", 15, start.Add(2*time.Minute), reset)
	check(start.Add(2*time.Minute), "used 15%")

	earlier := reset.Add(-time.Hour)
	switched := start.Add(2*time.Minute + time.Millisecond)
	observe("account-b", 30, switched, earlier)
	check(switched, "used 30%")
	var b bytes.Buffer
	Style{T: EN}.History(&b, history.Load(cache), nil, history.Path(cache), earlier)
	if strings.Contains(b.String(), "running,") || !strings.Contains(b.String(), "used 30% on average") {
		t.Fatalf("expired account brought back a stale cycle or lost the summary:\n%s", b.String())
	}

	// Switching back without spending still makes A the latest account.
	observe("account-a", 15, start.Add(4*time.Minute), reset)
	check(start.Add(4*time.Minute), "used 15%")

	// A simultaneous reading cannot establish which account is current.
	observe("account-b", 35, start.Add(4*time.Minute), earlier)
	b.Reset()
	Style{T: EN}.History(&b, history.Load(cache), nil, history.Path(cache), start.Add(4*time.Minute))
	if strings.Contains(b.String(), "running,") {
		t.Fatalf("ambiguous current account:\n%s", b.String())
	}
	observe("account-b", 35, start.Add(5*time.Minute), earlier)
	check(start.Add(5*time.Minute), "used 35%")
}

func TestHistoryShowsSimultaneousLimitsOfOneAccount(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	at := time.Date(2026, 10, 14, 10, 0, 0, 0, time.UTC)
	reset := at.Add(4 * time.Hour)
	main, extra := 15.0, 25.0
	account := quota.Account{Source: "codex", Plan: "pro", Subscription: &quota.Binding{Ref: "account-a", Status: "verified"},
		Windows: []quota.Window{
			{Kind: "five_hour", Limit: "main", WindowMinutes: 300, ObservedAt: at, ResetsAt: &reset, UsedPercent: &main},
			{Kind: "five_hour", Limit: "extra", WindowMinutes: 300, ObservedAt: at, ResetsAt: &reset, UsedPercent: &extra},
		}}
	if err := history.Observe(cache, quota.Report{Accounts: []quota.Account{account}}, at); err != nil {
		t.Fatal(err)
	}
	ledger := history.Load(cache)
	if len(ledger.Cycles) != 2 {
		t.Fatalf("expected two limit buckets: %+v", ledger.Cycles)
	}
	var b bytes.Buffer
	Style{T: EN}.History(&b, ledger, nil, history.Path(cache), at)
	if strings.Count(b.String(), "running,") != 1 || !strings.Contains(b.String(), "used 15%") {
		t.Fatalf("expected one running line for the first bucket:\n%s", b.String())
	}
}

func TestHistoryListsWeeksAndSummarisesFiveHourCycles(t *testing.T) {
	now := time.Date(2026, 10, 14, 10, 0, 0, 0, time.UTC)
	f := func(v float64) *float64 { return &v }
	d := &digest.Digest{Models: []digest.Model{{ID: "claude-opus-5-5", Name: "Claude Opus 5.5", Recommended: "medium",
		HarnessIDs: map[string][]string{"claude-code": {"claude-opus-5-5", "opus"}},
		Efforts:    []digest.Effort{{Effort: "medium", Label: "Med", Ability: f(70)}, {Effort: "high", Label: "High", Ability: f(74)}}}}}
	l := history.Ledger{SchemaVersion: 1, Cycles: []history.Cycle{
		{Source: "claude-code", Kind: "weekly", ResetsAt: now.Add(-7 * 24 * time.Hour), FirstUsed: 4, LastUsed: 64,
			Spent: []history.Share{{Model: "opus", Effort: "medium", Points: 18}, {Model: "claude-opus-5-5", Effort: "high", Points: 42}}},
		{Source: "claude-code", Kind: "weekly", ResetsAt: now.Add(50 * time.Hour), LastUsed: 30, Spent: []history.Share{{Model: "claude-opus-5-5", Effort: "", Points: 30}}},
		{Source: "claude-code", Kind: "five_hour", ResetsAt: now.Add(-24 * time.Hour), LastUsed: 40},
		{Source: "claude-code", Kind: "five_hour", ResetsAt: now.Add(-5 * time.Hour), LastUsed: 100, HitLimit: true},
	}}
	var b bytes.Buffer
	Style{T: ZH}.History(&b, l, d, "/c/observed/cycles.json", now)
	got := b.String()
	for _, want := range []string{
		"不上传；MODELPLAN_HISTORY=off 停止记录，删除 /c/observed/cycles.json 清空",
		"▲ Claude Code 每周\n  进行中，2天2时重置 · 用到 30% · Opus 5.5 ★Med 30 点\n",
		" 重置 · 用到 64% · Opus 5.5 High 42 点 · Opus 5.5 ★Med 18 点 · 开始记录前 4 点\n",
		"▲ Claude Code 5小时\n  最近 2 天 2 个周期 · 平均用到 70% · 用满 1 次\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	// An empty ledger may be withheld history, so the text must not claim that nothing was recorded.
	for _, x := range []struct {
		text      Text
		want, not string
	}{{EN, "No quota history to show", "yet"}, {ZH, "没有可显示的额度记录", "还没有"}} {
		b.Reset()
		Style{T: x.text}.History(&b, history.Ledger{}, nil, "/c/observed/cycles.json", now)
		if !strings.Contains(b.String(), x.want) || strings.Contains(b.String(), x.not) {
			t.Errorf("empty = %s", b.String())
		}
	}
}
