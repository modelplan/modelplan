// SPDX-License-Identifier: MIT
package quota_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// The journeys of #3219: the user acts, or the network comes back, and then expects a read. Each runs
// the app's scheduler and the tool's real reader against a synthetic provider, on a clock the test sets.

type readAgainRig struct {
	t     *testing.T
	tool  quota.ReadAgainTool
	s     *appserver.RefreshScheduler
	mu    sync.Mutex
	now   time.Time
	calls int // provider calls seen so far
	// started counts the scheduler's runs; settled is its value when the last one gave its slot back.
	started, settled int
	readAt           time.Time // the clock when the newest read began
}

func (r *readAgainRig) idle() bool { r.mu.Lock(); defer r.mu.Unlock(); return r.settled == r.started }

func (r *readAgainRig) clock() time.Time { r.mu.Lock(); defer r.mu.Unlock(); return r.now }

// The scheduler asks its backend only for the consent stamp and the scopes.
func (r *readAgainRig) Get(context.Context) (appserver.View, error) {
	fence := consent.Capture().Fence()
	return appserver.View{Stamp: appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}, Scopes: []string{r.tool.Scope}}, nil
}
func (r *readAgainRig) Publish(context.Context, appserver.Stamp, func() error) error { return nil }
func (r *readAgainRig) Changes(context.Context) <-chan struct{}                      { return nil }
func (r *readAgainRig) Grant(context.Context, wire.ConsentGrantParams) (appserver.GrantResult, error) {
	return appserver.GrantResult{}, nil
}

func newReadAgainRig(t *testing.T, name, answer string) *readAgainRig {
	t.Helper()
	return startReadAgainRig(t, quota.ReadAgainTools[name], answer)
}

func startReadAgainRig(t *testing.T, tool func(*testing.T, func() time.Time) quota.ReadAgainTool, answer string) *readAgainRig {
	t.Helper()
	r := &readAgainRig{t: t}
	r.tool = tool(t, r.clock)
	r.now = r.tool.Start
	r.tool.Answer(answer)
	r.s = appserver.NewRefreshScheduler(context.Background(), appserver.RefreshConfig{Backend: r, Paths: r.tool.Paths, Now: r.clock,
		Changed: func() { r.mu.Lock(); r.settled = r.started; r.mu.Unlock() },
		Run: func(ctx context.Context, p quota.Paths, scope string, at time.Time) error {
			r.mu.Lock()
			r.started++
			if scope == r.tool.Scope {
				r.readAt = at
			}
			r.mu.Unlock()
			if scope != r.tool.Scope { // another source of the same tool: not this journey's
				return nil
			}
			return quota.ExecuteScopeRefresh(ctx, p, scope, at)
		}})
	t.Cleanup(r.s.Close)
	r.s.StartAutomatic()
	if r.tool.Asked {
		r.refresh()
	}
	r.wantRead("the first read")
	return r
}

// at moves the clock and wakes the automatic pass, as its own minute does.
func (r *readAgainRig) at(minute time.Duration) { r.after(minute * time.Minute) }
func (r *readAgainRig) after(d time.Duration) {
	r.mu.Lock()
	r.now = r.tool.Start.Add(d)
	r.mu.Unlock()
	r.signal(wire.SignalUnlock)
}
func (r *readAgainRig) signal(kind wire.SystemSignalKind) { r.s.Signal(wire.SystemSignal{Kind: kind}) }
func (r *readAgainRig) refresh() {
	r.t.Helper()
	if _, _, err := r.s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{r.tool.Scope}}); err != nil {
		r.t.Fatal(err)
	}
}

func (r *readAgainRig) wantRead(step string) {
	r.t.Helper()
	for deadline := time.Now().Add(3 * time.Second); r.tool.Calls() == r.calls; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			r.t.Fatalf("%s: the provider was not asked", step)
		}
	}
	for deadline := time.Now().Add(30 * time.Second); !r.idle(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			r.t.Fatalf("%s: the read did not end", step)
		}
	}
	r.calls = r.tool.Calls()
}

func (r *readAgainRig) wantNone(step string) {
	r.t.Helper()
	time.Sleep(200 * time.Millisecond)
	if r.tool.Calls() != r.calls {
		r.t.Fatalf("%s: the provider was asked too early", step)
	}
}

