package quota

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"strings"
	"sync/atomic"
	"time"
)

// ReaderAccess is the handoff from CLIJIT's shared consent store. Absence grants
// nothing: legacy connections alone never authorise new borrowed-login readers.
// This is a Go interface, not another command, consent file or publication feed.
type ReaderAccess struct{ Grants map[string]ReaderGrant }
type ReaderGrant struct {
	Admission          *consent.CaptureStamp
	CaptureAllowed     func(*consent.CaptureStamp) bool
	Generation         string
	SavedLogin         bool
	TokenRefresh       bool   // D232: the opt-in Gemini token-refresh scope is also allowed
	TokenGeneration    string // S2: keys refreshed in-memory tokens to the full consent fence
	Keychain           bool
	KeychainConsent    string // preserves unset versus denied for an actionable reader notice
	KeychainPriorGrant bool
	Interactive        bool
	Credential         func(context.Context) ([]byte, string) // in-memory only; never persisted
	Region             string                                 // locally selected region; an empty value uses the reader's safe default
	Profiles           []ReaderProfile
	ConfigSource       *ZaiConfigSource
	Publish            func(func() error) error
	// StillValid checks the consent generation immediately before publication.
	StillValid func() bool
}
type ReaderProfile struct {
	Root        string // locally admitted tool root, never a remotely supplied path
	AccountFile string // optional locally admitted tool-owned account file; provider-specific
}

type readerMetadata struct {
	CredentialKey   string             `json:"credentialKey,omitempty"`
	AccountKey      string             `json:"accountKey,omitempty"`
	OrganizationKey string             `json:"organizationKey,omitempty"`
	VerifiedAt      time.Time          `json:"verifiedAt,omitempty"`
	Plan            string             `json:"plan,omitempty"`
	ScopeKey        string             `json:"scopeKey,omitempty"`
	PlanDetails     *readerPlanDetails `json:"planDetails,omitempty"`
	// FromKeychain: the reading was made with Claude's Keychain login, not the file's (#2706).
	FromKeychain bool `json:"fromKeychain,omitempty"`
}

// Stable metadata is projected explicitly, never a persisted raw vendor payload.
type readerPlanDetails struct {
	MeasuredMinutes int        `json:"measuredMinutes,omitempty"`
	Minutes         int        `json:"minutes"`
	ResetAt         *time.Time `json:"resetAt,omitempty"`
	Unified         bool       `json:"unified"`
}

// readerFailure retains a bounded reader code and the failure time. Older entries
// and readers without a separate failure clock use the attempt time.
type readerFailure struct {
	Code string    `json:"code"`
	At   time.Time `json:"at"`
}

type readerProfileAttempt struct {
	ProfileKey        string    `json:"profileKey"`
	At                time.Time `json:"at"`
	GenerationChanged bool      `json:"generationChanged,omitempty"`
}

type readerEntry struct {
	Admission         *consent.CaptureStamp `json:"admission,omitempty"`
	AttemptedAt       time.Time             `json:"attemptedAt,omitempty"`
	LastFailure       *readerFailure        `json:"lastFailure,omitempty"`
	LoginChanged      bool                  `json:"loginChanged,omitempty"`
	GenerationChanged bool                  `json:"generationChanged,omitempty"`
	// CredentialReadState is set when a missing or expired file needs the Keychain.
	// A saved permission alone is insufficient. busy is an in-flight read.
	CredentialReadState string         `json:"credentialReadState,omitempty"`
	ErrorCode           string         `json:"errorCode,omitempty"`
	ProfileKey          string         `json:"profileKey"`
	Account             *Account       `json:"account,omitempty"`
	Metadata            readerMetadata `json:"metadata,omitempty"`
	Status              string         `json:"status"`
	Notice              string         `json:"notice,omitempty"`
	NextStep            string         `json:"nextStep,omitempty"`
	// ReportedModels (D99): model slugs the tool lists for this account, read with the quota read; slugs only.
	ReportedModels []string `json:"reportedModels,omitempty"`
	// LoginStamp: the tool's sign-in file (size and change time, never its content) when this
	// profile was last read, so a new sign-in can end a failure back-off (G3-103).
	LoginStamp string `json:"loginStamp,omitempty"`
}
type readerState struct {
	// Kept separately so reserving an attempt does not change legacy Sources
	// or introduce a legacy account for an unread profile.
	GenerationDiscards []string               `json:"generationDiscards,omitempty"`
	PendingAttempts    []readerProfileAttempt `json:"pendingAttempts,omitempty"`
	SchemaVersion      int                    `json:"schemaVersion"`
	Provider           string                 `json:"provider"`
	GrantKey           string                 `json:"grantKey"`
	AttemptedAt        time.Time              `json:"attemptedAt"`
	NextAttemptAt      time.Time              `json:"nextAttemptAt"`
	Failures           int                    `json:"failures"`
	// ChangedAt: when a read last found the numbers moved, one of the rhythm's signals.
	ChangedAt time.Time `json:"changedAt,omitempty"`
	// LocalBackoff: the latest read stopped at the credential, before any provider request.
	// A later credential outcome overlays the entry, so this is kept apart from it, and a
	// cache without it keeps its deadline: only recorded proof waives a back-off.
	LocalBackoff bool `json:"localBackoff,omitempty"`
	// KeychainRetries counts temporary Keychain failures in a row (issue #2157). Such a read asked
	// no provider, so it retries on its own short, bounded schedule and leaves Failures alone; past
	// the bound it is an ordinary failure. Any other result, or an unlock, starts it again.
	KeychainRetries int `json:"keychainRetries,omitempty"`
	// EarlyFloorAt: the earliest any re-read may go, recorded with each read: the five-minute floor
	// and any provider Retry-After. An explicit refresh (#3166) and a re-read after a new sign-in or
	// grant (G3-103) wait for this alone. A cache without it keeps its deadline.
	EarlyFloorAt time.Time     `json:"earlyFloorAt,omitempty"`
	NextProfile  int           `json:"nextProfile"`
	Entries      []readerEntry `json:"entries"`
}
type readerContext struct {
	Paths      Paths
	Grant      ReaderGrant
	Profile    ReaderProfile
	ProfileKey string
	Previous   readerEntry
	Now        time.Time
}
type readerOutcome struct {
	Entry      readerEntry
	Invalidate bool
	FailedAt   time.Time
	// Proven: a failed read whose changed login was proven to be the last reading's own account. The
	// kept reading is bound to that login from now on.
	Proven     *readerMetadata
	RetryAfter time.Time
	// Hidden: the account is hidden in the app; Entry only names it (hidden_account.go).
	Hidden bool
}

func readerPath(cache, provider string) string {
	return filepath.Join(cache, "observed", "readers", provider+".json")
}

// readerHash shares the installation's existing identity key. Paths, credential
// generations and principals are stored only as domain-separated keyed hashes.
func readerHash(cache, domain, value string) string {
	if cache == "" || value == "" {
		return ""
	}
	// The installation key never changes once written (identity cleanup keeps it) and
	// writers replace the map atomically, so an existing key is read without the lock.
	// Taking the lock for a read created and removed a file in the observed directory,
	// which woke the app-server's own change watcher into another read (G3-147).
	if m, ok := readSubscriptionMap(cache); ok {
		if key := m.installationKey(); key != nil {
			return keyedReaderHash(key, domain, value)
		}
	}
	unlock, ok := consent.TryCacheLock(filepath.Join(cache, "observed", "subscriptions.lock"))
	if !ok {
		return ""
	}
	defer unlock()
	m := subscriptionMap{SchemaVersion: 1, Refs: map[string]subscriptionItem{}}
	b, status := readBounded(subscriptionsPath(cache), 256<<10)
	if status == "" {
		if json.Unmarshal(b, &m) != nil || m.SchemaVersion != 1 || m.Refs == nil {
			return ""
		}
	} else if status != "missing" {
		return ""
	}
	key, err := hex.DecodeString(m.Key)
	if err != nil || len(key) != 32 {
		if len(m.Refs) != 0 {
			return ""
		}
		key = randomBytes(32)
		if len(key) != 32 {
			return ""
		}
		m.Key = hex.EncodeToString(key)
		out, _ := json.Marshal(m)
		if writeAtomic(subscriptionsPath(cache), append(out, '\n')) != nil {
			return ""
		}
	}
	return keyedReaderHash(key, domain, value)
}

