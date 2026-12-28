package quota

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRuntimeSignOutDropsWeeklyAfterRestart(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	first := loadAccount(cache)
	if first.LoginGeneration != codexLoginAbsent || len(first.Windows) != 2 || first.Windows[1].ResetsAt == nil {
		t.Fatalf("expected runtime-only weekly quota: %+v", first)
	}
	at := acctNow.Add(AccountEvery)
	if err := RefreshCodexAccount(context.Background(), cache, authFailingCodex(t), at); err == nil {
		t.Fatal("expected a sign-in failure")
	}
	failed := loadAccount(cache)
	if failed.ErrorCode != "not_signed_in" {
		t.Fatalf("wrong failure: %+v", failed)
	}
	var report Report
	applyAccount(&report, cache, at)
	if failed.Good != nil || len(report.Accounts) != 0 {
		t.Fatalf("signed-out reading survived restart: kept=%+v report=%+v", failed.Good, report.Accounts)
	}
}

func TestRuntimeSwitchBetweenLimitsAndAccountRead(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin := filepath.Join(t.TempDir(), "codex")
	// The limits belong to A. Every account query after the limits sees B.
	script := `#!/bin/sh
email=a@example.test
while IFS= read -r line; do
  case "$line" in
    *'"id":1,'*) echo '{"id":1,"result":{"userAgent":"x"}}' ;;
    *'"method":"account/read"'*) printf '{"id":3,"result":{"account":{"type":"chatgpt","email":"%s"}}}\n' "$email" ;;
    *'"method":"account/rateLimits/read"'*)
      echo '{"id":2,"result":{"rateLimits":{"planType":"pro","secondary":{"usedPercent":48,"windowDurationMins":10080,"resetsAt":1792649570}}}}'
      email=b@example.test ;;
    *'"method":"model/list"'*) echo '{"id":4,"result":{"data":[]}}' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	err := RefreshCodexAccount(context.Background(), cache, bin, acctNow)
	if !errors.Is(err, errCodexAccountChanged) || loadAccount(cache) != nil {
		t.Fatalf("mixed account reading was not discarded: %v", err)
	}
}

func TestRuntimePlanChangeDropsWeekly(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	first := loadAccount(cache)
	if first.SubscriptionRef == "" || first.Plan != "pro" || len(first.Windows) != 2 {
		t.Fatalf("missing original plan: %+v", first)
	}
	bin, _ = fakeCodex(t, `{"rateLimits":{"planType":"plus","primary":{"usedPercent":7,"windowDurationMins":300,"resetsAt":1792148400}}}`)
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(AccountEvery)); err != nil {
		t.Fatal(err)
	}
	next := loadAccount(cache)
	if next.SubscriptionRef != first.SubscriptionRef || next.Plan != "plus" || len(next.Windows) != 1 || next.Windows[0].Kind != "five_hour" {
		t.Fatalf("expected only the new plan's five-hour quota: %+v", next)
	}
}

func TestManagedPlanChangeDropsWeekly(t *testing.T) {
	for _, tc := range []struct {
		provider      string
		paths         func(*testing.T) Paths
		reader        *nativeReader
		before, after string
	}{
		{"claude", claudeTestPaths, claudeAccountReader, "Pro", "Max"},
		{"grok", grokTestPaths, grokReader, "The X Subscription", "Grok Build"},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			p := tc.paths(t)
			original := tc.reader.Managed
			t.Cleanup(func() { tc.reader.Managed = original })
			tc.reader.Managed = func(_ context.Context, _ *http.Client, r readerContext) readerOutcome {
				plan := tc.after
				windows := []Window{{Kind: "five_hour", UsedPercent: ptr(7.0)}}
				if r.Now.Equal(acctNow) {
					plan = tc.before
					reset := r.Now.Add(48 * time.Hour)
					windows = append(windows, Window{Kind: "weekly", UsedPercent: ptr(48.0), ResetsAt: &reset})
				}
				return readerOutcome{Entry: readerEntry{Status: "ok",
					Metadata: readerMetadata{AccountKey: "account-a", OrganizationKey: "org-a", Plan: plan},
					Account: &Account{Source: tc.provider, Plan: plan, ObservedAt: r.Now, Windows: windows,
						Subscription: &Binding{Ref: "synthetic-a", Status: "verified"}},
				}}
			}
			for _, at := range []time.Time{acctNow, acctNow.Add(5 * time.Minute)} {
				if err := refreshManaged(context.Background(), p, tc.provider, at); err != nil {
					t.Fatal(err)
				}
				state, err := loadReaderState(p.Cache, tc.provider)
				if err != nil || len(state.Entries) != 1 || state.Entries[0].Account == nil {
					t.Fatalf("missing reading: %+v %v", state, err)
				}
				a := state.Entries[0].Account
				if at.Equal(acctNow) {
					if len(a.Windows) != 2 || a.Plan != tc.before {
						t.Fatalf("missing original plan: %+v", a)
					}
				} else if a.Plan != tc.after || len(a.Windows) != 1 || a.Windows[0].Kind != "five_hour" {
					t.Fatalf("expected only the new plan's five-hour quota: %+v", a)
				}
			}
		})
	}
}
