// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// #3344, the journey the packaged measurement walks (desktop/native/tools/perf/packaged_perf.py): Codex
// fails four times, answers again, and 31 seconds after the last read the person presses Retry. The
// scheduler, the reader and the rows are the engine's own; the provider is a script and the clock is
// the test's. The app is started again before the press, as the measurement does, or keeps running.
func TestRetryAfterFourFailedReadsPublishesAFreshReading(t *testing.T) {
	for name, restart := range map[string]bool{"the app keeps running": false, "the app was started again": true} {
		t.Run(name, func(t *testing.T) {
			testenv.IsolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_CODEX_ACCOUNT", "")
			dir, codexHome, cache := t.TempDir(), t.TempDir(), t.TempDir()
			t.Setenv("CODEX_HOME", codexHome)
			readable, calls, bin := filepath.Join(dir, "readable"), filepath.Join(dir, "calls"), filepath.Join(dir, "codex")
			clock := &syntheticRefreshClock{now: time.Now().UTC().Truncate(time.Second)}
			writeRetryFile(t, bin, `#!/bin/sh
[ "$1" = app-server ] || exit 2
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":'"$id"',"result":{"userAgent":"synthetic"}}' ;;
    *'"method":"account/read"'*) echo '{"id":'"$id"',"result":{"account":{"type":"chatgpt","email":"journey@example.invalid","planType":"pro"}}}' ;;
    *'"method":"account/rateLimits/read"'*) echo read >> "`+calls+`"
      if [ -e "`+readable+`" ]; then echo '{"id":'"$id"',"result":{"rateLimits":{"planType":"pro","limitId":"codex","primary":{"usedPercent":63,"windowDurationMins":300,"resetsAt":'"$(($(date +%s) + 7200))"'}}}}'
      else echo '{"id":'"$id"',"error":{"message":"synthetic provider unreadable"}}'; fi ;;
    *'"id":'*) echo '{"id":'"$id"',"error":{"message":"unsupported synthetic method"}}' ;;
  esac
done
`, 0o700)
			t.Setenv("MODELPLAN_CODEX", bin)
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, "codex", true, "native:codex", quota.BackendNative, clock.read())
			}); err != nil {
				t.Fatal(err)
			}
			paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
			backend, err := NewSharedBackend(SharedConfig{now: clock.read, Paths: paths,
				Detect: func() detect.Report {
					return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "codex", Preferred: "native", ReaderID: "native:codex"}, Detected: true}}}
				}, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
			if err != nil {
				t.Fatal(err)
			}
			count := func() int { b, _ := os.ReadFile(calls); return strings.Count(string(b), "\n") }
			row := func() rows.Row {
				view, err := backend.Get(context.Background())
				if err != nil {
					t.Fatal(err)
				}
				for _, row := range view.Projection.Rows {
					if row.ID == "codex" {
						return row
					}
				}
				t.Fatal("no Codex row")
				return rows.Row{}
			}
			start := func() *RefreshScheduler {
				s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read, Changed: backend.Notify, Run: quota.ExecuteScopeRefresh})
				t.Cleanup(s.Close)
				backend.WithholdFailures = s.WithholdFirstFailures
				s.StartAutomatic()
				return s
			}
			settled := func(s *RefreshScheduler, reads int, step string) {
				t.Helper()
				for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(5 * time.Millisecond) {
					s.mu.Lock()
					until, pending := s.pending["codex"]
					_, queued := s.scheduled["codex"]
					s.mu.Unlock()
					if count() == reads && (!pending || queued && until.After(clock.read())) {
						return
					}
					if time.Now().After(deadline) {
						t.Fatalf("%s: %d reads, want %d; row %s %s", step, count(), reads, row().State, row().Reason.Code)
					}
				}
			}
			s := start()
			settled(s, 1, "the first read")
			last := clock.read()
			for reads := 2; reads <= 4; reads++ {
				last = last.Add(quota.CodexFailureWait(cache) + 30*time.Second) // past the scheduler's own spread
				clock.set(last)
				signalAutomatic(s)
				settled(s, reads, "a failed read")
			}
			if got := row(); got.State != rows.StateFailed {
				t.Fatalf("after four failures the row is %s %s", got.State, got.Reason.Code)
			}
			if restart {
				s.Close()
				clock.set(last.Add(15 * time.Second))
				s = start()
				time.Sleep(200 * time.Millisecond)
				settled(s, 4, "the start of the app reads nothing by itself")
			}
			writeRetryFile(t, readable, "", 0o600)
			clock.set(last.Add(31 * time.Second))
			scheduled, _, err := s.Request(context.Background(), wire.RefreshRequestParams{})
			if err != nil || !slices.ContainsFunc(scheduled, func(r wire.RefreshScheduled) bool {
				return r.Scope == consent.ScopeCodexRuntimeUsage && r.DisabledReason == nil
			}) {
				t.Errorf("Retry was not admitted: %+v %v", scheduled, err)
			}
			settled(s, 5, "Retry")
			if got := row(); got.State != rows.StateFresh {
				t.Fatalf("after Retry the row is %s %s", got.State, got.Reason.Code)
			}
		})
	}
}

