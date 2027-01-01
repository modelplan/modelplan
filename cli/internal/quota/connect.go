package quota

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advicestate"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Which reader serves each optional quota provider. ~/.config/modelplan/connections.json (optional,
// schema 1) names a backend per provider: native (this client's own reader, quota_native.go) or
// codexbar-compat (CodexBar's CLI, codexbar.go), or turns the provider off. A provider it does not
// list keeps its legacy setting: enabled in codexbar.json means CodexBar. There is never a silent
// fallback from one backend to the other, and an entry naming a native reader that does not exist
// reads nothing. MODELPLAN_CODEXBAR=off stops the CodexBar backend only; MODELPLAN_NATIVE=off stops
// the native one only.

const (
	BackendNative   = "native"
	BackendCodexBar = "codexbar-compat"
	BackendOff      = "off"
)

// QuotaSource is one entry of connections.json. KeyEnv names the environment variable that holds
// the API key; the key itself is never written anywhere.
type QuotaSource struct {
	Provider string `json:"provider"`
	Backend  string `json:"backend"`
	Enabled  bool   `json:"enabled"`
	Region   string `json:"region,omitempty"`
	KeyEnv   string `json:"keyEnv,omitempty"`
}

type connectionsFile struct {
	SchemaVersion int           `json:"schemaVersion"`
	QuotaSources  []QuotaSource `json:"quotaSources"`
}

// Selection is the effective choice for one provider.
type Selection struct {
	Host           string `json:"host,omitempty"`
	EndpointNotice string `json:"endpointNotice,omitempty"`
	Provider       string `json:"provider"`
	Name           string `json:"name"`
	Backend        string `json:"backend"` // native | codexbar-compat | off
	Origin         string `json:"origin"`  // connections.json | codexbar.json
	Region         string `json:"region,omitempty"`
	KeyEnv         string `json:"keyEnv,omitempty"`
	// KeySet: the variable is set and not empty in this process's environment.
	KeySet       bool     `json:"keySet"`
	Read         string   `json:"read,omitempty"`
	Hosts        []string `json:"hosts,omitempty"`
	SecretPolicy string   `json:"secretPolicy,omitempty"`
	// Blocked: why the selected backend does not run: codexbar-off, native-off, no-native-reader,
	// no-key.
	Blocked     string `json:"blocked,omitempty"`
	AccessClass string `json:"accessClass,omitempty"`
	// SavedKeyWaits: nothing is read and no other source is used until the user decides about a possible older saved key.
	SavedKeyWaits bool `json:"-"`
}

var envName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)

func ValidateSource(s QuotaSource) error { return s.check() }

// LoadConnections reads connections.json. A missing file is no entries; an unusable one is an
// error, and then no provider is read through it (nor through a legacy setting it may override).
func LoadConnections(file string) ([]QuotaSource, error) {
	if file == "" {
		return nil, nil
	}
	b, status := readBounded(file, 64<<10)
	if status == "missing" {
		return nil, nil
	}
	if status != "" {
		return nil, fmt.Errorf("connections.json: %s", status)
	}
	var c connectionsFile
	if err := json.Unmarshal(b, &c); err != nil || c.SchemaVersion != 1 {
		return nil, fmt.Errorf("connections.json: not schema 1")
	}
	seen := map[string]bool{}
	for _, s := range c.QuotaSources {
		if err := s.check(); err != nil {
			return nil, err
		}
		if seen[s.Provider] {
			return nil, fmt.Errorf("connections.json: %s listed twice", s.Provider)
		}
		seen[s.Provider] = true
	}
	return c.QuotaSources, nil
}

func (s QuotaSource) check() error {
	if ProviderName(s.Provider) == "" {
		return fmt.Errorf("connections.json: unknown provider %q", s.Provider)
	}
	if s.Backend != BackendNative && s.Backend != BackendCodexBar {
		return fmt.Errorf("connections.json: %s: backend must be native or codexbar-compat", s.Provider)
	}
	if s.Backend == BackendCodexBar && s.Provider == "kimi" {
		return fmt.Errorf("connections.json: Kimi uses only the native environment-key reader")
	}
	if s.Backend == BackendCodexBar && s.Provider == "minimax" {
		return fmt.Errorf("connections.json: MiniMax uses only the native environment-key reader")
	}
	if s.Backend == BackendCodexBar && s.Provider == "deepseek" {
		return fmt.Errorf("connections.json: DeepSeek uses only the native environment-key reader")
	}
	if s.KeyEnv != "" && !envName.MatchString(s.KeyEnv) {
		return fmt.Errorf("connections.json: %s: keyEnv is not an environment variable name", s.Provider)
	}
	if n := nativeFor(s.Provider); s.Backend == BackendNative && n != nil && s.Region != "" && !contains(n.Regions, s.Region) {
		return fmt.Errorf("connections.json: %s: region must be one of %s", s.Provider, strings.Join(n.Regions, ", "))
	}
	return nil
}

// Selections: the effective backend of every provider that is configured anywhere, sorted.
var loadReaderCatalogue = func(cache string) *detect.Catalogue {
	if d, _, err := publication.LoadShared(&store.Store{Dir: cache}); err == nil { // read only (WP-17)
		return d.Catalogue
	}
	return nil
}

func Selections(p Paths) ([]Selection, error) {
	return SelectionsWithAdmission(p, admissionFor(p))
}

func admissionFor(p Paths) consent.Admission {
	if p.Admission != nil {
		return *p.Admission
	}
	return consent.Capture()
}

