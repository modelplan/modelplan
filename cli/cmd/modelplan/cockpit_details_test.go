// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestCockpitDetailsReserveThresholdAndFence(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "off")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	a := consent.Capture()
	stamp := appserver.Stamp{Epoch: a.Fence().StoreEpoch, Generation: a.Fence().Generation}
	now := time.Now().UTC()
	ref := "0123456789abcdef"
	zero, remaining, balance := 0, 25.0, 0.0
	until := now.Add(time.Hour)
	expired := now.Add(-time.Hour)
	view := appserver.View{QuotaReport: quota.Report{Accounts: []quota.Account{{Source: "codex", Subscription: &quota.Binding{Ref: ref, Status: "verified"}, Cards: []quota.Card{{Kind: "full", Count: &zero}, {Kind: "full", Count: &zero, ExpiresAt: &expired}}, Credits: &quota.Credits{Balance: &balance, ObservedAt: now}}}}, Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{{ID: "weekly", Current: true, ValidUntil: &until, RemainingPercent: &remaining}}}}}}}}
	facts := &rows.ResetCards{State: rows.ResetCardComplete, Count: &zero, Sources: []rows.ResetCardSource{{Source: rows.ResetCardCodexAccount, ObservedAt: now}}}
	view.Projection.Rows[0].Accounts[0].ResetCards = facts
	data, err := (sharedCockpit{}).cockpitDetails(context.Background(), view, queries.CockpitAdmission{Stamp: stamp}, map[string][]wire.CockpitAccount{ref: {}})
	if err != nil {
		t.Fatal(err)
	}
	if len(data.Subscriptions) != 1 || data.Subscriptions[0].ResetCards != facts {
		t.Fatal("row reset facts were not delivered with cockpit details")
	}
	if len(data.Subscriptions) != 1 || len(data.Subscriptions[0].ResetCounts) != 1 || data.Subscriptions[0].ResetCounts[0].Count == nil || *data.Subscriptions[0].ResetCounts[0].Count != 0 || data.Subscriptions[0].Credits == nil || *data.Subscriptions[0].Credits.Balance != 0 {
		t.Fatalf("known zero lost: %#v", data)
	}
	if len(data.Alerts) != 1 || data.Alerts[0].Severity != "critical" || data.SessionCoverage != "recording-off" {
		t.Fatalf("wrong facts: %#v", data)
	}
	data, err = (sharedCockpit{}).cockpitDetails(context.Background(), view, queries.CockpitAdmission{Stamp: stamp, RedBelow: 10}, map[string][]wire.CockpitAccount{ref: {}})
	if err != nil || len(data.Alerts) != 1 || data.Alerts[0].Severity != "warning" {
		t.Fatalf("committed red threshold not used: %#v, %v", data.Alerts, err)
	}
	if slices.Contains(data.Sources, "reset-events") {
		t.Fatal("unavailable publication reported as an empty available source")
	}
	emptyEvents := []rows.ResetEvent{}
	view.ResetEvents = &emptyEvents
	data, err = (sharedCockpit{}).cockpitDetails(context.Background(), view, queries.CockpitAdmission{Stamp: stamp}, map[string][]wire.CockpitAccount{ref: {}})
	if err != nil || !slices.Contains(data.Sources, "reset-events") || len(data.ResetEvents) != 0 {
		t.Fatalf("empty verified reset source lost: %#v, %v", data, err)
	}
	// macrev2-1484-6: the legacy details path never carries AIhot fallback events.
	at := now.Truncate(time.Second)
	mixed := []rows.ResetEvent{
		{Version: 1, ID: "p", Source: rows.ResetSource{Kind: "publication", PublicationID: "0123456789abcdef01234567"}, PublishedAt: at, ExpiresAt: at},
		{Version: 1, ID: "f", Source: rows.ResetSource{Kind: "aihot-fallback", PublicationID: "000000000000000000000000"}, PublishedAt: at, ExpiresAt: at},
	}
	view.ResetEvents = &mixed
	data, err = (sharedCockpit{}).cockpitDetails(context.Background(), view, queries.CockpitAdmission{Stamp: stamp}, map[string][]wire.CockpitAccount{ref: {}})
	if err != nil || len(data.ResetEvents) != 1 || data.ResetEvents[0].ID != "p" {
		t.Fatalf("legacy cockpit details carried a fallback event: %#v, %v", data.ResetEvents, err)
	}
	// Legacy grouped cards can exceed the wire bound; the new facts and legacy
	// indicator must both expose truncation rather than silently implying zero.
	for i := 0; i < 65; i++ {
		view.QuotaReport.Accounts[0].Cards = append(view.QuotaReport.Accounts[0].Cards, quota.Card{Kind: "full", Count: &zero})
	}
	one := 1
	facts.Count = &one
	facts.EarliestExpiresAt = &until
	capped, err := (sharedCockpit{}).cockpitDetails(context.Background(), view, queries.CockpitAdmission{Stamp: stamp}, map[string][]wire.CockpitAccount{ref: {}})
	if err != nil || len(capped.Subscriptions) != 1 || len(capped.Subscriptions[0].ResetCounts) != 64 || !capped.Subscriptions[0].ResetCountsTruncated || capped.Subscriptions[0].ResetCards == nil || capped.Subscriptions[0].ResetCards.State != rows.ResetCardPartial || !capped.Subscriptions[0].ResetCards.Truncated {
		t.Fatalf("truncation not reported: %+v, %v", capped, err)
	}
	if capped.Subscriptions[0].ResetCards.Count == nil || *capped.Subscriptions[0].ResetCards.Count != 1 || capped.Subscriptions[0].ResetCards.EarliestExpiresAt == nil || !capped.Subscriptions[0].ResetCards.EarliestExpiresAt.Equal(until) {
		t.Fatal("legacy cap discarded distinct total or earliest expiry")
	}
	stamp.Generation++
	if _, err := (sharedCockpit{}).cockpitDetails(context.Background(), view, queries.CockpitAdmission{Stamp: stamp}, nil); err == nil {
		t.Fatal("stale fence accepted")
	}
}

