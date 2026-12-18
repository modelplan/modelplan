// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/provider"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

const surfaceSubscription = "0123456789abcdef"
const surfaceSession = "1234567890abcdef"

type providerSurfaceWire struct {
	History        wire.CockpitHistory            `json:"history"`
	RecentSessions []wire.CockpitRecentSession    `json:"recentSessions"`
	Comparisons    *wire.CockpitEffortComparisons `json:"comparisons"`
	Publication    *wire.CockpitPublication       `json:"publication"`
}

// The browser uses the cockpit producer's actual history and session JSON for these cases.
// Regenerate from cli with MODELPLAN_UPDATE_PROVIDER_SURFACES=1 go test ./cmd/modelplan -run '^TestProviderSurfaceWire$'.
func TestProviderSurfaceWire(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return now }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })

	const fixturePath = "../../../desktop/tests/cockpit/fidelity/provider-surfaces.json"
	body, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var providers []struct {
		Source, VendorKey, Model, ModelName string
	}
	if err := json.Unmarshal(body, &providers); err != nil {
		t.Fatal(err)
	}
	samples := map[string]providerSurfaceWire{}
	for _, tc := range []struct {
		name, source, scope string
		bound               bool
	}{
		{"zcode-bound", "zcode", consent.ScopeZaiLocalHistory, true},
		{"zcode-unbound", "zcode", consent.ScopeZaiLocalHistory, false},
		{"codex-bound", "codex", consent.ScopeCodexLocalHistory, true},
		{"codex-unbound", "codex", consent.ScopeCodexLocalHistory, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			publication := k2Digest()
			publication.PublishedAt = now.AddDate(0, 0, -1).Format(time.RFC3339)
			publication.Models = publication.Models[:1]
			model := &publication.Models[0]
			model.ID = ""
			for _, provider := range providers {
				if provider.Source == tc.source {
					model.ID, model.Name, model.DeveloperID = provider.Model, provider.ModelName, provider.VendorKey
					break
				}
			}
			if model.ID == "" {
				t.Fatalf("no publication fixture in %s for %s", fixturePath, tc.source)
			}
			model.HarnessIDs = nil
			model.Price = &digest.Price{Input: 1, Output: 2}
			testenv.IsolateHome(t)
			t.Setenv("MODELPLAN_READERS", "automatic")
			t.Setenv("MODELPLAN_HISTORY", "")
			t.Setenv("MODELPLAN_ZCODE_DB", "")
			if err := consent.Change(consent.Path(), func(state *consent.State) error {
				state.Scopes[tc.scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion,
					ReaderID: "native:" + tc.source, Backend: "native", At: now.AddDate(0, 0, -31)}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			admission := consent.Capture()
			home, _ := os.UserHomeDir()
			cache := t.TempDir()
			ledger := speed.PerfLedger{SchemaVersion: 2, Since: now.AddDate(0, 0, -31), Rows: []speed.PerfRow{}}
			ref := ""
			if tc.bound {
				ref = surfaceSubscription
			}
			at := now.Add(-5 * time.Minute)
			if tc.source == "zcode" {
				writeHistoryLedger(t, cache, ledger)
				observeProviderSurfaceZCode(t, cache, home, model.ID, ref, at, now)
				var ok bool
				ledger, ok = speed.LoadPerf(cache)
				if !ok || len(ledger.Sessions) != 1 {
					t.Fatal("expected exactly one recorded synthetic ZCode session")
				}
				if session := ledger.Sessions[0]; session.SubscriptionRef != ref || session.Unbound == tc.bound {
					t.Fatal("ZCode recorded the wrong account binding")
				}
				// ZCode assigns random session references. Use a fixed opaque reference so the
				// browser snapshot can be compared byte for byte across runs.
				ledger.Sessions[0].Ref = surfaceSession
			} else {
				input, zero := int64(9000), int64(0)
				kinds := speed.TokenKinds{InputTokens: &input, CacheReadTokens: &zero, CacheWriteTokens: &zero}
				day := now.Format(time.DateOnly)
				grant := &speed.GrantEpoch{StoreEpoch: admission.Fence().StoreEpoch}
				ledger.Rows = []speed.PerfRow{{GrantEpoch: grant, Source: tc.source, Day: day, Model: model.ID,
					TokenKinds: kinds, ObservedRequests: 1, ObservedOutputTokens: 300}}
				ledger.Sessions = []speed.PerfSession{{GrantEpoch: grant, Source: tc.source, Ref: surfaceSession,
					SubscriptionRef: ref, FirstAt: at, LastAt: at.Add(time.Minute),
					Days: []speed.SessionDay{{Day: day, Model: model.ID, Kinds: &kinds, ObservedRequests: 1, ObservedOutputTokens: 300}}}}
			}
			writeHistoryLedger(t, cache, ledger)
			view := appserver.View{
				PublicModels:    publication.Models,
				PublicCheckedAt: now,
				QuotaReport: quota.Report{Accounts: []quota.Account{{Source: tc.source,
					Subscription: &quota.Binding{Ref: surfaceSubscription, Status: "verified", ObservedAt: at}}}},
			}
			fence := admission.Fence()
			history, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, queries.CockpitAdmission{
				Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}, Scopes: []string{tc.scope},
			}, map[string][]wire.CockpitAccount{surfaceSubscription: {}})
			if err != nil {
				t.Fatal(err)
			}
			sessions := cockpitRecentSessions(ledger.Sessions, map[string]bool{tc.scope: true}, map[string]string{tc.source: tc.scope},
				map[string]*wire.CockpitSubscriptionDetails{surfaceSubscription: {}}, false, view.PublicModels, now)
			if history.Usage == nil || len(history.Usage.Today.Sessions) != 1 || len(sessions) != 1 {
				t.Fatal("session did not reach both cockpit producers")
			}
			for _, window := range []wire.CockpitUsageWindow{history.Usage.Today, history.Usage.Recent7d, history.Usage.Recent30d} {
				if window.Bindings == nil || len(*window.Bindings) != 1 {
					t.Fatalf("missing explicit binding for %s: %+v", tc.name, window.Bindings)
				}
				binding := (*window.Bindings)[0]
				if binding.Source != tc.source || binding.Tokens.Total != 9300 || binding.Sessions != 1 {
					t.Fatalf("binding sums: %+v", binding)
				}
				if tc.bound && (binding.State != "bound" || binding.SubscriptionRef == nil || *binding.SubscriptionRef != ref || binding.Reason != "") || !tc.bound && (binding.State != "unbound" || binding.SubscriptionRef != nil || binding.Reason != "signed_out_at_read") {
					t.Fatalf("binding state: %+v", binding)
				}
			}
			for _, got := range []*string{history.Usage.Today.Sessions[0].SubscriptionRef, sessions[0].SubscriptionRef} {
				if tc.bound && (got == nil || *got != ref) || !tc.bound && got != nil {
					t.Fatalf("wrong wire account binding for %s", tc.name)
				}
			}
			if history.Cost == nil || len(history.Cost.Models.Today) != 1 ||
				history.Cost.Models.Today[0].Model != model.ID || len(history.Subscriptions) != 1 {
				t.Fatal("source-wide model usage did not reach the currently verified subscription")
			}
			perf := speed.PerfView{Ledger: ledger, OK: true, Recording: true, Now: now}
			comparisons := cockpitComparisons(perf, publication, map[string]bool{tc.source: true}, map[string]bool{surfaceSubscription: true})
			published := materializeCockpitPublication(publication, []*digest.Model{model}, false)
			if comparisons == nil || published == nil {
				t.Fatal("publication or model comparisons did not reach the cockpit wire")
			}
			samples[tc.name] = providerSurfaceWire{History: history, RecentSessions: sessions, Comparisons: comparisons, Publication: published}
		})
	}
	if t.Failed() || len(samples) != 4 {
		return
	}
	body, err = json.MarshalIndent(samples, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	body = append(body, '\n')
	path := "../../../desktop/tests/shared/provider-surfaces.json"
	if os.Getenv("MODELPLAN_UPDATE_PROVIDER_SURFACES") == "1" {
		if err := os.WriteFile(path, body, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, body) {
		t.Fatal("provider-surfaces.json is stale; regenerate with MODELPLAN_UPDATE_PROVIDER_SURFACES=1 go test ./cmd/modelplan -run '^TestProviderSurfaceWire$'")
	}
}

func observeProviderSurfaceZCode(t *testing.T, cache, home, model, ref string, at, now time.Time) {
	t.Helper()
	path := speed.ZCodeDB(home)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT,
		started_at INTEGER, completed_at INTEGER, input_tokens INTEGER, output_tokens INTEGER,
		cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, provider_id TEXT)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO model_usage VALUES ('turn', 'session', ?, ?, ?, 9000, 300, 0, 0, 'account:zai-individual-coding-plan')`,
		model, at.UnixMilli(), at.Add(time.Minute).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := speed.ObserveZCode(cache, home, speed.Ingest{Subscription: ref}, now); err != nil {
		t.Fatal(err)
	}
}

// The fixture inventory and the engine descriptor must describe the same
// provider identities, and each ledger-backed provider must expose its scope.
func TestProviderSurfaceDescriptors(t *testing.T) {
	body, err := os.ReadFile("../../../desktop/tests/cockpit/fidelity/provider-surfaces.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []struct{ ID, Source string }
	if err := json.Unmarshal(body, &fixtures); err != nil {
		t.Fatal(err)
	}
	catalogue := map[string]provider.Descriptor{}
	for _, descriptor := range provider.Descriptors() {
		catalogue[descriptor.ID] = descriptor
	}
	for _, fixture := range fixtures {
		d, ok := catalogue[fixture.ID]
		if !ok || toolid.Canonical(fixture.Source) != d.ID {
			t.Errorf("provider surface %s has no canonical descriptor", fixture.ID)
		}
		if d.Usage && len(d.LocalHistorySources) == 0 {
			t.Errorf("%s has usage capability without a history source", fixture.ID)
		}
		for _, source := range d.HistorySources {
			if !d.Sessions || !d.Usage || !slices.Contains(d.ConsentScopes, toolid.LocalHistoryScope(source)) {
				t.Errorf("%s does not declare its ledger capabilities and scope", fixture.ID)
			}
			if d.BindingPolicy != string(speed.BindingPolicyFor(source)) {
				t.Errorf("%s descriptor binding policy differs from the reader", fixture.ID)
			}
		}
	}
}
