package quota

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Fixture shaped like Token Monitor@9c63e554 tests/shared/antigravityLimits.test.js and Pulse@7e248229
// Docs/providers/antigravity.md (groups Gemini Models / Claude and GPT models, buckets 5h + weekly).
const agyUsageOK = `{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[
 {"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.75,"reset_time":"2099-01-01T00:00:00Z"},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.5}]},
 {"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","window":"weekly","remaining_fraction":0.25}]}]}},"response":"x","usage":{}}`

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
	old := antigravityAgyLookup
	antigravityAgyLookup = func() string { return bin }
	t.Cleanup(func() {
		antigravityAgyLookup = old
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

func TestAgyBelow1522IsNeverAskedForUsage(t *testing.T) {
	for _, v := range []string{"1.5.21", "1.1.11", "1.5.22-beta", "agy 1.5.22", ""} {
		_, log := fakeAgy(t, v, catUsage(agyUsageOK))
		got := fetchAntigravityAgy(context.Background(), now)
		calls := agyCalls(t, log)
		if got.Status == "ok" || len(calls) != 1 || !strings.HasPrefix(calls[0], "ARGS --version |") {
			t.Fatalf("version %q: %+v calls=%q", v, got, calls)
		}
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

// Coordinator ruling B (2026-12-04): agy runs only on a refresh the user asked for, and only when no
// language server produced figures.
func TestCollectAsksAgyOnlyOnAManualRefresh(t *testing.T) {
	isolateHome(t)
	oldCmd := antigravityCommand
	t.Cleanup(func() { antigravityCommand = oldCmd })
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return nil, nil } // no language server
	_, log := fakeAgy(t, "1.5.22", catUsage(agyUsageOK))
	ctx := WithAntigravityAccess(context.Background(), AntigravityAccess{Allowed: true})

	cache := t.TempDir()
	if got := collectAntigravity(ctx, nil, cache, now); got.Status == "ok" || len(agyCalls(t, log)) != 0 {
		t.Fatalf("background poll ran agy: %+v %q", got, agyCalls(t, log))
	}
	at := now.Add(2 * antigravityRecheck)
	got := collectAntigravity(WithManualRefresh(ctx), nil, cache, at)
	if got.Status != "ok" || got.Source != "cli" || len(got.Windows) != 3 {
		t.Fatalf("manual refresh: %+v", got)
	}
	r := ReadAntigravityCache(ctx, cache, at)
	if r.Route != "agy_cli" || !r.AgyCheckedAt.Equal(at.UTC()) || r.Reading == nil || !r.ObservedAt.Equal(at.UTC()) {
		t.Fatalf("result: %+v", r)
	}
	// The next background poll finds no language server: no agy run, the agy reading stays with its time.
	n := len(agyCalls(t, log))
	later := at.Add(11 * time.Minute)
	collectAntigravity(ctx, nil, cache, later)
	r = ReadAntigravityCache(ctx, cache, later)
	if len(agyCalls(t, log)) != n || r.Route != "agy_cli" || !r.ObservedAt.Equal(at.UTC()) || r.Freshness != "stale" {
		t.Fatalf("background after manual: calls %d->%d %+v", n, len(agyCalls(t, log)), r)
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
