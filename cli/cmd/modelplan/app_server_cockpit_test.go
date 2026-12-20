// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type cockpitViewBackend struct {
	appserver.UnavailableBackend
	view appserver.View
}

func (b cockpitViewBackend) Get(ctx context.Context) (appserver.View, error) {
	return b.view, ctx.Err()
}

func (b cockpitViewBackend) Publish(ctx context.Context, stamp appserver.Stamp, write func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if stamp != b.view.Stamp {
		return appserver.ProtocolError{Code: wire.CodeConsentChanged}
	}
	return write()
}

func TestSharedCockpitGroupsVerifiedBindingsWithoutChangingRows(t *testing.T) {
	ref := "0123456789abcdef"
	a := rows.Account{SubscriptionRef: &ref, Plan: rows.Plan{ID: "known"}}
	unbound := rows.Account{Plan: rows.Plan{ID: "known"}}
	view := appserver.View{Stamp: appserver.Stamp{Epoch: "synthetic", Generation: 9}, Scopes: []string{"codex.runtime_usage", "claude.account_usage.saved_login"}, Projection: rows.Projection{RowsVersion: rows.Version, Rows: []rows.Row{{ID: "claude", Accounts: []rows.Account{a, unbound}}, {ID: "codex", Accounts: []rows.Account{a}}}}}
	before, _ := json.Marshal(view.Projection)
	source := sharedCockpit{backend: cockpitViewBackend{view: view}}
	admission, err := source.AdmitCockpit(context.Background(), view.Stamp)
	if err != nil {
		t.Fatal(err)
	}
	display, err := source.ReadCockpit(context.Background(), admission)
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := json.Marshal(display); strings.Contains(string(b), `"details"`) {
		t.Fatal("old client received details")
	}
	if len(display.Subscriptions) != 1 || display.Subscriptions[0].SubscriptionRef != ref || len(display.Subscriptions[0].Accounts) != 2 {
		t.Fatal("Go subscription grouping missing or unverified plan inferred")
	}
	if display.Subscriptions[0].Accounts[0].Tool != "claude" || display.Subscriptions[0].Accounts[1].Tool != "codex" {
		t.Fatal("stable tool IDs lost")
	}
	after, _ := json.Marshal(view.Projection)
	if string(before) != string(after) {
		t.Fatal("cockpit changed backend rows")
	}
	admission.Stamp.Generation--
	if _, err := source.ReadCockpit(context.Background(), admission); err == nil {
		t.Fatal("stale cockpit source admission accepted")
	}
}

func TestCockpitNegotiatesWindowDeadlinesAndAPIAccountsIndependently(t *testing.T) {
	observed := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	deadline, reset := observed.Add(24*time.Hour), observed.Add(7*24*time.Hour)
	remaining, balance, peak := 25.0, 36.0, 60.0
	inputs := rows.Input{
		Catalogue: []rows.CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}, {ToolID: "deepseek", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "kimi", State: rows.ConsentAllowed}, {ToolID: "deepseek", State: rows.ConsentAllowed}},
		Accounts: []rows.AccountInput{
			{ToolID: "kimi", Source: "native:kimi", Route: rows.RouteSavedLoginAPI, Windows: []rows.WindowInput{{Kind: "weekly", RemainingPercent: &remaining, ResetsAt: &reset, ObservedAt: &observed, KeepUntil: &deadline}}},
			{ToolID: "deepseek", Source: "native:deepseek", Route: rows.RouteAPIKeyAPI, Credits: &rows.CreditsInput{Balance: &balance, Unit: "money", Currency: "CNY", Peak: &peak, PeakSince: &observed}},
		},
	}
	before := inputs
	before.Now = deadline.Add(-time.Millisecond)
	projection := rows.Build(before)
	for _, test := range []struct {
		name                    string
		deadlines, api, display bool
	}{
		{name: "legacy"},
		{name: "deadlines only", deadlines: true},
		{name: "API accounts only", api: true},
		{name: "both", deadlines: true, api: true},
		{name: "quota display only", display: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			caps := []string{"cockpit"}
			if test.deadlines {
				caps = append(caps, appserver.CapabilityWindowDeadlinesV1)
			}
			if test.api {
				caps = append(caps, appserver.CapabilityAPIAccountsV1)
			}
			if test.display {
				caps = append(caps, appserver.CapabilityQuotaDisplayV1)
			}
			got := queryCockpitProjection(t, projection, caps)
			quota, api := cockpitTestAccount(t, got, "kimi"), cockpitTestAccount(t, got, "deepseek")
			if quota.ValueState != rows.ValueStateRetained || len(quota.Windows) != 1 || quota.Windows[0].RemainingPercent == nil {
				t.Fatalf("weekly reading was not retained before its deadline: %+v", quota)
			}
			if (quota.QuotaDisplay != nil) != test.display || test.display && quota.QuotaDisplay[0].State != rows.QuotaStateStale {
				t.Errorf("quotaDisplayV1=%v: %+v", test.display, quota.QuotaDisplay)
			}
			w := quota.Windows[0]
			if test.deadlines && (w.DisplayUntil == nil || !w.DisplayUntil.Equal(deadline) || w.NextChangeAt == nil || !w.NextChangeAt.Equal(deadline)) {
				t.Errorf("negotiated deadline = %v, next change = %v, want %v", w.DisplayUntil, w.NextChangeAt, deadline)
			}
			if !test.deadlines && (w.DisplayUntil != nil || w.NextChangeAt != nil) {
				t.Errorf("client received unnegotiated deadline fields: %+v", w)
			}
			if api.Credits == nil || (api.Kind == rows.AccountKindAPI) != test.api || (api.Credits.Baseline != nil) != test.api {
				t.Errorf("API projection with apiAccountsV1=%v: %+v", test.api, api)
			}
		})
	}
	inputs.Now = deadline
	expired := queryCockpitProjection(t, rows.Build(inputs), []string{"cockpit", appserver.CapabilityWindowDeadlinesV1})
	for _, window := range cockpitTestAccount(t, expired, "kimi").Windows {
		if window.RemainingPercent != nil {
			t.Errorf("retained reading reached the cockpit at its deadline: %+v", window)
		}
	}
}