func TestCockpitDetailsWarningBand(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_HISTORY", "off")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	fence := consent.Capture().Fence()
	stamp := appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}
	ref := "0123456789abcdef"
	until := time.Now().Add(time.Hour)
	for _, tc := range []struct {
		name      string
		threshold int
		remaining *float64
		want      string
	}{
		{"40 critical", 40, ptrFloat(40), "critical"},
		{"41 warning", 40, ptrFloat(41), "warning"},
		{"50 warning", 40, ptrFloat(50), "warning"},
		{"51 normal", 40, ptrFloat(51), ""},
		{"10 critical", 10, ptrFloat(10), "critical"},
		{"11 warning", 10, ptrFloat(11), "warning"},
		{"50 warning with 10", 10, ptrFloat(50), "warning"},
		{"51 normal with 10", 10, ptrFloat(51), ""},
		{"default critical", 0, ptrFloat(25), "critical"},
		{"default warning", 0, ptrFloat(26), "warning"},
		{"50 warning with default", 0, ptrFloat(50), "warning"},
		{"51 normal with default", 0, ptrFloat(51), ""},
		{"unknown", 40, nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			view := appserver.View{Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{{ID: "weekly", Current: true, ValidUntil: &until, RemainingPercent: tc.remaining}}}}}}}}
			got, err := (sharedCockpit{}).cockpitDetails(context.Background(), view, queries.CockpitAdmission{Stamp: stamp, RedBelow: tc.threshold}, map[string][]wire.CockpitAccount{ref: {}})
			if err != nil {
				t.Fatal(err)
			}
			if tc.want == "" {
				if len(got.Alerts) != 0 {
					t.Fatalf("unexpected alerts: %+v", got.Alerts)
				}
				return
			}
			if len(got.Alerts) != 1 || got.Alerts[0].Severity != tc.want {
				t.Fatalf("alerts = %+v, want %s", got.Alerts, tc.want)
			}
		})
	}
}

func ptrFloat(v float64) *float64 { return &v }

func TestCockpitLabelRejectsPathsAndControlCharacters(t *testing.T) {
	for _, s := range []string{"secret/path", "secret\\path", "line\nbreak", ""} {
		if safeCockpitLabel(s) {
			t.Fatalf("unsafe label %q", s)
		}
	}
	if !safeCockpitLabel("Synthetic project") {
		t.Fatal("safe label rejected")
	}
}

