package quota

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Fixture shaped like Token Monitor@9c63e554 tests/shared/antigravityLimits.test.js and Pulse@7e248229
// Docs/providers/antigravity.md (groups Gemini Models / Claude and GPT models, buckets 5h + weekly).
const agyUsageOK = `{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[
 {"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.75,"reset_time":"2099-01-01T00:00:00Z"},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.5}]},
 {"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","window":"weekly","remaining_fraction":0.25}]}]}},"response":"x","usage":{}}`

func TestAgyAccountUsesMainPool(t *testing.T) {
	for _, tc := range []struct {
		fraction string
		want     float64
	}{{"0.25", 25}, {"0", 0}} {
		t.Run(tc.fraction, func(t *testing.T) {
			body := strings.Replace(agyUsageOK, "0.25", tc.fraction, 1)
			entry, _ := parseAntigravityAgy([]byte(body), now)
			account := Account{Source: "native:antigravity", Via: "native", ObservedAt: now, Windows: entry.Windows}
			Evaluate(&account, now)
			in := rows.Input{
				Now: now, ConsentGeneration: 1,
				Catalogue: []rows.CatalogueEntry{{ToolID: "antigravity", Detected: true, ReaderExists: true}},
				Consents:  []rows.ConsentRecord{{ToolID: "antigravity", Generation: 1, State: rows.ConsentAllowed}},
			}
			AppendReportRows(&in, Report{Accounts: []Account{account}}, false)
			out := rows.Build(in)
			if err := rows.Validate(in, out); err != nil {
				t.Fatal(err)
			}
			for _, row := range out.Rows {
				if row.ID != "antigravity" {
					continue
				}
				a := row.Accounts[0]
				d := a.QuotaDisplay[0]
				left := map[string]float64{}
				var secondary string
				for _, w := range a.Windows {
					if w.RemainingPercent == nil {
						t.Fatalf("missing reading for %s", w.ID)
					}
					left[w.ID] = *w.RemainingPercent
					if w.LimitKey == "claude_gpt" {
						secondary = w.ID
						if rows.PlanWide(w) || w.Label.EN != "C/GPT" || left[w.ID] != tc.want {
							t.Errorf("secondary window: %s, plan-wide=%v, left=%g", w.ID, rows.PlanWide(w), left[w.ID])
						}
					}
				}
				if !d.Available || d.State != rows.QuotaStateNormal || left[d.LimitingWindowID] != 50 {
					t.Errorf("automatic reading: %g%%, available=%v, state=%s", left[d.LimitingWindowID], d.Available, d.State)
				}
				if left[d.Cells[0].WindowID] != 75 || left[d.Cells[1].WindowID] != 50 {
					t.Errorf("cells: %+v, readings: %v", d.Cells, left)
				}
				if secondary == "" || len(left) != 3 || len(d.Windows) != 3 {
					t.Fatalf("readings: %v, shown: %+v", left, d.Windows)
				}
				return
			}
			t.Fatal("missing account row")
		})
	}
}

// fakeAgy writes an executable agy that logs every argv and the guard environment to log, prints
// version for --version, and runs usageBody for anything else.
func fakeAgy(t *testing.T, version, usageBody string) (bin, log string) {
	t.Helper()
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "agy"), filepath.Join(dir, "calls.log")
	script := "#!/bin/sh\n" +
		"echo \"ARGS $* | AU=$AGY_CLI_DISABLE_AUTO_UPDATE | BROWSER=$BROWSER | PATH1=${PATH%%:*} | CWD=$(pwd)\" >> '" + log + "'\n" +
		"if [ \"$1\" = --version ]; then echo '" + version + "'; exit 0; fi\n" + usageBody + "\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	old, oldOffline := antigravityAgyLookup, antigravityOffline
	antigravityAgyLookup = func() string { return bin }
	antigravityOffline = func() bool { return false }
	t.Cleanup(func() {
		antigravityAgyLookup, antigravityOffline = old, oldOffline
		antigravityAgyMu.Lock()
		antigravityAgyVersions = map[antigravityAgyIdentity][3]int{}
		antigravityAgyBlocked = map[antigravityAgyIdentity]bool{}
		antigravityAgyMu.Unlock()
	})
	return bin, log
}

