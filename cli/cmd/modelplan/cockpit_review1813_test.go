// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// review1813 runs the real cockpitHistory entry at 2026-11-05 12:00 UTC with Codex bound to one subscription and
// Claude Code to another. claudeGrant is the Claude history grant time (zero: implicit first grant).
func review1813(t *testing.T, since, claudeGrant time.Time, live []speed.PerfRow, imp *speed.ImportLedger) (map[string]*wire.CockpitSubscriptionUsage, *wire.CockpitUsage) {
	t.Helper()
	oldLocal, oldNow := time.Local, cockpitHistoryNow
	time.Local, cockpitHistoryNow = time.UTC, func() time.Time { return time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { time.Local, cockpitHistoryNow = oldLocal, oldNow })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		s.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: claudeGrant}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch}
	for i := range live {
		live[i].GrantEpoch = epoch
	}
	cache := t.TempDir()
	refCodex, refClaude := "0123456789abcdef", "fedcba9876543210"
	writeHistoryLedger(t, cache, speed.PerfLedger{SchemaVersion: 1, Since: since, Rows: live, Sessions: boundFixtureSessions(live, map[string]string{"codex": refCodex, "claude-code": refClaude})})
	if imp != nil {
		for i := range imp.Rows {
			imp.Rows[i].GrantEpoch = epoch
		}
		for source, span := range imp.Coverage {
			span.Epoch = epoch
			imp.Coverage[source] = span
		}
		writeImportLedger(t, cache, *imp)
	}
	now := cockpitHistoryNow()
	view := appserver.View{PublicModels: []digest.Model{{ID: "gpt-5.3"}, {ID: "sonnet"}}, QuotaReport: quota.Report{Accounts: []quota.Account{
		{Source: "codex", Subscription: &quota.Binding{Ref: refCodex, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}},
		{Source: "claude-code", Subscription: &quota.Binding{Ref: refClaude, Status: "verified", ObservedAt: now.Add(-30 * time.Minute)}},
	}}}
	adm := queries.CockpitAdmission{Stamp: appserver.Stamp{Epoch: state.StoreEpoch, Generation: state.Generation},
		Scopes: []string{consent.ScopeCodexLocalHistory, consent.ScopeClaudeLocalHistory}}
	data, err := (sharedCockpit{cache: cache}).cockpitHistory(context.Background(), view, adm, map[string][]wire.CockpitAccount{refCodex: {}, refClaude: {}})
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]*wire.CockpitSubscriptionUsage{}
	for _, sub := range data.Subscriptions {
		switch sub.SubscriptionRef {
		case refCodex:
			out["codex"] = sub.Usage
		case refClaude:
			out["claude-code"] = sub.Usage
		}
	}
	return out, data.Usage
}

func review1813Row(back int, source, model string, out int64) speed.PerfRow {
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	return speed.PerfRow{Day: now.AddDate(0, 0, -back).Format("2006-01-02"), Source: source, Model: model,
		ObservedRequests: 1, ObservedOutputTokens: out, EligibleRequests: 1, EligibleOutputTokens: out, GenMs: 1000}
}

// macrevb-1813-1. Invariant: imported coverage counts only when it reaches the source's live start without a gap.
// The importer stops at the live ledger's Since (import.go), so a Claude import ending 21 days ago and a Claude grant
// today leave three weeks unseen; one older imported row must not make the 30 days measured.
func TestReview1813ImportGap(t *testing.T) {
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	imp := &speed.ImportLedger{SchemaVersion: 1,
		Coverage: map[string]speed.Span{"claude-code": {AccountingVersion: 1, From: time.Date(2026, 9, 30, 0, 0, 0, 0, time.UTC), Through: now.AddDate(0, 0, -21), Complete: true}},
		Rows: []speed.PerfRow{func() speed.PerfRow {
			r := review1813Row(33, "claude-code", "sonnet", 400)
			r.Origin = speed.OriginImport
			return r
		}()}}
	u, _ := review1813(t, now.AddDate(0, 0, -21), now.Add(-2*time.Hour),
		[]speed.PerfRow{review1813Row(10, "codex", "gpt-5.3", 700), review1813Row(0, "claude-code", "sonnet", 50)}, imp)
	if r := u["claude-code"].Recent30d; r.State != "not-reported" {
		t.Fatalf("claude 30d across an import-to-live gap = %+v, want not-reported", r)
	}
	if r := u["claude-code"].Recent7d; r.State != "not-reported" {
		t.Fatalf("claude 7d before its grant = %+v, want not-reported", r)
	}
}

