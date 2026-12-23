// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// keychainRecoveryRig reads Claude through a synthetic app credential and a synthetic provider.
type keychainRecoveryRig struct {
	t        *testing.T
	p        Paths
	outcome  string
	prompts  int
	status   int
	requests []string
}

func newKeychainRecoveryRig(t *testing.T) *keychainRecoveryRig {
	r := &keychainRecoveryRig{t: t, p: claudeTestPaths(t), outcome: "ok", status: 200}
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	root := filepath.Join(os.Getenv("HOME"), ".claude")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "claude", true, "native:claude", BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	g := r.p.ReaderAccess.Grants["claude"]
	g.Profiles, g.Keychain = []ReaderProfile{{Root: root}}, true
	expires := claudeTestNow.Add(365 * 24 * time.Hour)
	g.Credential = func(ctx context.Context) ([]byte, string) {
		r.prompts++
		bound, release := WithClaudeCredential(r.p, r.outcome, "synthetic-access-token", &expires)
		defer release()
		return bound.ReaderAccess.Grants["claude"].Credential(ctx)
	}
	r.p.ReaderAccess.Grants["claude"] = g
	claudeTestServer(t, &r.status, &r.requests)
	return r
}

// read runs one admitted read and reports how often it asked the app and the provider.
func (r *keychainRecoveryRig) read(at time.Time) (prompts, requests int) {
	r.t.Helper()
	prompts, requests = r.prompts, len(r.requests)
	if err := RefreshNative(context.Background(), r.p, at); err != nil {
		r.t.Fatal(err)
	}
	return r.prompts - prompts, len(r.requests) - requests
}

func (r *keychainRecoveryRig) plan(at time.Time) ScopeRefreshPlan {
	r.t.Helper()
	plan, err := PlanScopeRefresh(r.p, consent.ScopeClaudeAccountUsageSavedLogin, at)
	if err != nil || !plan.Admitted || !plan.BudgetKnown {
		r.t.Fatalf("the read is not admitted: %+v %v", plan, err)
	}
	return plan
}

// Issue #2157, L5. Invariant: an unlock brings forward only the read that stopped at a temporarily
// unavailable Keychain. The provider's floor, back-off and Retry-After stay as they were.
func TestUnlockPreservesProviderBudget(t *testing.T) {
	start := claudeTestNow
	t.Run("one early read, then the floor", func(t *testing.T) {
		r := newKeychainRecoveryRig(t)
		if prompts, requests := r.read(start); prompts != 1 || requests != 2 {
			t.Fatalf("the first read asked %d, %d", prompts, requests)
		}
		r.outcome = "temporarily_unavailable"
		failed := start.Add(10 * time.Minute)
		if prompts, requests := r.read(failed); prompts != 1 || requests != 0 {
			t.Fatalf("a temporary Keychain failure asked %d, %d", prompts, requests)
		}
		if at := r.plan(failed).At; !at.Equal(failed.Add(30 * time.Second)) {
			t.Fatalf("the retry is planned for %s", at.Sub(failed))
		}
		r.outcome, r.p.UnlockedAt = "ok", failed.Add(5*time.Second)
		retried := failed.Add(6 * time.Second)
		if plan := r.plan(retried); !plan.Early || !plan.At.Equal(retried) {
			t.Fatalf("the unlock did not bring the read forward: %+v", plan)
		}
		// The account profile is already known, so this read asks for the usage only.
		if prompts, requests := r.read(retried); prompts != 1 || requests != 1 {
			t.Fatalf("the read after the unlock asked %d, %d", prompts, requests)
		}
		next := r.plan(retried).At
		if next.Before(retried.Add(5 * time.Minute)) {
			t.Fatalf("the provider floor is missing: %s", next.Sub(retried))
		}
		r.p.UnlockedAt = retried.Add(time.Minute)
		if plan := r.plan(retried.Add(time.Minute)); plan.Early || !plan.At.Equal(next) {
			t.Fatalf("a second unlock moved the provider floor: %+v", plan)
		}
		if prompts, requests := r.read(retried.Add(time.Minute)); prompts != 0 || requests != 0 {
			t.Fatalf("a second unlock passed the provider floor: %d, %d", prompts, requests)
		}
	})
	t.Run("a rate limit holds", func(t *testing.T) {
		r := newKeychainRecoveryRig(t)
		r.status = 429
		if _, requests := r.read(start); requests == 0 {
			t.Fatal("the provider was not asked")
		}
		r.p.UnlockedAt = start.Add(time.Minute)
		later := start.Add(time.Hour)
		if plan := r.plan(later); plan.Early || plan.At.Before(start.Add(2*time.Hour)) {
			t.Fatalf("an unlock shortened the provider's Retry-After: %+v", plan)
		}
		if prompts, requests := r.read(later); prompts != 0 || requests != 0 {
			t.Fatalf("an unlock passed the provider's Retry-After: %d, %d", prompts, requests)
		}
	})
	t.Run("a newer reservation holds", func(t *testing.T) {
		r := newKeychainRecoveryRig(t)
		r.outcome = "temporarily_unavailable"
		r.read(start)
		if err := reserveReaderAttempt(r.p.Cache, "claude", start.Add(20*time.Minute)); err != nil {
			t.Fatal(err)
		}
		r.outcome, r.p.UnlockedAt = "ok", start.Add(5*time.Second)
		if at := r.plan(start.Add(time.Minute)).At; !at.Equal(start.Add(20 * time.Minute)) {
			t.Fatalf("the plan ignores the newer reservation: %s", at.Sub(start))
		}
		if prompts, requests := r.read(start.Add(time.Minute)); prompts != 0 || requests != 0 {
			t.Fatalf("an unlock passed a newer reservation: %d, %d", prompts, requests)
		}
	})
	t.Run("other Keychain results keep their wait", func(t *testing.T) {
		for _, outcome := range []string{"denied", "canceled", "not_found", "interaction_required", "timeout", "error", "login_expired"} {
			r := newKeychainRecoveryRig(t)
			r.outcome = outcome
			r.read(start)
			r.p.UnlockedAt = start.Add(5 * time.Second)
			if plan := r.plan(start.Add(time.Minute)); plan.Early || plan.KeychainTemporary || !plan.At.Equal(start.Add(10*time.Minute)) {
				t.Errorf("%s: an unlock changed the wait: %+v", outcome, plan)
			}
		}
	})
}