func agyCalls(t *testing.T, log string) []string {
	b, err := os.ReadFile(log)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(b)), "\n")
}

func catUsage(body string) string { return "cat <<'EOF'\n" + body + "\nEOF" }

// Pulse@e66568f AntigravityCLIUsage.swift (minimum 1.1.11) and Token Monitor@282dbc6c cliQuota.js: before 1.1.11 a slash
// command in print mode is sent to the model, so such a binary is only asked for its version.
func TestAgyBelow1111IsNeverAskedForUsage(t *testing.T) {
	for _, v := range []string{"1.1.10", "1.0.9", "0.9.9", "1.5.22-beta", "agy 1.5.22", ""} {
		_, log := fakeAgy(t, v, catUsage(agyUsageOK))
		got := fetchAntigravityAgy(context.Background(), now)
		calls := agyCalls(t, log)
		if got.Status == "ok" || len(calls) != 1 || !strings.HasPrefix(calls[0], "ARGS --version |") {
			t.Fatalf("version %q: %+v calls=%q", v, got, calls)
		}
	}
}

// 1.1.11 to 1.5.21 have no `usage` command: the print-mode /usage answer is read with the log pointed at the null device
// (Token Monitor cliQuota.js usageArgs; Pulse --log-file /dev/null). A reply that shows a turn is still refused.
func TestAgyLegacyPrintModeBetween1111And1522(t *testing.T) {
	for _, v := range []string{"1.1.11", "1.4.0", "1.5.21"} {
		_, log := fakeAgy(t, v, catUsage(agyUsageOK))
		got := fetchAntigravityAgy(context.Background(), now)
		calls := agyCalls(t, log)
		want := "ARGS -p /usage --output-format json --log-file " + os.DevNull + " |"
		if got.Status != "ok" || got.Source != "cli" || len(calls) != 2 || !strings.HasPrefix(calls[1], want) {
			t.Fatalf("version %q: %+v calls=%q", v, got, calls)
		}
	}
}

func TestAgyIsNotLaunchedOffline(t *testing.T) {
	_, log := fakeAgy(t, "1.5.22", catUsage(agyUsageOK))
	antigravityOffline = func() bool { return true }
	got := fetchAntigravityAgy(context.Background(), now)
	if got.Status == "ok" || got.ErrorCode != "network" || len(agyCalls(t, log)) != 0 {
		t.Fatalf("%+v calls=%q", got, agyCalls(t, log))
	}
}

func TestAgyUsageDeadlineIsThirtySeconds(t *testing.T) {
	if antigravityAgyUsageTimeout != 30*time.Second {
		t.Fatal(antigravityAgyUsageTimeout)
	}
}