func keyedReaderHash(key []byte, domain, value string) string {
	h := hmac.New(sha256.New, key)
	_, _ = h.Write([]byte("reader:" + domain + "\x00" + value))
	return hex.EncodeToString(h.Sum(nil))
}

func readerAllowed(p Paths, provider string) (ReaderGrant, bool) {
	if _, pending := PolicyPending(provider); pending {
		return ReaderGrant{}, false
	}
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("MODELPLAN_READERS")))
	if p.Cache == "" || p.ReaderAccess == nil || nativeOff() || (mode != "" && mode != "automatic") {
		return ReaderGrant{}, false
	}
	g, ok := p.ReaderAccess.Grants[provider]
	return g, ok && g.SavedLogin && g.Generation != "" && (g.StillValid == nil || g.StillValid())
}

// cloneReaderState copies a state as it is persisted, so it can be written back unchanged.
func cloneReaderState(s *readerState) *readerState {
	b, err := json.Marshal(s)
	if err != nil {
		return nil
	}
	var c readerState
	if json.Unmarshal(b, &c) != nil {
		return nil
	}
	return &c
}

func loadReaderState(cache, provider string) (*readerState, error) {
	b, status := readBounded(readerPath(cache, provider), 256<<10)
	if status == "missing" {
		return &readerState{SchemaVersion: 1, Provider: provider, Entries: []readerEntry{}}, nil
	}
	var s readerState
	if status != "" || json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 || s.Provider != provider || len(s.Entries) > 16 || len(s.GenerationDiscards) > 16 || len(s.PendingAttempts) > 16 || s.NextProfile < 0 || s.Failures < 0 || s.KeychainRetries < 0 {
		return nil, errors.New("reader cache unavailable")
	}
	return &s, nil
}

func saveReaderState(cache string, s *readerState) error {
	path := readerPath(cache, s.Provider)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return errors.New("reader cache unavailable")
	}
	b, err := json.Marshal(s)
	if err != nil || len(b) > 256<<10 {
		return errors.New("reader cache unavailable")
	}
	if writeAtomic(path, append(b, '\n')) != nil {
		return errors.New("reader cache unavailable")
	}
	return nil
}

func managedDue(p Paths, provider string, now time.Time) bool {
	if _, ok := readerAllowed(p, provider); !ok {
		return false
	}
	s, err := loadReaderState(p.Cache, provider)
	if err != nil {
		return false
	}
	g, _ := readerAllowed(p, provider)
	early := s.retryEarly(p, provider, g, now)
	if firstReadPaused(p.Cache, provider) && !s.pauseEnded(p, provider, g) {
		return false
	}
	return (early || !now.Before(s.deadline(p, now)) && readerAttemptDue(p.Cache, provider, now)) && nativeFor(provider).budgetDue(p.Cache, now) && xSubscriptionDue(p.Cache, provider, now)
}

// An answer from another request ends a back-off (#3584) but cannot lift the pause (#3669).
func (s *readerState) pauseEnded(p Paths, provider string, g ReaderGrant) bool {
	p.NetworkAnsweredAt = time.Time{}
	_, early := s.earlyAt(p, provider, g)
	return early || s.signedInSince(p, provider, g)
}

// retryEarly (G3-103): after failed reads the back-off grows to an hour, and a user who signs in
// to the tool again or turns its reading back on would wait that long. Either change allows
// the next read at the provider's five-minute floor. A rate limit, a Keychain outcome or a busy
// reader keeps its back-off. An expired Claude file can be replaced without using the Keychain.
func (s *readerState) retryEarly(p Paths, provider string, g ReaderGrant, now time.Time) bool {
	next, ok := s.earlyAt(p, provider, g)
	return ok && !now.Before(next)
}

// earlyAt is when the read may go ahead of its own failure deadline, false when nothing ended that
// wait. The plan and the locked read both ask it, so they admit the same read.
func (s *readerState) earlyAt(p Paths, provider string, g ReaderGrant) (time.Time, bool) {
	if s.unlockedSince(p) {
		return s.unlockNext(p.Cache, provider)
	}
	next, ok := s.earlyNext(p.Cache, provider)
	return next, ok && (s.earlyEligible(p, provider, g) || s.networkFailureEnded(p))
}

// networkFailureEnded: the newest attempt failed without a network that has since returned (#3219).
// A rate limit keeps its own wait.
func (s *readerState) networkFailureEnded(p Paths) bool {
	ended := false
	for _, e := range s.Entries {
		if e.LastFailure == nil {
			continue
		}
		if e.LastFailure.Code == "http_429" {
			return false
		}
		ended = ended || e.AttemptedAt.Equal(s.AttemptedAt) && p.endsWait(e.LastFailure.At, e.LastFailure.Code, false)
	}
	return ended && s.Failures > 0
}

// keychainTemporary is the CredentialReadState of a temporary Keychain failure.
const keychainTemporary = "temporarily-unavailable"

// keychainRetryLimit and keychainRetryFirst bound the retry of a temporary Keychain failure: after
// 30 seconds, then 1, 2 and 4 minutes. The next one waits like any other failure.
const (
	keychainRetryLimit = 4
	keychainRetryFirst = 30 * time.Second
)

// keychainTemporary reports whether the newest attempt stopped at a temporarily unavailable
// Keychain, before any provider request. The count is the proof: only such an attempt raises it.
// A Settings read that records the same result over an earlier attempt leaves it at zero, and
// that attempt's holds stay.
func (s *readerState) keychainTemporary() bool {
	if s.KeychainRetries == 0 {
		return false
	}
	for _, e := range s.Entries {
		if e.CredentialReadState == keychainTemporary && !e.AttemptedAt.IsZero() && e.AttemptedAt.Equal(s.AttemptedAt) {
			return true
		}
	}
	return false
}

// keychainRecovering: that failure is still inside its bounded retry window.
func (s *readerState) keychainRecovering() bool {
	return s.keychainTemporary() && s.KeychainRetries <= keychainRetryLimit
}

// unlockedSince: the user unlocked the Mac after that failure. The retry is a newer attempt, so
// one unlock gives one early read.
func (s *readerState) unlockedSince(p Paths) bool {
	return p.UnlockedAt.After(s.AttemptedAt) && s.keychainTemporary()
}

// unlockNext is the earliest read after an unlock. The failed read was itself admitted by every
// provider gate and sent nothing, so only its own wait ends; a later reservation still holds.
func (s *readerState) unlockNext(cache, provider string) (time.Time, bool) {
	gate, err := loadReaderAttempt(cache, provider)
	if err != nil {
		return time.Time{}, false
	}
	next := s.AttemptedAt
	if !gate.Equal(s.NextAttemptAt) && gate.After(next) {
		next = gate
	}
	return next.UTC(), true
}

// earlyNext is when an early re-read may go: the recorded floor and Retry-After, and the
// reader-attempt reservation unless that reservation is this reader's own failure deadline.
// Shared gates (Kimi budget, the X subscription) are checked separately by every caller.
func (s *readerState) earlyNext(cache, provider string) (time.Time, bool) {
	if s.EarlyFloorAt.IsZero() {
		return time.Time{}, false
	}
	next := s.EarlyFloorAt
	if floor := s.AttemptedAt.Add(5 * time.Minute); floor.After(next) {
		next = floor
	}
	gate, err := loadReaderAttempt(cache, provider)
	if err != nil {
		return time.Time{}, false
	}
	if !gate.Equal(s.NextAttemptAt) && gate.After(next) {
		next = gate
	}
	return next.UTC(), true
}

