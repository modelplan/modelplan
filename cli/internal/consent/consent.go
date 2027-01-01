// Package consent owns shared, versioned reader permissions. It reads no tool
// credentials and invokes no readers. All CLI/App/plugin copies use one file.
package consent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

const TextVersion = 2
const Text = "Allow ModelPlan on this user account—App, plugins and all CLI copies—to read usage for the tools you allow using their existing sign-in. Your credential is sent only to the provider hosts shown for that tool; it is never sent to ModelPlan servers or stored by ModelPlan. macOS may ask for Keychain access. You can turn this off in Settings."
const TextZH = "允许此用户账户下的 ModelPlan App、插件和所有 CLI 副本，使用您允许的工具已有的登录读取用量。凭据仅发送至各工具所列的服务商主机，绝不发送至 ModelPlan 服务器，也不由 ModelPlan 保存。macOS 可能请求钥匙串访问权限。可随时在设置中关闭。"

const (
	Automatic   = "automatic"
	Passive     = "passive"
	Off         = "off"
	Local       = "local"
	Runtime     = "runtime"
	ExplicitKey = "explicit-key"
	Credential  = "credential"
)

type Record struct {
	Allowed            bool      `json:"allowed"`
	ConsentTextVersion int       `json:"consentTextVersion"`
	At                 time.Time `json:"at"`
	ReaderID           string    `json:"readerId,omitempty"`
	Backend            string    `json:"backend,omitempty"`
	Region             string    `json:"region,omitempty"`
	KeyEnv             string    `json:"keyEnv,omitempty"`
	// Legacy cookie cleanup obligations are retained for old profiles.
	BrowserCookieCache bool `json:"browserCookieCache,omitempty"`
	// Empty preserves pre-API grants; new API records explicitly start unset.
	Keychain string `json:"keychain,omitempty"`
	// Profiles are opaque descriptors, never account identities or token paths.
	Profiles      []string        `json:"profiles,omitempty"`
	DeniedSources map[string]bool `json:"deniedSources,omitempty"`
	// HistoryKeptAt is the generation of a stop that preserved the capture epoch.
	// A later revocation of the scope voids it; see State.HistoryStopped.
	HistoryKeptAt uint64 `json:"historyKeptAt,omitempty"`
}
type State struct {
	SchemaVersion  int               `json:"schemaVersion"`
	StoreEpoch     string            `json:"storeEpoch"`
	Scopes         map[string]Record `json:"scopes"`
	NeedsConsent   map[string]bool   `json:"needsConsent,omitempty"`
	RequireConsent bool              `json:"requireConsent,omitempty"`
	Revoked        map[string]uint64 `json:"revokeWatermarks,omitempty"`
	Generation     uint64            `json:"generation"`
	Privacy        string            `json:"privacy"`
	Tools          map[string]Record `json:"tools"`
	Hinted         map[string]bool   `json:"hinted,omitempty"`
	// CookieCleanup names the tools whose dropped helper record left a cached
	// browser cookie to remove by hand. It is an obligation, never a permission.
	CookieCleanup map[string]bool `json:"cookieCleanup,omitempty"`
	// Requests is keyed by (storeEpoch, requestId). Schema-1 receipts migrate
	// from their reserved Hinted namespace without changing their hashes/results.
	Requests map[string]Receipt `json:"requests,omitempty"`
	// ReadingGeneration pins the reading key (ReadingKey) across commits that change only
	// an extension scope (D232, sampling 11-21 S2). Zero means it follows Generation.
	ReadingGeneration uint64 `json:"readingGeneration,omitempty"`
	// RetainedGeneration pins the key of the readers' retained readings (RetainedReadingKey)
	// across commits that only add permission (#3191). Nil until a commit records it.
	RetainedGeneration *uint64 `json:"retainedGeneration,omitempty"`
	// AllowedGenerations is, per scope, the generation of the last commit that allowed it or its
	// Keychain read: the reading key of a newly allowed path moves, those of the others stay.
	AllowedGenerations map[string]uint64 `json:"allowedGenerations,omitempty"`
	// extensionOnly marks the pending commit as touching only extension scopes; never stored.
	extensionOnly bool
	// Cleanup IDs are copied into immutable admission views without exposing receipts.
	cleanupPending    map[string]bool
	disconnectPending []string
}

