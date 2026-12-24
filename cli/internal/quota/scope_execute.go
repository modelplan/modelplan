// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"errors"
	"os"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
)

type refreshScopeKey struct{}

func zaiAccountScope(scope string) bool {
	return scope == consent.ScopeZaiAccountUsageSavedLogin || scope == consent.ScopeZaiAccountUsageAPIKey
}

// Z.ai has two account scopes but one selected native provider. Scope-specific refreshes
// must use the selected route, not merely the shared provider ID.
func zaiScopeMatches(p Paths, scope string) bool {
	return !zaiAccountScope(scope) || scope == SelectedZaiAccountScope(p)
}

// SelectedZaiAccountScope identifies the planned route. The planner and reader
// still check live consent, availability and the shared attempt budget.
func SelectedZaiAccountScope(p Paths) string {
	if zcodeLoginRoute(p, "zai") {
		return consent.ScopeZaiAccountUsageSavedLogin
	}
	return consent.ScopeZaiAccountUsageAPIKey
}

// ExecuteScopeRefresh narrows existing production collectors, never duplicates
// their request implementation or bypasses their locked admission/budget gates.
func ExecuteScopeRefresh(ctx context.Context, p Paths, scope string, now time.Time) (err error) {
	Diag("scope refresh start %s", scope)
	defer func() { Diag("scope refresh end %s err=%v", scope, err) }()
	definition, known := consent.Definition(scope)
	if !known {
		return errors.New("scope unavailable")
	}
	admission := admissionFor(p)
	if adapter := readerAdapters[definition.Tool]; adapter != nil && definition.Class != consent.Local && !adapterAllowsScopeRefresh(p, definition.Tool, scope, admission.State(), admission.Mode()) {
		return errors.New("reader scope does not match selected adapter")
	}
	if !admission.State().AllowsScope(scope, admission.Mode()) || !consent.CurrentFence(admission.Fence()) {
		return errors.New("reader not permitted")
	}
	if !zaiScopeMatches(p, scope) {
		return errors.New("reader scope does not match selected route")
	}
	if id, pending := PolicyPending(definition.Tool); pending && id == scope {
		return nil
	}
	if definition.Class == consent.Local {
		if definition.Tool == "codex" {
			unlock, err := consent.ReaderLockContext(ctx)
			if err != nil {
				return err
			}
			defer unlock()
			if !consent.CurrentFence(admission.Fence()) {
				return errors.New("reader consent changed")
			}
			_, status := readCodex(p.CodexHome, p.CodexThread)
			if err := ctx.Err(); err != nil {
				return err
			}
			if status.Status != "ok" {
				return errors.New("local history unavailable")
			}
			return nil
		}
		home, _ := os.UserHomeDir()
		_ = localusage.RefreshProductionHistory(ctx, home, p.Cache, definition.Tool, now)
		if definition.Tool == "claude" {
			unlock, err := consent.ReaderLockContext(ctx)
			if err != nil {
				return err
			}
			defer unlock()
			refreshProductionClaudeSessions(ctx, p, now)
		}
		return ctx.Err()
	}
	if scope == consent.ScopeCodexRuntimeUsage {
		home, _ := os.UserHomeDir()
		return refreshCodexAccount(ctx, p, codexDiscover(p.Cache, home), now)
	}
	return RefreshNativeProviders(context.WithValue(ctx, refreshScopeKey{}, scope), p, now, []string{definition.Tool})
}
