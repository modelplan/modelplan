package quota

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
)

// Independently implemented from the official Copilot SDK's documented server RPC and
// wire contract (github/copilot-sdk, 538675843887643ce471c874a3a9870ebda3f6f4).
// Authentication stays with the installed runtime. No session, turn, login, token import,
// credential-file read/write, or inferred entitlement is needed.
type copilotAdapter struct{}

func init() { registerReaderAdapter(copilotAdapter{}) }

func (copilotAdapter) Detect(context.Context) adapterTarget {
	return adapterTarget{runtime: copilotBin()}
}

func (copilotAdapter) Vendor() string { return "copilot" }

func (copilotAdapter) Routes() []contract.Route {
	return []contract.Route{{Owner: "copilot", ID: "copilot.runtime", Permission: consent.ScopeCopilotRuntimeUsage, Priority: 1, BudgetGroup: "copilot.runtime"}}
}

func (copilotAdapter) DiagnosticRoute() string { return "stdio" }

var copilotReader = &nativeReader{Name: "GitHub Copilot", Regions: []string{"local"}, Collect: collectCopilot, Fetch: fetchCopilot}

func (copilotAdapter) Read() *nativeReader { return copilotReader }

func (copilotAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	return parseCopilot(raw, now)
}

const copilotProgram = "copilot"

func (copilotAdapter) programKind() string { return installedKind(copilotBin(), copilotProgram) }

var copilotBin = func() string {
	if p := os.Getenv("MODELPLAN_COPILOT"); p != "" && filepath.IsAbs(p) {
		return p
	}
	home, _ := os.UserHomeDir()
	return toolcli.Find(home, copilotProgram)
}

func fetchCopilot(ctx context.Context, _ *http.Client, _, _ string, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
	adapter := copilotAdapter{}
	bin := adapter.Detect(ctx).runtime
	if bin == "" {
		e.Error = copilotNext("not_detected")
		e.ErrorCode = "runtime_missing"
		return e
	}
	raw, models, err := askCopilotModels(ctx, bin)
	if err != nil {
		e.Error = err.Error()
		e.ErrorCode = errorCode(err)
		if errors.Is(err, toolcli.ErrRuntimeMissing) {
			e.Status = toolcli.RuntimeMissing
			e.Error = toolcli.RuntimeNextStep
		}
		return e
	}
	e = adapter.ParseWindows(raw, now)
	if e.Status == "ok" {
		e.ReportedModels = models
	}
	return e
}

func askCopilot(ctx context.Context, bin string) (json.RawMessage, error) {
	raw, _, err := askCopilotModels(ctx, bin)
	return raw, err
}

// copilotSignIn is who auth.getStatus named during one read. It stays in memory: only its keyed hash is stored.
type copilotSignIn struct {
	answered bool   // the runtime said that somebody is signed in
	account  string // host and login; "" when the answer names no login
}

type copilotSignInKey struct{}

func trackCopilotSignIn(ctx context.Context) (context.Context, *copilotSignIn) {
	who := &copilotSignIn{}
	return context.WithValue(ctx, copilotSignInKey{}, who), who
}

// noteCopilotSignIn records the sign-in for the caller that asked. GitHub logins and hosts ignore letter case.
func noteCopilotSignIn(ctx context.Context, host, login string) {
	who, ok := ctx.Value(copilotSignInKey{}).(*copilotSignIn)
	if !ok {
		return
	}
	who.answered = true
	if login = strings.ToLower(strings.TrimSpace(login)); login != "" {
		who.account = strings.ToLower(strings.TrimRight(strings.TrimSpace(host), "/")) + "\n" + login
	}
}

// askCopilotModels runs the quota read and, after it succeeds, the one extra D99 call (models.list) on the same
// headless process.
func askCopilotModels(ctx context.Context, bin string) (json.RawMessage, []string, error) {
	ctx, cancel := context.WithTimeout(ctx, nativeTimeout)
	defer cancel()
	cmd, err := toolcli.CommandContext(ctx, bin, "--headless", "--no-auto-update", "--stdio")
	if err != nil {
		return nil, nil, err
	}
	cmd.Stderr = io.Discard
	cmd.Env = copilotEnvironment(toolcli.Environment(os.Environ()))
	cmd.WaitDelay = time.Second
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, nil, errors.New("Copilot input unavailable")
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, errors.New("Copilot output unavailable")
	}
	stop, err := startRuntime(ctx, cmd, in, out)
	if err != nil {
		return nil, nil, codeError("runtime_missing", copilotNext("not_detected"))
	}
	defer func() {
		stop()
		_ = in.Close()
		_ = out.Close()
		_ = toolcli.Finish(cmd)
	}()
	raw, models, err := copilotRPC(ctx, out, in, true)
	if err == nil && len(raw) > 0 {
		// The quota answered: a deadline that expires during the optional models.list stage only costs the
		// models, never the quota reading (D99).
		return raw, models, nil
	}
	if ctx.Err() != nil {
		return nil, nil, codeError("timeout", "Copilot quota read timed out")
	}
	return raw, models, err
}

