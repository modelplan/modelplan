// SPDX-License-Identifier: MIT
package main

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Equal use: the model whose current effort is the recommended one (the key's ★) leads, then subscription order.
// k2Digest recommends high for alpha and charlie, and medium for bravo.
func TestK2EqualUseListsTheRecommendedLevelFirstThenSubscriptionOrder(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	large, small := k2Tokens(t)
	newer, older := now.Add(-time.Hour), now.Add(-2*time.Hour)
	const one, two = "1000000000000001", "1000000000000002"
	cases := []struct {
		name, firstSub, firstEffort, secondSub, secondEffort string
		firstTokens, secondTokens                            int64
		order, want                                          []string
	}{
		{"recommended beats newer", k2X, "xhigh", k2X, "medium", large, large, []string{k2X}, []string{"bravo", "alpha"}},
		{"recommended beats subscription order", k2X, "xhigh", k2Y, "medium", large, large, []string{k2X, k2Y}, []string{"bravo", "alpha"}},
		{"subscription order, neither recommended", k2X, "xhigh", k2Y, "low", large, large, []string{k2Y, k2X}, []string{"bravo", "alpha"}},
		{"subscription order, both recommended", k2X, "high", k2Y, "medium", large, large, []string{k2Y, k2X}, []string{"bravo", "alpha"}},
		{"no subscription comes last", "", "xhigh", k2Y, "low", large, large, []string{k2Y}, []string{"bravo", "alpha"}},
		{"more use still leads", k2X, "xhigh", k2X, "medium", large, small, []string{k2X}, []string{"alpha", "bravo"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			v := k2View(now,
				k2Session(one, "codex", c.firstSub, "alpha-alias", c.firstEffort, newer, c.firstTokens),
				k2Session(two, "codex", c.secondSub, "bravo-alias", c.secondEffort, older, c.secondTokens))
			v.Ledger.Live = nil
			for _, s := range v.Ledger.Sessions {
				effort := s.Days[0].Effort
				v.Ledger.Live = append(v.Ledger.Live, k2Live(s.Ref, s.SubscriptionRef, s.Days[0].Model, effort, s.LastAt))
			}
			got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil, c.order...)
			k2Order(t, k2Scope(t, got.Today, "all"), c.want...)
		})
	}
}

func TestK2SubscriptionOrderFollowsTheProjectionRows(t *testing.T) {
	x, y := k2X, k2Y
	got := cockpitSubscriptionOrder(rows.Projection{Rows: []rows.Row{
		{Accounts: []rows.Account{{SubscriptionRef: &y}, {}}},
		{Accounts: []rows.Account{{SubscriptionRef: &x}, {SubscriptionRef: &y}}},
	}})
	if !slices.Equal(got, []string{k2Y, k2X}) {
		t.Fatalf("order %v", got)
	}
}

// otherModels counts measured models only, so a cut live list has to say the result is truncated.
func TestK2CutLiveListSaysTruncated(t *testing.T) {
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.Local)
	for _, c := range []struct {
		live int
		want bool
	}{{cockpitComparisonModels, false}, {cockpitComparisonModels + 1, true}} {
		v := k2View(now)
		for i := range c.live {
			v.Ledger.Live = append(v.Ledger.Live, k2Live(fmt.Sprintf("%016x", i+1), k2X, fmt.Sprintf("Unlisted Model %02d", i), "high", now.Add(-time.Hour)))
		}
		got := cockpitComparisons(v, k2Digest(), k2Sources, k2Verified, nil)
		scope := k2Scope(t, got.Today, k2X)
		if got.Truncated != c.want || scope.OtherModels != 0 || len(scope.LiveModels) != cockpitComparisonModels {
			t.Fatalf("%d live models: truncated %t, %d listed, %d other", c.live, got.Truncated, len(scope.LiveModels), scope.OtherModels)
		}
	}
}
