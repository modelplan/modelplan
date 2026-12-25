// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

const endpointRef = "0123456789abcdef"

// endpointHome is an observer home with one signed-in Claude account and a ledger that has been
// recording for an hour of one local day.
type endpointHome struct {
	*observerHome
	now time.Time
}

func newEndpointHome(t *testing.T) endpointHome {
	t.Helper()
	h := endpointHome{newObserverHome(t), time.Now().UTC().Truncate(time.Second)}
	zone := time.Local // noon, so that every turn below falls on one local day
	time.Local = time.FixedZone("noon", (12-h.now.Hour())*3600)
	t.Cleanup(func() { time.Local = zone })
	h.accountCaches("", endpointRef, h.now)
	since := h.now.Add(-time.Hour).Format(time.RFC3339)
	h.write(speed.PerfPath(h.st.Dir), fmt.Sprintf(`{"schemaVersion":%d,"since":%q,"rows":[],"files":{},"sessions":[]}`, speed.LedgerSchema, since), h.now.Add(-time.Hour))
	return h
}

// route is the line Claude Code writes before a turn when it records which endpoint it talks to.
func route(provider string) string {
	return fmt.Sprintf(`{"type":"api-request-route","provider":%q,"credential":"token","sessionId":"s"}`+"\n", provider)
}

// reply is one finished turn that used 100 input and out output tokens.
func reply(id, model string, at time.Time, out int) string {
	stamp := func(t time.Time) string { return t.Format(time.RFC3339Nano) }
	return fmt.Sprintf(`{"type":"user","sessionId":"s","message":{"role":"user","content":"hi"},"timestamp":%q}
{"type":"assistant","sessionId":"s","requestId":%q,"message":{"id":%q,"model":%q,"role":"assistant","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":%d,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}},"timestamp":%q}
`, stamp(at.Add(-5*time.Second)), "r-"+id, "m-"+id, model, out, stamp(at))
}

func (h endpointHome) transcript(session string) string {
	return filepath.Join(h.claude, "projects", "p", session+".jsonl")
}

// append adds to a session's transcript, last written at.
func (h endpointHome) append(session, body string, at time.Time) {
	h.t.Helper()
	old, _ := os.ReadFile(h.transcript(session))
	h.write(h.transcript(session), string(old)+body, at)
}

func (h endpointHome) observe(at time.Time) {
	h.t.Helper()
	if got := observeClaudeSpeed(h.st, at); got != appserver.ObserveRan {
		h.t.Fatalf("observer: %v", got)
	}
}

type accountUse struct {
	tokens, today int64 // the account's token sum of today, in the usage page and in its Today figure
	model         string
	sessions      int
	total         int64 // every session, whoever it belongs to
}

// use reads what the history surfaces show for the signed-in account.
func (h endpointHome) use(at time.Time) accountUse {
	h.t.Helper()
	l, ok := speed.LoadPerf(h.st.Dir)
	view := speed.PerfView{Ledger: l, OK: ok, Recording: true, Now: at}.Admitted(consent.Capture())
	w := view.UsageCappedWithProjectScopes(nil, speed.RankCap, func(ref string) bool { return ref == endpointRef }).Today
	got := accountUse{total: w.Total.Total}
	for _, b := range w.Bindings {
		if b.SubscriptionRef == endpointRef {
			got.tokens += b.Tokens.Total
			got.sessions += b.Sessions
		}
	}
	for _, scope := range w.ProjectScopes {
		best := int64(-1)
		for k, m := range scope.Models {
			if m.Tokens > best {
				best, got.model = m.Tokens, k.Model
			}
		}
	}
	account := quota.Account{Source: "claude-code", Subscription: &quota.Binding{Ref: endpointRef, Status: "verified", ObservedAt: at}}
	for _, today := range appserver.CockpitTodayTotals([]quota.Account{account}, view) {
		if today.TotalTokens != nil {
			got.today += *today.TotalTokens
		}
	}
	return got
}

