package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func TestCopilotAdmissionBeforeIO(t *testing.T) {
	isolateHome(t)
	bin, log := fakeCopilot(t)
	t.Setenv("MODELPLAN_COPILOT", bin)
	for _, mode := range []string{"off", "passive", "unknown"} {
		t.Setenv("MODELPLAN_READERS", mode)
		e := collectCopilot(context.Background(), nil, t.TempDir(), now)
		if e.Status != "error" {
			t.Fatal(e)
		}
	}
	t.Setenv("MODELPLAN_READERS", "")
	for _, access := range []CopilotAccess{{}, {Allowed: true, Denied: true}, {Allowed: true, LoginGeneration: "raw-account-canary"}} {
		ctx := WithCopilotAccess(context.Background(), access)
		e := collectCopilot(ctx, nil, t.TempDir(), now)
		if e.Status != "error" {
			t.Fatal(e)
		}
	}
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatal("spawn before admission")
	}
}
func TestCopilotAttemptGateAndLastGood(t *testing.T) {
	isolateHome(t)
	bin, log := fakeCopilot(t)
	t.Setenv("MODELPLAN_COPILOT", bin)
	cache := t.TempDir()
	readAt := time.Date(2026, 10, 31, 22, 0, 0, 0, time.UTC)
	ctx := context.Background()
	if e := collectCopilot(ctx, nil, cache, readAt); e.Status != "ok" {
		t.Fatal(e)
	}
	before, _ := os.ReadFile(log)
	for _, at := range []time.Time{readAt.Add(time.Minute), readAt.Add(-time.Hour), readAt.Add(5 * time.Minute)} {
		collectCopilot(ctx, nil, cache, at)
	}
	after, _ := os.ReadFile(log)
	if !bytes.Equal(before, after) {
		t.Fatal("floor or success cadence bypassed")
	}
	// A failed read keeps the original capture time, also after restart.
	t.Setenv("MODELPLAN_COPILOT", filepath.Join(t.TempDir(), "missing"))
	e := collectCopilot(ctx, nil, cache, readAt.Add(10*time.Minute))
	if e.Status != "error" || !e.ObservedAt.Equal(readAt) {
		t.Fatal(e)
	}
	r := ReadCopilotCache(ctx, cache, readAt.Add(11*time.Minute))
	if !r.Beta || r.Availability != "not_detected" || r.Freshness != "stale" || r.Reading == nil || !r.ObservedAt.Equal(readAt) {
		t.Fatal(r)
	}
	state := loadCopilotState(cache)
	if !state.NextAt.Equal(readAt.Add(20 * time.Minute)) {
		t.Fatal(state)
	}
	// Retry doesn't reset the gate, and a wall clock rollback waits conservatively.
	collectCopilot(ctx, nil, cache, readAt.Add(19*time.Minute))
	if s := loadCopilotState(cache); !s.AttemptAt.Equal(state.AttemptAt) {
		t.Fatal(s)
	}
	reset := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	r = ReadCopilotCache(ctx, cache, reset)
	if len(r.Reading.Windows) != 1 || r.Reading.Windows[0].Limit != "chat" {
		t.Fatal(r)
	}
	b, _ := os.ReadFile(copilotStatePath(cache))
	for _, canary := range []string{bin, log, "session.", "raw-account-canary"} {
		if bytes.Contains(b, []byte(canary)) {
			t.Fatal("private content persisted")
		}
	}
}
func TestCopilotAuthBeforeQuota(t *testing.T) {
	isolateHome(t)
	for _, auth := range []string{`{"isAuthenticated":false}`, `{"isAuthenticated":true,"authType":"api-key"}`, `{"isAuthenticated":true,"authType":"gh-cli"}`, `{"isAuthenticated":true,"authType":"token"}`} {
		raw := copilotFrame(`{"id":1,"result":{"protocolVersion":3}}`) + copilotFrame(`{"id":3,"result":`+auth+`}`)
		var calls bytes.Buffer
		_, err := copilotQuotaRPC(strings.NewReader(raw), &calls)
		if err == nil || strings.Contains(calls.String(), "account.getQuota") {
			t.Fatal(err, calls.String())
		}
	}
}
func TestCopilotEnvironmentAndAuthHold(t *testing.T) {
	isolateHome(t)
	env := copilotEnvironment([]string{"GH_TOKEN=secret-canary", "COPILOT_SDK_AUTH_TOKEN=secret-canary", "HTTPS_PROXY=http://proxy", "COPILOT_HOME=/synthetic"})
	if len(env) != 2 || strings.Contains(strings.Join(env, " "), "secret-canary") {
		t.Fatal(env)
	}
	cache := t.TempDir()
	s := copilotState{SchemaVersion: 1, Availability: "expired_login", AttemptAt: now, NextAt: now.Add(10 * time.Minute), LoginGeneration: strings.Repeat("a", 64)}
	if !saveCopilotState(cache, s) {
		t.Fatal("save")
	}
	bin, log := fakeCopilot(t)
	t.Setenv("MODELPLAN_COPILOT", bin)
	ctx := WithCopilotAccess(context.Background(), CopilotAccess{Allowed: true, LoginGeneration: strings.Repeat("a", 64)})
	collectCopilot(ctx, nil, cache, now.Add(time.Hour))
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatal("expired login retried without tool change")
	}
	ctx = WithCopilotAccess(context.Background(), CopilotAccess{Allowed: true, LoginGeneration: strings.Repeat("b", 64)})
	if e := collectCopilot(ctx, nil, cache, now.Add(time.Hour)); e.Status != "ok" {
		t.Fatal(e)
	}
}
func TestCopilotCacheOnlyAndBackoff(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	ctx := context.Background()
	t.Setenv("MODELPLAN_COPILOT", filepath.Join(t.TempDir(), "missing"))
	at := now
	for _, wait := range []time.Duration{10 * time.Minute, 20 * time.Minute, 40 * time.Minute, time.Hour} {
		collectCopilot(ctx, nil, cache, at)
		s := loadCopilotState(cache)
		if s.NextAt.Sub(at) != wait {
			t.Fatal(s)
		}
		at = s.NextAt
	}
	before, _ := os.ReadFile(copilotStatePath(cache))
	for i := 0; i < 3; i++ {
		r := ReadCopilotCache(ctx, cache, at)
		if !r.Beta {
			t.Fatal(r)
		}
		_, _ = json.Marshal(r)
	}
	after, _ := os.ReadFile(copilotStatePath(cache))
	if !bytes.Equal(before, after) {
		t.Fatal("cache read mutated provider state")
	}
}

