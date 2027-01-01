package quota

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Kiro: its own CLI answers over the Agent Client Protocol. A short-lived `kiro-cli acp` is
// initialized and asked `_kiro/account/getUsage`, then stopped: no session is created and no
// prompt is sent, and Kiro keeps its sign-in (nothing of it is read here). Each credit pool with a
// limit becomes a monthly window ending at the billing-cycle reset. Ported from Pulse
// (github.com/qunqin24/Pulse, Apache-2.0, KiroACPClient.swift and KiroUsageService.swift at
// 8410d08), which validated the route with Kiro CLI 2.22.1. The pool identity (kiroPoolName: the ACP
// resourceType names the pool, never its position or label) is ported from Pulse@637e08d
// Sources/Pulse/Providers/KiroUsageService.swift, function windows; unlike Pulse it does not fall back to the
// display name (an untyped pool reads as "Usage").

var kiroReader = &nativeReader{Name: "Kiro", Regions: []string{"local"}, Fetch: fetchKiro}

type kiroAdapter struct{}

func init() { registerReaderAdapter(kiroAdapter{}) }

func (kiroAdapter) Detect(context.Context) adapterTarget { return adapterTarget{runtime: kiroBin()} }

func (kiroAdapter) Vendor() string { return "kiro" }

func (kiroAdapter) programKind() string { return installedKind(kiroBin(), "kiro-cli") }

func (kiroAdapter) Routes() []contract.Route {
	return []contract.Route{{Owner: "kiro", ID: "kiro.runtime", Permission: consent.ScopeKiroRuntimeUsage, Priority: 1, BudgetGroup: "kiro.runtime"}}
}

func (kiroAdapter) DiagnosticRoute() string { return "acp" }
func (kiroAdapter) Read() *nativeReader     { return kiroReader }
func (kiroAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	return parseKiro(raw, now)
}

const kiroTimeout = 20 * time.Second

// kiroInstall is the remedy whenever no standalone Kiro CLI can be run.
const kiroInstall = "Kiro CLI not installed; install it from https://kiro.dev/cli/"

// kiroBin: $MODELPLAN_KIRO, PATH, then the usual install places. "" when none. There is no
// fallback into Kiro.app or Kiro CLI.app: ModelPlan never runs a program inside another app's
// bundle (owner build-6 #14). The IDE's app/bin/kiro-cli is its launcher, not the ACP CLI, and
// running either bundle's binary charged their self-updates to ModelPlan (App Management).
var kiroBin = func() string {
	if p := os.Getenv("MODELPLAN_KIRO"); p != "" && filepath.IsAbs(p) {
		return p
	}
	home, _ := os.UserHomeDir()
	return toolcli.Find(home, "kiro-cli")
}

// The native cache keeps the closed code and a bounded detail in its existing
// error slot. Decode only the two known steps and a canonical byte, never text.
func (e nativeCacheEntry) kiroExit(provider string) *rows.KiroExit {
	if provider != (kiroAdapter{}).Vendor() || e.Status != "error" || e.ErrorCode != "closed" {
		return nil
	}
	detail, ok := strings.CutPrefix(e.Error, "closed:")
	step, number, found := strings.Cut(detail, ":")
	code, err := strconv.ParseUint(number, 10, 8)
	if !ok || !found || err != nil || strconv.FormatUint(code, 10) != number {
		return nil
	}
	exit := &rows.KiroExit{ExitCode: uint8(code), Step: step}
	if !exit.Valid() {
		return nil
	}
	return exit
}

var errKiroHidden = errors.New("Kiro hidden during initialize")

func fetchKiro(ctx context.Context, _ *http.Client, _, _ string, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
	adapter := kiroAdapter{}
	bin := adapter.Detect(ctx).runtime
	if bin == "" {
		e.Error = kiroInstall
		e.ErrorCode = "runtime_missing"
		return e
	}
	raw, err := askKiro(ctx, bin)
	if errors.Is(err, errKiroHidden) {
		return nativeCacheEntry{Status: "ok", Withheld: true}
	}
	if err != nil {
		e.Error = err.Error()
		e.ErrorCode = errorCode(err)
		if errors.Is(err, toolcli.ErrInsideAppBundle) {
			e.Error = kiroInstall
		}
		if errors.Is(err, toolcli.ErrRuntimeMissing) {
			e.Status = toolcli.RuntimeMissing
			e.Error = toolcli.RuntimeNextStep
		}
		return e
	}
	blackboxAnswer(ctx, "kiro.usage", 0, "application/json", raw)
	return adapter.ParseWindows(raw, now)
}

