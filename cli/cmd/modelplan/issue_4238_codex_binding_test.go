// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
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
	return j.verifyAt(j.at(minutes), email)
}

func (j *bindingJourney) verifyAt(at time.Time, email string) string {
	j.t.Helper()
	j.write(j.bin+".account", fmt.Sprintf(`{"type":"chatgpt","email":%q}`, email), at)
	j.write(j.bin+".limits", fmt.Sprintf(`{"id":2,"result":{"rateLimits":{"planType":"plus","secondary":{"usedPercent":20,"windowDurationMins":10080,"resetsAt":%d}}}}`+"\n", j.start.Add(48*time.Hour).Unix()), at)
	if err := quota.RefreshCodexAccount(context.Background(), j.st.Dir, j.bin, at); err != nil {
		j.t.Fatalf("verification %v after the first: %v", at.Sub(j.start), err)
	}
	ref, _ := quota.CodexSessionBinding(j.st.Dir, at)
	if ref == "" {
		j.t.Fatalf("%v after the first verification: no verified account", at.Sub(j.start))
	}
	return ref
}

// failedReading lets the app's account reading fail as in an outage of the service.
func (j *bindingJourney) failedReading(minutes int) {
	j.t.Helper()
	at := j.at(minutes)
	j.write(j.bin+".limits", `{"id":2,"error":{"code":-32603,"message":"failed to fetch codex rate limits: request failed: 503"}}`+"\n", at)
	if err := quota.RefreshCodexAccount(context.Background(), j.st.Dir, j.bin, at); err == nil {
		j.t.Fatalf("minute %d: the reading did not fail", minutes)
	}
}

// restart gives the next pass an observer that remembers nothing.
func (j *bindingJourney) restart() { j.pass = observeForAppIn(j.st, &logindex.Inventory{}) }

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
// usage also checks that Where shows the same account totals, unassigned part and sum.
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
	whereAll, whereUnassigned, whereAccounts := window.OtherProjects.Tokens.Total, int64(0), map[string]int64{}
	for _, p := range window.Projects {
		whereAll += p.Tokens.Total
	}
	for _, m := range window.UnboundModels {
		whereUnassigned += m.Tokens
	}
	for _, scope := range *window.SubscriptionProjects {
		for _, p := range scope.Projects {
			whereAccounts[scope.SubscriptionRef] += p.Tokens
		}
	}
	sum, unassigned := int64(0), int64(0)
	for _, n := range out.reasons {
		unassigned += n
	}
	sum = unassigned
	for _, n := range out.accounts {
		sum += n
	}
	if !maps.Equal(whereAccounts, out.accounts) || whereUnassigned != unassigned || whereAll != out.total || sum != out.total {
		j.t.Fatalf("Where shows accounts %v, unassigned %d, all %d; Usage shows accounts %v, unassigned %d, all %d",
			whereAccounts, whereUnassigned, whereAll, out.accounts, unassigned, out.total)
	}
	return out
}

// One account, verified shortly before and shortly after its sign-in file was rewritten. The work
// between belongs to that account.
func TestCodexSessionAcrossInterruptedVerification(t *testing.T) {
	for _, tc := range []struct {
		name string
		run  func(*bindingJourney)
	}{
		{"a turn between the rewrite and the next reading", func(j *bindingJourney) {
			j.turn("long", 10)
			j.observe(11)
			j.verify(58, accountA)
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.verify(65, accountA)
			j.observe(66)
			j.turn("long", 120)
			j.observe(121)
		}},
		{"a session that began between the rewrite and the next reading", func(j *bindingJourney) {
			j.verify(58, accountA)
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.verify(65, accountA)
			j.observe(66)
			j.turn("long", 120)
			j.observe(121)
		}},
		{"a turn observed before the next reading", func(j *bindingJourney) {
			j.turn("long", 10)
			j.observe(11)
			j.verify(58, accountA)
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.observe(63)
			j.verify(65, accountA)
			j.turn("long", 120)
			j.observe(121)
		}},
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
			if got.accounts[ref] != got.total {
				t.Fatalf("the account verified on both sides has %d of %d tokens; without an account, by reason: %v", got.accounts[ref], got.total, got.reasons)
			}
		})
	}
}