// Control for the gap rule: an import that reaches the live start covers the days before it.
func TestReview1813ContiguousImportCovers(t *testing.T) {
	since := time.Date(2026, 10, 20, 0, 0, 0, 0, time.UTC)
	imp := &speed.ImportLedger{SchemaVersion: 1,
		Coverage: map[string]speed.Span{"codex": {AccountingVersion: 1, Archived: true, From: time.Date(2026, 9, 30, 0, 0, 0, 0, time.UTC), Through: since, Complete: true}},
		Rows: []speed.PerfRow{func() speed.PerfRow {
			r := review1813Row(25, "codex", "gpt-5.3", 400)
			r.Origin = speed.OriginImport
			return r
		}()}}
	u, history := review1813(t, since, time.Time{}, []speed.PerfRow{review1813Row(10, "codex", "gpt-5.3", 700)}, imp)
	if r := u["codex"].Recent30d; r.State != "measured" || r.Tokens != 700 {
		t.Fatalf("codex 30d with a contiguous import = %+v, want measured 700 from bound live sessions", r)
	}
	if history.Recent30d.Bindings == nil {
		t.Fatal("missing imported attribution")
	}
	var unbound int64
	for _, b := range *history.Recent30d.Bindings {
		if b.Source == "codex" && b.SubscriptionRef == nil && b.Reason == "imported_without_session" {
			unbound += b.Tokens.Output
		}
	}
	if unbound != 400 || u["codex"].Recent30d.Tokens+unbound != 1100 {
		t.Fatalf("contiguous import lost traffic: unbound=%d, bound=%d", unbound, u["codex"].Recent30d.Tokens)
	}
}

// macrevb-1813-2. Invariant: a live ledger that first started inside a day leaves that day partial; only a
// local-midnight start covers it.
func TestReview1813PartialLiveStart(t *testing.T) {
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	u, _ := review1813(t, now.Add(-2*time.Hour), time.Time{}, []speed.PerfRow{review1813Row(0, "codex", "gpt-5.3", 700)}, nil)
	if r := u["codex"].Today; r.State != "not-reported" {
		t.Fatalf("today from a 10:00 ledger start = %+v, want not-reported", r)
	}
	midnight, _ := review1813(t, time.Date(2026, 11, 5, 0, 0, 0, 0, time.UTC), time.Time{}, []speed.PerfRow{review1813Row(0, "codex", "gpt-5.3", 700)}, nil)
	if r := midnight["codex"].Today; r.State != "measured" || r.Tokens != 700 {
		t.Fatalf("today from a midnight ledger start = %+v, want measured 700", r)
	}
}

func writeImportLedger(t *testing.T, cache string, led speed.ImportLedger) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(speed.ImportPath(cache)), 0o700); err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(led)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.ImportPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

// macrevb-1813-1, round 2 (ruling 1813-r2). Invariant: an import bridges to a source's live start only when that
// start is at local midnight. ImportedRows drops the imported boundary day once the source has a live row on it, so
// an import ending at a 10:00 live start would leave that morning uncounted: the boundary day and every range
// crossing it stay not-reported.
func TestReview1813ImportBridgeDropsPartialBoundaryDay(t *testing.T) {
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	start := now.Add(-2 * time.Hour) // live ledger first started 10:00 today
	imp := &speed.ImportLedger{SchemaVersion: 1,
		Coverage: map[string]speed.Span{"codex": {AccountingVersion: 1, Archived: true, From: time.Date(2026, 9, 30, 0, 0, 0, 0, time.UTC), Through: start, Complete: true}},
		Rows: []speed.PerfRow{func() speed.PerfRow {
			r := review1813Row(0, "codex", "gpt-5.3", 400)
			r.Origin = speed.OriginImport
			return r
		}(),
			func() speed.PerfRow {
				r := review1813Row(12, "codex", "gpt-5.3", 300)
				r.Origin = speed.OriginImport
				return r
			}()}}
	u, _ := review1813(t, start, time.Time{}, []speed.PerfRow{review1813Row(0, "codex", "gpt-5.3", 700)}, imp)
	for name, r := range map[string]wire.CockpitRangeUsage{"today": u["codex"].Today, "7d": u["codex"].Recent7d, "30d": u["codex"].Recent30d} {
		if r.State != "not-reported" {
			t.Errorf("codex %s across a 10:00 import-to-live boundary = %+v, want not-reported", name, r)
		}
	}
}