// manualRetryAt is when a refresh the user asked for may go (#3166): the five-minute floor, any
// provider Retry-After and a reservation that is not this reader's own deadline. The rhythm and a
// failure back-off do not hold it. A read that stopped at the credential keeps its back-off, so
// that a refresh opens a sign-in or the Keychain no more often than before; Claude's local
// failures kept their early retry.
func (s *readerState) manualRetryAt(cache, provider string) (time.Time, bool) {
	credential := s.KeychainRetries > 0 || s.LocalBackoff
	if credential && !(provider == toolid.Claude && s.localFailure()) {
		return time.Time{}, false
	}
	return s.earlyNext(cache, provider)
}

// localFailure: the newest attempt failed in transport, local data or parsing.
func (s *readerState) localFailure() bool {
	return s.Failures > 0 && slices.ContainsFunc(s.Entries, func(e readerEntry) bool {
		return e.AttemptedAt.Equal(s.AttemptedAt) && e.LastFailure != nil && localReaderFailure(e.LastFailure.Code)
	})
}

// earlyEligible is retryEarly without the five-minute floor, so the desktop scheduler can plan
// the read at the floor instead of at the failure deadline (G3-103, #911).
func (s *readerState) earlyEligible(p Paths, provider string, g ReaderGrant) bool {
	if s.AttemptedAt.IsZero() {
		return false
	}
	expiredFile := false
	for _, e := range s.Entries {
		if e.LastFailure == nil {
			continue
		}
		code := e.LastFailure.Code
		if code == "http_429" || code == "reader_busy" {
			return false
		}
		if strings.HasPrefix(code, "keychain_") {
			if provider != toolid.Claude || !claudeFileExpiredFailure(e) || (code != "keychain_unset" && code != "keychain_denied") {
				return false
			}
			expiredFile = true
		}
	}
	if expiredFile {
		return s.Failures > 0 && s.signInFilesChanged(p, provider, g, claudeFileExpiredFailure)
	}
	return s.Failures > 0 && s.signInChanged(p, provider, g, signInFailure) || s.signedInAfter(p, provider, g)
}

// signedInSince: a new sign-in or grant since the last read, whatever that read failed with. It
// ends the never-read pause (#3001) only: the read still waits for its deadline and Retry-After.
func (s *readerState) signedInSince(p Paths, provider string, g ReaderGrant) bool {
	return s.signInChanged(p, provider, g, func(string) bool { return true })
}

// signInChanged: another grant, or changed sign-in files of a profile whose failure counts.
func (s *readerState) signInChanged(p Paths, provider string, g ReaderGrant, counts func(code string) bool) bool {
	if s.GrantKey != "" && g.Generation != "" && s.GrantKey != readerHash(p.Cache, provider+":grant", g.Generation) {
		return true
	}
	return s.signInFilesChanged(p, provider, g, func(e readerEntry) bool { return counts(e.LastFailure.Code) })
}

func (s *readerState) signInFilesChanged(p Paths, provider string, g ReaderGrant, counts func(readerEntry) bool) bool {
	profiles := g.Profiles
	if len(profiles) == 0 {
		if n := nativeFor(provider); n != nil && n.Profiles != nil {
			profiles = n.Profiles()
		}
	}
	if len(profiles) > 16 {
		return false
	}
	for _, profile := range profiles {
		key := readerHash(p.Cache, provider+":profile", profile.Root+"\x00"+profile.AccountFile)
		for _, e := range s.Entries {
			if key != "" && e.ProfileKey == key && e.LoginStamp != "" && e.LastFailure != nil && counts(e) && loginStamp(provider, profile) != e.LoginStamp {
				return true
			}
		}
	}
	return false
}

// signedInAfter: the tool wrote the files that hold nothing but its sign-in after the newest read, be
// it a good one or any failure (#3219). Claude Code's account file and Cursor's database change with
// every use, so they count only for a failure at the sign-in (signInChanged).
func (s *readerState) signedInAfter(p Paths, provider string, g ReaderGrant) bool {
	n := nativeFor(provider)
	if n == nil || provider == toolid.Cursor {
		return false
	}
	profiles := g.Profiles
	if len(profiles) == 0 && n.Profiles != nil {
		profiles = n.Profiles()
	}
	for _, profile := range profiles[:min(len(profiles), 16)] {
		signIn := func(stamp string) string {
			if profile.AccountFile != "" && n.LoginFiles != nil {
				_, stamp, _ = strings.Cut(stamp, ";")
			}
			return stamp
		}
		key := readerHash(p.Cache, provider+":profile", profile.Root+"\x00"+profile.AccountFile)
		for _, e := range s.Entries {
			if key == "" || e.ProfileKey != key || !e.AttemptedAt.Equal(s.AttemptedAt) {
				continue
			}
			before, after := signIn(e.LoginStamp), signIn(loginStamp(provider, profile))
			if before != "" && after != "" && before != after {
				return true
			}
		}
	}
	return false
}

// signInFailure: failures a new sign-in can fix.
func signInFailure(code string) bool {
	switch code {
	case "expired", "expired_login", "login_expired", "denied", "file_missing", "file_unreadable", "file_linked", "parse_error", "unsupported_login", "unsupported_client", "not_signed_in", "http_401", "http_403":
		return true
	}
	return false
}

// loginStamp describes the profile's sign-in files by size and change time only; it never opens
// them. The files are the profile's account file and the reader's own credential files (#911),
// which are not part of the profile key. One file gives the same stamp as before.
func loginStamp(provider string, profile ReaderProfile) string {
	var files []string
	if profile.AccountFile != "" {
		files = append(files, profile.AccountFile)
	}
	if n := nativeFor(provider); n != nil && n.LoginFiles != nil {
		files = append(files, n.LoginFiles(profile)...)
	}
	stamps := make([]string, 0, len(files))
	for _, file := range files {
		stamp := fileStamp(file)
		if stamp == "" {
			return ""
		}
		stamps = append(stamps, stamp)
	}
	return strings.Join(stamps, ";")
}

func fileStamp(file string) string {
	if file == "" || !filepath.IsAbs(file) {
		return ""
	}
	info, err := os.Lstat(file)
	if os.IsNotExist(err) {
		return "absent"
	}
	if err != nil {
		return ""
	}
	return strconv.FormatInt(info.Size(), 10) + ":" + strconv.FormatInt(info.ModTime().UnixNano(), 10)
}

// refreshManaged reserves one provider-wide read before any tool/credential I/O.
// No caller, account switch or user refresh can bypass the five-minute floor.
func refreshManaged(ctx context.Context, p Paths, provider string, now time.Time) error {
	return refreshManagedAfter(ctx, p, provider, now, false)
}

