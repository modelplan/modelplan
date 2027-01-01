package quota

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/keychain"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Native quota readers: this client asks the vendor's own usage endpoint with an API key the user
// keeps in an environment variable, for the providers connections.json sets to native. The key is
// read from the environment at the moment of the request, sent only to the vendor's fixed host and
// never written, logged or cached. Hosts are compiled in; configuration picks a region, never a
// URL. The default interval is 10 minutes. The runtime readers on the shared rhythm use #3166 and the
// sanitised reading is cached in <cache>/observed/native.json. Ported from CodexBar's providers
// (MIT, github.com/steipete/CodexBar); see each reader for the upstream revision.

const (
	NativeEvery      = 10 * time.Minute
	nativeRetryAfter = 30 * time.Minute
	nativeKeep       = QuotaWindowKeep
	zcodeKeep        = QuotaWindowKeep
	nativeTimeout    = 20 * time.Second
	nativeMaxBody    = 1 << 20
)

// nativeReader is one compiled reader: its regions (the first is the default), the default key
// variable ("" for a reader that asks the agent's own CLI, which keeps the sign-in) and the fetch,
// which returns a cache entry (Status ok or error, never the key).
type nativeReader struct {
	Name    string
	Regions []string
	KeyEnv  string
	Collect func(ctx context.Context, c *http.Client, cache string, now time.Time) nativeCacheEntry
	Fetch   func(ctx context.Context, c *http.Client, region, key string, now time.Time) nativeCacheEntry
	// Balance: a prepaid-balance reader (DeepSeek, D543). It returns the sanitised balance beside the entry; the
	// balance is kept in nativeSnap.Balances, never in the entry, and the reading has no windows.
	Balance    func(ctx context.Context, c *http.Client, region, key string, now time.Time) (nativeCacheEntry, *Credits)
	Managed    func(context.Context, *http.Client, readerContext) readerOutcome
	Profiles   func() []ReaderProfile
	BudgetPath func(string) string
	// AttemptRecorded: a failed read keeps the earlier reading with its time, so only the attempt
	// record says that a call read. Without it the first automatic failure is not withheld (D202).
	AttemptRecorded bool
	// LoginFiles: the profile's sign-in files besides its AccountFile, stamped (never opened) so
	// a new sign-in can end a failure back-off (G3-103). They are not part of the profile key.
	LoginFiles func(ReaderProfile) []string
}

func (n *nativeReader) budgetDue(cache string, now time.Time) bool {
	return n.BudgetPath == nil || readBudgetDue(n.BudgetPath(cache), now)
}

func nativePrivacyAllows() bool {
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("MODELPLAN_READERS")))
	return mode == "" || mode == "automatic" || mode == "passive"
}

func legacyNativeReader(p Paths, provider string) bool {
	n := nativeFor(provider)
	if n == nil {
		return true
	}
	if n.Managed == nil {
		return true
	}
	if n.Fetch == nil {
		return false
	}
	if p.ReaderAccess != nil {
		if _, exists := p.ReaderAccess.Grants[provider]; exists {
			return false
		}
	}
	return true
}

// readerAdapter is the contract for native quota providers. Discovery returns
// only paths or process metadata. Read supplies the existing admitted collector
// and ParseWindows returns window facts or a bounded reader error code.
type readerAdapter interface {
	contract.Provider
	Detect(context.Context) adapterTarget
	Read() *nativeReader
	ParseWindows(json.RawMessage, time.Time) nativeCacheEntry
}

// routeSelector is implemented by an adapter whose routes need different grants: a scope refresh is
// authorised for the one selected route, never for the vendor as a whole.
type routeSelector interface{ SelectedRoute(Paths) string }

// accountCollector is implemented by an adapter that owns its account snapshot, lock and read budget
// instead of sharing the native cache: its Read returns nil and it has no shared reader.
type accountCollector interface {
	CollectAccount(context.Context, Paths, time.Time) error
}

type adapterTarget struct {
	profiles []ReaderProfile
	runtime  string
	servers  []AntigravityServer
}

var readerAdapters = map[string]readerAdapter{}

func registerReaderAdapter(adapter readerAdapter) {
	vendor := adapter.Vendor()
	for _, route := range adapter.Routes() {
		scope, ok := consent.Definition(route.Permission)
		if !ok || scope.Class == consent.Local || scope.Tool != vendor {
			panic("invalid reader adapter scope")
		}
	}
	if readerAdapters[vendor] != nil {
		panic("duplicate reader adapter")
	}
	reader := adapter.Read()
	if _, collects := adapter.(accountCollector); collects == (reader != nil) {
		panic("reader adapter needs one collector")
	}
	if err := providers.Register(adapter); err != nil {
		panic("invalid reader adapter routes: " + err.Error())
	}
	readerAdapters[vendor] = adapter
}

func nativeFor(provider string) *nativeReader {
	if adapter := readerAdapters[provider]; adapter != nil {
		return adapter.Read()
	}
	return nil
}

// Account collectors own their snapshots and stay out of shared cache operations.
func sharedReaders(yield func(string, *nativeReader) bool) {
	for vendor, adapter := range readerAdapters {
		if reader := adapter.Read(); reader != nil && !yield(vendor, reader) {
			return
		}
	}
}

// NativeReader: the provider has a native reader, with its regions and default key variable.
func NativeReader(provider string) (regions []string, keyEnv string, ok bool) {
	n := nativeFor(provider)
	if n == nil {
		return nil, "", false
	}
	return n.Regions, n.KeyEnv, true
}

const zaiMembershipKey = "zaiMembership"

type nativeSnap struct {
	OpenCodeKeyCheck *nativeKeyCheck `json:"openCodeKeyCheck,omitempty"`
	// RhythmChanges records the last time each runtime's figures moved (#3345).
	RhythmChanges map[string]time.Time             `json:"rhythmChanges,omitempty"`
	SchemaVersion int                              `json:"schemaVersion"`
	ObservedAt    time.Time                        `json:"observedAt"`
	Providers     []nativeCacheEntry               `json:"providers"`
	Balances      map[string]*Credits              `json:"balances,omitempty"`
	BalanceMarks  map[string]*balanceMarks         `json:"balanceMarks,omitempty"`
	ZaiMembership map[string]*consent.CaptureStamp `json:"zaiMembership,omitempty"`
	ZaiRefresh    *ZaiRefreshDiagnostic            `json:"zaiRefresh,omitempty"`
}

// balance: the cached prepaid balance of a provider; nil-safe.
func (s *nativeSnap) balance(provider string) *Credits {
	if s == nil {
		return nil
	}
	return s.Balances[provider]
}

func nativePath(cache string) string { return filepath.Join(cache, "observed", "native.json") }

func loadNative(cache string) *nativeSnap {
	if cache == "" {
		return nil
	}
	b, status := readBounded(nativePath(cache), 256<<10)
	if status != "" {
		return nil
	}
	return decodeNativeSnapshot(b)
}

func decodeNativeSnapshot(b []byte) *nativeSnap {
	var s nativeSnap
	if json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return nil
	}
	return &s
}

// nativeMemory keeps, per cache folder, the last snapshot this process loaded or published with the size
// and modification time of the file it came from (b12-owner-1). It is used only when the file is there but
// cannot be read right now, and only while the file is still the very one remembered: a Forget, a key
// change or another writer changes size or time, so an erased reading is never brought back.
var nativeMemory sync.Map // cache folder -> nativeMemo

type nativeMemo struct {
	size int64
	mod  time.Time
	snap *nativeSnap
}

func rememberNative(cache string, s *nativeSnap) {
	if cache == "" || s == nil {
		return
	}
	if info, err := os.Lstat(nativePath(cache)); err == nil && info.Mode().IsRegular() {
		nativeMemory.Store(cache, nativeMemo{size: info.Size(), mod: info.ModTime(), snap: s})
	}
}

var readKeptNativeSnapshot = readBounded

// loadNativeKept is loadNative for a round that rewrites native.json: a snapshot that could not be read
// (a transient error, a half-seen file) must not read as "nothing was cached", or the round would publish a
// snapshot that forgot every provider's last good reading. It retries once, then falls back to the
// snapshot this process remembers if the file is unchanged since.
func loadNativeKept(cache string) (*nativeSnap, error) {
	if cache == "" {
		return nil, nil
	}
	for attempt := 0; attempt < 2; attempt++ {
		b, status := readKeptNativeSnapshot(nativePath(cache), 256<<10)
		switch status {
		case "":
			if s := decodeNativeSnapshot(b); s != nil {
				rememberNative(cache, s)
				return s, nil
			}
		case "unreadable":
		default:
			return nil, nil // missing, unsafe or too large: there is nothing to keep
		}
		if attempt == 0 {
			time.Sleep(20 * time.Millisecond)
		}
	}
	if m, ok := nativeMemory.Load(cache); ok {
		if info, err := os.Lstat(nativePath(cache)); err == nil && info.Mode().IsRegular() &&
			info.Size() == m.(nativeMemo).size && info.ModTime().Equal(m.(nativeMemo).mod) {
			return m.(nativeMemo).snap, nil
		}
	}
	b, status := readKeptNativeSnapshot(nativePath(cache), 256<<10)
	if status == "" {
		s := decodeNativeSnapshot(b)
		rememberNative(cache, s)
		return s, nil
	}
	if status == "unreadable" {
		// An existing snapshot that cannot be read right now (b12-owner-1, audit MP-08): a cold engine
		// has no memory of it, and replacing it would erase every provider's last good reading. The
		// round waits; a corrupt file (parsed badly) is the one case that is rewritten.
		return nil, fmt.Errorf("native snapshot unreadable, refresh deferred: %w", consent.ErrReaderBusy)
	}
	return nil, nil
}

func antigravityRetryFor(p Paths, provider string) bool {
	return provider == "antigravity" && antigravityRetryDue(p)
}

// A repeated sign-in ends the pause but keeps the ordinary reader floor and any
// server hold. Both callers still check the deadlines from zaiRefreshDeadlines.
func newZCodeRoute(p Paths, provider string, now time.Time) bool {
	return provider == "zai" && (zcodeGenerationRetryDue(p, now) || zcodeRepeatedSignIn(p))
}

func zcodeRepeatedSignIn(p Paths) bool {
	return zcodeLoginRoute(p, zaiVendor) && FirstReadPaused(p, zaiVendor) && zcodeSignedInAgain(p, loadZaiConfigState(p.Cache))
}

// zaiTakeoverDue: the source that takes over from a refused GLM key was not read yet (#2986). It is another
// source, so the never-read pause (#3001) does not hold its first try.
func zaiTakeoverDue(p Paths, provider string) bool {
	if provider != zaiVendor {
		return false
	}
	budget, err := readReaderAttempt(p.Cache, provider)
	if err != nil {
		return false
	}
	_, due := zaiPassedKeyRetryAt(p, budget)
	return due
}

// NativeDue: a native provider runs and its cached reading is missing or old enough.
func NativeDue(p Paths, now time.Time) bool {
	if !nativePrivacyAllows() {
		return false
	}
	if claudeSessionsDue(p, now) {
		return true
	}
	for provider, n := range sharedReaders {
		if n.Managed != nil && managedDue(p, provider, now) {
			return true
		}
	}
	on := active(p, BackendNative)
	legacy := on[:0]
	for _, x := range on {
		// Use the same ZCode retry rule as the dispatcher (macrevb-1413-1).
		if !legacyNativeReader(p, x.Provider) {
			continue
		}
		newRoute := newZCodeRoute(p, x.Provider, now)
		if (newRoute || antigravityRetryFor(p, x.Provider) || zaiTakeoverDue(p, x.Provider) || !FirstReadPaused(p, x.Provider)) && (nativeFor(x.Provider).budgetDue(p.Cache, now) || newRoute) {
			legacy = append(legacy, x)
		}
	}
	on = legacy
	if len(on) == 0 || p.Cache == "" {
		return false
	}
	by := map[string]nativeCacheEntry{}
	if s := loadNative(p.Cache); s != nil {
		for _, e := range s.Providers {
			by[e.Provider] = e
		}
	}
	for _, x := range on {
		if d, err := legacyRefreshDeadlines(p, x.Provider, by[x.Provider], now); err == nil && !now.Before(d.auto) {
			return true
		}
	}
	return false
}

// nativeClient: tests point it at a local server.
var nativeClient = &http.Client{Timeout: nativeTimeout}

// RefreshNative asks each due native provider once and caches the sanitised readings. One at a time.
func RefreshNative(ctx context.Context, p Paths, now time.Time) error {
	return refreshNative(ctx, p, now, false)
}

