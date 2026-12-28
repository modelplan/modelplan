// SPDX-License-Identifier: MIT
package quota_test

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// #3344: after four failed reads in a row the tool is readable again, and the user presses Retry 31
// seconds after the last failure. The press reads, or its reply says at once that it waits and until
// when; the read then follows at that time without a second press.
func TestRetryAfterFourFailedReadsEveryTool(t *testing.T) {
	// The other tools' reads fail here with a refused sign-in.
	fails := map[string]string{"claude": "network", "zcode key": "network", "zcode sign-in": "network", "zcode sign-in beside a pasted key": "network"}
	// Codex and GLM wait 30 seconds after a failure; every other reader keeps its five-minute floor.
	atOnce := map[string]bool{"codex": true, "zcode key": true, "zcode sign-in": true, "glm key": true, "zcode sign-in beside a pasted key": true}
	for name := range quota.ReadAgainTools {
		t.Run(name, func(t *testing.T) {
			answer := fails[name]
			if answer == "" {
				answer = "expired"
			}
			r := newReadAgainRig(t, name, answer)
			for failure := 2; failure <= 4; failure++ {
				plan, err := quota.PlanScopeRefresh(r.tool.Paths(consent.Capture()), r.tool.Scope, r.clock())
				if err != nil {
					t.Fatal(err)
				}
				// Well past the time planned: the app spreads the reads of a sustained failure.
				r.after(plan.At.Sub(r.tool.Start) + plan.At.Sub(r.clock()))
				if r.tool.Asked {
					r.refresh()
				}
				r.wantRead("a read that fails again")
				if got := quota.ScopeRefreshOutcome(r.tool.Paths(consent.Capture()), r.tool.Scope, r.readBegan()); got == "succeeded" {
					t.Fatalf("read %d succeeded, want a failure", failure)
				}
			}

			failed := r.readBegan()
			r.tool.Answer("")
			r.after(failed.Sub(r.tool.Start) + 31*time.Second)
			r.wantNone("before the press")
			pressed := r.clock()
			reply, _, err := r.s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{r.tool.Scope}})
			if err != nil || len(reply) != 1 {
				t.Fatalf("the press was answered with %+v, %v", reply, err)
			}
			if atOnce[name] {
				if reply[0].DisabledReason != nil {
					t.Fatalf("the press was held: %+v", reply[0])
				}
				r.wantRead("the press")
			} else {
				if reply[0].DisabledReason == nil || *reply[0].DisabledReason != wire.RefreshCooldown || !reply[0].At.After(pressed) {
					t.Fatalf("the press does not say why not and until when: %+v", reply[0])
				}
				if want := failed.Add(5 * time.Minute); reply[0].At.After(want) {
					t.Fatalf("the press waits until %v after the failure, want at most the five-minute floor", reply[0].At.Sub(failed))
				}
				r.wantNone("inside the floor")
				r.after(reply[0].At.Sub(r.tool.Start))
				r.wantRead("the time the reply named, without a second press")
			}
			if got := quota.ScopeRefreshOutcome(r.tool.Paths(consent.Capture()), r.tool.Scope, r.readBegan()); got != "succeeded" {
				t.Fatalf("the read after the press ended as %q, want a fresh reading", got)
			}
		})
	}
}

// D202: a failed read that keeps the earlier reading is still this call's failure; reported as not
// attempted, a first automatic failure is shown instead of withheld.
func TestFailedKeyReadCountsBesideAKeptReading(t *testing.T) {
	for _, tool := range []string{"minimax key", "opencode go environment key"} {
		t.Run(tool, func(t *testing.T) {
			r := newReadAgainRig(t, tool, "")
			r.tool.Answer("network")
			plan, err := quota.PlanScopeRefresh(r.tool.Paths(consent.Capture()), r.tool.Scope, r.clock())
			if err != nil {
				t.Fatal(err)
			}
			r.after(plan.At.Sub(r.tool.Start) + plan.At.Sub(r.clock()))
			if r.tool.Asked {
				r.refresh()
			}
			r.wantRead("a read that fails beside the kept reading")
			if got := quota.ScopeRefreshOutcome(r.tool.Paths(consent.Capture()), r.tool.Scope, r.readBegan()); got != "failed" {
				t.Fatalf("the failed read ended as %q", got)
			}
		})
	}
}

func (r *readAgainRig) readBegan() time.Time { r.mu.Lock(); defer r.mu.Unlock(); return r.readAt }