// Issue 3290: the account's tokens and main model hold only what ran on Claude's own endpoint.
func TestSessionOnACustomEndpointIsNotTheClaudeAccounts(t *testing.T) {
	h := newEndpointHome(t)
	h.append("own", route("anthropic")+reply("own", "claude-opus-5-5", h.now.Add(-3*time.Minute), 50), h.now.Add(-3*time.Minute))
	h.append("glm", route("customEndpoint")+reply("glm", "glm-5.3", h.now.Add(-2*time.Minute), 9000), h.now.Add(-2*time.Minute))
	h.observe(h.now)
	if got, want := h.use(h.now), (accountUse{tokens: 150, today: 150, model: "claude-opus-5-5", sessions: 1, total: 9250}); got != want {
		t.Fatalf("the account's use\ngot  %+v\nwant %+v", got, want)
	}
}

// seen writes the account snapshot as the status line leaves it: the sessions and the endpoint each ran on.
func (h endpointHome) seen(at time.Time, sessions map[string]string) {
	h.t.Helper()
	var list []map[string]any
	for id, endpoint := range sessions {
		harness := map[string]any{"model": "m"}
		if endpoint != "" {
			harness["endpoint"] = endpoint
		}
		ranOn := speed.ClaudeEndpointOwn
		if endpoint != "" {
			ranOn = speed.ClaudeEndpointOther
		}
		list = append(list, map[string]any{"sessionKey": quota.SessionKey(id), "observedAt": at, "harness": harness, "ranOn": ranOn})
	}
	h.write(filepath.Join(h.st.Dir, "observed", "claude-code.json"), string(publicationJSON(h.t, map[string]any{"schemaVersion": 1, "observedAt": at,
		"identity": map[string]any{"subscriptionRef": endpointRef, "observedAt": at}, "sessions": list})), at)
}

// History that records no endpoint is the account's only when the status line saw the session on
// Claude's own; otherwise nothing is assumed, whatever the model is called.
func TestHistoryWithoutAnEndpointIsNotGuessed(t *testing.T) {
	h := newEndpointHome(t)
	at := h.now.Add(-2 * time.Minute)
	h.seen(at, map[string]string{"own": "", "gateway": "https://gateway.example"})
	h.append("own", reply("own", "claude-opus-5-5", at, 50), at)
	h.append("gateway", reply("gateway", "claude-opus-5-5", at, 700), at)
	h.append("unseen", reply("unseen", "claude-opus-5-5", at, 8000), at)
	h.observe(h.now)
	if got, want := h.use(h.now), (accountUse{tokens: 150, today: 150, model: "claude-opus-5-5", sessions: 1, total: 9050}); got != want {
		t.Fatalf("the account's use\ngot  %+v\nwant %+v", got, want)
	}
}

// The line that names the endpoint can lie before the part a later read starts from.
func TestEndpointIsKeptBetweenReads(t *testing.T) {
	h := newEndpointHome(t)
	first, second := h.now.Add(-4*time.Minute), h.now.Add(-2*time.Minute)
	h.append("own", route("anthropic")+reply("own-1", "claude-opus-5-5", first, 50), first)
	h.append("glm", route("customEndpoint")+reply("glm-1", "glm-5.3", first, 9000), first)
	h.observe(first.Add(time.Minute))
	h.append("own", reply("own-2", "claude-opus-5-5", second, 60), second)
	h.append("glm", reply("glm-2", "glm-5.3", second, 9000), second)
	h.observe(h.now)
	if got, want := h.use(h.now), (accountUse{tokens: 310, today: 310, model: "claude-opus-5-5", sessions: 1, total: 18510}); got != want {
		t.Fatalf("the account's use\ngot  %+v\nwant %+v", got, want)
	}
}