// RefreshNativeProviders narrows the existing dispatcher to compiled provider
// IDs. It shares all normal locks, reservations, collectors and publication.
func RefreshNativeProviders(ctx context.Context, p Paths, now time.Time, providers []string) error {
	selected := map[string]bool{}
	for _, provider := range providers {
		selected[provider] = true
	}
	return refreshNativeSelected(ctx, p, now, false, selected)
}
func refreshNative(ctx context.Context, p Paths, now time.Time, diagnostic bool) error {
	return refreshNativeSelected(ctx, p, now, diagnostic, nil)
}
func refreshNativeSelected(ctx context.Context, p Paths, now time.Time, diagnostic bool, selected map[string]bool) error {
	if !nativePrivacyAllows() || ctx.Err() != nil {
		return errors.New("personal readers are suspended")
	}
	admission, err := consent.ReaderLockContext(ctx)
	if err != nil {
		return err
	}
	defer admission()
	state, err := consent.Load(consent.Path())
	if err != nil {
		return err
	}
	if p.Admission != nil && p.Admission.Fence() != state.Fence() {
		return errors.New("consent changed; refresh stopped")
	}
	// Classify the provider file only during a live, admitted read, under the
	// consent reader lock. Route discovery itself remains metadata-only.
	rerouted := false
	if g, ok := p.ReaderAccessGrant("zai"); ok && g.ConfigSource != nil && g.ConfigSource.Tool == "zcode" &&
		(selected == nil || selected["zai"]) && (g.StillValid == nil || g.StillValid()) {
		if zcodeProviderFileKeylessKept(p.Cache, g.ConfigSource.SettingsPath, g.Publish) == zcodeProviderKeyless {
			// Paths is passed by value but its grants map is shared with callers.
			// Reselect only this refresh; planners may be reading the original map.
			grants := make(map[string]ReaderGrant, len(p.ReaderAccess.Grants))
			for id, grant := range p.ReaderAccess.Grants {
				grants[id] = grant
			}
			p.ReaderAccess = &ReaderAccess{Grants: grants}
			home, _ := os.UserHomeDir()
			_, mode := consent.Current()
			applyZCodeLogin(&p, home, state, mode, glmSourceConfigured(p))
			passOverRefusedPastedKey(&p, state, mode)
			// The key route is gone when the saved login took over, or when the login is still
			// waiting for its Keychain choice (D380) and so holds no route at all.
			_, hasRoute := p.ReaderAccessGrant("zai")
			rerouted = zcodeLoginRoute(p, "zai") || !hasRoute
		}
	}
	if g, ok := p.ReaderAccessGrant("zai"); ok && zcodeLoginRoute(p, "zai") && (selected == nil || selected["zai"]) &&
		(g.StillValid == nil || g.StillValid()) {
		// b8-owner-6: the sign-in route was kept over a provider file whose new revision has not been scanned. Scan it
		// under the key scope's own admission; a file that now selects a key moves the route back (quick retry).
		home, _ := os.UserHomeDir()
		_, mode := consent.Current()
		file := ZCodeProviderConfig(home)
		// #2986: only a provider file that may be the route is scanned: beside another chosen source (a refused
		// Claude Code or environment key) it is never opened, and the sign-in would otherwise never be read.
		_, eligible := defaultZCodeGrantBeside(home, state, mode, glmSourceConfigured(p), zaiRefusedPastedBesideDefault(p, state))
		if eligible && !loadZaiRefusedKeys(p.Cache).providerFile(file) &&
			zcodeProviderFileKeylessKept(p.Cache, file, func(write func() error) error { return consent.Publish(state.Fence(), write) }) == zcodeProviderKeyed {
			noteZaiDispatchDeferred(ctx, p, "zai", now)
			blackboxSkip(ctx, p.Cache, "zai", "saved-login", "route_moved")
			return fmt.Errorf("zai route moved to the provider key: %w", consent.ErrReaderBusy)
		}
	}
	scope, _ := ctx.Value(refreshScopeKey{}).(string)
	if scope != "" && (!zaiScopeMatches(p, scope) || rerouted && scope == consent.ScopeZaiAccountUsageAPIKey) {
		if rerouted {
			// The memory-only keyless classification moved the route to the saved login during
			// this check (first read after each engine start). Nothing was read or sent: defer
			// with a quick retry, whose fresh plan follows the new route (#1182 sampling).
			blackboxSkip(ctx, p.Cache, "zai", "saved-login", "route_moved")
			noteZaiDispatchDeferred(ctx, p, "zai", now)
			return fmt.Errorf("zai route moved to the saved login: %w", consent.ErrReaderBusy)
		}
		return errors.New("reader scope does not match selected route")
	}
	sessionRead := false
	if selected == nil && !diagnostic {
		sessionRead = refreshProductionClaudeSessions(ctx, p, now)
	} else if selected == nil && claudeSessionsDue(p, now) && diagnosticSessionDue(p, now) {
		if err := reserveReaderAttempt(p.Cache, "claude-session", now.Add(5*time.Minute)); err != nil {
			return err
		}
		sessionRead = refreshProductionClaudeSessions(ctx, p, now)
	}
	on := active(p, BackendNative)
	legacy := on[:0]
	for _, x := range on {
		if (selected == nil || selected[x.Provider]) && legacyNativeReader(p, x.Provider) {
			legacy = append(legacy, x)
		}
	}
	on = legacy
	managed := []string{}
	for provider, n := range sharedReaders {
		if (selected == nil || selected[provider]) && n.Managed != nil {
			if _, allowed := readerAllowed(p, provider); allowed {
				managed = append(managed, provider)
			}
		}
	}
	if len(on) == 0 && len(managed) == 0 {
		if sessionRead {
			return nil
		}
		for _, provider := range slices.Sorted(maps.Keys(manualKeyProviders)) {
			if (selected == nil || selected[provider]) && ManualKeyNeedsApp(p, provider) {
				return errors.New(ManualKeyNeedsAppText(provider, "en"))
			}
		}
		return errors.New("no native provider is on")
	}
	unlock, ok := consent.TryCacheLock(filepath.Join(p.Cache, "observed", "native.lock"))
	if !ok {
		for _, x := range on {
			// P2-06: the doctor's refresh lost the shared lock before any read: note the cause.
			noteZaiDispatchDeferred(ctx, p, x.Provider, now)
			if route := nativeBlackboxRoute(p, x); route != "" && blackbox.Enabled(p.Cache) {
				blackboxSkip(ctx, p.Cache, x.Provider, route, "busy")
			}
		}
		return fmt.Errorf("another refresh is running: %w", consent.ErrReaderBusy)
	}
	defer unlock()
	var refreshErr error
	// D692: black-box rounds for this refresh. Each is written after the publication; one whose
	// reading was not published while consent changed keeps only a consent skip, no answers (D692-3).
	var pendingRounds []nativeBlackboxRound
	// Every read of this round that took a reservation. settleReadings ends them all in one place, whichever
	// way the refresh returns, while native.lock is still held; readingEnd.keeps decides for each.
	var readings []*roundReading
	var generations map[string]uint64
	settled := false
	settleReadings := func(publishErr error) {
		if settled {
			return
		}
		settled = true
		changed := errors.Is(publishErr, consent.ErrChanged) || !consent.CurrentFence(state.Fence())
		var current map[string]uint64
		if changed && len(readings) > 0 {
			// A refused publication never reaches its key check. Read the completed
			// replacements under the same lock before settling the discarded reads.
			if unlockKeys, err := lockManualKeys(p.Cache); err == nil {
				current = manualKeyGenerations(p.Cache)
				unlockKeys()
			}
		}
		for _, r := range readings {
			r.end.consentChanged = changed
			if current != nil && ManualKeyProvider(r.provider) && current[r.provider] != generations[r.provider] {
				r.end.keyChanged = true
			}
			r.end.unsent = r.end.unsent || (changed || r.end.keyChanged) && !r.sent.Load()
			r.lease.settle(r.end)
		}
	}
	defer func() { settleReadings(nil) }()
	defer func() {
		for _, pending := range pendingRounds {
			r := pending.round
			if !r.Committed() && !consent.CurrentFence(state.Fence()) {
				r.Discard("consent")
			}
			r.Finish()
		}
	}()
	sort.Strings(managed)
	for _, provider := range managed {
		if err := refreshManaged(ctx, p, provider, now); err != nil {
			if !diagnostic {
				return err
			}
			refreshErr = err
		}
	}
	if len(on) == 0 {
		return refreshErr
	}
	home, _ := os.UserHomeDir()
	// The key generations before anything is read or carried over from the cache. A key replaced or removed after this
	// (manualkey.go bumps its provider's generation under the short snapshot-write lock) invalidates every reading of
	// that provider in this refresh, fresh or carried; the publish below compares under the same lock.
	// The generations and the cache are read together under lockManualKeys (short, no network), so they come from one
	// consistent state: a key change in progress holds the same lock for its whole cache removal and generation bump.
	unlockSnapshot, lockErr := lockManualKeys(p.Cache)
	if lockErr != nil {
		return lockErr
	}
	generations = manualKeyGenerations(p.Cache)
	previous := map[string]nativeCacheEntry{}
	old, keptErr := loadNativeKept(p.Cache)
	if keptErr != nil {
		unlockSnapshot()
		return keptErr
	}
	if old != nil {
		for _, entry := range old.Providers {
			previous[entry.Provider] = entry
		}
	}
	unlockSnapshot()
	if old, ok := previous["opencodego"]; ok && old.Admission != nil && old.Admission.Scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore {
		// PRIV-11: this pass may replace or drop the cached store reading (a new read, a failure, a
		// withdrawn admission). Mark a reference an older build made for it under the shared key basis
		// first, so Forget of the store scope still finds it. Nothing is read. Busy: nothing is
		// replaced in this pass, and the next pass marks it.
		if err := markOpenCodeStoreRefs(p.Cache, []string{old.SubscriptionRef}, now); err != nil {
			return err
		}
	}
	s := &nativeSnap{SchemaVersion: 1, ObservedAt: now.UTC(), Providers: []nativeCacheEntry{},
		RhythmChanges: map[string]time.Time{},
		ZaiMembership: zaiMembership(p.Cache, old, state), Balances: map[string]*Credits{}, BalanceMarks: map[string]*balanceMarks{}}
	if old != nil {
		s.ZaiRefresh = old.ZaiRefresh
		for provider, at := range old.RhythmChanges {
			if _, ok := previous[provider]; ok {
				s.RhythmChanges[provider] = at
			}
		}
		for provider, c := range old.Balances {
			s.Balances[provider] = c
		}
		for provider, m := range old.BalanceMarks {
			s.BalanceMarks[provider] = m
		}
	}
	keepReading := func(entry nativeCacheEntry) {
		s.Providers = append(s.Providers, entry)
		if entry.Provider == toolid.OpenCodeGo {
			s.OpenCodeKeyCheck = old.OpenCodeKeyCheck
		}
	}
	carried := []string{}
	for provider := range previous {
		// Not part of this refresh, or (P2-54) left to the app that holds its key.
		if selected != nil && !selected[provider] || ManualKeyNeedsApp(p, provider) {
			carried = append(carried, provider)
		}
	}
	sort.Strings(carried)
	for _, provider := range carried {
		keepReading(previous[provider])
	}
	var zaiAttempt zaiKeyAttempt // the GLM key this round sends, and whether the provider answered for it
	zaiAnswered, zaiAnswer := false, ""
	for _, x := range on {
		if !consent.CurrentFence(state.Fence()) {
			return errors.New("consent changed; refresh stopped")
		}
		var e nativeCacheEntry
		n := nativeFor(x.Provider)
		named, stampScope, hidden, storeKey := hiddenNative(ctx, p, x, state.Fence())
		keepHidden := func(named nativeCacheEntry) error {
			if stampScope == "" {
				stampScope = captureScope(p, x.Provider)
			}
			named.Provider, named.Source, named.ObservedAt = x.Provider, "api", now.UTC()
			named.Region, named.KeyEnv = x.Region, x.KeyEnv
			named.Admission, named.ReadingGeneration = state.CaptureStamp(stampScope), legacyReadingGeneration(p, x.Provider)
			if ManualKeyProvider(x.Provider) {
				named.ManualKeyGeneration = generations[x.Provider]
			}
			// The entry it replaces may still hold the next read back.
			if next, err := legacyNativeNext(p.Cache, x.Provider, previous[x.Provider]); err != nil {
				return err
			} else if !next.IsZero() {
				named.NativeNextAttemptAt = &next
			}
			delete(s.Balances, x.Provider)
			delete(s.BalanceMarks, x.Provider)
			delete(s.RhythmChanges, x.Provider)
			s.Providers = append(s.Providers, named)
			return nil
		}
		if hidden {
			if err := keepHidden(named); err != nil {
				return err
			}
			continue
		}
		roundCtx, bb := ctx, (*blackbox.Round)(nil)
		if route := nativeBlackboxRoute(p, x); route != "" {
			roundCtx, bb = blackbox.Begin(ctx, p.Cache, x.Provider, blackboxTrigger(ctx))
			bb.Route(route)
		}
		retry := antigravityRetryFor(p, x.Provider)
		deadlines, err := legacyRefreshDeadlines(p, x.Provider, previous[x.Provider], now)
		if err != nil && !diagnostic && (x.Provider == zaiVendor || IsManualRefresh(ctx)) {
			return err
		}
		due := err == nil && !now.Before(deadlines.next(IsManualRefresh(ctx))) && (retry || n.budgetDue(p.Cache, now))
		// #3001: a tool never read pauses after five failed reads until a new sign-in or a user request.
		keepPastReading(p.Cache, x.Provider)
		if !retry && !diagnostic && !askedByUser(ctx) && !newZCodeRoute(p, x.Provider, now) && !zaiTakeoverDue(p, x.Provider) && FirstReadPaused(p, x.Provider) {
			due = false
		}
		if !due {
			if old, ok := previous[x.Provider]; ok {
				// Migrate an older capture's deadline before cache-only status
				// projection can change its generation or availability.
				next, err := legacyNativeNext(p.Cache, x.Provider, old)
				if err == nil && !next.IsZero() {
					if err := reserveReaderAttempt(p.Cache, x.Provider, next); err != nil {
						return err
					}
				}
				keepReading(projectLegacyNativeCache(ctx, p, x.Provider, old, now))
			}
			noteZaiDispatchDeferred(ctx, p, x.Provider, now)
			bb.Skip("not_due")
			bb.Cache("unchanged", "")
			pendingRounds = pend(pendingRounds, x.Provider, bb)
			continue
		}
		reserve := 5 * time.Minute
		if x.Provider == "antigravity" {
			reserve = antigravityRecheck // the reader's own gates hold the other states for five minutes or more
		}
		attemptCtx := roundCtx
		lease := leaseReading(p.Cache, x.Provider, now)
		var reserveErr error
		openCodeGo := x.Provider == "opencodego"
		route := ""
		if x.Provider == "zai" {
			route = zaiSelectedSource(p)
		}
		attemptCtx, reserveErr = startReaderAttempt(roundCtx, p.Cache, x.Provider, route, now, now.Add(reserve))
		if reserveErr != nil {
			noteZaiDispatchDeferred(ctx, p, x.Provider, now)
			bb.Skip("busy")
			pendingRounds = pend(pendingRounds, x.Provider, bb)
			if !diagnostic {
				return reserveErr
			}
			refreshErr = reserveErr
			if old, ok := previous[x.Provider]; ok {
				keepReading(old)
			}
			continue
		}
		lease.hold()
		currentReaderAttempt(attemptCtx).ownGate = deadlines.unrecorded
		attemptCtx, sent := trackReadingDispatch(attemptCtx)
		reading := &roundReading{provider: x.Provider, lease: lease, sent: sent}
		readings = append(readings, reading)
		if err := lease.reserveBudget(n.BudgetPath); err != nil {
			return err
		}
		if !consent.CurrentFence(state.Fence()) {
			reading.end.unsent = true
			return consent.ErrChanged
		}
		var observation *zaiReadObservation
		if x.Provider == "zai" {
			attemptCtx, observation = observeZaiRead(attemptCtx)
		}
		fence := state.Fence()
		readerCtx := productionReaderContext(readers.WithLiveAdmission(attemptCtx, func() bool {
			return consent.CurrentFence(fence)
		}), p, x.Provider)
		// PRIV-05: the read transport checks both the key generation and the
		// consent fence immediately before each dispatch. Either can change
		// after the provider-level check or while the app supplies the key.
		var stopped atomic.Bool
		keyCtx := readers.WithLiveAdmission(attemptCtx, func() bool {
			keyCurrent := !ManualKeyProvider(x.Provider) || manualKeyGenerationCurrent(p.Cache, x.Provider, generations[x.Provider])
			if keyCurrent && consent.CurrentFence(fence) {
				sent.Store(true)
				return true
			}
			stopped.Store(true)
			return false
		})
		loginRoute := zcodeLoginRoute(p, x.Provider)
		if x.Provider == zaiVendor && !loginRoute {
			zaiAttempt = zaiKeyAttemptFor(p, x.KeyEnv, generations[zaiVendor])
		}
		var key string
		var bal *Credits
		retainedBalance := false
		var hasManual, keychainHeld, keyNotGiven bool
		stampScope = "" // the scope the read was sent under, when the route decides it (D529)
		if loginRoute {
			e = collectZaiConfig(readerCtx, nativeClient, p.Cache, now)
			reading.received(attemptCtx, e, now, false)
		} else {
			if x.Provider != "opencodego" {
				// PRIV-05 (D529): OpenCode Go resolves its permitted source first and loads only that
				// source's key; a store-only grant never loads the configured key variable.
				key = os.Getenv(x.KeyEnv)
			}
			mk, pasted, manualErr := p.pastedKey(x.Provider)
			hasManual, keychainHeld = pasted, pasted && mk.Keychain
			if manualErr != nil {
				// The saved key file is unsafe or unreadable: fail this provider closed. Neither the saved key
				// nor a detected key is sent anywhere, so a different account's usage cannot be shown.
				e = nativeCacheEntry{Status: "error", ErrorCode: "file_unreadable", ObservedAt: now.UTC()}
				switch {
				case errors.Is(manualErr, errManualKeyNeedsDecision):
					e.ErrorCode = savedKeyWaitsCode
				case errors.Is(manualErr, errManualKeyUnusable):
					e.ErrorCode = savedKeyRefusedCode
				}
			} else if hasManual && !nativePastedKeyAdmitted(p, x.Provider) {
				// A retained key needs its own scope even when another route admitted the provider.
				e = nativeCacheEntry{Status: "error", ErrorCode: "consent_required", ObservedAt: now.UTC()}
			} else if hasManual {
				// D90, owner decision 2026-11-14: a key the user entered wins over any detected key and is
				// the only one used; it goes only to the compiled official host of its region.
				// P2-54: a key the app holds in the Keychain is asked for here and dropped after this read.
				if held, code := manualKeyForRead(attemptCtx, p, x.Provider, mk); code != "" {
					keyNotGiven = true // the credential stage: nothing was asked of the provider
					key, e = "", nativeCacheEntry{Status: "error", ErrorCode: code, ObservedAt: now.UTC()}
				} else if named, hidden := hiddenManualKey(ctx, p, x, held, now); hidden {
					e, key = named, held.Key
				} else if n.Balance != nil {
					e, bal = n.Balance(keyCtx, nativeClient, n.Regions[0], held.Key, now)
					key = held.Key
				} else {
					e, key = fetchManualKey(keyCtx, nativeClient, x.Provider, held, now), held.Key
				}
			} else if g, ok := p.ReaderAccessGrant(x.Provider); ok && g.ConfigSource != nil {
				e = collectZaiConfig(readerCtx, nativeClient, p.Cache, now)
			} else if n.Collect != nil {
				e = n.Collect(readerCtx, nativeClient, p.Cache, now)
			} else if n.Balance != nil {
				e, bal = n.Balance(keyCtx, nativeClient, x.Region, key, now)
			} else if x.Provider == "opencodego" {
				switch openCodeGoSource(p, x.KeyEnv) {
				case openCodeGoFromStore:
					// D529: with its own consent, the key OpenCode saved in its store, held in memory for this one
					// pinned request; the scope is checked live before the read and before the dispatch. It is not
					// kept: the reference below is a keyed hash, as for a detected key.
					e, key = fetchOpenCodeGoFromStore(keyCtx, nativeClient, fence, x.Region, now, storeKey)
					stampScope = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
				case openCodeGoFromEnv:
					// D230: the configured key variable (OPENCODE_API_KEY by default) under the key scope.
					key = os.Getenv(x.KeyEnv)
					e = n.Fetch(keyCtx, nativeClient, x.Region, key, now)
					stampScope = consent.ScopeOpenCodeGoAccountUsageAPIKey
				default:
					key = ""
					e = nativeCacheEntry{Status: "error", ErrorCode: "consent_required", ObservedAt: now.UTC()}
				}
			} else {
				// D230: without the OpenCode store scope (D529) only OPENCODE_API_KEY is a detected key for
				// OpenCode Go; OpenCode's own store is then checked for existence by detection only.
				e = n.Fetch(keyCtx, nativeClient, x.Region, key, now)
			}
			if x.Provider == (kiroAdapter{}).Vendor() && e.Withheld {
				// Only the handshake ran. Restore the prior wait and publish the hidden
				// placeholder without counting a usage read.
				lease.release(true)
				if err := keepHidden(e); err != nil {
					return err
				}
				bb.Skip("hidden")
				pendingRounds = pend(pendingRounds, x.Provider, bb)
				continue
			}
			reading.received(attemptCtx, e, now, stopped.Load())
			reading.end.unsent = stopped.Load() && !sent.Load()
			// D90: the entered key can be replaced or removed while this read is in flight. The reading belongs to the key it
			// was made with (possibly another account's), so when the saved key changed, drop it instead of caching it.
			// Its reservation goes with it (settleReadings), unless the provider asked for a wait.
			if mk2, has2, err2 := p.pastedKey(x.Provider); (err2 != nil) != (manualErr != nil) || has2 != hasManual || manualKeyChanged(p.Cache, x.Provider, mk, mk2, generations[x.Provider]) {
				reading.end.keyChanged = true
				if x.Provider == "zai" || openCodeGo && reading.end.serverWait {
					next := now.Add(nativeRetryAfter)
					if openCodeGo {
						next = laterRefreshTime(now.Add(reserve), currentReaderAttempt(attemptCtx).serverUntil)
					}
					if err := finishReaderAttempt(attemptCtx, p.Cache, x.Provider, e.ErrorCode, next); err != nil {
						return err
					}
					lease.hold()
				}
				bb.Result(ReaderErrorCode(e.ErrorCode), e.ErrorCode == zaiNoLimitsCode, 0)
				bb.Cache("dropped", "key_changed")
				pendingRounds = pend(pendingRounds, x.Provider, bb)
				continue
			}
		}
		if x.Provider == zaiVendor && !loginRoute {
			zaiAnswered, zaiAnswer = zaiKeyAnswer(p.Cache, zaiAttempt.route, observation, e, now)
		}
		emptyLimits := e.Status != "ok" && e.ErrorCode == zaiNoLimitsCode
		attemptOK, attemptWindows := e.Status == "ok", 0
		if bb != nil && attemptOK {
			for _, w := range e.Windows {
				if w.ObservedAt.Equal(now) {
					attemptWindows++
				}
			}
		}
		if e.Status == "ok" {
			e.ErrorCode = ""
		} else {
			e.ErrorCode = ReaderErrorCode(e.ErrorCode)
			if e.kiroExit(x.Provider) == nil {
				e.Error = e.ErrorCode
			}
		}
		// D506: a transient failure keeps the last good reading and its time; only a definite state (signed
		// out, expired, consent, runtime missing, ...) clears it (Token Monitor 0afcf6fe: grouped refresh keeps
		// the last valid reading and its timestamp). The sign-in, provider-file and pasted-key routes keep their
		// own retained readings; a detected key keeps the reading only when it is still the same subscription.
		// A pasted key's balance is kept the same way, only while it is the key saved now.
		pastedBalance := hasManual && n.Balance != nil && pastedKeyReading(p.Cache, x.Provider, previous[x.Provider])
		if e.Status != "ok" && x.Provider != "zai" && !stabilityReader(x.Provider) && (!hasManual || pastedBalance) && !legacyConfigRoute(p, x.Provider) {
			if old, ok := previous[x.Provider]; ok && legacyReadingSurvives(p, x, old, e.ErrorCode, key, stampScope, n.Balance != nil && s.Balances[x.Provider] != nil) {
				retainedBalance = true
				e.ObservedAt, e.Windows, e.Plan, e.ReportedModels = old.ObservedAt, old.Windows, old.Plan, old.ReportedModels
				e.Admission, e.SubscriptionRef, e.ReadingGeneration = old.Admission, old.SubscriptionRef, old.ReadingGeneration
			}
		}
		if x.Provider == "copilot" || x.Provider == "antigravity" {
			e = runtimeNativeCapture(p, x.Provider, previous[x.Provider], e)
		} else if e.Status == "ok" {
			e.ReadingGeneration = legacyReadingGeneration(p, x.Provider)
		}
		if e.Status == "ok" && e.Admission == nil {
			scope := stampScope
			if scope == "" {
				scope = captureScope(p, x.Provider)
			}
			e.Admission = state.CaptureStamp(scope)
		}
		agyCLI := x.Provider == "antigravity" && e.Source == "cli" // D563: kept for the label only
		e.Provider, e.Source = x.Provider, "api"
		if agyCLI {
			e.Source = "cli"
		}
		if x.Provider == "kimi" || x.Provider == "minimax" {
			e.Region, e.KeyEnv = x.Region, x.KeyEnv
		}
		if x.Provider == "copilot" {
			e.Source = "runtime"
		}
		if hasManual {
			e.ManualKeyGeneration = generations[x.Provider]
		}
		if x.Provider == "zai" && !loginRoute && !IdentityOff() {
			// One row (owner 2026-11-14): Settings says when the entered key differs from a detected one.
			// Only the detected key's local reference is kept (the keyed-hash identity map, as for every
			// subscription); the key itself is read on this Mac, never sent, logged or stored.
			e.DetectedKeyRef = assignSubscription(p.Cache, zaiKeyBasis, detectedZaiKey(p, x), now)
		}
		if e.Status == "ok" && IdentityOff() && (!hasManual || x.Provider == toolid.OpenCodeGo && e.ManualKeyGeneration == 0) {
			switch x.Provider {
			case toolid.OpenCodeGo:
				s.OpenCodeKeyCheck = newNativeKeyCheck(nativeKeyBasis(x, stampScope), key)
			case toolid.Kimi, zaiVendor:
				if key != "" && !loginRoute && !legacyConfigRoute(p, x.Provider) {
					e.EnvironmentKeyCheck = newNativeKeyCheck(nativeIdentityBasis(x), key)
				}
			}
		}
		// D369: ZCode's sign-in credential is never the basis of a reference. Its reference (D632) comes
		// from the account stamp the read resolved, assigned with the typed cache (zaiconfig_state.go).
		if e.Status == "ok" && key != "" && !IdentityOff() {
			e.SubscriptionRef = assignSubscription(p.Cache, nativeKeyBasis(x, stampScope), key, now) // a key is one subscription
		}
		if x.Provider == "zai" && !loginRoute && (hasManual || !legacyConfigRoute(p, x.Provider)) {
			source := zaiDetectedKey
			if hasManual {
				source = zaiPastedKey
			}
			s.ZaiRefresh = observation.result(e, source, now)
			old := previous[x.Provider]
			sameAccount := old.ManualKeyGeneration == e.ManualKeyGeneration &&
				(hasManual && e.ManualKeyGeneration != 0 || !hasManual && retainedReadingShown(p, x, old))
			if keychainHeld && key != "" && !IdentityOff() && old.SubscriptionRef != lookupSubscription(p.Cache, zaiKeyBasis, key) {
				// The app stopped between replacing the item and telling the engine: the generation is
				// still the old one, so the key itself shows that the kept reading is another account's.
				sameAccount = false
			}
			if !e.Withheld { // nothing of an earlier reading stays with a hidden account
				e = decideNativeWindows(old, e, now, displayBoundary{
					accountChanged: !sameAccount || len(old.Windows) > 0 && !captureAllowed(p, x.Provider, old.Admission),
					consentRevoked: e.ErrorCode == "consent_required" || e.ErrorCode == savedKeyWaitsCode,
				})
			}
		}

		if x.Provider == "kiro" {
			old := previous[x.Provider]
			// A consent generation does not establish continuity between two ACP sign-ins.
			e = decideNativeWindows(old, e, now, displayBoundary{
				accountChanged: e.Status == "ok" || old.ReadingGeneration != legacyReadingGeneration(p, x.Provider) || !captureAllowed(p, x.Provider, old.Admission),
				consentRevoked: e.ErrorCode == "consent_required",
				signedOut:      e.ErrorCode == "not_signed_in",
			})
		}
		if n.Balance != nil {
			// Balances and their since-top-up marks only, never the key, bound to the key's reference
			// (macrevb-1447-1). They are written once, in the fenced publish below (macrevb-1447-2). A definite
			// failure clears them; a transient one keeps the same key's balance, stale.
			if e.Status == "ok" && bal != nil {
				s.BalanceMarks[x.Provider] = advanceBalanceMarks(s.BalanceMarks[x.Provider], e.SubscriptionRef, bal, now)
				s.Balances[x.Provider] = bal
			} else if !retainedBalance {
				delete(s.Balances, x.Provider)
				delete(s.BalanceMarks, x.Provider)
			}
		}
		if e.Error != "" {
			e.Error = clean(e.Error, home)
		}
		next := now.Add(NativeEvery)
		if runtimeRhythm(x.Provider) && e.Status == "ok" {
			next = now.Add(readerFloor)
			old := previous[x.Provider]
			if old.Status != "ok" || old.ReadingGeneration != e.ReadingGeneration ||
				!sameReaderValues(&Account{Windows: old.Windows}, &Account{Windows: e.Windows}) {
				s.RhythmChanges[x.Provider] = now.UTC()
			}
		}
		if e.Status != "ok" {
			delete(s.RhythmChanges, x.Provider)
			next = now.Add(nativeRetryAfter)
			if emptyLimits {
				next = now.Add(zaiEmptyRetry) // b10-owner-146
			} else if at, ok := zaiConfiguredRetryAt(p, x.Provider, hasManual, e.ErrorCode, now); ok {
				next = at
			} else if at, ok := typedRetryAt(p.Cache, x.Provider, now); ok {
				next = at
			}
			if x.Provider == "antigravity" && e.ErrorCode == "runtime_missing" {
				next = now.Add(antigravityRecheck) // not running is not a failure
			}
		}
		// The reader-attempt file keeps the wait; a shared budget (Kimi) keeps only the floor and any
		// Retry-After (#911), so that a signal or a requested refresh can end the wait (#3219).
		budgetNext := now.Add(readerFloor)
		if attempt := currentReaderAttempt(attemptCtx); n.BudgetPath != nil && attempt != nil {
			next = laterRefreshTime(next, attempt.serverUntil)
			budgetNext = laterRefreshTime(budgetNext, attempt.serverUntil)
		}
		if err := lease.budget.finish(budgetNext); err != nil {
			return err
		}
		if openCodeGo {
			// Legacy scheduling gates on NextAttemptAt. Include the server hold
			// even if the reading itself is dropped before publication.
			next = laterRefreshTime(next, currentReaderAttempt(attemptCtx).serverUntil)
		}
		finishErr := finishReaderAttempt(attemptCtx, p.Cache, x.Provider, e.ErrorCode, next)
		lease.hold()
		if finishErr != nil {
			if !diagnostic && x.Provider != "zai" {
				return finishErr
			}
			// A reserved Z.ai read already finished. Publish its result under the
			// same fences even if the budget checkpoint failed to advance.
			refreshErr = finishErr
		}
		s.Providers = append(s.Providers, e)
		outcome := firstReadCode(e.Status, e.ErrorCode)
		if keyNotGiven {
			outcome = manualKeychainCode // shown as e.ErrorCode; counted as no failed read (#3001)
		}
		reading.outcome = &outcome
		if bb != nil {
			if !bb.Asked() && e.ErrorCode != "network" && e.ErrorCode != "timeout" {
				// The reader's own gate (its state file's back-off) answered from its cache: nothing was sent.
				bb.Skip("reader_gate")
			}
			bb.Result(e.ErrorCode, emptyLimits || attemptOK && attemptWindows == 0, attemptWindows)
			blackboxCache(bb, attemptOK && attemptWindows > 0, previous[x.Provider].Windows, e.Windows, now)
			pendingRounds = pend(pendingRounds, x.Provider, bb) // card and line after the publication below
		}
	}
	if err := os.MkdirAll(filepath.Dir(nativePath(p.Cache)), 0o700); err != nil {
		return err
	}
	dropped := map[string]bool{} // providers whose reading the publication left out: their key changed
	publishErr := consent.Publish(state.Fence(), func() error {
		// D90: the short snapshot-write lock (the one SetManualKey / RemoveManualKey take while they bump a generation).
		// A reading of a manual-key provider whose key changed since this refresh began is dropped, so the previous
		// account's quota is never published after a successful key change. Save waits here for at most one write.
		unlockKeys, err := lockManualKeys(p.Cache)
		if err != nil {
			return err
		}
		defer unlockKeys()
		current := manualKeyGenerations(p.Cache)
		// A balance and its peak can be carried even when this round has no provider entry.
		for provider, generation := range current {
			if generation != generations[provider] {
				delete(s.Balances, provider)
				delete(s.BalanceMarks, provider)
			}
		}
		kept := s.Providers[:0]
		for _, e := range s.Providers {
			if ManualKeyProvider(e.Provider) && current[e.Provider] != generations[e.Provider] {
				dropped[e.Provider] = true
				continue
			}
			kept = append(kept, e)
			if e.Provider == "zai" {
				rememberZaiMembership(s.ZaiMembership, &e, state)
			}
		}
		s.Providers = kept
		if dropped[toolid.OpenCodeGo] {
			s.OpenCodeKeyCheck = nil
		}
		if zaiAnswered && !dropped[zaiVendor] {
			// Best effort: without the verdict the refused key is asked again after its usual wait.
			_ = recordZaiKeyAnswer(p.Cache, zaiAttempt, zaiAnswer, now)
		}
		// A concurrent key change may have cleared GLM while this refresh was in
		// flight. Carry forward only the current detected-key reference, never the
		// reading from the old generation.
		if current["zai"] != generations["zai"] {
			s.ZaiRefresh = nil
			if cached := loadNative(p.Cache); cached != nil {
				for _, e := range cached.Providers {
					if e.Provider == "zai" {
						s.Providers = append(s.Providers, glmReferenceOnly(e))
					}
				}
			}
		}
		if nativePublishHook != nil {
			nativePublishHook()
		}
		b, _ := json.MarshalIndent(s, "", "  ")
		if err := writeAtomic(nativePath(p.Cache), append(b, '\n')); err != nil {
			return err
		}
		rememberNative(p.Cache, s)
		// D692-3: under the consent publication lock, after its fence check: these rounds' readings were
		// kept under unchanged consent, so their answers may stay in the black box.
		for _, pending := range pendingRounds {
			pending.round.Commit()
		}
		// #3001: counted under the same fence, so a consent reset cannot be followed by this write.
		for _, r := range readings {
			if !r.end.keyChanged && !dropped[r.provider] && r.outcome != nil {
				noteFirstRead(p.Cache, r.provider, *r.outcome)
			}
		}
		return nil
	})
	for _, r := range readings {
		r.end.keyChanged = r.end.keyChanged || dropped[r.provider]
		r.end.published = publishErr == nil && !r.end.keyChanged
	}
	settleReadings(publishErr)
	if publishErr != nil {
		return publishErr
	}
	if len(pendingRounds) > 0 {
		// D692-7: the card each round led to, from the production projection of what was just published.
		for _, pending := range pendingRounds {
			pending.round.Card(nativeProjectedCard(p, pending.provider, now))
			pending.round.Finish()
		}
	}
	return refreshErr
}