// kiroArgs are the options asked for first; kiroBareArgs is the one retry. A newer kiro-cli may drop or
// rename --agent-engine or --auth-method (the vendor's V3 guide uses --agent-engine=v3 and a CLI login by
// default), and then it exits before answering initialize. CodexBar (KiroStatusProbe.swift, f20961a91) also
// retries without the harness option it added once that option is rejected.
var (
	kiroArgs     = []string{"acp", "--agent-engine", "v3", "--auth-method", "cli"}
	kiroBareArgs = []string{"acp"}
)

// askKiro asks with the options first. When the CLI rejects an option, or goes away before it answered
// initialize (the signature of a rejected option whose message ModelPlan does not recognize), it asks once
// more with no options. A CLI that answered initialize and then closed is not retried.
func askKiro(ctx context.Context, bin string) (json.RawMessage, error) {
	raw, initialized, err := askKiroWith(ctx, bin, kiroArgs)
	if err == nil || initialized || ctx.Err() != nil {
		return raw, err
	}
	if code := errorCode(err); code != "option_rejected" && code != "closed" {
		return raw, err
	}
	raw, _, err = askKiroWith(ctx, bin, kiroBareArgs)
	return raw, err
}

// askKiroWith: initialize (Kiro sets up its sign-in while answering it), then getUsage. initialized says
// whether the CLI answered initialize.
func askKiroWith(ctx context.Context, bin string, args []string) (raw json.RawMessage, initialized bool, err error) {
	raw, err = askKiroOnce(ctx, bin, args, &initialized)
	return raw, initialized, err
}