// A session resumed on another endpoint did not all run on Claude's own, so none of it is filed.
func TestSessionResumedOnACustomEndpointLeavesTheAccount(t *testing.T) {
	h := newEndpointHome(t)
	first, second := h.now.Add(-4*time.Minute), h.now.Add(-2*time.Minute)
	h.append("s", route("anthropic")+reply("s-1", "claude-opus-5-5", first, 50), first)
	h.observe(first.Add(time.Minute))
	if got := h.use(first.Add(time.Minute)); got.tokens != 150 {
		t.Fatalf("before the switch: %+v", got)
	}
	h.append("s", route("customEndpoint")+reply("s-2", "glm-5.3", second, 9000), second)
	h.observe(h.now)
	if got, want := h.use(h.now), (accountUse{total: 9250}); got != want {
		t.Fatalf("after the switch\ngot  %+v\nwant %+v", got, want)
	}
}

// A ledger an earlier version wrote has both sessions under the account and no endpoint in its
// cursors. The next observation takes the custom one off, with no new turn in either.
func TestSessionFiledByAnEarlierVersionIsRepaired(t *testing.T) {
	h := newEndpointHome(t)
	at := h.now.Add(-2 * time.Minute)
	h.append("own", route("anthropic")+reply("own", "claude-opus-5-5", at, 50), at)
	h.append("glm", route("customEndpoint")+reply("glm", "glm-5.3", at, 9000), at)
	h.observe(h.now)
	l, ok := speed.LoadPerf(h.st.Dir)
	if !ok || len(l.Sessions) != 2 {
		t.Fatalf("ledger: ok %v, %d sessions", ok, len(l.Sessions))
	}
	for i := range l.Sessions {
		s := &l.Sessions[i]
		s.SubscriptionRef, s.Unbound, s.BindingReason, s.Endpoint = endpointRef, false, "", ""
	}
	for key, c := range l.Files {
		c.Endpoint = ""
		l.Files[key] = c
	}
	h.write(speed.PerfPath(h.st.Dir), string(l.Encode(h.now)), h.now)
	if got := h.use(h.now); got.tokens != 9250 {
		t.Fatalf("the earlier version's ledger: %+v", got)
	}
	h.observe(h.now)
	if got, want := h.use(h.now), (accountUse{tokens: 150, today: 150, model: "claude-opus-5-5", sessions: 1, total: 9250}); got != want {
		t.Fatalf("the account's use\ngot  %+v\nwant %+v", got, want)
	}
}

// The first turn of a session is only in the live list until it ends.
func TestLiveSessionOnACustomEndpointHasNoAccount(t *testing.T) {
	h := newEndpointHome(t)
	at := h.now.Add(-time.Minute)
	for session, provider := range map[string]string{"own": "anthropic", "glm": "customEndpoint", "silent": ""} {
		body := reply(session, "model-"+session, at, 50)
		body = strings.Replace(body, `"stop_reason":"end_turn"`, `"stop_reason":"tool_use"`, 1)
		if provider != "" {
			body = route(provider) + body
		}
		h.append(session, body, at)
	}
	if got := observeLiveLogs(h.st, "", func() map[string]string { return cachedSubscriptions(h.st, h.now) }, h.now, observeIndex{}); got != appserver.ObserveRan {
		t.Fatalf("live observer: %v", got)
	}
	l, _ := speed.LoadPerf(h.st.Dir)
	got := map[string]string{}
	for _, r := range l.Live {
		got[r.Model] = r.SubscriptionRef
	}
	if want := (map[string]string{"model-own": endpointRef, "model-glm": "", "model-silent": ""}); !maps.Equal(got, want) {
		t.Fatalf("live accounts: got %v, want %v", got, want)
	}
}

