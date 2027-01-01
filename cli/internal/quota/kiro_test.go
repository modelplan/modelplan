package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

const kiroUsage = `{"success":true,"data":{"planName":"KIRO PRO","billingCycleReset":"2026-11-01","usageBreakdowns":[
	{"resourceType":"CREDIT","displayName":"Credits","used":250,"limit":1000,"hasLimit":true},
	{"resourceType":"AGENTIC_REQUEST","displayName":"Agentic requests","percentage":40,"limit":500},
	{"resourceType":"OVERAGE","displayName":"Overage","used":3,"hasLimit":false}]}}`

// fakeKiro answers like `kiro-cli acp`: initialize, then _kiro/account/getUsage, and logs every
// method and its arguments.
func TestIssue3906KiroOverageMeasurement(t *testing.T) {
	for _, field := range []string{"", `"currentOveragesWithPrecision":0,`} {
		raw := `{"usageBreakdownList":[{` + field + `"used":25,"limit":100,"overageCapWithPrecision":50}]}`
		e := parseKiro([]byte(raw), time.Now())
		if len(e.Windows) == 0 || e.Windows[0].UsedPercent == nil || *e.Windows[0].UsedPercent != 25 {
			t.Fatal(e)
		}
		if field == "" && len(e.Windows) != 1 {
			t.Errorf("missing overage produced %d windows", len(e.Windows))
		}
		if field != "" && (len(e.Windows) != 2 || e.Windows[1].Limit != "Overage" || e.Windows[1].UsedPercent == nil || *e.Windows[1].UsedPercent != 0) {
			t.Errorf("measured zero: %+v", e.Windows)
		}
	}
}

