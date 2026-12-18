// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// D563 (D507 amendment, owner 2026-12-04): the Codex routes replay through the same displayed row as the
// pilot routes. The case gives Codex's saved sign-in (auth.json, tokens replaced by fake JWTs built here),
// the newest session log, the wham/usage answer and what the fake `codex app-server` answers; each step is a
// scheduled refresh (RefreshCodexAccount, the engine's own entry) followed by the report the app server reads.

type replayAppServer struct {
	Version    string `json:"version"`
	Initialize string `json:"initialize"`
	RateLimits string `json:"rateLimits"`
}

// replayCodexTokenCanary ends every fake token: the no_text check proves it never reaches the cache or the row.
const replayCodexTokenCanary = "sig-REPLAY-TOKEN-CANARY"

// replayCodexJWT expands a "<jwt exp=<offset>>" or "<jwt email>" placeholder into a fake token.
func replayCodexJWT(t *testing.T, placeholder string, clock time.Time) string {
	t.Helper()
	claims := map[string]any{"email": "someone@example.com"}
	if rest, ok := strings.CutPrefix(placeholder, "<jwt exp="); ok {
		d, err := time.ParseDuration(strings.TrimSuffix(rest, ">"))
		if err != nil {
			t.Fatalf("placeholder %q: %v", placeholder, err)
		}
		claims = map[string]any{"exp": clock.Add(d).Unix(), "https://api.openai.com/auth": map[string]any{"chatgpt_account_id": "acct-canary-id"}}
	} else if placeholder != "<jwt email>" {
		t.Fatalf("unknown placeholder %q", placeholder)
	}
	b, _ := json.Marshal(claims)
	enc := base64.RawURLEncoding.EncodeToString
	return enc([]byte(`{"alg":"none"}`)) + "." + enc(b) + "." + replayCodexTokenCanary
}

func replayExpandJWTs(t *testing.T, v any, clock time.Time) any {
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, e := range x {
			out[k] = replayExpandJWTs(t, e, clock)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i := range x {
			out[i] = replayExpandJWTs(t, x[i], clock)
		}
		return out
	case string:
		if strings.HasPrefix(x, "<jwt") {
			return replayCodexJWT(t, x, clock)
		}
	}
	return v
}

// replayCodexAppServer writes a fake codex that records each JSON-RPC method it is asked and answers
// initialize, account/rateLimits/read, account/read and model/list.
func replayCodexAppServer(t *testing.T, a *replayAppServer) (bin, calls string) {
	t.Helper()
	dir := t.TempDir()
	bin, calls = filepath.Join(dir, "codex"), filepath.Join(dir, "calls")
	for _, line := range []string{a.Initialize, a.RateLimits} {
		if strings.ContainsAny(line, "'\n") {
			t.Fatal("app-server answers are single-line and carry no single quote")
		}
	}
	script := "#!/bin/sh\n[ \"$1\" = --version ] && { echo 'codex-cli " + a.Version + "'; exit 0; }\n[ \"$1\" = app-server ] || exit 2\n" +
		"while IFS= read -r line; do\n" +
		"  printf '%s' \"$line\" | sed -n 's/.*\"method\":\"\\([^\"]*\\)\".*/\\1/p' >> '" + calls + "'\n" +
		"  case \"$line\" in\n" +
		"    *'\"id\":1,'*) echo '" + a.Initialize + "' ;;\n" +
		"    *'\"method\":\"account/rateLimits/read\"'*) echo '" + a.RateLimits + "' ;;\n" +
		"    *'\"method\":\"account/read\"'*) echo '{\"id\":3,\"result\":{\"account\":null}}' ;;\n" +
		"    *'\"method\":\"model/list\"'*) echo \"$line\" | sed -n 's/.*\"id\":\\([0-9]*\\).*/{\"id\":\\1,\"result\":{\"data\":[],\"nextCursor\":null}}/p' ;;\n" +
		"  esac\ndone\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, calls
}