func copilotNativeStatus(t *testing.T, p Paths, at time.Time) SourceStatus {
	t.Helper()
	for _, source := range Read(p, at).Sources {
		if source.Source == "native:copilot" {
			return source
		}
	}
	t.Fatal("native Copilot source missing")
	return SourceStatus{}
}
func TestD726_D721_CopilotNativeFailureReplay(t *testing.T) {
	for _, tc := range []struct {
		name, state, code, auth, rpcCode string
		keepOnCard                       bool
	}{
		{"ordinary quota RPC", "rpc_error", "rpc_error", "", "-32000", true},
		{"missing method", "method_missing", "schema_changed", "", "-32601", false},
		{"login expired", "expired_login", "login_expired", "", "401", true},
		{"logged out", "not_signed_in", "not_signed_in", `{"isAuthenticated":false}`, "", false},
		{"unsupported login", "unsupported_login", "unsupported_login", `{"isAuthenticated":true,"authType":"api-key"}`, "", false},
		{"bad fields", "malformed_reply", "parse_error", `{"authType":"user"}`, "", true},
		{"unknown auth type", "malformed_reply", "parse_error", `{"isAuthenticated":true,"authType":"future-type"}`, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			bin, log := fakeCopilot(t)
			t.Setenv("MODELPLAN_COPILOT", bin)
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "copilot", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			ctx := context.Background()
			if err := RefreshNative(ctx, p, now); err != nil {
				t.Fatal(err)
			}
			if st := copilotNativeStatus(t, p, now); st.Status != "ok" {
				t.Fatal(st)
			}
			testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_AUTH_STATUS", tc.auth)
			if tc.rpcCode != "" {
				testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_CODE", tc.rpcCode)
				testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_MESSAGE", "synthetic private RPC message")
			}
			at := now.Add(10 * time.Minute)
			if err := RefreshNative(ctx, p, at); err != nil {
				t.Fatal(err)
			}
			st := copilotNativeStatus(t, p, at)
			if st.Status != "unavailable" || st.Reason != tc.code {
				t.Fatal(st)
			}
			card := lcObserveAt(p, "copilot", "native:copilot", at)
			if (card.account != nil) != tc.keepOnCard {
				t.Fatalf("display reading = %+v, want retained = %t", card.account, tc.keepOnCard)
			}
			if card.account != nil && (!card.account.Stale || !card.account.ObservedAt.Equal(now)) {
				t.Fatalf("failure refreshed the last good observation: %+v", card.account)
			}
			if tc.code == "rpc_error" {
				if card.row == nil || len(card.row.Accounts) != 1 || card.row.Accounts[0].LastFailure == nil ||
					card.row.Accounts[0].LastFailure.Code != rows.CodeRPCError || card.row.NextStep == nil || card.row.NextStep.Action != rows.ActionRefresh {
					t.Fatalf("transient quota failure should offer retry with the old reading: %+v", card.row)
				}
			}
			// A confirmed logout erases the prior reading. Other classified
			// failures preserve historical values at their original age.
			snap := loadNative(p.Cache)
			result := ReadCopilotCache(ctx, p.Cache, at)
			good := loadCopilotState(p.Cache).Good
			if len(snap.Providers) != 1 || snap.Providers[0].Status != "error" || result.Availability != tc.state {
				t.Fatalf("failure classification lost: %+v, %+v", snap, result)
			}
			if tc.code == "not_signed_in" {
				if len(snap.Providers[0].Windows) != 0 || result.Reading != nil || good != nil {
					t.Fatalf("prior quota survived logout: %+v, %+v", snap, result)
				}
			} else {
				if !snap.Providers[0].ObservedAt.Equal(now) || len(snap.Providers[0].Windows) != 2 ||
					result.Freshness != "stale" || result.Reading == nil || !result.ObservedAt.Equal(now) || len(result.Reading.Windows) != 2 ||
					good == nil || good.Status != "ok" || !good.ObservedAt.Equal(now) {
					t.Fatalf("failure changed the historical reading: %+v, %+v", snap, result)
				}
			}
			calls, _ := os.ReadFile(log)
			wantCalls := 1
			if tc.rpcCode != "" {
				wantCalls++
			}
			if bytes.Count(calls, []byte(`"method":"account.getQuota"`)) != wantCalls || bytes.Count(calls, []byte(`"method":"models.list"`)) != 1 {
				t.Fatalf("unexpected SDK calls: %s", calls)
			}
		})
	}
}
func TestCopilotCaptureGenerationIsNotAttemptGeneration(t *testing.T) {
	isolateHome(t)
	bin, log := fakeCopilot(t)
	t.Setenv("MODELPLAN_COPILOT", bin)
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "copilot", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	genA, genB := strings.Repeat("a", 64), strings.Repeat("b", 64)
	ctxA := WithCopilotAccess(context.Background(), CopilotAccess{Allowed: true, LoginGeneration: genA})
	ctxB := WithCopilotAccess(context.Background(), CopilotAccess{Allowed: true, LoginGeneration: genB})
	if err := RefreshNative(ctxA, p, now); err != nil {
		t.Fatal(err)
	}
	s := loadCopilotState(p.Cache)
	if s.GoodGeneration != genA {
		t.Fatal(s)
	}
	result := ReadCopilotCache(ctxB, p.Cache, now.Add(time.Minute))
	if result.Reading != nil || !result.ObservedAt.IsZero() || result.Availability != "stale" {
		t.Fatal("old-login numbers exposed by B cache read", result)
	}
	before, _ := os.ReadFile(log)
	if err := RefreshNative(ctxB, p, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(log)
	if !bytes.Equal(before, after) {
		t.Fatal("login generation change bypassed provider floor")
	}
	if st := copilotNativeStatus(t, p, now.Add(time.Minute)); st.Status != "unavailable" {
		t.Fatal(st)
	}
	if current := loadCopilotState(p.Cache); !current.AttemptAt.Equal(s.AttemptAt) || !current.NextAt.Equal(s.NextAt) {
		t.Fatal("generation switch reset gates")
	}
	testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_AUTH_STATUS", `{"isAuthenticated":false}`)
	if err := RefreshNative(ctxB, p, now.Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	current := loadCopilotState(p.Cache)
	if current.LoginGeneration != genB || current.GoodGeneration != "" || current.Good != nil {
		t.Fatal(current)
	}
	result = ReadCopilotCache(ctxB, p.Cache, now.Add(10*time.Minute))
	if result.Reading != nil || !result.ObservedAt.IsZero() || result.Availability != "not_signed_in" {
		t.Fatal("attempt generation rebound A quota to B or lost B's failure", result)
	}
	if st := copilotNativeStatus(t, p, now.Add(10*time.Minute)); st.Reason != "not_signed_in" {
		t.Fatal(st)
	}
	snap := loadNative(p.Cache)
	if len(snap.Providers) != 1 || len(snap.Providers[0].Windows) != 0 || snap.Providers[0].Status != "error" {
		t.Fatal("A quota exposed in native B slot", snap)
	}
	// Once B dispatched, A's reading has been erased.
	result = ReadCopilotCache(ctxA, p.Cache, now.Add(10*time.Minute))
	if result.Reading != nil || !result.ObservedAt.IsZero() || result.Freshness != "unknown" {
		t.Fatal(result)
	}
}
func TestCopilotLegacyNativeRecoveryKeepsBackoff(t *testing.T) {
	isolateHome(t)
	bin, log := fakeCopilot(t)
	t.Setenv("MODELPLAN_COPILOT", bin)
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "copilot", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	// Use the actual native dispatch with no WithCopilotAccess override, as current
	// production callers do. Empty generations must never create an eternal hold.
	ctx := context.Background()
	if err := RefreshNative(ctx, p, now); err != nil {
		t.Fatal(err)
	}
	testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_AUTH_STATUS", `{"isAuthenticated":false}`)
	if err := RefreshNative(ctx, p, now.Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if st := copilotNativeStatus(t, p, now.Add(10*time.Minute)); st.Status != "unavailable" {
		t.Fatal(st)
	}
	if next := loadCopilotState(p.Cache).NextAt; !next.Equal(now.Add(20 * time.Minute)) {
		t.Fatal(next)
	}
	// The user signs in in Copilot. No credential file is inspected and no gate is
	// reset; only the next admitted runtime read can discover the recovery.
	testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_AUTH_STATUS", `{"isAuthenticated":true,"authType":"user"}`)
	before, _ := os.ReadFile(log)
	if err := RefreshNative(ctx, p, now.Add(19*time.Minute)); err != nil {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(log)
	if !bytes.Equal(before, after) {
		t.Fatal("auth recovery bypassed backoff")
	}
	// The dispatcher retains its own thirty-minute failure backoff even when
	// the runtime's shorter gate has expired.
	if err := RefreshNative(ctx, p, now.Add(39*time.Minute)); err != nil {
		t.Fatal(err)
	}
	after, _ = os.ReadFile(log)
	if !bytes.Equal(before, after) {
		t.Fatal("shared native backoff bypassed")
	}
	if err := RefreshNative(ctx, p, now.Add(40*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if st := copilotNativeStatus(t, p, now.Add(40*time.Minute)); st.Status != "ok" {
		t.Fatal(st)
	}
	s := loadCopilotState(p.Cache)
	if s.Good == nil || !s.Good.ObservedAt.Equal(now.Add(40*time.Minute)) || s.Availability != "ok" {
		t.Fatal(s)
	}
}

func TestD726_F02CopilotNativeSignOutThenRPCFailure(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		name := "current cache"
		if legacy {
			name = "legacy signed-out cache"
		}
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			bin, _ := fakeCopilot(t)
			t.Setenv("MODELPLAN_COPILOT", bin)
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "copilot", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			ctx := context.Background()
			refresh := func(at time.Time) {
				t.Helper()
				if err := RefreshNative(ctx, p, at); err != nil {
					t.Fatal(err)
				}
			}
			refresh(now)
			prior := loadCopilotState(p.Cache)
			if prior.Good == nil || len(prior.Good.Windows) == 0 {
				t.Fatal("account A supplied no quota")
			}
			testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_AUTH_STATUS", `{"isAuthenticated":false}`)
			signedOut := now.Add(10 * time.Minute)
			refresh(signedOut)
			if st := copilotNativeStatus(t, p, signedOut); st.Reason != "not_signed_in" {
				t.Fatal(st)
			}
			state := loadCopilotState(p.Cache)
			if state.Good != nil || state.GoodGeneration != "" {
				t.Fatal("explicit sign-out did not erase account A")
			}
			if legacy {
				// Before #1736 the persisted sign-out recorded the cause but kept the payload.
				state.Good, state.GoodGeneration = prior.Good, prior.GoodGeneration
				if !saveCopilotState(p.Cache, state) {
					t.Fatal("could not write legacy signed-out state")
				}
			}
			testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_AUTH_STATUS", `{"isAuthenticated":true,"authType":"user"}`)
			testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_CODE", "-32000")
			testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_MESSAGE", "synthetic quota RPC failure")
			at := signedOut.Add(30 * time.Minute)
			refresh(at)
			if st := copilotNativeStatus(t, p, at); st.Reason != "rpc_error" {
				t.Fatal(st)
			}
			if result := ReadCopilotCache(ctx, p.Cache, at); result.Reading != nil {
				t.Fatalf("account A reappeared in the Copilot cache: %+v", result.Reading)
			}
			if card := lcObserveAt(p, "copilot", "native:copilot", at); card.account != nil {
				t.Fatalf("account A reappeared after account B signed in: %+v", card.account)
			}
		})
	}
}
