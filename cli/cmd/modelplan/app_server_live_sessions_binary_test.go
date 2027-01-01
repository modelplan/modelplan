// SPDX-License-Identifier: MIT
package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// The real app-server, with no plugin hook and no CLI command, on a recent Claude Code session
// log: the cockpit reports the running session with its rate.
func TestAppServerObservesLiveSessionsItself(t *testing.T) {
	home := setupQueryHome(t)
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	project := filepath.Join(home, ".claude", "projects", "-synthetic-project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	// Its own repository: CI's temporary directory is inside the checkout, and a label names the repository.
	cwd := filepath.Join(home, "alpha")
	if err := os.MkdirAll(filepath.Join(cwd, ".git"), 0o700); err != nil {
		t.Fatal(err)
	}
	// A signed-in account: the cockpit calls a session running only when its activity is verified for one.
	if err := os.WriteFile(filepath.Join(home, ".claude.json"), []byte(`{"oauthAccount":{"accountUuid":"synthetic-account-001","organizationUuid":"synthetic-org-001"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "modelplan")
	if raw, err := exec.Command("go", "build", "-buildvcs=false", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, raw)
	}
	status := exec.Command(binary, "statusline")
	status.Stdin = strings.NewReader(fmt.Sprintf(`{"session_id":"session","model":{"id":"claude-opus-5-5"},"rate_limits":{"five_hour":{"used_percentage":30,"resets_at":%d}}}`, time.Now().Add(time.Hour).Unix()))
	if raw, err := status.CombinedOutput(); err != nil {
		t.Fatalf("statusline: %v %s", err, raw)
	}
	start := time.Now().UTC().Add(-18 * time.Second)
	stamp := func(s int) string { return start.Add(time.Duration(s) * time.Second).Format(time.RFC3339Nano) }
	lines := []string{fmt.Sprintf(`{"parentUuid":null,"isSidechain":false,"type":"user","cwd":%q,"message":{"role":"user","content":"a question"},"uuid":"u0","timestamp":%q}`, cwd, stamp(0))}
	for i := 0; i < 5; i++ {
		at := i*3 + 2
		lines = append(lines, fmt.Sprintf(`{"isSidechain":false,"type":"assistant","cwd":%q,"requestId":"req-%d","effort":"high","thinkingDurationMs":1000,"message":{"model":"synthetic-model","role":"assistant","content":[{"type":"thinking","thinking":"hmm"}],"stop_reason":"tool_use","usage":{"input_tokens":5,"output_tokens":100,"speed":""}},"timestamp":%q}`, cwd, i, stamp(at)))
		lines = append(lines, fmt.Sprintf(`{"isSidechain":false,"type":"user","cwd":%q,"message":{"role":"user","content":[{"tool_use_id":"x","type":"tool_result","content":"said"}]},"timestamp":%q}`, cwd, stamp(at+1)))
	}
	lines = append(lines, fmt.Sprintf(`{"isSidechain":false,"type":"assistant","cwd":%q,"requestId":"req-end","effort":"high","message":{"model":"synthetic-model","role":"assistant","content":[{"type":"text","text":"done"}],"stop_reason":"tool_use","usage":{"input_tokens":5,"output_tokens":100,"speed":""}},"timestamp":%q}`, cwd, stamp(18)))
	if err := os.WriteFile(filepath.Join(project, "session.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c := startQueryBinaryCaps(t, binary, []string{"rows", "cockpit", "cockpitDetailsV1", "liveSpeedV1"})
	deadline := time.Now().Add(25 * time.Second)
	for {
		response := c.call("cockpit/query", map[string]any{})
		var result wire.Envelope[wire.CockpitData]
		if err := json.Unmarshal(response["result"], &result); err == nil && result.Data.Details != nil && len(result.Data.Details.Sessions) > 0 {
			session := result.Data.Details.Sessions[0]
			if session.Source != "claude-code" {
				t.Fatalf("session = %+v", session)
			}
			if session.State != "running" || session.Rate == nil {
				// The account verdict follows the live record by one read.
				if time.Now().After(deadline) {
					t.Fatalf("running session without a rate: %+v", session)
				}
				time.Sleep(200 * time.Millisecond)
				continue
			}
			// #4254: 600 tokens over 6 s. Five recorded requests, so there is a usual value once history holds them.
			if live := session.LiveSpeed; live == nil || live.State != rows.LiveSpeedMeasured || live.Short.EN != "100 t/s" || live.MeasuredAt == nil {
				t.Fatalf("running session without a live speed: %+v", live)
			}
			if session.ProjectLabel == nil {
				// The session list follows the live record by one observation.
				if time.Now().After(deadline) {
					t.Fatalf("running session without a project: %+v", session)
				}
				time.Sleep(200 * time.Millisecond)
				continue
			}
			if *session.ProjectLabel != "alpha" {
				t.Fatalf("project = %q", *session.ProjectLabel)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("no session reached the cockpit: %s %s", response["result"], response["error"])
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// The real app-server, with no plugin hook, on a Claude Code turn waiting for a tool: the signed-in
// account's row carries verified activity, which is what lights the flames in the app.
func TestAppServerSessionActivityReachesTheAccountRow(t *testing.T) {
	checkClaudeAccountActivity(t, false)
}

func TestAppServerClaudeSubagentReachesTheAccountRow(t *testing.T) {
	checkClaudeAccountActivity(t, true)
}

func checkClaudeAccountActivity(t *testing.T, subagent bool) {
	t.Helper()
	home := setupQueryHome(t)
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	if err := os.WriteFile(filepath.Join(home, ".claude.json"), []byte(`{"oauthAccount":{"accountUuid":"synthetic-account-001","organizationUuid":"synthetic-org-001"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "modelplan")
	if raw, err := exec.Command("go", "build", "-buildvcs=false", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, raw)
	}
	status := exec.Command(binary, "statusline")
	status.Stdin = strings.NewReader(fmt.Sprintf(`{"session_id":"session","model":{"id":"claude-opus-5-5"},"rate_limits":{"five_hour":{"used_percentage":30,"resets_at":%d}}}`, time.Now().Add(time.Hour).Unix()))
	if raw, err := status.CombinedOutput(); err != nil {
		t.Fatalf("statusline: %v %s", err, raw)
	}
	// The statusline run above keeps quota history too. Clear it, so whatever appears below came
	// from the app-server. It is cleared before the server starts because the server writes at
	// most once a minute: clearing it afterwards would wait out that limit.
	observed := filepath.Join(home, "cache", "observed")
	for _, name := range []string{"cycles.json", "pace.json"} {
		if err := os.Remove(filepath.Join(observed, name)); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
	}
	project := filepath.Join(home, ".claude", "projects", "-synthetic-project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	parentTime := time.Now().UTC() // after the grant: older records stay unbound
	at := parentTime.Format(time.RFC3339Nano)
	log := fmt.Sprintf(`{"parentUuid":null,"isSidechain":false,"type":"user","message":{"role":"user","content":"a question"},"timestamp":%q}
{"isSidechain":false,"type":"assistant","requestId":"req-1","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","usage":{"output_tokens":20}},"timestamp":%q}
`, at, at)
	phase := "tool"
	if subagent {
		phase = "model"
		log = strings.Replace(log, "tool_use", "end_turn", 1)
	}
	if err := os.WriteFile(filepath.Join(project, "session.jsonl"), []byte(log), 0o600); err != nil {
		t.Fatal(err)
	}
	if subagent {
		// File creation times can lag the wall clock. The row requires the
		// child write to follow the parent record as well as its file time.
		if err := os.Chtimes(filepath.Join(project, "session.jsonl"), parentTime, parentTime); err != nil {
			t.Fatal(err)
		}
		dir := filepath.Join(project, "session", "subagents")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		child := filepath.Join(dir, "agent-a.jsonl")
		childTime := parentTime.Add(time.Second)
		time.Sleep(time.Until(childTime))
		record := fmt.Sprintf(`{"type":"assistant","message":{},"timestamp":%q}`+"\n", childTime.Format(time.RFC3339Nano))
		if err := os.WriteFile(child, []byte(record), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(child, childTime, childTime); err != nil {
			t.Fatal(err)
		}
	}
	c := waitForActivity(t, binary, "claude", phase)
	// The cockpit's session names the same account, so a record line can link to its column.
	linked := time.Now().Add(30 * time.Second)
	for {
		response := c.call("cockpit/query", map[string]any{})
		var result wire.Envelope[wire.CockpitData]
		if json.Unmarshal(response["result"], &result) == nil && result.Data.Details != nil && len(result.Data.Details.Sessions) > 0 && result.Data.Details.Sessions[0].SubscriptionRef != nil {
			break
		}
		if time.Now().After(linked) {
			t.Fatalf("no bound session: %s", response["result"])
		}
		time.Sleep(200 * time.Millisecond)
	}
	// Quota history is kept from the same read, with no plugin hook.
	deadline := time.Now().Add(30 * time.Second)
	for {
		cycles, cyclesErr := os.ReadFile(filepath.Join(observed, "cycles.json"))
		pace, paceErr := os.ReadFile(filepath.Join(observed, "pace.json"))
		if cyclesErr == nil && paceErr == nil && len(cycles) > 2 && len(pace) > 2 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("no quota history recorded: cycles %v, pace %v", cyclesErr, paceErr)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// waitForActivity starts the real app-server and waits for verified activity on that tool's account.
func waitForActivity(t *testing.T, binary, tool, phase string) *queryBinary {
	t.Helper()
	c := startQueryBinaryCaps(t, binary, []string{"rows", "cockpit", "cockpitDetailsV1"})
	err := awaitReply(25*time.Second, func() map[string]json.RawMessage { return c.call("rows/subscribe", map[string]any{}) },
		func(snapshot wire.Envelope[wire.RowsSnapshot]) bool {
			for _, row := range snapshot.Data.Projection.Rows {
				for _, account := range row.Accounts {
					if row.ID == tool && len(account.Activity) > 0 {
						activity := account.Activity[0]
						if !activity.BindingVerified || string(activity.Phase) != phase || account.SubscriptionRef == nil || activity.SubscriptionRef != *account.SubscriptionRef {
							t.Fatalf("activity = %+v", activity)
						}
						if tool == "claude" && phase == "model" && (!activity.WorkingAt(time.Now()) || activity.SubagentAt == nil || !activity.ExpiresAt.Equal(activity.SubagentAt.Add(10*time.Minute))) {
							t.Fatalf("unexpected subagent window: %+v", activity)
						}
						return true
					}
				}
			}
			return false
		})
	if err != nil {
		t.Fatalf("no activity reached the %s row: %v", tool, err)
	}
	return c
}

// awaitReply polls call until ready accepts a reply's result or limit passes. The app-server
// answers a request it cannot serve at that moment with a complete JSON-RPC error (busy when the
// consent lock stays held past a second, consent_changed), which has no result to decode. So an
// unreadable reply means "not yet", and one still unreadable at the deadline is reported.
func awaitReply[T any](limit time.Duration, call func() map[string]json.RawMessage, ready func(wire.Envelope[T]) bool) error {
	deadline := time.Now().Add(limit)
	for {
		reply := call()
		var envelope wire.Envelope[T]
		err := json.Unmarshal(reply["result"], &envelope)
		if err == nil && ready(envelope) {
			return nil
		}
		if !time.Now().Before(deadline) {
			if err != nil {
				return fmt.Errorf("decode result: %w (result: %s, RPC error: %s)", err, reply["result"], reply["error"])
			}
			return fmt.Errorf("not seen within %s, last result: %s", limit, reply["result"])
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// The app-server's busy reply is complete and has no result, so polling goes on. A reply that
// stays unreadable, or an awaited value that never shows, still fails at the deadline.
func TestAwaitReplyKeepsPollingPastAnErrorReply(t *testing.T) {
	busy := map[string]json.RawMessage{"error": json.RawMessage(`{"code":-32013,"message":"busy"}`)}
	result := func(raw string) map[string]json.RawMessage {
		return map[string]json.RawMessage{"result": json.RawMessage(raw)}
	}
	replies := []map[string]json.RawMessage{busy, result(`{"data":1}`), result(`{"data":2}`)}
	calls := 0
	if err := awaitReply(time.Minute, func() map[string]json.RawMessage { calls++; return replies[calls-1] },
		func(e wire.Envelope[int]) bool { return e.Data == 2 }); err != nil || calls != 3 {
		t.Fatalf("busy, not yet, shown: calls = %d, err = %v", calls, err)
	}
	for name, c := range map[string]struct {
		reply map[string]json.RawMessage
		want  []string
	}{
		"still busy":       {busy, []string{"unexpected end of JSON input", `"message":"busy"`}},
		"malformed result": {result(`{"data":"two"}`), []string{"cannot unmarshal string", `{"data":"two"}`}},
		"never shown":      {result(`{"data":1}`), []string{"not seen", `{"data":1}`}},
	} {
		err := awaitReply(0, func() map[string]json.RawMessage { return c.reply },
			func(e wire.Envelope[int]) bool { return e.Data == 2 })
		for _, want := range c.want {
			if err == nil || !strings.Contains(err.Error(), want) {
				t.Errorf("%s: err = %v, want %q", name, err, want)
			}
		}
	}
}

func buildObserverBinary(t *testing.T) string {
	t.Helper()
	binary := filepath.Join(t.TempDir(), "modelplan")
	if raw, err := exec.Command("go", "build", "-buildvcs=false", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, raw)
	}
	return binary
}

func writeObserved(t *testing.T, path string, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

// Codex: the recorded account reading plus a rollout waiting for a tool.
func TestAppServerCodexActivityReachesTheAccountRow(t *testing.T) {
	home := setupQueryHome(t)
	binary := buildObserverBinary(t)
	now := time.Now().UTC()
	state, _ := consent.Current()
	used := 30.0
	writeObserved(t, filepath.Join(home, "cache", "observed", "codex-account.json"), map[string]any{
		"admission": state.CaptureStamp(consent.ScopeCodexRuntimeUsage), "schemaVersion": 1, "observedAt": now, "status": "ok",
		"subscriptionRef": "0123456789abcdef",
		"windows":         []map[string]any{{"kind": "five_hour", "windowMinutes": 300, "usedPercent": used, "resetsAt": now.Add(time.Hour), "observedAt": now}},
	})
	rollout := filepath.Join(home, ".codex", "sessions", "2026", "11", "07", "rollout-synthetic.jsonl")
	if err := os.MkdirAll(filepath.Dir(rollout), 0o700); err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Format(time.RFC3339Nano)
	lines := fmt.Sprintf(`{"timestamp":%[1]q,"type":"event_msg","payload":{"type":"task_started"}}
{"timestamp":%[1]q,"type":"turn_context","payload":{"model":"gpt-5.5","effort":"high"}}
{"timestamp":%[1]q,"type":"response_item","payload":{"type":"function_call"}}
`, at)
	if err := os.WriteFile(rollout, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	client := waitForActivity(t, binary, "codex", "tool")
	checkTurn := func(phase, want string) {
		t.Helper()
		err := awaitReply(8*time.Second, func() map[string]json.RawMessage { return client.call("cockpit/query", map[string]any{}) },
			func(envelope wire.Envelope[wire.CockpitData]) bool {
				data := envelope.Data
				for _, row := range data.Projection.Rows {
					if row.ID != "codex" {
						continue
					}
					for _, account := range row.Accounts {
						for _, a := range account.Activity {
							if string(a.Phase) != phase || data.Details == nil {
								continue
							}
							for _, session := range data.Details.Sessions {
								if session.SessionRef == a.SessionRef && session.SubscriptionRef != nil &&
									*session.SubscriptionRef == a.SubscriptionRef && session.State == want {
									return true
								}
							}
						}
					}
				}
				return false
			})
		if err != nil {
			t.Fatalf("Codex cockpit did not display the account activity as %s: %v", want, err)
		}
	}
	checkTurn("tool", "running")
	ended := time.Now().UTC().Format(time.RFC3339Nano)
	complete := fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"task_complete"}}`+"\n", ended)
	if err := os.WriteFile(rollout, []byte(lines+complete), 0600); err != nil {
		t.Fatal(err)
	}
	checkTurn("finished", "idle")
}

// ZCode: its ledger has no account, so a turn binds to the configured key's recorded reading.
func TestAppServerZCodeActivityReachesTheAccountRow(t *testing.T) {
	home := setupQueryHome(t)
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	providers := filepath.Join(home, ".zcode", "v2", "provider_config.json")
	if err := os.MkdirAll(filepath.Dir(providers), 0o700); err != nil {
		t.Fatal(err)
	}
	config := `{"schemaVersion":1,"config":{"providerConfigRules":{"providerRules":[{"providerId":"glm-plan","templateId":"zai-api","enabled":true,"config":{"access":{"type":"zhipu-coding-plan-api-key","apiKey":"synthetic-canary"}}}]},"modelConfigRules":{"providerModelRules":[],"manualProviderModelRules":[]},"defaultModelSelection":{"providerId":"glm-plan","modelId":"glm-5"}}}`
	if err := os.WriteFile(providers, []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	binary := buildObserverBinary(t)
	cache := filepath.Join(home, "cache")
	grant, ok := quota.ProductionPathsWithAdmission(cache, version, consent.Capture()).ReaderAccessGrant("zai")
	if !ok || grant.ConfigSource == nil {
		t.Skip("ZCode route not admitted by this profile")
	}
	now := time.Now().UTC()
	used := 25.0
	good := map[string]any{"admission": grant.Admission, "provider": "zai", "source": "api", "status": "ok", "region": "global", "observedAt": now, "subscriptionRef": "fedcba9876543210",
		"windows": []map[string]any{{"kind": "five_hour", "windowMinutes": 300, "usedPercent": used, "resetsAt": now.Add(time.Hour), "observedAt": now}}}
	generation := fmt.Sprintf("%x", sha256.Sum256([]byte("modelplan/consent/"+grant.Generation)))
	writeObserved(t, filepath.Join(cache, "observed", "zai-config-v1.json"), map[string]any{"schemaVersion": 1, "attemptAt": now, "nextAt": now.Add(time.Hour), "availability": "ok",
		"loginGeneration": generation, "goodGeneration": generation, "lastGood": good})
	writeObserved(t, filepath.Join(cache, "observed", "native.json"), map[string]any{"schemaVersion": 1, "observedAt": now, "providers": []any{good}})
	log := filepath.Join(home, ".zcode", "cli", "log", "synthetic.jsonl")
	if err := os.MkdirAll(filepath.Dir(log), 0o700); err != nil {
		t.Fatal(err)
	}
	// b11-owner-4 (Pulse AgentActivity.swift:904): ZCode's turns are the GLM plan's only while its main
	// model's provider names a Z.ai or BigModel endpoint.
	cliConfig := `{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":"https://api.z.ai/api/coding/paas/v4"}}}}`
	if err := os.WriteFile(filepath.Join(home, ".zcode", "cli", "config.json"), []byte(cliConfig), 0o600); err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Format(time.RFC3339Nano)
	if err := os.WriteFile(log, []byte(fmt.Sprintf(`{"timestamp":%q,"event":"turn.started","sessionId":"synthetic","turnId":"a"}`+"\n", at)), 0o600); err != nil {
		t.Fatal(err)
	}
	waitForActivity(t, binary, "zai", "model")
}