func TestAgyLookupFindsTheGeminiBinCopy(t *testing.T) {
	isolateHome(t)
	t.Setenv("PATH", "/usr/bin:/bin")
	home, _ := os.UserHomeDir()
	bin := filepath.Join(home, ".gemini", "bin", "agy")
	if err := os.MkdirAll(filepath.Dir(bin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := antigravityAgyDefaultLookup(); got != bin {
		t.Fatalf("%q want %q", got, bin)
	}
}

func TestAgyUsageArgvAndGuards(t *testing.T) {
	_, log := fakeAgy(t, "1.5.22", catUsage(agyUsageOK))
	got := fetchAntigravityAgy(context.Background(), now)
	if got.Status != "ok" || got.Source != "cli" || got.Plan != "" || len(got.Windows) != 3 {
		t.Fatalf("%+v", got)
	}
	calls := agyCalls(t, log)
	if len(calls) != 2 || !strings.HasPrefix(calls[1], "ARGS usage --json |") {
		t.Fatalf("argv must be exactly usage --json: %q", calls)
	}
	for _, c := range calls {
		f := map[string]string{}
		for _, part := range strings.Split(c, " | ")[1:] {
			k, v, _ := strings.Cut(part, "=")
			f[k] = v
		}
		if f["AU"] != "true" {
			t.Fatalf("self-update not disabled: %q", c)
		}
		if f["BROWSER"] != filepath.Join(f["PATH1"], "open") || f["CWD"] == "" || !strings.HasPrefix(f["PATH1"], f["CWD"][:len(f["CWD"])]) {
			t.Fatalf("browser guard / private cwd: %q", c)
		}
		// the stub opener opens nothing, and the private folder is gone after the run
		if _, err := os.Stat(f["PATH1"]); !os.IsNotExist(err) {
			t.Fatalf("private folder left behind: %s", f["PATH1"])
		}
	}
	// The version is cached for this executable: the next manual check runs only the usage command.
	fetchAntigravityAgy(context.Background(), now)
	if calls := agyCalls(t, log); len(calls) != 3 || !strings.HasPrefix(calls[2], "ARGS usage") {
		t.Fatalf("version not cached: %q", calls)
	}
}

func TestAgyStubOpenerOpensNothing(t *testing.T) {
	// A signed-out agy runs \`open <url>\` from PATH: the stub must win and fail.
	_, log := fakeAgy(t, "1.5.22", "open https://accounts.google.com/x && echo OPENED >> '"+"$0.opened"+"'; exit 1")
	got := fetchAntigravityAgy(context.Background(), now)
	if got.Status == "ok" || got.ErrorCode != "rpc_error" {
		t.Fatalf("%+v", got)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(log), "agy.opened")); !os.IsNotExist(err) {
		t.Fatal("a real opener ran")
	}
}

func TestAgyFailureClassification(t *testing.T) {
	for _, tc := range []struct{ name, body, code string }{
		{"logout", "echo 'YOU are not logged into Antigravity'; exit 1", "not_signed_in"},
		{"keyring", "printf 'KeyringAuth : timed\\nout' >&2; exit 1", "not_signed_in"},
		{"grant", "echo invalid_grant >&2; exit 1", "not_signed_in"},
		{"revoked", "echo 'Token has been expired or revoked' >&2; exit 1", "not_signed_in"},
		{"sign in", "echo 'Please sign in' >&2; exit 1", "not_signed_in"},
		{"refresh", "echo 'You are currently not signed in' >&2; exit 1", "rpc_error"},
		{"network", "echo 'connection refused' >&2; exit 1", "rpc_error"},
		{"success", "echo 'Select login method:' >&2; " + catUsage(agyUsageOK), ""},
		{"beyond limit", "head -c 300000 /dev/zero >&2; echo invalid_grant >&2; exit 1", "rpc_error"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fakeAgy(t, "1.5.22", tc.body)
			got := fetchAntigravityAgy(context.Background(), now)
			if got.ErrorCode != tc.code || (got.Status == "ok") != (tc.code == "") {
				t.Fatalf("got %s/%s, want code %q", got.Status, got.ErrorCode, tc.code)
			}
		})
	}
}

func TestAgySignedOutReachesRow(t *testing.T) {
	isolateHome(t)
	oldCmd := antigravityCommand
	t.Cleanup(func() { antigravityCommand = oldCmd })
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }
	_, log := fakeAgy(t, "1.5.22", "echo 'private-detail: Select login method:' >&2; exit 1")
	ctx := WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true})
	cache := t.TempDir()
	got := collectAntigravity(ctx, nil, cache, now)
	if got.Status != "error" || got.ErrorCode != "not_signed_in" || strings.Contains(got.Error, "private-detail") {
		t.Fatalf("unexpected result: %s/%s", got.Status, got.ErrorCode)
	}
	if calls := agyCalls(t, log); len(calls) != 2 || !strings.HasPrefix(calls[0], "ARGS --version |") || !strings.HasPrefix(calls[1], "ARGS usage --json |") {
		t.Fatal("expected only version and usage calls")
	}
	b, err := os.ReadFile(antigravityStatePath(cache))
	if err != nil || strings.Contains(string(b), "private-detail") {
		t.Fatal("missing cache or leaked diagnostic")
	}
	cached := ReadAntigravityCache(ctx, cache, now)
	if cached.ErrorCode != got.ErrorCode || cached.Reading != nil || !strings.Contains(cached.NextStep, "agy login") {
		t.Fatal("missing cached sign-in step")
	}
	in := rows.Input{
		Now: now, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "antigravity", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "antigravity", Generation: 1, State: rows.ConsentAllowed}},
	}
	AppendReportRows(&in, Report{Sources: []SourceStatus{{Source: "native:antigravity", Status: got.Status, ErrorCode: got.ErrorCode}}}, false)
	out := rows.Build(in)
	if err := rows.Validate(in, out); err != nil {
		t.Fatal(err)
	}
	for _, row := range out.Rows {
		if row.ID != "antigravity" {
			continue
		}
		if row.Reason.Code != rows.CodeNotSignedIn || row.NextStep == nil || row.NextStep.Hint == nil {
			t.Fatal("missing signed-out hint")
		}
		hint := row.NextStep.Hint
		if hint.SignInCommand != "agy login" || hint.Text.EN != "To sign in, run this in Terminal" || hint.Text.ZH != "在终端运行这条命令登录" {
			t.Fatalf("unexpected hint: %+v", hint)
		}
		return
	}
	t.Fatal("missing Antigravity row")
}

