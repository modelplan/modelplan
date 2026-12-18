// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"io"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// changingQuotaBackend serves one quota window whose remaining percentage the test changes.
type changingQuotaBackend struct {
	appserver.UnavailableBackend
	mu        sync.Mutex
	remaining float64
	until     time.Time
	changed   chan struct{}
}

var changingQuotaStamp = appserver.Stamp{Epoch: "aud-06", Generation: 1}

func (b *changingQuotaBackend) set(remaining float64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.remaining = remaining
}
func (b *changingQuotaBackend) Get(ctx context.Context) (appserver.View, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	ref, remaining, until := "0123456789abcdef", b.remaining, b.until
	return appserver.View{Stamp: changingQuotaStamp, Scopes: []string{"codex.runtime_usage"},
		Projection: rows.Projection{RowsVersion: rows.Version, ConsentGeneration: 1, Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock},
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{{ID: "weekly", Current: true, ValidUntil: &until, RemainingPercent: &remaining}}}}}}},
		Consent: wire.ConsentFacts{Scopes: []wire.ConsentScope{}}, Diagnostics: []wire.ScopeDiag{}}, ctx.Err()
}
func (b *changingQuotaBackend) Publish(ctx context.Context, _ appserver.Stamp, write func() error) error {
	return write()
}
func (b *changingQuotaBackend) Changes(context.Context) <-chan struct{} { return b.changed }

// pausedCockpit stops after the view was read, where history and details are built.
type pausedCockpit struct {
	sharedCockpit
	admitted, resume chan struct{}
}

func (p pausedCockpit) ReadCockpit(ctx context.Context, a queries.CockpitAdmission) (wire.CockpitData, error) {
	p.admitted <- struct{}{}
	<-p.resume
	return p.sharedCockpit.ReadCockpit(ctx, a)
}

// AUD-06: the quota rows and the reminders of one cockpit reply come from one view, whichever way the
// quota moves while the reply is built and whether or not the subscriber's view moved with it.
func TestCockpitReplyTakesRowsAndRemindersFromOneView(t *testing.T) {
	const healthy, critical = 80.0, 10.0
	for name, tc := range map[string]struct {
		before, after float64
		during        bool // the subscriber's view changes while the reply is built; otherwise just before the query, unannounced
		acknowledge   bool
		remaining     float64
		reminders     int
	}{
		"quota runs low during the reply":         {before: healthy, after: critical, during: true, remaining: healthy, reminders: 0},
		"quota recovers during the reply":         {before: critical, after: healthy, during: true, remaining: critical, reminders: 1},
		"the query reads a newer low quota first": {before: healthy, after: critical, remaining: critical, reminders: 1},
		"the query reads a recovered quota first": {before: critical, after: healthy, remaining: healthy, reminders: 0},
		"acknowledged during the reply":           {before: critical, after: critical, during: true, acknowledge: true, remaining: critical, reminders: 0},
	} {
		t.Run(name, func(t *testing.T) {
			backend := &changingQuotaBackend{remaining: tc.before, until: time.Now().Add(time.Hour), changed: make(chan struct{}, 1)}
			source := pausedCockpit{sharedCockpit{backend: backend}, make(chan struct{}, 1), make(chan struct{}, 4)}
			handler, err := queries.CockpitHandler(queries.CockpitConfig{State: backend, Source: source})
			if err != nil {
				t.Fatal(err)
			}
			inR, inW := io.Pipe()
			outR, outW := io.Pipe()
			server := appserver.New(appserver.Config{Backend: backend, Handlers: map[string]appserver.Handler{"cockpit/query": handler}})
			served := make(chan struct{})
			go func() { defer close(served); _ = server.Serve(context.Background(), inR, outW) }()
			messages := make(chan map[string]json.RawMessage, 64)
			go func() {
				defer close(messages)
				for decoder := json.NewDecoder(outR); ; {
					var m map[string]json.RawMessage
					if decoder.Decode(&m) != nil {
						return
					}
					messages <- m
				}
			}()
			defer func() { _ = inW.Close(); _ = outR.Close(); <-served }()
			in := json.NewEncoder(inW)
			send := func(id int, method string, p any) {
				t.Helper()
				raw, _ := json.Marshal(p)
				if err := in.Encode(wire.Request{JSONRPC: wire.JSONRPC, ID: json.RawMessage(strconv.Itoa(id)), Method: method, Params: raw}); err != nil {
					t.Fatal(err)
				}
			}
			type reading struct {
				remaining float64
				ids       []string
			}
			// next returns the projection of the message with this id, or of the next rows update.
			next := func(id string) reading {
				t.Helper()
				for m := range messages {
					raw := m["result"]
					if id == "" && string(m["method"]) == "\"rows/changed\"" {
						raw = m["params"]
					} else if id == "" || string(m["id"]) != id {
						continue
					}
					if m["error"] != nil {
						t.Fatalf("%s: %s", id, m["error"])
					}
					var reply wire.Envelope[struct{ Projection wire.RowsProjection }]
					if err := json.Unmarshal(raw, &reply); err != nil {
						t.Fatal(err)
					}
					got := reading{remaining: -1}
					if p := reply.Data.Projection; len(p.Rows) == 1 {
						got.remaining = *p.Rows[0].Accounts[0].Windows[0].RemainingPercent
						for _, record := range p.Unread.Records {
							got.ids = append(got.ids, record.ID)
						}
					}
					return got
				}
				t.Fatal("the session ended")
				return reading{}
			}
			send(1, "initialize", wire.InitializeParams{SessionID: "aud06", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{appserver.CapabilityUnreadRecordsV1}})
			next("1")
			send(2, "rows/subscribe", wire.Empty{})
			opened := next("2")
			if !tc.during {
				backend.set(tc.after)
			}
			send(3, "cockpit/query", wire.Empty{})
			<-source.admitted
			if tc.acknowledge {
				send(4, "unread/acknowledge", wire.UnreadAcknowledgeParams{IDs: opened.ids})
				next("4")
			} else if tc.during {
				backend.set(tc.after)
				backend.changed <- struct{}{}
				next("")
			}
			source.resume <- struct{}{}
			reply := next("3")
			if reply.remaining != tc.remaining || len(reply.ids) != tc.reminders {
				t.Fatalf("one reply shows %v%% remaining with %d reminders, want %v%% with %d", reply.remaining, len(reply.ids), tc.remaining, tc.reminders)
			}
			// The next reply is the newest view, with the same reminder where the condition is the same.
			source.resume <- struct{}{}
			send(5, "cockpit/query", wire.Empty{})
			newest, want := next("5"), 0
			if tc.after == critical && !tc.acknowledge {
				want = 1
			}
			if newest.remaining != tc.after || len(newest.ids) != want {
				t.Fatalf("the next reply shows %v%% with %d reminders, want %v%% with %d", newest.remaining, len(newest.ids), tc.after, want)
			}
			if !tc.during && want == 1 && newest.ids[0] != reply.ids[0] {
				t.Fatal("one condition changed its reminder ID between two replies")
			}
		})
	}
}
