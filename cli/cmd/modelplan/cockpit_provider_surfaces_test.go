// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

const surfaceSubscription = "0123456789abcdef"
const surfaceSession = "1234567890abcdef"

type providerSurfaceWire struct {
	Display     wire.CockpitData `json:"display"`
	ReaderModel string           `json:"readerModel,omitempty"`
}

// The browser uses the cockpit producer's actual quota, history and session JSON.
// Regenerate the reader inputs first with MODELPLAN_UPDATE_PROVIDER_SURFACES=1 go test ./internal/quota -run '^TestProviderSurface(ReaderQuotas|ZCodeLogin)$',
// then MODELPLAN_UPDATE_PROVIDER_SURFACES=1 go test ./cmd/modelplan -run '^TestProviderSurfaceWire$'.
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
		ID, Source, VendorKey, Model, ModelName string
	}
	if err := json.Unmarshal(body, &providers); err != nil {
		t.Fatal(err)
	}
	samples := map[string]providerSurfaceWire{}
	for _, provider := range providers {
		if provider.ID == "qwen" {
			continue
		} // Qwen ships a local-history adapter, with no quota route.
		t.Run(provider.ID+"-quota-only", func(t *testing.T) {
			display := providerQuotaWire(t, provider.ID, provider.Source, now)
			samples[provider.Source+"-quota-only"] = providerSurfaceWire{Display: display}
		})
	}
	for _, tc := range []struct {
		name, source, scope string
		bound               bool
	}{
		{"zcode-bound", "zcode", consent.ScopeZaiLocalHistory, true},
		{"zcode-unbound", "zcode", consent.ScopeZaiLocalHistory, false},
		{"zcode-imported", "zcode", consent.ScopeZaiLocalHistory, false},
		{"zcode-mixed", "zcode", consent.ScopeZaiLocalHistory, true},
		{"codex-bound", "codex", consent.ScopeCodexLocalHistory, true},
		{"codex-unbound", "codex", consent.ScopeCodexLocalHistory, false},
		{"codex-astra", "codex", consent.ScopeCodexLocalHistory, true},
		{"codex-sol", "codex", consent.ScopeCodexLocalHistory, true},
		{"claude-code-bound", "claude-code", consent.ScopeClaudeLocalHistory, true},
		{"opencode-bound", "opencode", consent.ScopeOpenCodeGoLocalHistory, true},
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
			switch tc.name {
			case "codex-astra":
				model.ID, model.Name = "gpt-6.3-astra", "GPT-6.3 Astra"
			case "codex-sol":
				model.ID, model.Name = "gpt-6.2-sol", "GPT-6.2 Sol"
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
			imported := tc.name == "zcode-imported"
			mixed := tc.name == "zcode-mixed"
			if imported {
				ledger.Since = now.AddDate(0, 0, -2)
			}
			writeHistoryLedger(t, cache, ledger)
			switch tc.source {
			case "zcode":
				if imported {
					writeProviderSurfaceZCode(t, home, model.ID, now.AddDate(0, 0, -10))
					if _, err := speed.Import(t.Context(), cache, speed.ImportOptions{Days: 30, ZCode: &speed.ImportRoot{Dir: speed.ZCodeDB(home)}, Now: now}); err != nil {
						t.Fatal(err)
					}
				} else {
					if mixed {
						observeProviderSurfaceZCode(t, cache, home, model.ID, ref, at, now.Add(-time.Minute))
						appendUnboundProviderSurfaceZCode(t, cache, home, model.ID, at.Add(time.Minute), now)
					} else {
						observeProviderSurfaceZCode(t, cache, home, model.ID, ref, at, now)
					}
				}
			case "codex", "claude-code":
				observeProviderSurfaceTranscript(t, cache, tc.source, model.ID, ref, at, now)
			case "opencode":
				observeProviderSurfaceOpenCode(t, cache, home, model.ID, ref, at, now)
			}
			var ok bool
			ledger, ok = speed.LoadPerf(cache)
			wantSessions := 1
			if mixed {
				wantSessions = 2
			} else if imported {
				wantSessions = 0
			}
			if !ok || len(ledger.Sessions) != wantSessions {
				t.Fatalf("expected %d recorded %s sessions, got %d", wantSessions, tc.source, len(ledger.Sessions))
			}
			if mixed {
				for i := range ledger.Sessions {
					session := &ledger.Sessions[i]
					session.ProjectRef = ""
					if session.Unbound && session.SubscriptionRef == "" {
						session.Ref = "1234567890abcdee"
					} else if !session.Unbound && session.SubscriptionRef == ref {
						session.Ref = surfaceSession
					} else {
						t.Fatal("mixed fixture has an unexpected binding")
					}
				}
				if ledger.Sessions[0].Ref == ledger.Sessions[1].Ref {
					t.Fatal("mixed fixture must have one bound and one unbound session")
				}
			} else if !imported {
				if session := ledger.Sessions[0]; session.SubscriptionRef != ref || (tc.source == "zcode" && session.Unbound == tc.bound) {
					t.Fatal("reader recorded the wrong account binding")
				}
				// Replace generated opaque references so the checked-in wire can be reproduced.
				ledger.Sessions[0].Ref = surfaceSession
				ledger.Sessions[0].ProjectRef = ""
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
			if mixed {
				if history.Usage == nil || len(history.Usage.Today.Sessions) != 2 || len(sessions) != 2 {
					t.Fatal("mixed history did not reach both cockpit producers")
				}
				for _, session := range history.Usage.Today.Sessions {
					if (session.SessionRef == surfaceSession && (session.SubscriptionRef == nil || *session.SubscriptionRef != ref)) ||
						(session.SessionRef != surfaceSession && session.SubscriptionRef != nil) {
						t.Fatal("mixed usage lost its session binding")
					}
				}
				for _, session := range sessions {
					if (session.SessionRef == surfaceSession && (session.SubscriptionRef == nil || *session.SubscriptionRef != ref)) ||
						(session.SessionRef != surfaceSession && session.SubscriptionRef != nil) {
						t.Fatal("mixed recent sessions lost their session binding")
					}
				}
				if history.Cost == nil || len(history.Cost.Models.Today) != 1 || history.Cost.Models.Today[0].Model != model.ID ||
					history.Cost.Models.Today[0].PricedTokens+history.Cost.Models.Today[0].UnpricedTokens != 18600 || len(history.Subscriptions) != 1 {
					t.Fatal("mixed source-wide model usage was lost or double counted")
				}
			} else if imported {
				if history.Cost == nil || len(history.Cost.Models.Recent30d) != 1 || history.Cost.Models.Recent30d[0].Model != model.ID || len(sessions) != 0 {
					t.Fatalf("imported model did not reach source-wide usage: %+v", history.Cost)
				}
			} else {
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
			}
			perf := speed.PerfView{Ledger: ledger, OK: true, Recording: true, Now: now}
			comparisons := cockpitComparisons(perf, publication, map[string]bool{tc.source: true}, map[string]bool{surfaceSubscription: true}, nil)
			published := materializeCockpitPublication(publication, []*digest.Model{model}, false)
			if comparisons == nil || published == nil {
				t.Fatal("publication or model comparisons did not reach the cockpit wire")
			}
			display := providerQuotaWire(t, rows.CanonicalTool(tc.source), tc.source, now)
			display.History = &history
			display.Details = providerSurfaceDetails(published, sessions, comparisons)
			samples[tc.name] = providerSurfaceWire{Display: display}
		})
	}
	t.Run("antigravity-ten-days", func(t *testing.T) {
		display, readerModel := providerAntigravityWire(t, now)
		samples["antigravity-ten-days"] = providerSurfaceWire{Display: display, ReaderModel: readerModel}
	})
	for _, provider := range providers {
		switch provider.ID {
		case "kimi", "gemini", "cursor", "copilot", "grok", "qwen":
			t.Run(provider.ID+"-local-counts", func(t *testing.T) {
				samples[provider.Source+"-local-counts"] = providerSurfaceWire{Display: providerLocalCountWire(t, provider.ID, provider.Source, provider.Model, provider.ModelName, provider.VendorKey, now)}
			})
		}
	}
	t.Run("codex-comparison", func(t *testing.T) {
		samples["codex-comparison"] = providerSurfaceWire{Display: providerComparisonWire(t, now)}
	})
	t.Run("codex-mixed-accounts", func(t *testing.T) {
		observed, retainedAt, freshUntil, reset := now.Add(-time.Minute), now.Add(-time.Hour), now.Add(time.Hour), now.Add(15*time.Minute)
		retainedReset := now.Add(5 * time.Minute)
		duration, current, retained := int64(18000), 75.0, 35.0
		ref := surfaceSubscription
		input := rows.Input{Now: now,
			Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
			Consents:  []rows.ConsentRecord{{ToolID: "codex", State: rows.ConsentAllowed}},
			Profiles: []rows.ProfileState{
				{ToolID: "codex", ProfileKey: "a", LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &observed, WithinFreshness: true, FreshUntil: &freshUntil},
				{ToolID: "codex", ProfileKey: "b", LatestAttempt: rows.AttemptResultFailed, ObservedAt: &retainedAt, WithinFreshness: true, FreshUntil: &freshUntil, LastFailure: &rows.FailureInput{Code: "parse_error", At: &now}},
			},
			Accounts: []rows.AccountInput{
				{ToolID: "codex", ProfileKey: "a", SubscriptionRef: &ref, PlanID: "pro", Windows: []rows.WindowInput{{Kind: "five_hour", DurationSeconds: &duration, RemainingPercent: &current, ResetMode: "fixed", ResetsAt: &reset, ObservedAt: &observed}}},
				{ToolID: "codex", ProfileKey: "b", PlanID: "pro", Windows: []rows.WindowInput{{Kind: "five_hour", DurationSeconds: &duration, RemainingPercent: &retained, ResetMode: "fixed", ResetsAt: &retainedReset, ObservedAt: &observed}}},
			},
		}
		display := queryCockpitData(t, rows.Build(input), []string{"cockpit", appserver.CapabilityAPIAccountsV1, appserver.CapabilityWindowDeadlinesV1, appserver.CapabilityQuotaDisplayV1})
		row := display.Projection.Rows[0]
		if row.State != rows.StateStale || len(row.Accounts) != 2 || row.Accounts[0].ValueState != rows.ValueStateCurrent || row.Accounts[1].ValueState != rows.ValueStateRetained || !row.Accounts[0].Windows[0].Current || row.Accounts[1].Windows[0].Current {
			t.Fatal("expected mixed current and retained accounts in a stale row")
		}
		display.CalculatedOn = now.Format(time.DateOnly)
		samples["codex-mixed-accounts"] = providerSurfaceWire{Display: display}
	})
	if t.Failed() {
		return
	}
	if len(samples) != len(providers)+18 {
		t.Fatalf("incomplete provider fixture set: %d entries", len(samples))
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

func writeProviderSurfaceZCode(t *testing.T, home, model string, at time.Time) {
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
}

func observeProviderSurfaceZCode(t *testing.T, cache, home, model, ref string, at, now time.Time) {
	t.Helper()
	writeProviderSurfaceZCode(t, home, model, at)
	if err := speed.ObserveZCode(cache, home, speed.Ingest{Subscription: ref}, now); err != nil {
		t.Fatal(err)
	}
}

// A second session is read without a verified account, after the bound session.
// The reader must keep the earlier binding and retain the second session only as source-wide usage.
func appendUnboundProviderSurfaceZCode(t *testing.T, cache, home, model string, at, now time.Time) {
	t.Helper()
	db, err := sql.Open("sqlite", speed.ZCodeDB(home))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO model_usage VALUES ('turn-unbound', 'session-unbound', ?, ?, ?, 9000, 300, 0, 0, 'account:zai-individual-coding-plan')`,
		model, at.UnixMilli(), at.Add(time.Minute).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := speed.ObserveZCode(cache, home, speed.Ingest{}, now); err != nil {
		t.Fatal(err)
	}
}

// Exercise the same report-to-rows and cockpit grouping path the app server uses.
// The account readings come from TestProviderSurfaceReaderQuotas, which invokes the
// actual provider parsers. The separate quota test owns the upstream input shapes.
func providerQuotaWire(t *testing.T, id, source string, now time.Time) wire.CockpitData {
	t.Helper()
	const path = "../../../desktop/tests/shared/provider-reader-quotas.json"
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	accounts := map[string]quota.Account{}
	if err := json.Unmarshal(body, &accounts); err != nil {
		t.Fatal(err)
	}
	accountInput, ok := accounts[id]
	if !ok {
		t.Fatalf("%s has no provider reader quota fixture for %s", id, source)
	}
	input := rows.Input{Now: now, Catalogue: []rows.CatalogueEntry{{ToolID: id, Detected: true, ReaderExists: true}},
		Consents: []rows.ConsentRecord{{ToolID: id, State: rows.ConsentAllowed}}}
	quota.AppendReportRows(&input, quota.Report{Accounts: []quota.Account{accountInput}}, false)
	display := queryCockpitData(t, rows.Build(input), []string{"cockpit", appserver.CapabilityAPIAccountsV1, appserver.CapabilityWindowDeadlinesV1, appserver.CapabilityQuotaDisplayV1})
	if len(display.Subscriptions) != 1 || len(display.Projection.Rows) != 1 || len(display.Projection.Rows[0].Accounts) != 1 {
		t.Fatalf("%s: quota did not reach cockpit query: %+v", id, display)
	}
	account := display.Projection.Rows[0].Accounts[0]
	if id == "deepseek" {
		if account.Credits == nil || account.Credits.Balance == nil || *account.Credits.Balance != 60 {
			t.Fatalf("wallet lost at engine boundary: %+v", account)
		}
	} else {
		found := false
		for _, window := range account.Windows {
			if window.RemainingPercent != nil && *window.RemainingPercent == 60 {
				found = true
			}
		}
		if !found {
			t.Fatalf("%s: quota lost at the engine boundary: %+v", id, account)
		}
	}
	display.CalculatedOn = now.Format(time.DateOnly)
	return display
}

func observeProviderSurfaceTranscript(t *testing.T, cache, source, model, ref string, at, now time.Time) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "rollout-fixture.jsonl")
	var lines []string
	if source == "codex" {
		record := func(seconds int, kind, payload string) string {
			return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, at.Add(time.Duration(seconds)*time.Second).Format(time.RFC3339), kind, payload)
		}
		lines = []string{record(0, "session_meta", `{"id":"fixture","source":"cli"}`), record(0, "event_msg", `{"type":"task_started"}`), record(0, "turn_context", fmt.Sprintf(`{"model":%q,"effort":"high"}`, model)), record(1, "event_msg", fmt.Sprintf(`{"type":"item_completed","item":{"type":"AgentMessage","id":"fixture"},"started_at_ms":%d}`, at.UnixMilli())), record(3, "event_msg", `{"type":"token_count","info":{"last_token_usage":{"input_tokens":9000,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":300}}}`), record(4, "event_msg", `{"type":"task_complete","duration_ms":4000}`)}
	} else {
		lines = []string{fmt.Sprintf(`{"type":"user","message":{"role":"user","content":"fixture"},"uuid":"u","timestamp":%q}`, at.Format(time.RFC3339)), fmt.Sprintf(`{"type":"assistant","requestId":"fixture","effort":"high","message":{"model":%q,"role":"assistant","content":[{"type":"text","text":"fixture"}],"stop_reason":"end_turn","usage":{"input_tokens":9000,"output_tokens":300,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}},"timestamp":%q}`, model, at.Add(time.Second).Format(time.RFC3339))}
	}
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	in := speed.Ingest{Subscription: ref, Endpoint: speed.ClaudeEndpointOwn}
	var err error
	if source == "codex" {
		err = speed.ObserveCodex(cache, []string{path}, func(string) bool { return false }, in, now)
	} else {
		err = speed.ObserveClaude(cache, path, false, in, now)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func observeProviderSurfaceOpenCode(t *testing.T, cache, home, model, ref string, at, now time.Time) {
	t.Helper()
	t.Setenv("MODELPLAN_OPENCODE_DB", "")
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	path := speed.OpenCodeDB(home)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	payload := fmt.Sprintf(`{"id":"fixture","modelID":%q,"time":{"created":%d,"completed":%d},"tokens":{"input":9000,"output":300,"reasoning":0,"cache":{"read":0,"write":0}}}`, model, at.UnixMilli(), at.Add(time.Second).UnixMilli())
	if _, err := db.Exec(`INSERT INTO session_message VALUES ('fixture','session','assistant',?)`, payload); err != nil {
		t.Fatal(err)
	}
	if err := speed.ObserveOpenCode(cache, home, speed.Ingest{Subscription: ref}, now); err != nil {
		t.Fatal(err)
	}
}

func providerSurfaceDetails(publication *wire.CockpitPublication, sessions []wire.CockpitRecentSession, comparisons *wire.CockpitEffortComparisons) *wire.CockpitDetails {
	return &wire.CockpitDetails{Version: 1, Sources: []string{"quota-reserve", "quota-thresholds"}, Subscriptions: []wire.CockpitSubscriptionDetails{{SubscriptionRef: surfaceSubscription, ResetCounts: []wire.CockpitResetCount{}, Today: []wire.CockpitToday{}}}, Sessions: []wire.CockpitSession{}, SessionCoverage: "unavailable", ResetEvents: []rows.ResetEvent{}, Alerts: []wire.CockpitAlert{}, Publication: publication, RecentSessions: sessions, EffortComparisons: comparisons}
}

// The conversation is ten days old, outside RecentSessions but inside the 30-day history window.
// Write only the synthetic protobuf fields the production Antigravity parser consumes.
func providerAntigravityWire(t *testing.T, now time.Time) (wire.CockpitData, string) {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.Scopes[consent.ScopeAntigravityLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, ReaderID: "native:antigravity", Backend: "native", At: now.AddDate(0, 0, -31)}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "fixture.db")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	field := func(out []byte, n, value uint64) []byte {
		return binary.AppendUvarint(binary.AppendUvarint(out, n<<3), value)
	}
	blob := func(out []byte, n uint64, data []byte) []byte {
		return append(binary.AppendUvarint(binary.AppendUvarint(out, n<<3|2), uint64(len(data))), data...)
	}
	at := now.AddDate(0, 0, -10)
	usage := field(field(field(nil, 2, 9000), 3, 300), 10, 300)
	chat := blob(nil, 4, usage)
	chat = blob(chat, 9, blob(nil, 4, field(nil, 1, uint64(at.Unix()))))
	chat = blob(chat, 19, []byte("Gemini 4 Hydrogen (High)"))
	if _, err := db.Exec(`INSERT INTO gen_metadata VALUES (1,?)`, blob(nil, 1, chat)); err != nil {
		t.Fatal(err)
	}
	result := localusage.ProductionHistory(home, cache, "antigravity", false, now)
	if result.Availability != "ok" || len(result.Rows) != 1 || result.Rows[0].Day != at.Format(time.DateOnly) || result.Rows[0].Total == nil || *result.Rows[0].Total != 9300 {
		t.Fatalf("Antigravity reader did not expose the ten-day-old fixture: %+v", result)
	}
	const modelID = "gemini-4-hydrogen-tiered-high"
	if result.Rows[0].Model != modelID {
		t.Fatalf("Antigravity reader model = %q, want %q", result.Rows[0].Model, modelID)
	}
	// The cockpit must consume the actual admitted cache, not a manufactured session.
	publication := k2Digest()
	publication.Models = publication.Models[:1]
	model := &publication.Models[0]
	model.ID, model.Name, model.DeveloperID = modelID, "Gemini 4 Hydrogen (High)", "google"
	model.HarnessIDs = nil
	model.Price = &digest.Price{Input: 1, Output: 2}
	publication.PublishedAt = now.AddDate(0, 0, -1).Format(time.RFC3339)
	display := providerQuotaWire(t, "antigravity", "antigravity", now)
	view := appserver.View{PublicModels: publication.Models, PublicCheckedAt: now, QuotaReport: quota.Report{Accounts: []quota.Account{{Source: "native:antigravity", Subscription: &quota.Binding{Ref: surfaceSubscription, Status: "verified", ObservedAt: now.Add(-time.Minute)}}}}}
	fence := consent.Capture().Fence()
	history, err := (sharedCockpit{cache: cache}).cockpitHistory(appserver.WithCockpitLocalCountsForTest(t.Context()), view, queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}, Scopes: []string{consent.ScopeAntigravityLocalHistory}}, map[string][]wire.CockpitAccount{surfaceSubscription: display.Subscriptions[0].Accounts})
	if err != nil {
		t.Fatal(err)
	}
	display.History = &history
	display.Details = providerSurfaceDetails(materializeCockpitPublication(publication, []*digest.Model{model}, false), nil, nil)
	return display, result.Rows[0].Model
}

// Ten observed models, with the cache-heavy model winning on total tokens rather than output.
func providerComparisonWire(t *testing.T, now time.Time) wire.CockpitData {
	t.Helper()
	publication := k2Digest()
	template := publication.Models[0]
	publication.Models = nil
	publication.PublishedAt = now.AddDate(0, 0, -1).Format(time.RFC3339)
	sessions := []speed.PerfSession{}
	roster := []*digest.Model{}
	for i := 0; i < 10; i++ {
		model := template
		model.ID = fmt.Sprintf("gpt-contract-%02d", i)
		model.Name = fmt.Sprintf("Model %02d", i)
		model.HarnessIDs = nil
		// The comparison roster includes a model with no published recommendation and
		// one whose recommended tier is provisional. Keep the other models unchanged.
		if i == 5 {
			model.Recommended = ""
		}
		if i == 6 {
			model.Efforts = append([]digest.Effort(nil), model.Efforts...)
			for j := range model.Efforts {
				if model.Efforts[j].Effort == model.Recommended {
					model.Efforts[j].Provisional = true
				}
			}
		}
		publication.Models = append(publication.Models, model)
		output, input, cacheRead, cacheWrite := int64(100-i), int64(100), int64(0), int64(0)
		if i == 9 {
			cacheRead = 9000
		}
		session := k2Session(fmt.Sprintf("%016x", i+1), "codex", surfaceSubscription, model.ID, "high", now.Add(-time.Minute), input+output+cacheRead)
		session.ProjectRef = ""
		session.Days[0].ObservedOutputTokens = output
		session.Days[0].Kinds = &speed.TokenKinds{InputTokens: &input, CacheReadTokens: &cacheRead, CacheWriteTokens: &cacheWrite}
		sessions = append(sessions, session)
	}
	for i := range publication.Models {
		roster = append(roster, &publication.Models[i])
	}
	comparisons := cockpitComparisons(k2View(now, sessions...), publication, map[string]bool{"codex": true}, map[string]bool{surfaceSubscription: true}, nil)
	if comparisons == nil {
		t.Fatal("missing comparisons")
	}
	want := []string{"gpt-contract-09", "gpt-contract-00", "gpt-contract-01", "gpt-contract-02", "gpt-contract-03", "gpt-contract-04", "gpt-contract-05", "gpt-contract-06", "gpt-contract-07", "gpt-contract-08"}
	k2Order(t, k2Scope(t, comparisons.Today, "all"), want...)
	k2Order(t, k2Scope(t, comparisons.Today, surfaceSubscription), want...)
	display := providerQuotaWire(t, "codex", "codex", now)
	display.Details = providerSurfaceDetails(materializeCockpitPublication(publication, roster[:3], true), nil, comparisons)
	display.Details.PublishedModels = allCockpitModels(publication)
	return display
}

// Drive the count adapters through their production read and cache, then ask
// the cockpit with the same admitted home. Surface expectations are independent
// of the wire; no synthetic performance ledger is needed.
func providerLocalCountWire(t *testing.T, id, source, model, name, vendor string, now time.Time) wire.CockpitData {
	t.Helper()
	testenv.IsolateHome(t)
	for _, key := range []string{"MODELPLAN_GEMINI_HOME", "MODELPLAN_QWEN_HOME", "MODELPLAN_GEMINI", "MODELPLAN_QWEN", "MODELPLAN_QWEN_USAGE_EXPORT", "GROK_HOME", "KIMI_DATA_DIR"} {
		t.Setenv(key, "")
	}
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	scope := id + ".local_history"
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, ReaderID: "native:" + id, Backend: "native", At: now.AddDate(0, 0, -1)}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	root, _ := localusage.ProductionHistoryAccess(home, id, false)
	at := now.Add(-5 * time.Minute)
	timeText := at.Format(time.RFC3339)
	var rel, body string
	switch id {
	case "cursor":
		rel = "usage.jsonl"
		body = fmt.Sprintf(`{"event":"stop","ts":%q,"conversation_id":"fixture","generation_id":"turn","model":%q,"tokens_present":true,"input_tokens":9000,"output_tokens":300,"total_tokens":9300}`, timeText, model)
	case "kimi":
		root = strings.Split(root, string(os.PathListSeparator))[0]
		rel = "wd_fixture/session_1/agents/main/wire.jsonl"
		body = fmt.Sprintf(`{"type":"usage.record","time":%d,"agentId":"main","model":%q,"usageScope":"turn","usage":{"inputOther":9000,"output":300,"inputCacheRead":0,"inputCacheCreation":0}}`, at.UnixMilli(), model)
	case "gemini":
		rel = "tmp/fixture/chats/session-fixture.json"
		body = fmt.Sprintf(`{"sessionId":"fixture","messages":[{"id":"turn","type":"gemini","timestamp":%q,"model":%q,"tokens":{"input":9000,"output":300,"cached":0,"thoughts":0,"total":9300}}]}`, timeText, model)
		if err := localusage.SetGemini(home, true); err != nil {
			t.Fatal(err)
		}
	case "qwen":
		rel = "projects/fixture/chats/fixture.jsonl"
		body = fmt.Sprintf(`{"uuid":"turn","sessionId":"fixture","type":"assistant","timestamp":%q,"model":%q,"usageMetadata":{"promptTokenCount":9000,"candidatesTokenCount":300}}`, timeText, model)
		if err := localusage.SetQwen(home, true); err != nil {
			t.Fatal(err)
		}
	case "copilot":
		rel = "fixture/events.jsonl"
		body = fmt.Sprintf(`{"type":"session.start","timestamp":%q,"data":{}}`+"\n"+`{"type":"session.shutdown","timestamp":%q,"data":{"modelMetrics":{%q:{"usage":{"inputTokens":9000,"outputTokens":300}}}}}`, at.Add(-time.Minute).Format(time.RFC3339), timeText, model)
	case "grok":
		rel = "project/fixture/usage.json"
		body = fmt.Sprintf(`{"turns":[{"turnNumber":1,"endedAt":%q,"modelUsage":{%q:{"inputTokens":9000,"outputTokens":300}}}]}`, timeText, model)
	default:
		t.Fatalf("unknown local count adapter %s", id)
	}
	path := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if id == "grok" {
		if err := os.WriteFile(filepath.Join(filepath.Dir(path), "summary.json"), []byte(fmt.Sprintf(`{"info":{},"created_at":%q,"num_messages":1}`, at.Add(-time.Minute).Format(time.RFC3339))), 0600); err != nil {
			t.Fatal(err)
		}
	}
	result := localusage.ProductionHistory(home, cache, id, false, now)
	if result.Availability != "ok" || len(result.Rows) != 1 || result.Rows[0].Input == nil || *result.Rows[0].Input != 9000 || result.Rows[0].Output == nil || *result.Rows[0].Output != 300 || result.Rows[0].Model != model {
		t.Fatalf("%s real local usage was lost: %+v", id, result)
	}
	publication := k2Digest()
	publication.PublishedAt = now.AddDate(0, 0, -1).Format(time.RFC3339)
	publication.Models = publication.Models[:1]
	m := &publication.Models[0]
	m.ID, m.Name, m.DeveloperID = model, name, vendor
	m.HarnessIDs = nil
	m.Price = &digest.Price{Input: 1, Output: 2}
	var display wire.CockpitData
	groups := map[string][]wire.CockpitAccount{}
	var accounts []quota.Account
	if id == "qwen" {
		// A history-only adapter has no subscription quota or fabricated account.
		input := rows.Input{Now: now, Catalogue: []rows.CatalogueEntry{{ToolID: id, Detected: true}}, Consents: []rows.ConsentRecord{{ToolID: id, State: rows.ConsentAllowed}}}
		display = queryCockpitData(t, rows.Build(input), []string{"cockpit", appserver.CapabilityQuotaDisplayV1})
		display.CalculatedOn = now.Format(time.DateOnly)
	} else {
		display = providerQuotaWire(t, id, source, now)
		groups[surfaceSubscription] = display.Subscriptions[0].Accounts
		accounts = []quota.Account{{Source: "native:" + id, Subscription: &quota.Binding{Ref: surfaceSubscription, Status: "verified", ObservedAt: at}}}
	}
	view := appserver.View{PublicModels: publication.Models, PublicCheckedAt: now, QuotaReport: quota.Report{Accounts: accounts}}
	fence := consent.Capture().Fence()
	history, err := (sharedCockpit{cache: cache}).cockpitHistory(appserver.WithCockpitLocalCountsForTest(t.Context()), view, queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}, Scopes: []string{scope}}, groups)
	if err != nil {
		t.Fatal(err)
	}
	if history.Coverage != "local-history" || history.Models.Recent7d.TotalObservedOutputTokens != 300 {
		t.Fatalf("local count did not reach cockpit history: %+v", history.Models)
	}
	if len(history.LocalCounts) != 1 || history.LocalCounts[0].Source != id || history.LocalCounts[0].Today.Tokens == nil || *history.LocalCounts[0].Today.Tokens != 9300 {
		t.Fatalf("count cache did not reach today's local range: %+v", history.LocalCounts)
	}
	if id == "qwen" && history.LocalCounts[0].SubscriptionRef != nil || id != "qwen" && (history.LocalCounts[0].SubscriptionRef == nil || *history.LocalCounts[0].SubscriptionRef != surfaceSubscription) {
		t.Fatal("invalid current source-wide binding")
	}
	old, err := (sharedCockpit{cache: cache}).cockpitHistory(t.Context(), view, queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}, Scopes: []string{scope}}, groups)
	if err != nil || len(old.LocalCounts) != 0 {
		t.Fatal("older client received count contract")
	}
	denied, err := (sharedCockpit{cache: cache}).cockpitHistory(appserver.WithCockpitLocalCountsForTest(t.Context()), view, queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}}, groups)
	if err != nil || len(denied.LocalCounts) != 0 {
		t.Fatal("count history without its scope")
	}
	if len(accounts) > 0 {
		view.QuotaReport.Accounts = append(view.QuotaReport.Accounts, quota.Account{Source: id, Subscription: &quota.Binding{Ref: "1123456789abcdef", Status: "verified", ObservedAt: at}})
		ambiguous, err := (sharedCockpit{cache: cache}).cockpitHistory(appserver.WithCockpitLocalCountsForTest(t.Context()), view, queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}, Scopes: []string{scope}}, groups)
		if err != nil || len(ambiguous.LocalCounts) != 1 || ambiguous.LocalCounts[0].SubscriptionRef != nil {
			t.Fatal("ambiguous source was attributed to an account")
		}
	}

	display.History = &history
	display.Details = providerSurfaceDetails(materializeCockpitPublication(publication, []*digest.Model{m}, false), nil, nil)
	if id == "qwen" {
		display.Details.Subscriptions = []wire.CockpitSubscriptionDetails{}
	}
	return display
}

