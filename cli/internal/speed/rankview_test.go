package speed

import (
	"fmt"
	"math"
	"testing"
	"time"
)

func TestUsageRowCapKeepsRunningSessions(t *testing.T) {
	utc(t)
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	var sessions []PerfSession
	var live []LiveRecord
	for i, tokens := range []int64{100, 80, 20, 10} {
		ref := fmt.Sprintf("%016x", i+1)
		sessions = append(sessions, PerfSession{Ref: ref, Key: ref, Source: "codex", ProjectRef: ref,
			ProjectKind: KindRepo, ProjectRule: projectRule, LastAt: now,
			Days: []SessionDay{usageDay(day(now), "sol", tokens, tokens, tokens, tokens)}})
		if i >= 2 {
			live = append(live, LiveRecord{Ref: ref, Source: "codex", Running: true, LastAt: now})
		}
	}
	v := PerfView{OK: true, Recording: true, Now: now, Ledger: PerfLedger{Sessions: sessions, Live: live}}
	for _, tc := range []struct {
		limit      int
		want       []int
		otherTotal int64
	}{
		{3, []int{0, 2, 3}, 320},
		{2, []int{2, 3}, 720},
		{1, []int{2}, 760},
	} {
		t.Run(fmt.Sprint(tc.limit), func(t *testing.T) {
			u := v.UsageCapped(fixedPricer(), tc.limit)
			for _, w := range []UsageWindow{u.Today, u.Recent7d, u.Recent30d} {
				if len(w.SessionRows) != tc.limit || w.OtherSessions.Count != len(sessions)-tc.limit || w.Sessions != len(sessions) {
					t.Fatalf("unexpected session counts: listed %d, other %d, total %d", len(w.SessionRows), w.OtherSessions.Count, w.Sessions)
				}
				if w.OtherSessions.Tokens.Total != tc.otherTotal {
					t.Errorf("other tokens = %d, want %d", w.OtherSessions.Tokens.Total, tc.otherTotal)
				}
				tokens, cost, share := w.OtherSessions.Tokens, w.OtherSessions.Cost, w.OtherSessions.Share
				for i, row := range w.SessionRows {
					want := tc.want[i]
					if row.Ref != sessions[want].Ref || row.Running != (want >= 2) {
						t.Errorf("row %d = %s (running %v), want %s (running %v)", i, row.Ref, row.Running, sessions[want].Ref, want >= 2)
					}
					tokens.merge(row.Tokens)
					cost.merge(row.Cost)
					share += row.Share
				}
				cost.settle()
				if tokens != w.Total || cost.State != w.Cost.State || cost.USD == nil || w.Cost.USD == nil ||
					math.Abs(*cost.USD-*w.Cost.USD) > 1e-9 || math.Abs(share-1) > 1e-9 {
					t.Errorf("listed and other rows do not sum to the window: tokens %+v, cost %+v, share %v", tokens, cost, share)
				}
				for i, row := range w.ProjectRows {
					if row.Ref != sessions[i].ProjectRef {
						t.Errorf("project %d = %s, want %s", i, row.Ref, sessions[i].ProjectRef)
					}
				}
			}
		})
	}
}