func writeRetryFile(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
}

// A press while the tool is being read asks for that read: the reply names no time (#3344). The read then fails, the
// 30 seconds between two presses hold, and the first press after them reads.
func TestAPressDuringAReadIsAnsweredWithThatRead(t *testing.T) {
	const scope = consent.ScopeCodexRuntimeUsage
	backend, paths, _ := refreshFixture(t, scope)
	clock := &syntheticRefreshClock{now: time.Now()}
	begun, release := make(chan struct{}, 4), make(chan struct{})
	var reserved atomic.Pointer[time.Time]
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read,
		Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
			// Like the reader's own state: a read that began reserved the next attempts.
			plan := quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}
			if last := reserved.Load(); last != nil {
				manual := last.Add(30 * time.Second)
				plan.At, plan.ManualAt = last.Add(5*time.Minute), &manual
			}
			return plan, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, _ string, at time.Time) error {
			reserved.Store(&at)
			begun <- struct{}{}
			select {
			case <-release:
			case <-ctx.Done():
			}
			return errors.New("synthetic failure")
		}})
	defer s.Close()
	press := func() wire.RefreshScheduled {
		t.Helper()
		got, _, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}})
		if err != nil || len(got) != 1 {
			t.Fatal(got, err)
		}
		return got[0]
	}
	reads := func(step string) {
		t.Helper()
		select {
		case <-begun:
		case <-time.After(10 * time.Second):
			t.Fatal(step + ": no read")
		}
	}
	first := clock.read()
	if got := press(); got.DisabledReason != nil {
		t.Fatalf("the first press: %+v", got)
	}
	reads("the first press")
	for i := 1; i <= 2; i++ {
		clock.set(first.Add(time.Duration(i) * time.Second))
		if got := press(); got.DisabledReason != nil || !got.At.Equal(clock.read()) {
			t.Fatalf("press %d during the read names a time: %+v", i, got)
		}
	}
	// Nobody pressed: an automatic request keeps the end of the slot.
	if got, _, err := s.request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}}, true); err != nil || got[0].DisabledReason == nil || !got[0].At.After(clock.read()) {
		t.Fatalf("an automatic request during the read: %+v %v", got, err)
	}
	close(release)
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(time.Millisecond) {
		s.mu.Lock()
		_, busy := s.pending["codex"]
		s.mu.Unlock()
		if !busy {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the failed read kept its slot")
		}
	}
	clock.set(first.Add(31 * time.Second))
	if got := press(); got.DisabledReason != nil {
		t.Fatalf("the next allowed press: %+v", got)
	}
	reads("the next allowed press")
	if len(begun) != 0 {
		t.Fatal("the presses during the read left a second read behind")
	}
}