func TestCockpitCoverageDistinguishesMissingAndEmptyLedger(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	a := consent.Capture()
	stamp := appserver.Stamp{Epoch: a.Fence().StoreEpoch, Generation: a.Fence().Generation}
	cache := t.TempDir()
	admission := queries.CockpitAdmission{Stamp: stamp, Scopes: []string{consent.ScopeCodexLocalHistory}}
	source := sharedCockpit{cache: cache}
	missing, err := source.cockpitDetails(context.Background(), appserver.View{}, admission, nil)
	if err != nil || missing.SessionCoverage != "unavailable" || slices.Contains(missing.Sources, "local-history") {
		t.Fatalf("missing ledger: %#v, %v", missing, err)
	}
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(speed.PerfLedger{SchemaVersion: 1, Since: time.Now().UTC(), Rows: []speed.PerfRow{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0600); err != nil {
		t.Fatal(err)
	}
	empty, err := source.cockpitDetails(context.Background(), appserver.View{}, admission, nil)
	if err != nil || empty.SessionCoverage != "local-last-seen" || !slices.Contains(empty.Sources, "local-history") || len(empty.Sessions) != 0 {
		t.Fatalf("empty ledger: %#v, %v", empty, err)
	}
}

func TestCockpitDetailsProjectsOnlyAdmittedStampedLiveSessions(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: 0}
	cache := t.TempDir()
	ledger := speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-time.Hour), Rows: []speed.PerfRow{}, Live: []speed.LiveRecord{
		{Ref: "1111111111111111", Source: "codex", Model: "synthetic-alias", Effort: "high", Speed: "fast", ProjectRef: "p1", LastAt: now.Add(-time.Second), GrantEpoch: epoch, Running: true},
		{Ref: "2222222222222222", Source: "codex", Model: "unknown-secret", Effort: "unknown-secret", SubscriptionRef: "aaaaaaaaaaaaaaaa", LastAt: now.Add(-2 * time.Second), GrantEpoch: epoch},
		{Ref: "3333333333333333", Source: "claude-code", Model: "synthetic-alias", LastAt: now.Add(-time.Second), GrantEpoch: epoch},
		{Ref: "4444444444444444", Source: "codex", Model: "synthetic-alias", LastAt: now.Add(-time.Second)},
	}, Sessions: []speed.PerfSession{{Ref: "1111111111111111", Source: "codex", ProjectRef: "p1", ProjectLabel: "Synthetic project", GrantEpoch: epoch}}}
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0600); err != nil {
		t.Fatal(err)
	}
	stamp := appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}
	view := appserver.View{PublicModels: []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}}}
	admission := queries.CockpitAdmission{Stamp: stamp, Scopes: []string{consent.ScopeCodexLocalHistory}}
	got, err := (sharedCockpit{cache: cache}).cockpitDetails(context.Background(), view, admission, nil)
	if err != nil || len(got.Sessions) != 2 {
		t.Fatalf("scope or epoch filter: %#v, %v", got.Sessions, err)
	}
	if got.Sessions[0].SessionRef != "1111111111111111" || got.Sessions[0].Model != "public-model" || got.Sessions[0].Effort == nil || *got.Sessions[0].Effort != "high" || got.Sessions[0].ProjectLabel == nil || *got.Sessions[0].ProjectLabel != "Synthetic project" || got.Sessions[0].SubscriptionRef != nil {
		t.Fatalf("verified live projection: %#v", got.Sessions[0])
	}
	if got.Sessions[1].Model != "unknown" || got.Sessions[1].Effort != nil || got.Sessions[1].ProjectLabel != nil {
		t.Fatalf("untrusted fields escaped: %#v", got.Sessions[1])
	}
	if got.Sessions[0].ProjectState != wire.ProjectNamed || got.Sessions[1].ProjectState != wire.ProjectNone {
		t.Fatalf("project state with labels on: %q / %q", got.Sessions[0].ProjectState, got.Sessions[1].ProjectState)
	}
	if got.Sessions[1].SubscriptionRef != nil {
		t.Fatalf("a reference outside the cockpit's subscriptions stays unbound: %q", *got.Sessions[1].SubscriptionRef)
	}
	// CKP-FAD-11 / CKP-MFD-19: a recorded Fast session crosses the wire as Fast; an unreported mode stays absent.
	if got.Sessions[0].Fast == nil || !*got.Sessions[0].Fast || got.Sessions[1].Fast != nil {
		t.Fatalf("observed speed mode: %#v / %#v", got.Sessions[0].Fast, got.Sessions[1].Fast)
	}
	if encoded, err := json.Marshal(got.Sessions); err != nil || !strings.Contains(string(encoded), `"fast":true`) || strings.Count(string(encoded), `"fast"`) != 1 {
		t.Fatalf("fast on the wire: %s, %v", encoded, err)
	}
	labelFile := speed.ProjectLabelsFile(home)
	if err := os.MkdirAll(filepath.Dir(labelFile), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(labelFile, []byte(`{"projectLabels":false}`), 0600); err != nil {
		t.Fatal(err)
	}
	got, err = (sharedCockpit{cache: cache}).cockpitDetails(context.Background(), view, admission, nil)
	if err != nil || len(got.Sessions) != 2 || got.Sessions[0].ProjectLabel != nil {
		t.Fatalf("disabled labels escaped: %#v, %v", got.Sessions, err)
	}
	// glm-909-1: with `project-labels off` a session that has a project says its name is hidden, not that it has none.
	if got.Sessions[0].ProjectState != wire.ProjectHidden || got.Sessions[1].ProjectState != wire.ProjectNone {
		t.Fatalf("project state with labels off: %q / %q", got.Sessions[0].ProjectState, got.Sessions[1].ProjectState)
	}
}

