// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #4238: which evidence carries the start of the verified period across a rewritten sign-in file.
func TestCodexRenewalNeedsVerifiedEvidenceOnBothSides(t *testing.T) {
	isolateHome(t)
	codexGrant(t, consent.ScopeCodexRuntimeUsage)
	stamp := consent.Capture().State().CaptureStamp(consent.ScopeCodexRuntimeUsage)
	since := acctNow.Add(-time.Hour)
	failed := func(code string) func(prev, next *accountSnap) {
		return func(prev, _ *accountSnap) {
			b := prev.binding().evidence
			prev.Status, prev.ErrorCode, prev.SubscriptionRef, prev.SessionBindingSince = "error", code, "", nil
			prev.LoginGeneration, prev.ObservedAt, prev.FailedReadBinding = "between", acctNow.Add(5*time.Minute), &b
		}
	}
	for _, tc := range []struct {
		name   string
		gap    time.Duration
		change func(prev, next *accountSnap)
		want   bool
	}{
		{"5 minutes", 5 * time.Minute, nil, true},
		{"exactly 10 minutes", 10 * time.Minute, nil, true},
		{"exactly 10 minutes 30 seconds", 10*time.Minute + 30*time.Second, nil, true},
		{"just over 10 minutes 30 seconds", 10*time.Minute + 30*time.Second + time.Nanosecond, nil, false},
		{"a clock that runs back", -time.Second, nil, false},
		{"a failed attempt between", 10 * time.Minute, failed("timeout"), true},
		{"a failed attempt does not move the clock", 10*time.Minute + 30*time.Second + time.Nanosecond, failed("timeout"), false},
		{"a sign-out between", 10 * time.Minute, failed("not_signed_in"), false},
		{"an expired sign-in between", 10 * time.Minute, failed("login_expired"), false},
		{"a failed attempt without a verified file", 10 * time.Minute, func(prev, next *accountSnap) {
			failed("timeout")(prev, next)
			prev.LoginFileSeen = false
		}, false},
		{"evidence from before the file check was stored", 10 * time.Minute, func(prev, next *accountSnap) {
			failed("timeout")(prev, next)
			prev.FailedReadBinding.FileSeen = false
		}, false},
		{"a failed attempt that named another account", 10 * time.Minute, func(prev, next *accountSnap) {
			failed("timeout")(prev, next)
			prev.SubscriptionRef = "other"
		}, false},
		{"the earlier file was not verified", 5 * time.Minute, func(prev, _ *accountSnap) { prev.LoginFileSeen = false }, false},
		{"the later file is not verified", 5 * time.Minute, func(_, next *accountSnap) { next.LoginFileSeen = false }, false},
		{"the earlier file was absent", 5 * time.Minute, func(prev, _ *accountSnap) { prev.LoginGeneration, prev.LoginFileSeen = codexLoginAbsent, false }, false},
		{"the later file is absent", 5 * time.Minute, func(_, next *accountSnap) { next.LoginGeneration, next.LoginFileSeen = codexLoginAbsent, false }, false},
		{"another account", 5 * time.Minute, func(_, next *accountSnap) { next.SubscriptionRef = "other" }, false},
		{"the earlier reading named no account", 5 * time.Minute, func(prev, _ *accountSnap) { prev.SubscriptionRef = "" }, false},
		{"the earlier account was hidden", 5 * time.Minute, func(prev, _ *accountSnap) { prev.Withheld = true }, false},
		{"the earlier reading has no grant", 5 * time.Minute, func(prev, _ *accountSnap) { prev.Admission = nil }, false},
		{"the later reading has no grant", 5 * time.Minute, func(_, next *accountSnap) { next.Admission = nil }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			at := acctNow.Add(tc.gap)
			prev := &accountSnap{SchemaVersion: 1, Status: "ok", SubscriptionRef: "account", LoginGeneration: "before", LoginFileSeen: true,
				Admission: stamp, Route: "app-server", ObservedAt: acctNow, SessionBindingSince: &since}
			next := &accountSnap{SchemaVersion: 1, Status: "ok", SubscriptionRef: "account", LoginGeneration: "after", LoginFileSeen: true,
				Admission: stamp, Route: "app-server", ObservedAt: at}
			if tc.change != nil {
				tc.change(prev, next)
			}
			// Every other reader keeps the check of the generation, also where the period is kept.
			if e := prev.binding().current(consent.Capture(), next.LoginGeneration, at); e.Ref != "" {
				t.Fatalf("current names %q under another generation", e.Ref)
			}
			next.updateSessionBinding(prev, consent.Capture(), at)
			want := at
			if tc.want {
				want = since
			}
			if got := next.sessionBindingStart(); !got.Equal(want) {
				t.Fatalf("period starts %v, want %v", got.Sub(acctNow), want.Sub(acctNow))
			}
		})
	}
}