// manualAtFloor: a refresh the user asks for waits for the five-minute floor alone.
func (r *readAgainRig) manualAtFloor(last time.Duration) {
	r.t.Helper()
	r.at(last + 4)
	r.refresh()
	r.wantNone("a refresh inside the floor")
	r.at(last + 5)
	r.refresh()
	r.wantRead("a refresh at the floor")
}

// networkReturns: the read failed without a network, and the network came back.
func (r *readAgainRig) networkReturns() {
	r.t.Helper()
	r.signal(wire.SignalNetworkLost)
	r.at(2)
	r.tool.Answer("")
	r.signal(wire.SignalNetworkReturned)
	r.wantNone("the network returned inside the floor")
	r.at(5)
	r.wantRead("the network returned")
}

func TestReadAgainClaude(t *testing.T) {
	t.Run("C10 the network returns", func(t *testing.T) { newReadAgainRig(t, "claude", "network").networkReturns() })
	t.Run("a Retry-After outlasts the network", func(t *testing.T) {
		r := newReadAgainRig(t, "claude", "retry-after")
		r.tool.Answer("")
		r.at(1)
		r.signal(wire.SignalNetworkLost)
		r.signal(wire.SignalNetworkReturned)
		r.at(30)
		r.refresh()
		r.wantNone("inside the Retry-After")
		r.at(61)
		r.wantRead("after the Retry-After")
	})
	t.Run("the network does not end another back-off", func(t *testing.T) {
		r := newReadAgainRig(t, "claude", "expired")
		r.at(1)
		r.signal(wire.SignalNetworkLost)
		r.signal(wire.SignalNetworkReturned)
		r.at(6)
		r.wantNone("a refused sign-in")
	})
}

func TestPublicAnswerAfterThreeCodexTimeouts(t *testing.T) {
	r := startReadAgainRig(t, quota.CodexTimeoutTool, "")
	r.tool.Answer("timeout")
	for _, minute := range []time.Duration{5, 11, 17} {
		r.at(minute)
		r.wantRead("the next timeout")
	}
	if wait := quota.CodexFailureWait(r.tool.Cache); wait != quota.AccountEvery {
		t.Fatalf("after three timeouts the wait is %v", wait)
	}
	r.tool.Answer("")
	// The public pointer answers, even though the next request for the manifest fails.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/publications/current.json" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{"schemaVersion":1,"publicationId":"0123456789abcdef01234567","manifestHash":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}`))
	}))
	defer server.Close()
	r.at(19)
	client, err := publication.New(server.URL, &store.Store{Dir: t.TempDir()}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Sync(r.s.ObserveNetwork(context.Background()), false); err == nil {
		t.Fatal("expected the manifest request to fail")
	}
	r.after(22*time.Minute - time.Second)
	r.wantNone("inside the floor")
	r.at(22)
	r.wantRead("the next account read after the public answer")
}

func TestReadAgainCodex(t *testing.T) {
	t.Run("A1 signing in again", func(t *testing.T) {
		r := newReadAgainRig(t, "codex", "")
		r.tool.Answer("signed-out")
		r.at(5)
		r.wantRead("the read that finds the sign-in gone")
		r.at(9)
		r.tool.Answer("")
		r.tool.SignIn()
		r.at(9)
		r.wantNone("inside the floor")
		r.at(10)
		r.wantRead("after signing in again")
	})
	t.Run("a new sign-in that is refused too keeps the normal back-off", func(t *testing.T) {
		r := newReadAgainRig(t, "codex", "")
		r.tool.Answer("signed-out")
		r.tool.SignIn()
		r.at(5)
		r.wantRead("the new sign-in at the floor")
		plan, err := quota.PlanScopeRefresh(r.tool.Paths(consent.Capture()), r.tool.Scope, r.clock())
		if want := r.tool.Start.Add(35 * time.Minute); err != nil || plan.Early || !plan.At.Equal(want) {
			t.Fatalf("the next automatic read is at %v, early %v (%v), want 30 minutes after the failure", plan.At.Sub(r.tool.Start), plan.Early, err)
		}
		for minute := time.Duration(10); minute < 35; minute += 6 {
			r.at(minute)
			r.wantNone("inside the back-off")
		}
		r.at(36)
		r.wantRead("after the back-off")
	})
}