func TestAgyRejectsATurnOrAConversationAndBlocksTheBinary(t *testing.T) {
	for name, body := range map[string]string{
		"turn":          strings.Replace(agyUsageOK, `"num_turns":0`, `"num_turns":1`, 1),
		"conversation":  strings.Replace(agyUsageOK, `"num_turns":0`, `"num_turns":0,"conversation_id":"0d7c1e2a-1111-2222-3333-444455556666"`, 1),
		"turns missing": strings.Replace(agyUsageOK, `"num_turns":0,`, "", 1),
		"error status":  strings.Replace(agyUsageOK, "SUCCESS", "ERROR", 1),
		"other command": strings.Replace(agyUsageOK, `"name":"usage"`, `"name":"model"`, 1),
	} {
		_, log := fakeAgy(t, "1.5.22", catUsage(body))
		if got := fetchAntigravityAgy(context.Background(), now); got.Status == "ok" || got.Error == "" {
			t.Fatalf("%s accepted: %+v", name, got)
		}
		fetchAntigravityAgy(context.Background(), now)
		usage := 0
		for _, c := range agyCalls(t, log) {
			if strings.HasPrefix(c, "ARGS usage") {
				usage++
			}
		}
		blocks := name == "turn" || name == "conversation"
		if blocks && usage != 1 || !blocks && usage != 2 {
			t.Fatalf("%s: usage runs %d", name, usage)
		}
	}
}

func TestAgyTimeoutStopsTheRun(t *testing.T) {
	old := antigravityAgyUsageTimeout
	antigravityAgyUsageTimeout = 300 * time.Millisecond
	t.Cleanup(func() { antigravityAgyUsageTimeout = old })
	_, _ = fakeAgy(t, "1.5.22", "sleep 30 & sleep 30")
	start := time.Now()
	got := fetchAntigravityAgy(context.Background(), now)
	if got.Status == "ok" || got.ErrorCode != "timeout" || time.Since(start) > 5*time.Second {
		t.Fatalf("%+v after %v", got, time.Since(start))
	}
}

func TestAgyOutputIsBounded(t *testing.T) {
	_, _ = fakeAgy(t, "1.5.22", "head -c 300000 /dev/zero | tr '\\0' x")
	if got := fetchAntigravityAgy(context.Background(), now); got.Status == "ok" || got.ErrorCode != "schema_changed" {
		t.Fatalf("%+v", got)
	}
}

func TestAgyMissingIsNotAsked(t *testing.T) {
	old := antigravityAgyLookup
	antigravityAgyLookup = func() string { return "" }
	t.Cleanup(func() { antigravityAgyLookup = old })
	if got := fetchAntigravityAgy(context.Background(), now); got.Status == "ok" || got.ErrorCode != "runtime_missing" {
		t.Fatalf("%+v", got)
	}
}