// The same through the app's own readings: good at minute 0, one event read at minute 5, and the
// same account good again at minute 10 under a rewritten file. The process restarts between them.
func TestCodexRenewalGapEndsAtAnythingSeenAgainstIt(t *testing.T) {
	for _, tc := range []struct {
		event string
		kept  bool
	}{
		{"nothing", true}, {"outage", true},
		{"signed out", false}, {"API key", false}, {"different account", false}, {"hidden", false},
		{"account changed during limits", false},
		{"consent withdrawn", false}, {"identity off", false}, {"file absent", false}, {"file not verified", false},
	} {
		t.Run(tc.event, func(t *testing.T) {
			isolateHome(t)
			cache, ctx := t.TempDir(), context.Background()
			t.Setenv("CODEX_HOME", t.TempDir())
			auth := filepath.Join(CodexHome(), "auth.json")
			codexGrant(t, consent.ScopeCodexRuntimeUsage)
			writeCodexAuth(t, CodexHome(), map[string]any{})
			good, _ := fakeCodex(t, acctResponse)
			// answers is a Codex whose limits and account readings answer as given.
			answers := func(limits, account string) string {
				t.Helper()
				bin := codexStub(t, filepath.Join(t.TempDir(), "codex"), "", codexInitOK, limits, "")
				script, err := os.ReadFile(bin)
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(bin, []byte(strings.Replace(string(script), `"result":{"account":null}`, account, 1)), 0o755); err != nil {
					t.Fatal(err)
				}
				return bin
			}
			// An outage says nothing about the account, so only the event itself can end the period.
			outage := answers(`{"id":2,"error":{"code":-32603,"message":"request failed: 503"}}`, `"error":{"code":-32000,"message":"timeout"}`)
			if err := RefreshCodexAccount(ctx, cache, good, acctNow); err != nil {
				t.Fatal(err)
			}
			ref := CodexSubscription(cache, acctNow)
			if ref == "" {
				t.Fatal("missing initial account")
			}
			writeCodexAuth(t, CodexHome(), map[string]any{"renewed": 1})
			at := acctNow.Add(5 * time.Minute)
			fails := func(bin string) {
				t.Helper()
				if err := RefreshCodexAccount(ctx, cache, bin, at); err == nil {
					t.Fatal("expected a failed reading")
				}
				if s := loadAccount(cache); s == nil || !s.ObservedAt.Equal(at) {
					t.Fatal("the failed reading was not recorded")
				}
			}
			switch tc.event {
			case "outage":
				fails(outage)
			case "signed out":
				fails(codexStub(t, filepath.Join(t.TempDir(), "codex"), "", codexInitOK, `{"id":2,"error":{"code":-32603,"message":"codex account authentication required to read rate limits"}}`, ""))
			case "API key":
				fails(answers(`{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":"invalid"}}}}`, `"result":{"account":{"type":"apiKey"}}`))
			case "different account":
				if err := RefreshCodexAccount(ctx, cache, fakeCodexLogin(t, "other@example.com", acctResponse), at); err != nil {
					t.Fatal(err)
				}
			case "account changed during limits":
				// The first account/read sees B. By the time limits arrive, A is back.
				bin := fakeCodexLogin(t, "other@example.com", acctResponse)
				script, err := os.ReadFile(bin)
				if err != nil {
					t.Fatal(err)
				}
				switched := strings.Replace(string(script), `*'"method":"account/rateLimits/read"'*)`,
					`*'"method":"account/rateLimits/read"'*) email=Someone@Example.com;`, 1)
				if err := os.WriteFile(bin, []byte(switched), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := RefreshCodexAccount(ctx, cache, bin, at); !errors.Is(err, errCodexAccountChanged) {
					t.Fatalf("expected a discarded reading, got %v", err)
				}
				if in := CodexSessionIngest(cache, at); in.Subscription != "" || in.CodexHold != nil {
					t.Fatal("the interrupted period still supplies evidence for a session")
				}
			case "hidden":
				if err := RefreshCodexAccount(hiding(cache, ref), cache, good, at); err != nil || !loadAccount(cache).Withheld {
					t.Fatal("expected hidden snapshot")
				}
			case "consent withdrawn":
				withdrawCodexConsent(t, cache)
				regrantCodexConsent(t)
			case "identity off":
				t.Setenv("MODELPLAN_IDENTITY", "off")
				fails(outage)
				t.Setenv("MODELPLAN_IDENTITY", "")
			case "file absent":
				if err := os.Remove(auth); err != nil {
					t.Fatal(err)
				}
				fails(outage)
			case "file not verified":
				if err := os.Remove(auth); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(filepath.Join(t.TempDir(), "elsewhere"), auth); err != nil {
					t.Fatal(err)
				}
				fails(outage)
				if err := os.Remove(auth); err != nil {
					t.Fatal(err)
				}
			}
			// Until the next good reading no consumer has an account: only the evidence is kept.
			if tc.event != "different account" {
				if got := CodexSubscription(cache, at); got != "" {
					t.Fatalf("the rewritten file still names %q", got)
				}
			}
			writeCodexAuth(t, CodexHome(), map[string]any{"renewed": 2, "again": true})
			forgetCacheMemo()
			at = acctNow.Add(10 * time.Minute)
			if err := RefreshCodexAccount(ctx, cache, good, at); err != nil {
				t.Fatal(err)
			}
			want := at
			if tc.kept {
				want = acctNow
			}
			if got, since := CodexSessionBinding(cache, at); got != ref || !since.Equal(want) {
				t.Fatalf("binding %q since minute %v, want %q since minute %v", got, since.Sub(acctNow).Minutes(), ref, want.Sub(acctNow).Minutes())
			}
		})
	}
}

func TestCodexHoldPeriodAcrossClockRollback(t *testing.T) {
	isolateHome(t)
	codexGrant(t, consent.ScopeCodexRuntimeUsage)
	admission := consent.Capture()
	read := func(previous *accountSnap, ref string, at time.Time) *accountSnap {
		s := &accountSnap{Status: "ok", SubscriptionRef: ref, LoginGeneration: "login", LoginFileSeen: true,
			Admission: admission.State().CaptureStamp(consent.ScopeCodexRuntimeUsage), Route: "app-server", ObservedAt: at}
		s.updateSessionBinding(previous, admission, at)
		return s
	}
	first := read(nil, "A", acctNow)
	other := read(first, "B", acctNow.Add(-time.Minute))
	back := read(other, "A", acctNow)
	if first.HoldPeriod == "" || first.HoldPeriod == back.HoldPeriod {
		t.Fatal("a switch reused the original period at the same timestamp")
	}
	if renewed := read(back, "A", acctNow.Add(5*time.Minute)); renewed.HoldPeriod != back.HoldPeriod {
		t.Fatal("a continuous reading changed the period")
	}
	// The same file after a pause: another account may have been signed in meanwhile.
	paused := read(back, "A", acctNow.Add(2*time.Hour))
	if paused.HoldPeriod == back.HoldPeriod {
		t.Fatal("a long pause kept the period that settles held work")
	}
	if !paused.SessionBindingSince.Equal(*back.SessionBindingSince) {
		t.Fatal("a long pause moved the start of the account")
	}
}