// roundReading is one provider's read inside a native refresh, from its reservation to the publication.
type roundReading struct {
	provider string
	lease    *readingLease
	sent     *atomic.Bool
	end      readingEnd
	outcome  *string // firstReadCode of a finished reading; counted once it is published (#3001)
}

// received records what the read brought back. stopped: the consent change refused a dispatch, so the
// error is not the provider's. Typed collectors return a failure without a code
// when consent stops a read after dispatch. Their provider floors still apply,
// except where the collector says how the discarded read ended.
func (r *roundReading) received(ctx context.Context, e nativeCacheEntry, now time.Time, stopped bool) {
	attempt := currentReaderAttempt(ctx)
	r.end.serverWait = e.ErrorCode == "http_429" || attempt != nil && attempt.serverUntil.After(now)
	if e.discarded != nil {
		r.end.serverWait, r.end.failed = r.end.serverWait || e.discarded.serverWait, e.discarded.failed
		return
	}
	stopped = stopped || e.ErrorCode != "" && errors.Is(ctx.Err(), context.Canceled) // a withdrawal cancels the read in flight
	r.end.failed = e.Status != "ok" && e.ErrorCode != "consent_required" && e.ErrorCode != savedKeyWaitsCode && !stopped
}

// nativePublishHook is a test seam: it runs inside the publish write, after the generations were compared.
var nativePublishHook func()

