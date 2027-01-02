package render

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestQuotaSaysWhatARefreshDidAndWhenAReadingIsOld(t *testing.T) {
	for _, c := range []struct {
		refresh *quota.AccountRefresh
		want    string
	}{
		{&quota.AccountRefresh{Source: "codex", Status: "too_soon"}, "it can be asked again in"},
		{&quota.AccountRefresh{Source: "codex", Status: "failed", Reason: "codex not found"}, "not refreshed (codex not found)"},
		{&quota.AccountRefresh{Source: "codex", Status: "not_allowed"}, "not allowed"},
	} {
		var out bytes.Buffer
		Style{T: EN}.Quota(&out, quota.Report{Refresh: c.refresh})
		if !strings.Contains(out.String(), c.want) {
			t.Fatalf("%s: %q", c.refresh.Status, out.String())
		}
	}
	var out bytes.Buffer
	Style{T: EN}.Quota(&out, quota.Report{Refresh: &quota.AccountRefresh{Source: "codex", Status: "refreshed"}, Accounts: []quota.Account{
		{Source: "codex", Stale: true}, {Source: "claude-code", Windows: []quota.Window{{Kind: "weekly", Stale: true}}}}})
	if s := out.String(); !strings.Contains(s, "--refresh-account refreshes it") || strings.Count(s, "old reading") != 2 || strings.Contains(s, "asked") {
		t.Fatalf("stale lines: %q", s)
	}
}

func TestQuotaRoundsHalfPercentUp(t *testing.T) {
	for _, tc := range []struct {
		used     float64
		usedText string
		leftText string
	}{
		{57.5, "58%", "43%"},
		{58.5, "59%", "42%"},
	} {
		left := 100 - tc.used
		account := quota.Account{Source: "codex", Windows: []quota.Window{{
			Kind: "weekly", UsedPercent: &tc.used, RemainingPercent: &left,
		}}}
		for _, style := range []Style{{T: EN}, {T: ZH}} {
			var out bytes.Buffer
			style.Quota(&out, quota.Report{Accounts: []quota.Account{account}})
			want := tc.usedText + "    " + style.qt().Remaining + " " + tc.leftText
			if !strings.Contains(out.String(), want) {
				t.Errorf("used %.1f: want %q in %q", tc.used, want, out.String())
			}
			if got, want := style.QuotaSegment(&account, ""), fmt.Sprintf(style.qt().Left, tc.leftText); !strings.Contains(got, want) {
				t.Errorf("used %.1f: want %q in %q", tc.used, want, got)
			}
		}
	}
}

// Each value sits above an even number, where %.0f alone would round down.
func TestQuotaNoticeAndProjectionRoundHalfPercentUp(t *testing.T) {
	notice := advise.QuotaNotice{Kind: "fast", Window: "weekly", ResetsIn: 60, Used: 58.5, EvenShare: 12.5, DaysBegun: 1, DaysTotal: 8}
	used, projected := 40.0, 112.5
	account := quota.Account{Source: "codex", Windows: []quota.Window{{
		Kind: "weekly", UsedPercent: &used, ProjectedPercent: &projected, Pace: "tight",
	}}}
	for _, tc := range []struct {
		style              Style
		usedText, evenText string
	}{
		{Style{T: EN}, "59% used", "even share 13%"},
		{Style{T: ZH}, "已用 59%", "均匀份额 13%"},
	} {
		got := tc.style.QuotaNotice(notice)
		for _, want := range []string{tc.usedText, tc.evenText} {
			if !strings.Contains(got, want) {
				t.Errorf("want %q in %q", want, got)
			}
		}
		var out bytes.Buffer
		tc.style.Quota(&out, quota.Report{Accounts: []quota.Account{account}})
		if want := tc.style.qt().Projected + " 113%"; !strings.Contains(out.String(), want) {
			t.Errorf("want %q in %q", want, out.String())
		}
	}
}

func TestQuotaMoneyWallets(t *testing.T) {
	for _, tc := range []struct {
		source  string
		balance float64
		want    string
	}{
		{"native:deepseek", 12.50, "$12.50"},
		{"native:grok", 12.34, "$12.34"},
	} {
		var out bytes.Buffer
		Style{T: EN}.Quota(&out, quota.Report{Accounts: []quota.Account{{
			Source: tc.source, Credits: &quota.Credits{Unit: "money", Currency: "USD", Balance: &tc.balance},
		}}})
		if !strings.Contains(out.String(), tc.want) || strings.Contains(out.String(), "credits") {
			t.Errorf("%s: want %s, got %q", tc.source, tc.want, out.String())
		}
	}
}

func TestQuotaShowsUncappedMonthlyCredits(t *testing.T) {
	amount := 12.5
	for _, tc := range []struct {
		lang Text
		want string
	}{
		{EN, "  month credits 12.5"},
		{ZH, "  每月 点数 12.5"},
	} {
		var out bytes.Buffer
		Style{T: tc.lang}.Quota(&out, quota.Report{Accounts: []quota.Account{{
			Source: "codex", Windows: []quota.Window{{Kind: "monthly", Limit: "credits", UsedCredits: &amount}},
		}}})
		if !strings.Contains(out.String(), "\n"+tc.want+"\n") {
			t.Errorf("want standalone line %q, got %q", tc.want, out.String())
		}
	}
}

func TestD726_QuotaShowsUncappedSpend(t *testing.T) {
	zero := 0.0
	var out bytes.Buffer
	Style{T: EN}.Quota(&out, quota.Report{Accounts: []quota.Account{
		{Source: "claude-code", Plan: "Enterprise", Windows: []quota.Window{
			{Kind: "spend", Limit: "Extra usage", UsedUSD: &zero},
		}},
	}})
	for _, line := range strings.Split(out.String(), "\n") {
		if strings.Contains(line, "$0.00") && !strings.ContainsAny(line, "%/") && strings.Contains(line, "Extra usage") {
			return
		}
	}
	t.Fatalf("uncapped spend lacks a standalone amount: %q", out.String())
}
