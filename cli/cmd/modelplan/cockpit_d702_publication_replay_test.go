// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func TestD702CockpitPublicationReplay(t *testing.T) {
	var sample struct {
		Clock, CheckedAt time.Time
		NextPrice        json.RawMessage
		Publication      json.RawMessage
	}
	body, err := os.ReadFile("../../../testdata/d702-publication-replay.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(body, &sample); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := sample.Clock
	oldNow := cockpitHistoryNow
	cockpitHistoryNow = func() time.Time { return now }
	t.Cleanup(func() { cockpitHistoryNow = oldNow })
	input, zero := int64(1_000_000), int64(0)
	writeHistoryLedger(t, st.Dir, speed.PerfLedger{SchemaVersion: 2, Since: now.Add(-time.Hour), Rows: []speed.PerfRow{
		{Day: now.Local().Format("2006-01-02"), Source: "codex", Model: "d702-model", ObservedRequests: 1,
			GrantEpoch: &speed.GrantEpoch{StoreEpoch: state.StoreEpoch}, TokenKinds: speed.TokenKinds{InputTokens: &input, CacheReadTokens: &zero, CacheWriteTokens: &zero}},
	}})
	load := func() (*digest.Digest, error) {
		d, _, err := publication.LoadShared(st)
		return d, err
	}
	backend, err := appserver.NewSharedBackend(appserver.SharedConfig{
		Offline: true, ResetPublication: load,
		Detect:  func() detect.Report { return detect.Report{} },
		Paths:   func(a consent.Admission) quota.Paths { return quota.Paths{Cache: st.Dir, Admission: &a} },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	save := func(client json.RawMessage, checked time.Time) {
		t.Helper()
		f := newPublicationFixture(t, func(envelope map[string]json.RawMessage) { envelope["data"] = client })
		saveFixture(t, st, f, store.State{CheckedAt: checked})
	}
	save(sample.Publication, sample.CheckedAt)

	ref := "0123456789abcdef"
	projection := rows.Projection{Rows: []rows.Row{{ID: "zai", Kind: rows.KindTool, Consent: rows.ConsentAllowed,
		Accounts: []rows.Account{{ValueState: rows.ValueStateRetained, SubscriptionRef: &ref}}}}}
	check := func(wantUSD float64, wantPriceDate string, wantStale bool) {
		t.Helper()
		d, err := load()
		if err != nil {
			t.Fatal(err)
		}
		pub := selectCockpitPublication(d, projection, nil)
		if pub == nil || len(pub.Models) != 1 || pub.Models[0].Recommended != "high" {
			t.Errorf("retained subscription lost its published model or recommendation: %+v", pub)
		} else if efforts := pub.Models[0].Efforts; len(efforts) != 2 || !efforts[0].Star || efforts[0].Ability == nil || *efforts[0].Ability != 42 || efforts[1].Star {
			t.Errorf("published star or ability changed: %+v", efforts)
		}
		windows := advise.Windows(d, advise.WindowFilter{Provider: "zai", Plan: "zhipu-global-max"}, now)
		if len(windows) != 1 || len(windows[0].Series) != 1 {
			t.Fatalf("published peak scope changed: %+v", windows)
		}
		series := windows[0].Series[0]
		if series.Now.Multiplier == nil || *series.Now.Multiplier != 3 || series.Next == nil || series.Next.Multiplier == nil || *series.Next.Multiplier != 1 {
			t.Errorf("peak override did not take precedence then return to base: %+v", series)
		}

		view, err := backend.Get(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		got, err := (sharedCockpit{cache: st.Dir}).cockpitHistory(context.Background(), view,
			queries.CockpitAdmission{Stamp: view.Stamp, Scopes: []string{consent.ScopeCodexLocalHistory}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		c := got.Cost
		if c == nil || c.PricesAsOf == nil || *c.PricesAsOf != wantPriceDate || len(c.Daily) != 1 || c.Daily[0].EstimatedUsd != wantUSD {
			t.Fatalf("cost = %+v, want $%g from price dated %s", c, wantUSD, wantPriceDate)
		}
		raw, _ := json.Marshal(c)
		var freshness struct {
			PublicationStale *bool `json:"publicationStale"`
		}
		if err := json.Unmarshal(raw, &freshness); err != nil || freshness.PublicationStale == nil || *freshness.PublicationStale != wantStale {
			t.Errorf("cost freshness = %s; want publicationStale=%t", raw, wantStale)
		}
	}
	check(1, "2026-11-18", true)

	// The newer tariff exists in the fixture while the app is offline. The old
	// amount and its provenance survive until a newer verified cache arrives.
	var next struct {
		Models []map[string]json.RawMessage `json:"models"`
	}
	if err := json.Unmarshal(sample.Publication, &next); err != nil {
		t.Fatal(err)
	}
	next.Models[0]["price"] = sample.NextPrice
	models, err := json.Marshal(next.Models)
	if err != nil {
		t.Fatal(err)
	}
	var updated map[string]json.RawMessage
	if err := json.Unmarshal(sample.Publication, &updated); err != nil {
		t.Fatal(err)
	}
	updated["models"] = models
	client, err := json.Marshal(updated)
	if err != nil {
		t.Fatal(err)
	}
	save(client, now)
	check(3, "2026-11-21", false)
}