func fakeKiro(t *testing.T, usage string) (bin, log string) {
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "kiro-cli"), filepath.Join(dir, "calls")
	script := `#!/bin/sh
for name in DEEPSEEK_API_KEY KIMI_CODE_API_KEY MINIMAX_CODING_API_KEY OPENCODE_API_KEY Z_AI_API_KEY; do
  if /usr/bin/printenv "$name" >/dev/null; then exit 42; fi
done
echo "args: $*" >> "` + log + `"
while IFS= read -r line; do
  m=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p'); echo "$m" >> "` + log + `"
  case "$m" in
    initialize) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
    _kiro/account/getUsage) printf '{"jsonrpc":"2.0","id":2,"result":%s}\n' '` + strings.ReplaceAll(usage, "\n", "") + `' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func TestKiroUsageOverACP(t *testing.T) {
	isolateHome(t)
	for _, key := range []string{"DEEPSEEK_API_KEY", "KIMI_CODE_API_KEY", "MINIMAX_CODING_API_KEY", "OPENCODE_API_KEY", "Z_AI_API_KEY"} {
		t.Setenv(key, "synthetic-"+key)
	}
	bin, log := fakeKiro(t, kiroUsage)
	t.Setenv("MODELPLAN_KIRO", bin)
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kiro", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	ss, _ := Selections(p)
	if len(ss) != 1 || ss[0].KeyEnv != "" || ss[0].Blocked != "" {
		t.Fatalf("selection = %+v", ss)
	}
	// Keep the fixture reset in the future relative to the test clock.
	now := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	calls, _ := os.ReadFile(log)
	if got := strings.Fields(string(calls)); strings.Join(got, " ") != "args: acp --agent-engine v3 --auth-method cli initialize _kiro/account/getUsage" {
		t.Fatalf("calls = %v", got)
	}
	var a *Account
	r := Read(p, now)
	for i := range r.Accounts {
		if r.Accounts[i].Source == "native:kiro" {
			a = &r.Accounts[i]
		}
	}
	if a == nil || a.Plan != "KIRO PRO" || len(a.Windows) != 2 || a.Subscription != nil {
		t.Fatalf("report = %+v", r)
	}
	if w := a.Windows[0]; w.Kind != "monthly" || w.Limit != "Credits" || *w.UsedPercent != 25 || !w.ResetsAt.Equal(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("credits = %+v", w)
	}
	if w := a.Windows[1]; w.Limit != "Agentic requests" || *w.UsedPercent != 40 {
		t.Errorf("requests = %+v", w)
	}
}

func TestKiroMissingUsage(t *testing.T) {
	if e := parseKiro(json.RawMessage(`{"success":false}`), time.Now()); e.ErrorCode != "other" {
		t.Errorf("unspecified failure: %s", e.ErrorCode)
	}
	for _, raw := range []string{
		`{}`,
		`{"success":true}`,
		`{"success":true,"data":null}`,
		`{"success":true,"data":{}}`,
		`{"data":{"usageBreakdowns":[]}}`,
		`{"usageBreakdownList":[]}`,
		`{"usageBreakdowns":[{"hasLimit":false,"used":1}]}`,
	} {
		e := parseKiro(json.RawMessage(raw), time.Now())
		if e.Status != "error" || e.ErrorCode != "no_limits" || len(e.Windows) != 0 {
			t.Errorf("%s: %+v", raw, e)
		}
	}
}

func TestParseKiroFailures(t *testing.T) {
	isolateHome(t)
	now := time.Now()
	for raw, want := range map[string]string{
		`{"success":false,"message":"User is not authenticated"}`:                   "Kiro CLI is signed out (kiro-cli login)",
		`{"success":true,"data":{"usageBreakdowns":[{"used":1,"hasLimit":false}]}}`: "no limits reported",
		`"nope"`: "unreadable reply",
	} {
		if e := parseKiro(json.RawMessage(raw), now); e.Status != "error" || e.Error != want {
			t.Errorf("%s: %+v", raw, e)
		}
	}
	t.Setenv("MODELPLAN_KIRO", filepath.Join(t.TempDir(), "missing"))
	if e := fetchKiro(context.Background(), nil, "local", "", now); e.Error == "" {
		t.Fatal("a missing kiro-cli is an error")
	}
}

// Owner build-6 #14: a kiro-cli that exists only inside Kiro.app or Kiro CLI.app is never run (it
// is the IDE's launcher, or a bundle that updates itself, and macOS charged either to ModelPlan
// as "updating other apps"). The row says the standalone Kiro CLI is needed, not a parse error.
func TestKiroInsideAppBundleIsNeverRun(t *testing.T) {
	isolateHome(t)
	bin, log := fakeKiro(t, kiroUsage)
	root := t.TempDir()
	inBundle := filepath.Join(root, "Kiro.app", "Contents", "Resources", "app", "bin", "kiro-cli")
	if err := os.MkdirAll(filepath.Dir(inBundle), 0o700); err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(bin)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(inBundle, body, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", "")
	t.Setenv("PATH", filepath.Dir(inBundle)+string(os.PathListSeparator)+"/usr/bin:/bin")
	link := filepath.Join(os.Getenv("HOME"), ".local", "bin", "kiro-cli")
	if err := os.MkdirAll(filepath.Dir(link), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(inBundle, link); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	for _, override := range []string{"", inBundle, link} {
		t.Setenv("MODELPLAN_KIRO", override)
		e := fetchKiro(context.Background(), nil, "local", "", now)
		if e.Status != "error" || e.ErrorCode != "runtime_missing" || e.Error != kiroInstall {
			t.Fatalf("override %q: entry = %+v", override, e)
		}
	}
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatalf("the in-bundle kiro-cli ran: %v", err)
	}
}

// b8-owner-26: a newer kiro-cli reply must still read. Missing "success", a top-level payload, numbers
// as strings, a timestamp reset and unnamed pools are all accepted; unnamed pools get a readable name.
func TestParseKiroCurrentShapes(t *testing.T) {
	now := time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)
	for name, raw := range map[string]string{
		"no success": `{"data":{"planName":"KIRO PRO","billingCycleReset":"2026-12-01","usageBreakdowns":[{"resourceType":"CREDIT","displayName":"Credits","used":"250","limit":"1000"}]}}`,
		"top level":  `{"planName":"KIRO PRO","billingCycleReset":"2026-12-01T00:00:00Z","usageBreakdowns":[{"resourceType":"CREDIT","displayName":"Credits","used":250,"limit":1000}]}`,
		"unix reset": `{"success":true,"data":{"billingCycleReset":1796083200,"usageBreakdownList":[{"resourceType":"CREDIT","used":250,"limit":1000}]}}`,
	} {
		e := parseKiro(json.RawMessage(raw), now)
		if e.Status != "ok" || len(e.Windows) != 1 || *e.Windows[0].UsedPercent != 25 || e.Windows[0].ResetsAt == nil {
			t.Errorf("%s: %+v", name, e)
		}
	}
	e := parseKiro(json.RawMessage(`{"success":true,"data":{"billingCycleReset":"2026-12-01","usageBreakdowns":[
		{"resourceType":"CREDIT","used":1,"limit":10},{"resourceType":"AGENTIC_REQUEST","used":2,"limit":10},{"used":3,"limit":10},{"used":4,"limit":10}]}}`), now)
	got := []string{}
	for _, w := range e.Windows {
		got = append(got, w.Limit)
	}
	if want := "Credits,Agentic requests,Usage,Usage 2"; strings.Join(got, ",") != want {
		t.Fatalf("names = %v, want %s", got, want)
	}
}

// macrev2-1369-2: the service's own dialect (precise counters, per-pool Unix reset) reads too.
func TestParseKiroServiceDialect(t *testing.T) {
	now := time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)
	e := parseKiro(json.RawMessage(`{"usageBreakdownList":[{"resourceType":"CREDIT","currentUsageWithPrecision":250.5,"usageLimitWithPrecision":1000,"nextDateReset":1796083200}],"nextDateReset":1798761600}`), now)
	if e.Status != "ok" || len(e.Windows) != 1 || *e.Windows[0].UsedPercent != 25.1 || e.Windows[0].ResetsAt == nil || e.Windows[0].ResetsAt.Unix() != 1796083200 {
		t.Fatalf("%+v", e)
	}
}

// A CLI that rejects --agent-engine exits with a usage error on stderr: the row names that, not "too old".
func TestKiroRejectedEngineFlagIsNotTooOld(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	bin := filepath.Join(dir, "kiro-cli")
	script := "#!/bin/sh\necho \"error: unexpected argument '--agent-engine' found\" >&2\nexit 2\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Now())
	if e.Status != "error" || e.ErrorCode != "option_rejected" || e.Error != kiroEngineRejected || strings.Contains(e.Error, "too old") {
		t.Fatalf("%+v", e)
	}
	if kiroReason("bad --agent-engine value") == kiroNoUsageCall {
		t.Fatal("agent-engine still labelled too old")
	}
	if kiroReason("Method not found") != kiroNoUsageCall {
		t.Fatal("a missing method is still too old")
	}
}

// macrev2-1369-3: a CLI that closes its stdin after initialize settles as closed, not other.
func TestKiroClosedAfterInitialize(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	bin := filepath.Join(dir, "kiro-cli")
	script := "#!/bin/sh\nIFS= read -r line\nexec 0<&-\nsleep 0.3\necho '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}'\nsleep 1\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Now())
	if e.Status != "error" || e.ErrorCode != "closed" || e.kiroExit("kiro") != nil {
		t.Fatalf("%+v", e)
	}
}

func TestKiroExitDiagnosticsAndRow(t *testing.T) {
	for _, tc := range []struct {
		step, script, reason, next string
		code                       uint8
	}{
		{"initialize", `case "$*" in *agent-engine*) exit 2;; esac
