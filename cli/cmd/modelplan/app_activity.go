// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"os"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// This observer lives in the existing app-server, not in the UI or an extra child. It runs every
// two seconds, so it opens session logs and ModelPlan's own cache, never a credential file, and
// for ZCode its CLI config.json, of which only the main model's endpoint is decoded
// (quota.ZCodeStorefront).
func appActivity(cache string) func(context.Context, consent.Admission, logindex.Ticket, time.Time) []rows.ActivityInput {
	return appActivityClock(cache, time.Now, nil)
}

// appActivityClock takes the monotonic clock that paces discovery, so the idle-work gates can
// step the production observer through its discovery interval without waiting.
// The inventory is the app-server's shared history inventory; nil keeps a private one.
func appActivityClock(cache string, elapsed func() time.Time, inventory *logindex.Inventory) func(context.Context, consent.Admission, logindex.Ticket, time.Time) []rows.ActivityInput {
	observer := speed.NewActivityObserver()
	if inventory == nil {
		inventory = &logindex.Inventory{}
	}
	logsIndex := speed.ActivityLogIndex{Inventory: inventory}
	// ticket is the withdrawal ticket the caller took before it captured a (macrev2-1261-2).
	return func(ctx context.Context, a consent.Admission, ticket logindex.Ticket, now time.Time) []rows.ActivityInput {
		if speed.Off() {
			observer.Observe(ctx, nil, nil, now)
			return nil
		}
		home, _ := os.UserHomeDir()
		state := a.State()
		allowed := func(scope, tool string) bool {
			return state.AllowsScope(scope, a.Mode()) && !a.CleanupPending(scope) && !a.CleanupPending(tool)
		}
		claude, codex, zcode, zcodeRef := "", "", "", ""
		if allowed(consent.ScopeClaudeLocalHistory, "claude") {
			claude = os.Getenv("CLAUDE_CONFIG_DIR")
			if claude == "" {
				claude = filepath.Join(home, ".claude")
			}
		}
		if allowed(consent.ScopeCodexLocalHistory, "codex") {
			codex = quota.CodexHome()
		}
		// ZCode's ledger has no account (b11-owner-4; Pulse@fd98328 AgentActivity.swift:888-920).
		// Its log is opened only after ZCode's local-history consent, a verified reading of the
		// account the selected ZCode route (provider-file key or QR-code sign-in) names now, and a
		// Z.ai or BigModel endpoint for ZCode's main model; every ZCode turn binds to that account.
		// Only a turn that started at or after zcodeSince is that account's (ZC-1 account switch,
		// ZC-5 endpoint switch); an earlier one binds to nothing, not even through the ledger.
		var zcodeSince time.Time
		zcode, zcodeRef, zcodeSince = quota.ZCodeActivity(cache, a, now)
		logs := logsIndex.LogsWith(claude, codex, zcode, a.Fence(), now, elapsed(), ticket)
		bindings := []speed.ActivityBinding{}
		if len(logs) > 0 {
			bindings = speed.ExistingActivityBindings(cache, a)
		}
		// a was captured before this sample: every log open asks the consent store as it is now.
		values := observer.ObserveAdmitted(ctx, func() bool { return consent.CurrentFence(a.Fence()) }, logs, bindings, now)
		out := []rows.ActivityInput{}
		for _, v := range values {
			if v.Source == "zcode" && (v.StartedAt.IsZero() || v.StartedAt.Before(zcodeSince)) {
				// ZC-5: a turn whose start is unknown or before the current sign-in or endpoint cutoff may be another
				// account's or another provider's; a per-session ledger reference does not carry it.
				v.SubscriptionRef = ""
			} else if v.Source == "zcode" && !v.RecordAt.Before(state.Scopes[consent.ScopeZaiLocalHistory].At) {
				v.SubscriptionRef = zcodeRef
			}
			if v.SubscriptionRef == "" {
				continue
			}
			tool := v.Source
			switch tool {
			case "claude-code":
				tool = "claude"
			case "zcode":
				tool = "zai"
			}
			out = append(out, rows.ActivityInput{ToolID: tool, SubscriptionRef: v.SubscriptionRef, SessionRef: v.SessionRef, BindingVerified: true, Phase: rows.ActivityPhase(v.Phase), RecordAt: v.RecordAt, ExpiresAt: v.ExpiresAt})
		}
		return out
	}
}
