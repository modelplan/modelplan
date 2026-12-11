// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestD707NativeRefreshToCard(t *testing.T) {
	for _, tc := range []struct {
		id, scope, route string
		setup            func(*testing.T) lcDriver
		fault            lcFault
	}{
		{"claude", consent.ScopeClaudeAccountUsageSavedLogin, "saved-login", lcManaged("claude"), lcHTTP5xx},
		{"antigravity", consent.ScopeAntigravityRuntimeUsage, "loopback", lcAntigravityFlags(""), lcHTTP5xx},
		{"kiro", consent.ScopeKiroRuntimeUsage, "acp", lcKiro, lcRPCError},
		{"copilot", consent.ScopeCopilotRuntimeUsage, "stdio", lcCopilot, lcRPCError},
	} {
		t.Run(tc.id, func(t *testing.T) {
			driver := tc.setup(t)
			t.Cleanup(lcRestart)
			cache := t.TempDir()
			if err := blackbox.Enable(cache); err != nil {
				t.Fatal(err)
			}
			paths := func() Paths { return lcPaths(cache) }
			refresh := func(at time.Time, manual bool) {
				t.Helper()
				lcElapse()
				ctx := context.Background()
				if manual {
					ctx = WithManualRefresh(ctx)
				}
				if err := ExecuteScopeRefresh(ctx, paths(), tc.scope, at); err != nil {
					t.Fatal(err)
				}
			}
			card := func(at time.Time) *rows.Row {
				p := paths()
				in := consent.Capture().RowsInput(at)
				in.Catalogue = []rows.CatalogueEntry{{ToolID: tc.id, Detected: true, ReaderExists: true, Status: "detected"}}
				AppendManagedRows(&in, p)
				AppendReportRows(&in, ReadPermitted(p, at), false)
				projection := rows.Build(in)
				if err := rows.Validate(in, projection); err != nil {
					t.Fatal(err)
				}
				for i := range projection.Rows {
					if projection.Rows[i].ID == tc.id {
						return &projection.Rows[i]
					}
				}
				return nil
			}
			refresh(driver.at, false)
			first := card(driver.at)
			if first == nil || len(first.Accounts) != 1 || len(first.Accounts[0].Windows) == 0 {
				t.Fatalf("good reply did not reach the card: %+v", first)
			}
			count := len(first.Accounts[0].Windows)
			records := blackbox.Records(cache, time.Now())
			if len(records) != 1 || records[0].Provider != tc.id || records[0].Route != tc.route || records[0].Card != "fresh" || records[0].CardWindows != count {
				t.Errorf("fresh card should have one round for %s: %+v", tc.route, records)
			}
			driver.fault(tc.fault)
			failedAt := driver.at.Add(NativeEvery)
			refresh(failedAt, false)
			retained := card(failedAt)
			if retained == nil || len(retained.Accounts) != 1 || len(retained.Accounts[0].Windows) != count || retained.Accounts[0].ValueState != rows.ValueStateRetained || retained.Accounts[0].ObservedAt == nil || !retained.Accounts[0].ObservedAt.Equal(driver.at) {
				t.Errorf("failed read changed the captured quota: %+v", retained)
			}
			driver.fault("")
			early := failedAt.Add(10 * time.Second)
			refresh(early, true)
			manualAt := failedAt.Add(5 * time.Minute)
			plan, err := PlanScopeRefresh(paths(), tc.scope, early)
			if err != nil || !plan.Admitted || !plan.BudgetKnown || plan.ManualAt == nil || plan.Deadline(true).After(manualAt) || !plan.At.After(manualAt) {
				t.Errorf("manual deadline must bypass only local backoff: %+v %v", plan, err)
			}
			refresh(manualAt, true)
			recovered := card(manualAt)
			if recovered == nil || len(recovered.Accounts) != 1 || len(recovered.Accounts[0].Windows) != count || recovered.Accounts[0].ObservedAt == nil || !recovered.Accounts[0].ObservedAt.Equal(manualAt) {
				t.Errorf("eligible manual refresh did not reach the source: %+v", recovered)
			}
			records = blackbox.Records(cache, time.Now())
			if len(records) != 4 || records[1].Cache != "kept_last_good" || records[1].CardWindows != count || records[2].Skip == "" || records[3].Skip != "" || records[3].Trigger != "manual" || records[3].Card != "fresh" {
				t.Errorf("rounds should show keep, spacing skip, and manual recovery: %+v", records)
			}
			driver.fault(lcEmpty)
			emptyAt := manualAt.Add(NativeEvery)
			refresh(emptyAt, false)
			empty := card(emptyAt)
			if empty == nil || len(empty.Accounts) != 1 || len(empty.Accounts[0].Windows) != count || empty.Accounts[0].ValueState != rows.ValueStateRetained || empty.Accounts[0].ObservedAt == nil || !empty.Accounts[0].ObservedAt.Equal(manualAt) {
				t.Errorf("empty reply changed the last-good card: %+v", empty)
			}
			odd := lastRecord(t, cache)
			if !odd.Empty || odd.Cache != "kept_last_good" || odd.Card != "stale" || odd.CardWindows != count || len(odd.Responses) == 0 || odd.Responses[0].Shape == nil {
				t.Errorf("empty result and retained card must share a round: %+v", odd)
			}
			assertRingClean(t, cache, "d707-private-account")
			for _, w := range first.Accounts[0].Windows {
				if w.ResetsAt == nil {
					continue
				}
				after := card(*w.ResetsAt)
				if after != nil {
					for _, account := range after.Accounts {
						for _, visible := range account.Windows {
							if visible.ResetsAt != nil && !visible.ResetsAt.After(*w.ResetsAt) {
								t.Errorf("window survived its reset: %+v", visible)
							}
						}
					}
				}
				break
			}
			productionConsent(t, tc.id, false)
			if revoked := card(emptyAt); revoked != nil {
				for _, account := range revoked.Accounts {
					if len(account.Windows) != 0 {
						t.Fatalf("revoked consent kept windows on the card: %+v", revoked)
					}
				}
			}
		})
	}
}