func (j *bindingJourney) holdTwo() string {
	j.t.Helper()
	j.rewriteLogin(0)
	ref := j.verify(0, accountA)
	j.rewriteLogin(2)
	j.turn("first", 3)
	j.turn("second", 3)
	j.observe(4)
	if got := j.usage(ref); len(got.accounts) != 0 || got.reasons[speed.SignedOutAtRead] != got.total {
		j.t.Fatal("held work reached the account")
	}
	ledger, _ := speed.LoadPerf(j.st.Dir)
	for _, s := range ledger.Sessions {
		if s.Held == nil || s.Held.Ref != ref || !s.Unbound || s.SubscriptionRef != "" {
			j.t.Fatal("missing hold or assigned session")
		}
	}
	return ref
}

func TestCodexHeldSessionsSettleWithoutAnotherTurn(t *testing.T) {
	for _, tc := range []struct {
		name     string
		account  string
		gap      time.Duration
		assigned bool
	}{
		{"inclusive limit", accountA, 10*time.Minute + 30*time.Second, true},
		{"one second late", accountA, 10*time.Minute + 31*time.Second, false},
		{"different account", accountB, 10 * time.Minute, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := newBindingJourney(t)
			ref := j.holdTwo()
			j.failedReading(5)
			j.restart()
			after := j.verifyAt(j.start.Add(tc.gap), tc.account)
			j.last = j.at(12)
			got := j.usage(ref, after)
			if tc.assigned && got.accounts[ref] != got.total || !tc.assigned && len(got.accounts) != 0 {
				t.Fatalf("accounts %v, total %d", got.accounts, got.total)
			}
			ledger, _ := speed.LoadPerf(j.st.Dir)
			for _, s := range ledger.Sessions {
				if s.Held != nil || s.Unbound == tc.assigned {
					t.Fatal("session did not settle")
				}
			}
		})
	}
}

func (j *bindingJourney) readWhileBusy(email string) {
	j.t.Helper()
	j.write(j.bin+".account", fmt.Sprintf(`{"type":"chatgpt","email":%q}`, email), j.at(5))
	unlock, ok := speed.LockLedgersForCleanup(j.st.Dir)
	if !ok {
		j.t.Fatal("could not hold the ledger lock")
	}
	defer unlock()
	err := quota.RefreshCodexAccount(context.Background(), j.st.Dir, j.bin, j.at(5))
	if err == nil || !strings.Contains(err.Error(), "performance ledger busy") {
		j.t.Fatalf("expected ledger contention, got %v", err)
	}
}

func TestCodexHeldSessionsBusyLedgerCannotPublishEarly(t *testing.T) {
	j := newBindingJourney(t)
	ref := j.holdTwo()
	cache := j.st.Dir
	path := filepath.Join(cache, "observed", "codex-account.json")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// An independent writer owns the ledger while the account answers.
	j.readWhileBusy(accountA)
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("the busy ledger left a new account snapshot on disk")
	}
	j.turn("first", 6)
	j.observe(7)
	if got := j.usage(ref); len(got.accounts) != 0 {
		t.Fatal("work reached the account before publication")
	}
	if j.verify(10, accountA) != ref {
		t.Fatal("the retry changed the reference")
	}
	if got := j.usage(ref); got.accounts[ref] != got.total {
		t.Fatalf("the retry assigned %d of %d tokens", got.accounts[ref], got.total)
	}
}

