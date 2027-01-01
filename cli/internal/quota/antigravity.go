package quota

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/modeldisplay"
	"github.com/modelplan/modelplan/cli/internal/modelid"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Independent implementation of Antigravity Panel's GetUserStatus contract at
// n2ns/antigravity-panel dc1c63dd16c4621f115310fdea37b4c86fecc0cd.
// No Panel code is copied. Only the already-running app's loopback server is used.
var antigravityReader = &nativeReader{Name: "Antigravity", Regions: []string{"local"}, Collect: collectAntigravity, Fetch: fetchAntigravity}

const antigravityGeminiGroup = "Gemini"

type antigravityAdapter struct{}

func init() { registerReaderAdapter(antigravityAdapter{}) }

func (antigravityAdapter) Detect(ctx context.Context) adapterTarget {
	return adapterTarget{servers: discoverAntigravityServers(ctx)}
}

func (antigravityAdapter) Vendor() string { return "antigravity" }

// The three runtime routes share one request budget and move on only when the previous one found nothing (the
// registry selection for antigravity). antigravity.local_history has its own Local permission and stays with the host.
func (antigravityAdapter) Routes() []contract.Route {
	fallback := []string{"not_found", "no_figures"}
	route := func(id string, priority int) contract.Route {
		return contract.Route{ID: id, Owner: "antigravity", Permission: consent.ScopeAntigravityRuntimeUsage, Priority: priority, BudgetGroup: "antigravity.runtime", FallbackOn: fallback}
	}
	return []contract.Route{route("antigravity.hub", 1), route("antigravity.language_server", 2), route("antigravity.agy_cli", 3)}
}

func (antigravityAdapter) DiagnosticRoute() string { return "loopback" }
func (antigravityAdapter) Read() *nativeReader     { return antigravityReader }
func (antigravityAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	return parseAntigravity(raw, now)
}

// AntigravityServer contains transient local connection metadata, never OAuth.
// A descriptor can be supplied by CLIJIT after consent. Ambiguous discovery is
// unavailable: only OS-reported loopback listeners of the selected process are eligible.
type AntigravityServer struct {
	PID  int
	Port int
	// Keep the argv port for process revalidation when dialing another listener.
	declaredPort int
	CSRF         string
	TLS          bool
	// Hub: Antigravity 2.34 hub mode; Port and CSRF come from its descriptor file, not argv.
	Hub bool
	// Kind is Token Monitor's process kind ("app", "cli" or "ide"); empty means "app".
	Kind string
}
type antigravityServerKey struct{}

func WithAntigravityServer(ctx context.Context, s AntigravityServer) context.Context {
	return context.WithValue(ctx, antigravityServerKey{}, s)
}

var antigravityCommand = func(ctx context.Context, bin string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cmd, err := toolcli.Command(ctx, bin, args...)
	if err != nil {
		return nil, errors.New("local process metadata unavailable")
	}
	cmd.Stderr = io.Discard
	var b bytes.Buffer
	cmd.Stdout = &limited{w: &b, n: 1 << 20}
	if toolcli.Run(cmd) != nil {
		return nil, errors.New("local process metadata unavailable")
	}
	return b.Bytes(), nil
}

func antigravityFlag(fields []string, name string) string {
	for i, f := range fields {
		if f == name && i+1 < len(fields) {
			return fields[i+1]
		}
		if strings.HasPrefix(f, name+"=") {
			return strings.TrimPrefix(f, name+"=")
		}
	}
	return ""
}

// Parse only this user's Antigravity candidates with the exact app-data marker.
// Transient process arguments are never emitted or persisted.
func antigravityServers(raw []byte) []AntigravityServer {
	var out []AntigravityServer
	for _, line := range strings.Split(string(raw), "\n") {
		f := strings.Fields(line)
		if len(f) < 4 {
			continue
		}
		pid, pidErr := strconv.Atoi(f[0])
		uid, uidErr := strconv.Atoi(f[1])
		// The binary name is what identifies the server, wherever Antigravity.app lives: comm may be the
		// bare name or a full path, and a newer build may report another comm with the binary in argv.
		if pidErr != nil || uidErr != nil || pid <= 0 || uid != os.Getuid() || !(antigravityBinary(f[2]) || antigravityBinary(f[3])) {
			antigravityDebug(line, "not a language_server binary of this user")
			continue
		}
		app := antigravityFlag(f, "--app_data_dir")
		if app != "antigravity" && app != "antigravity-ide" {
			antigravityDebug(line, "app_data_dir is not antigravity")
			continue
		}
		if antigravityFlag(f, "--csrf_token") == "" && strings.Contains(line, "--read_host_bridge_token_from_stdin") {
			out = append(out, AntigravityServer{PID: pid, Hub: true, Kind: antigravityProcessKind(line)})
			continue
		}
		var port int
		if flag := antigravityFlag(f, "--extension_server_port"); flag != "" {
			var err error
			port, err = strconv.Atoi(flag)
			if err != nil || port < 1 || port > 65535 {
				antigravityDebug(line, "no usable extension_server_port")
				continue
			}
		}
		token := antigravityFlag(f, "--csrf_token")
		if !antigravityCSRF(token) {
			antigravityDebug(line, "no usable csrf_token")
			continue
		}
		out = append(out, AntigravityServer{PID: pid, Port: port, declaredPort: port, CSRF: token, Kind: antigravityProcessKind(line)})
	}
	return out
}