exit 17`, "Kiro CLI exited during startup (exit code 17)", "Update Kiro CLI, then refresh", 17},
		{"getUsage", `IFS= read -r line
echo '{"id":1,"result":{}}'
IFS= read -r line
echo '{"id":9,"message":"synthetic-private-output"}'
exit 0`, "Kiro CLI exited before replying to the usage request (exit code 0)", "Check your Kiro CLI sign-in, then refresh", 0},
	} {
		t.Run(tc.step, func(t *testing.T) {
			isolateHome(t)
			bin := filepath.Join(t.TempDir(), "kiro-cli")
			writeProgram(t, bin, "#!/bin/sh\necho synthetic-private-output >&2\n"+tc.script+"\n")
			t.Setenv("MODELPLAN_KIRO", bin)
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kiro", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			diag := diagnosticRow(t, ReaderDiagnostics(p, now), "kiro")
			want := rows.KiroExit{Step: tc.step, ExitCode: tc.code}
			if diag.Cause != "closed" || diag.KiroExit == nil || *diag.KiroExit != want {
				t.Fatalf("diagnostic = %+v", diag)
			}
			in := rows.Input{Now: now, Catalogue: []rows.CatalogueEntry{{ToolID: "kiro", Detected: true, ReaderExists: true}},
				Consents: []rows.ConsentRecord{{ToolID: "kiro", State: rows.ConsentAllowed}}}
			AppendReportRows(&in, Read(p, now), false)
			out := rows.Build(in)
			if err := rows.Validate(in, out); err != nil {
				t.Fatal(err)
			}
			if len(out.Rows) != 1 {
				t.Fatalf("got %d rows", len(out.Rows))
			}
			row := out.Rows[0]
			if row.Reason.Code != rows.CodeClosed || row.Reason.Text.EN != tc.reason || row.NextStep.Text.EN != tc.next {
				t.Fatalf("reason = %+v, next step = %+v", row.Reason, row.NextStep)
			}
			for _, v := range []any{loadNative(p.Cache), diag, row} {
				data, err := json.Marshal(v)
				if err != nil || strings.Contains(string(data), "synthetic-private-output") || strings.Contains(string(data), bin) {
					t.Fatal("unsafe exit diagnostic")
				}
			}
		})
	}
}

func TestKiroExitRejectsUntrustedCacheDetails(t *testing.T) {
	for _, detail := range []string{"closed", "closed:unknown:2", "closed:initialize:256", "closed:getUsage:-1", "closed:getUsage:2:extra"} {
		e := nativeCacheEntry{Status: "error", ErrorCode: "closed", Error: detail}
		if e.kiroExit("kiro") != nil {
			t.Fatalf("accepted %q", detail)
		}
	}
}

// kiroArgsScript: a fake kiro-cli that logs its arguments and, when failing(args) holds, exits first with
// the given stderr text; otherwise it answers like `kiro-cli acp`.
func kiroArgsScript(t *testing.T, usage, failCond, stderrText string) (bin, log string) {
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "kiro-cli"), filepath.Join(dir, "calls")
	script := `#!/bin/sh