func TestCodexHeldSessionsBusyLedgerAccountSwitch(t *testing.T) {
	j := newBindingJourney(t)
	ref := j.holdTwo()
	j.readWhileBusy(accountB)
	j.restart()
	j.rewriteLogin(8)
	if j.verify(10, accountA) != ref {
		t.Fatal("the returning account changed its reference")
	}
	j.last = j.at(10)
	if got := j.usage(ref); len(got.accounts) != 0 || got.reasons[speed.SignedOutAtRead] != got.total {
		t.Fatalf("the intervening account change must leave all %d tokens unassigned, got %v", got.total, got.accounts)
	}
	ledger, _ := speed.LoadPerf(j.st.Dir)
	for _, s := range ledger.Sessions {
		if s.Held != nil || !s.Unbound || s.SubscriptionRef != "" {
			t.Fatal("a conflicting reading must end the hold")
		}
	}
}

func TestDetectIdentityOffKeepsCodexHolds(t *testing.T) {
	j := newBindingJourney(t)
	ref := j.holdTwo()
	t.Setenv("MODELPLAN_IDENTITY", "off")
	before := tree(t, j.st.Dir)
	var out, stderr bytes.Buffer
	if code := run([]string{"detect", "--json"}, nil, &out, &stderr); code != 0 {
		t.Fatalf("detect exit %d: %s", code, stderr.String())
	}
	var report detect.Report
	if err := json.Unmarshal(out.Bytes(), &report); err != nil || len(report.Tools) == 0 || strings.Contains(out.String(), ref) {
		t.Fatal("invalid detection or account reference exposed while identity is off")
	}
	if !maps.Equal(before, tree(t, j.st.Dir)) {
		t.Fatal("detect changed the cache")
	}
	t.Setenv("MODELPLAN_IDENTITY", "")
	if j.verify(10, accountA) != ref {
		t.Fatal("the returning account changed its reference")
	}
	j.last = j.at(10)
	if got := j.usage(ref); got.accounts[ref] != got.total {
		t.Fatalf("the retry assigned %d of %d tokens", got.accounts[ref], got.total)
	}
}

func TestIdentityOffReadOnlyCommandsKeepCodexHolds(t *testing.T) {
	j := newBindingJourney(t)
	j.holdTwo()
	t.Setenv("MODELPLAN_IDENTITY", "off")
	for _, args := range [][]string{
		{"agent-quota"},
		{"consent", "--json"},
		{"connect", "--detected", "--json"},
		{"connections", "--json"},
		{"connections", "refresh", "--offline"},
		{"doctor", "readers", "--json"},
		{"project-labels", "status"},
		{"statusline", "--preview", "--offline"},
		{"usage", "gemini", "status"},
		{"qwen-usage", "--json"},
		{"quota", "--offline", "--json"},
		{"version"},
		{"windows", "--json"},
		{"publication", "--offline", "--json"},
	} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			before := tree(t, j.st.Dir)
			var out, stderr bytes.Buffer
			code := run(args, strings.NewReader("{}"), &out, &stderr)
			// A fresh profile has no cached publication for these two queries.
			if code != 0 && !(code == exitNoData && (args[0] == "windows" || args[0] == "publication")) {
				t.Fatalf("exit %d: %s", code, stderr.String())
			}
			if !maps.Equal(before, tree(t, j.st.Dir)) {
				t.Fatal("read-only command changed the cache")
			}
		})
	}
}

// A preview with the publication due must not start the sync, which would erase the holds.
func TestPreviewIdentityOffKeepsCodexHolds(t *testing.T) {
	j := newBindingJourney(t)
	ref := j.holdTwo()
	started := []string{}
	old := startDetached
	t.Cleanup(func() { startDetached = old })
	startDetached = func(args ...string) error { started = append(started, strings.Join(args, " ")); return nil }
	line := func(args ...string) {
		t.Helper()
		var out, stderr bytes.Buffer
		if code := run(append([]string{"statusline"}, args...), strings.NewReader("{}"), &out, &stderr); code != 0 {
			t.Fatalf("statusline %v exit %d: %s", args, code, stderr.String())
		}
	}
	t.Setenv("MODELPLAN_IDENTITY", "off")
	before := tree(t, j.st.Dir)
	line("--preview")
	if len(started) != 0 || !maps.Equal(before, tree(t, j.st.Dir)) {
		t.Fatalf("the preview started %q or changed the cache", started)
	}
	t.Setenv("MODELPLAN_IDENTITY", "")
	line()
	if len(started) == 0 {
		t.Fatal("the publication was not due: the preview proved nothing")
	}
	if j.verify(10, accountA) != ref {
		t.Fatal("the returning account changed its reference")
	}
	j.last = j.at(10)
	if got := j.usage(ref); got.accounts[ref] != got.total {
		t.Fatalf("the retry assigned %d of %d tokens", got.accounts[ref], got.total)
	}
}