// SelectionsWithAdmission uses the command's captured permissions. It performs
// no second consent read; live reader/publication fences remain independent.
func SelectionsWithAdmission(p Paths, admission consent.Admission) ([]Selection, error) {
	return selectionsForProvider(p, admission, "")
}

// A single-scope plan must not probe credentials for other providers.
func selectionsForProvider(p Paths, admission consent.Admission, only string) ([]Selection, error) {
	entries, err := LoadConnections(p.ConnectionsFile)
	if err != nil {
		return nil, err
	}
	by := map[string]Selection{}
	for _, prov := range legacyCodexBar(p.CodexBarFile) {
		by[prov] = Selection{Provider: prov, Backend: BackendCodexBar, Origin: "codexbar.json"}
	}
	for _, s := range entries {
		x := Selection{Provider: s.Provider, Backend: s.Backend, Origin: "connections.json", Region: s.Region, KeyEnv: s.KeyEnv}
		if !s.Enabled {
			x.Backend, x.Region, x.KeyEnv = BackendOff, "", ""
		}
		by[s.Provider] = x
	}
	policy, mode := admission.State(), admission.Mode()
	publishedRoutes := map[string]detect.Entry{}
	if cat := loadReaderCatalogue(p.Cache); cat != nil {
		for _, e := range cat.Detectors {
			publishedRoutes[e.ProviderID] = e
		}
	}
	for id, r := range policy.Tools {
		if !r.Allowed {
			if x, ok := by[id]; ok {
				x.Backend = BackendOff
				by[id] = x
			} else if admission.CleanupPending(id) && ProviderName(id) != "" {
				// A committed Disconnect may still be waiting to write connections.json.
				by[id] = Selection{Provider: id, Backend: BackendOff, Origin: "consent.json"}
			}
			continue
		}
		backend := r.Backend
		if backend == "codexbar" {
			backend = BackendCodexBar
		}
		if backend != BackendNative && backend != BackendCodexBar {
			continue
		}
		x := by[id]
		x.Provider = id
		x.Backend = backend
		x.Origin = "consent.json"
		x.Region = r.Region
		x.KeyEnv = r.KeyEnv
		by[id] = x
	}
	// ZCode's own Coding Plan key, on by default when no GLM source is configured (G3-21).
	if g, ok := p.ReaderAccessGrant("zai"); ok && g.ConfigSource != nil && (g.ConfigSource.Tool == "zcode" || g.ConfigSource.Tool == zcodeLoginTool) {
		if _, configured := by["zai"]; !configured {
			origin := "zcode-config"
			if g.ConfigSource.Tool == zcodeLoginTool {
				origin = "zcode-login" // D369: ZCode's QR-code sign-in
			}
			by["zai"] = Selection{Provider: "zai", Backend: BackendNative, Origin: origin}
		}
	}
	// D90: a pasted key makes the provider a selection too. Consent still decides below whether it is read.
	saved := savedManualKeyProviders(p.Cache)
	if saved != nil && (only == "" || only == toolid.OpenCodeGo) {
		saved[toolid.OpenCodeGo] = p.openCodeGoManualPresence(admission, saved[toolid.OpenCodeGo])
	}
	for _, provider := range []string{"zai", "opencodego", deepseekVendor} {
		if _, configured := by[provider]; !configured && saved[provider] != "" {
			by[provider] = Selection{Provider: provider, Backend: BackendNative, Origin: "manual-key"}
		}
	}
	out := make([]Selection, 0, len(by))
	for _, x := range by {
		if only != "" && x.Provider != only {
			continue
		}
		x.Name = ProviderName(x.Provider)
		switch x.Backend {
		case BackendCodexBar:
			if codexbarOff() {
				x.Blocked = "codexbar-off"
			}
		case BackendNative:
			if x.Provider == "copilot" {
				x.Read = "copilot --headless --no-auto-update --stdio: account.getQuota; Copilot-managed sign-in, no credential file opened by modelplan (MODELPLAN_COPILOT selects executable)"
				x.Hosts = []string{"none from modelplan; Copilot runtime: api.github.com (enterprise host follows runtime configuration)"}
				x.SecretPolicy = "Credentials are never printed or stored by modelplan; only sanitized quota is cached. No identity is collected."
			}
			n := nativeFor(x.Provider)
			if n == nil {
				x.Blocked = "no-native-reader"
				break
			}
			if x.Region == "" {
				x.Region = n.Regions[0]
			}
			if n.KeyEnv == "" || zcodeLoginRoute(p, x.Provider) {
				x.KeyEnv = "" // the selected sign-in route has no environment key
			} else if x.KeyEnv == "" {
				x.KeyEnv = n.KeyEnv
			}
			if x.Provider == "cursor" {
				home, _ := os.UserHomeDir()
				x.Read = CursorReadPath(home) + " (ItemTable cursorAuth/accessToken only; read-only, including existing WAL)"
				x.Host, x.Hosts = "https://cursor.com", []string{"https://cursor.com", "https://api2.cursor.sh"}
				x.EndpointNotice = CursorEndpointNotice
				x.SecretPolicy = "No credential refresh, rewrite, copy, keychain or browser access. Only sanitized quota and keyed-hash identity references are stored."
			}
			if x.Provider == "kimi" {
				x.Host = KimiHost(x.Region)
				x.EndpointNotice = KimiEndpointNotice
			}
			if x.Provider == "minimax" {
				x.Host = MiniMaxHost(x.Region)
				x.Hosts = []string{x.Host}
				x.EndpointNotice = MiniMaxEndpointNotice
				x.Read = "env:" + x.KeyEnv
				x.SecretPolicy = "Key is never printed, stored or copied; no credential files, browser sessions, refresh or cross-region requests. Only sanitized quota and keyed-hash references are cached."
			}
			if x.Provider == "deepseek" {
				x.Host = DeepSeekHost()
				x.Hosts = []string{x.Host}
				x.EndpointNotice = DeepSeekEndpointNotice
				x.Read = "env:" + x.KeyEnv
				x.SecretPolicy = "Key is never printed, stored or copied; no credential files, browser sessions or other hosts. Only the sanitized balance (money, no key or account id) is cached."
				if saved[x.Provider] != "" {
					x.Read = "the API key entered in ModelPlan"
					x.SecretPolicy = "The entered key is kept on this Mac and never printed, logged or copied into a cache; no credential files, browser sessions or other hosts. Only the sanitized balance (money, no key or account id) is cached."
				}
			}
			if saved[x.Provider] == ManualKeyMigrationNeeded {
				x.Read = "saved key migration needed"
			}
			if x.Provider == toolid.OpenCodeGo && hiddenOpenCodeGoProjection(p) != nil {
				x.KeySet = true
			} else if x.KeyEnv != "" {
				// Only whether a source is there; the value stays where it is.
				// PRIV-05a: OpenCode Go's key variable is looked at only under the key scope (D529).
				envSource := x.Provider != "opencodego" || openCodeGoKeyScopeAllowed(policy, mode)
				x.KeySet = envSource && os.Getenv(x.KeyEnv) != "" || saved[x.Provider] != ""
				if x.Provider == "opencodego" && !x.KeySet && policy.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode) {
					// D529: OpenCode's store has an opencode-go entry (existence only; the key is read at fetch).
					x.KeySet = p.openCodeGoStorePresent()
				}
				x.KeySet = x.KeySet || !p.diagnosticsOnly && ManualKeyHeld(p.Cache, x.Provider)
			}
			switch {
			case nativeOff():
				x.Blocked = "native-off"
			case p.diagnosticsOnly && x.KeyEnv != "" && knownUnusableKey(p.Cache, x.Provider):
				x.Blocked = savedKeyRefusedCode
			case x.KeyEnv != "" && !x.KeySet:
				x.Blocked = "no-key"
			}
		}
		class := consent.Credential
		if x.Backend == BackendCodexBar {
			class = consent.Bridge
		} else if x.Provider == "copilot" || x.Provider == "kiro" {
			class = consent.Runtime
		} else if n := nativeFor(x.Provider); n != nil && n.KeyEnv != "" {
			class = consent.ExplicitKey
		}
		allowed := policy.Allows(x.Provider, class, mode)
		if zcodeLoginRoute(p, x.Provider) && (x.Origin == "zcode-login" || x.Origin == "consent.json") {
			// D369: ZCode's sign-in is read only under its own saved-login scope.
			allowed = policy.AllowsScope(consent.ScopeZaiAccountUsageSavedLogin, mode)
		}
		if _, decided := policy.Tools[x.Provider]; !decided && !policy.ScopeDecided(x.Provider, class) && !policy.RequireConsent && mode == consent.Automatic && (x.Origin == "connections.json" || x.Origin == "codexbar.json") {
			allowed = true
		}
		if x.Provider == "opencodego" && !allowed && x.Backend == BackendNative {
			// D529: the OpenCode store scope is its own route to the same request.
			allowed = policy.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode)
		}
		if x.Backend == BackendNative && p.manualKeyNeedsDecision(admission, x.Provider) {
			x.SavedKeyWaits = x.Blocked != "native-off"
			allowed = false // the key scope waits for the user's decision; no lower route stands in
		}
		if x.Provider == toolid.OpenCodeGo && x.Backend == BackendNative && x.Blocked != "native-off" && p.openCodeGoStoreWaitsForKey(admission) {
			x.SavedKeyWaits = true // openCodeGoSource already sends nothing here
		}
		if !allowed {
			x.Blocked = "reader-consent-or-privacy"
		}
		if route, ok := publishedRoutes[x.Provider]; ok {
			if route.Preferred == "off" {
				x.Blocked = "catalogue-off"
			}
		}
		if x.Backend == BackendCodexBar {
			// No automatic native-to-helper fallback. A helper is selected only
			// by an audited catalogue route explicitly accepted by the user.
			route, ok := publishedRoutes[x.Provider]
			if !ok {
				x.Blocked = "codexbar-not-audited"
			} else if reason := route.HelperStatus(); reason != "" {
				x.Blocked = reason
			} else {
				x.AccessClass = route.CodexBar.AccessClass
				if route.Preferred != "codexbar" {
					x.Blocked = "catalogue-off"
				}
				if x.AccessClass == "browser-session" && !policy.Tools[x.Provider].BrowserSession {
					x.Blocked = "browser-session-consent-required"
				}
			}
		}
		if n := nativeFor(x.Provider); p.ReaderAccess != nil && x.Backend == BackendNative && n != nil && n.Managed == nil && n.KeyEnv == "" {
			if _, admitted := p.ReaderAccessGrant(x.Provider); !admitted {
				x.Blocked = "reader-consent-or-privacy"
			}
		}
		if g, ok := p.ReaderAccessGrant(x.Provider); ok && (g.SavedLogin || g.ConfigSource != nil) && x.Backend == BackendNative && x.Blocked == "no-key" {
			x.Blocked = ""
			x.KeyEnv, x.KeySet = "", false
		}
		if route, ok := publishedRoutes[x.Provider]; ok && !detect.Compatible(p.CLIVersion, route.MinCLI) {
			x.Blocked = "update-required"
		}
		out = append(out, x)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Provider < out[j].Provider })
	return out, nil
}