// A queued job keeps its real time: there the reply is a time at which the tool is read.
func TestAPressBeforeAQueuedReadKeepsItsTime(t *testing.T) {
	const scope = consent.ScopeCodexRuntimeUsage
	backend, paths, _ := refreshFixture(t, scope)
	clock := &syntheticRefreshClock{now: time.Now()}
	due := clock.read().Add(20 * time.Second)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read,
		Plan: func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: due}, nil
		},
		Run: func(context.Context, quota.Paths, string, time.Time) error { return nil }})
	defer s.Close()
	for i := 1; i <= 2; i++ {
		got, _, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}})
		if err != nil || got[0].DisabledReason == nil || *got[0].DisabledReason != wire.RefreshCooldown || !got[0].At.Equal(due) {
			t.Fatalf("press %d: %+v %v, want %s", i, got, err, due)
		}
	}
}

// The app was asked for the sign-in and has not answered: the slot is busy with no job queued, as during a read. The
// press is answered with the read that follows the sign-in, not with the end of the wait, when nothing is read.
func TestAPressDuringACredentialWaitNamesNoTime(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	backend, base, _ := refreshFixture(t, scope)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	paths := func(a consent.Admission) quota.Paths {
		p := base(a)
		p.ReaderAccess = &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"claude": {SavedLogin: true, Keychain: true, Generation: "synthetic",
			Profiles: []quota.ReaderProfile{{Root: filepath.Join(home, ".claude")}}}}}
		return p
	}
	clock := &syntheticRefreshClock{now: time.Now()}
	var asked atomic.Int32
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read,
		Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
		},
		Run:               func(context.Context, quota.Paths, string, time.Time) error { return nil },
		CredentialRequest: func(CredentialNeed) (string, error) { asked.Add(1); return "operation", nil }})
	defer s.Close()
	press := func(step string) {
		t.Helper()
		got, _, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}})
		if err != nil || got[0].DisabledReason != nil || !got[0].At.Equal(clock.read()) {
			t.Fatalf("%s: %+v %v", step, got, err)
		}
	}
	waits := func(want int32) {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); asked.Load() != want; time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("the app was asked %d times, want %d", asked.Load(), want)
			}
		}
	}
	press("the first press")
	waits(1)
	press("a press during the wait")
	waits(1)
	clock.set(clock.read().Add(wire.RequestTimeout + time.Second))
	press("a press after the wait")
	waits(2)
}