func TestDesktopReadOnlyIdentityOffKeepsCodexHolds(t *testing.T) {
	j := newBindingJourney(t)
	ref := j.holdTwo()
	// Keep a verified session beside the holds to check the returned rankings too.
	j.verify(5, accountA)
	j.rewriteLogin(7)
	j.turn("third", 8)
	j.observe(9)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	before := tree(t, j.st.Dir)
	var out, stderr bytes.Buffer
	if code := run([]string{"desktop", "--json", "--read-only"}, nil, &out, &stderr); code != 0 {
		t.Fatalf("read-only exit %d: %s", code, stderr.String())
	}
	if !json.Valid(out.Bytes()) || strings.Contains(out.String(), ref) {
		t.Fatal("invalid snapshot or account reference exposed while identity is off")
	}
	if !maps.Equal(before, tree(t, j.st.Dir)) {
		t.Fatal("read-only snapshot changed the cache")
	}
}

func TestCodexHeldSessionsOlderEngine(t *testing.T) {
	j := newBindingJourney(t)
	j.holdTwo()
	// Schema 4 before #4325 ignores unknown fields and returns immediately
	// from bindSession for an unbound session.
	var older struct {
		SchemaVersion int
		Sessions      []struct {
			Unbound         bool
			SubscriptionRef string
			BindingReason   speed.BindingReason
		}
	}
	data, err := os.ReadFile(speed.PerfPath(j.st.Dir))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &older); err != nil || older.SchemaVersion != 4 || len(older.Sessions) != 2 {
		t.Fatalf("older ledger read failed: %v", err)
	}
	for _, s := range older.Sessions {
		if !s.Unbound || s.SubscriptionRef != "" || s.BindingReason != speed.SignedOutAtRead {
			t.Fatal("older engine could assign held work")
		}
	}
}

