// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestActivityObserverNotifiesOnTransitionAndExpiry(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	phase := make(chan string, 3)
	phase <- "tool"
	phase <- "tool"
	phase <- "finished"
	at := time.Now().UTC()
	b := &SharedBackend{changes: make(chan struct{}, 1)}
	b.config.Activity = func(context.Context, consent.Admission, logindex.Ticket, time.Time) []rows.ActivityInput {
		return []rows.ActivityInput{{ToolID: "codex", SubscriptionRef: "aaaaaaaaaaaaaaaa", SessionRef: "bbbbbbbbbbbbbbbb", BindingVerified: true, Phase: rows.ActivityPhase(<-phase), RecordAt: at, ExpiresAt: at.Add(5 * time.Minute)}}
	}
	b.observeActivity(ctx, at)
	select {
	case <-b.changes:
	default:
		t.Fatal("transition not notified")
	}
	b.observeActivity(ctx, at)
	select {
	case <-b.changes:
		t.Fatal("unchanged verdict notified")
	default:
	}
	b.observeActivity(ctx, at.Add(5*time.Minute))
	select {
	case <-b.changes:
	default:
		t.Fatal("expiry not notified")
	}
}

func TestActivityContextChangeDoesNotPublishOldBinding(t *testing.T) {
	b := &SharedBackend{activityStamp: Stamp{Epoch: "old", Generation: 1}, activity: []rows.ActivityInput{{SessionRef: "aaaaaaaaaaaaaaaa"}}}
	if got := b.activityFor(Stamp{Epoch: "new", Generation: 1}); len(got) != 0 {
		t.Fatal("cross-epoch activity")
	}
	if got := b.activityFor(Stamp{Epoch: "old", Generation: 2}); len(got) != 0 {
		t.Fatal("revoked-generation activity")
	}
}

// Quota history rides on the rows report: at most one write a minute, none while one is running.
func TestReportedAtMostOnceAMinute(t *testing.T) {
	calls := make(chan time.Time, 4)
	b := &SharedBackend{config: SharedConfig{Reported: func(_ quota.Report, now time.Time) { calls <- now }}}
	start := time.Unix(1_800_000_000, 0)
	b.reported(quota.Report{}, start)
	<-calls
	for b.reportBusy.Load() {
		time.Sleep(time.Millisecond)
	}
	b.reported(quota.Report{}, start.Add(59*time.Second))
	b.reported(quota.Report{}, start.Add(61*time.Second))
	if got := <-calls; !got.Equal(start.Add(61 * time.Second)) {
		t.Fatalf("second report at %s", got)
	}
	if len(calls) != 0 {
		t.Fatal("reported twice")
	}
}

// macrevb-1641-1: a permission withdrawn while the observer's sample runs publishes nothing of it,
// under the old admission or the new one.
func TestActivityOfAWithdrawnSampleIsNotPublished(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("MODELPLAN_READERS", "")
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC()
	b := &SharedBackend{changes: make(chan struct{}, 1)}
	b.config.Activity = func(_ context.Context, a consent.Admission, _ logindex.Ticket, _ time.Time) []rows.ActivityInput {
		if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "withdraw", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
			ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeZaiLocalHistory}}, consent.GrantHooks{}); err != nil {
			t.Error(err)
		}
		return []rows.ActivityInput{{ToolID: "zai", SubscriptionRef: "aaaaaaaaaaaaaaaa", SessionRef: "bbbbbbbbbbbbbbbb", BindingVerified: true, Phase: "model", RecordAt: at, ExpiresAt: at.Add(time.Minute)}}
	}
	before := stampOf(consent.Capture().Fence())
	b.observeActivity(context.Background(), at)
	after := stampOf(consent.Capture().Fence())
	if before == after {
		t.Fatal("setup: the withdrawal was not recorded")
	}
	if got := append(b.activityFor(before), b.activityFor(after)...); len(got) != 0 {
		t.Fatalf("a withdrawn sample was published: %+v", got)
	}
}
