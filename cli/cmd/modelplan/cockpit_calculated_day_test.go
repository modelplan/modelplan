// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// AUD-02: a cockpit reply names the local calendar day its "today" was counted on, so a client that shows the reply
// again on another day does not call it today's. It is the day Go counted by: local, not UTC, after a change of time
// zone the new zone's, and one day for the whole reply even when midnight passes while it is built.
func TestCockpitReplyNamesTheLocalDayItCounted(t *testing.T) {
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	zone := func(name string) *time.Location {
		loc, err := time.LoadLocation(name)
		if err != nil {
			t.Fatal(err)
		}
		return loc
	}
	losAngeles, tokyo := zone("America/Los_Angeles"), zone("Asia/Tokyo")
	late := time.Date(2026, 12, 14, 23, 59, 59, 0, losAngeles) // 07:59:59 UTC and 16:59:59 in Tokyo on the 15th
	for name, tc := range map[string]struct {
		zone    *time.Location
		crossAt int // this reading of the clock and every later one is one second on; 0: it stands still
		day     string
		tokens  int64
	}{
		"a second before midnight":                {zone: losAngeles, day: "2026-12-14", tokens: 14},
		"the same instant in another time zone":   {zone: tokyo, day: "2026-12-15", tokens: 15},
		"midnight passes before the history":      {zone: losAngeles, crossAt: 3, day: "2026-12-15", tokens: 15},
		"midnight passes after the history":       {zone: losAngeles, crossAt: 4, day: "2026-12-15", tokens: 15},
		"midnight passed before the reply begins": {zone: losAngeles, crossAt: 1, day: "2026-12-15", tokens: 15},
	} {
		t.Run(name, func(t *testing.T) {
			readings := 0
			time.Local, cockpitHistoryNow = tc.zone, func() time.Time {
				if readings++; tc.crossAt > 0 && readings >= tc.crossAt {
					return late.Add(time.Second)
				}
				return late
			}
			t.Setenv("HOME", t.TempDir())
			t.Setenv("MODELPLAN_READERS", "automatic")
			t.Setenv("MODELPLAN_HISTORY", "")
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				s.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			state, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			row := func(day string, output int64) speed.PerfRow {
				return speed.PerfRow{GrantEpoch: &speed.GrantEpoch{StoreEpoch: state.StoreEpoch}, Day: day, Source: "codex", Model: "gpt-5.3",
					ObservedRequests: 1, ObservedOutputTokens: output, EligibleRequests: 1, EligibleOutputTokens: output, GenMs: 1000}
			}
			cache, ref := t.TempDir(), "0123456789abcdef"
			ledger := speed.PerfLedger{SchemaVersion: 1, Since: late.AddDate(0, 0, -40), Rows: []speed.PerfRow{row("2026-12-14", 14), row("2026-12-15", 15)}}
			ledger.Sessions = boundFixtureSessions(ledger.Rows, map[string]string{"codex": ref})
			writeHistoryLedger(t, cache, ledger)
			view := appserver.View{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory},
				Projection:  rows.Projection{RowsVersion: rows.Version, Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{{SubscriptionRef: &ref}}}}},
				QuotaReport: quota.Report{Accounts: []quota.Account{{Source: "codex", Subscription: &quota.Binding{Ref: ref, Status: "verified", ObservedAt: late.Add(-30 * time.Minute)}}}}}
			source := sharedCockpit{backend: cockpitViewBackend{view: view}, cache: cache}
			admission, err := source.AdmitCockpit(context.Background(), view.Stamp)
			if err != nil {
				t.Fatal(err)
			}
			data, err := source.ReadCockpit(appserver.WithCockpitHistoryForTest(context.Background()), admission)
			if err != nil || data.History == nil || len(data.History.Subscriptions) != 1 {
				t.Fatalf("reply = %+v (%v)", data, err)
			}
			today := data.History.Subscriptions[0].Usage.Today
			if data.CalculatedOn != tc.day || today.State != "measured" || today.Tokens != tc.tokens {
				t.Fatalf("counted on %q with today = %+v, want %s and %d tokens", data.CalculatedOn, today, tc.day, tc.tokens)
			}
			plain, err := source.ReadCockpit(context.Background(), admission)
			if b, _ := json.Marshal(plain); err != nil || strings.Contains(string(b), "calculatedOn") {
				t.Fatalf("a client without details and history got a day: %s (%v)", b, err)
			}
		})
	}
}