// Copilot uses Content-Length frames, not newline-delimited JSON. The allowlist here is
// deliberately tiny: the protocol handshake (or legacy ping), then account.getQuota.
func copilotQuotaRPC(out io.Reader, in io.Writer) (json.RawMessage, error) {
	raw, _, err := copilotRPC(context.Background(), out, in, false)
	return raw, err
}

// copilotRPC is copilotQuotaRPC plus, when withModels is set, the single D99 addition to the allowlist:
// models.list, asked only after account.getQuota answered, capped at 3 s, slugs only. Its failure, timeout
// or malformed reply gives no models and never fails the quota read.
func copilotRPC(ctx context.Context, out io.Reader, in io.Writer, withModels bool) (json.RawMessage, []string, error) {
	r := bufio.NewReader(io.LimitReader(out, 4*nativeMaxBody))
	call := func(id int, method string) (json.RawMessage, int, error) {
		body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": map[string]any{}})
		if _, err := fmt.Fprintf(runtimeWriter{ctx, in}, "Content-Length: %d\r\n\r\n%s", len(body), body); err != nil {
			return nil, 0, codeError("rpc_error", "Copilot request failed")
		}
		for n := 0; n < 32; n++ {
			raw, err := readCopilotFrame(r)
			if err != nil {
				return nil, 0, err
			}
			var m struct {
				ID     *int            `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  *struct {
					Code int `json:"code"`
				} `json:"error"`
			}
			if json.Unmarshal(raw, &m) != nil {
				return nil, 0, codeError("parse_error", "unreadable Copilot reply")
			}
			if m.ID == nil || *m.ID != id {
				continue
			}
			if method == "account.getQuota" {
				blackbox.From(ctx).Response("copilot.quota", 0, "application/json", m.Result)
			}
			if m.Error != nil {
				code := "rpc_error"
				switch m.Error.Code {
				case -32601:
					code = "schema_changed"
				case 401, 403:
					code = "login_expired"
				}
				return nil, m.Error.Code, codeError(code, copilotNext(copilotAvailability("error", code)))
			}
			if len(m.Result) == 0 || string(m.Result) == "null" {
				return nil, 0, codeError("parse_error", "empty Copilot reply")
			}
			return m.Result, 0, nil
		}
		return nil, 0, codeError("rpc_error", "too many Copilot messages")
	}
	handshake, code, err := call(1, "connect")
	if code == -32601 {
		handshake, _, err = call(2, "ping")
	}
	if err != nil {
		return nil, nil, err
	}
	var protocol struct {
		Version int `json:"protocolVersion"`
	}
	if json.Unmarshal(handshake, &protocol) != nil || protocol.Version != 3 {
		return nil, nil, codeError("parse_error", "unsupported Copilot runtime protocol (expected 3)")
	}
	auth, _, err := call(3, "auth.getStatus")
	if err != nil {
		return nil, nil, err
	}
	var status struct {
		Authenticated *bool  `json:"isAuthenticated"`
		Type          string `json:"authType"`
		Host          string `json:"host"`
		Login         string `json:"login"`
	}
	if json.Unmarshal(auth, &status) != nil || status.Authenticated == nil {
		return nil, nil, codeError("parse_error", copilotNext("malformed_reply"))
	}
	if !*status.Authenticated {
		return nil, nil, codeError("not_signed_in", copilotNext("not_signed_in"))
	}
	noteCopilotSignIn(ctx, status.Host, status.Login)
	switch status.Type {
	case "user":
	case "env", "gh-cli", "hmac", "api-key", "token":
		return nil, nil, codeError("unsupported_login", copilotNext("unsupported_login"))
	default:
		return nil, nil, codeError("parse_error", copilotNext("malformed_reply"))
	}
	raw, _, err := call(4, "account.getQuota")
	if err != nil || !withModels {
		return raw, nil, err
	}
	done := make(chan []string, 1)
	go func() {
		list, _, err := call(5, "models.list")
		if err != nil {
			done <- nil
			return
		}
		done <- reportedModelIDs(list)
	}()
	select {
	case models := <-done:
		return raw, models, nil
	case <-time.After(reportedModelsTimeout):
		return raw, nil, nil
	}
}

func readCopilotFrame(r *bufio.Reader) ([]byte, error) {
	length, headers := -1, 0
	for {
		line, err := r.ReadString('\n')
		headers += len(line)
		if err != nil || headers > 8192 {
			return nil, errors.New("invalid Copilot frame header")
		}
		if line == "\r\n" || line == "\n" {
			break
		}
		name, value, ok := strings.Cut(strings.TrimSpace(line), ":")
		if ok && strings.EqualFold(name, "Content-Length") {
			if length != -1 {
				return nil, errors.New("duplicate Copilot frame length")
			}
			length, err = strconv.Atoi(strings.TrimSpace(value))
			if err != nil || length <= 0 || length > nativeMaxBody {
				return nil, errors.New("invalid Copilot frame length")
			}
		}
	}
	if length <= 0 {
		return nil, errors.New("missing Copilot frame length")
	}
	body := make([]byte, length)
	if _, err := io.ReadFull(r, body); err != nil {
		return nil, errors.New("cut-off Copilot reply")
	}
	return body, nil
}

func parseCopilot(raw json.RawMessage, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{ErrorCode: "parse_error", Status: "error", ObservedAt: now.UTC()}
	var r struct {
		Snapshots map[string]*struct {
			Used      *int64   `json:"usedRequests"`
			Limit     *int64   `json:"entitlementRequests"`
			Remaining *float64 `json:"remainingPercentage"`
			Reset     string   `json:"resetDate"`
			Unlimited bool     `json:"isUnlimitedEntitlement"`
			// SDK AccountQuotaSnapshot: overage counts requests beyond the entitlement; the bool says whether use may continue.
			Overage        *float64 `json:"overage"`
			OverageAllowed *bool    `json:"overageAllowedWithExhaustedQuota"`
		} `json:"quotaSnapshots"`
	}
	if json.Unmarshal(raw, &r) != nil {
		e.ErrorCode = "parse_error"
		e.Error = "unreadable Copilot quota reply"
		return e
	}
	for _, pool := range []string{"premium_interactions", "chat", "completions"} {
		q := r.Snapshots[pool]
		if q == nil || (q.Used == nil && q.Limit == nil && q.Remaining == nil && !q.Unlimited) {
			continue
		}
		w := Window{Kind: "unknown", Limit: pool, ResetMode: "fixed", ObservedAt: now.UTC()}
		// A missing field is unknown. Zero entitlement is not 100% remaining; -1 is unlimited.
		if q.Used != nil && *q.Used >= 0 {
			w.Requests = &RequestUsage{Used: q.Used}
		}
		if q.Limit != nil && *q.Limit > 0 && !q.Unlimited {
			if w.Requests == nil {
				w.Requests = &RequestUsage{}
			}
			w.Requests.Limit = q.Limit
			if p := finite(q.Remaining, 0, 100); p != nil {
				used := 100 - *p
				w.UsedPercent = &used
			}
			if w.Requests.Used != nil {
				// An exhausted counter wins. Otherwise keep the reported share alone
				// when the two readings disagree at display precision.
				counted := min(100, float64(*q.Used)/float64(*q.Limit)*100)
				if *q.Used >= *q.Limit || w.UsedPercent == nil {
					w.UsedPercent = &counted
				} else if *round1(100 - counted) != *round1(100 - *w.UsedPercent) {
					w.Requests = nil
				}
			}
			var over float64
			if q.Used != nil && *q.Used > *q.Limit {
				over = float64(*q.Used - *q.Limit)
			}
			if o := finite(q.Overage, 0, math.MaxFloat64); o != nil && *o > over {
				over = *o
			}
			if over > 0 && w.Requests != nil {
				w.Requests.Over = &over
			}
			w.OverageAllowed = q.OverageAllowed
		} else if q.Unlimited || (q.Limit != nil && *q.Limit == -1) {
			if w.Requests == nil {
				w.Requests = &RequestUsage{}
			}
			w.Requests.Unlimited = true
		}
		if t, err := time.Parse(time.RFC3339, q.Reset); err == nil {
			t = t.UTC()
			w.ResetsAt = &t
			// The SDK gives a reset date but no cycle length. Do not guess monthly.
			if !t.After(now) {
				continue
			}
		}
		if w.UsedPercent == nil {
			if w.Requests == nil {
				w.Requests = &RequestUsage{}
			}
			w.Requests.Reason = "missing_entitlement_or_usage"
		}
		e.Windows = append(e.Windows, w)
	}
	if len(e.Windows) == 0 {
		e.Error = copilotNext("malformed_reply")
		return e
	}
	e.Status = "ok"
	e.ErrorCode = ""
	return e
}

// Do not import GitHub CLI/SDK tokens from the caller's environment. Proxy and
// runtime-home settings are inherited; the installed runtime owns its sign-in.
func copilotEnvironment(env []string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		name, _, _ := strings.Cut(entry, "=")
		switch name {
		case "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "COPILOT_GITHUB_TOKEN", "COPILOT_SDK_AUTH_TOKEN", "NODE_DEBUG":
			continue
		}
		out = append(out, entry)
	}
	return out
}