echo "args: $*" >> "` + log + `"
if ` + failCond + `; then
  [ -n "` + stderrText + `" ] && echo "` + stderrText + `" >&2
  exit 2
fi
while IFS= read -r line; do
  m=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$m" in
    initialize) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
    _kiro/account/getUsage) printf '{"jsonrpc":"2.0","id":2,"result":%s}\n' '` + strings.ReplaceAll(usage, "\n", "") + `' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func kiroCalls(t *testing.T, log string) []string {
	b, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(b)), "\n")
}

// b10-owner-156: a kiro-cli that rejects --agent-engine and says so is asked once more without options.
func TestKiroRetriesWithoutOptionsAfterExplicitRejection(t *testing.T) {
	isolateHome(t)
	bin, log := kiroArgsScript(t, kiroUsage, `case "$*" in *agent-engine*) true;; *) false;; esac`, "error: unexpected argument '--agent-engine' found")
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC))
	if e.Status != "ok" || len(e.Windows) == 0 {
		t.Fatalf("%+v", e)
	}
	calls := kiroCalls(t, log)
	if len(calls) != 2 || calls[0] != "args: acp --agent-engine v3 --auth-method cli" || calls[1] != "args: acp" {
		t.Fatalf("calls = %q", calls)
	}
}

// b10-owner-156 (test build 10): the CLI went away before initialize with nothing recognizable on stderr
// (state=failed cause=closed). One retry with no options reads it.
func TestKiroRetriesWithoutOptionsAfterSilentExit(t *testing.T) {
	isolateHome(t)
	bin, log := kiroArgsScript(t, kiroUsage, `case "$*" in *agent-engine*) true;; *) false;; esac`, "")
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC))
	if e.Status != "ok" {
		t.Fatalf("%+v", e)
	}
	if calls := kiroCalls(t, log); len(calls) != 2 || calls[1] != "args: acp" {
		t.Fatalf("calls = %q", calls)
	}
}