func cockpitTestAccount(t *testing.T, projection wire.RowsProjection, tool string) rows.Account {
	t.Helper()
	for _, row := range projection.Rows {
		if row.ID == tool && len(row.Accounts) == 1 {
			return row.Accounts[0]
		}
	}
	t.Fatalf("expected one %s account in cockpit rows", tool)
	return rows.Account{}
}

func queryCockpitProjection(t *testing.T, projection rows.Projection, caps []string) wire.RowsProjection {
	t.Helper()
	return queryCockpitData(t, projection, caps).Projection
}

func queryCockpitData(t *testing.T, projection rows.Projection, caps []string) wire.CockpitData {
	t.Helper()
	backend := cockpitViewBackend{view: appserver.View{
		Stamp: appserver.Stamp{Epoch: "synthetic"}, Scopes: []string{"kimi.account_usage.saved_login", "deepseek.account_usage.api_key"}, Projection: projection,
		Consent: wire.ConsentFacts{Scopes: []wire.ConsentScope{}}, Diagnostics: []wire.ScopeDiag{},
	}}
	handler, err := queries.CockpitHandler(queries.CockpitConfig{State: backend, Source: sharedCockpit{backend: backend}})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	in, send := io.Pipe()
	receive, out := io.Pipe()
	defer receive.Close()
	server := appserver.New(appserver.Config{Backend: backend, Handlers: map[string]appserver.Handler{"cockpit/query": handler}})
	done := make(chan error, 1)
	go func() { done <- server.Serve(ctx, in, out) }()
	defer func() {
		send.Close()
		if err := <-done; err != nil {
			t.Errorf("app-server exit: %v", err)
		}
	}()
	client := &queryBinary{t: t, in: send, frames: make(chan []byte, 8)}
	go client.readFrames(ctx, receive)
	init := client.call("initialize", wire.InitializeParams{SessionID: "q1-cockpit", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: caps})
	if init["result"] == nil {
		t.Fatalf("initialize: %s", init["error"])
	}
	reply := client.call("cockpit/query", wire.Empty{})
	var envelope wire.Envelope[wire.CockpitData]
	if err := json.Unmarshal(reply["result"], &envelope); err != nil {
		t.Fatalf("cockpit query: %s (%v)", reply["error"], err)
	}
	return envelope.Data
}

// countingCockpitBackend counts the views built and answers the current consent fence on its own.
type countingCockpitBackend struct {
	cockpitViewBackend
	gets    *int
	current *appserver.Stamp
}

func (b countingCockpitBackend) Get(ctx context.Context) (appserver.View, error) {
	*b.gets++
	return b.view, ctx.Err()
}
func (b countingCockpitBackend) CurrentStamp(ctx context.Context) (appserver.Stamp, error) {
	return *b.current, ctx.Err()
}