// CKP-STRIP-16 (owner D277, 2026-11-16): each strip line carries the session's elapsed time and its tokens. The start is
// the live record's; tokens sum the recorded days of the same session and stay absent before its first recorded turn.
func TestCockpitDetailsCarriesSessionStartAndTotalTokens(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Minute)
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: 0}
	cache := t.TempDir()
	ledger := speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-3 * time.Hour), Rows: []speed.PerfRow{}, Live: []speed.LiveRecord{
		{Ref: "1111111111111111", Source: "codex", Model: "synthetic-alias", StartedAt: now.Add(-42 * time.Minute), LastAt: now.Add(-time.Second), GrantEpoch: epoch},
		{Ref: "5555555555555555", Source: "codex", Model: "synthetic-alias", StartedAt: now.Add(-8 * time.Minute), LastAt: now.Add(-time.Second), GrantEpoch: epoch, Running: true},
		{Ref: "6666666666666666", Source: "codex", Model: "synthetic-alias", StartedAt: now.Add(-8 * time.Minute), LastAt: now.Add(-time.Second), GrantEpoch: epoch, Running: true, Activity: &speed.TurnActivity{Phase: "running", RecordAt: now.Add(-time.Minute), ExpiresAt: now.Add(-time.Second)}},
		{Ref: "2222222222222222", Source: "codex", Model: "synthetic-alias", StartedAt: now.Add(-5 * time.Minute), LastAt: now.Add(-2 * time.Second), GrantEpoch: epoch},
		{Ref: "3333333333333333", Source: "codex", Model: "synthetic-alias", LastAt: now.Add(-3 * time.Second), GrantEpoch: epoch},
		{Ref: "4444444444444444", Source: "codex", Model: "synthetic-alias", StartedAt: now.Add(-9 * time.Minute), LastAt: now.Add(-4 * time.Second), GrantEpoch: epoch},
	}, Sessions: []speed.PerfSession{
		{Ref: "1111111111111111", Source: "codex", GrantEpoch: epoch, Days: []speed.SessionDay{{Kinds: &speed.TokenKinds{InputTokens: ptr64(1000), CacheReadTokens: ptr64(2000), CacheWriteTokens: ptr64(0)}, Day: "2026-11-15", Model: "synthetic-alias", ObservedOutputTokens: 30}, {Kinds: &speed.TokenKinds{InputTokens: ptr64(10), CacheReadTokens: ptr64(20), CacheWriteTokens: ptr64(5)}, Day: "2026-11-16", Model: "synthetic-alias", ObservedOutputTokens: 7}}},
		{Ref: "3333333333333333", Source: "codex", GrantEpoch: epoch, Days: []speed.SessionDay{{Kinds: &speed.TokenKinds{InputTokens: ptr64(9223372036854775807), CacheReadTokens: ptr64(0), CacheWriteTokens: ptr64(0)}, Day: "2026-11-16", Model: "synthetic-alias", ObservedOutputTokens: 1}}},
		{Ref: "4444444444444444", Source: "codex", GrantEpoch: epoch, Days: []speed.SessionDay{{Day: "2026-11-16", Model: "synthetic-alias", ObservedOutputTokens: 500}}},
		{Ref: "6666666666666666", Source: "codex", GrantEpoch: epoch, Days: []speed.SessionDay{{Kinds: &speed.TokenKinds{InputTokens: ptr64(1000), CacheReadTokens: ptr64(2000), CacheWriteTokens: ptr64(0)}, Day: "2026-11-16", Model: "synthetic-alias", ObservedOutputTokens: 30}}},
		{Ref: "5555555555555555", Source: "codex", GrantEpoch: epoch, Days: []speed.SessionDay{{Kinds: &speed.TokenKinds{InputTokens: ptr64(1000), CacheReadTokens: ptr64(2000), CacheWriteTokens: ptr64(0)}, Day: "2026-11-16", Model: "synthetic-alias", ObservedOutputTokens: 30}}},
	}}
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0600); err != nil {
		t.Fatal(err)
	}
	view := appserver.View{PublicModels: []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}}}
	admission := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory}}
	got, err := (sharedCockpit{cache: cache}).cockpitDetails(context.Background(), view, admission, nil)
	if err != nil || len(got.Sessions) != 6 {
		t.Fatalf("sessions: %#v, %v", got.Sessions, err)
	}
	byRef := map[string]wire.CockpitSession{}
	for _, s := range got.Sessions {
		byRef[s.SessionRef] = s
	}
	first, second, third, fourth := byRef["1111111111111111"], byRef["2222222222222222"], byRef["3333333333333333"], byRef["4444444444444444"]
	// CKP-STRIP-16 / TOK-50: the total counts input, cache reads, cache writes and output once, over every recorded day
	// (3030 + 42 here); output alone (37) is never shown as the total.
	if first.StartedAt == nil || !first.StartedAt.Equal(now.Add(-42*time.Minute)) || first.ObservedTotalTokens == nil || *first.ObservedTotalTokens != 3072 {
		t.Fatalf("recorded session extent: %#v", first)
	}
	if second.StartedAt == nil || !second.StartedAt.Equal(now.Add(-5*time.Minute)) || second.ObservedTotalTokens != nil {
		t.Fatalf("a session with no recorded turn has a start and no tokens: %#v", second)
	}
	if third.StartedAt != nil || third.ObservedTotalTokens != nil {
		t.Fatalf("a missing start and an overflowing sum are withheld: %#v", third)
	}
	// macrevb-1024-1: the ledger holds completed turns only, so a running session's total would undercount; it is
	// withheld while the turn runs, and the same ledger gives the full total once the session is idle (ref 1111).
	if running := byRef["5555555555555555"]; running.ObservedTotalTokens != nil || running.StartedAt == nil {
		t.Fatalf("a running session shows no total yet: %#v", running)
	}
	// An activity record that expired with no completion event reads idle, but the parser still reports an open turn:
	// the total stays withheld until the turn is recorded (ref 1111 is the completed counterpart).
	if expired := byRef["6666666666666666"]; expired.State != "idle" || expired.ObservedTotalTokens != nil {
		t.Fatalf("an expired activity with an open turn shows no total: %#v", expired)
	}
	if fourth.ObservedTotalTokens != nil {
		t.Fatalf("a recorded day without input and cache sums has no total, and output is not substituted: %#v", fourth)
	}
	encoded, err := json.Marshal(got.Sessions)
	if err != nil || strings.Count(string(encoded), `"startedAt"`) != 5 || strings.Count(string(encoded), `"observedTotalTokens"`) != 1 || strings.Contains(string(encoded), `"observedOutputTokens"`) || strings.Contains(string(encoded), `"startedAt":null`) || strings.Contains(string(encoded), `"observedTotalTokens":null`) {
		t.Fatalf("extent on the wire: %s, %v", encoded, err)
	}
}