// The status line and the prompt hook run inside the session's environment.
func TestClaudeProcessEndpointFollowsTheSessionsEnvironment(t *testing.T) {
	for _, tc := range []struct {
		name, value string
		want        speed.ClaudeEndpoint
	}{
		{"ANTHROPIC_BASE_URL", "", speed.ClaudeEndpointOwn},
		{"ANTHROPIC_BASE_URL", "https://api.anthropic.com/", speed.ClaudeEndpointOwn},
		{"ANTHROPIC_BASE_URL", "https://api.z.ai/api/anthropic", speed.ClaudeEndpointOther},
		{"ANTHROPIC_BASE_URL", "http://my_proxy:4000", speed.ClaudeEndpointOther},
		{"ANTHROPIC_BASE_URL", "not a url", speed.ClaudeEndpointOther},
		{"CLAUDE_CODE_USE_BEDROCK", "1", speed.ClaudeEndpointOther},
		{"CLAUDE_CODE_USE_BEDROCK", "0", speed.ClaudeEndpointOwn},
	} {
		t.Run(tc.name+"="+tc.value, func(t *testing.T) {
			for _, name := range []string{"ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
				t.Setenv(name, "")
			}
			t.Setenv(tc.name, tc.value)
			if got := quota.ClaudeProcessEndpoint(); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

// Through the status line, whose environment names the endpoint an older transcript does not.
func TestStatusLineFilesOnlySessionsOnClaudesEndpoint(t *testing.T) {
	h := newEndpointHome(t)
	h.write(filepath.Join(h.claude, ".claude.json"), `{"oauthAccount":{"accountUuid":"11111111-2222-4333-8444-555555555555","organizationUuid":"66666666-7777-4888-8999-000000000000"}}`, h.now)
	at := h.now.Add(-2 * time.Minute)
	for _, s := range []struct{ id, model, base string }{{"own", "claude-opus-5-5", ""}, {"glm", "glm-5.3", "https://api.z.ai/api/anthropic"}} {
		t.Setenv("ANTHROPIC_BASE_URL", s.base)
		h.append(s.id, reply(s.id, s.model, at, 50), at)
		in := publicationJSON(t, map[string]any{"session_id": s.id, "transcript_path": h.transcript(s.id), "model": map[string]string{"id": s.model}})
		if code := run([]string{"statusline", "--record-only", "--offline"}, bytes.NewReader(in), io.Discard, io.Discard); code != 0 {
			t.Fatalf("status line exit %d", code)
		}
		_ = os.Chtimes(speed.Path(h.st.Dir), at, at) // the status line reads a transcript at most every 15 s
	}
	ref := quota.ClaudeSubscription(h.st.Dir)
	l, _ := speed.LoadPerf(h.st.Dir)
	got := map[string]string{}
	for _, s := range l.Sessions {
		got[s.Days[0].Model] = s.SubscriptionRef
	}
	if want := (map[string]string{"claude-opus-5-5": ref, "glm-5.3": ""}); ref == "" || !maps.Equal(got, want) {
		t.Fatalf("accounts: got %v, want %v", got, want)
	}
}

// A subagent's log names no endpoint: it ran where its session did.
func TestLiveSubagentFollowsItsSessionsEndpoint(t *testing.T) {
	h := newEndpointHome(t)
	at := h.now.Add(-time.Minute)
	for session, provider := range map[string]string{"own": "anthropic", "glm": "customEndpoint"} {
		h.append(session, route(provider)+reply(session, "model-"+session, at, 50), at)
		agent := strings.ReplaceAll(reply(session+"-agent", "agent-"+session, at, 50), `"sessionId":"s"`, `"sessionId":"s","isSidechain":true`)
		h.append(filepath.Join(session, "subagents", "agent-1"), agent, at)
	}
	h.observe(h.now)
	if got := observeLiveLogs(h.st, "", func() map[string]string { return cachedSubscriptions(h.st, h.now) }, h.now, observeIndex{}); got != appserver.ObserveRan {
		t.Fatalf("live observer: %v", got)
	}
	l, _ := speed.LoadPerf(h.st.Dir)
	got := map[string]string{}
	for _, r := range l.Live {
		got[r.Model] = r.SubscriptionRef
	}
	if want := (map[string]string{"model-own": endpointRef, "agent-own": endpointRef, "model-glm": "", "agent-glm": ""}); !maps.Equal(got, want) {
		t.Fatalf("live accounts: got %v, want %v", got, want)
	}
}

// The app reads what the status line saw, after the session's environment is gone. An empty endpoint
// in the snapshot is no proof of Claude's own: a cloud provider or an address that cannot be reduced
// to scheme, host and path leaves it empty too.
func TestAppFollowsTheStatusLinesVerdictOnTheEndpoint(t *testing.T) {
	for _, tc := range []struct {
		name, value string
		own         bool
	}{
		{"ANTHROPIC_BASE_URL", "", true},
		{"ANTHROPIC_BASE_URL", "https://api.anthropic.com", true},
		{"CLAUDE_CODE_USE_BEDROCK", "1", false},
		{"CLAUDE_CODE_USE_VERTEX", "1", false},
		{"CLAUDE_CODE_USE_FOUNDRY", "1", false},
		{"ANTHROPIC_BASE_URL", "http://my_proxy:4000", false},
		{"ANTHROPIC_BASE_URL", "not a url", false},
	} {
		t.Run(tc.name+"="+tc.value, func(t *testing.T) {
			h := newEndpointHome(t)
			for _, name := range []string{"ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
				t.Setenv(name, "")
			}
			h.write(filepath.Join(h.claude, ".claude.json"), `{"oauthAccount":{"accountUuid":"11111111-2222-4333-8444-555555555555","organizationUuid":"66666666-7777-4888-8999-000000000000"}}`, h.now)
			at := h.now.Add(-2 * time.Second) // not idle yet, so the status line leaves the turn to the app
			h.append("s", reply("s", "claude-opus-5-5", at, 50), at)
			t.Setenv(tc.name, tc.value)
			in := publicationJSON(t, map[string]any{"session_id": "s", "transcript_path": h.transcript("s"), "model": map[string]string{"id": "claude-opus-5-5"}})
			if code := run([]string{"statusline", "--record-only", "--offline"}, bytes.NewReader(in), io.Discard, io.Discard); code != 0 {
				t.Fatalf("status line exit %d", code)
			}
			t.Setenv(tc.name, "")
			ref := quota.ClaudeSubscription(h.st.Dir)
			if l, _ := speed.LoadPerf(h.st.Dir); ref == "" || len(l.Sessions) != 0 {
				t.Fatalf("before the app reads: account %q, %d sessions", ref, len(l.Sessions))
			}
			want := ""
			if tc.own {
				want = ref
			}
			idle := h.now.Add(time.Minute)
			live := func(when string) {
				t.Helper()
				if got := observeLiveLogs(h.st, "", func() map[string]string { return cachedSubscriptions(h.st, idle) }, idle, observeIndex{}); got != appserver.ObserveRan {
					t.Fatalf("live observer: %v", got)
				}
				if l, _ := speed.LoadPerf(h.st.Dir); len(l.Live) != 1 || l.Live[0].SubscriptionRef != want {
					t.Fatalf("live record %s: %+v, want account %q", when, l.Live, want)
				}
			}
			live("before the session is recorded")
			h.observe(idle)
			if l, _ := speed.LoadPerf(h.st.Dir); len(l.Sessions) != 1 || l.Sessions[0].SubscriptionRef != want {
				t.Fatalf("session: %+v, want account %q", l.Sessions, want)
			}
			live("after the session is recorded")
		})
	}
}

// A snapshot entry an earlier version wrote names no verdict, so it proves nothing.
func TestSnapshotWithoutAVerdictIsNotGuessed(t *testing.T) {
	h := newEndpointHome(t)
	at := h.now.Add(-2 * time.Minute)
	h.write(filepath.Join(h.st.Dir, "observed", "claude-code.json"), string(publicationJSON(t, map[string]any{"schemaVersion": 1, "observedAt": at,
		"identity": map[string]any{"subscriptionRef": endpointRef, "observedAt": at}, "sessionKey": quota.SessionKey("s"), "harness": map[string]any{"model": "m"},
		"sessions": []map[string]any{{"sessionKey": quota.SessionKey("s"), "observedAt": at, "harness": map[string]any{"model": "m"}}}})), at)
	h.append("s", reply("s", "claude-opus-5-5", at, 50), at)
	h.observe(h.now)
	if got, want := h.use(h.now), (accountUse{total: 150}); got != want {
		t.Fatalf("the account's use\ngot  %+v\nwant %+v", got, want)
	}
}

// Seen elsewhere once, a session stays elsewhere: a turn from then may still be unread.
func TestVerdictElsewhereOutlastsAReturnToClaudesEndpoint(t *testing.T) {
	cache, now := t.TempDir(), time.Now().UTC()
	in := quota.StatuslineInput{SessionID: "s"}
	in.Model.ID = "claude-opus-5-5"
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	if err := os.WriteFile(filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), ".claude.json"), []byte(`{"oauthAccount":{"accountUuid":"synthetic-account","organizationUuid":"synthetic-org"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for i, ranOn := range []speed.ClaudeEndpoint{speed.ClaudeEndpointOwn, speed.ClaudeEndpointOther, speed.ClaudeEndpointOwn} {
		in.RanOn = ranOn
		if err := quota.RecordClaudeCode(cache, in, now.Add(time.Duration(i)*time.Second)); err != nil {
			t.Fatal(err)
		}
		want := speed.ClaudeEndpointOther
		if i == 0 {
			want = speed.ClaudeEndpointOwn
		}
		if got := quota.ClaudeSessionEndpoint(cache, "/p/s.jsonl"); got != want {
			t.Fatalf("sighting %d: got %q, want %q", i, got, want)
		}
	}
}

// A turn that ran on a custom endpoint and was not read there is read after the session was resumed on
// Claude's own. What the status line saw then wins over the environment of the reader now.
func TestUnreadTurnElsewhereIsNotFiledAfterAResume(t *testing.T) {
	for _, reader := range []string{"status line", "prompt hook"} {
		for base, want := range map[string]speed.ClaudeEndpoint{"https://api.z.ai/api/anthropic": speed.ClaudeEndpointOther, "": speed.ClaudeEndpointUnknown} {
			t.Run(reader+" after "+base, func(t *testing.T) {
				h := newEndpointHome(t)
				for _, name := range []string{"CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
					t.Setenv(name, "")
				}
				h.write(filepath.Join(h.claude, ".claude.json"), `{"oauthAccount":{"accountUuid":"11111111-2222-4333-8444-555555555555","organizationUuid":"66666666-7777-4888-8999-000000000000"}}`, h.now)
				in := publicationJSON(t, map[string]any{"session_id": "s", "transcript_path": h.transcript("s"), "hook_event_name": "UserPromptSubmit", "model": map[string]string{"id": "m"}})
				call := func(args ...string) {
					t.Helper()
					if code := run(append(args, "--offline"), bytes.NewReader(in), io.Discard, io.Discard); code != 0 {
						t.Fatalf("%v: exit %d", args, code)
					}
				}
				fresh, idle := h.now.Add(-2*time.Second), h.now.Add(-2*time.Minute)
				h.write(h.transcript("s"), reply("s", "glm-5.3", fresh, 50), fresh)
				t.Setenv("ANTHROPIC_BASE_URL", base)
				call("statusline", "--record-only")
				if l, _ := speed.LoadPerf(h.st.Dir); len(l.Sessions) != 0 {
					t.Fatalf("the turn was read before it was idle: %+v", l.Sessions)
				}
				// Time passes: the turn is idle, and the status line's reading gap is over.
				h.write(h.transcript("s"), reply("s", "glm-5.3", idle, 50), idle)
				if err := os.Chtimes(speed.Path(h.st.Dir), idle, idle); err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
				t.Setenv("ANTHROPIC_BASE_URL", "")
				if reader == "status line" {
					call("statusline", "--record-only")
				} else {
					call("advise", "--hook", "claude-code")
				}
				ref := quota.ClaudeSubscription(h.st.Dir)
				if ref == "" {
					t.Fatal("no signed-in account")
				}
				if want != speed.ClaudeEndpointUnknown {
					ref = ""
				}
				l, _ := speed.LoadPerf(h.st.Dir)
				if len(l.Sessions) != 1 || l.Sessions[0].SubscriptionRef != ref || l.Sessions[0].Endpoint != want {
					t.Fatalf("sessions %+v, want account %q, endpoint %q", l.Sessions, ref, want)
				}
			})
		}
	}
}
