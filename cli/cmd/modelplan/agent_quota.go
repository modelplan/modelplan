// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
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
	var line bytes.Buffer
	if code := printJSON(&line, projectAgentQuota(view)); code != 0 {
		return code
	}
	started, err := backend.WritePrivateLine(ctx, view.Stamp, stdout, line.Bytes())
	if err == nil {
		return 0
	}
	if !started {
		return printJSON(stdout, unavailableAgentQuota())
	}
	// A fallback would complete the partial response with its newline.
	return exitErr
}