func replayCodex(t *testing.T, c replayCase, clock time.Time) map[string]replayObservation {
	isolateHome(t)
	home, _ := os.UserHomeDir()
	codexHome := filepath.Join(home, ".codex")
	t.Setenv("CODEX_HOME", codexHome)
	in := c.Synthetic
	if in.AppServer == nil || in.Files["auth"] == nil || in.Responses["wham/usage"] == nil {
		t.Fatal("a Codex case needs the auth file, the wham/usage answer and the app-server's answers")
	}
	// Codex's saved sign-in, in the captured shape.
	auth, _ := json.Marshal(replayExpandJWTs(t, in.Files["auth"], clock))
	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(codexHome, "auth.json"), auth, 0o600); err != nil {
		t.Fatal(err)
	}
	if shape, ok := c.Capture.Shapes["auth"]; ok {
		replayMustMatchShape(t, "auth", shape, auth, clock)
	}
	// The newest session log: one token_count line at its own timestamp.
	if logLine, ok := in.Files["sessions"]; ok {
		line, _ := json.Marshal(logLine)
		if shape, ok := c.Capture.Shapes["sessions"]; ok {
			replayMustMatchShape(t, "sessions", shape, line, clock)
		}
		var head struct {
			Timestamp time.Time `json:"timestamp"`
		}
		if err := json.Unmarshal(line, &head); err != nil || head.Timestamp.IsZero() {
			t.Fatalf("session log line needs a timestamp: %v", err)
		}
		at := head.Timestamp
		day := filepath.Join(codexHome, "sessions", at.Format("2006"), at.Format("01"), at.Format("02"))
		if err := os.MkdirAll(day, 0o700); err != nil {
			t.Fatal(err)
		}
		p := filepath.Join(day, "rollout-"+at.UTC().Format("2006-01-02T15-04-05")+"-replay.jsonl")
		if err := os.WriteFile(p, append(line, '\n'), 0o600); err != nil {
			t.Fatal(err)
		}
		_ = os.Chtimes(p, at, at)
	}
	usage, _ := json.Marshal(in.Responses["wham/usage"])
	var usageCalls, status atomic.Int32
	status.Store(200)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/backend-api/wham/usage" {
			w.WriteHeader(404) // reset cards unknown: they never fail the reading
			return
		}
		usageCalls.Add(1)
		code := int(status.Load())
		w.WriteHeader(code)
		if code == 200 {
			_, _ = w.Write(usage)
		}
	}))
	t.Cleanup(srv.Close)
	old := nativeClient
	t.Cleanup(func() { nativeClient = old })
	nativeClient = readerFixtureClient(t, srv, "chatgpt.com")
	bin, calls := replayCodexAppServer(t, in.AppServer)
	p := nativePaths(t)
	p.CodexHome = codexHome
	seen := map[string]replayObservation{}
	for _, s := range c.Steps {
		at := replayAt(t, clock, s.At)
		var actionErr error
		switch s.Do {
		case "refresh":
			status.Store(int32(s.Status))
			actionErr = RefreshCodexAccount(context.Background(), p.Cache, bin, at)
		default:
			t.Fatalf("step %s: unknown action %q", s.ID, s.Do)
		}
		show := at
		if s.Show != "" {
			show = replayAt(t, clock, s.Show)
		}
		r := Read(p, show)
		var src SourceStatus
		for _, x := range r.Sources {
			if x.Source == "codex" {
				src = x
			}
		}
		methods, _ := os.ReadFile(calls)
		var saved struct {
			Route string `json:"route"`
		}
		if b, err := os.ReadFile(accountPath(p.Cache)); err == nil {
			_ = json.Unmarshal(b, &saved)
		}
		seen[s.ID] = replayObservation{actionErr: actionErr, report: r, source: src, account: replayAccount(r, "codex"),
			row: replayRow(t, r, "codex", show), requests: int(usageCalls.Load()), cache: p.Cache,
			runtimeReads: strings.Count(string(methods), "account/rateLimits/read"), route: saved.Route, at: at}
	}
	return seen
}