// getJSON: one GET with the key as a bearer token, bounded, decoded into v. The error names the
// HTTP status, never the key or the body.
func getJSON(ctx context.Context, c *http.Client, url, key string, v any) error {
	return getJSONAuthorization(ctx, c, url, "Bearer "+key, v)
}

// getJSONAuthorization is getJSON with the complete Authorization value supplied by the
// caller, for a vendor contract that takes the key without a scheme prefix.
func getJSONAuthorization(ctx context.Context, c *http.Client, url, authorization string, v any) error {
	return getJSONHeaders(ctx, c, url, map[string]string{"Authorization": authorization}, v)
}

// getJSONHeaders is getJSONAuthorization with further fixed request headers (each reader's request
// set pins which names are allowed).
func getJSONHeaders(ctx context.Context, c *http.Client, url string, headers map[string]string, v any) error {
	ctx, cancel := context.WithTimeout(ctx, nativeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return codeError("other", "bad request")
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "modelplan")
	resp, err := c.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return codeError("timeout", "timed out")
		}
		return codeError(transportErrorCode(err), "request failed")
	}
	defer resp.Body.Close()
	noteReaderRateLimit(ctx, resp)
	if resp.StatusCode != http.StatusOK {
		blackboxAnswer(ctx, "", resp.StatusCode, "", nil)
	}
	switch {
	case resp.StatusCode == http.StatusForbidden && isEntitlementError(io.LimitReader(resp.Body, 16<<10)):
		// The key is good and the account has no plan: a quiet state, not an error. Read from the
		// application's own error type, never from the status alone (a proxy or WAF can also answer 403).
		// Token Monitor src/shared/providers/opencode/goApi.js:234-238 @0bb85fd4.
		return codeError("no_plan", "no subscription on this account")
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return codeError(httpErrorCode(resp.StatusCode), "the API key was rejected (HTTP "+strconv.Itoa(resp.StatusCode)+")")
	case resp.StatusCode != http.StatusOK:
		return codeError(httpErrorCode(resp.StatusCode), "HTTP "+strconv.Itoa(resp.StatusCode))
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, nativeMaxBody+1))
	if err != nil {
		// macrevb-1356-4: a body that ends early is a transport failure, not a changed format.
		return codeError(transportErrorCode(err), "response cut off")
	}
	if len(b) > nativeMaxBody {
		blackboxAnswer(ctx, "", resp.StatusCode, "", nil)
		return codeError("schema_changed", "response too large")
	}
	// D692: the answer's shape, taken before parsing (never its bytes); kept only on an odd round.
	blackboxAnswer(ctx, blackboxLabel(url), resp.StatusCode, resp.Header.Get("Content-Type"), b)
	if json.Unmarshal(b, v) != nil {
		return codeError("parse_error", "unreadable response")
	}
	return nil
}

