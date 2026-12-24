// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/modelid"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type doctorUsageRow struct {
	Provider    string   `json:"provider"`
	Sessions    int      `json:"sessions_30d"`
	Models      int      `json:"model_ids"`
	Unpublished int      `json:"unpublished_ids"`
	Result      string   `json:"result"`
	IDs         []string `json:"ids,omitempty"`
}

func usageRow(provider string, sessions int, models []string, result string, index *modelid.Index, show bool) doctorUsageRow {
	row := doctorUsageRow{Provider: toolid.Canonical(provider), Sessions: sessions, Result: result}
	seen := map[string]bool{}
	for _, id := range models {
		if seen[id] || id == "" {
			continue
		}
		seen[id] = true
		row.Models++
		if _, ok := index.Resolve(provider, id); !ok {
			row.Unpublished++
			// Even explicit disclosure must never reveal paths, credentials or account names.
			if show && printableModelID.MatchString(id) && !strings.ContainsAny(id, "/\\@: ") && !keyLikeModelID.MatchString(id) {
				row.IDs = append(row.IDs, id)
			}
		}
	}
	sort.Strings(row.IDs)
	if row.Result == "" {
		switch {
		case sessions == 0:
			row.Result = "SKIP"
		case index == nil:
			row.Result = "FAIL"
		case row.Unpublished > 0:
			row.Result = "WARN"
		default:
			row.Result = "PASS"
		}
	}
	return row
}

func doctorUsage(stdout, stderr io.Writer, c common, show bool) int {
	st, err := store.Locate()
	if err != nil {
		fmt.Fprintln(stderr, "doctor usage: cache_unavailable")
		return exitErr
	}
	d, _, _ := publication.LoadShared(st)
	var index *modelid.Index
	if d != nil {
		index = modelid.New(d.Models)
	}
	home, _ := os.UserHomeDir()
	now := time.Now()
	ctx := context.Background()
	rows := consent.BuildStable(func(a consent.Admission) []doctorUsageRow {
		var rows []doctorUsageRow
		for _, tool := range localusage.HistoryProviders() {
			n, ids, result := localusage.CheckUsage(ctx, home, st.Dir, tool, now, a)
			rows = append(rows, usageRow(tool, n, ids, result, index, show))
		}
		for _, source := range toolid.LedgerSources() {
			n, ids, result := speed.CheckUsage(ctx, source, home, quota.CodexHome(), now, a)
			rows = append(rows, usageRow(source, n, ids, result, index, show))
		}
		return rows
	}, func(a consent.Admission) []doctorUsageRow {
		var rows []doctorUsageRow
		for _, tool := range append(localusage.HistoryProviders(), toolid.LedgerSources()...) {
			rows = append(rows, usageRow(tool, 0, nil, "SKIP", index, show))
		}
		return rows
	})
	sort.Slice(rows, func(i, j int) bool { return rows[i].Provider < rows[j].Provider })
	return printUsageRows(stdout, rows, c.json, show)
}

func printUsageRows(stdout io.Writer, rows []doctorUsageRow, jsonOutput, show bool) int {
	if jsonOutput {
		if code := printJSON(stdout, rows); code != 0 {
			return code
		}
	} else {
		w := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
		header := "provider\tsessions_30d\tmodel_ids\tunpublished_ids\tresult"
		if show {
			header += "\tids"
		}
		fmt.Fprintln(w, header)
		for _, row := range rows {
			fmt.Fprintf(w, "%s\t%d\t%d\t%d\t%s", row.Provider, row.Sessions, row.Models, row.Unpublished, row.Result)
			if show {
				fmt.Fprintf(w, "\t%s", strings.Join(row.IDs, ", "))
			}
			fmt.Fprintln(w)
		}
		if err := w.Flush(); err != nil {
			return exitErr
		}
	}
	for _, row := range rows {
		if row.Result == "FAIL" {
			return exitErr
		}
	}
	return 0
}