// Receipt is committed with permissions. Results contain only public consent
// DTOs, never credentials. PendingForget survives interrupted/failed cleanup.
type Receipt struct {
	RequestHash   string          `json:"requestHash"`
	Result        json.RawMessage `json:"result"`
	PendingForget []string        `json:"pendingForget,omitempty"`
	ForgetScopes  map[string]bool `json:"forgetScopes,omitempty"`
}

var toolID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)

func ValidTool(id string) bool { return toolID.MatchString(id) }
func Path() string {
	home, _ := os.UserHomeDir()
	return profile.ConfigFile(home, "consent.json")
}
func Empty() State {
	return State{SchemaVersion: 2, Privacy: Automatic, Tools: map[string]Record{}, Scopes: map[string]Record{}, Revoked: map[string]uint64{}, Hinted: map[string]bool{}}
}

// ErrNewerStore: a newer ModelPlan (the app bundles its own CLI) wrote the file. It reads as
// no consent, like any file this CLI cannot trust, but the reason differs for the user.
var ErrNewerStore = errors.New("consent written by a newer ModelPlan")

// NewerStore reports that this CLI reads nothing because of ErrNewerStore.
func NewerStore() bool { _, err := Load(Path()); return errors.Is(err, ErrNewerStore) }

func loadRaw(file string) (State, []byte, error) {
	s := Empty()
	f, err := os.Open(file)
	if errors.Is(err, os.ErrNotExist) {
		s.vetoDroppedGLMSelection(filepath.Dir(file))
		return s, nil, nil
	}
	if err != nil {
		return s, nil, errors.New("consent unavailable")
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, (256<<10)+1))
	if err != nil || len(b) > 256<<10 {
		return s, nil, errors.New("consent too large or unreadable")
	}
	var v struct {
		SchemaVersion int `json:"schemaVersion"`
	}
	if json.Unmarshal(b, &v) == nil && v.SchemaVersion > 2 {
		return Empty(), nil, ErrNewerStore
	}
	if json.Unmarshal(b, &s) != nil || (s.SchemaVersion != 1 && s.SchemaVersion != 2) || (s.Privacy != Automatic && s.Privacy != Passive) || s.Tools == nil {
		return Empty(), nil, errors.New("invalid consent state")
	}
	if s.SchemaVersion == 2 && (!validEpoch(s.StoreEpoch) || s.Scopes == nil) {
		return Empty(), nil, errors.New("invalid consent epoch or scopes")
	}
	for scope, generation := range s.Revoked {
		if !ValidScope(scope) || generation > s.Generation {
			return Empty(), nil, errors.New("invalid revoke watermark")
		}
	}
	for id, r := range s.Scopes {
		if !ValidScope(id) || r.ConsentTextVersion < 1 {
			return Empty(), nil, errors.New("invalid consent scope")
		}
	}
	for id, r := range s.Tools {
		if !ValidTool(id) || r.ConsentTextVersion < 1 || (r.Keychain != "" && r.Keychain != "allowed" && r.Keychain != "denied" && r.Keychain != "unset") {
			return Empty(), nil, errors.New("invalid consent record")
		}
	}
	if s.Hinted == nil {
		s.Hinted = map[string]bool{}
	}
	if err := loadReceipts(&s, b); err != nil {
		return Empty(), nil, err
	}
	for id, r := range s.Tools {
		r.restoreKeychain()
		s.Tools[id] = r
	}
	s.dropRetiredSelections()
	s.vetoDroppedGLMSelection(filepath.Dir(file))
	return s, b, nil
}