func ptr64(v int64) *int64 { return &v }

// G3-134: a model the publication does not list but whose ID is readable carries a prettified display name; a
// listed model and an unreadable one carry none (the strip reads "Unknown model" for the latter).
func TestCockpitDetailsNamesAnUnlistedModel(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Minute)
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: 0}
	cache := t.TempDir()
	live := func(ref, model string) speed.LiveRecord {
		return speed.LiveRecord{Ref: ref, Source: "codex", Model: model, StartedAt: now.Add(-time.Minute), LastAt: now.Add(-time.Second), GrantEpoch: epoch}
	}
	ledger := speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-time.Hour), Rows: []speed.PerfRow{}, Live: []speed.LiveRecord{
		live("1111111111111111", "gpt-6.2-sol"), live("2222222222222222", "synthetic-alias"), live("3333333333333333", "unknown"), live("4444444444444444", "sk-ant-api03-abcdefghijklmnop"),
	}}
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0600); err != nil {
		t.Fatal(err)
	}
	view := appserver.View{PublicModels: []digest.Model{{ID: "public-model", HarnessIDs: map[string][]string{"codex": {"synthetic-alias"}}}}}
	admission := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}, Scopes: []string{consent.ScopeCodexLocalHistory}}
	got, err := (sharedCockpit{cache: cache}).cockpitDetails(context.Background(), view, admission, nil)
	if err != nil || len(got.Sessions) != 4 {
		t.Fatalf("sessions: %#v, %v", got.Sessions, err)
	}
	for _, s := range got.Sessions {
		display := ""
		if s.ModelDisplay != nil {
			display = *s.ModelDisplay
		}
		switch s.SessionRef {
		case "1111111111111111":
			if s.Model != "unknown" || display != "gpt-6.2-sol" {
				t.Errorf("unlisted readable model: %#v", s)
			}
		case "2222222222222222":
			if s.Model != "public-model" || s.ModelDisplay != nil {
				t.Errorf("listed model: %#v", s)
			}
		default:
			if s.Model != "unknown" || s.ModelDisplay != nil {
				t.Errorf("unreadable model carries no display name: %#v", s)
			}
		}
	}
}