func TestCodexHeldSessionsErase(t *testing.T) {
	for _, action := range []string{"withdraw", "forget", "identity off"} {
		t.Run(action, func(t *testing.T) {
			j := newBindingJourney(t)
			ref := j.holdTwo()
			if action == "identity off" {
				t.Setenv("MODELPLAN_IDENTITY", "off")
				j.observe(5)
			} else {
				scope := consent.ScopeCodexRuntimeUsage
				if err := consent.Change(consent.Path(), func(s *consent.State) error {
					s.RevokeScope(scope)
					return nil
				}); err != nil {
					t.Fatal(err)
				}
				if err := quota.EraseScope(quota.Paths{Cache: j.st.Dir}, scope, action == "forget"); err != nil {
					t.Fatal(err)
				}
			}
			data, err := os.ReadFile(speed.PerfPath(j.st.Dir))
			if err != nil || strings.Contains(string(data), ref) {
				t.Fatalf("held reference survived cleanup or read failed: %v", err)
			}
			if got := j.usage(ref); len(got.accounts) != 0 {
				t.Fatal("erased work reached an account")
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
		{"a running session with 65 minutes between the readings", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.turn("long", 10)
			j.observe(11)
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.verify(65, accountA)
			j.observe(66)
			j.turn("long", 120)
			j.observe(121)
			return []string{a}
		}},
		{"a new session with 65 minutes between the readings", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.rewriteLogin(60)
			j.turn("long", 62)
			j.verify(65, accountA)
			j.observe(66)
			j.turn("long", 120)
			j.observe(121)
			return []string{a}
		}},
		{"a sign-out read within ten minutes", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.signedOut(5)
			j.turn("signed-out", 6)
			j.rewriteLogin(7)
			j.verify(10, accountA)
			j.observe(11)
			return []string{a}
		}},
		{"another account read within ten minutes", func(j *bindingJourney) []string {
			j.rewriteLogin(0)
			a := j.verify(0, accountA)
			j.rewriteLogin(2)
			j.turn("before-b", 3)
			b := j.verify(5, accountB)
			j.rewriteLogin(6)
			j.turn("after-b", 7)
			j.verify(10, accountA)
			j.observe(11)
			return []string{a, b}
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

// The limit of #4238: the period outlives a rewritten sign-in file only when the good readings
// around it lie at most 10 minutes 30 seconds apart. A failed reading between them neither ends the period
// nor moves that clock. The last good reading before the rewrite is at minute 50.
func TestCodexSessionAcrossSignInRenewal(t *testing.T) {
	for _, tc := range []struct {
		name    string
		gap     time.Duration
		between func(*bindingJourney)
		kept    bool
	}{
		{"5 minutes", 5 * time.Minute, nil, true},
		{"exactly 10 minutes", 10 * time.Minute, nil, true},
		{"exactly 10 minutes 30 seconds", 10*time.Minute + 30*time.Second, nil, true},
		{"just over 10 minutes 30 seconds", 10*time.Minute + 31*time.Second, nil, false},
		{"a failed reading after the rewrite", 10 * time.Minute, func(j *bindingJourney) { j.failedReading(55) }, true},
		{"a failed reading does not extend the limit", 10*time.Minute + 31*time.Second, func(j *bindingJourney) { j.failedReading(55) }, false},
		{"a second rewrite after a failed reading", 10 * time.Minute, func(j *bindingJourney) { j.failedReading(55); j.rewriteLogin(56) }, true},
		{"a restart", 5 * time.Minute, (*bindingJourney).restart, true},
	} {
		for _, session := range []string{"running", "new"} {
			t.Run(tc.name+"/"+session+" session", func(t *testing.T) {
				j := newBindingJourney(t)
				j.rewriteLogin(0)
				ref := j.verify(0, accountA)
				if session == "running" {
					j.turn("work", 10)
					j.observe(11)
				}
				j.verify(50, accountA)
				j.rewriteLogin(52)
				j.turn("work", 53)
				if tc.between != nil {
					tc.between(j)
				}
				if after := j.verifyAt(j.at(50).Add(tc.gap), accountA); after != ref {
					t.Fatalf("the account after the renewal is %q, want %q", after, ref)
				}
				j.observe(62)
				j.turn("work", 120)
				j.observe(121)
				got := j.usage(ref)
				if tc.kept && got.accounts[ref] != got.total || !tc.kept && got.reasons[speed.BeforeCutoff] != got.total {
					t.Fatalf("the account has %d of %d tokens, want all: %v; without an account, by reason: %v", got.accounts[ref], got.total, tc.kept, got.reasons)
				}
			})
		}
	}
}

// The real sequence of one missed reading: verified, sign-in file renewed, a transient failure at
// minute five, and the retry with its largest spread and one read timeout.
func TestCodexRenewalWithOneMissedReading(t *testing.T) {
	for _, tc := range []struct {
		name, account string
		back          time.Duration
		kept          bool
	}{
		{"the same account at 10:30", accountA, 10*time.Minute + 30*time.Second, true},
		{"the same account at 10:31", accountA, 10*time.Minute + 31*time.Second, false},
		{"another account at 10:30", accountB, 10*time.Minute + 30*time.Second, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := newBindingJourney(t)
			j.rewriteLogin(0)
			ref := j.verify(0, accountA)
			j.rewriteLogin(2)
			j.turn("work", 3)
			back := j.start.Add(tc.back)
			noAccount := func(at time.Time) {
				t.Helper()
				if got, _ := quota.CodexSessionBinding(j.st.Dir, at); got != "" {
					t.Fatalf("%v after the verification the open gap shows %q", at.Sub(j.start), got)
				}
			}
			noAccount(j.at(4))
			j.failedReading(5)
			noAccount(j.at(5))
			noAccount(back)
			after := j.verifyAt(back, tc.account)
			if (after == ref) != (tc.account == accountA) {
				t.Fatalf("the account at the return is %q, before it was %q", after, ref)
			}
			want := back
			if tc.kept {
				want = j.start
			}
			if _, since := quota.CodexSessionBinding(j.st.Dir, back); !since.Equal(want) {
				t.Fatalf("the period starts %v after the first verification, want %v", since.Sub(j.start), want.Sub(j.start))
			}
			j.observe(12)
			got := j.usage(ref, after)
			if tc.kept && got.accounts[ref] != got.total || !tc.kept && got.reasons[speed.BeforeCutoff] != got.total {
				t.Fatalf("accounts %v of %d tokens, want all: %v; without an account, by reason: %v", got.accounts, got.total, tc.kept, got.reasons)
			}
		})
	}
}

// The control of these tests: under one uninterrupted verification the same journey is assigned.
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

// Simulate a newer writer and a later compatible reader without changing the held evidence.
func (j *bindingJourney) hideHeldLedger() func() {
	j.t.Helper()
	path := speed.PerfPath(j.st.Dir)
	original, err := os.ReadFile(path)
	if err != nil {
		j.t.Fatal(err)
	}
	hidden := bytes.Replace(original, []byte(`"schemaVersion":4`), []byte(`"schemaVersion":99`), 1)
	if bytes.Equal(hidden, original) {
		j.t.Fatal("expected schema 4")
	}
	j.write(path, string(hidden), j.at(4))
	return func() {
		j.t.Helper()
		if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, hidden) {
			j.t.Fatalf("unreadable ledger changed: %v", err)
		}
		j.write(path, string(original), j.at(6))
		j.restart()
	}
}

func (j *bindingJourney) checkSettledHolds(wantRef string) {
	j.t.Helper()
	l, ok := speed.LoadPerf(j.st.Dir)
	if !ok || len(l.Sessions) != 2 {
		j.t.Fatal("missing restored sessions")
	}
	for _, s := range l.Sessions {
		if s.Held != nil || s.SubscriptionRef != wantRef || s.Unbound != (wantRef == "") {
			j.t.Fatalf("unexpected settlement: %+v", s)
		}
	}
	for _, live := range l.Live {
		if live.SubscriptionRef != wantRef {
			j.t.Fatal("live record disagrees with settlement")
		}
	}
}

func TestCodexHeldSessionsUnreadableLedger(t *testing.T) {
	for _, scenario := range []string{"renewal", "switch", "away and back"} {
		t.Run(scenario, func(t *testing.T) {
			j := newBindingJourney(t)
			ref := j.holdTwo()
			restore := j.hideHeldLedger()
			last, want := accountA, ""
			switch scenario {
			case "renewal":
				j.verify(5, accountA)
				want = ref
			case "switch":
				j.verify(5, accountB)
				last = accountB
			case "away and back":
				j.verify(5, accountB)
			}
			restore()
			// The next read is due at minute 10, still inside the renewal gap.
			after := j.verify(10, last)
			if scenario == "away and back" {
				_, since := quota.CodexSessionBinding(j.st.Dir, j.at(10))
				if after != ref || !since.Equal(j.at(10)) {
					t.Fatal("expected the original account in a new verification period")
				}
			}
			j.checkSettledHolds(want)
		})
	}
}

func TestCodexHeldSessionsUnreadableCleanup(t *testing.T) {
	for _, tc := range []struct {
		name   string
		scope  string
		forget bool
	}{
		{"runtime revoke", consent.ScopeCodexRuntimeUsage, false},
		{"runtime forget", consent.ScopeCodexRuntimeUsage, true},
		{"saved login revoke", consent.ScopeCodexAccountUsageSavedLogin, false},
		{"saved login forget", consent.ScopeCodexAccountUsageSavedLogin, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := newBindingJourney(t)
			ref := j.holdTwo()
			hold := quota.CodexSessionIngest(j.st.Dir, j.at(4)).CodexHold
			if hold == nil {
				t.Fatal("missing original hold")
			}
			restore := j.hideHeldLedger()
			state, err := consent.Load(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			grant := consent.Grant{RequestID: "withdraw", ExpectStoreEpoch: state.StoreEpoch,
				ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion}
			if tc.forget {
				grant.Forget = []string{tc.scope}
			} else {
				grant.Deny = []string{tc.scope}
			}
			receipt, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{
				Cleanup: func(scope string, forget bool) error { return cleanupScope(j.st, scope, forget) },
			})
			admission := consent.Capture()
			if err != nil || !receipt.Committed || receipt.Code != "cleanup_pending" || !admission.CleanupPending(tc.scope) ||
				admission.State().AllowsScope(tc.scope, admission.Mode()) {
				t.Fatalf("expected withdrawal with cleanup owed: %+v, %v", receipt, err)
			}
			current := quota.CodexSessionIngest(j.st.Dir, j.at(5)).CodexHold
			if tc.scope == consent.ScopeCodexRuntimeUsage && current != nil {
				t.Fatal("withdrawn runtime still supplies a hold")
			}
			if tc.scope == consent.ScopeCodexAccountUsageSavedLogin && (current == nil || current.Period == hold.Period) {
				t.Fatal("withdrawal left the original period usable")
			}
			restore()
			if err := consent.RetryCleanup(consent.Path(), func(scope string, forget bool, guard consent.EraseGuard) error {
				return cleanupScopeGuarded(j.st, scope, forget, guard)
			}); err != nil {
				t.Fatal(err)
			}
			admission = consent.Capture()
			if admission.CleanupPending(tc.scope) {
				t.Fatal("cleanup still pending after retry")
			}
			if admission.State().AllowsScope(tc.scope, admission.Mode()) {
				t.Fatal("retry restored the withdrawn permission")
			}
			data, err := os.ReadFile(speed.PerfPath(j.st.Dir))
			if err != nil || bytes.Contains(data, []byte(ref)) {
				t.Fatalf("held reference survived retry: %v", err)
			}
			j.checkSettledHolds("")
		})
	}
}

func TestCodexHeldSessionsUnreadableIdentityOff(t *testing.T) {
	j := newBindingJourney(t)
	j.holdTwo()
	hold := quota.CodexSessionIngest(j.st.Dir, j.at(4)).CodexHold
	restore := j.hideHeldLedger()
	t.Setenv("MODELPLAN_IDENTITY", "off")
	if err := quota.EraseCodexHolds(j.st.Dir); err != speed.ErrCodexHoldsUnreadable {
		t.Fatalf("expected pending cleanup, got %v", err)
	}
	t.Setenv("MODELPLAN_IDENTITY", "")
	current := quota.CodexSessionIngest(j.st.Dir, j.at(5)).CodexHold
	if hold == nil || current == nil || current.Period == hold.Period {
		t.Fatal("identity off did not invalidate the old hold")
	}
	restore()
	if err := quota.EraseCodexHolds(j.st.Dir); err != nil {
		t.Fatal(err)
	}
	j.checkSettledHolds("")
}

func TestCodexDeferredHoldOnNextTurn(t *testing.T) {
	for _, scenario := range []string{"renewal", "failed refresh", "later refresh", "other account", "changed period", "disconnect"} {
		t.Run(scenario, func(t *testing.T) {
			j := newBindingJourney(t)
			ref := j.holdTwo()
			restore := j.hideHeldLedger()
			login := accountA
			if scenario == "other account" {
				login = accountB
			}
			verified := j.verify(5, login)
			if scenario == "changed period" {
				// End the period without changing the runtime account or its cutoff.
				if err := quota.EraseScope(quota.Paths{Cache: j.st.Dir}, consent.ScopeCodexAccountUsageSavedLogin, false); err != speed.ErrCodexHoldsUnreadable {
					t.Fatalf("expected pending cleanup: %v", err)
				}
			}
			next := 6
			if scenario == "failed refresh" {
				// Late enough that the app reads the account again.
				j.failedReading(15)
				next = 16
			}
			if scenario == "later refresh" {
				// A second good reading, later than the limit of a renewal, while nothing could settle.
				if j.verify(15, login) != verified {
					t.Fatal("the later reading changed accounts")
				}
				next = 16
			}
			restore()
			j.turn("first", next)
			j.observe(next + 1)
			// Only one session has another turn. The idle one settles with it.
			observed := j.usage(ref, verified)
			if scenario == "renewal" || scenario == "failed refresh" || scenario == "later refresh" || scenario == "disconnect" {
				if observed.accounts[ref] != 3*turnTokens {
					t.Fatalf("the held sessions did not settle: %+v", observed)
				}
			} else if len(observed.accounts) != 0 {
				t.Fatalf("an ended hold reached an account during observation: %+v", observed)
			}
			if scenario == "disconnect" {
				if err := quota.ForgetTool(quota.Paths{Cache: j.st.Dir}, "codex"); err != nil {
					t.Fatal(err)
				}
				data, err := os.ReadFile(speed.PerfPath(j.st.Dir))
				if err != nil || bytes.Contains(data, []byte(ref)) || bytes.Contains(data, []byte(`"held"`)) {
					t.Fatalf("disconnect left account evidence: %v", err)
				}
				if _, err := os.Stat(filepath.Join(j.st.Dir, "observed", "codex-account.json")); !os.IsNotExist(err) {
					t.Fatalf("disconnect left the account snapshot: %v", err)
				}
				return
			}
			if j.verify(next+20, login) != verified {
				t.Fatal("the next verification changed accounts")
			}
			got := j.usage(ref, verified)
			want := ""
			if scenario == "renewal" || scenario == "failed refresh" || scenario == "later refresh" {
				want = ref
				if got.accounts[ref] != 3*turnTokens || got.total != 3*turnTokens {
					t.Fatalf("want all three turns once under A, got %+v", got)
				}
			} else if len(got.accounts) != 0 {
				t.Fatalf("an ended hold reached an account: %+v", got)
			}
			j.checkSettledHolds(want)
		})
	}
}

// A busy ledger must not stop a withdrawal: it is saved first, and a later command erases what is left (#4398).
func TestIdentityOffSavesAWithdrawalBesideABusyLedger(t *testing.T) {
	j := newBindingJourney(t)
	ref := j.holdTwo()
	grant := func(n int, allow, deny []string) (uint64, string) {
		t.Helper()
		before, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		_, out, stderr := consentRun([]string{"consent", "grant", "--json"}, apiRequest(t, n, before.Generation, allow, deny, nil))
		after, err := consent.Load(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		if after.Generation <= before.Generation {
			t.Fatalf("the choice was not saved: %s %s", out, stderr)
		}
		return after.Generation, out
	}
	held := func() bool {
		data, err := os.ReadFile(speed.PerfPath(j.st.Dir))
		if err != nil {
			t.Fatal(err)
		}
		return bytes.Contains(data, []byte(ref))
	}
	grant(1, []string{"codex"}, nil)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	busy := filepath.Join(j.st.Dir, "observed", "perf.lock")
	if err := os.WriteFile(busy, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, out := grant(2, nil, []string{"codex"}); !strings.HasPrefix(strings.TrimSpace(out), "{") || !held() {
		t.Fatalf("no answer, or the busy ledger was written: %s", out)
	}
	if err := os.Remove(busy); err != nil {
		t.Fatal(err)
	}
	grant(3, []string{"codex"}, nil)
	if held() {
		t.Fatal("the held reference survived the next command")
	}
}