// A retired selection is not a decision about a native route. Keep a
// per-tool veto on implicit defaults until an explicit scope is granted.
func (s *State) dropRetiredSelections() {
	for id, r := range s.Tools {
		if r.Backend != "codexbar" && r.Backend != "codexbar-compat" && !strings.HasPrefix(r.ReaderID, "codexbar:") {
			continue
		}
		s.keepCookieCleanup(id, r)
		if !r.Allowed {
			r.Backend, r.ReaderID = "", ""
			s.Tools[id] = r
			continue
		}
		if s.NeedsConsent == nil {
			s.NeedsConsent = map[string]bool{}
		}
		s.NeedsConsent[id] = true
		delete(s.Tools, id)
		delete(s.Hinted, id)
	}
	for id, r := range s.Scopes {
		if !strings.HasSuffix(id, ".account_usage.codexbar") && !strings.HasSuffix(id, ".account_usage.browser_session") {
			continue
		}
		tool, _, _ := strings.Cut(id, ".")
		s.keepCookieCleanup(tool, r)
		if r.Allowed {
			if _, decided := s.Tools[tool]; !decided {
				if s.NeedsConsent == nil {
					s.NeedsConsent = map[string]bool{}
				}
				s.NeedsConsent[tool] = true
				delete(s.Hinted, tool)
			}
			delete(s.Scopes, id)
		}
	}
}

func (s *State) keepCookieCleanup(tool string, r Record) {
	if !r.BrowserCookieCache {
		return
	}
	if s.CookieCleanup == nil {
		s.CookieCleanup = map[string]bool{}
	}
	s.CookieCleanup[tool] = true
}

// CookieCleanupOwed reports a legacy cached cookie that ModelPlan cannot remove.
func (s State) CookieCleanupOwed(tool string) bool {
	return s.Tools[tool].BrowserCookieCache || s.CookieCleanup[tool]
}

// A bare GLM allow predates the choice of a key source. Schema 1 migration copies
// it to the API-key scope without recording an explicit grant generation.
func bareGLMAllow(r Record) bool {
	return r.Allowed && r.KeyEnv == "" && len(r.Profiles) == 0 &&
		(r.Backend == "" || r.Backend == "native") && !r.DeniedSources[ExplicitKey]
}

// The removed helper's selection still vetoes ZCode's default until a new choice.
func (s *State) vetoDroppedGLMSelection(dir string) {
	if r, decided := s.Tools[toolid.Zai]; decided && !bareGLMAllow(r) {
		return
	}
	if r, decided := s.Scopes[ScopeZaiAccountUsageAPIKey]; decided && (!bareGLMAllow(r) || s.AllowedGenerations[ScopeZaiAccountUsageAPIKey] != 0) {
		return
	}
	if _, decided := s.Scopes[ScopeZaiAccountUsageSavedLogin]; decided {
		return
	}
	if !helperSelectedGLM(dir) {
		return
	}
	delete(s.Tools, toolid.Zai)
	delete(s.Scopes, ScopeZaiAccountUsageAPIKey)
	if s.NeedsConsent == nil {
		s.NeedsConsent = map[string]bool{}
	}
	s.NeedsConsent[toolid.Zai] = true
}

// A GLM entry in connections.json is the newer choice; the helper's own file counts without one.
func helperSelectedGLM(dir string) bool {
	var connections struct {
		QuotaSources []struct{ Provider, Backend string } `json:"quotaSources"`
	}
	readSelection(filepath.Join(dir, "connections.json"), &connections)
	for _, source := range connections.QuotaSources {
		if source.Provider == toolid.Zai {
			return source.Backend == "codexbar" || source.Backend == "codexbar-compat"
		}
	}
	var helper struct{ Providers []string }
	readSelection(filepath.Join(dir, "codexbar.json"), &helper)
	return slices.Contains(helper.Providers, toolid.Zai)
}