// refreshManagedAfter: localBackoffSpent is true only for the read following the user's
// Keychain Allow, when the back-off came from failures that never reached the provider.
func refreshManagedAfter(ctx context.Context, p Paths, provider string, now time.Time, localBackoffSpent bool) (result error) {
	if err := nativeAdmissionError(provider); err != nil {
		return err
	}
	if ctx.Err() != nil {
		return errors.New("reader canceled")
	}
	g, allowed := readerAllowed(p, provider)
	admitted := captureFor(p, provider)
	if !allowed {
		return errors.New("saved-login consent required")
	}
	var round *blackbox.Round
	if adapter := readerAdapters[provider]; adapter != nil {
		ctx, round = blackbox.Begin(ctx, p.Cache, provider, blackboxTrigger(ctx))
		round.Route(adapterDiagnosticRoute(adapter, p, false))
		defer func() {
			if !round.Committed() && g.StillValid != nil && !g.StillValid() {
				round.Discard("consent")
			}
			round.Finish()
		}()
	}
	unlock, ok := consent.TryCacheLock(readerPath(p.Cache, provider) + ".lock")
	if !ok {
		round.Skip("busy")
		return fmt.Errorf("another provider read is running: %w", consent.ErrReaderBusy)
	}
	defer unlock()
	s, err := loadReaderState(p.Cache, provider)
	if err != nil {
		return err
	}
	origState := cloneReaderState(s)
	due := !now.Before(s.deadline(p, now)) && readerAttemptDue(p.Cache, provider, now)
	early := !due && !localBackoffSpent && s.retryEarly(p, provider, g, now)
	// #3001: the user can still request a read while automatic reading is paused.
	keepPastReading(p.Cache, provider)
	if !askedByUser(ctx) && !localBackoffSpent && firstReadPaused(p.Cache, provider) && !s.pauseEnded(p, provider, g) {
		due, early = false, false
	}
	if s.unlockedSince(p) {
		s.KeychainRetries = 0
	}
	if !due && !early && IsManualRefresh(ctx) {
		at, ok := s.manualRetryAt(p.Cache, provider)
		early = ok && !at.After(now)
	}
	if !due && !early && !localBackoffSpent {
		round.Skip("not_due")
		round.Cache("unchanged", "")
		return nil
	}
	n := nativeFor(provider)
	if !n.budgetDue(p.Cache, now) || !xSubscriptionDue(p.Cache, provider, now) {
		return nil
	}
	profiles := g.Profiles
	if len(profiles) == 0 {
		profiles = n.Profiles()
	}
	if len(profiles) == 0 || len(profiles) > 16 {
		return errors.New("unsupported profile selection")
	}
	grantKey := readerHash(p.Cache, provider+":grant", g.Generation)
	if grantKey == "" {
		return errors.New("identity key unavailable")
	}
	generationChanged := (s.GrantKey != "" || len(s.Entries) != 0 || len(s.PendingAttempts) != 0) && s.GrantKey != grantKey
	if s.GrantKey != grantKey {
		if generationChanged {
			for _, e := range s.Entries {
				if !contains(s.GenerationDiscards, e.ProfileKey) && len(s.GenerationDiscards) < 16 {
					s.GenerationDiscards = append(s.GenerationDiscards, e.ProfileKey)
				}
			}
		}
		s.Entries = []readerEntry{}
		s.PendingAttempts = nil
		s.GrantKey = grantKey
	}
	index := s.NextProfile % len(profiles)
	profile := profiles[index]
	if !filepath.IsAbs(profile.Root) {
		return errors.New("unsupported profile selection")
	}
	profileKey := readerHash(p.Cache, provider+":profile", profile.Root+"\x00"+profile.AccountFile)
	if profileKey == "" {
		return errors.New("identity key unavailable")
	}
	previous := readerEntry{ProfileKey: profileKey}
	entryIndex := -1
	for i, e := range s.Entries {
		if e.ProfileKey == profileKey {
			previous = e
			entryIndex = i
			break
		}
	}
	failureDeadline := s.NextAttemptAt
	s.AttemptedAt, s.NextAttemptAt = now.UTC(), now.Add(5*time.Minute).UTC()
	reserved := s.NextAttemptAt
	reserve := reserveReaderAttempt
	if early {
		// The read ends the failure back-off early, so its reservation replaces the failure
		// deadline; otherwise a recovered reader would wait for the old deadline (#911).
		reserve = func(cache, provider string, next time.Time) error {
			return replaceReaderAttempt(cache, provider, failureDeadline, next)
		}
	}
	lease := leaseReading(p.Cache, provider, now)
	if !due {
		lease.overrode()
	}
	if err := reserve(p.Cache, provider, s.NextAttemptAt); err != nil {
		return err
	}
	lease.hold()
	// Every exit below settles the reservation here, under the provider lock; readingEnd.keeps decides.
	valid := func() bool { return g.StillValid == nil || g.StillValid() }
	var end readingEnd
	defer func() {
		end.consentChanged = errors.Is(result, consent.ErrChanged) || !valid()
		if !lease.settle(end) || origState == nil {
			return
		}
		// Restore the prior state. A sent read keeps its attempt stamp for display.
		// readerState.deadline uses the lease's release marker to void that wait.
		if disk, err := loadReaderState(p.Cache, provider); err == nil && disk.AttemptedAt.Equal(now.UTC()) {
			if !end.unsent {
				origState.AttemptedAt, origState.NextAttemptAt = disk.AttemptedAt, disk.NextAttemptAt
			}
			_ = saveReaderState(p.Cache, origState)
		}
	}()
	budgetPath := n.BudgetPath
	if provider == "cursor" || provider == "grok" {
		budgetPath = xSubscriptionPath
	}
	if err := lease.reserveBudget(budgetPath); err != nil {
		return err
	}
	s.NextProfile = (index + 1) % len(profiles)
	s.clearPending(profileKey)
	if len(s.PendingAttempts) == 16 {
		s.PendingAttempts = s.PendingAttempts[1:]
	}
	s.PendingAttempts = append(s.PendingAttempts, readerProfileAttempt{ProfileKey: profileKey, At: now.UTC(), GenerationChanged: generationChanged})
	if !IdentityOff() {
		// Allocation belongs to an authorized collection, never a cache read.
		g.publishSubscription(p.Cache, readerProfileBasis(provider), profileKey, now)
	}
	if err := saveReaderState(p.Cache, s); err != nil {
		return err
	}
	if !valid() {
		end.unsent = true
		return errors.New("reader consent changed")
	}
	call, cancel := context.WithTimeout(ctx, nativeTimeout)
	defer cancel()
	// Every credentialed dispatch of this read rechecks the live grant (review 11-24 #3).
	var stopped, dispatched atomic.Bool
	call = readers.WithLiveAdmission(call, func() bool {
		if valid() {
			dispatched.Store(true)
			return true
		}
		stopped.Store(true)
		return false
	})
	login := loginStamp(provider, profile)
	out := n.Managed(call, nativeClient, readerContext{Paths: p, Grant: g, Profile: profile, ProfileKey: profileKey, Previous: previous, Now: now})
	// The optional model request can outlast the login checked by the usage reader.
	if out.Entry.Status == "ok" && (provider == toolid.Kimi || provider == toolid.Grok) &&
		valid() && loginStamp(provider, profile) != login {
		out = readerOutcome{Entry: readerEntry{Status: "unavailable", Notice: "Sign-in changed during the read"}, Invalidate: true}
	}
	e := out.Entry
	end.unsent = stopped.Load() && !dispatched.Load()
	end.serverWait = e.ErrorCode == "http_429" || !out.RetryAfter.IsZero()
	// A withdrawal also cancels the read in flight; that is no provider failure either.
	stop := stopped.Load() || errors.Is(ctx.Err(), context.Canceled)
	end.failed = e.Status != "ok" && e.ErrorCode != "consent_required" && !stop
	if !valid() {
		if out.RetryAfter.After(s.NextAttemptAt) {
			// The provider's own wait outlives the discarded reading.
			if n.BudgetPath != nil {
				if err := lease.budget.finish(out.RetryAfter); err != nil {
					return err
				}
			}
			if err := reserveReaderAttempt(p.Cache, provider, out.RetryAfter); err != nil {
				return err
			}
		}
		return errors.New("reader consent changed")
	}
	if round != nil {
		var windows int
		if e.Account != nil {
			windows = len(e.Account.Windows)
		}
		code := ""
		if e.Status != "ok" {
			code = e.ErrorCode
			if code == "" {
				code = readerAttemptCode(e)
			}
			code = ReaderErrorCode(code)
		}
		round.Result(code, e.Status == "ok" && windows == 0, windows)
	}
	sameClaudeSubscription := provider == "claude" && e.Metadata.sameClaudeSubscription(previous.Metadata)
	sameGrokSubscription := provider == "grok" && e.Account != nil && previous.Account != nil &&
		e.Account.Subscription != nil && previous.Account.Subscription != nil &&
		e.Account.Subscription.Status == "verified" && previous.Account.Subscription.Status == "verified" &&
		e.Account.Subscription.Ref != "" && e.Account.Subscription.Ref == previous.Account.Subscription.Ref
	if !out.Hidden && (sameClaudeSubscription || sameGrokSubscription) && e.Account != nil && previous.Account != nil && e.Status == "ok" && !out.Invalidate &&
		!generationChanged && captureAllowed(p, provider, previous.Admission) {
		old := displayReading{plan: previous.Account.Plan, windows: previous.Account.Windows, lastGoodAt: previous.Account.ObservedAt}
		attempt := displayAttempt{plan: e.Metadata.Plan, ok: true, windows: e.Account.Windows, observedAt: e.Account.ObservedAt}
		reading := decideDisplay(old, attempt, now, displayBoundary{})
		e.Account.Windows = reading.windows
		if !reading.lastGoodAt.IsZero() {
			e.Account.ObservedAt = reading.lastGoodAt
		}
	}
	if e.Status == "ok" && e.Account != nil {
		e.Admission = admitted
	}
	if e.Status == "ok" {
		e.ErrorCode = ""
	} else if e.ErrorCode != "" {
		e.ErrorCode = ReaderErrorCode(e.ErrorCode)
	}
	e.ProfileKey = profileKey
	e.AttemptedAt = now.UTC()
	e.LoginStamp = login
	e.LoginChanged, e.GenerationChanged = out.Invalidate, generationChanged || contains(s.GenerationDiscards, profileKey)
	if e.Status != "ok" {
		e.LastFailure = &readerFailure{Code: readerAttemptCode(e), At: laterRefreshTime(now, out.FailedAt)}
	} else {
		e.LastFailure = nil
		e.LoginChanged, e.GenerationChanged = false, false
		kept := s.GenerationDiscards[:0]
		for _, key := range s.GenerationDiscards {
			if key != profileKey {
				kept = append(kept, key)
			}
		}
		s.GenerationDiscards = kept
	}
	s.clearPending(profileKey)
	s.LocalBackoff = e.Status != "ok" && (credentialStageFailure(e) || provider == toolid.Claude && claudeFileExpiredFailure(e) && !dispatched.Load())
	if e.Status != "ok" {
		if !out.Invalidate && e.Account == nil && e.ErrorCode != "not_signed_in" {
			e.Account, e.Metadata, e.Admission = previous.Account, previous.Metadata, previous.Admission
			if out.Proven != nil && e.Account != nil {
				e.Metadata = *out.Proven
			}
		}
		if e.CredentialReadState == keychainTemporary {
			s.KeychainRetries = min(s.KeychainRetries+1, keychainRetryLimit+1)
		} else {
			s.KeychainRetries = 0
		}
		retrying := s.KeychainRetries > 0 && s.KeychainRetries <= keychainRetryLimit
		if !retrying {
			s.Failures++
		}
		wait := 10 * time.Minute
		for i := 1; i < s.Failures && wait < time.Hour; i++ {
			wait *= 2
		}
		if wait > time.Hour {
			wait = time.Hour
		}
		if retrying {
			wait = keychainRetryFirst << (s.KeychainRetries - 1)
		}
		s.NextAttemptAt = now.Add(wait).UTC()
	} else {
		s.Failures, s.KeychainRetries = 0, 0
		if !sameReaderValues(previous.Account, e.Account) {
			s.ChangedAt = now.UTC()
		}
		// The stored deadline, the reservation and a shared budget hold the floor alone; the
		// rhythm is worked out when asked (deadline).
		s.NextAttemptAt = now.Add(readerFloor).UTC()
	}
	if out.RetryAfter.After(s.NextAttemptAt) {
		s.NextAttemptAt = out.RetryAfter.UTC()
	}
	s.EarlyFloorAt = now.Add(readerFloor).UTC()
	if out.RetryAfter.After(s.EarlyFloorAt) {
		s.EarlyFloorAt = out.RetryAfter.UTC()
	}
	if entryIndex < 0 {
		s.Entries = append(s.Entries, e)
	} else {
		s.Entries[entryIndex] = e
	}
	budgetNext := s.NextAttemptAt
	if e.Status != "ok" {
		// The failure back-off stays in this state, where a new sign-in or grant can end it. A
		// shared budget (Kimi) keeps only the floor and any Retry-After (#911).
		budgetNext = now.Add(5 * time.Minute).UTC()
		if out.RetryAfter.After(budgetNext) {
			budgetNext = out.RetryAfter.UTC()
		}
	}
	if n.BudgetPath != nil {
		if err := lease.budget.finish(budgetNext); err != nil {
			return err
		}
	}
	settleAttempt := reserveReaderAttempt
	if s.KeychainRetries > 0 {
		// Nothing was asked of the provider, so this read's own five-minute reservation is not
		// spent; one that anything else made still holds.
		settleAttempt = func(cache, provider string, next time.Time) error {
			return replaceReaderAttempt(cache, provider, reserved, next)
		}
	}
	if err := settleAttempt(p.Cache, provider, s.NextAttemptAt); err != nil {
		return err
	}
	lease.hold()
	if !valid() {
		return errors.New("reader consent changed")
	}
	publish := func() error {
		// D943: before the state that says the login or grant changed, so no later read finds the old references.
		// A read that succeeds says nothing of a change, so the account it names is compared with the one before.
		otherAccount := e.Status == "ok" && previous.Metadata.AccountKey != "" && previous.Metadata.AccountKey != e.Metadata.AccountKey
		if generationChanged || e.GenerationChanged || e.LoginChanged || otherAccount {
			locator := ""
			if !generationChanged && !e.GenerationChanged {
				locator = readerProfileLocator(p.Cache, provider, profileKey)
			}
			if err := forgetReadBeforeAccounts(p.Cache, rows.CanonicalTool(provider), locator); err != nil {
				return err
			}
		}
		if err := saveReaderState(p.Cache, s); err != nil {
			return err
		}
		round.Commit()
		if !stop { // #3001: under the publication's fence, as the state is
			noteFirstRead(p.Cache, provider, firstReadCode(e.Status, readerAttemptCode(e)))
		}
		return nil
	}
	if g.Publish != nil {
		err = g.Publish(publish)
	} else {
		err = publish()
	}
	end.published = err == nil
	if err == nil && round != nil {
		managedBlackboxCache(round, previous, e, now)
		round.Card(managedProjectedCard(p, provider, now))
	}
	return err
}