// #3345: the first reading counts as a change. An unchanged reading an hour later
// leaves the last change old enough for a 15-minute interval.
func TestIssue3345RuntimeRhythm(t *testing.T) {
	for _, tool := range []string{"antigravity", "kiro"} {
		for _, signal := range []string{"no signal", "wake", "look"} {
			t.Run(tool+"/"+signal, func(t *testing.T) {
				r := newReadAgainRig(t, tool, "")
				r.at(60)
				r.wantRead("unchanged reading after an hour")
				r.at(64)
				r.wantNone("before the signal")

				plan, err := quota.PlanScopeRefresh(r.tool.Paths(consent.Capture()), r.tool.Scope, r.clock())
				quietDeadline := r.tool.Start.Add(75 * time.Minute)
				if err != nil || !plan.Admitted || !plan.BudgetKnown || !plan.At.Equal(quietDeadline) {
					t.Fatalf("quiet deadline %v, want %v (%v)", plan.At, quietDeadline, err)
				}

				switch signal {
				case "wake":
					r.signal(wire.SignalWake)
				case "look":
					view := r.s.Looks(appserver.Handler{Handle: func(context.Context, json.RawMessage, appserver.Stamp) (appserver.Reply, error) {
						return appserver.Reply{}, nil
					}})
					if _, err := view.Handle(context.Background(), nil, appserver.Stamp{}); err != nil {
						t.Fatal(err)
					}
				}
				r.wantNone("inside the floor")
				r.at(65)
				if signal == "no signal" {
					r.wantNone("at the floor without a signal")
					r.at(75)
					r.wantRead("at the quiet deadline")
				} else {
					r.wantRead("at the floor after " + signal)
				}
			})
		}
	}
}

func TestReadAgainAntigravity(t *testing.T) {
	t.Run("G9 a refresh after a good read", func(t *testing.T) { newReadAgainRig(t, "antigravity", "").manualAtFloor(0) })
	t.Run("H2 a refresh after an expired sign-in", func(t *testing.T) {
		newReadAgainRig(t, "antigravity", "expired").manualAtFloor(0)
	})
	t.Run("H2 an expired sign-in is tried again", func(t *testing.T) {
		r := newReadAgainRig(t, "antigravity", "expired")
		r.tool.Answer("")
		r.at(9)
		r.wantNone("inside the back-off")
		r.at(11)
		r.wantRead("after the back-off")
	})
}

func TestReadAgainKiro(t *testing.T) {
	t.Run("K5 a refresh after a good read", func(t *testing.T) { newReadAgainRig(t, "kiro", "").manualAtFloor(0) })
	t.Run("K3 a refresh after signing in", func(t *testing.T) { newReadAgainRig(t, "kiro", "signed-out").manualAtFloor(0) })
}

func TestReadAgainCopilot(t *testing.T) {
	t.Run("P2 a refresh after a good read", func(t *testing.T) { newReadAgainRig(t, "copilot", "").manualAtFloor(0) })
	t.Run("P1 a refresh after an expired sign-in", func(t *testing.T) { newReadAgainRig(t, "copilot", "expired").manualAtFloor(0) })
	t.Run("P1 and P3 an expired sign-in is tried again after 10, then 20 minutes", func(t *testing.T) {
		r := newReadAgainRig(t, "copilot", "expired")
		r.at(9)
		r.wantNone("inside the first back-off")
		r.at(11)
		r.wantRead("after the first back-off")
		r.at(30)
		r.wantNone("inside the second back-off")
		r.at(32)
		r.wantRead("after the second back-off")
	})
	t.Run("P5 the network returns", func(t *testing.T) {
		if testing.Short() {
			t.Skip("waits for the reader's own 20-second limit")
		}
		newReadAgainRig(t, "copilot", "timeout").networkReturns()
	})
}

func TestReadAgainZCode(t *testing.T) {
	for route, rows := range map[string][3]string{"zcode key": {"K1", "K3", "K4"}, "zcode sign-in": {"S1", "S3", "S4"}} {
		t.Run(rows[0]+" a refresh after a good read", func(t *testing.T) { newReadAgainRig(t, route, "").manualAtFloor(0) })
		t.Run(rows[1]+" the network returns", func(t *testing.T) { newReadAgainRig(t, route, "network").networkReturns() })
		t.Run(rows[2]+" a new key or sign-in after a failure with no reading", func(t *testing.T) {
			r := newReadAgainRig(t, route, "expired")
			r.at(2)
			r.wantNone("inside the back-off")
			r.tool.Answer("")
			r.tool.SignIn()
			r.at(4)
			r.wantNone("inside the floor")
			r.at(5)
			r.wantRead("after the new key or sign-in")
		})
	}
}