// readSelection leaves v empty for a missing or unusable file.
func readSelection(file string, v any) {
	if info, err := os.Stat(file); err != nil || !info.Mode().IsRegular() || info.Size() > 64<<10 {
		return
	}
	if b, err := os.ReadFile(file); err == nil {
		_ = json.Unmarshal(b, v)
	}
}

// Effective lets environment settings only restrict a persisted privacy choice.
// An unknown nonempty override fails closed, rather than enabling imports.
func (s State) Effective(override string) string {
	switch strings.ToLower(strings.TrimSpace(override)) {
	case "off":
		return Off
	case "passive":
		return Passive
	case "", "automatic":
		return s.Privacy
	default:
		return Off
	}
}
func Current() (State, string) {
	s, err := Load(Path())
	if err != nil {
		return Empty(), Off
	}
	return s, s.Effective(os.Getenv("MODELPLAN_READERS"))
}

// Allows preserves legacy explicit grants when no new decision exists. A
// persisted refusal/revocation always wins. Passive permits only credential-free
// local/runtime reads and explicitly configured environment keys.
func (s State) Allows(tool, class, mode string) bool {
	if s.disconnectCleanupPending(tool) {
		return false
	}
	if s.SchemaVersion == 2 {
		id := s.scopeFor(tool, class)
		if class == "keychain" {
			return s.AllowsScope(id, mode) && s.keychainStatus(tool) == "allowed"
		}
		if id != "" {
			return s.AllowsScope(id, mode)
		}
	}
	return s.legacyAllows(tool, class, mode)
}

// legacyAllows preserves direct in-memory v1 adapters; persisted v2 scopes
// always take precedence for every compiled read path.
func (s State) legacyAllows(tool, class, mode string) bool {
	if mode == Off || s.NeedsConsent[tool] {
		return false
	}
	if r, ok := s.Tools[tool]; ok {
		if !r.Allowed || r.ConsentTextVersion != TextVersion || r.DeniedSources[class] {
			return false
		}
		if class == "keychain" && s.keychainStatus(tool) != "allowed" {
			return false
		}
	} else if class == Credential || class == "keychain" {
		return false
	}
	if mode == Passive {
		return class == Local || class == Runtime || class == ExplicitKey
	}
	return mode == Automatic
}
func Allowed(tool, class string) bool { s, mode := Current(); return s.Allows(tool, class, mode) }

// Change serialises read/modify/rename across every CLI copy. Generation is the
// reader handoff fence: work started under an older generation is not admitted.
func Change(file string, change func(*State) error) error {
	return transaction(file, change, nil, false)
}

// ErrUnchanged returns a saved receipt without writing or bumping generation.
var ErrUnchanged = errors.New("consent unchanged")

// Transaction waits briefly for competing consent writers, then commits all
// permissions and the replay receipt in one rename. An optional finalize step
// runs after revocation is durable, under the same lock; it may only complete
// receipt/cleanup metadata, never permissions or generation. This keeps replays
// deterministic even when Forget cannot finish. Existing writers stay fail-fast.
func Transaction(file string, change, finalize func(*State) error) error {
	return transaction(file, change, finalize, true)
}

