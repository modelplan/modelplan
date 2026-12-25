// SPDX-License-Identifier: MIT

package quota

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// katAccount is the account the app-server would publish for the tool at this instant, and its row.
func katAccount(t *testing.T, p Paths, tool string, at time.Time) (rows.Row, *rows.Account) {
	t.Helper()
	in := rows.Input{Now: at, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: tool, Generation: 1, State: rows.ConsentAllowed}}}
	report := ReadPermitted(p, at)
	AppendManagedRows(&in, p)
	AppendReportRows(&in, report, false)
	projection := rows.Build(in)
	if err := rows.Validate(in, projection); err != nil {
		t.Fatal(err)
	}
	for _, row := range projection.Rows {
		if row.ID != tool {
			continue
		}
		if len(row.Accounts) > 1 {
			t.Fatalf("%s: %d accounts, want at most one", tool, len(row.Accounts))
		}
		if len(row.Accounts) == 1 {
			return row, &row.Accounts[0]
		}
		return row, nil
	}
	t.Fatalf("no row for %s", tool)
	return rows.Row{}, nil
}

// katSetup arranges one reader and names the paths its cache is read back from.
type katSetup func(*testing.T) (lcDriver, func() Paths)

// katEngine: a reader of the engine's own, on a fresh cache.
func katEngine(setup func(*testing.T) lcDriver) katSetup {
	return func(t *testing.T) (lcDriver, func() Paths) {
		d, cache := setup(t), t.TempDir()
		return d, func() Paths { return lcPaths(cache) }
	}
}