// discoverAntigravityServers first lists names and ownership. Fetch arguments
// only for the candidate PIDs, and then verify their PID and owner again.
func discoverAntigravityServers(ctx context.Context) []AntigravityServer {
	uid := strconv.Itoa(os.Getuid())
	raw, err := antigravityCommand(ctx, "/bin/ps", "-u", uid, "-o", "pid=,uid=,comm=")
	if err != nil {
		return nil
	}
	var ids []string
	pids := map[int]bool{}
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 || fields[1] != uid {
			continue
		}
		pid, err := strconv.Atoi(fields[0])
		if err != nil || pid <= 0 {
			continue
		}
		if !antigravityCandidateName(fields[2]) && !antigravityBinary(strings.Join(fields[2:], " ")) {
			antigravityDebug(line, "process name is not an Antigravity server candidate")
			continue
		}
		if !pids[pid] {
			pids[pid] = true
			ids = append(ids, strconv.Itoa(pid))
		}
	}
	if len(ids) == 0 {
		return nil
	}
	raw, err = antigravityCommand(ctx, "/bin/ps", "-p", strings.Join(ids, ","), "-o", "pid=,uid=,comm=,args=")
	if err != nil {
		return nil
	}
	return slices.DeleteFunc(antigravityServers(raw), func(server AntigravityServer) bool { return !pids[server.PID] })
}
func antigravityLsof() string {
	if runtime.GOOS == "darwin" {
		return "/usr/sbin/lsof"
	}
	return "/usr/bin/lsof"
}
func antigravityBinary(path string) bool {
	name := strings.ToLower(filepath.Base(path))
	return name == "language_server" || strings.HasPrefix(name, "language_server_")
}

// antigravityCandidateName is intentionally limited to process metadata. The
// app process can name its language-server executable only in argv, so include
// that exact process name while still fetching argv only for candidates.
func antigravityCandidateName(name string) bool {
	return antigravityBinary(name) || strings.EqualFold(filepath.Base(name), "antigravity")
}

// antigravityDebugFlags are the only argument names a diagnostic may print. Values are never printed.
var antigravityDebugFlags = map[string]bool{
	"--app_data_dir": true, "--extension_server_port": true, "--csrf_token": true, "--standalone": true,
	"--subclient_type": true, "--https_server_port": true, "--read_host_bridge_token_from_stdin": true,
	"--enable_sidecars": true, "--host_bridge_url": true,
}