func isEntitlementError(r io.Reader) bool {
	var body struct {
		Error struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	return json.NewDecoder(r).Decode(&body) == nil && body.Error.Type == "EntitlementError"
}

func nativeProviderIDs() []string {
	ids := make([]string, 0, len(readerAdapters))
	for id := range sharedReaders {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// applyNative adds one account per native provider with a recent usable reading, and one source
// status per native provider saying what was read or why not.
func applyNative(r *Report, p Paths, now time.Time) {
	// Apply local state after native accounts, including early-return paths.
	// Both Read and the production ReadPermitted flow pass through this hook.
	defer applyClaudeSessions(r, p, now)
	defer applySavedKeyRefusal(r, p)
	defer applyZCodeNoProviderFile(r, p)
	ss, err := Selections(p)
	if err != nil {
		r.Sources = append(r.Sources, SourceStatus{Source: "connections", Status: "invalid", Reason: errorCode(err), ErrorCode: errorCode(err)})
		return
	}
	legacySelections := map[string]bool{}
	for _, s := range ss {
		if legacyNativeReader(p, s.Provider) {
			legacySelections[s.Provider] = true
		}
	}
	// Sorted, so the report (and every snapshot built from it) has one order; map order
	// changed the sources between identical reads and published a new snapshot (G3-147).
	for _, provider := range nativeProviderIDs() {
		if n := nativeFor(provider); n.Managed != nil && !legacySelections[provider] {
			if _, pending := PolicyPending(provider); pending {
				if p.ReaderAccess == nil {
					// Legacy cache-only readers report the veto only when a retained capture
					// exists; an unrelated fresh read must not invent provider membership.
					if _, err := os.Stat(readerPath(p.Cache, provider)); err == nil || !os.IsNotExist(err) {
						r.Sources = append(r.Sources, policyPendingSource(provider))
					}
				} else if _, exists := p.ReaderAccess.Grants[provider]; exists {
					r.Sources = append(r.Sources, policyPendingSource(provider))
				}
				continue
			}
			if p.ReaderAccess != nil {
				if _, allowed := readerAllowed(p, provider); !allowed {
					continue
				}
			}
			applyManaged(r, p, provider, now)
		}
	}
	s := loadNative(p.Cache)
	admission := admissionFor(p)
	if admission.Mode() == consent.Automatic && !nativeOff() {
		_, pending := PolicyPending("zai")
		r.ZaiSubscriptionEstablished = !pending && len(zaiMembership(p.Cache, s, admission.State())) != 0
	}
	if r.ZaiSubscriptionEstablished {
		established := rows.Established{}
		if ref := zaiEstablishedRef(p, s, now); ref != nil {
			established.SubscriptionRefs = []string{*ref}
		}
		r.Established = map[string]rows.Established{"zai": established}
	}
	by := map[string]nativeCacheEntry{}
	if s != nil {
		for _, e := range s.Providers {
			by[e.Provider] = e
		}
	}
	for _, x := range ss {
		if n := nativeFor(x.Provider); n != nil && !legacyNativeReader(p, x.Provider) {
			continue
		}
		if x.Backend != BackendNative {
			continue
		}
		if _, pending := PolicyPending(x.Provider); pending {
			r.Sources = append(r.Sources, policyPendingSource(x.Provider))
			continue
		}
		// Kimi's sign-in is collected by its managed reader, so a Kimi read on this path used a key.
		st := SourceStatus{Source: "native:" + x.Provider, apiKey: x.Provider == toolid.Kimi}
		e, ok := by[x.Provider]
		e, ok = s.nativeJoin(p, x, e, ok, now)
		bal := s.balance(x.Provider)
		if ok && e.Balance != nil {
			bal = e.Balance
		}
		var revisionWindows []Window
		expired := false
		accountCount := len(r.Accounts)
		if ok {
			expired = e.expiredQuotaReading || expiredQuotaWindows(e.Windows, e.ObservedAt, now, e.PoolKey, true)
			revisionWindows = append([]Window(nil), e.Windows...)
			e.Windows = visibleQuotaWindows(e.Windows, e.ObservedAt, now)
		}
		switch {
		case x.Blocked == "no-native-reader":
			st.Status, st.Reason = "unsupported_schema", "no native reader for "+x.Provider+""
		case x.Blocked == "native-off":
			st.Status, st.Reason = "missing", "native readers are off (MODELPLAN_NATIVE)"
		case x.Blocked != "" && x.Blocked != "no-key":
			st.Status, st.Reason = "off", x.Blocked
		case x.Blocked == "no-key" && (!ok || x.Provider == "kimi" || x.Provider == "minimax" || x.Provider == "deepseek"):
			st.Status, st.Reason = "missing", x.KeyEnv+" is not set where modelplan runs"
			if x.Provider == "opencodego" || x.Provider == "zai" {
				st.ErrorCode = "no_key"
			}
		case x.Provider == "kimi" && ok && !kimiCacheMatches(p.Cache, x, e):
			st.Status, st.Reason = "missing", "the selected Kimi key or region changed; refresh required"
		case x.Provider == "cursor" && ok && (e.CursorState == "" || e.CursorState != cursorState()):
			st.Status, st.Reason = "missing", "Cursor sign-in state changed or is unavailable; refresh required"
		case x.Provider == "deepseek" && ok && !deepseekCacheMatches(p, x, e):
			st.Status, st.Reason = "missing", "the DeepSeek key changed; refresh required"
		case x.Provider == "minimax" && ok && !minimaxCacheMatches(p.Cache, x, e):
			st.Status, st.Reason = "missing", "MiniMax key, region or identity setting changed; refresh required"
		case !ok && readingLost(p, x.Provider, by[x.Provider]):
			// D506 backstop: this subscription was read under the same consent, and the projection now finds no
			// reading for the current route or generation. Not a first run: say so (doctor and the row's reason)
			// instead of falling back to "waiting for the first reading".
			st.Status, st.Reason, st.ErrorCode = "missing", readingLostReason, "other"
		case !ok:
			st.Status, st.Reason = "missing", "not read yet"
		case e.ObservedAt.IsZero() && e.Status == "" && len(e.Windows) == 0:
			// A reference-only entry (a key change cleared the reading, glmReferenceOnly) has no observation to age.
			st.Status, st.Reason = "missing", "not read yet"
		case x.Provider == "kimi" && now.Sub(e.ObservedAt) > staleAfter && (len(e.Windows) > 0 || bal != nil):
			st.Status, st.Reason = "stale", "Kimi reading older than 60 minutes"
			account := Account{Source: st.Source, Plan: e.Plan, Pool: e.PoolKey, ObservedAt: e.ObservedAt,
				Windows: append([]Window(nil), e.Windows...), Via: "native", Subscription: e.binding("api-key"),
				ReportedModels: e.ReportedModels, RevisionWindows: revisionWindows, retained: true, Credits: bal, sourceDetail: nativeSourceDetail(x.Provider, e)}
			r.Accounts = append(r.Accounts, account)
		case !now.Before(e.ObservedAt.Add(nativeKeep)) && len(e.Windows) == 0 && (e.Status == "ok" || e.ErrorCode == "") || e.ObservedAt.After(now.Add(5*time.Minute)):
			// A failed read keeps its own cause however old the reading before it is: the cause decides the place (D943).
			st.Status, st.Reason = "stale", quotaKeepReason()
		case (e.Status == toolcli.RuntimeMissing || strings.HasPrefix(e.Error, toolcli.RuntimeMissing+":")) && (!stabilityReader(x.Provider) || len(e.Windows) == 0):
			st.Status, st.Reason = toolcli.RuntimeMissing, toolcli.RuntimeNextStep
			st.ErrorCode = "runtime_missing"
		case e.Status != "ok":
			if x.Provider == zaiVendor && e.Status == "stale" {
				st.Status, st.Reason = "stale", "waiting for the next reading"
			} else {
				st.ErrorCode = ReaderErrorCode(e.ErrorCode)
				st.Status, st.Reason = "unavailable", st.ErrorCode
			}
			st.kiroExit = e.kiroExit(x.Provider)
			if (x.Provider == "zai" || readingSurvivesFailure(e.ErrorCode) || e.ErrorCode == "runtime_missing" && stabilityReader(x.Provider)) &&
				(len(e.Windows) > 0 || bal != nil) && retainedReadingShown(p, x, e) {
				// D506: the last good reading stays, marked retained (stale), until a read succeeds or a definite state clears it.
				account := Account{Source: st.Source, Plan: e.Plan, Pool: e.PoolKey, ObservedAt: e.ObservedAt, Windows: append([]Window(nil), e.Windows...),
					Via: "native", Subscription: e.binding("api-key"), ReportedModels: e.ReportedModels, RevisionWindows: revisionWindows, retained: true, Credits: bal, sourceDetail: nativeSourceDetail(x.Provider, e)}
				if len(account.Windows) > 0 || account.Credits != nil {
					r.Accounts = append(r.Accounts, account)
				}
			}
		case len(e.Windows) == 0 && bal == nil:
			st.Status, st.Reason = "empty", "no usage windows"
		default:
			st.Status = "ok"
			windows := append([]Window(nil), e.Windows...)
			basis := "api-key"
			if x.Provider == "cursor" {
				basis = "cursor-auth"
			}
			r.Accounts = append(r.Accounts, Account{Source: st.Source, Plan: e.Plan, Pool: e.PoolKey, ObservedAt: e.ObservedAt, Windows: windows, RevisionWindows: revisionWindows, Via: "native", Subscription: e.binding(basis), ReportedModels: e.ReportedModels, Credits: bal,
				Cards: liveCards(e.Cards, now), ResetCards: accountResetFacts(rows.ResetCardZCodeAccount, e.Cards, e.ObservedAt, now), sourceDetail: nativeSourceDetail(x.Provider, e)})
		}
		if x.Provider == "zai" && x.Blocked == "" && st.Status == "missing" && st.ErrorCode == "" {
			switch state, _ := zaiPendingRefresh(p, zaiSelectedSource(p), now); state {
			case refreshDeferredState:
				st.Status, st.Reason = "reader_busy", "refresh_deferred"
			case "unavailable:reader_error:timeout":
				st.Status, st.Reason, st.ErrorCode = "unavailable", "timeout", "timeout"
			}
		}
		r.Sources = append(r.Sources, st)
		if len(r.Accounts) > accountCount {
			r.Accounts[accountCount].expiredQuotaReading = expired
			r.Accounts[accountCount].readScope = e.Admission.ScopeID()
		} else if ok && x.Blocked == "" && (st.Status == "empty" || st.Status == "stale") &&
			e.Status == "ok" && !e.ObservedAt.After(now) {
			account := Account{Source: st.Source, Plan: e.Plan, Pool: e.PoolKey, ObservedAt: e.ObservedAt,
				Via: "native", Subscription: e.binding("api-key"), expiredQuotaReading: expired}
			// API balances have an independent deadline. Carry only a past balance
			// from this admitted capture for rows to withdraw and classify.
			if x.Provider == "deepseek" && bal != nil && !bal.ObservedAt.IsZero() &&
				!now.Before(bal.ObservedAt.Add(QuotaWindowKeep)) {
				account.Credits = bal
			}
			if expired || account.Credits != nil || e.Withheld {
				r.expiredAccounts = append(r.expiredAccounts, account)
			}
		}
		if ok && len(revisionWindows) > 0 {
			r.RevisionAccounts = append(r.RevisionAccounts, Account{Source: st.Source, Plan: e.Plan, Pool: e.PoolKey, ObservedAt: e.ObservedAt,
				Windows: []Window{}, RevisionWindows: revisionWindows, Via: "native", Subscription: e.binding("api-key"),
				ReportedModels: e.ReportedModels, Cards: e.Cards, Credits: bal, sourceDetail: nativeSourceDetail(x.Provider, e)})
			r.RevisionSources = append(r.RevisionSources, SourceStatus{Source: st.Source, Status: e.Status, ErrorCode: e.ErrorCode})
		}
	}
}

func decideNativeWindows(old, entry nativeCacheEntry, now time.Time, boundary displayBoundary) nativeCacheEntry {
	attempt := displayAttempt{ok: entry.Status == "ok", code: entry.ErrorCode, windows: entry.Windows, observedAt: entry.ObservedAt}
	reading := decideDisplay(displayReading{windows: old.Windows, lastGoodAt: old.ObservedAt}, attempt, now, boundary)
	entry.Windows = reading.windows
	if len(entry.Windows) > 0 && !attempt.ok {
		entry.ObservedAt, entry.Plan = reading.lastGoodAt, old.Plan
		entry.Admission, entry.SubscriptionRef = old.Admission, old.SubscriptionRef
		entry.ReportedModels = old.ReportedModels
		entry.ReadingGeneration = old.ReadingGeneration
	}
	return entry
}

// nativeSourceDetail: an Antigravity reading the agy CLI answered (D563) is labelled "cli"; the route (and with it
// the account's identity in every surface) stays runtime_rpc.
func nativeSourceDetail(provider string, e nativeCacheEntry) string {
	if provider == "antigravity" && e.Source == "cli" {
		return "cli"
	}
	return ""
}

// openCodeStoreIdentityBasis (PRIV-11): a reference made for the key read from OpenCode's own store (D529) is
// owned by that scope alone, so Forget of opencodego.account_usage.opencode_store finds and erases it by its
// basis, and a key read under the key scope keeps its own reference.
const openCodeStoreIdentityBasis = "api-key:opencodego:opencode-store"

// nativeKeyBasis is nativeIdentityBasis for a read sent under scope (the stamp the route chose; "" when the
// route does not decide it).
func nativeKeyBasis(x Selection, scope string) string {
	if x.Provider == "opencodego" && scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore {
		return openCodeStoreIdentityBasis
	}
	return nativeIdentityBasis(x)
}

func nativeIdentityBasis(x Selection) string {
	if x.Provider == "kimi" || x.Provider == "minimax" {
		return "api-key:" + x.Provider + ":" + x.Region
	}
	return "api-key:" + x.Provider
}
func kimiCacheMatches(cache string, x Selection, e nativeCacheEntry) bool {
	if e.Region != x.Region || e.KeyEnv != x.KeyEnv {
		return false
	}
	if e.Status != "ok" && len(e.Windows) == 0 {
		return true
	}
	if IdentityOff() {
		return e.EnvironmentKeyCheck.matchesReading(e, nativeIdentityBasis(x), os.Getenv(x.KeyEnv))
	}
	ref := lookupSubscription(cache, nativeIdentityBasis(x), os.Getenv(x.KeyEnv))
	return ref != "" && ref == e.SubscriptionRef
}

// A rejected or unreadable credential cannot keep a previously valid reading on screen.
func zaiTransientFailure(code string) bool {
	switch code {
	case "timeout", "network", "http_429", "http_5xx":
		return true
	}
	return false
}

// readingSurvivesFailure (D506, after Pulse UsageCache): one retention rule for every legacy reader. A
// failed read keeps the last good reading, marked stale, unless its code is a definite state that says the
// account is gone or may no longer be read: signed out, consent or privacy withdrawn, the key, plan or
// runtime gone, or a sign-in kind the reader does not support. A rejected or expired credential (D507) keeps the reading,
// stale, with the re-auth reason: the account is unresolved, not gone. An account switch is caught
// separately (the key's subscription reference or the login generation differs) and never borrows the
// reading. Windows whose reset has passed still drop.
func readingSurvivesFailure(code string) bool {
	switch code {
	case "", "not_signed_in", "file_missing", "unsupported_login", "schema_changed", "runtime_missing", "consent_required", savedKeyWaitsCode, "consent_denied", "consent_changed",
		"privacy_blocked", "off", "policy_pending", "not_admitted", "key_missing", "no_plan", "team_unsupported",
		"codex_custom_provider", "region_refused", "unsupported_client", "option_rejected":
		return false
	}
	return true
}

// nativeJoin decides whether the cached aggregate entry belongs to the selected route and the current
// admission. ok is whether an entry exists; the result says
// whether it may be projected, with the typed cache's entry for ZCode's provider-file route.
func (s *nativeSnap) nativeJoin(p Paths, x Selection, e nativeCacheEntry, ok bool, now time.Time) (nativeCacheEntry, bool) {
	if x.Provider == "zai" {
		g, granted := p.ReaderAccessGrant(x.Provider)
		login := zcodeLoginRoute(p, x.Provider)
		var pasted bool
		var err error
		if p.diagnosticsOnly {
			pasted = !p.ZaiPastedKeyPassed && ManualKeyPresent(p.Cache, x.Provider)
		} else {
			_, pasted, err = p.pastedKey(x.Provider)
		}
		switch {
		case login:
			ctx := productionReaderContext(context.Background(), p, x.Provider)
			access, blocked := zaiConfigAdmission(ctx)
			// ZCode reports its own rejection as login_expired. A key's HTTP refusal
			// cannot name the cause even for a held sign-in reading.
			if ok && zaiKeyRefusal(e.ErrorCode) {
				e, ok = nativeCacheEntry{}, false
			}
			reading := ok && (e.Status == "ok" || len(e.Windows) != 0)
			if reading {
				// Saved-login results become visible only after the aggregate write.
				ok = blocked == "" && e.ZCodeLoginGeneration != "" && e.ZCodeLoginGeneration == access.LoginGeneration
			}
			if blocked == "" && (!ok || !reading) {
				// b8-owner-61 (2): the sign-in's stamp moved but the account is not proven different. Also when
				// the settling read failed before it could open the store (macrevb-1413-2): its aggregate entry
				// is an error with no windows, which proves nothing about the account either.
				if held, kept := zcodeHeldReading(p, ctx, now, e); kept {
					e, ok = held, true
				} else if !ok {
					e = nativeCacheEntry{}
				}
			}
		case err != nil || pasted:
			ok = err == nil && ok && glmEntryOfPastedKey(p.Cache, e)
			if ok && zaiKeyRefusal(e.ErrorCode) && !loadZaiRefusedKeys(p.Cache).matchesPastedRefusal(e) {
				// A successful Settings test supersedes the refusal without refreshing quota.
				e.Status, e.ErrorCode, e.Error = "stale", "", ""
				ok = len(e.Windows) != 0
			}
		case granted && g.ConfigSource != nil && g.ConfigSource.Tool == "zcode":
			// The typed cache carries the exact credential generation. An aggregate
			// capture can lag behind a provider-file change or a concurrent refresh.
			ctx := productionReaderContext(context.Background(), p, x.Provider)
			access, blocked := zaiConfigAdmission(ctx)
			state := loadZaiConfigState(p.Cache)
			ok = blocked == "" && state.Availability != "" && state.LoginGeneration == access.LoginGeneration
			if ok {
				e = zaiConfigCachedEntryScope(state, now, access.LoginGeneration, zaiConfigScope(ctx))
			}
		case x.Blocked == "no-key":
			ok = false
		case ok && IdentityOff() && (e.Status == "ok" || len(e.Windows) != 0):
			ok = e.EnvironmentKeyCheck.matchesReading(e, nativeIdentityBasis(x), nativeDetectedKey(p, x))
		case ok && e.SubscriptionRef != "" && !IdentityOff():
			if key := nativeDetectedKey(p, x); key != "" {
				ok = lookupSubscription(p.Cache, nativeIdentityBasis(x), key) == e.SubscriptionRef
			}
		}
	}
	// Old completed runtime captures can still show under their original grant.
	// A failed capture needs the current generation to retain its windows.
	if stabilityReader(x.Provider) && len(e.Windows) != 0 && (e.ReadingGeneration != "" || e.Status != "ok") &&
		!readingGenerationAccepted(p, x.Provider, e.ReadingGeneration, "") {
		ok = false
	}
	if ok && (e.Status == "ok" || len(e.Windows) != 0 || e.Balance != nil || e.expiredQuotaReading) {
		ok = captureAllowed(p, x.Provider, e.Admission)
		if ok && x.Provider == toolid.OpenCodeGo {
			ok = x.Blocked == "" && openCodeGoCacheMatches(p, x, e, s.OpenCodeKeyCheck)
		}
	}
	return e, ok
}

// readingLostReason marks the backstop's source status; ReaderDiagnostics turns it into a doctor cause.
const readingLostReason = "reading lost: read before under the same consent, not joined now"

// readingLost: the cached entry holds a reading this admission may show, yet the projection did not join it.
func readingLost(p Paths, provider string, e nativeCacheEntry) bool {
	return e.Provider == provider && len(e.Windows) > 0 && !e.ObservedAt.IsZero() && captureAllowed(p, provider, e.Admission)
}

// legacyReadingGeneration (macrevb-1356-3): the reader's consent reading generation, the same fence the
// typed caches (Antigravity, Copilot, ZCode) apply. A reading kept across a failure belongs to it; after the
// reading key moves, an earlier generation's reading is never carried or shown.
func legacyReadingGeneration(p Paths, provider string) string {
	g, ok := p.ReaderAccessGrant(provider)
	if !ok || g.Generation == "" {
		return ""
	}
	return readerGenerationID(g.Generation)
}

// retainedReadingShown (macrevb-1356-1, -3): a reading kept after a failure is shown only while it still
// belongs to the current consent generation and, for a detected key, to the key selected now (looked up,
// never allocated). The sign-in, provider-file and pasted-key routes are joined by nativeJoin instead.
func retainedReadingShown(p Paths, x Selection, e nativeCacheEntry) bool {
	if zcodeLoginRoute(p, x.Provider) || legacyConfigRoute(p, x.Provider) {
		return true
	}
	if _, pasted, err := p.pastedKey(x.Provider); err != nil || pasted {
		return err == nil
	}
	key := nativeDetectedKey(p, x)
	if !readingGenerationAccepted(p, x.Provider, e.ReadingGeneration, key) {
		return false
	}
	if key != "" {
		return !IdentityOff() && e.SubscriptionRef != "" && lookupSubscription(p.Cache, nativeIdentityBasis(x), key) == e.SubscriptionRef
	}
	return true
}

// nativeDetectedKey is the configured key variable's value, read only where that variable is the source
// this admission permits (PRIV-05a): OpenCode Go under a store-only grant (D529) never loads it, so a
// retained store reading is judged by its reading generation, as when the variable is unset.
func nativeDetectedKey(p Paths, x Selection) string {
	if x.KeyEnv == "" {
		return ""
	}
	if x.Provider == "opencodego" && openCodeGoSource(p, x.KeyEnv) != openCodeGoFromEnv {
		return ""
	}
	return os.Getenv(x.KeyEnv)
}

// readingGenerationAccepted (macrevb-1356-3, -6): the kept reading's consent reading generation is the
// current one. A reading cached before the generation was recorded (an upgrade) carries none; it may
// stand in only for a detected key, whose verified binding the caller then requires, with its admission
// already checked. A keyless runtime reading without a generation cannot be verified and is not kept.
func readingGenerationAccepted(p Paths, provider, generation, key string) bool {
	return generation == legacyReadingGeneration(p, provider) || generation == "" && key != ""
}

// legacyConfigRoute: GLM read through ZCode's provider file, whose typed cache keeps its own reading.
func legacyConfigRoute(p Paths, provider string) bool {
	g, ok := p.ReaderAccessGrant(provider)
	return ok && g.ConfigSource != nil
}

// legacyReadingSurvives: the cached reading may stand in for this failed read. It must be one this
// admission may show, and for a detected key the reference of the key sent now must be the reading's own
// (lookup only; nothing is allocated for a failed read). With identity off a key reading is not kept.
func legacyReadingSurvives(p Paths, x Selection, old nativeCacheEntry, code, key, scope string, hasBalance bool) bool {
	if !readingSurvivesFailure(code) || (len(old.Windows) == 0 && !hasBalance) || old.ObservedAt.IsZero() || !captureAllowed(p, x.Provider, old.Admission) ||
		!readingGenerationAccepted(p, x.Provider, old.ReadingGeneration, key) {
		return false
	}
	if key != "" {
		return old.SubscriptionRef != "" && !IdentityOff() && lookupSubscription(p.Cache, nativeKeyBasis(x, scope), key) == old.SubscriptionRef
	}
	return true
}

// zaiConfiguredRetryAt: after a transient failure, the wait of a configured route (ZCode's provider file or
// sign-in, a Claude Code key) is the one its own state recorded for this very attempt (10, 20, 40, then 60
// minutes; docs/readers/zai.md), not a second flat 30 minutes on top (#2592). It is never shorter than the
// normal cadence; a refusal or a rate limit keeps the longer wait.
func zaiConfiguredRetryAt(p Paths, provider string, pasted bool, code string, now time.Time) (time.Time, bool) {
	if provider != zaiVendor || pasted || !legacyConfigRoute(p, provider) || !zaiTransientFailure(code) || code == "http_429" {
		return time.Time{}, false
	}
	s := loadZaiConfigState(p.Cache)
	if !s.AttemptAt.Equal(now) || s.NextAt.Before(now.Add(NativeEvery)) {
		return time.Time{}, false
	}
	return s.NextAt, true
}

// pastedKeyReading: e was read with the pasted key that is saved for provider now.
func pastedKeyReading(cache, provider string, e nativeCacheEntry) bool {
	return e.ManualKeyGeneration != 0 && e.ManualKeyGeneration == manualKeyGenerations(cache)[provider]
}

// typedRetryAt is the failure wait the runtime reader's own state recorded for the read at now
// (10, 20, 40, then 60 minutes); the shared reservation takes it instead of its fixed wait.
func typedRetryAt(cache, provider string, now time.Time) (time.Time, bool) {
	var attempt, next time.Time
	switch provider {
	case "copilot":
		s := loadCopilotState(cache)
		attempt, next = s.AttemptAt, s.NextAt
	case "antigravity":
		s := loadAntigravityState(cache)
		attempt, next = s.AttemptAt, s.NextAt
	}
	return next, next.After(now) && attempt.Equal(now)
}

// glmEntryOfPastedKey: e is reference-only, or was read with the pasted GLM key saved now.
func glmEntryOfPastedKey(cache string, e nativeCacheEntry) bool {
	if e.ObservedAt.IsZero() && e.Status == "" && len(e.Windows) == 0 {
		return true
	}
	return pastedKeyReading(cache, "zai", e)
}

// A throttled sweep still applies current generation/admission to typed caches.
// It must not call a collector just to invalidate an old aggregate account.
func projectLegacyNativeCache(ctx context.Context, p Paths, provider string, old nativeCacheEntry, now time.Time) nativeCacheEntry {
	ctx = productionReaderContext(ctx, p, provider)
	e := old
	// Sampling 11-20 S5: a saved (or unreadable) pasted GLM key is the only GLM route, so the
	// configured-tool cache (another key, possibly another account) is never projected over it;
	// the entry that the key change or the pasted key's own read left stands.
	// Sampling 11-21 S8: an entry a parent build left (another key's reading projected over the pasted key) is not
	// the pasted key's: only a reading of the current pasted-key generation stays; any other becomes reference-only,
	// keeping its deadline, so nothing is shown and no request is made before it.
	if provider == "zai" && !zcodeLoginRoute(p, provider) {
		if _, pasted, err := p.pastedKey(provider); pasted || err != nil {
			if err == nil && !glmEntryOfPastedKey(p.Cache, old) {
				return glmReferenceOnly(old)
			}
			return old
		}
	}
	switch provider {
	case "copilot":
		access, blocked := copilotAdmission(ctx)
		e = copilotCachedEntry(loadCopilotState(p.Cache), now, access.LoginGeneration)
		if blocked != "" {
			e = nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: copilotNext(blocked)}
		}
	case "antigravity":
		access, blocked := antigravityAdmission(ctx)
		e = antigravityCachedEntry(loadAntigravityState(p.Cache), now, access.LoginGeneration)
		if blocked != "" {
			e = nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: antigravityNext(blocked)}
		}
	case "zai":
		if g, ok := p.ReaderAccessGrant(provider); ok && g.ConfigSource != nil {
			access, blocked := zaiConfigAdmission(ctx)
			e = zaiConfigCachedEntryScope(loadZaiConfigState(p.Cache), now, access.LoginGeneration, zaiConfigScope(ctx))
			if blocked != "" {
				e = nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: zaiConfigNext(blocked)}
			}
		}
	}
	if e.Status == "ok" {
		e.ErrorCode = ""
	} else if e.ErrorCode != "" {
		e.ErrorCode = ReaderErrorCode(e.ErrorCode)
		e.Error = e.ErrorCode
	}
	e.Provider, e.Source = old.Provider, old.Source
	if provider == "copilot" || provider == "antigravity" {
		e = runtimeNativeCapture(p, provider, old, e)
	}
	return e
}