// Without an unlock the retry is short but bounded, then the ordinary failure back-off applies.
func TestTemporaryKeychainFailureRetryIsBounded(t *testing.T) {
	r := newKeychainRecoveryRig(t)
	r.outcome = "temporarily_unavailable"
	at := claudeTestNow
	for i, wait := range []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 10 * time.Minute, 20 * time.Minute} {
		if prompts, requests := r.read(at); prompts != 1 || requests != 0 {
			t.Fatalf("read %d asked %d, %d", i+1, prompts, requests)
		}
		want := "recovering"
		if i >= 4 {
			want = "failed"
		}
		if got := ScopeRefreshOutcome(r.p, consent.ScopeClaudeAccountUsageSavedLogin, at); got != want {
			t.Fatalf("read %d is %q, want %q", i+1, got, want)
		}
		if got := r.plan(at).At.Sub(at); got != wait {
			t.Fatalf("wait %d is %s, want %s", i+1, got, wait)
		}
		if prompts, _ := r.read(at.Add(wait - time.Second)); prompts != 0 {
			t.Fatalf("read %d ran before its wait", i+2)
		}
		at = at.Add(wait)
	}
	// An unlock starts the short window again, also from the ordinary back-off.
	at = at.Add(-19 * time.Minute)
	r.p.UnlockedAt = at
	if prompts, _ := r.read(at); prompts != 1 {
		t.Fatal("the unlock did not end the back-off of a temporary failure")
	}
	if got := r.plan(at).At.Sub(at); got != 30*time.Second {
		t.Fatalf("the window did not restart: %s", got)
	}
}

// The row names the temporary state, asks nothing of the user and is no Keychain permission block.
func TestTemporaryKeychainFailureRow(t *testing.T) {
	r := newKeychainRecoveryRig(t)
	r.outcome = "temporarily_unavailable"
	r.read(claudeTestNow)
	in := rows.Input{Now: claudeTestNow}
	AppendManagedRows(&in, r.p)
	if len(in.KeychainBlocks) != 0 || len(in.Profiles) != 1 || in.Profiles[0].LastFailure == nil || in.Profiles[0].LastFailure.Code != "keychain_temporarily_unavailable" {
		t.Fatalf("rows input: %+v %+v", in.KeychainBlocks, in.Profiles)
	}
	outcome, known := rows.MapSignal(rows.SignalError, "keychain_temporarily_unavailable")
	if !known || outcome.Code != rows.CodeKeychainTemporarilyUnavailable || outcome.State != rows.StateFailed || outcome.Action != rows.ActionRefresh {
		t.Fatalf("mapping: %+v", outcome)
	}
}

// A Settings read that only records its Keychain result leaves the earlier attempt's time and
// deadline. That attempt did ask the provider, so an unlock must not end its hold.
func TestUnlockKeepsTheHoldWhenAGrantReadOverlaysAnEarlierRequest(t *testing.T) {
	for _, status := range []int{200, 429} {
		r := newKeychainRecoveryRig(t)
		r.status = status
		start := claudeTestNow
		if _, requests := r.read(start); requests == 0 {
			t.Fatalf("%d: the provider was not asked", status)
		}
		held := r.plan(start.Add(time.Minute)).At
		r.outcome = "temporarily_unavailable"
		prompts, requests := r.prompts, len(r.requests)
		if err := KeychainGrantRead(context.Background(), r.p, "claude", start.Add(time.Minute)); err != nil {
			t.Fatalf("%d: %v", status, err)
		}
		if r.prompts != prompts+1 || len(r.requests) != requests {
			t.Fatalf("%d: the grant read asked %d, %d", status, r.prompts-prompts, len(r.requests)-requests)
		}
		r.outcome, r.p.UnlockedAt = "ok", start.Add(2*time.Minute)
		at := start.Add(3 * time.Minute)
		if plan := r.plan(at); plan.Early || plan.KeychainTemporary || !plan.At.Equal(held) {
			t.Fatalf("%d: an unlock ended a provider hold: %+v, want %s", status, plan, held)
		}
		if prompts, requests := r.read(at); prompts != 0 || requests != 0 {
			t.Fatalf("%d: an unlock passed a provider hold: %d, %d", status, prompts, requests)
		}
	}
}
