// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// #4238: which work reaches an account when its verification is interrupted. Every case takes the
// app's own path: Codex's account answer, the stored snapshot, the observer, the ledger and Usage.
// Accounts, sessions and figures are synthetic.

const (
	accountA = "a@example.invalid"
	accountB = "b@example.invalid"
	// Each synthetic turn uses 100 input and 10 output tokens.
	turnTokens = 110
)

type bindingJourney struct {
	*observerHome
	bin      string
	start    time.Time
	last     time.Time
	pass     func(time.Time) []appserver.ObserveResult
	sessions map[string][]time.Time
}

func newBindingJourney(t *testing.T) *bindingJourney {
	h := newObserverHome(t)
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "")
	j := &bindingJourney{observerHome: h, bin: filepath.Join(t.TempDir(), "codex"),
		start: time.Now().UTC().Truncate(time.Second).Add(-6 * time.Hour), sessions: map[string][]time.Time{},
		pass: observeForAppIn(h.st, &logindex.Inventory{})}
	// The ledger is older than every turn, so its own start never decides a case.
	h.write(speed.PerfPath(h.st.Dir), fmt.Sprintf(`{"schemaVersion":1,"since":%q,"rows":[]}`, j.start.Add(-2*time.Hour).Format(time.RFC3339)), j.start)
	h.write(j.bin, `#!/bin/sh
while IFS= read -r line; do
 case "$line" in
  *'"id":1,'*) echo '{"id":1,"result":{"userAgent":"test"}}' ;;
  *'"method":"account/read"'*) printf '{"id":3,"result":{"account":%s}}\n' "$(cat "$0.account")" ;;
  *'"method":"account/rateLimits/read"'*) cat "$0.limits" ;;
  *'"method":"model/list"'*) echo '{"id":4,"result":{"data":[]}}' ;;
 esac
done
`, j.start)
	if err := os.Chmod(j.bin, 0o700); err != nil {
		t.Fatal(err)
	}
	return j
}

// at is a moment of the journey, in minutes after the first verification.
func (j *bindingJourney) at(minutes int) time.Time {
	return j.start.Add(time.Duration(minutes) * time.Minute)
}

// rewriteLogin: Codex writes its sign-in file, as it does for a sign-in and for a token renewal.
func (j *bindingJourney) rewriteLogin(minutes int) {
	j.write(filepath.Join(j.codex, "auth.json"), fmt.Sprintf(`{"synthetic_revision":%d}`, minutes), j.at(minutes))
}

// verify reads the account the way the app does and returns its local reference.
func (j *bindingJourney) verify(minutes int, email string) string {
	j.t.Helper()
	at := j.at(minutes)
	j.write(j.bin+".account", fmt.Sprintf(`{"type":"chatgpt","email":%q}`, email), at)
	j.write(j.bin+".limits", fmt.Sprintf(`{"id":2,"result":{"rateLimits":{"planType":"plus","secondary":{"usedPercent":20,"windowDurationMins":10080,"resetsAt":%d}}}}`+"\n", j.start.Add(48*time.Hour).Unix()), at)
	if err := quota.RefreshCodexAccount(context.Background(), j.st.Dir, j.bin, at); err != nil {
		j.t.Fatalf("verification at minute %d: %v", minutes, err)
	}
	ref, _ := quota.CodexSessionBinding(j.st.Dir, at)
	if ref == "" {
		j.t.Fatalf("minute %d: no verified account", minutes)
	}
	return ref
}

// signedOut removes the sign-in file and lets the app read that nobody is signed in.
func (j *bindingJourney) signedOut(minutes int) {
	j.t.Helper()
	at := j.at(minutes)
	if err := os.Remove(filepath.Join(j.codex, "auth.json")); err != nil {
		j.t.Fatal(err)
	}
	j.write(j.bin+".account", `null`, at)
	j.write(j.bin+".limits", `{"id":2,"error":{"code":-32603,"message":"codex account authentication required to read rate limits"}}`+"\n", at)
	if err := quota.RefreshCodexAccount(context.Background(), j.st.Dir, j.bin, at); err == nil {
		j.t.Fatalf("minute %d: the read found an account after the sign-out", minutes)
	}
	if ref := quota.CodexSubscription(j.st.Dir, at); ref != "" {
		j.t.Fatalf("minute %d: %q survived the sign-out", minutes, ref)
	}
}