// ZCodeSignInIsTheCause: discovery found ZCode's sign-in (or ZCode without a readable source)
// and recorded why it is not read (applyZCodeNoProviderFile reports it). Flags only; no file is
// opened here. Then a missing GLM key is not the cause (b8-owner-37/38).
func ZCodeSignInIsTheCause(p Paths) bool {
	return p.ZCodeLoginConsent || p.ZCodeLoginDenied || p.ZCodeKeychainPending != "" || p.ZCodeNoProviderFile
}

// ReadPermitted is framework admission for existing readers. FEEDFIX owns the
// implementations and will consume the same consent/generation contract in its
// router. No credential-reading implementation lives here.
func ReadPermitted(p Paths, now time.Time) Report {
	codexFence := codexRolloutFence() // before admission: a later Forget voids this read's memo writes
	admission := admissionFor(p)
	p.Admission = &admission
	s, mode := admission.State(), admission.Mode()
	r := Report{ConsentStoreEpoch: s.StoreEpoch, ConsentGeneration: s.Generation, SchemaVersion: 1, EvaluatedAt: now.UTC(), Note: note, Accounts: []Account{}}
	if mode == consent.Off || !s.Allows("codex", consent.Local, mode) {
		// WP-17: nothing decoded from Codex rollouts outlives the admission to read them.
		forgetCodexRollouts()
		p.CodexIndex.clear(p.CodexHome)
	}
	if mode == consent.Off {
		reason := "reader-privacy"
		if consent.NewerStore() {
			reason = "consent-newer"
		}
		r.Sources = []SourceStatus{{Source: "readers", Status: "off", Reason: reason}}
		return r
	}
	add := func(a []Account, st SourceStatus) {
		r.Accounts = append(r.Accounts, a...)
		r.Sources = append(r.Sources, st)
	}
	if s.Allows("claude", consent.Local, mode) {
		add(readClaudeCode(p.Cache, p.ClaudeSession, now))
	}
	readPermittedCodex(&r, p, admission, codexFence, now)
	add(readLocal(p.LocalFile, now))
	applyCodexBar(&r, p, now)
	applyNative(&r, p, now)
	for i := range r.Accounts {
		Evaluate(&r.Accounts[i], now)
	}
	if !consent.CurrentFence(s.Fence()) {
		return Report{SchemaVersion: 1, EvaluatedAt: now.UTC(), Accounts: []Account{}, Sources: []SourceStatus{{Source: "readers", Status: "off", Reason: "consent-changed"}}}
	}
	return r
}