// managedBlackboxCache describes the committed entry, including amount-only facts.
func managedBlackboxCache(round *blackbox.Round, previous, published readerEntry, now time.Time) {
	if published.Account != nil {
		windows := visibleQuotaWindows(published.Account.Windows, published.Account.ObservedAt, now)
		if len(windows) > 0 {
			if !managedReadingRetained(published) {
				round.Cache("replaced", "fresh_read")
			} else {
				round.Cache("kept_last_good", "failure_kept")
			}
			return
		}
	}
	if published.LoginChanged || published.GenerationChanged {
		round.Cache("dropped", "key_changed")
	} else if previous.Account != nil && len(previous.Account.Windows) > 0 {
		round.Cache("cleared", "reset")
	} else {
		round.Cache("none", "no_previous")
	}
}

// managedProjectedCard uses the same consent-checked saved-login projection as
// the reader report. Local statusline readings belong to their own scope.
func managedProjectedCard(p Paths, provider string, now time.Time) (string, int) {
	var r Report
	applyManaged(&r, p, provider, now)
	for _, a := range r.Accounts {
		if len(a.Windows) == 0 {
			continue
		}
		if a.retained || now.Sub(a.ObservedAt) > staleAfter {
			return "stale", len(a.Windows)
		}
		return "fresh", len(a.Windows)
	}
	if len(r.Accounts) > 0 {
		return "no_usage_windows", 0
	}
	return "unreadable", 0
}