func TestD707ClaudeManualHonorsServerHold(t *testing.T) {
	p := claudeTestPaths(t)
	status := http.StatusOK
	calls := []string{}
	claudeTestServer(t, &status, &calls)
	refresh := func(at time.Time, manual bool) {
		t.Helper()
		ctx := context.Background()
		if manual {
			ctx = WithManualRefresh(ctx)
		}
		if err := ExecuteScopeRefresh(ctx, p, consent.ScopeClaudeAccountUsageSavedLogin, at); err != nil {
			t.Fatal(err)
		}
	}
	refresh(claudeTestNow, false)
	status = http.StatusTooManyRequests
	failedAt := claudeTestNow.Add(NativeEvery)
	refresh(failedAt, false)
	hits := len(calls)
	var retryAfter = failedAt.Add(2 * time.Hour) // Retry-After on the fixture server
	plan, err := PlanScopeRefresh(p, consent.ScopeClaudeAccountUsageSavedLogin, failedAt)
	if err != nil || !plan.Admitted || !plan.BudgetKnown || !plan.Deadline(true).Equal(retryAfter) {
		t.Fatalf("server hold must reach the desktop refresh plan: %+v %v", plan, err)
	}
	refresh(failedAt.Add(5*time.Minute), true)
	if len(calls) != hits {
		t.Fatal("manual retry bypassed the server's hold")
	}
	status = http.StatusOK
	refresh(retryAfter, true)
	if len(calls) <= hits {
		t.Fatal("manual retry did not run when the hold ended")
	}
}

func TestD707KiroExpiredReplyDoesNotRenewCapture(t *testing.T) {
	driver := lcKiro(t)
	cache := t.TempDir()
	paths := func() Paths { return lcPaths(cache) }
	refresh := func(at time.Time) {
		t.Helper()
		if err := ExecuteScopeRefresh(context.Background(), paths(), consent.ScopeKiroRuntimeUsage, at); err != nil {
			t.Fatal(err)
		}
	}
	refresh(driver.at)
	good := replayAccount(ReadPermitted(paths(), driver.at), driver.source)
	if good == nil || len(good.Windows) != 2 {
		t.Fatalf("initial quota = %+v", good)
	}
	expired, _ := fakeKiro(t, `{"success":true,"data":{"billingCycleReset":"2026-10-13","usageBreakdowns":[{"used":1,"limit":2}]}}`)
	t.Setenv("MODELPLAN_KIRO", expired)
	later := driver.at.Add(NativeEvery)
	refresh(later)
	got := replayAccount(ReadPermitted(paths(), later), driver.source)
	if got == nil || !got.Stale || !got.ObservedAt.Equal(good.ObservedAt) || len(got.Windows) != len(good.Windows) {
		t.Fatalf("expired reply changed the last-good quota: %+v", got)
	}
}
