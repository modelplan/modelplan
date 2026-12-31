// SPDX-License-Identifier: MIT
package main

import (
	"fmt"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestCockpitDisplayCoverageBeforeCaps(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.Local)
	view := k2View(now)
	const count = speed.RankCap + 1
	var models []digest.Model
	for i := range count {
		model := fmt.Sprintf("model-%d", i)
		models = append(models, digest.Model{ID: model, HarnessIDs: map[string][]string{"codex": {model}}})
		view.Ledger.Sessions = append(view.Ledger.Sessions,
			k2Session(fmt.Sprintf("%016x", i+1), "codex", k2X, model, "high", now, 10),
			k2Session(fmt.Sprintf("%016x", i+count+1), "codex", "", model, "high", now, 20))
	}
	groups := map[string][]wire.CockpitAccount{k2X: {}}
	legacy := cockpitUsage(view, k2Sources, groups, false, models, nil)
	if legacy.AccountingVersion != 0 || legacy.Today.OtherUnboundModels != 0 || (*legacy.Today.SubscriptionProjects)[0].OtherModels != 0 {
		t.Fatal("unnegotiated coverage reached a legacy client")
	}
	got := cockpitUsageOptions{coverage: true}.project(view, k2Sources, groups, false, models, nil)
	if got.AccountingVersion != 1 {
		t.Fatal("expected a versioned accounting basis")
	}
	for _, window := range []wire.CockpitUsageWindow{got.Today, got.Recent7d, got.Recent30d} {
		if window.Tokens.Total != 30*count || len(window.Sessions)+window.OtherSessions.Count != 2*count {
			t.Fatal("a cap changed the range total or session coverage")
		}
		if len(*window.SubscriptionProjects) != 1 || window.OtherSubscriptionProjects != 0 {
			t.Fatal("expected exactly one verified subscription")
		}
		scope := (*window.SubscriptionProjects)[0]
		if scope.SessionCount != count || len(scope.Projects)+scope.OtherProjects != count ||
			scope.Models == nil || scope.OtherModels == 0 || len(*scope.Models)+scope.OtherModels != count ||
			window.OtherUnboundModels == 0 || len(window.UnboundModels)+window.OtherUnboundModels != count {
			t.Fatal("an omitted session, project or model was lost")
		}
		var bound, unbound int64
		for _, binding := range *window.Bindings {
			if binding.SubscriptionRef == nil {
				unbound += binding.Tokens.Total
			} else {
				bound += binding.Tokens.Total
			}
		}
		if bound != 10*count || unbound != 20*count {
			t.Fatalf("expected disjoint contributions, got bound=%d unbound=%d", bound, unbound)
		}
	}
}