// The typed reader already fences its result. Do not upgrade the provenance of
// an old aggregate on a failed dispatch: its existing generation must match too.
func runtimeNativeCapture(p Paths, provider string, previous, entry nativeCacheEntry) nativeCacheEntry {
	if entry.Status == "ok" {
		entry.ReadingGeneration = legacyReadingGeneration(p, provider)
	} else if len(entry.Windows) != 0 {
		if entry.ErrorCode != "not_signed_in" &&
			readingGenerationAccepted(p, provider, previous.ReadingGeneration, "") && captureAllowed(p, provider, previous.Admission) {
			entry.ReadingGeneration = previous.ReadingGeneration
		} else {
			entry.Windows, entry.ReportedModels = nil, nil
		}
	}
	return entry
}

// KeychainGrantRead runs one foreground read for a saved-login reader right
// after the user grants its Keychain access in Settings, so the macOS prompt
// appears while the user is present and a timed-out background attempt cannot
// latch the Keychain state. It is the only caller of the foreground path.
func KeychainGrantRead(ctx context.Context, p Paths, provider string, now time.Time) error {
	if !nativePrivacyAllows() || ctx.Err() != nil {
		return errors.New("personal readers are suspended")
	}
	if n := nativeFor(provider); n == nil || n.Managed == nil {
		return errors.New("no saved-login reader")
	}
	admission, err := consent.ReaderLockContext(ctx)
	if err != nil {
		return err
	}
	defer admission()
	if provider != "claude" {
		return errors.New("no interactive credential adapter")
	}
	g, allowed := readerAllowed(p, provider)
	if !allowed || !g.Keychain {
		return errors.New("keychain consent required")
	}
	profiles := g.Profiles
	if len(profiles) == 0 {
		profiles = nativeFor(provider).Profiles()
	}
	if len(profiles) != 1 {
		return errors.New("unsupported profile selection")
	}
	profileKey := readerHash(p.Cache, provider+":profile", profiles[0].Root+"\x00"+profiles[0].AccountFile)
	if profileKey == "" {
		return errors.New("identity key unavailable")
	}
	// Decide before the outcome below clears the failure facts this reads.
	localBackoff := claudeBackoffIsLocal(p.Cache)
	// This operation is interactive even when the remote budget is closed. Keep
	// its credential only in this stack frame and reuse it if a remote read is due.
	credential := g.Credential
	if credential == nil {
		if claudeSecurity == nil {
			return errors.New(claudeAppRequired)
		}
		credential = func(ctx context.Context) ([]byte, string) {
			k := (keychain.Reader{Cache: p.Cache, Execute: claudeSecurity}).ClaudeCredentials(ctx, keychain.Policy{Allowed: true, PriorGrant: g.KeychainPriorGrant, Interactive: true, ProfileRef: profileKey})
			if k.State != "ok" {
				return nil, k.State
			}
			return k.Value, ""
		}
	}
	value, status := credential(ctx)
	defer clear(value)
	if status != "" {
		return recordClaudeCredentialOutcome(p, g, profileKey, status, now)
	}
	if g.StillValid != nil && !g.StillValid() {
		return errors.New("reader consent changed")
	}
	if err := recordClaudeCredentialOutcome(p, g, profileKey, "ok", now); err != nil {
		return err
	}
	g.Credential = func(context.Context) ([]byte, string) { return value, "" }
	access := &ReaderAccess{Grants: map[string]ReaderGrant{provider: g}}
	p.ReaderAccess = access
	return refreshManagedAfter(ctx, p, provider, now, localBackoff)
}