// The app's background credential operation runs inside the budgeted reader. Retry arrives
// after the consent store changes, while the server still has the original operation open.
func TestRetryDuringABrokerCredentialWaitReadsUnderNewConsent(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Setenv("MODELPLAN_READERS", "")
	backend, paths, _ := claudeGrantFixture(t)
	backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
	clock := &syntheticRefreshClock{now: time.Now().UTC()}
	const token = "synthetic-replacement"
	var reads atomic.Int32
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	http.DefaultTransport = credentialTestTransport{func(req *http.Request) (*http.Response, error) {
		if !quota.IsManualRefresh(req.Context()) || req.Header.Get("Authorization") != "Bearer "+token {
			t.Error("the provider did not receive the manual read with the replacement credential")
		}
		body := `{"account":{"uuid":"keychain-account"}}`
		if req.URL.Path == "/api/oauth/usage" {
			reads.Add(1)
			body = `{"five_hour":{"utilization":25}}`
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	}}

	broker := &CredentialBroker{PathsFor: paths}
	var server *Server
	s := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: backend, Paths: broker.Paths, Run: quota.ExecuteScopeRefresh, Now: clock.read,
		CredentialHold: func(provider string) (bool, time.Time) { return server.CredentialHold(provider) },
	})
	t.Cleanup(s.Close)
	c := startClient(t, Config{Backend: backend, Handlers: map[string]Handler{"refresh/request": s.Handler()}})
	server = c.server
	broker.Request = server.ReadCredential
	c.initializeWith(t, []string{"rows", "consent", "credentials", "refresh"})

	press := func(id int) {
		t.Helper()
		got := refreshReply(t, c, id, scope)[0]
		if got.DisabledReason != nil || !got.At.Equal(clock.read()) {
			t.Fatalf("Retry: %+v", got)
		}
	}
	press(2)
	first := credentialRequestOf(t, c)
	changeRetryConsent(t, backend)
	press(3)
	next := credentialRequestOf(t, c)
	if next.Data.Interactive || next.Data.Scope != scope || next.Data.OperationID == first.Data.OperationID ||
		next.ConsentGeneration != backend.view.Stamp.Generation || next.StoreEpoch != backend.view.Stamp.Epoch ||
		next.ConsentGeneration == first.ConsentGeneration {
		t.Fatalf("expected a fresh background operation under the new consent: %+v", next)
	}

	oldToken := "synthetic-old"
	c.send(t, 4, "credentials/result", wire.CredentialResult{OperationID: first.Data.OperationID, Outcome: wire.OutcomeOK, AccessToken: &oldToken})
	if reply := c.response(t, 4); reply["error"] == nil || errorOf(t, reply).Code != wire.CodeCredentialRejected {
		t.Fatal("the old credential was accepted")
	}
	if reads.Load() != 0 {
		t.Fatal("the old answer started a read")
	}
	newToken := token
	expires := clock.read().Add(time.Hour)
	c.send(t, 5, "credentials/result", wire.CredentialResult{
		OperationID: next.Data.OperationID, Outcome: wire.OutcomeOK, AccessToken: &newToken, ExpiresAt: &expires,
	})
	if reply := c.response(t, 5); reply["error"] != nil {
		t.Fatalf("replacement credential refused: %s", reply["error"])
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(time.Millisecond) {
		s.mu.Lock()
		_, busy := s.pending[refreshSource(scope)]
		s.mu.Unlock()
		if !busy {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the replacement read did not finish")
		}
	}
	if got := quota.ScopeRefreshOutcome(paths(consent.Capture()), scope, clock.read()); reads.Load() != 1 || got != "succeeded" {
		t.Fatalf("got %d usage reads, outcome %q, want one successful read", reads.Load(), got)
	}
}

func changeRetryConsent(t *testing.T, backend *memoryBackend) {
	t.Helper()
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "kiro", true, "native:kiro", quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	backend.mu.Lock()
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
	backend.mu.Unlock()
}

func TestAPressAfterAConsentChangeDuringACredentialWaitReads(t *testing.T) {
	retry := retryAfterCredentialConsentChange(t, false)
	if !retry.next.manualRefresh {
		t.Fatal("Retry asked for an automatic read")
	}
	token := "synthetic-grant"
	err := retry.scheduler.AcceptCredential(context.Background(), retry.current, retry.next, wire.CredentialResult{
		OperationID: "new", Outcome: wire.OutcomeOK, AccessToken: &token,
	})
	if err != nil || retry.reads.Load() != 1 {
		t.Fatalf("got %d reads under the new consent, want one: %v", retry.reads.Load(), err)
	}
}

func TestALateAnswerOfAnOldCredentialRequestLeavesTheNewOne(t *testing.T) {
	retry := retryAfterCredentialConsentChange(t, true)

	token := "synthetic-grant"
	err := retry.scheduler.AcceptCredential(context.Background(), retry.old, retry.first, wire.CredentialResult{
		OperationID: "old", Outcome: wire.OutcomeOK, AccessToken: &token,
	})
	if err != (ProtocolError{wire.CodeCredentialRejected}) || retry.reads.Load() != 0 {
		t.Fatalf("old answer: %v, %d reads", err, retry.reads.Load())
	}
	retry.scheduler.mu.Lock()
	until, busy := retry.scheduler.pending[retry.next.Provider]
	waiting := retry.scheduler.credentialWait[retry.next.Provider]
	retry.scheduler.mu.Unlock()
	if !busy || !waiting || !until.Equal(retry.clock.read().Add(wire.RequestTimeout)) {
		t.Fatal("the old answer cleared the new credential wait")
	}
}