func askKiroOnce(ctx context.Context, bin string, args []string, initialized *bool) (raw json.RawMessage, err error) {
	ctx, cancel := context.WithTimeout(ctx, 2*kiroTimeout)
	defer cancel()
	cmd, err := toolcli.CommandContext(ctx, bin, args...)
	if err != nil {
		return nil, err
	}
	// Stderr is read only to name a rejected --agent-engine flag; it is bounded and never shown.
	stderr := &kiroStderr{}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	stderrDone := make(chan struct{})
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stop, err := startRuntime(ctx, cmd, in, out)
	if err != nil {
		_ = stderrPipe.Close()
		if ctx.Err() != nil {
			return nil, codeError(transportErrorCode(ctx.Err()), "Kiro read canceled")
		}
		return nil, codeError("runtime_missing", "kiro-cli did not start")
	}
	go func() { _, _ = io.Copy(stderr, stderrPipe); close(stderrDone) }()
	// closedError names a rejected --agent-engine flag when the CLI printed that before it went away. The CLI's
	// stderr drains on its own goroutine, so give it a moment to finish instead of racing the closed pipe.
	rejectedError := func() error {
		select {
		case <-stderrDone:
		case <-time.After(500 * time.Millisecond):
		}
		if stderr.rejectedEngineFlag() {
			// A24: its own code, so the cause survives the common refresh (which keeps only the code).
			return codeError("option_rejected", kiroEngineRejected)
		}
		return nil
	}
	closedError := func() error {
		if err := rejectedError(); err != nil {
			return err
		}
		return codeError("closed", "kiro-cli closed")
	}
	// Stop the whole process group, not only kiro-cli: nothing it started outlives the read.
	defer func() {
		stop()
		_ = in.Close()
		if err == nil || errorCode(err) != "closed" {
			_ = toolcli.Finish(cmd)
			return
		}
		// EOF and a broken pipe can precede the exit. A signal (including our
		// cleanup) has no exit status and must not masquerade as a CLI failure.
		toolcli.FinishAfterExit(cmd, 250*time.Millisecond)
		if ctx.Err() != nil {
			err = codeError("timeout", "timed out")
			return
		}
		if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() < 0 || cmd.ProcessState.ExitCode() > 255 {
			return
		}
		step := "initialize"
		if *initialized {
			step = "getUsage"
		}
		err = codeError("closed", "closed:"+step+":"+strconv.Itoa(cmd.ProcessState.ExitCode()))
	}()
	// A write to a CLI that already closed its stdin (or exited) is the closed state, not an uncoded failure.
	writer := runtimeWriter{ctx, in}
	send := func(v any) error {
		b, _ := json.Marshal(v)
		if _, err := writer.Write(append(b, '\n')); err != nil {
			if ctx.Err() != nil {
				return codeError("timeout", "timed out")
			}
			return closedError()
		}
		return nil
	}
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	wait := func(id int) (json.RawMessage, error) {
		malformed := false
		for sc.Scan() {
			var m struct {
				ID     *int            `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  *struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(sc.Bytes(), &m) != nil {
				malformed = true
				continue
			}
			if m.ID == nil || *m.ID != id {
				continue
			}
			if m.Error != nil {
				return nil, codeError(kiroMessageCode(m.Error.Message), kiroReason(m.Error.Message))
			}
			return m.Result, nil
		}
		if ctx.Err() != nil {
			return nil, codeError("timeout", "timed out")
		}
		if malformed {
			// A08: a startup or usage line on stdout does not hide an explicit option rejection on stderr;
			// the bare retry must still run. Unrecognized stderr stays a parse error.
			if err := rejectedError(); err != nil {
				return nil, err
			}
			return nil, codeError("parse_error", "invalid Kiro reply")
		}
		return nil, closedError()
	}
	if err := send(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": map[string]any{
		"protocolVersion": 1, "clientCapabilities": map[string]any{}, "clientInfo": map[string]any{"name": "modelplan", "version": "1"}}}); err != nil {
		return nil, err
	}
	if _, err := wait(1); err != nil {
		return nil, err
	}
	*initialized = true
	// The app can replace the do-not-read list while Kiro answers initialize.
	if hiddenAccountsOf(ctx).unverified(kiroAdapter{}.Vendor()) {
		return nil, errKiroHidden
	}
	if err := send(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "_kiro/account/getUsage", "params": map[string]any{}}); err != nil {
		return nil, err
	}
	return wait(2)
}

const kiroEngineRejected = "Kiro CLI rejected the --agent-engine option"

// kiroNoUsageCall: the CLI answered but has no usage call. No version is implied: the vendor says to read
// the advertised capabilities, not to judge by version.
const kiroNoUsageCall = "Kiro CLI did not answer its usage call; update it"

// kiroStderr keeps the first 4 KiB of the CLI's stderr, under a lock (exec copies it on its own goroutine).
type kiroStderr struct {
	mu  sync.Mutex
	buf []byte
}

func (s *kiroStderr) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if room := 4096 - len(s.buf); room > 0 {
		s.buf = append(s.buf, p[:min(room, len(p))]...)
	}
	return len(p), nil
}

// rejectedEngineFlag: the CLI said the --agent-engine or --auth-method option itself is not accepted. Anything else it
// printed stays unnamed.
func (s *kiroStderr) rejectedEngineFlag() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := strings.ToLower(string(s.buf))
	if !strings.Contains(m, "agent-engine") && !strings.Contains(m, "auth-method") {
		return false
	}
	return strings.Contains(m, "unexpected argument") || strings.Contains(m, "unrecognized") || strings.Contains(m, "unknown") || strings.Contains(m, "invalid value") || strings.Contains(m, "not accepted")
}

// kiroReason keeps recognized fixed remedies and discards all vendor free text.
func kiroReason(msg string) string {
	m := strings.ToLower(msg)
	switch {
	case strings.Contains(m, "subscription expired") || strings.Contains(m, "subscription has expired") || strings.Contains(m, "no active subscription"):
		return "No active Kiro subscription"
	case strings.Contains(m, "sign in") || strings.Contains(m, "not authenticated") || strings.Contains(m, "login"):
		return "Kiro CLI is signed out (kiro-cli login)"
	case strings.Contains(m, "agent-engine") || strings.Contains(m, "auth-method"):
		return kiroEngineRejected
	case strings.Contains(m, "method not found") || strings.Contains(m, "unsupported"):
		return kiroNoUsageCall
	}
	return "other"
}

// kiroNum reads a JSON number or a numeric string; anything else is "not given".
type kiroNum struct{ v *float64 }

func (n *kiroNum) UnmarshalJSON(b []byte) error {
	var x any
	if json.Unmarshal(b, &x) != nil {
		return nil
	}
	switch t := x.(type) {
	case float64:
		n.v = &t
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(t), 64); err == nil {
			n.v = &f
		}
	}
	return nil
}

type kiroBreakdown struct {
	ResourceType string  `json:"resourceType"`
	Used         kiroNum `json:"used"`
	Limit        kiroNum `json:"limit"`
	Percentage   kiroNum `json:"percentage"`
	HasLimit     *bool   `json:"hasLimit"`
	// The service's own dialect (CodexBar KiroUsageLimitsAPI.swift UsageBreakdown): precise counters and a
	// per-pool reset in Unix seconds.
	UsageWithPrecision kiroNum         `json:"currentUsageWithPrecision"`
	LimitWithPrecision kiroNum         `json:"usageLimitWithPrecision"`
	NextDateReset      json.RawMessage `json:"nextDateReset"`
	// Overage on top of the plan (CodexBar KiroUsageLimitsAPI.swift UsageBreakdown): currentUsage is the
	// total including overage; the cap is the most overage the account may spend.
	CurrentOverages kiroNum     `json:"currentOveragesWithPrecision"`
	OverageCap      kiroNum     `json:"overageCapWithPrecision"`
	Bonuses         []kiroBonus `json:"bonuses"`
}

// kiroBonus: a bonus credit grant. The fields and their order of preference are ported from CodexBar@10a4c0bbc
// Sources/CodexBarCore/Providers/Kiro/KiroUsageLimitsAPI.swift, BonusEntry and parse(_:); used, limit and
// expiryDate are the ACP dialect's names. A grant is spent once and expires: it never resets.
type kiroBonus struct {
	DisplayName  string          `json:"displayName"`
	BonusCode    string          `json:"bonusCode"`
	Description  string          `json:"description"`
	Used         kiroNum         `json:"currentUsageWithPrecision"`
	Limit        kiroNum         `json:"usageLimitWithPrecision"`
	UsedCurrent  kiroNum         `json:"currentUsage"`
	LimitCurrent kiroNum         `json:"usageLimit"`
	UsedPlain    kiroNum         `json:"used"`
	LimitPlain   kiroNum         `json:"limit"`
	ExpiresAt    json.RawMessage `json:"expiresAt"`
	Expiry       json.RawMessage `json:"expiryDate"`
}

// window is the grant as a one-time window, or false when it has no usable share or has expired.
func (g kiroBonus) window(now time.Time) (Window, bool) {
	used, limit := firstNum(g.Used, g.UsedCurrent, g.UsedPlain), firstNum(g.Limit, g.LimitCurrent, g.LimitPlain)
	if used == nil || limit == nil || !finiteF(*used) || !finiteF(*limit) || *used < 0 || *limit <= 0 {
		return Window{}, false
	}
	expires := kiroReset(g.ExpiresAt)
	if expires == nil {
		expires = kiroReset(g.Expiry)
	}
	if expires != nil && !expires.After(now) {
		return Window{}, false
	}
	name := cmpName(cmpName(label(g.DisplayName), label(g.BonusCode)), cmpName(label(g.Description), "Bonus"))
	pct := kiroShare(*used, *limit)
	return Window{Kind: "monthly", Limit: name, UsedPercent: &pct, DurationUnreported: true, ResetMode: resetModeNone, ExpiresAt: expires, ObservedAt: now.UTC()}, true
}

func firstNum(values ...kiroNum) *float64 {
	for _, n := range values {
		if n.v != nil {
			return n.v
		}
	}
	return nil
}

func kiroShare(used, limit float64) float64 {
	return math.Round(math.Max(0, math.Min(1, used/limit))*1000) / 10
}

type kiroPayload struct {
	OverageConfiguration *struct {
		OverageStatus string `json:"overageStatus"`
	} `json:"overageConfiguration"`
	PlanName          string          `json:"planName"`
	BillingCycleReset json.RawMessage `json:"billingCycleReset"` // yyyy-mm-dd, a timestamp or Unix seconds
	UsageBreakdowns   []kiroBreakdown `json:"usageBreakdowns"`
	UsageBreakdownLst []kiroBreakdown `json:"usageBreakdownList"`
	NextDateReset     json.RawMessage `json:"nextDateReset"`
}

func (p *kiroPayload) breakdowns() []kiroBreakdown {
	if len(p.UsageBreakdowns) > 0 {
		return p.UsageBreakdowns
	}
	return p.UsageBreakdownLst
}

// kiroResult: the reply is {success, message, data:{...}}; a newer CLI may omit "success" or put
// the payload at the top level, so neither is required.
type kiroResult struct {
	Success *bool        `json:"success"`
	Message string       `json:"message"`
	Data    *kiroPayload `json:"data"`
	kiroPayload
}

func kiroReset(raw json.RawMessage) *time.Time {
	var x any
	if json.Unmarshal(raw, &x) != nil {
		return nil
	}
	switch t := x.(type) {
	case string:
		t = strings.TrimSpace(t)
		for _, layout := range []string{"2006-01-02", time.RFC3339} {
			if v, err := time.Parse(layout, t); err == nil {
				v = v.UTC()
				return &v
			}
		}
	case float64:
		if t > 1e12 {
			t /= 1000
		}
		if t > 1e9 && t < 4.2e9 {
			v := time.Unix(int64(t), 0).UTC()
			return &v
		}
	}
	return nil
}

// Known meter types identify the two Kiro pools even when their display names
// are missing, localized, or give only the period.
func kiroPoolName(b kiroBreakdown) string {
	switch strings.ToUpper(strings.TrimSpace(b.ResourceType)) {
	case "CREDIT", "CREDITS":
		return "Credits"
	case "AGENTIC_REQUEST", "AGENTIC_REQUESTS":
		return "Agentic requests"
	}
	if r := strings.ToLower(strings.TrimSpace(strings.ReplaceAll(b.ResourceType, "_", " "))); r != "" {
		if n := label(strings.ToUpper(r[:1]) + r[1:]); n != "" {
			return n
		}
	}
	return "Usage"
}

func parseKiro(raw json.RawMessage, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{ErrorCode: "no_limits", Status: "error", ObservedAt: now.UTC()}
	var r kiroResult
	if json.Unmarshal(raw, &r) != nil {
		e.ErrorCode = "parse_error"
		e.Error = "unreadable reply"
		return e
	}
	payload := r.Data
	if payload == nil && len(r.kiroPayload.breakdowns()) > 0 {
		payload = &r.kiroPayload
	}
	failed := r.Success != nil && !*r.Success
	if failed || payload == nil {
		e.Error = "no usage"
		if failed {
			e.ErrorCode = "other"
		}
		if r.Message != "" {
			e.Error = kiroReason(r.Message)
			e.ErrorCode = kiroMessageCode(r.Message)
		}
		return e
	}
	reset := kiroReset(payload.BillingCycleReset)
	if reset == nil {
		reset = kiroReset(payload.NextDateReset)
	}
	poolReset := func(b kiroBreakdown) *time.Time {
		if t := kiroReset(b.NextDateReset); t != nil {
			return t
		}
		return reset
	}
	seen := map[string]int{}
	for _, b := range payload.breakdowns() {
		limitV, usedV := b.Limit.v, b.Used.v
		if limitV == nil {
			limitV = b.LimitWithPrecision.v
		}
		if usedV == nil {
			usedV = b.UsageWithPrecision.v
		}
		if b.HasLimit != nil && !*b.HasLimit || limitV == nil || !finiteF(*limitV) || *limitV <= 0 {
			continue // no bounded pool: no share to show
		}
		limit := *limitV
		var used float64
		switch {
		case usedV != nil && finiteF(*usedV):
			used = *usedV
		case b.Percentage.v != nil && finiteF(*b.Percentage.v):
			used = *b.Percentage.v / 100 * limit
		default:
			continue
		}
		// A pool's usage counts overage too; the plan window shows the plan alone, the overage its own window.
		overage := b.CurrentOverages.v
		if overage != nil && finiteF(*overage) && *overage >= 0 && *overage <= used {
			used -= *overage
		} else {
			overage = nil
		}
		appendWindow := func(w Window) {
			seen[w.Limit]++
			if n := seen[w.Limit]; n > 1 {
				w.Limit += " " + strconv.Itoa(n)
			}
			e.Windows = append(e.Windows, w)
		}
		add := func(name string, used, limit float64, reset *time.Time) {
			pct := kiroShare(used, limit)
			appendWindow(Window{Kind: "monthly", Limit: name, UsedPercent: &pct, ResetsAt: reset, ResetMode: "fixed", ObservedAt: now.UTC()})
		}
		add(kiroPoolName(b), used, limit, poolReset(b))
		if c := b.OverageCap.v; overage != nil && c != nil && finiteF(*c) && *c > 0 && !kiroOverageOff(payload) {
			add("Overage", *overage, *c, poolReset(b))
		}
		for _, g := range b.Bonuses {
			if w, ok := g.window(now); ok {
				appendWindow(w)
			}
		}
	}
	if len(e.Windows) == 0 {
		e.Error = "no limits reported"
		return e
	}
	e.Plan = label(payload.PlanName)
	e.Status = "ok"
	e.ErrorCode = ""
	return e
}

// kiroOverageOff: the account says overage is DISABLED; anything else (enabled or silent) keeps a capped row.
func kiroOverageOff(p *kiroPayload) bool {
	return p.OverageConfiguration != nil && strings.EqualFold(strings.TrimSpace(p.OverageConfiguration.OverageStatus), "DISABLED")
}

func cmpName(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func finiteF(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

func kiroMessageCode(message string) string {
	switch kiroReason(message) {
	case "No active Kiro subscription":
		return "no_plan"
	case "Kiro CLI is signed out (kiro-cli login)":
		return "not_signed_in"
	case kiroNoUsageCall:
		return "schema_changed"
	case kiroEngineRejected:
		// A24: its own code, so the cause (an option this kiro-cli does not accept) survives the common refresh,
		// which keeps only the code; rpc_error would read as a transient background-service error.
		return "option_rejected"
	default:
		return "other"
	}
}