// turn appends one finished turn to a session's log.
func (j *bindingJourney) turn(session string, minutes int) {
	at := j.at(minutes)
	j.sessions[session] = append(j.sessions[session], at)
	turns := j.sessions[session]
	line := func(at time.Time, kind, payload string) string {
		return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`+"\n", at.Format(time.RFC3339), kind, payload)
	}
	var log strings.Builder
	log.WriteString(line(turns[0], "session_meta", fmt.Sprintf(`{"id":%q,"source":"cli"}`, session)))
	for i, at := range turns {
		log.WriteString(line(at.Add(time.Second), "event_msg", `{"type":"task_started"}`) +
			line(at.Add(2*time.Second), "turn_context", `{"model":"synthetic-model"}`) +
			line(at.Add(3*time.Second), "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"last_token_usage":{"input_tokens":100,"output_tokens":10},"total_token_usage":{"input_tokens":%d,"output_tokens":%d}}}`, 100*(i+1), 10*(i+1))) +
			line(at.Add(4*time.Second), "event_msg", `{"type":"task_complete","duration_ms":3000}`))
	}
	j.write(filepath.Join(j.codex, "sessions", turns[0].Format("2006/01/02"), "rollout-"+session+".jsonl"), log.String(), at.Add(4*time.Second))
}

func (j *bindingJourney) observe(minutes int) {
	j.last = j.at(minutes)
	j.pass(j.last)
}

// journeyUsage is what Usage shows: tokens per account, and those without one per stored reason.
type journeyUsage struct {
	total    int64
	accounts map[string]int64
	reasons  map[speed.BindingReason]int64
}

func (j *bindingJourney) usage(refs ...string) journeyUsage {
	j.t.Helper()
	ledger, ok := speed.LoadPerf(j.st.Dir)
	if !ok || len(ledger.Sessions) != len(j.sessions) {
		j.t.Fatalf("ledger readable %v with %d sessions, want %d", ok, len(ledger.Sessions), len(j.sessions))
	}
	groups := map[string][]wire.CockpitAccount{}
	for _, ref := range refs {
		groups[ref] = nil
	}
	view := speed.PerfView{Ledger: ledger, OK: true, Now: j.last.Add(time.Minute)}
	window := cockpitUsage(view, map[string]bool{"codex": true}, groups, false, nil, nil).Recent7d
	out := journeyUsage{total: window.Tokens.Total, accounts: map[string]int64{}, reasons: map[speed.BindingReason]int64{}}
	for _, b := range *window.Bindings {
		if b.SubscriptionRef != nil {
			out.accounts[*b.SubscriptionRef] += b.Tokens.Total
		} else {
			out.reasons[speed.BindingReason(b.Reason)] += b.Tokens.Total
		}
	}
	turns := 0
	for _, s := range j.sessions {
		turns += len(s)
	}
	if out.total != int64(turns)*turnTokens {
		j.t.Fatalf("Usage counts %d tokens, want %d: the case lost or repeated a turn", out.total, turns*turnTokens)
	}
	return out
}