type credentialRetry struct {
	scheduler    *RefreshScheduler
	clock        *syntheticRefreshClock
	old, current Stamp
	first, next  CredentialNeed
	reads        atomic.Int32
}

func retryAfterCredentialConsentChange(t *testing.T, expire bool) *credentialRetry {
	t.Helper()
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	backend, paths, _ := claudeGrantFixture(t)
	clock := &syntheticRefreshClock{now: time.Now()}
	requests := make(chan CredentialNeed, 2)
	operations := []string{"old", "new"}
	retry := &credentialRetry{clock: clock}
	s := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: backend, Paths: paths, Now: clock.read,
		Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
		},
		CredentialRequest: func(need CredentialNeed) (string, error) {
			id := operations[0]
			operations = operations[1:]
			requests <- need
			return id, nil
		},
		Run: func(context.Context, quota.Paths, string, time.Time) error {
			retry.reads.Add(1)
			return nil
		},
	})
	t.Cleanup(s.Close)
	press := func() Stamp {
		t.Helper()
		got, stamp, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeClaudeAccountUsageSavedLogin}})
		if err != nil || len(got) != 1 || got[0].DisabledReason != nil || !got[0].At.Equal(clock.read()) {
			t.Fatalf("Retry: %+v %v", got, err)
		}
		return stamp
	}
	old := press()
	need := awaitCredentialRequest(t, requests)
	changeRetryConsent(t, backend)
	if expire {
		clock.set(clock.read().Add(wire.RequestTimeout + time.Second))
	}
	current := press()
	if current == old {
		t.Fatal("consent did not change")
	}
	next := awaitCredentialRequest(t, requests)
	retry.scheduler = s
	retry.old, retry.current = old, current
	retry.first, retry.next = need, next
	return retry
}

func awaitCredentialRequest(t *testing.T, requests <-chan CredentialNeed) CredentialNeed {
	t.Helper()
	select {
	case need := <-requests:
		return need
	case <-time.After(3 * time.Second):
		t.Fatal("the app was not asked for the sign-in")
		return CredentialNeed{}
	}
}