// CodexStatusAccount projects only the admitted Codex sources for the local status-line command.
func CodexStatusAccount(cache string, now time.Time) *Account {
	fence := codexRolloutFence()
	admission := consent.Capture()
	p := ProductionWatchPaths(cache)
	p.Admission = &admission
	var report Report
	readPermittedCodex(&report, p, admission, fence, now)
	if len(report.Accounts) == 0 || !consent.CurrentFence(admission.Fence()) {
		return nil
	}
	a := &report.Accounts[0]
	Evaluate(a, now)
	return a
}

func readPermittedCodex(r *Report, p Paths, admission consent.Admission, fence uint64, now time.Time) {
	readPermittedCodexHistory(r, p, admission, fence)
	if p.CodexHome != "" && admission.Allows("codex", consent.Runtime) {
		applyAccount(r, p.Cache, now, admission)
	}
}

func readPermittedCodexHistory(r *Report, p Paths, admission consent.Admission, fence uint64) {
	if admission.Allows("codex", consent.Local) && codexHistoryStillAllowed() {
		accounts, source := readCodexFenced(p, fence)
		r.Accounts = append(r.Accounts, accounts...)
		r.Sources = append(r.Sources, source)
	}
}

// codexHistoryStillAllowed re-reads consent after the memo fence was taken (sampling 11-21 S6).
// A captured admission can predate a Forget of Codex local history that has since completed;
// that Forget already bumped the fence this read took, so only this check keeps the read from
// opening and memoizing rollouts. A Forget that lands after this check bumps the fence again
// and voids the read's memo writes.
func codexHistoryStillAllowed() bool {
	current, mode := consent.Current()
	return current.Allows("codex", consent.Local, mode)
}

// ReadDeclared reads only the user's bounded local.json. It is independent of
// reader admission, so desktop fail-closed/readers-off publications retain the
// user's declarations without opening a tool's state or changing quota output.
func ReadDeclared(p Paths, now time.Time) Report {
	accounts, source := readLocal(p.LocalFile, now)
	r := Report{SchemaVersion: 1, EvaluatedAt: now.UTC(), Note: note, Accounts: accounts, Sources: []SourceStatus{source}}
	for i := range r.Accounts {
		Evaluate(&r.Accounts[i], now)
	}
	return r
}

// ForgetTool deletes only ModelPlan-owned readings while holding the same cache
// locks as the current readers. Attempt gates/identities are retained so revoke,
// reconnect and catalogue rollback cannot reset a provider's request budget.
func ForgetTool(p Paths, tool string) error { return forgetTool(p, tool, true, false, "", "") }