// antigravityDebug logs, with MODELPLAN_DEBUG set, a process line that mentions the language server or
// Antigravity but was not matched, so a newer build's signature can be seen. Only a numeric pid, a fixed
// binary label, allowlisted flag names and a count of other arguments are written; no argument value
// (the CSRF token, paths, other flag names) ever is.
func antigravityDebug(line, why string) {
	low := strings.ToLower(line)
	if os.Getenv("MODELPLAN_DEBUG") == "" || !(strings.Contains(low, "language_server") || strings.Contains(low, "antigravity")) {
		return
	}
	f := strings.Fields(line)
	if len(f) < 3 {
		return
	}
	pid, err := strconv.Atoi(f[0])
	if err != nil {
		return
	}
	binary := "other"
	if antigravityBinary(f[2]) || len(f) >= 4 && antigravityBinary(f[3]) {
		binary = "language_server"
	} else if antigravityCandidateName(f[2]) {
		binary = "Antigravity"
	}
	var flags []string
	other := 0
	for _, a := range f[3:] {
		if !strings.HasPrefix(a, "--") {
			continue
		}
		if name := strings.SplitN(a, "=", 2)[0]; antigravityDebugFlags[name] {
			flags = append(flags, name)
		} else {
			other++
		}
	}
	fmt.Fprintf(os.Stderr, "modelplan: antigravity: unmatched process pid=%d binary=%s flags=%v otherFlags=%d: %s\n", pid, binary, flags, other, why)
}
func antigravityCSRF(s string) bool {
	if s == "" || len(s) > 256 {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func fetchAntigravity(ctx context.Context, c *http.Client, _, _ string, now time.Time) nativeCacheEntry {
	return fetchAntigravityQuota(ctx, c, now, false)
}

func fetchAntigravityQuota(ctx context.Context, c *http.Client, now time.Time, keepGrouped bool) nativeCacheEntry {
	e := nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
	if s, ok := ctx.Value(antigravityServerKey{}).(AntigravityServer); ok {
		return fetchAntigravityServer(ctx, c, s, now, keepGrouped)
	}
	{
		servers := (antigravityAdapter{}).Detect(ctx).servers
		if len(servers) == 0 {
			e.Error = antigravityNext("not_detected")
			e.ErrorCode = "runtime_missing"
			return e
		}
		// Token Monitor@0afcf6fe keeps a good grouped reading when its refresh
		// fails. A running Hub still owns that route even if an IDE can report
		// per-model windows. If no Hub is present, the legacy route can read.
		if keepGrouped && slices.ContainsFunc(servers, func(s AntigravityServer) bool { return s.Hub }) {
			servers = slices.DeleteFunc(servers, func(s AntigravityServer) bool { return !s.Hub })
		}
		return fetchAntigravityCandidates(ctx, c, servers, now, keepGrouped)
	}
}

// fetchAntigravityCandidates asks every language server this user runs, best kind first, and the first reading wins.
// A refusal (401/403) from one server is "not me", not a refused account, so the rest are asked before anything is
// reported. Each candidate passes the same loopback verification before any token is sent to it.
// Ported from: Pulse@7e24822 Sources/Pulse/Providers/AntigravityUsageService.swift:languageServer.
func fetchAntigravityCandidates(ctx context.Context, c *http.Client, servers []AntigravityServer, now time.Time, keepGrouped bool) nativeCacheEntry {
	{
		// Ported from Token Monitor@0bb85fd4 src/shared/providers/antigravity/probe.js: probe() walks
		// PROCESS_KIND_ORDER, and within a kind groupedQuotaFromCandidates runs the same-kind processes at once
		// (firstSnapshotOrAll: the first reading ends the kind); only when every process of a kind fails does the next
		// kind start. Source priority is semantic and independent of ps order, so one account no longer flips between
		// the Hub's weekly pool and an IDE server's per-model pools by arrival time (b8-owner-60).
		best := nativeCacheEntry{}
		haveBest := false
		for _, kind := range antigravityKindOrder {
			var group []AntigravityServer
			for _, s := range servers {
				if k := s.Kind; k == kind || k == "" && kind == "app" {
					group = append(group, s)
				}
			}
			if len(group) == 0 {
				continue
			}
			sort.SliceStable(group, func(i, j int) bool { return group[i].PID < group[j].PID })
			// Token Monitor@0bb85fd4 probe.js bounds each stage with halfDeadlineMs() (half of the probe budget that is
			// left), so a listening-but-hung kind cannot use up the budget a responding later kind needs.
			budget := nativeTimeout
			if dl, ok := ctx.Deadline(); ok {
				budget = time.Until(dl)
			}
			if budget <= 0 {
				break
			}
			sctx, cancel := context.WithTimeout(ctx, budget/2)
			results := make([]nativeCacheEntry, len(group))
			done := make(chan int, len(group))
			for i, s := range group {
				go func(i int, s AntigravityServer) {
					results[i] = fetchAntigravityServer(sctx, c, s, now, keepGrouped)
					done <- i
				}(i, s)
			}
			var won *nativeCacheEntry
			for range group {
				if i := <-done; results[i].Status == "ok" {
					won = &results[i]
					break
				}
			}
			if won != nil {
				out := *won
				cancel()
				return out
			}
			cancel()
			// Every process of the kind answered or failed: keep the most specific failure over a plain unsupported_login.
			for _, got := range results {
				if !haveBest || best.ErrorCode == "unsupported_login" && got.ErrorCode != "unsupported_login" {
					best, haveBest = got, true
				}
			}
		}
		return best
	}
}

// antigravityKindOrder is Token Monitor's PROCESS_KIND_ORDER. "cli" (the agy CLI) is not discovered by this reader.
var antigravityKindOrder = []string{"app", "cli", "ide"}

// antigravityProcessKind is Token Monitor's isAntigravityIdeCommand: the IDE's own language server is "ide",
// every other Antigravity language server (Antigravity.app and its Hub) is "app".
func antigravityProcessKind(line string) string {
	lower := strings.ToLower(line)
	for _, marker := range []string{"antigravity ide.app/", "--app_data_dir antigravity-ide", "--app_data_dir=antigravity-ide", "/extensions/antigravity/bin/language_server"} {
		if strings.Contains(lower, marker) {
			return "ide"
		}
	}
	return "app"
}

func fetchAntigravityServer(ctx context.Context, c *http.Client, s AntigravityServer, now time.Time, keepGrouped bool) nativeCacheEntry {
	e := nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
	if s.Hub && s.Port == 0 {
		// Missing or invalid descriptor: the app is running but its token cannot be read.
		port, token, found := readAntigravityHubDescriptor(s.PID)
		if !found {
			e.Error = antigravityNext("not_supported_yet")
			e.ErrorCode = "unsupported_login"
			return e
		}
		s.Port, s.CSRF = port, token
	}
	fixed := s.Hub || ctx.Value(antigravityServerKey{}) != nil
	if s.PID <= 0 || s.Port < 0 || s.Port > 65535 || (fixed && s.Port == 0) || !antigravityCSRF(s.CSRF) {
		e.Error = antigravityNext("not_supported_yet")
		e.ErrorCode = "unsupported_login"
		return e
	}
	if fixed {
		s.declaredPort = s.Port
		return fetchAntigravityEndpoint(ctx, c, s, now, keepGrouped)
	}
	// Token Monitor@b16bdcb5 probe.js: listeningPortsPosix and endpointCandidates.
	// A declared extension port is only a hint. Even the fallback must pass
	// the same listener and connected socket ownership checks.
	if _, blocked := antigravityAdmission(ctx); blocked != "" || ctx.Err() != nil {
		e.ErrorCode = runtimeReadStopReason(ctx, blocked)
		return e
	}
	ports := antigravityListeningPorts(ctx, s.PID)
	if len(ports) == 0 {
		if s.Port == 0 {
			e.Error = antigravityNext("not_supported_yet")
			e.ErrorCode = "unsupported_login"
			return e
		}
		ports = []int{s.Port}
	}
	for _, port := range ports {
		s.Port = port
		for _, secure := range []bool{true, false} {
			if _, blocked := antigravityAdmission(ctx); blocked != "" || ctx.Err() != nil {
				e.ErrorCode = runtimeReadStopReason(ctx, blocked)
				return e
			}
			s.TLS = secure
			// Leave time for later listeners if one accepts connections but stalls.
			attempt, cancel := context.WithTimeout(ctx, 3*time.Second)
			got := fetchAntigravityEndpoint(attempt, c, s, now, keepGrouped)
			cancel()
			if got.Status == "ok" || got.ErrorCode == "consent_required" {
				return got
			}
			if e.ErrorCode == "" || got.Error == antigravityNext("expired_login") || e.ErrorCode == "unsupported_login" {
				e = got
			}
		}
	}
	return e
}

func fetchAntigravityEndpoint(ctx context.Context, c *http.Client, s AntigravityServer, now time.Time, keepGrouped bool) nativeCacheEntry {
	e := nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
	if antigravityVerify(ctx, s) != nil {
		e.Error = antigravityNext("not_supported_yet")
		e.ErrorCode = "unsupported_login"
		return e
	}
	scheme := "http"
	if s.TLS {
		scheme = "https"
	}
	base := scheme + "://127.0.0.1:" + strconv.Itoa(s.Port) + "/exa.language_server_pb.LanguageServerService/"
	if c == nil {
		c = nativeClient
	}
	client := *c
	transport, ok := c.Transport.(*http.Transport)
	if c.Transport == nil {
		transport = http.DefaultTransport.(*http.Transport)
	} else if !ok {
		e.Error = antigravityNext("not_supported_yet")
		e.ErrorCode = "unsupported_login"
		return e
	}
	local := transport.Clone()
	// This RPC is bound to a verified loopback listener. Supplied system/proxy
	// policy must not route its nonce through a proxy or block the local dial.
	local.Proxy = nil
	if s.TLS && !s.Hub && ctx.Value(antigravityServerKey{}) == nil {
		// The language server uses a local certificate. The dialer below
		// authenticates the peer by PID and exact socket before the handshake.
		local.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	baseDial := local.DialContext
	if baseDial == nil {
		baseDial = (&net.Dialer{Timeout: nativeTimeout}).DialContext
	}
	local.DialTLSContext = nil
	local.DialContext = func(dialCtx context.Context, network, address string) (net.Conn, error) {
		if address != net.JoinHostPort("127.0.0.1", strconv.Itoa(s.Port)) {
			return nil, errors.New("local endpoint changed")
		}
		conn, err := baseDial(dialCtx, network, address)
		if err != nil {
			return nil, err
		}
		// Revalidate after connect, before Transport sends HTTP headers/nonce.
		if _, blocked := antigravityAdmission(dialCtx); blocked != "" || dialCtx.Err() != nil {
			conn.Close()
			return nil, errors.New("Antigravity read stopped")
		}
		if err := antigravityVerify(dialCtx, s); err != nil {
			conn.Close()
			return nil, err
		}
		if la, ok := conn.LocalAddr().(*net.TCPAddr); !ok || !antigravitySocketOwner(dialCtx, s, la.Port) {
			conn.Close() // send no bytes, hence no token, to a socket the pid does not own (hub and legacy alike)
			return nil, errors.New("Antigravity socket owner unverified")
		}
		return conn, nil
	}
	client.Transport = local
	defer local.CloseIdleConnections()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	sink, _ := ctx.Value(antigravityRawKey{}).(antigravityRawSink)
	allowed, _ := ctx.Value(antigravityRawMethodsKey{}).(map[string]bool)
	planOnly := false
	summaryUnavailable := false
	rpc := func(ctx context.Context, method, body string) ([]byte, *nativeCacheEntry) {
		fail := nativeCacheEntry{Status: "error", ObservedAt: now.UTC()}
		if sink != nil && !allowed[method] {
			// a shape capture requests only the responses its user approved
			fail.ErrorCode = "not_requested"
			return nil, &fail
		}
		rctx, cancel := context.WithTimeout(ctx, nativeTimeout)
		defer cancel()
		req, _ := http.NewRequestWithContext(rctx, http.MethodPost, base+method, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Connect-Protocol-Version", "1")
		req.Header.Set("X-Codeium-Csrf-Token", s.CSRF)
		if _, blocked := antigravityAdmission(ctx); blocked != "" || ctx.Err() != nil {
			fail.ErrorCode = runtimeReadStopReason(ctx, blocked)
			return nil, &fail
		}
		markReadingDispatched(ctx)
		resp, err := client.Do(req)
		if err != nil {
			fail.Error = antigravityNext("network_error")
			fail.ErrorCode = transportErrorCode(err)
			return nil, &fail
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			blackboxAnswer(ctx, "", resp.StatusCode, "", nil)
		}
		if resp.StatusCode == 401 || resp.StatusCode == 403 {
			fail.Error = antigravityNext("expired_login")
			fail.ErrorCode = httpErrorCode(resp.StatusCode)
			return nil, &fail
		}
		if resp.StatusCode != 200 {
			fail.Error = antigravityNext("upstream_changed")
			fail.ErrorCode = httpErrorCode(resp.StatusCode)
			summaryUnavailable = resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusNotImplemented
			return nil, &fail
		}
		b, err := io.ReadAll(io.LimitReader(resp.Body, nativeMaxBody+1))
		if err != nil || len(b) > nativeMaxBody {
			fail.Error = antigravityNext("upstream_changed")
			fail.ErrorCode = "schema_changed"
			if err != nil {
				fail.ErrorCode = transportErrorCode(err) // macrevb-1356-4: a reply cut off is a transport failure
			}
			return nil, &fail
		}
		if method != "GetUserStatus" || (!s.Hub && !planOnly) {
			blackboxAnswer(ctx, "antigravity.quota", resp.StatusCode, "application/json", b)
		}
		if sink != nil {
			sink(method, b)
		}
		return b, nil
	}
	if sink == nil || s.Hub {
		body, fail := rpc(ctx, "RetrieveUserQuotaSummary", `{"forceRefresh":true}`)
		if fail != nil {
			if keepGrouped || fail.Error == antigravityNext("expired_login") || (!s.Hub && !summaryUnavailable) {
				return *fail
			}
		} else if sink == nil {
			got := parseAntigravitySummary(body, now)
			if got.Status == "ok" {
				// Token Monitor@b16bdcb5 probe.js: groupedQuotaFromCandidates.
				// Only the plan is optional. Keep the summary even if the status
				// lookup fails or the runtime has no per-model quota.
				planOnly = true
				planCtx, cancel := context.WithTimeout(ctx, time.Second)
				defer cancel()
				if status, failed := rpc(planCtx, "GetUserStatus", antigravityStatusBody); failed == nil {
					got.Plan = antigravityPlan(status)
				}
				return got
			}
			if keepGrouped {
				// The reply may contain no usable buckets during a transient
				// upstream failure. Preserve the admitted snapshot and its time.
				got.ErrorCode, got.Error = "parse_error", antigravityNext("upstream_changed")
				return got
			}
		}
		// Older servers without a usable summary can still report per-model quota.
		// The doctor can explicitly request either or both response shapes.
	}
	b, fail := rpc(ctx, "GetUserStatus", antigravityStatusBody)
	if fail != nil {
		return *fail
	}
	got := (antigravityAdapter{}).ParseWindows(b, now)
	if got.Status == "ok" {
		got.Plan = antigravityPlan(b)
	}
	return got
}

const antigravityStatusBody = `{"metadata":{"ideName":"antigravity","extensionName":"antigravity","ideVersion":"unknown","locale":"en"}}`

// antigravityPlan: the Google AI tier (userTier.name, "Google AI " dropped) wins; the Codeium plan
// underneath (planStatus.planInfo.planName) said "Pro" for an Ultra account, so it is the fallback.
// Ported from: Pulse@7e24822 Sources/Pulse/Providers/AntigravityUsageService.swift:plan(from:).
func antigravityPlan(b []byte) string {
	var r struct {
		UserStatus *struct {
			Tier *struct {
				Name string `json:"name"`
			} `json:"userTier"`
			PlanStatus *struct {
				Info *struct {
					PlanDisplayName string `json:"planDisplayName"`
					DisplayName     string `json:"displayName"`
					ProductName     string `json:"productName"`
					Name            string `json:"planName"`
					ShortName       string `json:"planShortName"`
				} `json:"planInfo"`
			} `json:"planStatus"`
		} `json:"userStatus"`
	}
	if json.Unmarshal(b, &r) != nil || r.UserStatus == nil {
		return ""
	}
	clean := func(name string) string {
		name = strings.TrimSpace(name)
		for _, prefix := range []string{"Google AI ", "Google One AI "} {
			if len(name) > len(prefix) && strings.HasPrefix(name, prefix) {
				name = name[len(prefix):]
				break
			}
		}
		if !labelRe.MatchString(name) {
			return ""
		}
		return name
	}
	if r.UserStatus.Tier != nil {
		if n := clean(r.UserStatus.Tier.Name); n != "" {
			return n
		}
	}
	if r.UserStatus.PlanStatus != nil && r.UserStatus.PlanStatus.Info != nil {
		info := r.UserStatus.PlanStatus.Info
		for _, name := range []string{info.PlanDisplayName, info.DisplayName, info.ProductName, info.Name, info.ShortName} {
			if n := clean(name); n != "" {
				return n
			}
		}
	}
	return ""
}

type antigravityRawKey struct{}
type antigravityRawMethodsKey struct{}

// antigravityRawSink receives a response body in memory (doctor shapes only).
type antigravityRawSink func(method string, body []byte)

// AntigravityRawResponses runs the Antigravity reader once through its own discovery, process and
// listener verification and loopback RPCs, and returns each RPC's response body in memory for
// modelplan doctor shapes, which keeps only their structure. It runs only when the reader is
// admitted (the same grant a refresh needs); otherwise it returns nil and the fixed code
// "not_admitted". Nothing is cached, published, logged or written here.
func AntigravityRawResponses(ctx context.Context, p Paths, now time.Time, methods []string) (map[string][]byte, string) {
	if p.ReaderAccess == nil {
		return nil, "not_admitted"
	}
	g, ok := p.ReaderAccess.Grants["antigravity"]
	if !ok || (g.StillValid != nil && !g.StillValid()) {
		return nil, "not_admitted"
	}
	return antigravityRaw(ctx, now, methods)
}

// antigravityRawCapture installs the capture sink. Candidate servers of one kind are probed concurrently and
// the first reading returns while the others may still be answering, so the sink and the snapshot share a mutex
// and the snapshot is a copy that later answers cannot touch (Codex review on #1386: "Synchronize shape capture
// before probing servers concurrently"; cf. antigravityRaw and fetchAntigravityCandidates).
func antigravityRawCapture(ctx context.Context, allowed map[string]bool) (context.Context, func() map[string][]byte) {
	var mu sync.Mutex
	out := map[string][]byte{}
	ctx = context.WithValue(ctx, antigravityRawMethodsKey{}, allowed)
	ctx = context.WithValue(ctx, antigravityRawKey{}, antigravityRawSink(func(method string, body []byte) {
		mu.Lock()
		defer mu.Unlock()
		if _, seen := out[method]; !seen { // several candidates: keep the first answer per method
			out[method] = append([]byte(nil), body...)
		}
	}))
	return ctx, func() map[string][]byte {
		mu.Lock()
		defer mu.Unlock()
		cp := make(map[string][]byte, len(out))
		for k, v := range out {
			cp[k] = v
		}
		return cp
	}
}

// antigravityRaw: the admitted part of AntigravityRawResponses. Only the named RPC methods are
// ever requested (RetrieveUserQuotaSummary, GetUserStatus); none named, nothing runs.
func antigravityRaw(ctx context.Context, now time.Time, methods []string) (map[string][]byte, string) {
	allowed := map[string]bool{}
	for _, m := range methods {
		if m == "RetrieveUserQuotaSummary" || m == "GetUserStatus" {
			allowed[m] = true
		}
	}
	if len(allowed) == 0 {
		return nil, "not_requested"
	}
	ctx, snapshot := antigravityRawCapture(ctx, allowed)
	e := fetchAntigravity(ctx, nil, "", "", now)
	out := snapshot()
	if len(out) == 0 {
		code := e.ErrorCode
		if code == "" {
			code = "no_response"
		}
		return nil, code
	}
	return out, ""
}

// antigravityWeeklyBlockPrefix opens the service's note on a five-hour bucket that an exhausted weekly cap blocks.
const antigravityWeeklyBlockPrefix = "You have hit your weekly limit, the 5-hour limit does not currently apply."

// parseAntigravitySummary reads RetrieveUserQuotaSummary: groups of 5-hour and weekly buckets.
// Reference: Token Monitor@417f84d2 probe.js:530-610 (quotaSummaryWindows and its helpers).
func parseAntigravitySummary(b []byte, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{ErrorCode: "schema_changed", Status: "error", ObservedAt: now.UTC(), Error: antigravityNext("not_supported_yet")}
	type bucket struct {
		BucketID    string   `json:"bucketId"`
		DisplayName string   `json:"displayName"`
		Window      string   `json:"window"`
		Disabled    bool     `json:"disabled"`
		Description string   `json:"description"`
		Fraction    *float64 `json:"remainingFraction"`
		Remaining   *struct {
			Fraction *float64 `json:"remainingFraction"`
			Case     string   `json:"case"`
			Value    *float64 `json:"value"`
		} `json:"remaining"`
		Reset json.RawMessage `json:"resetTime"`
	}
	type group struct {
		DisplayName string          `json:"displayName"`
		Description json.RawMessage `json:"description"`
		Buckets     []bucket        `json:"buckets"`
	}
	type summary struct {
		Groups []group `json:"groups"`
	}
	var raw struct {
		summary
		Response *summary `json:"response"`
		Summary  *summary `json:"summary"`
	}
	if json.Unmarshal(b, &raw) != nil {
		e.ErrorCode = "parse_error"
		return e
	}
	groups := raw.Groups
	if raw.Response != nil {
		groups = raw.Response.Groups
	} else if raw.Summary != nil {
		groups = raw.Summary.Groups
	}
	if len(groups) > 16 {
		return e
	}
	rank := func(name string) int {
		switch name {
		case antigravityGeminiGroup:
			return 0
		case "Gemini 4 Argon":
			return 1
		case "Claude/GPT":
			return 2
		}
		return 3
	}
	sort.SliceStable(groups, func(i, j int) bool {
		return rank(antigravityGroupName(groups[i].DisplayName)) < rank(antigravityGroupName(groups[j].DisplayName))
	})
	// pooled counts the groups that belong to the third-party pool: a group moves into it only when it is the only one,
	// so two groups never share a limit key and window IDs.
	families, pooled := make([]string, len(groups)), 0
	for i, g := range groups {
		switch antigravityGroupName(g.DisplayName) {
		case "Claude/GPT":
			families[i], pooled = antigravityThirdParty(g.DisplayName, g.Description), pooled+1
		case "Other models":
			if families[i] = antigravityThirdParty(g.DisplayName, g.Description); families[i] != "" {
				pooled++
			}
		}
	}
	for i, g := range groups {
		name := antigravityGroupName(g.DisplayName)
		if families[i] != "" && pooled == 1 {
			name = "Claude/GPT"
		}
		// The one family a shared pool's model list names; "" keeps the pool's own label.
		member := ""
		if name == "Claude/GPT" && families[i] != "Claude/GPT" {
			member = families[i]
		}
		var session, weekly []Window
		blocked := -1 // index in session of the five-hour bucket the weekly cap blocks
		for _, bk := range g.Buckets {
			kind := antigravityBucketKind(bk.Window, bk.BucketID, bk.DisplayName)
			if kind == "" {
				continue
			}
			fr := bk.Fraction
			if fr == nil && bk.Remaining != nil {
				fr = bk.Remaining.Fraction
				if fr == nil && bk.Remaining.Case == "remainingFraction" {
					fr = bk.Remaining.Value
				}
			}
			fr = finite(fr, 0, 1)
			reset := antigravityReset(bk.Reset)
			if !bk.Disabled && reset != nil && !reset.After(now) {
				continue
			}
			// b8-owner-1: the Gemini group is the account's primary pool, as CodexBar's summary reading takes it
			// (AntigravityStatusProbe primary = Gemini, secondary = Claude/GPT): its windows are the plan-wide 5-hour
			// and weekly limits the ring and the general rows show. Every other group keeps its reviewed name.
			limit := name
			if name == antigravityGeminiGroup {
				limit = ""
			}
			w := Window{Kind: kind, Limit: limit, ScopeName: member, ResetsAt: reset, ResetMode: "fixed", ObservedAt: now.UTC(), Disabled: bk.Disabled}
			if fr != nil && !bk.Disabled {
				used := 100 * (1 - *fr)
				w.UsedPercent = &used
			}
			if kind == "five_hour" {
				// Reference: Token Monitor@55ea864e renderer/providers/antigravity/presentation.js:antigravityWeeklyBlockedWindow.
				// A disabled five-hour bucket whose note is the service's weekly-cap reason is blocked, not unknown. The
				// service also sends a reset time on such a bucket; that time stays on the row.
				if bk.Disabled && strings.HasPrefix(bk.Description, antigravityWeeklyBlockPrefix) {
					blocked = len(session)
				}
				w.WindowMinutes = 300
				session = append(session, w)
			} else {
				w.WindowMinutes = 7 * 24 * 60
				weekly = append(weekly, w)
			}
		}
		// The weekly cap must be fully used (a real zero, not a rounded reading) before the blocked five-hour row shows
		// zero left. It must be the group's only five-hour bucket.
		if blocked >= 0 && len(session) == 1 {
			for _, w := range weekly {
				if w.UsedPercent != nil && *w.UsedPercent == 100 {
					used := 100.0
					session[blocked].UsedPercent = &used
					// Without a reset of its own, the derived zero lasts only until the week resets.
					if session[blocked].ResetsAt == nil {
						session[blocked].ResetsAt = w.ResetsAt
					}
					break
				}
			}
		}
		e.Windows = append(e.Windows, append(session, weekly...)...)
	}
	if len(e.Windows) > 0 {
		e.Status, e.ErrorCode, e.Error = "ok", "", ""
	}
	return e
}

func antigravityReset(raw json.RawMessage) *time.Time {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		if at := stamp(text); at != nil && !antigravityUnscheduled(*at) {
			return at
		}
		return nil
	}
	var millis float64
	if json.Unmarshal(raw, &millis) != nil || millis <= 0 {
		return nil
	}
	if millis <= 20_000_000_000 {
		millis *= 1000
	}
	if millis > 8.64e15 {
		return nil
	}
	at := time.UnixMilli(int64(millis)).UTC()
	if at.Year() > 9999 {
		return nil
	}
	return &at
}

// antigravityUnscheduled: agy sends the Unix epoch (or the zero time) for an untouched quota with no reset scheduled.
// Reference: CodexBar@39dbfc2b5 AntigravityStatusProbe.swift:knownReset; Token Monitor cliQuota.js:parseCliUsage.
func antigravityUnscheduled(at time.Time) bool { return !at.After(time.Unix(0, 0)) }

// antigravityThirdParty names the model families of a third-party group: Claude, GPT, Claude/GPT, or "" when
// the report does not say. agy can keep an older group name, so only an explicit model list overrides the name,
// never incidental prose. A list that cannot be read in full never narrows: a name of one family then keeps the
// shared pool. Neither text is stored or shown.
// Reference: CodexBar@4f9045bfa AntigravityStatusProbe.swift:displayTitle(forQuotaGroup:).
func antigravityThirdParty(display string, description json.RawMessage) string {
	named := ""
	switch lower := strings.ToLower(strings.Join(strings.Fields(display), " ")); {
	case lower == toolid.Claude || lower == toolid.Claude+" models":
		named = rows.PoolClaude
	case lower == "gpt" || lower == "gpt models":
		named = rows.PoolGPT
	}
	var text string
	if json.Unmarshal(description, &text) == nil {
		if list, ok := strings.CutPrefix(strings.ToLower(strings.TrimSpace(text)), "models within this group:"); ok {
			every := !slices.ContainsFunc(strings.FieldsFunc(list, func(r rune) bool { return r == ',' }),
				func(model string) bool { return antigravityModelFamily(model) == "" })
			if family := antigravityModelFamily(list); every && family != "" {
				return family
			}
			if named != "" {
				return "Claude/GPT"
			}
		}
	}
	return named
}

// antigravityModelFamily reads lower-case text for the two third-party families.
func antigravityModelFamily(text string) string {
	claude, gpt := strings.Contains(text, toolid.Claude), strings.Contains(text, "gpt") || strings.Contains(text, "openai")
	switch {
	case claude && gpt:
		return "Claude/GPT"
	case claude:
		return rows.PoolClaude
	case gpt:
		return rows.PoolGPT
	}
	return ""
}

// antigravityGroupName maps a vendor group display name to a reviewed label. An unrecognised name is
// vendor text and is never stored or shown: it becomes a fixed label.
func antigravityGroupName(display string) string {
	lower := strings.ToLower(strings.Join(strings.Fields(display), " "))
	switch {
	case lower == "gemini" || lower == "gemini models":
		return antigravityGeminiGroup
	case lower == "gemini 4 argon":
		return "Gemini 4 Argon"
	case antigravityClaudeGPT.MatchString(lower):
		return "Claude/GPT"
	}
	return "Other models"
}

var antigravityClaudeGPT = regexp.MustCompile(`^claude\s*(and|&|/)\s*gpt( models)?$`)

func antigravityBucketKind(values ...string) string {
	for _, v := range values {
		n := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(v)), "_", "-")
		n = strings.TrimSuffix(strings.TrimSuffix(n, " remaining"), " limit")
		n = strings.TrimSuffix(n, " remaining")
		switch {
		case n == "weekly" || strings.HasSuffix(n, "-weekly") || strings.HasSuffix(n, " weekly"):
			return "weekly"
		case n == "session" || n == "5h" || n == "5-hour" || n == "five hour" || n == "five-hour" ||
			strings.HasSuffix(n, "-5h") || strings.HasSuffix(n, "-5-hour") || strings.HasSuffix(n, "-five-hour") || strings.HasSuffix(n, "-session"):
			return "five_hour"
		}
	}
	return ""
}
func parseAntigravity(b []byte, now time.Time) nativeCacheEntry {
	e := nativeCacheEntry{ErrorCode: "schema_changed", Status: "error", ObservedAt: now.UTC(), Error: antigravityNext("not_supported_yet")}
	var raw struct {
		UserStatus *struct {
			Config *struct {
				Models []struct {
					Label string `json:"label"`
					Model struct {
						Model string `json:"model"`
					} `json:"modelOrAlias"`
					Quota *struct {
						Remaining *float64        `json:"remainingFraction"`
						Reset     json.RawMessage `json:"resetTime"`
					} `json:"quotaInfo"`
				} `json:"clientModelConfigs"`
			} `json:"cascadeModelConfigData"`
		} `json:"userStatus"`
	}
	if json.Unmarshal(b, &raw) != nil {
		e.ErrorCode = "parse_error"
		return e
	}
	if raw.UserStatus == nil || raw.UserStatus.Config == nil || len(raw.UserStatus.Config.Models) > 256 {
		return e
	}
	seen := map[string]bool{}
	var reported []string
	for _, m := range raw.UserStatus.Config.Models {
		reported = append(reported, m.Model.Model)
		if slug := antigravityLabelSlug(m.Label); slug != "" {
			reported = append(reported, slug)
			if variant := antigravityEffortVariant(m.Label, slug); variant != "" {
				reported = append(reported, variant)
			}
		}
		if slug, ok := modelid.ToolAlias("native:antigravity", m.Model.Model); ok {
			reported = append(reported, slug)
		}
	}
	var slugs []string
	first := len(e.Windows)
	for _, m := range raw.UserStatus.Config.Models {
		id := clip(m.Model.Model)
		if id == "" || seen[id] || m.Quota == nil {
			continue
		}
		seen[id] = true
		remaining := finite(m.Quota.Remaining, 0, 1)
		if remaining == nil {
			continue
		}
		reset := antigravityReset(m.Quota.Reset)
		if reset != nil && !reset.After(now) {
			continue
		}
		used := 100 * (1 - *remaining)
		w := Window{Kind: "unknown", Limit: id, UsedPercent: &used, ResetsAt: reset, ResetMode: "fixed", ObservedAt: now.UTC()}
		// A22: each per-model quota is scoped to its model and named on the row (one quota per model, as Antigravity
		// and Token Monitor list them), never two "Other limit" rows. Only a reviewed enum (modelid.ToolAlias) names
		// it; the picker label is vendor text and never becomes a label (macrevb-1407-5).
		enumSlug, _ := modelid.ToolAlias("native:antigravity", m.Model.Model)
		slugs = append(slugs, enumSlug)
		e.Windows = append(e.Windows, w)
	}
	for i, name := range antigravityWindowNames(slugs) {
		ids := []string{"unknown"}
		if slugs[i] != "" {
			ids = rows.SanitizeModelIDs([]string{slugs[i]})
		}
		w := &e.Windows[first+i]
		// G8: a model without a reviewed enum is an "Other model" (其他模型) on the row, numbered there when there are two.
		w.ModelIDs, w.ScopeKnown, w.ScopeName, w.OtherModel = ids, true, name, slugs[i] == ""
	}
	if len(e.Windows) > 0 {
		e.Status = "ok"
		e.ErrorCode = ""
		e.Error = ""
		// D99: every model the app lists for the account (not only those with a quota), slugs only.
		e.ReportedModels = cleanReportedModels(reported)
	}
	// Models are Antigravity pools; no Claude Code/Codex plan or account binding.
	return e
}

// antigravitySocketOwner checks a hub connection's socket owner (a variable for tests only).
var antigravitySocketOwner = antigravitySocketOwned

// A supplied descriptor is not authority by itself. Re-read the current process
// nonce/port and the OS listener owner; never send the nonce to an unrelated PID.
var antigravityVerify = verifyAntigravityServer

func verifyAntigravityServer(ctx context.Context, s AntigravityServer) error {
	raw, err := antigravityCommand(ctx, "/bin/ps", "-p", strconv.Itoa(s.PID), "-o", "pid=,uid=,comm=,args=")
	if err != nil {
		return errors.New("Antigravity process unavailable")
	}
	candidates := antigravityServers(raw)
	if len(candidates) != 1 || candidates[0].PID != s.PID {
		return errors.New("Antigravity process changed")
	}
	if s.Hub {
		if port, token, ok := readAntigravityHubDescriptor(s.PID); !candidates[0].Hub || !ok || port != s.Port || token != s.CSRF {
			return errors.New("Antigravity process changed")
		}
	} else if candidates[0].Hub || candidates[0].Port != s.declaredPort || candidates[0].CSRF != s.CSRF {
		return errors.New("Antigravity process changed")
	}
	bin := antigravityLsof()
	raw, err = antigravityCommand(ctx, bin, "-nP", "-iTCP:"+strconv.Itoa(s.Port), "-sTCP:LISTEN", "-Fpcun")
	if err != nil {
		return errors.New("Antigravity listener unavailable")
	}
	if !slices.Contains(antigravityLoopbackPorts(raw, s.PID), s.Port) {
		return errors.New("Antigravity loopback listener unavailable")
	}
	return nil
}

func antigravityListeningPorts(ctx context.Context, pid int) []int {
	raw, err := antigravityCommand(ctx, antigravityLsof(), "-nP", "-a", "-p", strconv.Itoa(pid), "-i4TCP", "-sTCP:LISTEN", "-Fpun")
	if err != nil {
		return nil
	}
	return antigravityLoopbackPorts(raw, pid)
}

// Reject mixed owners and accept only exact IPv4 loopback listeners.
func antigravityLoopbackPorts(raw []byte, pid int) []int {
	var ports []int
	var process, user bool
	for _, line := range strings.Split(string(raw), "\n") {
		if len(line) < 2 {
			continue
		}
		switch line[0] {
		case 'p':
			if line[1:] != strconv.Itoa(pid) {
				return nil
			}
			process, user = true, false
		case 'u':
			if line[1:] != strconv.Itoa(os.Getuid()) {
				return nil
			}
			user = true
		case 'n':
			if !process || !user {
				return nil
			}
			host, text, err := net.SplitHostPort(line[1:])
			if err != nil || host != "127.0.0.1" {
				continue
			}
			port, err := strconv.Atoi(text)
			if err == nil && port > 0 && port <= 65535 {
				ports = append(ports, port)
			}
		}
	}
	slices.Sort(ports)
	return slices.Compact(ports)
}

// antigravityWindowNames gives each per-model quota of one reading its own label, whatever the order. A slug the
// rows vocabulary reviews keeps its fixed label (rows.ScopeLabel, e.g. "gemini-2.5-flash" Flash), reserved first so
// no other quota can take it (macrevb-1407-4); a reviewed enum's slug gives its model word; a model without a reviewed
// enum gets no name here: the row labels it "Other model" / 其他模型 (rows.otherModelLabel). A repeated name takes a digit
// ("Flash", "Flash2").
func antigravityWindowNames(slugs []string) []string {
	names := make([]string, len(slugs))
	used := map[string]bool{}
	for i, slug := range slugs {
		if slug == "" {
			continue
		}
		if ids := rows.SanitizeModelIDs([]string{slug}); len(ids) == 1 && ids[0] != "unknown" {
			if label, ok := rows.ScopeLabel(ids[0]); ok {
				names[i], used[label] = label, true
			}
		}
	}
	for i, slug := range slugs {
		if names[i] == "" && slug != "" {
			names[i] = antigravityScopeName(slug, used)
		}
	}
	return names
}

// antigravityScopeName is the short label (at most six characters, rows.SafeScopeName) for a reviewed model slug: the
// model's own word after the vendor and version ("claude-opus-5-5" Opus, "gemini-3.1-pro" Pro, "gpt-oss-120b-medium"
// GPT). A name already used in this reading takes a digit ("Flash", "Flash2").
func antigravityScopeName(slug string, used map[string]bool) string {
	parts := strings.Split(slug, "-")
	word := ""
	if parts[0] == "gpt" {
		word = "GPT"
	} else {
		for _, p := range parts[1:] {
			if p != "" && strings.Trim(p, "0123456789.") != "" {
				word = strings.ToUpper(p[:1]) + p[1:]
				break
			}
		}
	}
	if word == "" {
		word = strings.ToUpper(parts[0][:1]) + parts[0][1:]
	}
	name := rows.SafeScopeName(word)
	for n := 2; used[name] && n < 100; n++ {
		base := []rune(rows.SafeScopeName(word))
		suffix := strconv.Itoa(n)
		if len(base) > 6-len(suffix) {
			base = base[:6-len(suffix)]
		}
		name = string(base) + suffix
	}
	used[name] = true
	return name
}

// antigravityLabelSlug turns a picker label into the model slug it names, as ccusage reads Antigravity's models
// (normalize_antigravity_model): the part before "(", lower case, spaces to hyphens. Any provider name is kept
// (D541, replacing the b8-owner-15 gemini-/claude-/gpt- rule) once it passes the display sanitiser: letters, digits,
// spaces, dots, hyphens and parentheses, 48 characters at most. Paths, e-mails, key-like words and long text are never
// stored; the model enum beside the label stays opaque.
func antigravityLabelSlug(label string) string {
	base := strings.TrimSpace(label)
	if i := strings.Index(base, "("); i >= 0 {
		base = strings.TrimSpace(base[:i])
	}
	name, ok := modeldisplay.Display(base)
	if !ok {
		return ""
	}
	slug := strings.Join(strings.Fields(strings.ToLower(name)), "-")
	if !reportedSlug.MatchString(slug) {
		return ""
	}
	return slug
}

// antigravityEffortVariant names the effort variant of a Gemini Flash label, "Gemini 3.8 Flash (High)" ->
// gemini-3.8-flash-high, as ccusage's gemini_flash_effort_variant does. Only Flash labels carry an effort level in
// their parenthesis (a Pro "(Thinking)" is a mode, not a variant), and only a known level is kept.
func antigravityEffortVariant(label, slug string) string {
	if !strings.HasPrefix(slug, "gemini-") || !strings.HasSuffix(slug, "-flash") {
		return ""
	}
	open := strings.Index(label, "(")
	if open < 0 || !strings.HasSuffix(strings.TrimSpace(label), ")") {
		return ""
	}
	level := strings.ToLower(strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(label[open+1:]), ")")))
	switch level {
	case "high", "medium", "low", "minimal":
	case "extra low", "extra-low":
		level = "extra-low"
	default:
		return ""
	}
	return slug + "-" + level
}