// One press asks for every tool and the worker reads one at a time. A second press on a tool that still waits for the
// reads ahead of it is answered with that read, not with the end of its slot five minutes away (#3344).
func TestAPressOnAToolWaitingItsTurnIsAnsweredAsStarted(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "kiro", true, "native:kiro", quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
	backend.view.Scopes = append(backend.view.Scopes, consent.ScopeKiroRuntimeUsage)
	clock := &syntheticRefreshClock{now: time.Now()}
	start := clock.read()
	var kiroDue atomic.Pointer[time.Time]
	begun, release := make(chan string, 8), make(chan struct{})
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read,
		Plan: func(_ quota.Paths, scope string, at time.Time) (quota.ScopeRefreshPlan, error) {
			if due := kiroDue.Load(); due != nil && scope == consent.ScopeKiroRuntimeUsage && due.After(at) {
				at = *due
			}
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, scope string, _ time.Time) error {
			begun <- scope
			select {
			case <-release:
			case <-ctx.Done():
			}
			return nil
		}})
	defer s.Close()
	press := func(scopes ...string) []wire.RefreshScheduled {
		t.Helper()
		got, _, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: scopes})
		if err != nil || len(got) == 0 {
			t.Fatal(got, err)
		}
		return got
	}
	reads := func(want string) {
		t.Helper()
		select {
		case got := <-begun:
			if got != want {
				t.Fatalf("read %s, want %s", got, want)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("no read of " + want)
		}
	}
	press(consent.ScopeCodexRuntimeUsage)
	reads(consent.ScopeCodexRuntimeUsage) // and it blocks the worker
	press(consent.ScopeKiroRuntimeUsage)
	for i := 1; i <= 2; i++ {
		clock.set(start.Add(time.Duration(i) * time.Second))
		for _, got := range press(consent.ScopeCodexRuntimeUsage, consent.ScopeKiroRuntimeUsage) {
			if got.DisabledReason != nil || !got.At.Equal(clock.read()) {
				t.Fatalf("press %d while the read waits its turn names a time: %+v", i, got)
			}
		}
	}
	// Nobody pressed: an automatic request keeps the end of the slot.
	if got, _, err := s.request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeKiroRuntimeUsage}}, true); err != nil || got[0].DisabledReason == nil || !got[0].At.After(clock.read()) {
		t.Fatalf("an automatic request: %+v %v", got, err)
	}
	// The reader's own state moved on meanwhile: the waiting read will be planned to that time, and the reply names it.
	due := clock.read().Add(40 * time.Second)
	kiroDue.Store(&due)
	if got := press(consent.ScopeKiroRuntimeUsage)[0]; got.DisabledReason == nil || *got.DisabledReason != wire.RefreshCooldown || !got.At.Equal(due) {
		t.Fatalf("a press on a read with a later plan: %+v, want %s", got, due)
	}
	kiroDue.Store(nil)
	close(release)
	reads(consent.ScopeKiroRuntimeUsage)
	time.Sleep(50 * time.Millisecond)
	if len(begun) != 0 {
		t.Fatalf("the presses left another read behind: %s", <-begun)
	}
}

// A queued job with a real later time still names it, also when another tool's read is running.
func TestAPressBehindARunningReadKeepsAQueuedTime(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "kiro", true, "native:kiro", quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
	backend.view.Scopes = append(backend.view.Scopes, consent.ScopeKiroRuntimeUsage)
	clock := &syntheticRefreshClock{now: time.Now()}
	due := clock.read().Add(20 * time.Second)
	begun := make(chan struct{}, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read,
		Plan: func(_ quota.Paths, scope string, at time.Time) (quota.ScopeRefreshPlan, error) {
			if scope == consent.ScopeKiroRuntimeUsage {
				at = due
			}
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
			begun <- struct{}{}
			<-ctx.Done()
			return nil
		}})
	defer s.Close()
	for i := 1; i <= 3; i++ {
		got, _, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeCodexRuntimeUsage, consent.ScopeKiroRuntimeUsage}})
		if err != nil || got[0].DisabledReason != nil || got[1].DisabledReason == nil || *got[1].DisabledReason != wire.RefreshCooldown || !got[1].At.Equal(due) {
			t.Fatalf("press %d: %+v %v, want %s", i, got, err, due)
		}
		if i == 1 {
			select {
			case <-begun:
			case <-time.After(10 * time.Second):
				t.Fatal("no read")
			}
		}
	}
}

// The reader's file with its own limits cannot be read: nothing is read or queued, so the reply is not "it waits".
func TestAPressWithUnreadableLimitsPromisesNoRead(t *testing.T) {
	const scope = consent.ScopeCodexRuntimeUsage
	backend, paths, cache := refreshFixture(t, scope)
	path := filepath.Join(cache, "observed", "reader-attempts", "codex.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	writeRetryFile(t, path, "not the reader's file", 0o600)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(context.Context, quota.Paths, string, time.Time) error {
			t.Error("read without known limits")
			return nil
		}})
	defer s.Close()
	got, _, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}})
	if err != nil || got[0].DisabledReason == nil || *got[0].DisabledReason != wire.RefreshBudgetUnknown {
		t.Fatalf("%+v %v, want %s", got, err, wire.RefreshBudgetUnknown)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.scheduled) != 0 || len(s.pending) != 0 {
		t.Fatalf("queued: %v %v", s.scheduled, s.pending)
	}
}