func TestCockpitDetailsWithholdsCorruptCachedSessionRate(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	cache := t.TempDir()
	samples := []map[string]any{}
	for i := 0; i < 5; i++ {
		samples = append(samples, map[string]any{"at": now.Add(-time.Second), "out": -10, "genMs": 100, "eligible": true})
	}
	fixture := map[string]any{"schemaVersion": 1, "since": now.Add(-time.Hour), "rows": []any{}, "live": []any{map[string]any{
		"ref": "0123456789abcdef", "source": "codex", "model": "synthetic", "lastAt": now.Add(-time.Second),
		"startedAt": now.Add(-time.Minute), "grantEpoch": speed.GrantEpoch{StoreEpoch: state.StoreEpoch}, "samples": samples, "running": true,
	}}}
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(fixture)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), payload, 0600); err != nil {
		t.Fatal(err)
	}
	stamp := appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation}
	admission := queries.CockpitAdmission{Stamp: stamp, Scopes: []string{consent.ScopeCodexLocalHistory}}
	got, err := (sharedCockpit{cache: cache}).cockpitDetails(context.Background(), appserver.View{}, admission, nil)
	if err != nil || len(got.Sessions) != 1 || got.Sessions[0].State != "running" || got.Sessions[0].Rate != nil {
		t.Fatalf("corrupt rate escaped: %#v, %v", got.Sessions, err)
	}
}

// G3-100: a project whose records hold no readable name reads as a short opaque tag, so the strip never
// calls it "no project"; a session with no project keeps a null label.
func TestUnnamedProjectLabelIsATagNotNull(t *testing.T) {
	if v := unnamedProjectLabel("0123456789abcdef"); v == nil || *v != "Unnamed project" {
		t.Fatalf("label = %v", v)
	}
}