func transaction(file string, change, finalize func(*State) error, wait bool) error {
	if err := writable(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return err
	}
	unlock, err := lockFile(file + ".lock")
	deadline := time.Now().Add(2 * time.Second)
	for wait && err != nil && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		unlock, err = lockFile(file + ".lock")
	}
	if err != nil {
		return errors.New("consent busy; retry")
	}
	defer unlock()
	s, err := loadLocked(file)
	if err != nil {
		return err
	}
	before := permissionCopy(s)
	if err = change(&s); err != nil {
		if errors.Is(err, ErrUnchanged) {
			return nil
		}
		return err
	}
	if s.StoreEpoch == "" {
		s.StoreEpoch = newEpoch()
	}
	if s.Generation == ^uint64(0) {
		return errors.New("consent generation exhausted")
	}
	// A commit that changes only an extension scope keeps the reading key: the extension
	// stores no reading, so it never invalidates the readings of the scope it extends.
	// Every other commit moves the reading key with Generation. The readers' retained key
	// also stays when the commit only adds permission.
	retained := before.retainedGeneration()
	reading := s.readingGeneration()
	s.Generation++
	if s.extensionOnly {
		s.ReadingGeneration = reading
	} else {
		s.ReadingGeneration = 0
	}
	if !s.extensionOnly && takesAway(before, s) {
		retained = s.Generation
	}
	s.RetainedGeneration = &retained
	for scope, record := range s.Scopes {
		if newlyAllowed(before.Scopes[scope], record) {
			if s.AllowedGenerations == nil {
				s.AllowedGenerations = map[string]uint64{}
			}
			s.AllowedGenerations[scope] = s.Generation
		}
	}
	s.extensionOnly = false
	if err = save(file, s); err != nil {
		return err
	}
	if finalize != nil {
		committed := &FinalizationError{fence: s.Fence(), receipts: map[string]Receipt{}}
		for key, receipt := range s.Requests {
			committed.receipts[key] = copyReceipt(receipt)
		}
		err = finalize(&s)
		if errors.Is(err, ErrUnchanged) {
			return nil
		}
		if err == nil {
			err = save(file, s)
		}
		if err != nil {
			committed.cause = err
			return committed
		}
	}
	return nil
}