// WP-17 (Fable perf plan 5.1 row 1): a cockpit query builds one engine view, not three or four.
// The admission, the read and the late-revocation check all use it; the check after the read
// asks the consent fence alone, so a revocation during the read still refuses the reply.
func TestCockpitQueryBuildsOneViewAndStillRefusesALateRevocation(t *testing.T) {
	ref := "0123456789abcdef"
	stamp := appserver.Stamp{Epoch: "synthetic", Generation: 9}
	view := appserver.View{Stamp: stamp, Scopes: []string{"codex.runtime_usage"}, Projection: rows.Projection{RowsVersion: rows.Version, Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{{SubscriptionRef: &ref}}}}}}
	gets, current := 0, stamp
	backend := countingCockpitBackend{cockpitViewBackend: cockpitViewBackend{view: view}, gets: &gets, current: &current}
	handler, err := queries.CockpitHandler(queries.CockpitConfig{State: backend, Source: sharedCockpit{backend: backend}})
	if err != nil {
		t.Fatal(err)
	}
	reply, err := handler.Handle(context.Background(), json.RawMessage(`{}`), stamp)
	if err != nil || reply.Stamp != stamp || len(reply.Scopes) != 1 {
		t.Fatalf("cockpit query: %+v %v", reply, err)
	}
	if gets != 1 {
		t.Fatalf("a cockpit query built %d views, want 1", gets)
	}
	gets = 0
	current = appserver.Stamp{Epoch: "synthetic", Generation: 10} // revoked while the cockpit read
	if _, err := handler.Handle(context.Background(), json.RawMessage(`{}`), stamp); err == nil {
		t.Fatal("a reply read before a revocation was returned after it")
	} else if code, ok := err.(appserver.ProtocolError); !ok || code.Code != wire.CodeConsentChanged {
		t.Fatalf("late revocation: %v", err)
	}
}

// switchableCockpitBackend answers whatever view the test set last, as the shared backend does after a consent change.
type switchableCockpitBackend struct {
	appserver.UnavailableBackend
	view *appserver.View
}

func (b switchableCockpitBackend) Get(ctx context.Context) (appserver.View, error) {
	return *b.view, ctx.Err()
}
func (b switchableCockpitBackend) CurrentStamp(ctx context.Context) (appserver.Stamp, error) {
	return b.view.Stamp, ctx.Err()
}

// countingCockpitSource counts the display reads an admitted query makes.
type countingCockpitSource struct {
	sharedCockpit
	reads *int
}

func (s countingCockpitSource) ReadCockpit(ctx context.Context, a queries.CockpitAdmission) (wire.CockpitData, error) {
	*s.reads++
	return s.sharedCockpit.ReadCockpit(ctx, a)
}

// The app shows its normal empty cockpit for exactly this answer: with no allowed scope the query is refused as
// consent_rejected, nothing is read and no data leaves, even when the projection still holds a reading. The next allowed
// generation answers, and switching the readers off again refuses again. Also when the set empties at one generation.
func TestCockpitQueryWithNoAllowedScopeIsConsentRejectedAndReadsNothing(t *testing.T) {
	ref := "0123456789abcdef"
	projection := rows.Projection{RowsVersion: rows.Version, Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{{SubscriptionRef: &ref}}}}}
	view, reads := appserver.View{}, 0
	backend := switchableCockpitBackend{view: &view}
	handler, err := queries.CockpitHandler(queries.CockpitConfig{State: backend, Source: countingCockpitSource{sharedCockpit{backend: backend}, &reads}})
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct {
		name       string
		generation uint64
		scopes     []string
	}{
		{"readers off", 1, nil},
		{"allowed", 2, []string{"codex.runtime_usage"}},
		{"readers off again", 3, []string{}},
		{"allowed again", 4, []string{"codex.runtime_usage"}},
		{"emptied at the same generation", 4, nil},
	} {
		t.Run(step.name, func(t *testing.T) {
			reads = 0
			view = appserver.View{Stamp: appserver.Stamp{Epoch: "synthetic", Generation: step.generation}, Scopes: step.scopes, Projection: projection}
			reply, err := handler.Handle(context.Background(), json.RawMessage(`{}`), view.Stamp)
			if len(step.scopes) > 0 {
				if err != nil || reads != 1 || reply.Stamp != view.Stamp {
					t.Fatalf("allowed query: %+v reads=%d %v", reply.Stamp, reads, err)
				}
				return
			}
			if code, ok := err.(appserver.ProtocolError); !ok || code.Code != wire.CodeConsentRejected {
				t.Fatalf("no allowed scope: %v", err)
			}
			if reads != 0 || reply.Data != nil {
				t.Fatalf("a refused query read %d times or returned data", reads)
			}
		})
	}
}