// claudeBackoffIsLocal: every recorded failure stopped at the credential, before any
// provider request, so the back-off protects nothing the user's Allow should wait for.
// A provider failure or a success keeps its floor and any Retry-After.
func claudeBackoffIsLocal(cache string) bool {
	s, err := loadReaderState(cache, "claude")
	if err != nil || s.Failures == 0 && s.KeychainRetries == 0 || !s.LocalBackoff || len(s.Entries) == 0 {
		return false
	}
	for _, e := range s.Entries {
		if e.Status == "ok" || !credentialStageFailure(e) && !claudeFileExpiredFailure(e) {
			return false
		}
	}
	return true
}

// nativePastedKeyAdmitted guards both the local reference lookup and dispatch. A saved login
// or an OpenCode store grant cannot authorize a pasted key.
func nativePastedKeyAdmitted(p Paths, provider string) bool {
	switch provider {
	case "zai":
		// An undecided GLM scope stays with the selection's own consent check.
		current, mode := consent.Current()
		r, decided := current.Scopes[consent.ScopeZaiAccountUsageAPIKey]
		return mode != consent.Off && (!decided || r.Allowed)
	case "opencodego":
		admission := admissionFor(p)
		return openCodeGoKeyScopeAllowed(admission.State(), admission.Mode())
	default:
		admission := admissionFor(p)
		return pastedKeyScopeAllowed(provider, admission.State(), admission.Mode())
	}
}

// pastedGLMKeyRoute: a pasted GLM key is saved and the GLM selection runs natively, unblocked.
// The selected ZCode sign-in is not that route: it never reads the pasted key (macrev2-1162-2).
func pastedGLMKeyRoute(p Paths) bool {
	if !ManualKeyPresent(p.Cache, "zai") || p.ZaiPastedKeyPassed || zcodeLoginRoute(p, "zai") {
		return false
	}
	ss, err := Selections(p)
	if err != nil {
		return false
	}
	for _, x := range ss {
		if x.Provider == "zai" && x.Backend == BackendNative && x.Blocked == "" {
			return true
		}
	}
	return false
}

// zcodeLoginRoute: the provider is read through ZCode's sign-in (D369).
// noteZaiDispatchDeferred (macrev2-1794-2): a user-asked refresh that the dispatcher defers before the
// ZCode/GLM collector runs (an active attempt reservation, the shared floor) records the same fixed
// deferral note the collector records, so an admitted reader never shows "not read" without a cause.
// The reservation and the reading cache are left as they are.
func noteZaiDispatchDeferred(ctx context.Context, p Paths, provider string, now time.Time) {
	if provider != "zai" {
		return
	}
	noteZaiDeferredRefresh(ctx, p.Cache, zaiSelectedSource(p), now)
}

func zcodeLoginRoute(p Paths, provider string) bool {
	g, ok := p.ReaderAccessGrant(provider)
	return ok && provider == "zai" && g.ConfigSource != nil && g.ConfigSource.Tool == zcodeLoginTool
}

// claudeFileExpiredFailure: the saved login had expired before the read. A provider refusal and a
// login that expires during the read carry their own codes.
func claudeFileExpiredFailure(e readerEntry) bool {
	return e.Status == "expired" && e.ErrorCode == statusErrorCode("expired")
}

func credentialStageFailure(e readerEntry) bool {
	return e.CredentialReadState != "" || e.ErrorCode == "file_missing"
}

// applyZCodeNoProviderFile reports ZCode's unreadable layout as a fixed reason, never a
// pending first reading, unless another ZCode/GLM source already reported (G3-21).
// With ZCode's QR-code sign-in present but its saved-login scope not allowed (D369), the fixed reason
// is "consent required": the row offers the consent action and shows no data.
func applyZCodeNoProviderFile(r *Report, p Paths) {
	if !p.ZCodeNoProviderFile && !p.ZCodeLoginConsent && !p.ZCodeLoginDenied && p.ZCodeKeychainPending == "" && p.ZCodeLoginSkipped == "" {
		return
	}
	// S6 (#1031 sampling): a selected, admitted pasted GLM key is a route that can run; its own
	// status (for instance "missing / not read yet" after a key change) stands.
	if pastedGLMKeyRoute(p) {
		return
	}
	if p.ZCodeLoginSkipped != "" && !p.ZCodeLoginConsent && !p.ZCodeLoginDenied && p.ZCodeKeychainPending == "" &&
		(r.ZaiSubscriptionEstablished || !p.ZCodeNoProviderFile) {
		// b8-owner-61 (3): the sign-in route was skipped for this projection. An established ZCode
		// subscription says why instead of "not read yet" or nothing; any other status stands. The
		// specific cause wins over the no-provider-file fallback (macrevb-1413-3): an established QR
		// sign-in usually has no provider file at all.
		if !r.ZaiSubscriptionEstablished {
			return
		}
		applyZaiCause(r, SourceStatus{Source: "native:zai", Status: "unavailable", Reason: "zcode sign-in skipped: " + p.ZCodeLoginRoute, ErrorCode: p.ZCodeLoginSkipped})
		return
	}
	cause := SourceStatus{Source: "native:zai", Status: "unavailable", Reason: "unsupported_login", ErrorCode: "unsupported_login"}
	if p.ZCodeLoginConsent {
		cause = SourceStatus{Source: "native:zai", Status: "unavailable", Reason: "consent_required", ErrorCode: "consent_required"}
	}
	if p.ZCodeLoginDenied {
		// A refused saved-login scope is shown as refused and never offered again (#1182 sampling).
		cause = SourceStatus{Source: "native:zai", Status: "unavailable", Reason: "consent_denied", ErrorCode: "consent_denied"}
	}
	if code := map[string]string{"unset": "keychain_unset", "denied": "keychain_denied"}[p.ZCodeKeychainPending]; code != "" {
		cause = SourceStatus{Source: "native:zai", Status: "unavailable", Reason: code, ErrorCode: code}
	}
	applyZaiCause(r, cause)
}

// applyZaiCause puts a fixed cause on GLM's source: it replaces a "missing" status (a bare legacy GLM
// allow reports its absent environment key, or "not read yet"; post-merge #711 (2)) or is added when
// there is none. Any other status stands.
func applyZaiCause(r *Report, cause SourceStatus) {
	for i, s := range r.Sources {
		if s.Source == "native:zai" {
			if s.Status == "missing" {
				r.Sources[i] = cause
			}
			return
		}
	}
	r.Sources = append(r.Sources, cause)
}

// zcodeHeldReadingReason marks a ZCode reading kept through a sign-in change that did not prove another account.
const zcodeHeldReadingReason = "the sign-in changed; reading again"

// zcodeHeldReading (b8-owner-61 (2); Pulse UsageCache keeps the last reading for up to 24 hours and
// restores it before the first request): ZCode's sign-in generation moved (a token reseal, or a
// Keychain-bound store the projection cannot open), so the aggregate reading no longer joins. When
// the projection cannot name the account now (its stamp is unresolved), nothing proves another account:
// the last good reading stays, marked stale, until the read that is due at once settles it
// (zcodeGenerationRetryDue). A stamp that resolves to another account (or another consent watermark)
// is a proven switch and never borrows the reading (privacy, macrev2-1284-2). Windows whose reset has
// passed still drop.
func zcodeHeldReading(p Paths, ctx context.Context, now time.Time, failed nativeCacheEntry) (nativeCacheEntry, bool) {
	g, ok := p.ReaderAccessGrant("zai")
	if !ok || g.ConfigSource == nil || g.ConfigSource.Tool != zcodeLoginTool || !strings.Contains(g.Generation, ":zcode-login:"+zcodeUnresolved) {
		return nativeCacheEntry{}, false
	}
	s := loadZaiConfigState(p.Cache)
	if s.Good == nil || s.GoodGeneration == "" || s.Good.ObservedAt.IsZero() || s.Good.ObservedAt.After(now.Add(5*time.Minute)) {
		return nativeCacheEntry{}, false
	}
	// macrevb-1413-7: an unresolved stamp proves nothing about the account, so the account it stands
	// for is the one most recently resolved (by a read that opened the store, or by a projection that
	// could name it). Only that account's own reading is held: after a resolved switch to another
	// account, a later reseal of the new account never brings back the previous account's reading.
	home, _ := os.UserHomeDir()
	if !zcodeLastResolvedIsGood(p.Cache, ZCodeLoginDir(home), g.Generation, s.GoodGeneration) {
		return nativeCacheEntry{}, false
	}
	e := zaiConfigCachedEntryScope(s, now, s.GoodGeneration, zaiConfigScope(ctx))
	if len(e.Windows) == 0 {
		return nativeCacheEntry{}, false
	}
	e.Provider = "zai"
	// The settling read's own failure names the cause when it is one a kept reading survives (a
	// Keychain that is briefly unavailable, a network error); otherwise the generic held cause.
	code := "other"
	if failed.Status != "ok" && failed.ErrorCode != "" && readingSurvivesFailure(ReaderErrorCode(failed.ErrorCode)) {
		code = ReaderErrorCode(failed.ErrorCode)
	}
	e.Status, e.ErrorCode, e.Error = "error", code, zcodeHeldReadingReason
	return e, true
}

// zcodeLastResolvedIsGood: the last account ZCode's sign-in resolved to (zcodeLastStamp, written by
// every read that opened the store and every projection that named the account), under the current
// grant's consent prefix, is the account the good reading was filed under. No resolved account on
// record proves nothing, so nothing is held.
func zcodeLastResolvedIsGood(cache, dir, generation, goodGeneration string) bool {
	const marker = ":zcode-login:"
	i := strings.Index(generation, marker)
	last := zcodeLastStamp(cache, dir)
	if i < 0 || last == "" || strings.HasPrefix(last, zcodeUnresolved) {
		return false
	}
	return readerGenerationID(generation[:i+len(marker)]+last) == goodGeneration
}