// readerAttemptCode is a bounded input code, not the rows classifier. Preserve
// actionable reader states whose meaning is more specific than ErrorCode (e.g.
// expired); never persist a notice, provider message or unknown status as a code.
func readerAttemptCode(e readerEntry) string {
	if e.CredentialReadState != "" {
		// Namespace credential-store failures so a retained account's failure
		// cannot be confused with reader consent or generic unavailability.
		switch e.CredentialReadState {
		case "unset", "consent-required":
			return "keychain_unset"
		case "denied":
			return "keychain_denied"
		case "canceled":
			return "keychain_canceled"
		case "not-found":
			return "keychain_not_found"
		case "unavailable":
			return "keychain_unavailable"
		case keychainTemporary:
			return "keychain_temporarily_unavailable"
		case "keychain-confirmation-needed":
			return "keychain_confirmation_needed"
		case "busy":
			return "reader_busy"
		}
	}
	switch e.Status {
	case "expired", "expired_login", "login_expired", "busy", "consent_required", "denied", "off", "privacy_blocked":
		return e.Status
	}
	if e.ErrorCode != "" {
		return ReaderErrorCode(e.ErrorCode)
	}
	return statusErrorCode(e.Status)
}

func readerProfileBasis(provider string) string { return "reader-profile:" + provider }

// AppendManagedRows appends cache-only managed-reader facts to the rows input.
// ReaderAccess must be the captured admission passed to ReadPermitted by the
// caller. This function never rereads consent, stats credentials, collects,
// allocates identity references or migrates a pre-rows cache.
func AppendManagedRows(in *rows.Input, p Paths) {
	if in == nil || p.Cache == "" || p.ReaderAccess == nil {
		return
	}
	if p.ClaudeKeychainPending {
		const keychainUnset = "unset" // keychain channel; maps to keychain_unset
		in.KeychainBlocks = append(in.KeychainBlocks, rows.KeychainBlock{ToolID: "claude", Status: keychainUnset, Blocked: true})
	}
	providers := make([]string, 0, len(p.ReaderAccess.Grants))
	for provider, g := range p.ReaderAccess.Grants {
		if _, pending := PolicyPending(provider); pending {
			in.Sources = append(in.Sources, rows.SourceState{ToolID: provider, Source: "native:" + provider, Status: "unavailable", ErrorCode: "policy_pending"})
			continue
		}
		if n := nativeFor(provider); n != nil && n.Managed != nil && g.SavedLogin && g.Generation != "" {
			providers = append(providers, provider)
		}
	}
	sort.Strings(providers)
	for _, provider := range providers {
		g := p.ReaderAccess.Grants[provider]
		s, err := loadReaderState(p.Cache, provider)
		if err != nil {
			in.Sources = append(in.Sources, rows.SourceState{ToolID: provider, Source: "native:" + provider, Status: "unavailable", ErrorCode: "other"})
			s = &readerState{}
		}
		s.Entries = visibleReaderEntries(p, provider, s)
		// The row's cooldown gates the refresh the user asks for, which the rhythm does not hold.
		held, ok := s.manualRetryAt(p.Cache, provider)
		if !ok {
			held = s.storedDeadline(p.Cache)
		}
		nextAttempt, budgetKnown := managedReaderNext(p.Cache, provider, held)
		grantKey := lookupReaderHash(p.Cache, provider+":grant", g.Generation)
		generationChanged := (s.GrantKey != "" || len(s.Entries) != 0 || len(s.PendingAttempts) != 0) && (grantKey == "" || s.GrantKey != grantKey)
		for index, profile := range g.Profiles {
			if index >= 16 {
				break
			}
			key := lookupReaderHash(p.Cache, provider+":profile", profile.Root+"\x00"+profile.AccountFile)
			// This key is correlation only. It is never an exported identity or a
			// substitute locator; before the first collection there is no key.
			joinKey := key
			if joinKey == "" {
				joinKey = "unread:" + strconv.Itoa(index)
			}
			f := rows.ProfileState{ToolID: provider, ProfileKey: joinKey, LatestAttempt: rows.AttemptResultNever, GenerationChanged: generationChanged || contains(s.GenerationDiscards, key),
				NextAttemptAt: readerTime(nextAttempt), CoolingDown: !budgetKnown || in.Now.Before(nextAttempt)}
			if !in.IdentityOff {
				f.AccountLocator = readerString(readerProfileLocator(p.Cache, provider, key))
			}
			var entry *readerEntry
			if key != "" && !generationChanged {
				for i := range s.Entries {
					if s.Entries[i].ProfileKey == key {
						entry = &s.Entries[i]
						break
					}
				}
			}
			if entry != nil {
				e := *entry
				f.AttemptedAt = readerTime(e.AttemptedAt)
				f.LoginChanged = e.LoginChanged
				f.GenerationChanged = f.GenerationChanged || e.GenerationChanged
				if e.Status == "ok" {
					f.LatestAttempt = rows.AttemptResultSucceeded
				} else if e.Status == "busy" {
					f.Busy = true
				} else if e.Status != "" {
					f.LatestAttempt = rows.AttemptResultFailed
					// An older cache knows this profile failed, but not when.
					// Never borrow the provider-wide timestamp for that profile.
					f.LastFailure = &rows.FailureInput{Code: readerAttemptCode(e)}
					if e.LastFailure != nil {
						f.LastFailure.At = readerTime(e.LastFailure.At)
					}
				}
				if provider == "claude" && e.CredentialReadState != "" {
					state := readerCredentialReadState(e.CredentialReadState)
					if state != "" {
						in.KeychainBlocks = append(in.KeychainBlocks, rows.KeychainBlock{ToolID: provider, Status: state, Blocked: state != "busy"})
						f.Busy = state == "busy"
					}
				}
				in.Sources = append(in.Sources, rows.SourceState{ToolID: provider, Source: "native:" + provider, Status: e.Status, ErrorCode: e.ErrorCode})
				if a := e.Account; a != nil && !f.LoginChanged && !f.GenerationChanged && captureAllowed(p, provider, e.Admission) {
					f.ObservedAt = readerTime(a.ObservedAt)
					if !a.ObservedAt.IsZero() && !a.ObservedAt.After(in.Now) {
						f.FreshUntil = readerTime(a.ObservedAt.Add(staleAfter))
						f.WithinFreshness = in.Now.Before(*f.FreshUntil)
					}
					a.readScope = e.Admission.ScopeID()
					in.Accounts = append(in.Accounts, managedRowsAccount(provider, joinKey, a, p.Cache, in.Now, in.IdentityOff))
				}
			}
			for _, pending := range s.PendingAttempts {
				if key != "" && pending.ProfileKey == key && !generationChanged {
					f.AttemptedAt = readerTime(pending.At)
					f.LatestAttempt = rows.AttemptResultNever
					f.Busy = in.Now.Before(pending.At.Add(nativeTimeout))
					f.GenerationChanged = f.GenerationChanged || pending.GenerationChanged
				}
			}
			in.Profiles = append(in.Profiles, f)
		}
	}
}

// Include reservations that survive Forget, key/login route changes and shared
// Cursor/Grok reads. This observes exactly the persisted gates without changing
// them; an unreadable gate cannot advertise an available refresh time.
func managedReaderNext(cache, provider string, next time.Time) (time.Time, bool) {
	return readerGatesNext(cache, provider, next, true)
}

// readerGatesNext without the reader-attempt file gives only the shared five-minute gates, which
// an early retry after a new sign-in or grant must still wait for (G3-103).
func readerGatesNext(cache, provider string, next time.Time, attempt bool) (time.Time, bool) {
	var paths []string
	if attempt {
		paths = append(paths, readerAttemptPath(cache, provider))
	}
	switch provider {
	case "kimi":
		paths = append(paths, kimiBudgetPath(cache))
	case "cursor", "grok":
		paths = append(paths, xSubscriptionPath(cache))
	}
	for _, path := range paths {
		b, status := readBounded(path, 4096)
		if status == "missing" {
			continue
		}
		var gate readerAttempt
		if status != "" || json.Unmarshal(b, &gate) != nil || gate.SchemaVersion != 1 {
			return time.Time{}, false
		}
		if at := antigravityClamp(cache, provider, gate.NextAttemptAt); at.After(next) {
			next = at
		}
	}
	return next, true
}