// D628 (2026-12-08): like Pulse and Token Monitor, agy is asked on every refresh that finds no language server
// figures, background poll included (the shared attempt floor and backoff bound it).
func TestCollectAsksAgyWhenNoLanguageServerRuns(t *testing.T) {
	isolateHome(t)
	oldCmd := antigravityCommand
	t.Cleanup(func() { antigravityCommand = oldCmd })
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return nil, nil } // no language server
	_, log := fakeAgy(t, "1.5.22", catUsage(agyUsageOK))
	ctx := WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true})

	cache := t.TempDir()
	got := collectAntigravity(ctx, nil, cache, now)
	if got.Status != "ok" || got.Source != "cli" || len(got.Windows) != 3 {
		t.Fatalf("background poll: %+v", got)
	}
	r := ReadAntigravityCache(ctx, cache, now)
	if r.Reading == nil || !r.ObservedAt.Equal(now.UTC()) || r.Freshness != "fresh" {
		t.Fatalf("result: %+v", r)
	}
	later := now.Add(11 * time.Minute)
	n := len(agyCalls(t, log))
	collectAntigravity(ctx, nil, cache, later)
	r = ReadAntigravityCache(ctx, cache, later)
	if len(agyCalls(t, log)) == n || r.Reading == nil || !r.ObservedAt.Equal(later.UTC()) {
		t.Fatalf("second poll: calls %d->%d %+v", n, len(agyCalls(t, log)), r)
	}
}

func TestCollectNeverAsksAgyWhenTheLanguageServerAnswers(t *testing.T) {
	isolateHome(t)
	_, log := fakeAgy(t, "1.5.22", catUsage(agyUsageOK))
	s, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(antigravityFixture)) })
	ctx := WithManualRefresh(WithAntigravityServer(WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true}), s))
	got := collectAntigravity(ctx, nil, t.TempDir(), now)
	if got.Status != "ok" || got.Source == "cli" || len(agyCalls(t, log)) != 0 {
		t.Fatalf("%+v calls=%q", got, agyCalls(t, log))
	}
}

// D634: the agy inside Gemini.app is found after ~/.gemini/bin/agy, and runs from its bundle.
func TestAgyLookupFindsTheGeminiAppHelperAfterTheGeminiBinCopy(t *testing.T) {
	isolateHome(t)
	t.Setenv("PATH", "/usr/bin:/bin")
	home, _ := os.UserHomeDir()
	helper := filepath.Join(home, "Applications", "Gemini.app", "Contents", "Helpers", "agy")
	if err := os.MkdirAll(filepath.Dir(helper), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(helper, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := antigravityAgyDefaultLookup(); got != helper {
		t.Fatalf("bundled helper only: %q want %q", got, helper)
	}
	bin := filepath.Join(home, ".gemini", "bin", "agy")
	if err := os.MkdirAll(filepath.Dir(bin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := antigravityAgyDefaultLookup(); got != bin {
		t.Fatalf("with ~/.gemini/bin/agy: %q want %q", got, bin)
	}
}

// ghglm-1502-1: a revoke committed while the language-server read runs (another process's ApplyGrant does not wait
// for the reader lock) must launch no agy at all, and publish no reading.
func TestCollectDoesNotRunAgyAfterRevokeDuringServerRead(t *testing.T) {
	isolateHome(t)
	oldCmd := antigravityCommand
	t.Cleanup(func() { antigravityCommand = oldCmd })
	valid := true
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) {
		valid = false // the revoke commits during discovery; no language server is found
		return nil, nil
	}
	_, log := fakeAgy(t, "1.5.22", catUsage(agyUsageOK))
	ctx := WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true, StillValid: func() bool { return valid }})
	cache := t.TempDir()
	got := collectAntigravity(ctx, nil, cache, now)
	if got.Status == "ok" || len(agyCalls(t, log)) != 0 {
		t.Fatalf("%+v calls=%q", got, agyCalls(t, log))
	}
	if s := loadAntigravityState(cache); s.Good != nil {
		t.Fatalf("reading published after revoke: %+v", s.Good)
	}
}

// Revocation during the version probe gives back the quota floor. A usage
// process that already started keeps the floor even if it returned no reply.
func TestCollectDoesNotRunAgyUsageAfterRevokeDuringVersionProbe(t *testing.T) {
	isolateHome(t)
	oldCmd := antigravityCommand
	t.Cleanup(func() { antigravityCommand = oldCmd })
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }
	for _, tc := range []struct {
		name        string
		usage       string
		revokeAfter int
	}{
		{"version probe", catUsage(agyUsageOK), 1},
		{"usage subprocess", "exit 1", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, log := fakeAgy(t, "1.5.22", tc.usage)
			ctx := WithAntigravityAccess(context.Background(), AntigravityAccess{
				Allowed: true, StillValid: func() bool { return len(agyCalls(t, log)) < tc.revokeAfter },
			})
			cache := t.TempDir()
			got := collectAntigravity(ctx, nil, cache, now)
			calls := agyCalls(t, log)
			if got.Status == "ok" || len(calls) != tc.revokeAfter || !strings.HasPrefix(calls[0], "ARGS --version |") {
				t.Fatalf("%+v calls=%q", got, calls)
			}
			state := loadAntigravityState(cache)
			if state.Good != nil {
				t.Fatalf("reading published after revoke: %+v", state.Good)
			}
			last, reserved := antigravityAttempts.Load(cache)
			retryCtx := WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true})
			if tc.revokeAfter == 1 {
				assertNoRuntimeCheckpoint(t, antigravityStatePath(cache))
				if reserved {
					t.Errorf("version probe left an in-memory reservation at %v", last)
				}
				got = collectAntigravity(retryCtx, nil, cache, now)
				calls = agyCalls(t, log)
				if got.Status != "ok" || len(calls) != 2 || !strings.HasPrefix(calls[1], "ARGS usage --json |") {
					t.Fatalf("re-admitted read was delayed: %+v calls=%q", got, calls)
				}
				return
			}
			if !reserved || last != now || !state.AttemptAt.Equal(now) || !state.NextAt.Equal(now.Add(5*time.Minute)) ||
				!strings.HasPrefix(calls[1], "ARGS usage --json |") {
				t.Fatalf("usage did not keep its floor: state=%+v attempt=%v calls=%q", state, last, calls)
			}
			collectAntigravity(retryCtx, nil, cache, now.Add(5*time.Minute-time.Second))
			if calls := agyCalls(t, log); len(calls) != 2 {
				t.Fatalf("usage retried within the floor: %q", calls)
			}
		})
	}
}