func quotaKeepReason() string {
	return fmt.Sprintf("last reading older than %d hours", int(QuotaWindowKeep/time.Hour))
}

func stabilityReader(provider string) bool {
	switch provider {
	case "claude", "antigravity", "kiro", "copilot":
		return true
	}
	return false
}

// zcodeGenerationRetryFloor bounds re-reads after ZCode's sign-in or provider file changes.
const zcodeGenerationRetryFloor = time.Minute

// zcodeGenerationRetryDue (b8-owner-61 (2), d507-zcode-keyfile-rewrite): ZCode's route generation
// moved since the last attempt (a token reseal, a provider-file rewrite), so a read is due at once,
// not after the outer schedule: it settles which account the new files name. One attempt per
// generation, at most one a minute.
func zcodeGenerationRetryDue(p Paths, now time.Time) bool {
	at, ok := zcodeGenerationRetryAt(p)
	return ok && !now.Before(at)
}

// zcodeGenerationRetryAt: when ZCode's moved route generation may be read (the last attempt plus the
// one-minute floor). The desktop planner (PlanScopeRefresh) and the CLI due check (NativeDue) use it,
// so the read the dispatcher admits at once is also planned at once (macrevb-1413-1).
func zcodeGenerationRetryAt(p Paths) (time.Time, bool) {
	if p.ReaderAccess == nil || p.Cache == "" {
		return time.Time{}, false
	}
	g, ok := p.ReaderAccess.Grants["zai"]
	if !ok || g.ConfigSource == nil || (g.ConfigSource.Tool != "zcode" && g.ConfigSource.Tool != zcodeLoginTool) || g.Generation == "" {
		return time.Time{}, false
	}
	s := loadZaiConfigState(p.Cache)
	if !zcodeGenerationMoved(p, s) {
		return time.Time{}, false
	}
	// A paused first read has only the attempted generation. Keep ordinary failure spacing
	// before the pause and leave a pasted key beside the file on its own schedule.
	if s.Good == nil && (!FirstReadPaused(p, zaiVendor) || pastedGLMKeyRoute(p)) {
		return time.Time{}, false
	}
	return s.lastAttempt(p.Cache).Add(zcodeGenerationRetryFloor).UTC(), true
}

// zcodeGenerationMoved: the sign-in or key file of the configured route changed since s was read.
func zcodeGenerationMoved(p Paths, s zaiConfigState) bool {
	g, ok := p.ReaderAccessGrant("zai")
	attempted := s.AttemptGeneration
	if attempted == "" {
		attempted = s.LoginGeneration
	}
	return ok && g.Generation != "" && attempted != "" && attempted != readerGenerationID(g.Generation)
}

// zcodeSignedInAgain: ZCode wrote its sign-in store after the failed read s records. The generation names
// the account alone, so signing in to the same account again does not move it. Only the file's time is
// looked at, and it decides when to read, never which reading is kept.
func zcodeSignedInAgain(p Paths, s zaiConfigState) bool {
	return s.ErrorCode != "" && zcodeSignedInSince(p, s.AttemptAt)
}

// zcodeSignedInSince: ZCode wrote its sign-in store after the read at last. The file is not opened.
func zcodeSignedInSince(p Paths, last time.Time) bool {
	g, ok := p.ReaderAccessGrant(zaiVendor)
	if !ok || g.ConfigSource == nil || g.ConfigSource.Tool != zcodeLoginTool || last.IsZero() {
		return false
	}
	info, err := os.Lstat(filepath.Join(g.ConfigSource.SettingsPath, "credentials.json"))
	return err == nil && info.ModTime().After(last)
}

// zaiEstablishedRef (b8-owner-61 (1)): the verified reference of GLM's last reading, when it is still
// the current route's subscription as far as this projection can tell: the aggregate entry's own
// (a detected key's reference is looked up, never allocated) or, on ZCode's provider-file route, the
// typed cache's last good reading. ZCode's sign-in carries its own local reference (D632) on the aggregate entry.
func zaiEstablishedRef(p Paths, snap *nativeSnap, now time.Time) *string {
	if IdentityOff() {
		return nil
	}
	ss, err := Selections(p)
	if err != nil {
		return nil
	}
	var x Selection
	for _, s := range ss {
		if s.Provider == "zai" {
			x = s
		}
	}
	if x.Provider == "" {
		return nil
	}
	ref := ""
	if snap != nil {
		for _, e := range snap.Providers {
			if e.Provider == "zai" && e.SubscriptionRef != "" && captureAllowed(p, "zai", e.Admission) && retainedReadingShown(p, x, e) {
				ref = e.SubscriptionRef
			}
		}
	}
	if ref == "" && legacyConfigRoute(p, "zai") && !zcodeLoginRoute(p, "zai") {
		g, _ := p.ReaderAccessGrant("zai")
		current := readerGenerationID(g.Generation)
		// A read under the current generation that did not rebind the reading proved nothing
		// (or another account): its reference is not carried.
		if s := loadZaiConfigState(p.Cache); s.Good != nil && s.Good.SubscriptionRef != "" && captureAllowed(p, "zai", s.Good.Admission) &&
			(s.GoodGeneration == current || s.AttemptGeneration != current) {
			ref = s.Good.SubscriptionRef
		}
	}
	if ref == "" {
		return nil
	}
	return &ref
}

// The reader black box (D692): which round each ZCode / Z.ai and Codex read belongs to, and what it did.
// Rounds exist only while the owner has the black box on (blackbox.Enabled); otherwise every call here
// is a no-op on a nil round.

func init() { blackbox.SetCodes(readerErrorCodes) }

const zaiQuotaPath = "/api/monitor/usage/quota/limit"

// blackboxLabel names the answers whose shape the black box may keep; any other request records its
// status only.
func blackboxLabel(url string) string {
	if strings.HasSuffix(url, zaiQuotaPath) {
		return "zai.quota_limit"
	}
	return ""
}

func blackboxTrigger(ctx context.Context) string {
	fallback := blackbox.TriggerAuto
	if IsManualRefresh(ctx) {
		fallback = blackbox.TriggerManual
	}
	return blackbox.TriggerOf(ctx, fallback)
}

// blackboxAnswer records one HTTP answer on the round carried by ctx.
func blackboxAnswer(ctx context.Context, label string, status int, contentType string, body []byte) {
	r := blackbox.From(ctx)
	if label == "" || body == nil {
		r.Status(status)
		return
	}
	r.Response(label, status, contentType, body)
}

// blackboxSkip writes a round in which nothing was asked.
func blackboxSkip(ctx context.Context, cache, provider, route, reason string) {
	_, r := blackbox.Begin(ctx, cache, provider, blackboxTrigger(ctx))
	r.Route(route)
	r.Skip(reason)
	r.Finish()
}

// zaiBlackboxRoute: the route words of the ZCode / Z.ai rows.
func zaiBlackboxRoute(p Paths, x Selection) string {
	if zcodeLoginRoute(p, x.Provider) {
		return "saved-login"
	}
	if _, has, err := p.pastedKey(x.Provider); err == nil && has {
		return "pasted-key"
	}
	if g, ok := p.ReaderAccessGrant(x.Provider); ok && g.ConfigSource != nil {
		return "provider-file"
	}
	return "detected-key"
}

type nativeBlackboxRound struct {
	provider string
	round    *blackbox.Round
}

func nativeBlackboxRoute(p Paths, selection Selection) string {
	if selection.Provider == "zai" {
		return zaiBlackboxRoute(p, selection)
	}
	return adapterDiagnosticRoute(readerAdapters[selection.Provider], p, selection.KeySet)
}

func adapterDiagnosticRoute(adapter readerAdapter, p Paths, keySet bool) string {
	switch adapter := adapter.(type) {
	case interface{ DiagnosticRoute(Paths, bool) string }:
		return adapter.DiagnosticRoute(p, keySet)
	case interface{ DiagnosticRoute() string }:
		return adapter.DiagnosticRoute()
	}
	return ""
}

func pend(rounds []nativeBlackboxRound, provider string, r *blackbox.Round) []nativeBlackboxRound {
	if r == nil {
		return rounds
	}
	return append(rounds, nativeBlackboxRound{provider: provider, round: r})
}

// nativeProjectedCard uses the same consent-checked projection as the card.
func nativeProjectedCard(p Paths, provider string, now time.Time) (string, int) {
	var r Report
	applyNative(&r, p, now)
	source := "native:" + provider
	status := ""
	for _, s := range r.Sources {
		if s.Source == source {
			status = s.Status
		}
	}
	for _, a := range r.Accounts {
		if a.Source != source || len(a.Windows) == 0 {
			continue
		}
		if provider != "zai" {
			if a.retained || status != "ok" || now.Sub(a.ObservedAt) > staleAfter {
				return "stale", len(a.Windows)
			}
			return "fresh", len(a.Windows)
		}
		published := decideDisplay(displayReading{}, displayAttempt{
			ok: true, windows: a.Windows, observedAt: a.ObservedAt,
		}, now, displayBoundary{})
		if published.stale || a.retained || status != "ok" {
			return "stale", len(published.windows)
		}
		return "fresh", len(published.windows)
	}
	if status == "empty" {
		return "no_usage_windows", 0
	}
	return "unreadable", 0
}

// blackboxCache reports the change to the cached windows. The published card
// can separately show a different source, such as Codex session logs.
func blackboxCache(r *blackbox.Round, attemptOK bool, before, after []Window, now time.Time) {
	current := decideDisplay(displayReading{windows: after}, displayAttempt{}, now, displayBoundary{})
	switch {
	case attemptOK && len(current.windows) > 0:
		r.Cache("replaced", "fresh_read")
	case len(current.windows) > 0:
		r.Cache("kept_last_good", "failure_kept")
	case len(before) > 0:
		previous := decideDisplay(displayReading{windows: before}, displayAttempt{}, now, displayBoundary{})
		if len(previous.windows) == 0 {
			r.Cache("cleared", "reset")
		} else {
			r.Cache("cleared", "definite_failure")
		}
	default:
		r.Cache("none", "no_previous")
	}
}

type nativeCacheEntry struct {
	expiredQuotaReading bool // typed cache projection only

	// In memory only (ZCode sign-in route): the generation of the account the read opened, and
	// whether that was another account than the read was admitted for (macrev2-1284-5).
	zcodeGeneration string
	zcodeAccount    string // D632: the keyed account stamp the sign-in read resolved; never stored
	zcodeMismatch   bool
	// In memory only: how a read ended that a typed collector dropped on a consent change (zaiconfig_state.go).
	discarded *readingEnd

	Admission *consent.CaptureStamp `json:"admission,omitempty"`
	// ReadingGeneration: keyed consent reading generation of a native reading (macrevb-1356-3).
	ReadingGeneration string `json:"readingGeneration,omitempty"`
	ErrorCode         string `json:"errorCode,omitempty"`
	CursorState       string `json:"cursorState,omitempty"`
	Region            string `json:"region,omitempty"`
	KeyEnv            string `json:"keyEnv,omitempty"`
	// Per-reading proof for native environment keys when identity is off.
	EnvironmentKeyCheck *nativeKeyCheck `json:"environmentKeyCheck,omitempty"`
	Provider            string          `json:"provider"`
	Source              string          `json:"source,omitempty"`
	Status              string          `json:"status"` // ok | estimated | error
	Error               string          `json:"error,omitempty"`
	Plan                string          `json:"plan,omitempty"`
	// DetectedKeyRef (D90, owner 2026-11-14): the local reference (identity.go) of the GLM key detected on
	// this Mac at this reading, "" when none. Compared with the entered key's reference; never a key.
	DetectedKeyRef string `json:"detectedKeyRef,omitempty"`
	// ManualKeyGeneration (sampling 11-21 S8): the pasted-key generation (manualKeyGenerations, at least 1 once a key
	// is saved) this GLM entry was read with; 0 when it was not read with a pasted key. While a key is pasted, only an
	// entry of the current generation is shown.
	ManualKeyGeneration uint64 `json:"manualKeyGeneration,omitempty"`
	// ZCodeLoginGeneration binds this capture to the scope watermark and provider file metadata.
	ZCodeLoginGeneration string `json:"zcodeLoginGeneration,omitempty"`
	// NativeNextAttemptAt preserves a legacy request deadline when a key change erases its reading.
	NativeNextAttemptAt *time.Time `json:"nativeNextAttemptAt,omitempty"`
	// ReadingErasedAt: when that change erased the reading; nil in an entry of an earlier version.
	ReadingErasedAt *time.Time `json:"readingErasedAt,omitempty"`
	ObservedAt      time.Time  `json:"observedAt"`
	Windows         []Window   `json:"windows,omitempty"`
	// SubscriptionRef: the account's reference (identity.go), derived from the account or key without storing either.
	SubscriptionRef string `json:"subscriptionRef,omitempty"`
	// ReportedModels (D99): model slugs the tool itself lists for the signed-in account; slugs only.
	ReportedModels []string `json:"reportedModels,omitempty"`
	// Cards: the account's reserve (extra resets) when the reader reads one (ZCode Coding Plan, zcode_reset.go).
	Cards   []Card   `json:"cards,omitempty"`
	PoolKey string   `json:"pool,omitempty"`
	Balance *Credits `json:"balance,omitempty"`
	// Withheld: the account is hidden in the app; this entry only names it (hidden_account.go).
	Withheld bool `json:"withheld,omitempty"`
}

func (e nativeCacheEntry) binding(basis string) *Binding {
	if e.SubscriptionRef == "" || IdentityOff() {
		return nil
	}
	return &Binding{Ref: e.SubscriptionRef, Status: "verified", Basis: basis, ObservedAt: e.ObservedAt}
}