// katCodexHang: a Codex app-server that stops answering, so the read runs into its deadline.
func katCodexHang(t *testing.T) lcDriver {
	if runtime.GOOS == "windows" {
		t.Skip("the fixture runtime is a shell script")
	}
	d := lcCodex(t)
	good, _ := fakeCodex(t, acctResponse)
	hang := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(hang, []byte("#!/bin/sh\nexec sleep 20\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	bin, limit := good, 20*time.Second
	d.refresh = func(p Paths, at time.Time) error {
		ctx, cancel := context.WithTimeout(context.Background(), limit)
		defer cancel()
		return RefreshCodexAccount(ctx, p.Cache, bin, at)
	}
	d.fault = func(lcFault) { bin, limit = hang, 500*time.Millisecond }
	return d
}

// katCodexBar: the CodexBar bridge; error code 4 is its helper's timeout.
func katCodexBar(t *testing.T) (lcDriver, func() Paths) {
	if runtime.GOOS == "windows" {
		t.Skip("the fixture helper is a shell script")
	}
	isolateHome(t)
	for _, name := range []string{"MODELPLAN_CODEXBAR", "MODELPLAN_READERS", "MODELPLAN_IDENTITY"} {
		t.Setenv(name, "")
	}
	t.Setenv("MODELPLAN_HISTORY", "off")
	p := cbPaths(t, "cursor")
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "cursor", true, "codexbar:cursor", BackendCodexBar, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	bin, failing := filepath.Join(dir, "helper"), filepath.Join(dir, "failing")
	script := "#!/bin/sh\n" + fakeConfigMetadata(t) + `
if [ -f "` + failing + `" ]; then printf '[{"provider":"%s","error":{"code":4}}]\n' "$2"; exit 4; fi
printf '[{"provider":"%s","source":"api","usage":{"primary":{"usedPercent":25,"windowMinutes":300},"identity":{"accountID":"original-account"}}}]\n' "$2"
`
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	d := lcDriver{at: time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour),
		refresh: func(p Paths, at time.Time) error { return RefreshCodexBar(context.Background(), p, bin, at) },
		fault: func(lcFault) {
			if err := os.WriteFile(failing, nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}}
	return d, func() Paths { return p }
}

// #2592: a verified reading the engine kept for the same subscription through a timed-out read is old, not failed, for
// every vendor and route that can reach that state. Without a subscription reference it cannot be told whose reading it
// is: it is old as well (D943, there is nothing for the user to do), but never counted as usable.
func TestKeptReadingAfterATimeoutByReader(t *testing.T) {
	for _, c := range []struct {
		name, tool string
		setup      katSetup
		fault      lcFault
		route      rows.Route
		verified   bool
	}{
		{"Claude Code saved login", "claude", katEngine(lcManaged("claude")), lcTimeout, rows.RouteSavedLoginAPI, true},
		{"Cursor saved login", "cursor", katEngine(lcManaged("cursor")), lcTimeout, rows.RouteSavedLoginAPI, true},
		{"Gemini saved login", "gemini", katEngine(lcManaged("gemini")), lcTimeout, rows.RouteSavedLoginAPI, true},
		{"Grok saved login", "grok", katEngine(lcManaged("grok")), lcTimeout, rows.RouteSavedLoginAPI, true},
		{"Kimi saved login", "kimi", katEngine(lcManaged("kimi")), lcTimeout, rows.RouteSavedLoginAPI, true},
		{"MiniMax key", "minimax", katEngine(lcLegacyHTTP("minimax")), lcTimeout, rows.RouteAPIKeyAPI, true},
		{"OpenCode Go key", "opencodego", katEngine(lcLegacyHTTP("opencodego")), lcTimeout, rows.RouteAPIKeyAPI, true},
		{"DeepSeek key wallet", "deepseek", katEngine(lcLegacyHTTP("deepseek")), lcTimeout, rows.RouteAPIKeyAPI, true},
		{"Codex account", "codex", katEngine(katCodexHang), lcTimeout, rows.RouteRuntimeRPC, true},
		{"CodexBar bridge", "cursor", katCodexBar, lcTimeout, rows.RouteUnknown, true},
		// These runtimes name no subscription. Their fixtures fail in their own way, not by timing out.
		{"Antigravity", "antigravity", katEngine(lcAntigravityFlags("")), lcHTTP5xx, rows.RouteRuntimeRPC, false},
		{"Kiro", "kiro", katEngine(lcKiro), lcRPCError, rows.RouteRuntimeRPC, false},
		{"Copilot", "copilot", katEngine(lcCopilot), lcRPCError, rows.RouteRuntimeRPC, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			d, paths := c.setup(t)
			t.Cleanup(lcRestart)
			lcElapse()
			if err := d.refresh(paths(), d.at); err != nil {
				t.Fatal(err)
			}
			_, good := katAccount(t, paths(), c.tool, d.at.Add(time.Minute))
			if good == nil || good.Route != c.route || good.ValueState != rows.ValueStateCurrent || (good.SubscriptionRef != nil) != c.verified {
				t.Fatalf("good read: %+v", good)
			}
			lcElapse()
			d.fault(c.fault)
			// Codex returns the read's error; what it keeps is checked below.
			_ = d.refresh(paths(), d.at.Add(30*time.Minute))
			row, kept := katAccount(t, paths(), c.tool, d.at.Add(31*time.Minute))
			if kept == nil || kept.ValueState != rows.ValueStateRetained || kept.LastFailure == nil || len(kept.QuotaDisplay) == 0 {
				t.Fatalf("after the failed read: %+v", kept)
			}
			display := kept.QuotaDisplay[0]
			if !c.verified {
				if kept.SubscriptionRef != nil || display.State != rows.QuotaStateStale || display.ReadingUsable {
					t.Fatalf("a reading with no subscription reference: ref %v, display %s", kept.SubscriptionRef, display.State)
				}
				return
			}
			if kept.LastFailure.Code != rows.CodeTimeout || kept.SubscriptionRef == nil || *kept.SubscriptionRef != *good.SubscriptionRef {
				t.Fatalf("kept reading: failure %s, ref %v", kept.LastFailure.Code, kept.SubscriptionRef)
			}
			if row.State != rows.StateStale || display.State != rows.QuotaStateStale || !display.ReadingUsable || len(display.Windows) != len(good.Windows) {
				t.Fatalf("row %s, display %+v", row.State, display)
			}
			for _, w := range display.Windows {
				if w.State != rows.QuotaStateStale {
					t.Fatalf("window %s reads %s, want stale", w.ID, w.State)
				}
			}
		})
	}
}

// Another key is another subscription: its timed-out read shows nothing of the first one's reading.
func TestTimeoutAfterAKeyChangeKeepsNothingOfTheOtherSubscription(t *testing.T) {
	for _, c := range []struct{ tool, env string }{
		{"minimax", "MINIMAX_CODING_API_KEY"}, {"opencodego", "OPENCODE_API_KEY"}, {"deepseek", "DEEPSEEK_API_KEY"},
	} {
		t.Run(c.tool, func(t *testing.T) {
			d := lcLegacyHTTP(c.tool)(t)
			cache := t.TempDir()
			t.Cleanup(lcRestart)
			if err := d.refresh(lcPaths(cache), d.at); err != nil {
				t.Fatal(err)
			}
			if _, good := katAccount(t, lcPaths(cache), c.tool, d.at.Add(time.Minute)); good == nil || good.ValueState != rows.ValueStateCurrent {
				t.Fatalf("good read: %+v", good)
			}
			lcElapse()
			t.Setenv(c.env, "another-synthetic-key")
			d.fault(lcTimeout)
			if err := d.refresh(lcPaths(cache), d.at.Add(30*time.Minute)); err != nil {
				t.Fatal(err)
			}
			row, a := katAccount(t, lcPaths(cache), c.tool, d.at.Add(31*time.Minute))
			if row.State != rows.StateFailed || a != nil && (len(a.Windows) != 0 || a.Credits != nil) {
				t.Fatalf("row %s still shows the other key's reading: %+v", row.State, a)
			}
		})
	}
}
