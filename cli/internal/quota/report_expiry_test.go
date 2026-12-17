// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestReportRowsPreserveExpiredQuota(t *testing.T) {
	for _, route := range []string{"codexbar", "native", "codex-account", "api-balance"} {
		t.Run(route, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_NATIVE", "")
			t.Setenv("MODELPLAN_CODEXBAR", "")
			t.Setenv("MODELPLAN_CODEX_ACCOUNT", "")
			t.Setenv("MODELPLAN_IDENTITY", "")
			p := nativePaths(t)
			var tool, reader, backend string
			switch route {
			case "codexbar":
				tool, reader, backend = "kiro", "codexbar:kiro", BackendCodexBar
				if err := SetCodexBarEnabled(p.CodexBarFile, []string{tool}); err != nil {
					t.Fatal(err)
				}
			case "native":
				tool, reader, backend = "copilot", "native:copilot", BackendNative
				if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: tool, Backend: backend, Enabled: true}); err != nil {
					t.Fatal(err)
				}
			case "codex-account":
				tool, reader, backend = "codex", "native:codex", BackendNative
				p.CodexHome = t.TempDir()
			case "api-balance":
				tool, reader, backend = "deepseek", "native:deepseek", BackendNative
				t.Setenv("DEEPSEEK_API_KEY", "synthetic-key")
				if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: tool, Backend: backend, Enabled: true}); err != nil {
					t.Fatal(err)
				}
			}
			start := time.Now().UTC()
			reset := start.Add(time.Minute)
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, tool, true, reader, backend, start)
			}); err != nil {
				t.Fatal(err)
			}
			used := 25.0
			window := Window{Kind: "weekly", WindowMinutes: 10080, ObservedAt: start, UsedPercent: &used, ResetsAt: &reset}
			write := func(file string, data any) {
				t.Helper()
				raw, err := json.Marshal(data)
				if err != nil {
					t.Fatal(err)
				}
				if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
					t.Fatal(err)
				}
				if err := writeAtomic(file, raw); err != nil {
					t.Fatal(err)
				}
			}
			seed := func(w Window) {
				t.Helper()
				entry := codexbarEntry{Provider: tool, Status: "ok", ObservedAt: start, Windows: []Window{w},
					Admission: captureFor(p, tool, route == "codexbar")}
				switch route {
				case "codexbar":
					if err := saveCodexBar(p.Cache, &codexbarSnap{SchemaVersion: 1, ObservedAt: start, Status: "ok", Providers: []codexbarEntry{entry}}); err != nil {
						t.Fatal(err)
					}
				case "native":
					write(nativePath(p.Cache), nativeSnap{SchemaVersion: 1, Providers: []codexbarEntry{entry}})
				case "api-balance":
					entry.Windows = nil
					entry.SubscriptionRef = assignSubscription(p.Cache, "api-key:deepseek", "synthetic-key", start)
					balance := &Credits{Balance: &used, Unit: "money", Currency: "USD", ObservedAt: start}
					write(nativePath(p.Cache), nativeSnap{SchemaVersion: 1, Providers: []codexbarEntry{entry}, Balances: map[string]*Credits{tool: balance}})
				case "codex-account":
					write(accountPath(p.Cache), accountSnap{SchemaVersion: 1, Status: "ok", ObservedAt: start, Windows: []Window{w},
						Admission: admissionFor(p).State().CaptureStamp(consent.ScopeCodexRuntimeUsage)})
				}
			}
			view := func(report Report, now time.Time) rows.Row {
				t.Helper()
				in := consent.Capture().RowsInput(now)
				in.Catalogue = []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true, ReaderID: reader, Backend: backend}}
				AppendReportRows(&in, report, false)
				for _, row := range rows.Build(in).Rows {
					if row.ID == tool {
						return row
					}
				}
				t.Fatalf("missing %s row", tool)
				return rows.Row{}
			}
			seed(window)
			initial := view(ReadPermitted(p, start), start)
			if len(initial.Accounts) != 1 || len(initial.Accounts[0].QuotaDisplay) == 0 ||
				!initial.Accounts[0].QuotaDisplay[0].Available {
				t.Fatalf("fixture did not project an admitted reading: %+v", initial)
			}
			checkExpiry := func(at time.Time) {
				t.Helper()
				report := ReadPermitted(p, at)
				for _, account := range report.Accounts {
					if len(account.Windows) != 0 || account.Credits != nil {
						t.Fatalf("legacy report exposed an expired reading: %+v", account)
					}
				}
				row := view(report, at)
				if len(row.Accounts) != 1 || !slices.Contains(row.Surfaces, rows.SurfaceDock) {
					t.Fatalf("expired row lost its Dock membership: %+v", row)
				}
				account := row.Accounts[0]
				display := account.QuotaDisplay[0]
				if account.ValueState != rows.ValueStateNone || len(account.Windows) != 0 || account.Credits != nil ||
					display.Available || display.AvailabilityNotice == nil || display.AvailabilityNotice.Heading.EN != "Readings are out of date" {
					t.Fatalf("unexpected expired reading: account=%+v notice=%+v", account, display.AvailabilityNotice)
				}
			}

			if route == "api-balance" {
				checkExpiry(start.Add(QuotaWindowKeep))
				t.Setenv("DEEPSEEK_API_KEY", "different-synthetic-key")
				changed := view(ReadPermitted(p, start.Add(QuotaWindowKeep)), start.Add(QuotaWindowKeep))
				if slices.Contains(changed.Surfaces, rows.SurfaceDock) {
					t.Fatalf("expiry evidence followed an API key change: %+v", changed)
				}
				return
			}
			checkExpiry(reset)
			window.ResetsAt = nil
			seed(window)
			checkExpiry(start.Add(QuotaWindowKeep))

			window.ResetsAt = &reset
			window.ModelIDs = []string{"sonnet"}
			seed(window)
			scoped := view(ReadPermitted(p, reset), reset)
			if slices.Contains(scoped.Surfaces, rows.SurfaceDock) {
				t.Fatalf("scoped expiry kept a plan-wide Dock place: %+v", scoped)
			}
		})
	}
}
