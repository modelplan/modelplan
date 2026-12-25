// SPDX-License-Identifier: MIT
package rows_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// #3351: the app decodes every list of the rows message as an array. A list that is nil in Go is null on the wire, the
// app then refuses the whole message and holds no row of any tool. So the message of every cause is taken from the
// app-server, for a client with the app's own capabilities, and read against the wire schema.
func TestRowsMessageNeverHasNullWhereTheSchemaDeclaresAList(t *testing.T) {
	schema := testenv.ReadRowsSchema(t)
	backend := &listBackend{}
	backend.set(rows.Build(rows.Input{Now: time.Now(), ConsentGeneration: 1}))
	client := startListClient(t, backend, testenv.AppCapabilities(t))

	const ref = "00000000000000a1"
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	hourAgo, inAnHour, left := now.Add(-time.Hour), now.Add(time.Hour), 40.0
	week := int64(7 * 24 * 60 * 60)
	words := append(rows.SignalWords(), rows.SignalWord{}) // the last one: no failure at all
	// The tools of the report, the one with a Keychain step, and one that is none of them.
	tools := []string{}
	for i, provider := range providerdesc.All().Providers {
		if i < 2 || provider.ID == "claude" || provider.ID == "kiro" || provider.ID == "copilot" {
			tools = append(tools, provider.ID)
		}
	}
	problems, built := map[string]string{}, 0
	for _, word := range words {
		for _, tool := range tools {
			for _, profile := range []bool{false, true} {
				for _, earlier := range []string{"never read", "read before", "read before without an account", "with a kept reading"} {
					for _, consent := range []rows.Consent{rows.ConsentAllowed, rows.ConsentDenied, rows.ConsentUnset} {
						in := rows.Input{Now: now, ConsentGeneration: 1,
							Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
							Consents:  []rows.ConsentRecord{{ToolID: tool, Generation: 1, State: consent}}}
						attempt := rows.ProfileState{ToolID: tool, ProfileKey: "p", LatestAttempt: rows.AttemptResultSucceeded, AttemptedAt: &hourAgo, ObservedAt: &hourAgo}
						switch word.Channel {
						case rows.SignalError, rows.SignalStatus:
							attempt.LatestAttempt, attempt.LastFailure = rows.AttemptResultFailed, &rows.FailureInput{Code: word.Value, At: &hourAgo}
							if !profile { // what a sign-out leaves: the source's report and no login profile
								source := rows.SourceState{ToolID: tool, ErrorCode: word.Value}
								if word.Channel == rows.SignalStatus {
									source = rows.SourceState{ToolID: tool, Status: word.Value}
								}
								in.Sources = []rows.SourceState{source}
							}
						case rows.SignalBlocked:
							in.Admissions = []rows.Admission{{ToolID: tool, Veto: word.Value}}
						case rows.SignalDetection:
							in.Catalogue[0].Status = word.Value
						case rows.SignalKeychain:
							in.KeychainBlocks = []rows.KeychainBlock{{ToolID: tool, Blocked: true, Status: word.Value}}
						}
						if profile {
							in.Profiles = []rows.ProfileState{attempt}
						}
						subscription := ref
						switch earlier {
						case "read before":
							in.Established = map[string]rows.Established{tool: {SubscriptionRefs: []string{ref}, ReadAt: map[string]time.Time{ref: hourAgo}}}
						case "read before without an account":
							in.Established = map[string]rows.Established{tool: {}}
						case "with a kept reading":
							in.Established = map[string]rows.Established{tool: {SubscriptionRefs: []string{ref}}}
							in.Accounts = []rows.AccountInput{{ToolID: tool, ProfileKey: "p", Route: rows.RouteSavedLoginAPI, SubscriptionRef: &subscription,
								Windows: []rows.WindowInput{{Kind: "weekly", DurationSeconds: &week, RemainingPercent: &left, ResetsAt: &inAnHour, ObservedAt: &hourAgo}}}}
						}
						backend.set(rows.Build(in))
						built++
						where := fmt.Sprintf("%s, %s %q, profile %t, %s, consent %s", tool, word.Channel, word.Value, profile, earlier, consent)
						for _, path := range schema.NullLists(t, client.subscribe(t)) {
							if _, ok := problems[path]; !ok {
								problems[path] = where
							}
						}
					}
				}
			}
		}
	}
	for path, first := range problems {
		t.Errorf("%s is null, the schema declares a list; first: %s", path, first)
	}
	// The walk must have reached the lists: a schema it cannot follow would pass everything.
	for _, key := range []string{"rows", "accounts", "surfaces", "windows", "quotaDisplay", "forecasts", "resetEvents"} {
		if schema.Seen[key] == 0 {
			t.Errorf("no %q list was checked in %d messages", key, built)
		}
	}
}

// listBackend hands the app-server the projection under test.
type listBackend struct {
	mu         sync.Mutex
	projection rows.Projection
}

func (b *listBackend) set(p rows.Projection) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.projection = p
}
func (b *listBackend) Get(context.Context) (appserver.View, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	events := []rows.ResetEvent(nil)
	return appserver.View{Stamp: appserver.Stamp{Epoch: "epoch-lists", Generation: 1}, Projection: b.projection, ResetEvents: &events,
		Consent: wire.ConsentFacts{Scopes: []wire.ConsentScope{}}, Diagnostics: []wire.ScopeDiag{}, Health: wire.Health{State: wire.HealthReady, Code: "ok"}}, nil
}
func (b *listBackend) Publish(_ context.Context, _ appserver.Stamp, write func() error) error {
	return write()
}
func (b *listBackend) Grant(context.Context, wire.ConsentGrantParams) (appserver.GrantResult, error) {
	return appserver.GrantResult{}, appserver.ProtocolError{Code: wire.CodeInternal}
}
func (b *listBackend) Changes(context.Context) <-chan struct{} { return nil }

type listClient struct {
	in   io.Writer
	out  *bufio.Reader
	next int
}

func startListClient(t *testing.T, backend appserver.Backend, capabilities []string) *listClient {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan struct{})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	go func() {
		defer close(done)
		_ = appserver.New(appserver.Config{Backend: backend}).Serve(ctx, inR, outW)
	}()
	t.Cleanup(func() {
		cancel()
		_ = inW.Close()
		_ = outR.Close()
		<-done
	})
	client := &listClient{in: inW, out: bufio.NewReader(outR)}
	client.call(t, "initialize", wire.InitializeParams{SessionID: "s-lists", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: slices.Clone(capabilities)})
	return client
}

func (c *listClient) call(t *testing.T, method string, params any) json.RawMessage {
	t.Helper()
	c.next++
	raw, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	request, err := json.Marshal(wire.Request{JSONRPC: wire.JSONRPC, ID: json.RawMessage(fmt.Sprint(c.next)), Method: method, Params: raw})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.in.Write(append(request, '\n')); err != nil {
		t.Fatal(err)
	}
	for {
		line, err := c.out.ReadBytes('\n')
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		var reply struct {
			ID     json.RawMessage `json:"id"`
			Result json.RawMessage `json:"result"`
			Error  json.RawMessage `json:"error"`
		}
		if err := json.Unmarshal(line, &reply); err != nil {
			t.Fatal(err)
		}
		if string(reply.ID) != fmt.Sprint(c.next) {
			continue // a notification
		}
		if reply.Error != nil {
			t.Fatalf("%s: %s", method, reply.Error)
		}
		return reply.Result
	}
}

// subscribe is the rows message of the view the backend holds now.
func (c *listClient) subscribe(t *testing.T) json.RawMessage {
	t.Helper()
	return c.call(t, "rows/subscribe", wire.Empty{})
}
