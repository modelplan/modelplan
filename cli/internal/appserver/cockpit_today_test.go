// SPDX-License-Identifier: MIT
package appserver

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestCockpitTodayTotalsRequiresUniqueCurrentBinding(t *testing.T) {
	now := time.Date(2026, 11, 1, 12, 0, 0, 0, time.Local)
	account := quota.Account{Source: "codex", Subscription: &quota.Binding{Ref: "0123456789abcdef", Status: "verified", ObservedAt: now}}
	view := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Rows: []speed.PerfRow{{Day: now.Format("2006-01-02"), Source: "codex", ObservedRequests: 5, ObservedOutputTokens: 120, EligibleRequests: 5, EligibleOutputTokens: 100, GenMs: 2000}}}}
	got := CockpitTodayTotals([]quota.Account{account}, view)
	if len(got) != 1 || got[0].OutputTokens != 120 || got[0].GenerationTPS == nil || *got[0].GenerationTPS != 50 || got[0].BindingBasis != "source-wide-current-binding" {
		t.Fatalf("known totals: %#v", got)
	}
	other := account
	other.Subscription = &quota.Binding{Ref: "fedcba9876543210", Status: "verified", ObservedAt: now}
	if got := CockpitTodayTotals([]quota.Account{account, other}, view); len(got) != 0 {
		t.Fatalf("ambiguous source attributed: %#v", got)
	}
	other.Subscription = nil
	if got := CockpitTodayTotals([]quota.Account{account, other}, view); len(got) != 0 {
		t.Fatalf("unverified account attributed: %#v", got)
	}
	other = account
	other.Stale = true
	if got := CockpitTodayTotals([]quota.Account{other}, view); len(got) != 0 {
		t.Fatalf("stale account attributed: %#v", got)
	}
	view.Ledger.Rows[0].EligibleRequests = 4
	got = CockpitTodayTotals([]quota.Account{account}, view)
	if len(got) != 1 || got[0].GenerationTPS != nil {
		t.Fatalf("insufficient samples: %#v", got)
	}
	view.Recording = false
	if got := CockpitTodayTotals([]quota.Account{account}, view); len(got) != 0 {
		t.Fatalf("recording off: %#v", got)
	}
	view.Recording = true
	view.Ledger.Rows = nil
	if got := CockpitTodayTotals([]quota.Account{account}, view); len(got) != 0 {
		t.Fatalf("empty ledger: %#v", got)
	}
}

func TestCockpitTodayAttributesZCodeButNeverGenericOpenCodeToGo(t *testing.T) {
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.Local)
	day := now.Format("2006-01-02")
	zai := quota.Account{Source: "native:zai", Subscription: &quota.Binding{Ref: "0123456789abcdef", Status: "verified", ObservedAt: now}}
	oc := quota.Account{Source: "native:opencodego", Subscription: &quota.Binding{Ref: "fedcba9876543210", Status: "verified", ObservedAt: now}}
	view := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Rows: []speed.PerfRow{
		{Day: day, Source: "zcode", ObservedRequests: 5, ObservedOutputTokens: 120},
		{Day: day, Source: "opencode", ObservedRequests: 3, ObservedOutputTokens: 60},
	}}}
	got := CockpitTodayTotals([]quota.Account{zai, oc}, view)
	refs := map[string]string{}
	for _, g := range got {
		refs[g.Source] = g.SubscriptionRef
	}
	if len(got) != 1 || refs["zcode"] != "0123456789abcdef" || refs["opencode"] != "" {
		t.Fatalf("zcode must be attributed and generic opencode rows must stay off the Go subscription: %#v", got)
	}
}

func TestCockpitTodayDoesNotInventZeroWithoutAnObservedRequest(t *testing.T) {
	now := time.Date(2026, 11, 1, 12, 0, 0, 0, time.Local)
	account := quota.Account{Source: "codex", Subscription: &quota.Binding{Ref: "0123456789abcdef", Status: "verified", ObservedAt: now}}
	view := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Rows: []speed.PerfRow{{Day: now.Format("2006-01-02"), Source: "codex"}}}}
	if got := CockpitTodayTotals([]quota.Account{account}, view); len(got) != 0 {
		t.Fatalf("unobserved zero presented as known: %#v", got)
	}
	view.Ledger.Rows[0].ObservedRequests = 1
	got := CockpitTodayTotals([]quota.Account{account}, view)
	if len(got) != 1 || got[0].OutputTokens != 0 || got[0].GenerationTPS != nil {
		t.Fatalf("observed zero lost: %#v", got)
	}
}

func TestCockpitTodayUsesAllTokenBucketsAndIndependentSpeed(t *testing.T) {
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.Local)
	total := int64(33900000)
	account := quota.Account{Source: "codex", Subscription: &quota.Binding{Ref: "0123456789abcdef", Status: "verified", ObservedAt: now}}
	view := speed.PerfView{OK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{
		Rows:      []speed.PerfRow{{Day: now.Format("2006-01-02"), Source: "codex", ObservedRequests: 5, ObservedOutputTokens: 29000, EligibleRequests: 5, EligibleOutputTokens: 132, GenMs: 2000}},
		UsageRows: []speed.PerfRow{{Day: now.Format("2006-01-02"), Source: "codex", TokenKinds: speed.TokenKinds{TotalTokens: &total}, ObservedRequests: 10, ObservedOutputTokens: 45000}},
	}}
	got := CockpitTodayTotals([]quota.Account{account}, view)
	if len(got) != 1 || got[0].TotalTokens == nil || *got[0].TotalTokens != total || got[0].OutputTokens != 45000 || got[0].GenerationTPS == nil || *got[0].GenerationTPS != 66 {
		t.Fatalf("total, output and speed mixed: %+v", got)
	}
}