// ForgetToolGuarded is ForgetTool for a retried obligation; see EraseScopeGuarded.
func ForgetToolGuarded(p Paths, tool string, guard consent.EraseGuard) error {
	p.eraseGuard = guard
	return forgetTool(p, tool, true, false, "", "")
}

// cleanupLockWait bounds how long an erase waits for live quota and ledger writers.
var cleanupLockWait = 2 * time.Second

// acquireCleanupLocks takes the observed/*.lock files and the speed ledger locks together. A round that
// finds any of them busy releases what it took (no hold-and-wait) and tries again until wait has passed.
func acquireCleanupLocks(cache, observed string, names []string, wait time.Duration) (func(), bool) {
	locks := make([]func() (func(), bool), 0, len(names)+1)
	for _, name := range names {
		path := filepath.Join(observed, name)
		locks = append(locks, func() (func(), bool) {
			return consent.TryCacheLock(path)
		})
	}
	locks = append(locks, func() (func(), bool) { return speed.LockLedgersForCleanup(cache) })
	return waitForCleanupLocks(wait, locks...)
}

func waitForCleanupLocks(wait time.Duration, locks ...func() (func(), bool)) (func(), bool) {
	deadline := time.Now().Add(wait)
	for {
		releases := make([]func(), 0, len(locks))
		release := func() {
			for i := len(releases) - 1; i >= 0; i-- {
				releases[i]()
			}
		}
		for _, lock := range locks {
			unlock, ok := lock()
			if !ok {
				break
			}
			releases = append(releases, unlock)
		}
		if len(releases) == len(locks) {
			return release, true
		}
		release()
		if !time.Now().Before(deadline) {
			return nil, false
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func forgetAdvice(p Paths, tool string) error {
	if tool != toolid.Codex && tool != toolid.Claude {
		return nil
	}
	if err := p.eraseGuard.Check(); err != nil {
		return err
	}
	return advicestate.Forget(p.Cache, tool, cleanupLockWait)
}

func forgetTool(p Paths, tool string, history, identity bool, scopeClass, scope string) error {
	admission, err := consent.ReaderLockWait()
	if err != nil {
		return err
	}
	defer admission()
	if !consent.ValidTool(tool) {
		return errors.New("invalid tool")
	}
	if err := p.eraseGuard.Check(); err != nil {
		return err
	}
	observed := filepath.Join(p.Cache, "observed")
	if _, err := os.Stat(observed); os.IsNotExist(err) {
		if err := eraseReadSchedule(p.Cache, tool, scope); err != nil {
			return err
		}
		if identity {
			if err := resetFirstRead(p.Cache, tool, true); err != nil {
				return err
			}
		}
		if tool == "codex" {
			forgetCodexRollouts()
		}
		return forgetAdvice(p, tool)
	}
	locks := []string{"native.lock", "codexbar.lock", "cycles.lock", "pace.lock"}
	if tool == "codex" {
		locks = append(locks, "codex-account.lock")
	}
	releaseLocks, ok := acquireCleanupLocks(p.Cache, observed, locks, cleanupLockWait)
	if !ok {
		return errors.New("readings busy; retry disconnect")
	}
	defer releaseLocks()
	// Manual key saves and removals also rewrite native.json. Take their lock before
	// changing anything so that a failure to acquire it leaves the whole erase owed.
	unlockKeys, err := lockManualKeys(p.Cache)
	if err != nil {
		return errors.New("readings busy; retry disconnect")
	}
	defer unlockKeys()
	// Take the provider and identity writers' locks ahead of the erase, including data
	// needed to identify the subscription references owned by this scope.
	native := nativeFor(tool)
	readerFile := readerPath(p.Cache, tool)
	removeReader := false
	if (native == nil || native.Managed != nil) && scopeClass != consent.ExplicitKey && scopeClass != consent.Bridge {
		if _, err := os.Stat(readerFile); err == nil {
			unlock, ok := consent.TryCacheLock(readerFile + ".lock")
			if !ok {
				return errors.New("another provider read is running")
			}
			defer unlock()
			removeReader = true
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	var openCodeRefs []string
	if tool == "opencodego" {
		openCodeRefs = openCodeStoreStampedRefs(p.Cache)
	}
	if identity || len(openCodeRefs) > 0 {
		unlock, ok := consent.TryCacheLock(filepath.Join(observed, "subscriptions.lock"))
		if !ok {
			return errors.New("identity cleanup busy")
		}
		defer unlock()
	}
	// A consent reset can complete while any of the cache locks is held elsewhere.
	// Recheck with the full lock set before mutating either the cache or its memo.
	if err := p.eraseGuard.Check(); err != nil {
		return err
	}
	if history {
		// The history projection checks its own try-lock before removing the first file.
		if err := localusage.ForgetProductionHistoryLocked(p.Cache, tool); err != nil {
			return err
		}
	}
	if err := eraseReadSchedule(p.Cache, tool, scope); err != nil {
		return err
	}
	if identity {
		if err := resetFirstRead(p.Cache, tool, true); err != nil {
			return err
		}
	}
	if tool == "codex" {
		// Sampling 11-20 S1 follow-up: disconnecting Codex or erasing any of its scopes leaves
		// nothing decoded from its rollouts in memory, and voids the memo writes of scans begun
		// before (even when ModelPlan has no observed cache yet).
		forgetCodexRollouts()
	}
	var legacy map[string]string
	if history {
		if err := markHistoryCleared(p.Cache, tool); err != nil {
			return err
		}
		// The per-response accounting ledger is local history too: the boundary hides it from
		// projections, but Forget reports deletion, so the tool's records are erased here, under
		// the same ledger locks and before any success is reported.
		if err := speed.ForgetAccountingLocked(p.Cache, tool); err != nil {
			return err
		}
		legacy = speed.LegacyCursorSources(p.Cache)
	}
	if len(openCodeRefs) > 0 {
		// PRIV-11: a revoke, a key-scope Forget or a disconnect drops the store readings below but
		// keeps identities; mark the legacy shared-basis references they carry, so a later Forget of
		// the store scope still finds them.
		if err := markOpenCodeStoreRefsWithLock(p.Cache, openCodeRefs, nil); err != nil {
			return err
		}
	}
	if identity {
		if err := forgetScopeIdentityLocked(p.Cache, tool, scopeClass, scope); err != nil {
			return err
		}
	}
	if removeReader {
		if err := forgetReaderLocked(p.Cache, tool); err != nil {
			return err
		}
	}
	if scopeClass != consent.Bridge && tool != "claude" {
		if err := forgetProductionReaderState(p.Cache, tool, scope); err != nil {
			return err
		}
	}
	files := []string{}
	quotaOnly := strings.HasSuffix(scope, ".local_history"+consent.QuotaOnlySuffix)
	if tool == "claude" && (history || quotaOnly) {
		files = append(files, "claude-code.json")
	}
	if tool == "codex" && scopeClass != consent.Bridge {
		files = append(files, "codex-account.json")
	}
	if tool == "deepseek" {
		files = append(files, "deepseek-baseline.json") // the separate peak file of an earlier build of this reader
	}
	for _, name := range files {
		if err := os.Remove(filepath.Join(observed, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	names := []string{"native.json", "codexbar.json"}
	if scope == consent.ScopeCodexRuntimeUsage {
		if err := eraseCodexHistory(observed, scope); err != nil {
			return err
		}
	}
	if scope == consent.ScopeClaudeAccountUsageSavedLogin && identity {
		if err := filterQuotaHistoryLedgers(observed, claudeSavedLoginRow); err != nil {
			return err
		}
	}
	if quotaOnly {
		// Quota cycles include unprefixed status-line and runtime readings.
		// Filter their provenance sidecars with them under the same locks.
		if err := filterQuotaHistoryLedgers(observed, func(row map[string]json.RawMessage, _ string, _ []string, _ bool) bool {
			var source string
			_ = json.Unmarshal(row["source"], &source)
			source = strings.TrimPrefix(strings.TrimPrefix(source, "native:"), "codexbar:")
			return source == tool || toolid.LedgerTool(source) == tool
		}); err != nil {
			return err
		}
	}
	if history || identity {
		// A01: the quota-history ledgers' provenance sidecars name the tool's cycles too.
		names = append(names, "cycles.json", "cycles-feeds.json", "pace.json", "pace-feeds.json", "speed.json", "perf.json", "daily-long.json", "imported.json")
	}
	for _, name := range names {
		if zaiAccountScope(scope) && name == "native.json" {
			if err := forgetZaiAccountNative(p.Cache, scope); err != nil {
				return err
			}
			continue
		}
		if scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore && name == "native.json" {
			// macrevb-1388-5: a credential-class scope otherwise leaves native.json alone; the readings taken
			// with OpenCode's stored key are this scope's own data and go with it.
			if err := forgetScopedNative(p.Cache, tool, scope); err != nil {
				return err
			}
			continue
		}
		if scopeClass == consent.Bridge && name == "native.json" || scopeClass == consent.Credential && (name == "native.json" || name == "codexbar.json") {
			continue
		}
		if err := filterCachedSource(filepath.Join(observed, name), name, tool, history, legacy); err != nil {
			return err
		}
	}
	return forgetAdvice(p, tool)
}

// Caller holds the reader and native locks. Preserve the other Z.ai scope and the
// shared native request deadline. Drop captures whose scope cannot be established.
func forgetZaiAccountNative(cache, scope string) error {
	path := nativePath(cache)
	b, status := readBounded(path, 4<<20)
	if status == "missing" {
		return nil
	}
	var doc map[string]json.RawMessage
	if status != "" || json.Unmarshal(b, &doc) != nil {
		return errors.New("cached readings invalid")
	}
	var entries []json.RawMessage
	if raw := doc["providers"]; len(raw) != 0 && json.Unmarshal(raw, &entries) != nil {
		return errors.New("cached readings invalid")
	}
	changed := false
	if raw := doc[zaiMembershipKey]; len(raw) != 0 {
		var memberships map[string]json.RawMessage
		if json.Unmarshal(raw, &memberships) != nil {
			return errors.New("cached membership invalid")
		}
		if _, exists := memberships[scope]; exists {
			delete(memberships, scope)
			doc[zaiMembershipKey], _ = json.Marshal(memberships)
			changed = true
		}
	}
	for i, raw := range entries {
		var e codexbarEntry
		if json.Unmarshal(raw, &e) != nil {
			return errors.New("cached readings invalid")
		}
		if e.Provider == "zai" && (e.Admission == nil || !zaiAccountScope(e.Admission.Scope) || e.Admission.Scope == scope) {
			e.ReadingErasedAt = nil
			ref := glmReferenceOnly(e)
			ref.DetectedKeyRef = ""
			entries[i], _ = json.Marshal(ref)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	if entries != nil {
		doc["providers"], _ = json.Marshal(entries)
	}
	b, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	return writeAtomic(path, append(b, '\n'))
}

// forgetScopedNative removes the tool's native readings stamped with exactly this scope (D529: the OpenCode
// store scope). Readings under the tool's other scopes, other tools and the shared native request deadline stay.
// Caller holds the reader and native locks.
func forgetScopedNative(cache, tool, scope string) error {
	path := nativePath(cache)
	b, status := readBounded(path, 4<<20)
	if status == "missing" {
		return nil
	}
	var doc map[string]json.RawMessage
	if status != "" || json.Unmarshal(b, &doc) != nil {
		return errors.New("cached readings invalid")
	}
	var entries []json.RawMessage
	if raw := doc["providers"]; len(raw) != 0 && json.Unmarshal(raw, &entries) != nil {
		return errors.New("cached readings invalid")
	}
	kept := make([]json.RawMessage, 0, len(entries))
	for _, raw := range entries {
		var e codexbarEntry
		if json.Unmarshal(raw, &e) != nil {
			return errors.New("cached readings invalid")
		}
		if e.Provider == tool && e.Admission != nil && e.Admission.Scope == scope {
			continue
		}
		kept = append(kept, raw)
	}
	if len(kept) == len(entries) {
		return nil
	}
	if tool == toolid.OpenCodeGo {
		delete(doc, "openCodeKeyCheck")
	}
	doc["providers"], _ = json.Marshal(kept)
	out, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	return writeAtomic(path, append(out, '\n'))
}

// filterCachedSource is shared by disconnect and local-history scope cleanup.
// The caller owns the relevant reader/ledger locks. Each replacement is atomic.
// legacy attributes source-less log cursors (speed.LegacyCursorSources), taken once before any
// ledger is rewritten.
func filterCachedSource(path, name, tool string, history bool, legacy map[string]string) error {
	return filterCachedSourceWithWriter(path, name, tool, history, legacy, writeAtomic)
}
func filterCachedSourceWithWriter(path, name, tool string, history bool, legacy map[string]string, replace func(string, []byte) error) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	b, err := io.ReadAll(io.LimitReader(f, (4<<20)+1))
	f.Close()
	if err != nil || len(b) > 4<<20 {
		return errors.New("cached readings unreadable")
	}
	var doc map[string]json.RawMessage
	if json.Unmarshal(b, &doc) != nil {
		return errors.New("cached readings invalid")
	}
	if name == "native.json" && tool == toolid.OpenCodeGo {
		delete(doc, "openCodeKeyCheck")
	}
	if name == "native.json" && tool == "zai" {
		delete(doc, zaiMembershipKey)
	}
	if name == "native.json" {
		// macrevb-1447-2: balances and their since-top-up marks go with the reading, as does its change time.
		for _, key := range []string{"balances", "balanceMarks", "rhythmChanges"} {
			if len(doc[key]) == 0 || string(doc[key]) == "null" {
				continue
			}
			var byProvider map[string]json.RawMessage
			if json.Unmarshal(doc[key], &byProvider) != nil {
				return errors.New("cached balances invalid")
			}
			delete(byProvider, tool)
			doc[key], _ = json.Marshal(byProvider)
		}
	}
	keys := []string{"providers"}
	if name == "cycles.json" || name == "pace.json" || name == "cycles-feeds.json" || name == "pace-feeds.json" {
		keys = []string{"cycles"}
	}
	if name == "pace.json" {
		keys = append(keys, "days")
	}
	if name == "speed.json" || name == "daily-long.json" || name == "imported.json" {
		keys = []string{"rows"}
	}
	if name == "daily-long.json" {
		keys = append(keys, "subagents")
	}
	if name == "imported.json" {
		keys = []string{"rows", "projects"} // the per-day project sums go with the rows (HIST-IMP-10)
	}
	if name == "perf.json" {
		keys = []string{"rows", "shed", "sessions", "hourly", "live"}
	}
	removed := false
	for _, key := range keys {
		if doc[key] == nil || string(doc[key]) == "null" {
			continue
		}
		var rows []map[string]json.RawMessage
		if json.Unmarshal(doc[key], &rows) != nil {
			return errors.New("cached rows invalid")
		}
		kept := []map[string]json.RawMessage{}
		for _, row := range rows {
			var id string
			if key == "providers" {
				json.Unmarshal(row["provider"], &id)
			} else {
				json.Unmarshal(row["source"], &id)
				if !history && !strings.HasPrefix(id, "native:") && !strings.HasPrefix(id, "codexbar:") {
					kept = append(kept, row)
					continue
				}
				id = strings.TrimPrefix(strings.TrimPrefix(id, "native:"), "codexbar:")
				id = ledgerOwner(id)
			}
			if id != tool {
				kept = append(kept, row)
			}
		}
		removed = removed || len(kept) != len(rows)
		doc[key], _ = json.Marshal(kept)
	}
	// Quota cleanup can remove provider readings from these mixed ledgers.
	// Leave the usage files alone when no such readings were present.
	if !history && !removed && (name == "speed.json" || name == "perf.json" || name == "daily-long.json" || name == "imported.json") {
		return nil
	}
	if history && (name == "speed.json" || name == "perf.json") {
		if err := dropToolLedgerState(doc, tool, legacy); err != nil {
			return err
		}
	}
	// The importer's per-source coverage (dates and grant) goes with that source's imported rows.
	if name == "imported.json" && history && doc["coverage"] != nil && string(doc["coverage"]) != "null" {
		var coverage map[string]json.RawMessage
		if json.Unmarshal(doc["coverage"], &coverage) != nil {
			return errors.New("cached coverage invalid")
		}
		for source := range coverage {
			if ledgerOwner(source) == tool {
				delete(coverage, source)
			}
		}
		doc["coverage"], _ = json.Marshal(coverage)
	}

	b, _ = json.Marshal(doc)
	if err := replace(path, append(b, '\n')); err != nil {
		return err
	}
	return nil
}

func ledgerOwner(source string) string {
	if tool := toolid.LedgerTool(source); tool != "" {
		return tool
	}
	return source
}

// dropToolLedgerState removes the per-tool residue the row filter cannot see: Claude's counted
// request hashes, the tool's log cursors (path hash, offset, last-read date, skip mark and Codex's
// cumulative totals) and its agent-database cursors (keyed "<source>:<file key>"). A cursor an
// earlier build wrote without a source is attributed by cached ledger evidence and keeps that
// source. One that cannot be attributed goes too: it may be the cleared tool's, and its key, offset
// and date would then be that tool's history. What keeps the cleared history from
// being counted again is the clear boundary (speed.MarkCleared), written before this runs.
func dropToolLedgerState(doc map[string]json.RawMessage, tool string, legacy map[string]string) error {
	if tool == "claude" {
		delete(doc, "counted")
	}
	if len(doc["files"]) > 0 && string(doc["files"]) != "null" {
		var files map[string]struct {
			Source string `json:"source"`
		}
		if json.Unmarshal(doc["files"], &files) != nil {
			return errors.New("cached cursors invalid")
		}
		var kept map[string]map[string]json.RawMessage
		if json.Unmarshal(doc["files"], &kept) != nil {
			return errors.New("cached cursors invalid")
		}
		for key, cursor := range files {
			source := cursor.Source
			if source == "" && legacy[key] != "" {
				source = legacy[key]
				if kept[key] == nil {
					kept[key] = map[string]json.RawMessage{}
				}
				kept[key]["source"], _ = json.Marshal(source)
			}
			if source == "" || ledgerOwner(source) == tool {
				delete(kept, key)
			}
		}
		doc["files"], _ = json.Marshal(kept)
	}
	if len(doc["stores"]) > 0 && string(doc["stores"]) != "null" {
		var stores map[string]json.RawMessage
		if json.Unmarshal(doc["stores"], &stores) != nil {
			return errors.New("cached stores invalid")
		}
		for key := range stores {
			source, _, _ := strings.Cut(key, ":")
			if ledgerOwner(source) == tool {
				delete(stores, key)
			}
		}
		doc["stores"], _ = json.Marshal(stores)
	}
	return nil
}

// markHistoryCleared sets the tool's clear boundary (and, for a database tool, the row its
// database was cleared through) before its ledger state is removed, so a
// failure part way leaves the boundary in place rather than cursors gone without one. The caller
// holds the ledger locks.
func markHistoryCleared(cache, tool string) error {
	if err := speed.MarkCleared(cache, tool, time.Now()); err != nil {
		return err
	}
	return speed.MarkClearedDB(cache, tool)
}

// active: the providers whose selected backend is this one and runs.
func active(p Paths, backend string) []Selection {
	ss, err := Selections(p)
	if err != nil {
		return nil
	}
	var out []Selection
	for _, s := range ss {
		if backend == BackendNative && ManualKeyNeedsApp(p, s.Provider) {
			continue // P2-54: the app holds this key; the command line alone does not read it
		}
		if s.Backend == backend && s.Blocked == "" {
			out = append(out, s)
		}
	}
	return out
}

// CodexBarActive: the providers read through CodexBar now.
func CodexBarActive(p Paths) []string {
	var out []string
	for _, s := range active(p, BackendCodexBar) {
		out = append(out, s.Provider)
	}
	return out
}

// Overridden: connections.json decides the provider, so codexbar.json no longer does.
func Overridden(p Paths, provider string) (Selection, bool) {
	entries, err := LoadConnections(p.ConnectionsFile)
	if err != nil {
		return Selection{}, false
	}
	for _, s := range entries {
		if s.Provider == provider {
			b := s.Backend
			if !s.Enabled {
				b = BackendOff
			}
			return Selection{Provider: provider, Backend: b, Origin: "connections.json"}, true
		}
	}
	return Selection{}, false
}

// SetConnection writes (or replaces) the provider's entry; the rest of the file is kept.
func SetConnection(file string, s QuotaSource) error {
	if err := s.check(); err != nil {
		return err
	}
	entries, err := LoadConnections(file)
	if err != nil {
		return err
	}
	out := []QuotaSource{s}
	for _, e := range entries {
		if e.Provider != s.Provider {
			out = append(out, e)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Provider < out[j].Provider })
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(connectionsFile{SchemaVersion: 1, QuotaSources: out}, "", "  ")
	return writeAtomic(file, append(b, '\n'))
}

// nativeOff: MODELPLAN_NATIVE=off stops every native quota reader.
func nativeOff() bool {
	v := strings.ToLower(os.Getenv("MODELPLAN_NATIVE"))
	return v == "off" || v == "0" || v == "false"
}

func ProviderName(provider string) string {
	if n := nativeFor(provider); n != nil && n.Name != "" {
		return n.Name
	}
	return CodexBarProviders[provider].Name
}