// One account, verified before and after its sign-in file was rewritten. The work between belongs
// to that account.
//
// Expected failure, #4238. Go's test runner has no such mark, so the row carries it the way
// test.fail and XCTExpectFailure do elsewhere in this repository, and it is strict: the case must
// fail with exactly this wrong assignment, and once it is right the test fails until fault is removed.
func TestCodexSessionAcrossInterruptedVerification(t *testing.T) {
	for _, tc := range []struct {
		name  string
		run   func(*bindingJourney)
		fault speed.BindingReason // #4238: the reason under which today's rule leaves everything unassigned
	}{
		{"a turn between the rewrite and the next reading", func(j *bindingJourney) {
			j.turn("long", 10)
			j.observe(11)
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.verify(65, accountA)
			j.observe(66)
			j.turn("long", 120)
			j.observe(121)
		}, speed.BeforeCutoff},
		{"a session that began between the rewrite and the next reading", func(j *bindingJourney) {
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.verify(65, accountA)
			j.observe(66)
			j.turn("long", 120)
			j.observe(121)
		}, speed.BeforeCutoff},
		{"a turn observed before the next reading", func(j *bindingJourney) {
			j.turn("long", 10)
			j.observe(11)
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.observe(63)
			j.verify(65, accountA)
			j.turn("long", 120)
			j.observe(121)
		}, speed.SignedOutAtRead},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := newBindingJourney(t)
			j.rewriteLogin(0)
			ref := j.verify(0, accountA)
			tc.run(j)
			if after, _ := quota.CodexSessionBinding(j.st.Dir, j.last); after != ref {
				t.Fatalf("the account after the interruption is %q, want %q", after, ref)
			}
			got := j.usage(ref)
			wrong := fmt.Sprintf("the account verified on both sides has %d of %d tokens; without an account, by reason: %v", got.accounts[ref], got.total, got.reasons)
			switch {
			case got.accounts[ref] == got.total && tc.fault == "":
			case got.accounts[ref] == got.total:
				t.Fatal("#4238 is repaired for this case: remove its fault")
			case tc.fault != "" && got.accounts[ref] == 0 && got.reasons[tc.fault] == got.total:
				t.Logf("expected failure, #4238: %s", wrong)
			default:
				t.Fatal(wrong)
			}
		})
	}
}

// The bounds of any repair of #4238: this work has no single account verified on both sides without
// a known break, so it stays unassigned. The sessions lie wholly inside the stretch in question, so
// the cases hold for a rule per session and for one per stretch.
func TestCodexWorkWithoutOneAccountOnBothSidesStaysUnassigned(t *testing.T) {
	for _, tc := range []struct {
		name string
		run  func(*bindingJourney) (refs []string)
	}{
		{"between two different accounts", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.rewriteLogin(60)
			j.turn("between", 62)
			b := j.verify(65, accountB)
			j.observe(66)
			return []string{a, b}
		}},
		{"between two different accounts, observed before the second", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.rewriteLogin(60)
			j.turn("between", 62)
			j.observe(63)
			b := j.verify(65, accountB)
			j.observe(66)
			return []string{a, b}
		}},
		{"on both sides of another account", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.rewriteLogin(60)
			j.turn("before-b", 62)
			b := j.verify(65, accountB)
			j.rewriteLogin(120)
			j.turn("after-b", 122)
			if again := j.verify(125, accountA); again != a {
				j.t.Fatalf("the first account came back as %q, want %q", again, a)
			}
			j.observe(126)
			return []string{a, b}
		}},
		{"only a later verification", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			j.turn("before-any", 10)
			a := j.verify(65, accountA)
			j.observe(66)
			return []string{a}
		}},
		{"only an earlier verification", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.rewriteLogin(60)
			j.turn("after-last", 62)
			j.observe(63)
			return []string{a}
		}},
		{"a sign-out in between", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.signedOut(60)
			j.turn("signed-out", 62)
			j.rewriteLogin(64)
			if again := j.verify(65, accountA); again != a {
				j.t.Fatalf("the account came back as %q, want %q", again, a)
			}
			j.observe(66)
			return []string{a}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := newBindingJourney(t)
			refs := tc.run(j)
			if len(refs) == 2 && refs[0] == refs[1] {
				t.Fatal("the two accounts share one reference")
			}
			got := j.usage(refs...)
			if len(got.accounts) != 0 {
				t.Fatalf("assigned %v of %d tokens; without an account, by reason: %v", got.accounts, got.total, got.reasons)
			}
		})
	}
}

// The control of both tests: under one uninterrupted verification the same journey is assigned.
func TestCodexSessionUnderOneVerificationIsAssigned(t *testing.T) {
	j := newBindingJourney(t)
	j.rewriteLogin(0)
	ref := j.verify(0, accountA)
	j.turn("long", 10)
	j.observe(11)
	j.turn("long", 62)
	j.verify(65, accountA)
	j.observe(66)
	j.turn("long", 120)
	j.observe(121)
	if got := j.usage(ref); got.accounts[ref] != got.total {
		t.Fatalf("the account has %d of %d tokens; without an account, by reason: %v", got.accounts[ref], got.total, got.reasons)
	}
}
