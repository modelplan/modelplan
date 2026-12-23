// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestD726_D721_KiroResourceTypeSurvivesLabelAndOrderChanges(t *testing.T) {
	d := lcKiro(t)
	cache := t.TempDir()
	const prefix = `{"success":true,"data":{"planName":"KIRO PRO","billingCycleReset":"2026-11-01","usageBreakdowns":[`
	const credits = `{"resourceType":"CREDIT","displayName":"Monthly","used":11,"limit":10,
		"currentOveragesWithPrecision":2,"overageCapWithPrecision":4,"nextDateReset":"2026-11-02",
		"bonuses":[{"displayName":"Welcome","used":1,"limit":2,"expiresAt":"2026-10-27"}]}`
	const requests = `{"resourceType":"AGENTIC_REQUEST","displayName":"Monthly","used":2,"limit":10,"nextDateReset":"2026-11-03"}`
	type reading struct {
		ID, Label, Reset, Expiry string
		Remaining                float64
	}
	var asked []string // the methods each replay really sent to the fake Kiro
	replay := func(at time.Time, sample string) map[string]reading {
		t.Helper()
		bin, calls := fakeKiro(t, prefix+sample+`]}}`)
		t.Setenv("MODELPLAN_KIRO", bin)
		p := lcPaths(cache)
		if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeKiroRuntimeUsage, at); err != nil {
			t.Fatal(err)
		}
		log, _ := os.ReadFile(calls)
		asked = append(asked, string(log))
		out := lcObserveAt(p, "kiro", d.source, at)
		if out.rowsErr != nil || out.row == nil || len(out.row.Accounts) != 1 || out.account == nil {
			t.Fatalf("Kiro card unavailable: %+v", out)
		}
		got := map[string]reading{}
		for _, w := range out.row.Accounts[0].Windows {
			if w.LimitKey == "kiro_credits" || w.LimitKey == "kiro_agentic_requests" {
				if w.RemainingPercent == nil || w.ResetsAt == nil {
					t.Fatalf("Kiro row lacks a fact: %+v", w)
				}
				got[w.LimitKey] = reading{w.ID, w.Label.EN, w.ResetsAt.Format(time.DateOnly), "", *w.RemainingPercent}
			}
		}
		for _, w := range out.account.Windows {
			if w.Limit == "Overage" && w.ResetsAt != nil && w.UsedPercent != nil {
				got[w.Limit] = reading{Reset: w.ResetsAt.Format(time.DateOnly), Remaining: 100 - *w.UsedPercent}
			}
			// #2866: the bonus date used to be read as a reset here. It is the grant's expiry, and it must survive the
			// cache as one: no reset, and the date in ExpiresAt.
			if w.Limit == "Welcome" && w.ResetsAt == nil && w.ExpiresAt != nil && w.UsedPercent != nil {
				got[w.Limit] = reading{Expiry: w.ExpiresAt.Format(time.DateOnly), Remaining: 100 - *w.UsedPercent}
			}
		}
		return got
	}
	first := replay(d.at, credits+","+requests)
	second := replay(d.at.Add(NativeEvery), requests+","+credits)
	for i, log := range asked {
		if !strings.Contains(log, "initialize") || !strings.Contains(log, "_kiro/account/getUsage") {
			t.Fatalf("replay %d did not read Kiro again (a cached reading would also compare equal): %q", i+1, log)
		}
	}
	if len(asked) != 2 {
		t.Fatalf("expected two reads, got %d", len(asked))
	}
	if !reflect.DeepEqual(first, second) {
		t.Fatalf("pool identities changed with input order: %v / %v", first, second)
	}
	credit, request := first["kiro_credits"], first["kiro_agentic_requests"]
	if credit.ID == "" || request.ID == "" || credit.ID == request.ID || credit.Label == request.Label ||
		credit.Remaining != 10 || request.Remaining != 80 || credit.Reset != "2026-11-02" || request.Reset != "2026-11-03" ||
		first["Overage"].Remaining != 50 || first["Welcome"] != (reading{Expiry: "2026-10-27", Remaining: 50}) {
		t.Fatalf("resource identity, quota or reset lost: %+v", first)
	}
}

func TestD726_KiroDoesNotIdentifyAnUntypedPoolByItsName(t *testing.T) {
	const body = `{"data":{"usageBreakdowns":[{"displayName":"Credits","used":2,"limit":10}]}}`
	entry := parseKiro(json.RawMessage(body), now)
	if len(entry.Windows) != 1 || entry.Windows[0].Limit != "Usage" {
		t.Fatalf("a display name cannot establish the pool resource: %+v", entry.Windows)
	}
}