func save(file string, s State) error {
	if err := writable(); err != nil {
		return err
	}
	if err := storeReceipts(&s); err != nil {
		return err
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	// Never write state that Load would reject. Receipts are retained rather
	// than evicted, so request IDs cannot silently become reusable.
	if len(b)+1 > 256<<10 {
		return errors.New("consent state full")
	}
	f, err := os.CreateTemp(filepath.Dir(file), ".consent-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(0600); err == nil {
		_, err = f.Write(append(b, '\n'))
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(f.Name(), file)
	}
	return err
}
func Set(s *State, id string, allowed bool, reader, backend string, now time.Time) error {
	if !ValidTool(id) {
		return fmt.Errorf("invalid tool ID")
	}
	delete(s.NeedsConsent, id)
	r := s.Tools[id]
	r.Allowed = allowed
	r.ConsentTextVersion = TextVersion
	r.At = now.UTC()
	r.ReaderID = reader
	r.Backend = backend
	// Reconnecting does not clear a Keychain Deny. Only explicit Settings Retry
	// may clear that source after informing the user; no retry is offered here.
	s.Tools[id] = r
	setToolScopes(s, id, r)
	return nil
}
func Deny(file, tool, source string) error {
	return Change(file, func(s *State) error {
		r, ok := s.Tools[tool]
		if !ok {
			return errors.New("tool has no consent")
		}
		if r.DeniedSources == nil {
			r.DeniedSources = map[string]bool{}
		}
		r.DeniedSources[source] = true
		if source == "keychain" {
			delete(r.DeniedSources, keychainUnset)
			r.Keychain = "denied"
		}
		s.Tools[tool] = r
		for id, record := range s.Scopes {
			d, ok := Definition(id)
			if ok && d.Tool == tool && (d.Class == source || source == "keychain" && d.Keychain) {
				record.DeniedSources = cloneRecord(record).DeniedSources
				if record.DeniedSources == nil {
					record.DeniedSources = map[string]bool{}
				}
				record.DeniedSources[source] = true
				if source != "keychain" {
					s.RevokeScope(id)
				}
				if source == "keychain" {
					record.Keychain = "denied"
				}
				s.Scopes[id] = record
			}
		}
		return nil
	})
}

// Fence identifies one admission across resets as well as ordinary mutations.
type Fence struct {
	StoreEpoch string
	Generation uint64
}

func (s State) Fence() Fence    { return Fence{s.StoreEpoch, s.Generation} }
func CurrentFence(f Fence) bool { s, err := Load(Path()); return err == nil && s.Fence() == f }

func (s State) readingGeneration() uint64 {
	if s.ReadingGeneration != 0 && s.ReadingGeneration <= s.Generation {
		return s.ReadingGeneration
	}
	return s.Generation
}

// ReadingKey invalidates retained readings: it changes with every consent commit except one
// that changes only extension scopes (sampling 11-21 S2). Writes stay fenced by Fence.
func (s State) ReadingKey() string {
	return s.StoreEpoch + ":" + strconv.FormatUint(s.readingGeneration(), 10)
}

func (s State) retainedGeneration() uint64 {
	if s.RetainedGeneration != nil && *s.RetainedGeneration <= s.Generation {
		return *s.RetainedGeneration
	}
	return s.readingGeneration()
}

// RetainedReadingKey is the key the reader of scope keeps its readings under (#3191): a commit
// that only allows other paths keeps it, so allowing one path never blanks the reading of
// another. Allowing this scope or its Keychain read moves it, as does a commit that takes
// anything away (takesAway).
func (s State) RetainedReadingKey(scope string) string {
	generation := s.retainedGeneration()
	if allowed := s.AllowedGenerations[scope]; allowed > generation && allowed <= s.Generation {
		generation = allowed
	}
	return s.StoreEpoch + ":" + strconv.FormatUint(generation, 10)
}

// newlyAllowed reports that the scope record is allowed now and was not before, or may now use
// the Keychain and could not before.
func newlyAllowed(was, is Record) bool {
	if !is.Allowed {
		return false
	}
	if !was.Allowed {
		return true
	}
	was, is = cloneRecord(was), cloneRecord(is)
	was.restoreKeychain()
	is.restoreKeychain()
	return is.Keychain == "allowed" && was.Keychain != "allowed"
}

// takesAway reports that the commit from before to after did more than add permission: a
// revocation or refusal, another privacy mode, or an allowed path that now reads by another
// route. The time of a decision is not part of it.
func takesAway(before, after State) bool {
	if before.Privacy != after.Privacy || before.RequireConsent != after.RequireConsent {
		return true
	}
	for id, watermark := range after.Revoked {
		if previous, revoked := before.Revoked[id]; !revoked || previous != watermark {
			return true
		}
	}
	for id, was := range before.Scopes {
		if !was.Allowed {
			continue
		}
		is, kept := after.Scopes[id]
		if !kept || !is.Allowed || !sameRoute(was, is) || refusalAdded(was, is) {
			return true
		}
	}
	// A Keychain Deny may be recorded on the tool alone, before any scope is.
	for tool, record := range after.Tools {
		if refusalAdded(before.Tools[tool], record) {
			return true
		}
	}
	return false
}

func sameRoute(a, b Record) bool {
	return a.ReaderID == b.ReaderID && a.Backend == b.Backend && a.Region == b.Region && a.KeyEnv == b.KeyEnv &&
		slices.Equal(a.Profiles, b.Profiles)
}

func refusalAdded(was, is Record) bool {
	was, is = cloneRecord(was), cloneRecord(is)
	was.restoreKeychain()
	is.restoreKeychain()
	if is.Keychain != was.Keychain && (is.Keychain == "denied" || was.Keychain == "allowed") {
		return true
	}
	for source, denied := range is.DeniedSources {
		switch source {
		case "keychain", keychainUnset, keychainAllowed: // the Keychain choice, judged above
			continue
		}
		if denied && !was.DeniedSources[source] {
			return true
		}
	}
	return false
}

// lockConsent takes the consent lock for something the user asked for. A background reader can
// be saving a finished read, so a brief hold must not fail the request; it waits as publish does.
func lockConsent(file string) (func(), error) {
	deadline := time.Now().Add(time.Second)
	for {
		unlock, err := lockFile(file + ".lock")
		if err == nil || !errors.Is(err, ErrBusy) || time.Now().After(deadline) {
			return unlock, err
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// ReaderLock coordinates refresh/snapshot writers with Forget readings. A
// revoked provider is reselected only after this lock, never from a stale list.
func ReaderLock() (func(), error) {
	file := Path() + ".readers.lock"
	if err := writable(); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return nil, err
	}
	return lockFile(file)
}

// ReaderLockWait is ReaderLock for a user-requested erase (revoke or forget). A
// background reader or snapshot commit holds the lock only briefly, and failing
// fast here would leave a durable revocation with unfinished cleanup, so wait up
// to two seconds for it, as the consent writers do.
func ReaderLockWait() (func(), error) {
	deadline := time.Now().Add(2 * time.Second)
	for {
		unlock, err := ReaderLock()
		if err == nil || !errors.Is(err, ErrBusy) || time.Now().After(deadline) {
			return unlock, err
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// ErrReaderBusy distinguishes admission contention from collection failures.
var ErrReaderBusy = errors.New("reader admission busy")

// Detached refreshes may briefly wait for a local snapshot/history commit. Do
// not make the foreground caller wait or let a fresh child starve on that race.
func ReaderLockContext(ctx context.Context) (func(), error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	for {
		unlock, err := ReaderLock()
		if err == nil {
			return unlock, nil
		}
		select {
		case <-ctx.Done():
			return nil, errors.Join(ErrReaderBusy, err)
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func LocalWrite(tool string, write func() error) error {
	return LocalWriteUnder(tool, Fence{}, write)
}

// LocalWriteUnder is LocalWrite for a pass that discovered its input under expect: a commit
// under any other fence returns ErrChanged without calling write, so nothing found or bound
// under an earlier admission is published under a later one; the caller's next pass starts
// over. write runs inside Publish, so the fence cannot move while it binds and commits. A zero
// expect checks only the current admission (LocalWrite).
func LocalWriteUnder(tool string, expect Fence, write func() error) error {
	unlock, err := ReaderLock()
	if err != nil {
		return err
	}
	defer unlock()
	s, mode := Current()
	if !s.Allows(tool, Local, mode) {
		return errors.New("local reader not permitted")
	}
	if expect != (Fence{}) && s.Fence() != expect {
		return ErrChanged
	}
	return Publish(s.Fence(), write)
}

// ErrBusy means the consent lock is held; ErrChanged means the consent state
// could not be loaded or no longer matches the admission fence.
var (
	ErrBusy    = errors.New("consent/reader admission busy; retry")
	ErrChanged = errors.New("consent changed; reading not published")
)

// Publish serializes generation validation and the short cache commit with
// consent changes. No credential or provider I/O belongs inside this callback.
func Publish(f Fence, write func() error) error {
	// Every caller is saving a finished read: a brief hold must not lose it.
	return publish(context.Background(), f, write, true)
}

// PublishContext waits at most one second for the lock, without retrying write.
// A caller's shorter deadline or cancellation takes precedence over that bound.
func PublishContext(ctx context.Context, f Fence, write func() error) error {
	return publish(ctx, f, write, true)
}

func publish(ctx context.Context, f Fence, write func() error, wait bool) error {
	file := Path() + ".lock"
	if !readOnlyProcess.Load() {
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			return err
		}
	}
	var timer *time.Timer
	if wait {
		timer = time.NewTimer(time.Second)
		defer timer.Stop()
	}
	var unlock func()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		var err error
		unlock, err = lockPublication(file)
		if err == nil {
			break
		}
		if !wait || !errors.Is(err, ErrBusy) {
			return err
		}
		pause := time.NewTimer(10 * time.Millisecond)
		select {
		case <-ctx.Done():
			pause.Stop()
			return ctx.Err()
		case <-timer.C:
			pause.Stop()
			if err := ctx.Err(); err != nil {
				return err
			}
			return ErrBusy
		case <-pause.C:
		}
	}
	defer unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	s, err := Load(Path())
	if err != nil || s.Fence() != f {
		return ErrChanged
	}
	return write()
}