// A08: the first invocation prints a non-JSON line on stdout, rejects the option on stderr and exits before
// initialize. The bare retry still runs; a non-JSON line with nothing recognizable stays a parse error.
func TestKiroRetriesAfterRejectionWithStdoutNoise(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	bin, log := filepath.Join(dir, "kiro-cli"), filepath.Join(dir, "calls")
	script := `#!/bin/sh
echo "args: $*" >> "` + log + `"
case "$*" in *agent-engine*)
  IFS= read -r line
  echo "kiro-cli 2.0 usage: kiro-cli acp [OPTIONS]"
  echo "error: unexpected argument '--agent-engine' found" >&2
  exit 2;;
esac
while IFS= read -r line; do
  m=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$m" in
    initialize) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
    _kiro/account/getUsage) printf '{"jsonrpc":"2.0","id":2,"result":%s}\n' '` + strings.ReplaceAll(kiroUsage, "\n", "") + `' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC))
	if e.Status != "ok" || len(e.Windows) == 0 {
		t.Fatalf("%+v", e)
	}
	if calls := kiroCalls(t, log); len(calls) != 2 || calls[1] != "args: acp" {
		t.Fatalf("calls = %q", calls)
	}
}

// Still closed after the retry: one more attempt at most, and the cause stays "closed" (never "too old").
func TestKiroRetryHappensOnce(t *testing.T) {
	isolateHome(t)
	bin, log := kiroArgsScript(t, kiroUsage, "true", "")
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Now())
	if e.Status != "error" || e.ErrorCode != "closed" || strings.Contains(e.Error, "too old") {
		t.Fatalf("%+v", e)
	}
	if calls := kiroCalls(t, log); len(calls) != 2 {
		t.Fatalf("calls = %q", calls)
	}
}

// A CLI that answered initialize and then closed is not asked again, and a signed-out reply is final.
func TestKiroNoRetryAfterInitialize(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	bin, log := filepath.Join(dir, "kiro-cli"), filepath.Join(dir, "calls")
	script := "#!/bin/sh\necho x >> \"" + log + "\"\nIFS= read -r line\necho '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}'\nexit 0\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Now())
	if e.Status != "error" || e.ErrorCode != "closed" {
		t.Fatalf("%+v", e)
	}
	if calls := kiroCalls(t, log); len(calls) != 1 {
		t.Fatalf("calls = %q", calls)
	}
}

// An --auth-method rejection is named as a rejected option too, not as an unnamed close.
func TestKiroRejectedAuthMethodIsNamed(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	bin := filepath.Join(dir, "kiro-cli")
	script := "#!/bin/sh\necho \"error: invalid value 'cli' for '--auth-method'\" >&2\nexit 2\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", bin)
	e := fetchKiro(context.Background(), nil, "local", "", time.Now())
	if e.ErrorCode != "option_rejected" {
		t.Fatalf("%+v", e)
	}
}

// Overage and bonus credits (CodexBar KiroUsageLimitsAPI.swift): the plan window shows the plan alone, the
// overage its own capped window, a bonus grant its own one-time window. #2866: this test used to expect the
// grant's expiry as its reset; the credits do not come back on that date, so it is ExpiresAt and never ResetsAt.
func TestParseKiroOverageAndBonus(t *testing.T) {
	now := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	raw := `{"overageConfiguration":{"overageStatus":"ENABLED"},"nextDateReset":1798761600,"usageBreakdownList":[
		{"resourceType":"CREDIT","displayName":"Credits","currentUsageWithPrecision":1050,"usageLimitWithPrecision":1000,
		 "currentOveragesWithPrecision":50,"overageCapWithPrecision":500,
		 "bonuses":[{"displayName":"Welcome","currentUsageWithPrecision":100,"usageLimitWithPrecision":500,"expiresAt":1799366400}]}]}`
	e := parseKiro(json.RawMessage(raw), now)
	if e.Status != "ok" || len(e.Windows) != 3 {
		t.Fatalf("%+v", e)
	}
	want := map[string]float64{"Credit": 100, "Overage": 10, "Welcome": 20}
	_ = want
	got := map[string]float64{}
	for _, w := range e.Windows {
		got[w.Limit] = *w.UsedPercent
	}
	if got["Credits"] != 100 || got["Overage"] != 10 || got["Welcome"] != 20 {
		t.Fatalf("windows = %v", got)
	}
	bonus := e.Windows[2]
	if bonus.ResetsAt != nil || !bonus.OneTime() || bonus.ExpiresAt == nil || bonus.ExpiresAt.Unix() != 1799366400 {
		t.Fatalf("a bonus expires and never resets: %+v", bonus)
	}
	for _, w := range e.Windows[:2] {
		if w.OneTime() || w.ExpiresAt != nil || w.ResetsAt == nil || w.ResetsAt.Unix() != 1798761600 {
			t.Fatalf("a plan window resets and never expires: %+v", w)
		}
	}
	// Overage DISABLED: no overage window; plan usage alone is not inflated by the overage counters.
	off := parseKiro(json.RawMessage(strings.Replace(raw, "ENABLED", "DISABLED", 1)), now)
	if len(off.Windows) != 2 {
		t.Fatalf("%+v", off.Windows)
	}
}

// The grant's fields follow CodexBar@10a4c0bbc KiroUsageLimitsAPI.swift BonusEntry: the precise counters win over
// currentUsage/usageLimit, and the name is displayName, then bonusCode, then description, then "Bonus".
func TestParseKiroBonusFields(t *testing.T) {
	now := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	for name, c := range map[string]struct {
		bonus, limit string
		used         float64
		expires      bool
	}{
		"plain counters":   {`{"bonusCode":"WELCOME","description":"Trial","currentUsage":25,"usageLimit":100,"expiresAt":1799366400}`, "WELCOME", 25, true},
		"precise wins":     {`{"displayName":"Gift","bonusCode":"X","currentUsage":1,"currentUsageWithPrecision":1.5,"usageLimit":9,"usageLimitWithPrecision":10}`, "Gift", 15, false},
		"description":      {`{"description":"Trial","currentUsage":0,"usageLimit":100}`, "Trial", 0, false},
		"no name":          {`{"currentUsage":0,"usageLimit":100}`, "Bonus", 0, false},
		"acp names":        {`{"displayName":"Welcome","used":1,"limit":2,"expiryDate":"2026-12-20"}`, "Welcome", 50, true},
		"already expired":  {`{"displayName":"Old","currentUsage":1,"usageLimit":2,"expiresAt":1780000000}`, "", 0, false},
		"negative usage":   {`{"displayName":"Bad","currentUsage":-1,"usageLimit":2}`, "", 0, false},
		"no positive size": {`{"displayName":"Bad","currentUsage":0,"usageLimit":0}`, "", 0, false},
	} {
		e := parseKiro(json.RawMessage(`{"nextDateReset":1798761600,"usageBreakdownList":[{"resourceType":"CREDIT","used":1,"limit":10,"bonuses":[`+c.bonus+`]}]}`), now)
		if c.limit == "" {
			if len(e.Windows) != 1 {
				t.Errorf("%s: %+v", name, e.Windows)
			}
			continue
		}
		if len(e.Windows) != 2 {
			t.Errorf("%s: %+v", name, e.Windows)
			continue
		}
		if w := e.Windows[1]; w.Limit != c.limit || *w.UsedPercent != c.used || !w.OneTime() || w.ResetsAt != nil || (w.ExpiresAt != nil) != c.expires {
			t.Errorf("%s: %+v", name, w)
		}
	}
}

// A grant has no cycle: no pace, projection, run-out or reset comes from its expiry, it never decides the account's
// headroom, and at the expiry the reading is withdrawn without a "reset passed".
func TestKiroBonusExpiryIsNoReset(t *testing.T) {
	now := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	expires, reset := now.Add(48*time.Hour), now.Add(20*24*time.Hour)
	used, spent := 20.0, 95.0
	account := func() *Account {
		return &Account{Source: "native:kiro", ObservedAt: now, Windows: []Window{
			{Kind: "monthly", Limit: "Credits", UsedPercent: &used, ResetsAt: &reset, ResetMode: "fixed", ObservedAt: now},
			{Kind: "monthly", Limit: "Welcome", UsedPercent: &spent, ExpiresAt: &expires, ResetMode: resetModeNone, DurationUnreported: true, ObservedAt: now,
				recent: []Sample{{At: now.Add(-40 * time.Minute), Used: 10}}},
		}}
	}
	a := account()
	Evaluate(a, now)
	w := a.Windows[1]
	if w.Pace != "unknown" || w.ResetsInMinutes != nil || w.ProjectedPercent != nil || w.RunsOutInMinutes != nil || w.RunOutForecast() != nil ||
		w.ExpiresInMinutes == nil || *w.ExpiresInMinutes != 48*60 || a.InPool(&w) || a.Headroom == "conserve" {
		t.Fatalf("grant judged like a cycle: %+v, headroom %s", w, a.Headroom)
	}
	if !slices.ContainsFunc(Boundaries(a), expires.Equal) {
		t.Fatal("the expiry is not an evaluation boundary")
	}
	Evaluate(a, expires)
	if w := a.Windows[1]; w.UsedPercent != nil || w.ExpiresInMinutes != nil || w.UnknownReason != "expired" || w.Pace != "unknown" {
		t.Fatalf("expired grant still shown: %+v", w)
	}
	if got := visibleQuotaWindows(account().Windows, now, expires); len(got) != 0 && slices.ContainsFunc(got, func(w Window) bool { return w.OneTime() }) {
		t.Fatalf("expired grant kept: %+v", got)
	}
	// An older cached reading of the same grant, which still carried the expiry as its reset, is replaced by the next read.
	old := account().Windows[1]
	old.ResetMode, old.ResetsAt, old.ExpiresAt, old.DurationUnreported = "fixed", &expires, nil, false
	next := decideDisplay(displayReading{windows: []Window{old}, lastGoodAt: now}, displayAttempt{ok: true, windows: account().Windows[1:], observedAt: now.Add(time.Minute)}, now.Add(time.Minute), displayBoundary{})
	if len(next.windows) != 1 || next.windows[0].ResetsAt != nil || !next.windows[0].OneTime() {
		t.Fatalf("legacy grant kept beside the new one: %+v", next.windows)
	}
}

func writeProgram(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
}