// A refusal already in force when the fallback is reached launches nothing, not even the version probe.
func TestAgyIsNotLaunchedWithoutAdmission(t *testing.T) {
	for _, a := range []AntigravityAccess{{Allowed: false}, {Allowed: true, Denied: true}, {Allowed: true, Privacy: "passive"}, {Allowed: true, StillValid: func() bool { return false }}} {
		_, log := fakeAgy(t, "1.5.22", catUsage(agyUsageOK))
		got := fetchAntigravityAgy(WithAntigravityAccess(context.Background(), a), now)
		if got.Status == "ok" || len(agyCalls(t, log)) != 0 {
			t.Fatalf("%+v: %+v calls=%q", a, got, agyCalls(t, log))
		}
	}
}

// ghglm-1502-3: the real offline decision, not a stub.
func TestAgyOfflineDecision(t *testing.T) {
	ipn := func(s string) net.Addr {
		ip, n, err := net.ParseCIDR(s)
		if err != nil {
			t.Fatal(err)
		}
		n.IP = ip
		return n
	}
	up := net.FlagUp
	for _, c := range []struct {
		name    string
		ifaces  []antigravityIface
		err     error
		offline bool
	}{
		{"loopback only", []antigravityIface{{flags: up | net.FlagLoopback, addrs: []net.Addr{ipn("127.0.0.1/8"), ipn("::1/128")}}}, nil, true},
		{"link-local only", []antigravityIface{{flags: up, addrs: []net.Addr{ipn("169.254.10.2/16"), ipn("fe80::1/64")}}}, nil, true},
		{"global address on a down interface", []antigravityIface{{flags: 0, addrs: []net.Addr{ipn("192.168.1.5/24")}}}, nil, true},
		{"no interfaces", nil, nil, true},
		{"one global address", []antigravityIface{{flags: up | net.FlagLoopback, addrs: []net.Addr{ipn("127.0.0.1/8")}}, {flags: up, addrs: []net.Addr{ipn("fe80::1/64"), ipn("192.168.1.5/24")}}}, nil, false},
		{"global IPv6", []antigravityIface{{flags: up, addrs: []net.Addr{ipn("2001:db8::5/64")}}}, nil, false},
		{"interface list error", nil, errors.New("boom"), false},
	} {
		if got := antigravityOfflineFrom(c.ifaces, c.err); got != c.offline {
			t.Errorf("%s: offline=%v want %v", c.name, got, c.offline)
		}
	}
}