func TestCockpitLocalCountAcrossUTCMidnight(t *testing.T) {
	now := time.Date(2026, 11, 4, 0, 2, 0, 0, time.UTC)
	oldLoc, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.FixedZone("fixture", 2*3600), func() time.Time { return now }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLoc, oldNow })
	providerLocalCountWire(t, "gemini", "gemini", "gemini-fixture", "Gemini Fixture", "google", now)
}

func TestCountWindowNativeAccounting(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	row := localusage.HistoryRow{Day: "2026-11-04", Model: "fixture", HistoryCounts: localusage.HistoryCounts{Input: n(100), Output: n(20), CacheRead: n(70), Reasoning: n(10), Total: n(125)}}
	win := countWindow([]localusage.HistoryRow{row}, row.Day, row.Day, "gemini", nil)
	if win.Measure != "reader-total" || win.Tokens == nil || *win.Tokens != 125 {
		t.Fatalf("reported total was reconstructed: %+v", win)
	}
	row.Total = nil
	win = countWindow([]localusage.HistoryRow{row}, row.Day, row.Day, "gemini", nil)
	if win.Measure != "input-output" || win.Tokens == nil || *win.Tokens != 120 {
		t.Fatalf("overlapping buckets were added: %+v", win)
	}
	row.Input = nil
	win = countWindow([]localusage.HistoryRow{row}, row.Day, row.Day, "gemini", nil)
	if win.Measure != "output" || win.Tokens == nil || *win.Tokens != 20 {
		t.Fatalf("unknown input became zero: %+v", win)
	}
	row.Output = nil
	win = countWindow([]localusage.HistoryRow{row}, row.Day, row.Day, "gemini", nil)
	if win.Tokens != nil {
		t.Fatal("absent observations became zero")
	}
}
