// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"io"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Agent quota uses the same admitted projection as the app. This is a read-only,
// offline snapshot: no refresh, consent migration, or credential callback.
type agentQuotaSummary struct {
	SchemaVersion int        `json:"schemaVersion"`
	Status        string     `json:"status"`
	Reason        string     `json:"reason,omitempty"`
	EvaluatedAt   *time.Time `json:"evaluatedAt,omitempty"`
	Rows          []rows.Row `json:"rows"`
}

func unavailableAgentQuota() agentQuotaSummary {
	return agentQuotaSummary{SchemaVersion: 1, Status: "unavailable", Reason: "engine_unavailable", Rows: []rows.Row{}}
}

func projectAgentQuota(view appserver.View) agentQuotaSummary {
	summary := agentQuotaSummary{SchemaVersion: 1, Status: "ok", Rows: []rows.Row{}}
	if !view.QuotaReport.EvaluatedAt.IsZero() {
		summary.EvaluatedAt = &view.QuotaReport.EvaluatedAt
	}
	for _, row := range view.Projection.Rows {
		// Keep the engine's grouping, reading state, windows and verdicts. Strip
		// account references, activity, and non-quota data from the agent payload.
		row.Accounts = append([]rows.Account{}, row.Accounts...)
		for i := range row.Accounts {
			account := &row.Accounts[i]
			account.AccountLocator = nil
			account.SubscriptionRef = nil
			account.Activity = nil
			account.Today = nil
		}
		summary.Rows = append(summary.Rows, row)
	}
	return summary
}

func agentQuotaCmd(stdout io.Writer) int {
	ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
	defer cancel()
	defer consent.SetReadOnlyProcess(false)
	var backend *appserver.SharedBackend
	_, closeBackend, err := newAppServerWithSources(ctx, appServerOptions{ReadOnly: true, Offline: true}, appServerSources{
		Built: func(shared *appserver.SharedBackend, _ *appserver.RefreshScheduler) { backend = shared },
	})
	if err != nil || backend == nil {
		return printJSON(stdout, unavailableAgentQuota())
	}
	defer closeBackend()
	view, err := backend.Get(ctx)
	if err != nil {
		return printJSON(stdout, unavailableAgentQuota())
	}
	// Publish under the same generation fence as the app. A changed consent
	// generation must never release a summary from the discarded view.
	result := 0
	err = backend.Publish(ctx, view.Stamp, func() error {
		result = printJSON(stdout, projectAgentQuota(view))
		return nil
	})
	if err != nil {
		return printJSON(stdout, unavailableAgentQuota())
	}
	return result
}