func (s *readerState) clearPending(profileKey string) {
	kept := s.PendingAttempts[:0]
	for _, attempt := range s.PendingAttempts {
		if attempt.ProfileKey != profileKey {
			kept = append(kept, attempt)
		}
	}
	s.PendingAttempts = kept
}

func readerCredentialReadState(state string) string {
	switch state {
	case "unset", "denied", "canceled", "not-found", "unavailable", "keychain-confirmation-needed", "consent-required", "busy":
		return state
	}
	return ""
}

func readerTime(at time.Time) *time.Time {
	if at.IsZero() {
		return nil
	}
	at = at.UTC()
	return &at
}

func readerString(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func managedRowsAccount(provider, key string, a *Account, cache string, now time.Time, identityOff bool) rows.AccountInput {
	// Evaluate only the freshly decoded cache copy, never the legacy Report or
	// a persisted file. This reuses the quota window arithmetic/reset handling.
	if provider == "claude" || provider == "gemini" {
		// Older cache entries cannot establish plan-wide scope.
		a.Windows = slices.DeleteFunc(slices.Clone(a.Windows), func(w Window) bool { return !w.ScopeKnown })
	}
	expired := expiredQuotaWindows(a.Windows, a.ObservedAt, now, a.Pool, true)
	a.Windows = visibleQuotaWindows(a.Windows, a.ObservedAt, now)
	Evaluate(a, now)
	out := rows.AccountInput{ToolID: provider, ProfileKey: key, Source: a.Source, Route: rows.RouteSavedLoginAPI, PlanID: a.Plan, Beta: true, ExpiredQuotaReading: expired}
	if !identityOff {
		out.SubscriptionRef = readerString(existingReaderSubscription(cache, provider, a.Subscription))
	}
	out.ResetCards = a.ResetCards
	if provider == toolid.Claude {
		out.ResetCards = accountResetFacts(rows.ResetCardClaudeAccount, a.Cards, a.ObservedAt, now)
	}
	if c := a.Credits; c != nil {
		out.Credits = &rows.CreditsInput{Balance: c.Balance, Unit: c.Unit, Currency: c.Currency, Peak: c.Peak, PeakSince: c.PeakSince, ObservedAt: readerTime(c.ObservedAt), KeepUntil: retentionCeiling(c.ObservedAt)}
	}
	for _, w := range a.Windows {
		if provider == "claude" && !displayWindowCurrent(w, a.ObservedAt, now) {
			continue
		}
		v := rows.WindowInput{Source: rows.WindowSourceSavedLogin, ReadScope: a.readScope, Kind: w.Kind, Limit: w.Limit, ModelIDs: w.ModelIDs, ScopeName: w.ScopeName, OtherModel: w.OtherModel, Pool: windowPool(a.Pool, w), ResetMode: w.ResetMode, OneTime: w.OneTime(), ExpiresAt: w.ExpiresAt, RemainingPercent: w.RemainingForDisplay(), MCPRemaining: w.MCPRemaining, ResetsAt: w.ResetsAt, ObservedAt: readerTime(w.ObservedAt), Forecast: w.RunOutForecast(),
			KeepUntil: retentionCeiling(quotaWindowObservedAt(w, a.ObservedAt))} // Q1: same ceiling visibleQuotaWindows applied above
		v.UsedCredits = w.UsedCredits
		if w.WindowMinutes > 0 && !w.DurationUnreported {
			seconds := int64(w.WindowMinutes) * 60
			v.DurationSeconds = &seconds
		}
		out.Windows = append(out.Windows, v)
	}
	return out
}

func sameReaderValues(a, b *Account) bool {
	if a == nil || b == nil {
		return false
	}
	x, y := *a, *b
	x.ObservedAt, y.ObservedAt = time.Time{}, time.Time{}
	x.Windows, y.Windows = append([]Window(nil), a.Windows...), append([]Window(nil), b.Windows...)
	for i := range x.Windows {
		x.Windows[i].ObservedAt = time.Time{}
	}
	for i := range y.Windows {
		y.Windows[i].ObservedAt = time.Time{}
	}
	x.Subscription, y.Subscription = nil, nil
	if a.Credits != nil {
		c := *a.Credits
		c.ObservedAt = time.Time{}
		c.AgeMinutes = nil
		x.Credits = &c
	}
	if b.Credits != nil {
		c := *b.Credits
		c.ObservedAt = time.Time{}
		c.AgeMinutes = nil
		y.Credits = &c
	}
	xb, _ := json.Marshal(x)
	yb, _ := json.Marshal(y)
	return string(xb) == string(yb)
}

// managedReadingRetained covers failed attempts and successful responses that
// contain no new facts. AttemptedAt advances without renewing the account.
func managedReadingRetained(e readerEntry) bool {
	if e.Status == "ok" {
		return e.Account != nil && e.AttemptedAt.After(e.Account.ObservedAt)
	}
	return e.Status != "busy"
}

// Match the current profiles before choosing the newest reading for a subscription.
// Check a changed file under live consent. Cache-only callers have no profile
// admission, and a missing store alone is not evidence of a replacement login.
func visibleReaderEntries(p Paths, provider string, state *readerState) []readerEntry {
	entries := state.Entries
	if provider == toolid.Gemini {
		if project := configuredGeminiProject(); project != "" {
			scope := lookupReaderHash(p.Cache, "gemini:project", project)
			entries = slices.DeleteFunc(entries, func(e readerEntry) bool {
				return e.Account != nil && (scope == "" || e.Metadata.ScopeKey != scope)
			})
		}
	}
	if p.ReaderAccess == nil || len(entries) == 0 {
		return entries
	}
	g, ok := p.ReaderAccessGrant(provider)
	if !ok || !g.SavedLogin {
		return nil
	}
	profiles := g.Profiles
	if len(profiles) == 0 && slices.ContainsFunc(entries, func(e readerEntry) bool { return e.Account != nil }) {
		if n := nativeFor(provider); n != nil && n.Profiles != nil && (g.StillValid == nil || g.StillValid()) {
			profiles = n.Profiles()
		}
	}
	active := make(map[string]ReaderProfile)
	for _, profile := range profiles[:min(len(profiles), 16)] {
		key := lookupReaderHash(p.Cache, provider+":profile", profile.Root+"\x00"+profile.AccountFile)
		if key != "" {
			active[key] = profile
		}
	}
	visible := entries[:0]
	for _, e := range entries {
		profile, ok := active[e.ProfileKey]
		if !ok {
			// A legacy cache without a grant or profile binding can still report
			// the provider's status, but cannot attribute its figures to a login.
			if len(active) == 0 && state.GrantKey == "" && e.LoginStamp == "" && e.Metadata.CredentialKey == "" {
				visible = append(visible, readerEntry{Status: e.Status, ErrorCode: e.ErrorCode})
				continue
			}
			// A provider-level failure can predate profile selection.
			if len(g.Profiles) == 0 && e.Account == nil {
				visible = append(visible, e)
			}
			continue
		}
		if e.Account != nil && e.LoginStamp != "" {
			if g.StillValid != nil && !g.StillValid() {
				return nil
			}
			if p.ProjectionHidden != nil {
				id := existingReaderSubscription(p.Cache, provider, e.Account.Subscription)
				if id == "" {
					id = provider + "#" + string(rows.RouteSavedLoginAPI)
				}
				if p.ProjectionHidden(id) {
					visible = append(visible, e)
					continue
				}
			}
			current := loginStamp(provider, profile)
			// Claude's config can change independently of the Keychain login.
			// Compare the file component alone for a Keychain-backed reading.
			previous := e.LoginStamp
			if e.Metadata.FromKeychain && profile.AccountFile != "" {
				_, previous, _ = strings.Cut(previous, ";")
				_, current, _ = strings.Cut(current, ";")
			}
			// A size:mtime pair means at least one of the profile's files exists.
			if current != previous && strings.Contains(current, ":") &&
				!sameSavedLogin(p.Cache, provider, profile, g, e) {
				e = readerEntry{ProfileKey: e.ProfileKey, LoginChanged: true, Status: "unavailable", Notice: "Sign-in changed; refresh required"}
			}
		}
		visible = append(visible, e)
	}
	return visible
}

// A tool can rewrite the same login or update unrelated database fields. On a
// changed stamp, compare only the existing keyed bindings, without a request,
// a Keychain prompt or an identity-store write.
func sameSavedLogin(cache, provider string, profile ReaderProfile, grant ReaderGrant, e readerEntry) bool {
	meta := e.Metadata
	if meta.CredentialKey == "" || grant.StillValid != nil && !grant.StillValid() {
		return false
	}
	match := func(domain, token string) bool {
		return token != "" && lookupReaderHash(cache, domain, token) == meta.CredentialKey
	}
	switch provider {
	case toolid.Claude:
		b, status := readBounded(claudeLoginFiles(profile)[0], 64<<10)
		defer clear(b)
		var login claudeCredential
		if status != "" || json.Unmarshal(b, &login) != nil || login.OAuth == nil {
			return false
		}
		// The expired file that led to Keychain fallback never supplied the
		// reading's token. A new usable login must still prove its binding.
		if meta.FromKeychain && login.OAuth.wellFormed() && login.OAuth.ExpiresAt <= e.Account.ObservedAt.UnixMilli() {
			return true
		}
		return match("claude:credential", login.OAuth.AccessToken)
	case toolid.Cursor:
		ctx := readers.WithLiveAdmission(context.Background(), grant.StillValid)
		session, err := readCursorSessionAt(ctx, cursorLoginFiles(profile)[0], e.Account.ObservedAt)
		return err == nil && match("cursor:credential", session.token) &&
			lookupReaderHash(cache, "cursor:account", session.user) == meta.AccountKey
	case toolid.Gemini, toolid.Kimi:
		b, status := readBounded(nativeFor(provider).LoginFiles(profile)[0], 64<<10)
		defer clear(b)
		var login struct {
			Access string `json:"access_token"`
		}
		if status != "" || json.Unmarshal(b, &login) != nil {
			return false
		}
		if provider == toolid.Kimi {
			return match("kimi-login:credential", login.Access)
		}
		return match("gemini:credential", login.Access)
	case toolid.Grok:
		scope, ok := grokAuthScope(profile.Root)
		if !ok {
			return false
		}
		b, status := readBounded(profile.AccountFile, 256<<10)
		defer clear(b)
		var store map[string]grokAuth
		if status != "" || json.Unmarshal(b, &store) != nil || len(store) > 64 {
			return false
		}
		auth := store[scope]
		return match("grok:credential", auth.Key) &&
			lookupReaderHash(cache, "grok:account", auth.identity()) == meta.AccountKey
	}
	return false
}

// applyManaged projects the sanitized cache without writing freshness or
// launching a refresh (including --json).
func applyManaged(r *Report, p Paths, provider string, now time.Time) {
	if _, pending := PolicyPending(provider); pending {
		r.Sources = append(r.Sources, policyPendingSource(provider))
		return
	}
	if p.Cache == "" {
		return
	}
	s, err := loadReaderState(p.Cache, provider)
	if err != nil {
		r.Sources = append(r.Sources, SourceStatus{Beta: true, Source: "native:" + provider, Status: "unavailable", Reason: "reader cache unavailable"})
		return
	}
	if len(s.Entries) == 0 {
		return
	}
	entries := visibleReaderEntries(p, provider, s)
	newest := map[string]time.Time{}
	for _, e := range entries {
		if e.Account == nil || !captureAllowed(p, provider, e.Admission) {
			continue
		}
		key := e.ProfileKey
		if e.Account.Subscription != nil && e.Account.Subscription.Ref != "" {
			key = e.Account.Subscription.Ref
		}
		if e.Account.ObservedAt.After(newest[key]) {
			newest[key] = e.Account.ObservedAt
		}
	}
	// Claude's status-line reading, held before a login reading takes its place below.
	var line *Account
	if provider == toolid.Claude {
		for _, a := range r.Accounts {
			if a.Source == toolid.ClaudeCodeSource && a.Via == "" {
				line = &a
			}
		}
	}
	seen := map[string]bool{}
	for _, e := range entries {
		st := SourceStatus{Beta: true, Source: "native:" + provider, Status: e.Status, Reason: e.Notice}
		if e.Status != "ok" && e.ErrorCode != "" {
			st.ErrorCode = ReaderErrorCode(e.ErrorCode)
		}
		if e.NextStep != "" {
			st.Reason = e.NextStep
		}
		if st.ErrorCode != "" {
			st.Reason = st.ErrorCode
		}
		if e.Account != nil && captureAllowed(p, provider, e.Admission) {
			a := *e.Account
			a.Beta = true
			a.readScope = e.Admission.ScopeID()
			// macrevb-1356-5: after a failed read the account shows its last good reading, marked retained (stale).
			a.retained = managedReadingRetained(e)
			a.ReportedModels = append([]string(nil), e.ReportedModels...)
			a.Windows = append([]Window(nil), a.Windows...)
			// Old cached records do not say whether a window was scoped. Preserve
			// its value on the legacy report path, but never label it plan-wide.
			if provider == "claude" || provider == "gemini" {
				for i := range a.Windows {
					if provider == toolid.Claude {
						// Restore the in-memory feed after reading the saved-login cache.
						a.Windows[i].savedLogin = true
					}
					if !a.Windows[i].ScopeKnown {
						a.Windows[i].ModelIDs = []string{"unknown"}
					}
				}
			}
			a.expiredQuotaReading = expiredQuotaWindows(a.Windows, a.ObservedAt, now, a.Pool, true)
			a.Windows = visibleQuotaWindows(a.Windows, a.ObservedAt, now)
			key := e.ProfileKey
			if a.Subscription != nil && a.Subscription.Ref != "" {
				key = a.Subscription.Ref
			}
			if !seen[key] && !a.ObservedAt.Before(newest[key]) {
				seen[key] = true
				if provider == "claude" {
					a.Cards = liveCards(a.Cards, now)
					if stand, ok := claudeStandIn(a, e, line, now); ok {
						a = stand
					}
					kept := r.Accounts[:0]
					for _, old := range r.Accounts {
						if old.Source != "claude-code" || old.Via == "native" || old.standsFor != "" {
							kept = append(kept, old)
						}
					}
					r.Accounts = kept
				}
				r.Accounts = append(r.Accounts, a)
			}
		}
		r.Sources = append(r.Sources, st)
	}
}

// ForgetReader is called only by explicit disconnect/Forget orchestration. The
// consent layer cancels in-flight work first. Tool credentials are never touched.
func ForgetReader(cache, provider string) error {
	if !consent.ValidTool(provider) {
		return errors.New("invalid reader ID")
	}
	unlock, ok := consent.TryCacheLock(readerPath(cache, provider) + ".lock")
	if !ok {
		return errors.New("another provider read is running")
	}
	defer unlock()
	return forgetReaderLocked(cache, provider)
}

// Caller holds the provider lock.
func forgetReaderLocked(cache, provider string) error {
	s, err := loadReaderState(cache, provider)
	if err != nil {
		return err
	}
	// Also migrate a reservation written by an older reader before purging it.
	if err := reserveReaderAttempt(cache, provider, s.storedDeadline(cache)); err != nil {
		return err
	}
	if err := os.Remove(readerPath(cache, provider)); err != nil && !os.IsNotExist(err) {
		return errors.New("reader cache unavailable")
	}
	return nil
}
