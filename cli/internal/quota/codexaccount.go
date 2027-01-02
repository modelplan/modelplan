package quota

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// resetCardIdentity holds a keyed representation; raw provider IDs are never cached.
type resetCardIdentity struct {
	ID        string     `json:"id"`
	ExpiresAt *time.Time `json:"expiresAt"`
}
type accountResetCredits struct {
	Count            int                 `json:"count"`
	Expiries         []*time.Time        `json:"expiries,omitempty"`
	Items            []resetCardIdentity `json:"items,omitempty"`
	IdentityComplete bool                `json:"identityComplete,omitempty"`
	IdentityObserved bool                `json:"identityObserved,omitempty"`
	Truncated        bool                `json:"truncated,omitempty"`
	countPresent     bool
}

// A malformed cache must not turn an absent count into a known zero.
func (c *accountResetCredits) UnmarshalJSON(data []byte) error {
	type fields accountResetCredits
	var raw struct {
		*fields
		Count json.RawMessage `json:"count"`
	}
	raw.fields = (*fields)(c)
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	var count int
	if len(raw.Count) != 0 && string(raw.Count) != "null" && json.Unmarshal(raw.Count, &count) == nil && count >= 0 && count < 10000 {
		c.Count, c.countPresent = count, true
	}
	return nil
}

// The Codex account reading comes from Codex itself: `codex app-server` answers
// account/rateLimits/read with the account's windows, its reset credits and its usage-credit
// balance, using the login Codex already holds. This client never sees a credential, starts no
// thread or turn, and never calls account/rateLimitResetCredit/consume. The reading is cached in
// <cache>/observed/codex-account.json without account or credit ids; Read merges it with the
// session-log windows (newest observation per window wins).

const (
	// AccountEvery: how often a refresh may ask Codex; failures wait longer.
	AccountEvery      = 5 * time.Minute
	accountRetryAfter = 30 * time.Minute
	// accountKeep: older readings are ignored; the session logs carry on alone.
	accountKeep    = QuotaWindowKeep
	accountTimeout = 15 * time.Second
	// accountFirstTimeout: a first read pays for a cold start of Codex. It stays inside the
	// app-server's 30-second job and under the lock's 2*accountTimeout staleness.
	accountFirstTimeout = 25 * time.Second
)

// firstReadRetries (G3-36): until Codex has answered once, one failed read must not leave the
// user without a reading for accountRetryAfter. The failure says little on a fresh install
// (cold start, a read lost to a consent change), so the first failures retry soon. They are
// bounded: a Codex that is not signed in reaches the ordinary half-hour wait after these.
var firstReadRetries = []time.Duration{20 * time.Second, time.Minute, 5 * time.Minute}

type accountSnap struct {
	// Only from consecutive reads under this snapshot's own account and grant.
	ResetReadings   []ResetReading        `json:"resetReadings,omitempty"`
	loginCurrent    func() bool           // In-memory publication fence for a saved sign-in.
	bindingConflict bool                  // The attempted read ruled out the previous subscription.
	Admission       *consent.CaptureStamp `json:"admission,omitempty"`
	SchemaVersion   int                   `json:"schemaVersion"`
	ObservedAt      time.Time             `json:"observedAt"`
	Status          string                `json:"status"` // ok | error
	Error           string                `json:"error,omitempty"`
	Plan            string                `json:"plan,omitempty"`
	Windows         []Window              `json:"windows,omitempty"`
	// ScopedWindows means these windows were reconciled only within one grant.
	ScopedWindows bool `json:"scopedWindows,omitempty"`
	// LoginChangedAt fences unbound session-log windows as well as the snapshot.
	LoginGeneration string `json:"loginGeneration,omitempty"`
	// LoginFileSeen: LoginGeneration is the verified revision of a present sign-in file. False when
	// the file was absent, could not be inspected, or the snapshot is older than this field.
	LoginFileSeen        bool       `json:"loginFileSeen,omitempty"`
	LoginChangedAt       *time.Time `json:"loginChangedAt,omitempty"`
	AwaitingLoginWindows bool       `json:"awaitingLoginWindows,omitempty"`
	// Credits: available reset credits; Expiries has one entry per credit whose details were
	// returned (nil time = never expires). Count may exceed len(Expiries).
	Credits *accountResetCredits `json:"credits,omitempty"`
	// Usage: the account's usage credits (not reset credits), nil when it has none. UsageRead:
	// the answer carried the field at all (older Codex versions leave it out).
	Usage     *Credits `json:"usageCredits,omitempty"`
	UsageRead bool     `json:"usageRead,omitempty"`
	// Usage provenance travels with the wallet independently of the latest quota attempt.
	UsageRoute           string                `json:"usageRoute,omitempty"`
	UsageLoginGeneration string                `json:"usageLoginGeneration,omitempty"`
	UsageSubscriptionRef string                `json:"usageSubscriptionRef,omitempty"`
	UsageAdmission       *consent.CaptureStamp `json:"usageAdmission,omitempty"`
	// SubscriptionRef: the account's reference (identity.go); the identity itself is not kept.
	SubscriptionRef string `json:"subscriptionRef,omitempty"`
	// SessionBindingSince is the first observation of this uninterrupted subscription.
	// An explicit zero ends the evidence. An absent field is a legacy snapshot.
	SessionBindingSince *time.Time `json:"sessionBindingSince,omitempty"`
	// HoldPeriod distinguishes verifications even when their timestamps coincide.
	HoldPeriod string `json:"holdPeriod,omitempty"`
	// A failed attempt can outlive the windows in Good. Keep only the original
	// verification and its grant, separately from the quota display.
	FailedReadBinding *codexSessionEvidence `json:"failedReadBinding,omitempty"`
	// ReportedModels (D98): the model ids Codex itself lists for the signed-in account (app-server
	// model/list), ids only, read with the same refresh and never more often. Empty when Codex did not
	// answer or is too old to list models; then the published plan list and the developer match decide.
	ReportedModels []string `json:"reportedModels,omitempty"`
	// FirstFailures: failed reads in a row since the cache began, with no reading before them.
	FirstFailures int `json:"firstFailures,omitempty"`
	// ErrorCode: the fixed ReaderErrorCode vocabulary word for a failed read (never provider text).
	ErrorCode string `json:"errorCode,omitempty"`
	// Good keeps the admitted windows whose own resets have not passed.
	// The top-level snapshot keeps the latest attempt's status and time.
	Good *accountSnap `json:"good,omitempty"`
	// Failures: the last accountFailureRing failed reads, oldest first, kept across later good
	// reads so a cause is not lost once a read succeeds again. Fixed codes and times only.
	Failures []accountFailure `json:"failures,omitempty"`
	// CLI: which Codex CLI this read ran, for `doctor readers` (codexbin.go): a home-relative or
	// system path and a version, never the home folder itself.
	CLI *codexCLI `json:"cli,omitempty"`
	// Route: which way this reading came, "oauth" (Codex's saved sign-in, codex_oauth.go) or
	// "app-server" (Codex's own runtime). A word only, for doctor and the owner's proof.
	Route string `json:"route,omitempty"`
	// ModelsAt: when ReportedModels was read; ModelsTriedAt: the last attempt (codexModelsEvery).
	ModelsAt      *time.Time `json:"modelsAt,omitempty"`
	ModelsTriedAt *time.Time `json:"modelsTriedAt,omitempty"`
	// Withheld: the account is hidden in the app; this snapshot only names it (hidden_account.go).
	Withheld bool `json:"withheld,omitempty"`
}

const (
	// codexModelsEvery: on the saved-sign-in route the model list is asked of the runtime at most
	// this often (it starts `codex app-server`; the list changes with a plan or a release).
	codexModelsEvery = 6 * time.Hour
	// codexModelsKeep: a list read this long ago is still offered while new attempts fail.
	codexModelsKeep = 7 * 24 * time.Hour
)

// codexSessionEvidence is the verification that survived a failed attempt.
// Its observation time and grant belong to the original successful read.
type codexSessionEvidence struct {
	Ref        string `json:"subscriptionRef"`
	Generation string `json:"loginGeneration"`
	// FileSeen is accountSnap.LoginFileSeen of that read.
	FileSeen   bool                  `json:"loginFileSeen,omitempty"`
	Observed   time.Time             `json:"observedAt"`
	Since      time.Time             `json:"since"`
	HoldPeriod string                `json:"holdPeriod,omitempty"`
	Admission  *consent.CaptureStamp `json:"admission,omitempty"`
}

// codexCaptureAllowed (macrev2-1493-6): a Codex account capture is shown only while the grant
// that produced it stands. A saved-sign-in capture is stamped with its own scope and also needs the
// runtime scope it extends; a revoke of either withdraws it. Others need the runtime scope.
// PRIV-10: provenance alone is not enough for a saved-sign-in capture. The saved-sign-in scope must
// also be admitted now, in the current mode: MODELPLAN_READERS=passive (or any mode that refuses a
// credential scope) changes no persisted grant, so the watermarks above would still pass. A snapshot
// that came through the saved sign-in (its stamp or its route) is withheld until it is admitted again.
func codexCaptureAllowed(admission consent.Admission, snap *accountSnap) bool {
	if snap == nil {
		return true
	}
	stamp := snap.Admission
	if snap.Route == "oauth" || stamp != nil && stamp.Scope == consent.ScopeCodexAccountUsageSavedLogin {
		if allowed, _, _, _ := admission.ScopeGrant(consent.ScopeCodexAccountUsageSavedLogin); !allowed {
			return false
		}
	}
	return codexStampAllowed(admission.State(), stamp)
}

func codexStampAllowed(state consent.State, stamp *consent.CaptureStamp) bool {
	if stamp != nil && stamp.Scope == consent.ScopeCodexAccountUsageSavedLogin {
		runtime := *stamp
		runtime.Scope = consent.ScopeCodexRuntimeUsage
		return state.CaptureAllowed(stamp, consent.ScopeCodexAccountUsageSavedLogin) && state.CaptureAllowed(&runtime, consent.ScopeCodexRuntimeUsage)
	}
	return state.CaptureAllowed(stamp, consent.ScopeCodexRuntimeUsage)
}

// forgetCodexSavedLoginReading (macrev2-1493-6) erases what the saved-sign-in scope produced: the
// snapshot when it is a saved-sign-in reading, or the retained saved-sign-in reading inside a later
// failed one. Runtime readings stay. The caller holds the reader lock.
func forgetCodexSavedLoginReading(cache string) error {
	s := readAccountSnapshot(cache)
	if s == nil {
		return nil
	}
	if codexSavedLoginSnap(s) {
		if err := os.Remove(accountPath(cache)); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	changed := discardAmbiguousCodexWindows(s)
	if b := s.FailedReadBinding; b != nil && b.Admission != nil && b.Admission.Scope == consent.ScopeCodexAccountUsageSavedLogin {
		s.FailedReadBinding = nil
		changed = true
	}
	if s.UsageAdmission != nil && s.UsageAdmission.Scope == consent.ScopeCodexAccountUsageSavedLogin ||
		s.UsageRoute == "oauth" || s.UsageAdmission == nil && codexSavedLoginSnap(s.Good) {
		s.Usage, s.UsageRead = nil, false
		s.UsageRoute, s.UsageLoginGeneration, s.UsageSubscriptionRef, s.UsageAdmission = "", "", "", nil
		changed = true
	}
	if codexSavedLoginSnap(s.Good) {
		s.Good = nil
		changed = true
	} else {
		changed = discardAmbiguousCodexWindows(s.Good) || changed
	}
	if changed {
		return save(cache, s)
	}
	return nil
}

// Older snapshots stamped all retained windows with the destination route.
// Only the windows observed in the snapshot's own read prove that route.
// Keep pre-saved-login snapshots with no route, which could not mix scopes.
func discardAmbiguousCodexWindows(s *accountSnap) bool {
	if s == nil || s.ScopedWindows || s.Route == "" {
		return false
	}
	before := len(s.Windows)
	s.Windows = slices.DeleteFunc(s.Windows, func(w Window) bool {
		return w.ObservedAt.IsZero() || !w.ObservedAt.Equal(s.ObservedAt)
	})
	return len(s.Windows) != before
}

// codexSavedLoginSnap: the reading came by the saved sign-in, under its scope.
func codexSavedLoginSnap(x *accountSnap) bool {
	return x != nil && (x.Route == "oauth" || x.Admission != nil && x.Admission.Scope == consent.ScopeCodexAccountUsageSavedLogin)
}

// codexModelsSource: the snapshot that holds the last model list, the failed snapshot itself
// (codexCarryModels) or, for one written before that, its retained reading.
func codexModelsSource(previous *accountSnap) *accountSnap {
	if previous == nil {
		return nil
	}
	if previous.ModelsAt == nil && previous.ModelsTriedAt == nil && previous.Good != nil {
		return previous.Good
	}
	return previous
}

// codexCarryModels copies the last model list and its times onto a failed snapshot. A failed
// snapshot is never shown as a reading, so the list only waits there for the next good read.
func codexCarryModels(s, previous *accountSnap) {
	if last := codexModelsSource(previous); last != nil {
		s.ReportedModels, s.ModelsAt, s.ModelsTriedAt = last.ReportedModels, last.ModelsAt, last.ModelsTriedAt
		if s.ModelsAt == nil && last.Route == "app-server" && len(last.ReportedModels) > 0 {
			at := last.ObservedAt
			s.ModelsAt = &at
		}
	}
}

// codexModelsForOAuth fills the model list of a saved-sign-in reading: the last list while it is
// younger than codexModelsKeep, and a runtime model/list when the last attempt is older than
// codexModelsEvery. The runtime starts only through the same launch gate as the fallback, and its
// failure never fails the quota reading.
func codexModelsForOAuth(ctx context.Context, s, previous *accountSnap, resolve func(context.Context) string, now time.Time) {
	last := codexModelsSource(previous)
	if last != nil && last.ModelsAt != nil && now.Sub(*last.ModelsAt) < codexModelsKeep {
		s.ReportedModels, s.ModelsAt = last.ReportedModels, last.ModelsAt
	}
	if last != nil && last.ModelsAt == nil && last.Route == "app-server" && len(last.ReportedModels) > 0 && now.Sub(last.ObservedAt) < codexModelsKeep {
		at := last.ObservedAt // an app-server reading from before ModelsAt existed
		s.ReportedModels, s.ModelsAt = last.ReportedModels, &at
	}
	tried := (*time.Time)(nil)
	if last != nil {
		tried = last.ModelsTriedAt
	}
	if tried != nil && now.Sub(*tried) < codexModelsEvery && !tried.After(now) {
		s.ModelsTriedAt = tried
		return
	}
	at := now.UTC()
	s.ModelsTriedAt = &at
	codex := resolve(ctx)
	if codex == "" || codexLaunchRefused(ctx) != nil {
		return
	}
	mctx, cancel := context.WithTimeout(ctx, accountTimeout)
	defer cancel()
	if models := askCodexModelsOnly(mctx, codex); len(models) > 0 {
		s.ReportedModels, s.ModelsAt = models, &at
	}
}

// accountFailureRing is how many recent failures the snapshot keeps.
const accountFailureRing = 10

// accountFailure is one failed read: its fixed cause code, when it happened, and how long the
// failing streak had lasted by then (0 for the first failure of a streak). No text or data.
type accountFailure struct {
	Code          string    `json:"code"`
	At            time.Time `json:"at"`
	StreakSeconds int64     `json:"streakSeconds"`
}

// nextFailures carries the previous ring forward and, for a failed read, appends this failure.
func nextFailures(previous *accountSnap, s *accountSnap, now time.Time) []accountFailure {
	var ring []accountFailure
	streakStart := now
	if previous != nil {
		ring = append(ring, previous.Failures...)
		if previous.Status != "ok" && len(previous.Failures) > 0 {
			last := previous.Failures[len(previous.Failures)-1]
			streakStart = last.At.Add(-time.Duration(last.StreakSeconds) * time.Second)
		}
	}
	if s.Status != "ok" {
		secs := int64(now.Sub(streakStart) / time.Second)
		if secs < 0 {
			secs = 0
		}
		ring = append(ring, accountFailure{Code: s.failureCode(), At: now.UTC(), StreakSeconds: secs})
	}
	if len(ring) > accountFailureRing {
		ring = ring[len(ring)-accountFailureRing:]
	}
	return ring
}

// codexGood is the snapshot that owns the last published windows.
func codexGood(previous *accountSnap) *accountSnap {
	if previous != nil && previous.Status != "ok" {
		return previous.Good
	}
	return previous
}

const codexLoginAbsent = "absent"

// CodexLoginGeneration identifies the revision of Codex's local login state
// using metadata alone. It works with identity disabled and never opens auth.json.
func CodexLoginGeneration(home string) string {
	generation, _ := codexLoginFile(home)
	return generation
}

// codexLoginFile is CodexLoginGeneration and whether it is the verified revision of a present file.
func codexLoginFile(home string) (generation string, seen bool) {
	path := filepath.Join(home, "auth.json")
	if revision := readerFileRevision(path); revision != "" {
		return readerGenerationID(path + ":" + revision), true
	}
	if _, err := os.Lstat(path); os.IsNotExist(err) {
		return codexLoginAbsent, false
	}
	return readerGenerationID(path + ":" + fileStamp(path)), false
}

// codexSignedInAgain: Codex's sign-in file is there and changed since the newest recorded read.
func codexSignedInAgain(cache, home string) bool {
	s := loadAccount(cache)
	if s == nil || s.LoginGeneration == "" {
		return false
	}
	generation := CodexLoginGeneration(home)
	return generation != codexLoginAbsent && generation != s.LoginGeneration
}

func (s *accountSnap) loginChanged(generation string) bool {
	if s == nil {
		return false
	}
	previousGeneration := s.LoginGeneration
	if previousGeneration == "" && s.Good != nil {
		previousGeneration = s.Good.LoginGeneration
	}
	if previousGeneration == generation {
		return false
	}
	// Old snapshots have no stamp. A current auth file cannot be bound to their
	// windows, while runtime snapshots with no auth file retain their old behavior.
	return previousGeneration != "" || generation != codexLoginAbsent || codexSavedLoginSnap(codexGood(s))
}

func reconcileCodexWindows(previous, attempt *accountSnap, now time.Time, oldAllowed bool) {
	good := codexGood(previous)
	prior := displayReading{}
	if good != nil {
		prior = displayReading{plan: good.Plan, windows: good.Windows, lastGoodAt: good.ObservedAt}
	}
	switched := previous.loginChanged(attempt.LoginGeneration)
	if previous != nil {
		attempt.LoginChangedAt = previous.LoginChangedAt
		attempt.AwaitingLoginWindows = previous.AwaitingLoginWindows
	}
	freshWindows := attempt.Status == "ok" && slices.ContainsFunc(attempt.Windows, func(w Window) bool {
		return displayWindowCurrent(w, attempt.ObservedAt, now)
	})
	if switched {
		at := attempt.ObservedAt
		attempt.LoginChangedAt, attempt.AwaitingLoginWindows = &at, true
	} else if attempt.LoginGeneration == codexLoginAbsent {
		// A runtime with no auth file can still return a verified subscription.
		// Without either binding, keep its conservative partial-read behavior.
		bothBound := good != nil && good.SubscriptionRef != "" && attempt.SubscriptionRef != ""
		sameAccount := bothBound && good.SubscriptionRef == attempt.SubscriptionRef
		switched = !sameAccount && (bothBound || freshWindows)
	}
	if freshWindows {
		attempt.AwaitingLoginWindows = false
	}
	// A successful or incomplete response can carry an earlier window only
	// under the grant that already produced it.
	scopeChanged := good != nil && codexSavedLoginSnap(good) != codexSavedLoginSnap(attempt)
	attempt.ScopedWindows = true
	reading := decideDisplay(prior, displayAttempt{
		plan: attempt.Plan, ok: attempt.Status == "ok", code: attempt.ErrorCode, observedAt: attempt.ObservedAt, windows: attempt.Windows,
	}, now, displayBoundary{
		accountChanged: switched || scopeChanged || !oldAllowed,
		signedOut:      attempt.ErrorCode == "not_signed_in",
	})
	if attempt.Status == "ok" && len(attempt.Windows) > 0 {
		if len(reading.windows) == 0 {
			// A shaped answer can describe cycles that have already ended.
			// Preserve the successful attempt separately from display availability.
			return
		}
		if reading.lastGoodAt.Equal(attempt.ObservedAt) {
			attempt.Windows = reading.windows
			if !switched && !scopeChanged && oldAllowed {
				attempt.ResetReadings = resetReadings(good, attempt)
			}
			return
		}
	}
	if attempt.Status == "ok" {
		attempt.Status, attempt.ErrorCode, attempt.Error = "error", "other", "no usage windows"
	}
	attempt.Windows = nil
	if len(reading.windows) > 0 && good != nil {
		kept := *good
		kept.Windows, kept.Good, kept.Failures = reading.windows, nil, nil
		attempt.Good = &kept
	}
}

// failureCode is the public reason word of a failed snapshot.
func (s *accountSnap) failureCode() string {
	switch {
	case s.Status == toolcli.RuntimeMissing || s.ErrorCode == "runtime_missing":
		return "runtime_missing"
	case s.ErrorCode == "" && s.Error == "codex not found": // snapshots written before the code existed
		return "not_found"
	case s.ErrorCode != "":
		return ReaderErrorCode(s.ErrorCode)
	}
	return "other"
}

// awaitingFirstRead: no read has answered yet, so the first-read limits apply. An older
// failure record without the count keeps the ordinary wait.
func awaitingFirstRead(s *accountSnap) bool {
	return s == nil || s.Status != "ok" && s.FirstFailures > 0 && s.FirstFailures <= len(firstReadRetries)
}

func (s *accountSnap) retryOnAccountInterval() bool {
	if s == nil || s.Status == "ok" {
		return false
	}
	code := s.failureCode()
	return code == "rpc_error" || code == "timeout"
}

// accountFailureWait is how long the recorded failure holds the next read back.
func accountFailureWait(s *accountSnap) time.Duration {
	if s != nil && s.Status != "ok" && s.FirstFailures > 0 && s.FirstFailures <= len(firstReadRetries) {
		return firstReadRetries[s.FirstFailures-1]
	}
	if s.retryOnAccountInterval() {
		return AccountEvery
	}
	if s != nil && s.Status != "ok" && transientFailure(s.failureCode()) {
		n := min(max(failureStreak(s), 1), len(transientRetries))
		return transientRetries[n-1]
	}
	return accountRetryAfter
}

// RPC errors and timeouts follow the normal account interval (#4489).
// Other transient failures retry less often until they reach the ordinary wait.
var transientRetries = []time.Duration{5 * time.Minute, 10 * time.Minute, 20 * time.Minute, accountRetryAfter}

// RetrySpread is the most the scheduler adds to a retry's wait, to spread the requests.
func RetrySpread(wait time.Duration) time.Duration { return min(wait/20, 30*time.Second) }

// transientFailure: the cause clears without the user (an outage, a lost pipe, a timeout). A
// sign-in problem, a missing or outdated CLI keep the ordinary wait.
func transientFailure(code string) bool {
	switch code {
	case "rpc_error", "http_5xx", "http_429", "closed", "timeout", "network":
		return true
	}
	return false
}

// failureStreak counts the failed reads in a row that end with the newest one, from the ring.
func failureStreak(s *accountSnap) int {
	if s == nil || len(s.Failures) == 0 {
		return 0
	}
	last := s.Failures[len(s.Failures)-1]
	start := last.At.Add(-time.Duration(last.StreakSeconds) * time.Second)
	n := 0
	for i := len(s.Failures) - 1; i >= 0 && !s.Failures[i].At.Before(start); i-- {
		n++
	}
	return n
}

// manualRefreshKey marks an explicit CLI or app refresh.
type manualRefreshKey struct{}

// WithManualRefresh marks ctx as a refresh the user asked for.
func WithManualRefresh(ctx context.Context) context.Context {
	// Such a read may also start a launch script an automatic read leaves alone (#2985).
	return context.WithValue(toolcli.WithUserAsked(ctx), manualRefreshKey{}, true)
}

// deferralNoteKey marks the doctor's explicit refresh (P2-06): it records a deferral cause but is not a
// manual refresh, so the reader budgets stay exactly as they are.
type deferralNoteKey struct{}

func withDeferralNote(ctx context.Context) context.Context {
	return context.WithValue(ctx, deferralNoteKey{}, true)
}

func deferralNoted(ctx context.Context) bool {
	v, _ := ctx.Value(deferralNoteKey{}).(bool)
	return v
}

// IsManualRefresh reports a refresh marked by WithManualRefresh.
func IsManualRefresh(ctx context.Context) bool {
	v, _ := ctx.Value(manualRefreshKey{}).(bool)
	return v
}

// codexRefreshDeadlines applies the shared rule and the upstream hold to Codex.
func codexRefreshDeadlines(p Paths) (readDeadlines, error) {
	next, err := codexRefreshNext(p.Cache)
	if err != nil {
		return readDeadlines{}, err
	}
	budget, err := readReaderAttempt(p.Cache, "codex")
	if err != nil {
		return readDeadlines{}, err
	}
	var last time.Time
	var code string
	state, _ := consent.Current()
	snapshot := loadCurrentAccount(p.Cache, state)
	if snapshot != nil {
		last = snapshot.ObservedAt
		if snapshot.Status != "ok" {
			code = snapshot.failureCode()
		}
	}
	return p.explicitReadAgain(next, last, code, snapshot.loginChanged(CodexLoginGeneration(CodexHome())), budget), nil
}

// codexRPCErrorCode names the class of a JSON-RPC error from Codex's app-server with a fixed
// reader code. The message is read here in memory only; it is never returned, logged or stored.
// MATCH of CodexBar a26ca57b5, Sources/CodexBar/Providers/Codex/CodexConsumerProjection.swift:130-156
// (looksCodexCLILoginRequired, looksExpired, looksInternalTransport). The HTTP status is read only
// before the quoted body, so a number inside the body never names the class.
func codexRPCErrorCode(message string) string {
	lower := strings.ToLower(message)
	head := lower
	if i := strings.Index(head, "body="); i >= 0 {
		head = head[:i]
	}
	status := 0
	if m := codexHTTPStatus.FindStringSubmatch(head); m != nil {
		fmt.Sscan(m[1], &status)
	}
	switch {
	case strings.Contains(lower, "codex account authentication required"),
		// openai/codex rust-v0.171.0-alpha.13 account_processor.rs: an account that does not use
		// the ChatGPT backend (an API key) gets this wording; CodexBar does not list it.
		strings.Contains(lower, "chatgpt authentication required to read rate limits"),
		strings.Contains(lower, "account authentication required to read rate limits"),
		strings.Contains(lower, "requiresopenaiauth"):
		return "not_signed_in"
	case strings.Contains(lower, "token_expired"),
		strings.Contains(lower, "authentication token is expired"),
		strings.Contains(lower, "oauth token has expired"),
		strings.Contains(lower, "please try signing in again"),
		strings.Contains(lower, "please sign in again"),
		strings.Contains(lower, "401") && strings.Contains(lower, "unauthorized"),
		status == 401:
		return "login_expired"
	case strings.Contains(head, "decode error"), strings.Contains(head, "unknown variant"):
		// Codex could not decode the usage answer and no reading was recovered from its body:
		// this Codex CLI is older than the plan or field it was sent.
		return "schema_changed"
	case status == 429:
		return "http_429"
	case status >= 500 && status <= 599:
		return "http_5xx"
	}
	return "rpc_error"
}

// codexHTTPStatus: "... failed: 500", "request failed: 502", "status 503".
var codexHTTPStatus = regexp.MustCompile(`(?:failed:?|status:?)\s+(\d{3})\b`)

// CodexFailureWait is the scheduler's wait after a failed read: the budget the failure left.
// A failure that recorded nothing keeps the ordinary wait.
func CodexFailureWait(cache string) time.Duration {
	state, _ := consent.Current()
	return accountFailureWait(loadCurrentAccount(cache, state))
}

// loadCurrentAccount is the snapshot only while it belongs to the present consent store. A
// snapshot from a store that has since been rebuilt (settings and consent moved aside, then a new
// grant) is no earlier read of this grant (G3-36): its age, its failure count and the reader
// schedule beside it must not hold the new first read back. A revoke and re-grant inside the same
// store keeps the snapshot and its schedule: the shared read budget survives revocation.
func loadCurrentAccount(cache string, state consent.State) *accountSnap {
	s := loadAccount(cache)
	if s == nil {
		return nil
	}
	epoch := ""
	if s.Admission != nil {
		epoch = s.Admission.StoreEpoch
	}
	if epoch != state.StoreEpoch {
		return nil
	}
	return s
}

func accountPath(cache string) string { return filepath.Join(cache, "observed", "codex-account.json") }

func loadAccount(cache string) *accountSnap {
	s := readAccountSnapshot(cache)
	if s != nil {
		discardAmbiguousCodexWindows(s)
		discardAmbiguousCodexWindows(s.Good)
	}
	return s
}

func readAccountSnapshot(cache string) *accountSnap {
	if cache == "" {
		return nil
	}
	b, err := os.ReadFile(accountPath(cache))
	if err != nil || len(b) > 256<<10 {
		return nil
	}
	var s accountSnap
	if json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return nil
	}
	// Before usedCredits, the Codex cache stored uncapped credits under usedUsd.
	for _, snap := range []*accountSnap{&s, s.Good} {
		if snap == nil {
			continue
		}
		for i := range snap.Windows {
			w := &snap.Windows[i]
			if w.Kind == "monthly" && w.Limit == "credits" && w.UsedPercent == nil && w.LimitUSD == nil && w.UsedCredits == nil {
				// With no recorded reset the amount may be last month's: it waits for a new read.
				if w.ResetsAt == nil {
					w.UsedUSD = nil
				}
				w.UsedCredits, w.UsedUSD = finite(w.UsedUSD, 0, 1e9), nil
			}
		}
	}
	return &s
}

// CodexRuntimeAvailable reports only whether an admitted runtime snapshot was
// successful and still fresh. At the exact freshness deadline it permits the
// conservative local fallback even though Evaluate marks stale strictly after it.
// It exposes no provider values or identity.
func CodexRuntimeAvailable(cache string, admission consent.Admission, now time.Time) bool {
	if off() || !admission.Allows("codex", consent.Runtime) {
		return false
	}
	s := loadAccount(cache)
	if s == nil || s.Status != "ok" || s.ObservedAt.After(now) || now.Sub(s.ObservedAt) >= staleAfter ||
		!codexCaptureAllowed(admission, s) || s.loginChanged(CodexLoginGeneration(CodexHome())) {
		return false
	}
	for _, window := range s.Windows {
		if window.ObservedAt.IsZero() || window.ObservedAt.After(now) || now.Sub(window.ObservedAt) >= staleAfter || !window.hasCodexUsage() {
			continue
		}
		if window.ResetsAt == nil || now.Before(*window.ResetsAt) {
			return true
		}
	}
	return false
}

func (w Window) hasCodexUsage() bool {
	return finite(w.UsedPercent, 0, 1000) != nil || finite(w.UsedCredits, 0, 1e9) != nil
}

// runtimeWindowCurrent: a runtime window carries a usable value whose cycle has not ended.
func runtimeWindowCurrent(windows []Window, now time.Time) bool {
	for _, window := range windows {
		if window.ObservedAt.IsZero() || window.ObservedAt.After(now) || !window.hasCodexUsage() {
			continue
		}
		if window.ResetsAt == nil || now.Before(*window.ResetsAt) {
			return true
		}
	}
	return false
}

// A newer account stamp can come from a different window. Session logs
// stand in only when they cover every live runtime window with a newer value.
func logsCoverRuntimeWindows(logs Account, windows []Window, now time.Time) bool {
	for _, runtime := range windows {
		if runtime.ObservedAt.IsZero() || runtime.ObservedAt.After(now) || !displayWindowCurrent(runtime, time.Time{}, now) {
			continue
		}
		covered := false
		for _, local := range logs.Windows {
			if local.Kind == runtime.Kind && codexLimit(local.Limit, "") == codexLimit(runtime.Limit, "") &&
				(local.WindowMinutes == 0 || runtime.WindowMinutes == 0 || local.WindowMinutes == runtime.WindowMinutes) &&
				displayWindowCurrent(local, logs.ObservedAt, now) && !local.ObservedAt.Before(runtime.ObservedAt) && !local.ObservedAt.After(now) {
				covered = true
				break
			}
		}
		if !covered {
			return false
		}
	}
	return true
}

// AccountDue: the cached reading is old enough to ask Codex again.
func AccountDue(cache string, now time.Time) bool {
	if off() || cache == "" {
		return false
	}
	d, err := codexRefreshDeadlines(Paths{Cache: cache})
	return err == nil && !now.Before(d.auto)
}

// CodexAccountOff: MODELPLAN_CODEX_ACCOUNT=off keeps the CLI to the session logs.
func CodexAccountOff() bool { return off() }

// off: MODELPLAN_CODEX_ACCOUNT=off keeps the CLI to the session logs.
func off() bool {
	v := strings.ToLower(os.Getenv("MODELPLAN_CODEX_ACCOUNT"))
	return v == "off" || v == "0" || v == "false"
}

// CodexBin finds the codex executable (codexbin.go, owner decision D487): $MODELPLAN_CODEX or
// $CODEX_CLI_PATH; else the CLI the ChatGPT or Codex desktop app carries; else the newest of every
// codex on PATH and in the usual install places (hooks run with a short PATH). Empty when there is none.
func CodexBin(home string) string {
	p, _ := codexChoice(context.Background(), codexMemoLoad(""), home)
	return p
}

// AccountRefresh is the outcome of an explicit refresh. It covers Codex only: no other source
// has one, each keeps its own schedule.
type AccountRefresh struct {
	Source string     `json:"source"`
	Status string     `json:"status"`           // refreshed | too_soon | failed | not_allowed
	NextAt *time.Time `json:"nextAt,omitempty"` // too_soon: when asking again is allowed
	Reason string     `json:"reason,omitempty"` // failed, or why too_soon follows a failure
}

// RefreshAccountNow runs RefreshCodexAccount and says what came of it: that call returns nil
// both when it is too soon to ask and when it caches a failure.
func RefreshAccountNow(ctx context.Context, cache, codex string, now time.Time) *AccountRefresh {
	return refreshAccountNow(ctx, cache, func(context.Context) string { return codex }, now)
}

// RefreshAccountNowDiscover is RefreshAccountNow with the Codex CLI found only once the read is
// admitted and due (review macrevb-1316-3): a refresh that is off, too soon or not permitted starts
// no program, not even `codex --version`.
func RefreshAccountNowDiscover(ctx context.Context, cache, home string, now time.Time) *AccountRefresh {
	return refreshAccountNow(ctx, cache, codexDiscover(cache, home), now)
}

// RefreshCodexAccountDiscover is RefreshCodexAccount with the same late discovery.
func RefreshCodexAccountDiscover(ctx context.Context, cache, home string, now time.Time) error {
	return refreshCodexAccount(ctx, ProductionWatchPaths(cache), codexDiscover(cache, home), now)
}

func codexDiscover(cache, home string) func(context.Context) string {
	return func(ctx context.Context) string {
		p, _ := codexChoice(ctx, codexMemoLoad(cache), home)
		return p
	}
}

func refreshAccountNow(ctx context.Context, cache string, resolve func(context.Context) string, now time.Time) *AccountRefresh {
	r := &AccountRefresh{Source: "codex"}
	failure := func() string {
		if s := loadAccount(cache); s != nil && s.Status != "ok" {
			return s.Error
		}
		return ""
	}
	ctx = WithManualRefresh(ctx)
	if d, err := codexRefreshDeadlines(Paths{Cache: cache}); err == nil && now.Before(d.manual) {
		blackboxSkip(ctx, cache, "codex", "none", "too_soon")
		at := d.manual.UTC()
		r.Status, r.NextAt, r.Reason = "too_soon", &at, failure()
		return r
	}
	if err := refreshCodexAccount(ctx, ProductionWatchPaths(cache), resolve, now); err != nil {
		r.Status, r.Reason = "failed", err.Error()
		return r
	}
	if s := loadAccount(cache); s == nil || s.Status != "ok" {
		r.Status, r.Reason = "failed", failure()
		return r
	}
	r.Status = "refreshed"
	return r
}

// RefreshCodexAccount asks Codex for the account's windows and credits and caches the answer
// (or the failure, so a missing login is not retried for half an hour once firstReadRetries are
// spent). One refresh at a time.
func RefreshCodexAccount(ctx context.Context, cache, codex string, now time.Time) error {
	return refreshCodexAccount(ctx, ProductionWatchPaths(cache), func(context.Context) string { return codex }, now)
}

// The two Codex account routes (D825): one vendor, one row, one read budget. Ids are those of
// routes.registry.json and the order is its selection order. The session logs are local history the
// host owns, so they are no route of this adapter.
const (
	routeCodexOAuth     = "codex.oauth"
	routeCodexAppServer = "codex.app_server"
)

type codexAdapter struct{}

func init() { registerReaderAdapter(codexAdapter{}) }

func (codexAdapter) Vendor() string { return toolid.Codex }

func (codexAdapter) Routes() []contract.Route {
	route := func(priority int, id string, extra ...string) contract.Route {
		return contract.Route{Owner: toolid.Codex, ID: id, Permission: consent.ScopeCodexRuntimeUsage, AdditionalPermissions: extra,
			Priority: priority, BudgetGroup: "codex.account", FallbackOn: []string{"missing_credential", "needs_refresh", "unauthorized", "forbidden"}}
	}
	return []contract.Route{
		route(1, routeCodexOAuth, consent.ScopeCodexAccountUsageSavedLogin),
		route(2, routeCodexAppServer),
	}
}

// Detect finds nothing by itself: the sign-in is opened and the CLI looked for only at read time, once
// the read is admitted and due.
func (codexAdapter) Detect(context.Context) adapterTarget { return adapterTarget{} }
func (codexAdapter) DiagnosticRoute() string              { return "app-server" }

// Read is nil: Codex keeps its own snapshot, lock and budget (CollectAccount), not the native cache.
func (codexAdapter) Read() *nativeReader { return nil }

func (codexAdapter) CollectAccount(ctx context.Context, p Paths, now time.Time) error {
	home, _ := os.UserHomeDir()
	return refreshCodexAccount(ctx, p, codexDiscover(p.Cache, home), now)
}

// SelectedRoute names the route a read opens first under the caller's consent. Nothing is opened.
func (codexAdapter) SelectedRoute(p Paths) string {
	admission := admissionFor(p)
	return codexFirstRoute(admission.State(), admission.Mode())
}

// codexFirstRoute is the first declared route whose own grants all stand, "" when none does.
func codexFirstRoute(state consent.State, mode string) string {
	for _, route := range providers.Routes(toolid.Codex) {
		if routePermitted(route.ID, state, mode) {
			return route.ID
		}
	}
	return ""
}

// ParseWindows reads the answer of either route, the app-server's account/rateLimits/read result or the
// wham/usage body, with the parsers of the live read. Every pool, the balance and the reset cards stay.
func (codexAdapter) ParseWindows(raw json.RawMessage, now time.Time) nativeCacheEntry {
	failed := nativeCacheEntry{Provider: toolid.Codex, Status: "error", ErrorCode: "schema_changed", Error: "schema_changed", ObservedAt: now.UTC()}
	var r rlResponse
	if json.Unmarshal(raw, &r) != nil {
		return failed
	}
	if r.RateLimits == nil && len(r.RateLimitsByLimitID) == 0 {
		if r.RateLimitsByLimitID = codexUsageLimits(raw, now); r.RateLimitsByLimitID == nil {
			return failed
		}
	}
	s := snapFrom(&r, now)
	e := nativeCacheEntry{Provider: toolid.Codex, Status: s.Status, Plan: s.Plan, Windows: s.Windows, Balance: s.Usage, ObservedAt: s.ObservedAt}
	if s.Credits != nil && s.Credits.Count > 0 {
		e.Cards = creditCards(s.Credits.Count, s.Credits.Expiries)
	}
	return e
}

// refreshCodexAccount resolves the Codex CLI (resolve) only after the off switch, the consent
// admission, the lock, the budget and the fence have all let the read go ahead.
func refreshCodexAccount(ctx context.Context, paths Paths, resolve func(context.Context) string, now time.Time) error {
	cache := paths.Cache
	codex := ""
	if cache == "" {
		return errors.New("reader budget unavailable")
	}
	if off() {
		return errors.New("disabled by MODELPLAN_CODEX_ACCOUNT") // before taking any shared lock
	}
	admission, err := consent.ReaderLockContext(ctx)
	if err != nil {
		return err
	}
	defer admission()
	if IdentityOff() {
		// The old period is already invalid. Quota can refresh while erasure awaits a retry.
		if err := EraseCodexHolds(cache); err != nil && !errors.Is(err, speed.ErrCodexHoldsUnreadable) {
			return err
		}
	}
	state, mode := consent.Current()
	first := codexFirstRoute(state, mode)
	if first == "" {
		blackboxSkip(ctx, cache, "codex", "none", "consent")
		return errors.New("Codex reader not permitted")
	}
	// D692: one black-box round per Codex read (nil, and free, while the black box is off).
	// A round whose reading was not published while consent changed keeps only a consent skip (D692-3).
	ctx, bb := blackbox.Begin(ctx, cache, "codex", blackboxTrigger(ctx))
	defer func() {
		if bb != nil && !bb.Committed() && !consent.CurrentFence(state.Fence()) {
			bb.Discard("consent")
		}
		bb.Finish()
	}()
	// A finished reading must survive a brief hold on the consent lock, and a timed-out read
	// must still be recorded, so this bounded wait does not follow the read's context.
	previous := (*accountSnap)(nil)
	loginHome := CodexHome()
	var loginGeneration string
	var loginFileSeen bool
	var lease *readingLease
	published := false
	// Keep the last accepted quota, but make its session evidence unusable even
	// across a sign-in rewrite. A zero start also blocks legacy renewal.
	clearBinding := func() error {
		previous.SessionBindingSince = &time.Time{}
		previous.FailedReadBinding = nil
		return save(cache, previous)
	}
	// Called under the account lock and consent fence. A busy ledger must not
	// let a later verification settle holds from the interrupted period.
	accountChanged := func() error {
		bb.Discard("route_moved")
		if previous.binding().evidence.Ref == "" {
			return errCodexAccountChanged
		}
		attempted := false
		err := speed.PublishCodexBinding(cache, speed.CodexVerification{}, func() error {
			attempted = true
			return clearBinding()
		})
		if !attempted {
			err = errors.Join(err, clearBinding())
		}
		return errors.Join(errCodexAccountChanged, err)
	}
	commit := func(s *accountSnap) error {
		s.CLI = codexCLIInfo(ctx, cache, codex)
		s.LoginGeneration, s.LoginFileSeen = loginGeneration, loginFileSeen
		// macrev2-1493-6: a saved-sign-in reading belongs to its own scope, so revoking or
		// forgetting that scope withdraws it; a runtime reading keeps the runtime scope.
		scope := consent.ScopeCodexRuntimeUsage
		if s.Route == "oauth" {
			scope = consent.ScopeCodexAccountUsageSavedLogin
		}
		s.Admission = state.CaptureStamp(scope)
		if s.UsageRead && s.Usage != nil {
			s.UsageRoute, s.UsageLoginGeneration, s.UsageSubscriptionRef, s.UsageAdmission = s.Route, s.LoginGeneration, s.SubscriptionRef, s.Admission
		}
		if s.Withheld {
			// Nothing of an earlier reading stays with a hidden account. Only the time of a login
			// change does: it keeps older session logs from standing in for this login.
			if previous != nil {
				s.LoginChangedAt = previous.LoginChangedAt
				if previous.loginChanged(loginGeneration) {
					at := now.UTC()
					s.LoginChangedAt = &at
				}
			}
			if err := finishReaderAttempt(ctx, cache, toolid.Codex, "", now.Add(AccountEvery)); err != nil {
				return err
			}
			lease.hold()
			return consent.PublishContext(context.Background(), state.Fence(), func() error {
				if CodexLoginGeneration(loginHome) != loginGeneration || s.loginCurrent != nil && !s.loginCurrent() {
					return accountChanged()
				}
				if err := save(cache, s); err != nil {
					return err
				}
				published = true
				noteFirstRead(cache, toolid.Codex, firstReadCode(s.Status, s.ErrorCode)) // #3001: under the fence
				return nil
			})
		}
		old := codexGood(previous)
		attemptWindows := len(s.Windows)
		empty := s.Status == "ok" && attemptWindows == 0
		// Usage credits are an independent fact from quota windows. A later failed
		// attempt may outlive the window that owns Good, so carry the wallet on its
		// own original clock while it is still within the retention contract.
		// A definitive sign-in-required answer withdraws the wallet even under an unchanged login
		// generation; transient failures keep carrying it on its original clock.
		signedOut := s.ErrorCode == "not_signed_in"
		if !s.UsageRead && !signedOut {
			usageSource := previous
			if usageSource != nil && !usageSource.UsageRead && usageSource.Good != nil {
				usageSource = usageSource.Good
			}
			usageGeneration := ""
			usageRoute, usageRef := "", ""
			usageAdmission := (*consent.CaptureStamp)(nil)
			if usageSource != nil {
				usageGeneration, usageRoute, usageRef, usageAdmission = usageSource.UsageLoginGeneration, usageSource.UsageRoute, usageSource.UsageSubscriptionRef, usageSource.UsageAdmission
				if usageGeneration == "" {
					usageGeneration = usageSource.LoginGeneration
				}
				if usageRoute == "" {
					usageRoute = usageSource.Route
				}
				if usageRef == "" {
					usageRef = usageSource.SubscriptionRef
				}
				if usageAdmission == nil {
					usageAdmission = usageSource.Admission
				}
			}
			sameLogin := usageSource != nil && usageGeneration != "" && usageGeneration == s.LoginGeneration
			missingRuntime := s.ErrorCode == "runtime_missing" || s.ErrorCode == "not_found"
			compatibleRoute := usageSource != nil && usageRoute == s.Route || missingRuntime || usageSource != nil && usageRoute == "app-server" && s.Route == "app-server"
			verifiedSameAccount := s.Status != "ok" || usageRef != "" && s.SubscriptionRef != "" && usageRef == s.SubscriptionRef
			if sameLogin && compatibleRoute && verifiedSameAccount && usageSource.UsageRead && usageSource.Usage != nil {
				observedAt := usageSource.Usage.ObservedAt
				if observedAt.IsZero() {
					observedAt = usageSource.ObservedAt
				}
				if !observedAt.After(now) && now.Before(observedAt.Add(accountKeep)) {
					usage := *usageSource.Usage
					usage.ObservedAt = observedAt
					s.Usage = &usage
					s.UsageRead = true
					s.UsageRoute, s.UsageLoginGeneration, s.UsageSubscriptionRef, s.UsageAdmission = usageRoute, usageGeneration, usageRef, usageAdmission
				}
			}
		}
		current := consent.Capture()
		reconcileCodexWindows(previous, s, now, old == nil || codexCaptureAllowed(current, old))
		s.updateSessionBinding(previous, current, now)
		s.Failures = nextFailures(previous, s, now)
		wait := AccountEvery
		if s.Status != "ok" {
			if s.Good != nil && s.UsageRead && s.Good.Route == s.Route {
				s.Good.Usage, s.Good.UsageRead = s.Usage, true
			}
			if awaitingFirstRead(previous) {
				s.FirstFailures = 1
				if previous != nil {
					s.FirstFailures = previous.FirstFailures + 1
				}
			}
			wait = accountFailureWait(s)
			// macrev2-1493-3: a failed read keeps the last model list and its times, so a list read
			// within codexModelsKeep survives a failure that outlives the retained reading.
			codexCarryModels(s, previous)
		}
		if err := finishReaderAttempt(ctx, cache, "codex", s.ErrorCode, now.Add(wait)); err != nil {
			return err
		}
		lease.hold()
		report := Report{EvaluatedAt: now.UTC()}
		var cardAdmission consent.Admission
		if bb != nil {
			cardAdmission = consent.NewAdmission(state, mode)
			// Collect the same admitted history as the report, outside the
			// short publication lock. The fence below validates both inputs.
			readPermittedCodexHistory(&report, paths, cardAdmission, codexRolloutFence())
		}

		return consent.PublishContext(context.Background(), state.Fence(), func() error {
			if CodexLoginGeneration(loginHome) != loginGeneration || s.loginCurrent != nil && !s.loginCurrent() {
				return accountChanged()
			}
			publish := func() error {
				if err := save(cache, s); err != nil {
					return err
				}
				published = true
				return nil
			}
			// A transient failure keeps its original evidence. A definitive break
			// ends every hold, even for sessions outside the observer's recent logs.
			if s.Status == "ok" || s.FailedReadBinding == nil {
				e := s.binding().current(current, loginGeneration, now)
				if err := speed.PublishCodexBinding(cache, e.verification(), publish); err != nil {
					// The account lock and consent fence still protect the old snapshot.
					// A busy ledger can delay settlement, but a later return to the old
					// account must never bridge a break we already observed.
					prior := previous.binding().evidence
					if !published && prior.Ref != "" && (e.Ref != prior.Ref || e.Since.After(prior.Observed)) {
						return errors.Join(err, clearBinding())
					}
					return err
				}
			} else if err := publish(); err != nil {
				return err
			}
			noteFirstRead(cache, toolid.Codex, firstReadCode(s.Status, s.ErrorCode)) // #3001: under the fence
			if bb != nil {
				if s.Route != "" {
					bb.Route(s.Route)
				}
				before, windows := []Window(nil), s.Windows
				if old != nil {
					before = old.Windows
				}
				if s.Good != nil {
					windows = s.Good.Windows
				}
				bb.Result(s.ErrorCode, empty, attemptWindows)
				blackboxCache(bb, s.Status == "ok" && attemptWindows > 0, before, windows, now)
				if paths.CodexHome != "" {
					applyAccount(&report, cache, now, cardAdmission)
				}
				card, count := codexProjectedCard(report, cardAdmission, now)
				bb.Card(card, count)
				bb.Commit()
			}
			return nil
		})
	}
	if off() {
		return errors.New("disabled by MODELPLAN_CODEX_ACCOUNT")
	}

	unlock, ok := consent.TryCacheLock(filepath.Join(cache, "observed", "codex-account.lock"))
	if !ok {
		bb.Skip("busy")
		return fmt.Errorf("another refresh is running: %w", consent.ErrReaderBusy)
	}
	defer unlock()
	deadlines, err := codexRefreshDeadlines(paths)
	if err != nil {
		return err
	}
	if now.Before(deadlines.next(IsManualRefresh(ctx))) {
		bb.Skip("not_due")
		return nil
	}
	keepPastReading(cache, toolid.Codex)
	if !askedByUser(ctx) && firstReadPaused(cache, toolid.Codex) && !codexSignedInAgain(cache, loginHome) {
		bb.Skip("not_due")
		return nil
	}
	previous = loadCurrentAccount(cache, state)
	// A read killed before it records anything must not cost a first read the full interval.
	reserve, timeout := AccountEvery, accountTimeout
	if awaitingFirstRead(previous) {
		reserve, timeout = firstReadRetries[0], accountFirstTimeout
	}
	lease = leaseReading(cache, "codex", now)
	ctx, err = startReaderAttempt(ctx, cache, "codex", "", now, now.Add(reserve))
	if err != nil {
		return err
	}
	lease.hold()
	ctx, sent := trackReadingDispatch(ctx)
	// Every exit below settles the reservation here, under the account lock; readingEnd.keeps decides.
	var end readingEnd
	defer func() {
		end.published = published
		end.consentChanged = !consent.CurrentFence(state.Fence())
		end.unsent = end.consentChanged && !published && !sent.Load()
		end.serverWait = end.serverWait || currentReaderAttempt(ctx).serverUntil.After(now)
		lease.settle(end)
	}()
	if !consent.CurrentFence(state.Fence()) {
		return errCodexLaunchRevoked
	}
	loginGeneration, loginFileSeen = codexLoginFile(loginHome)
	// Review macrevb-1316-3: discovery, the app-server and a fallback each start a program, and
	// the consent writer does not wait for the reader lock. Every start re-checks the admission
	// (the consent store's fence) first, so nothing starts after a revocation is saved.
	live := func() bool { return consent.CurrentFence(state.Fence()) }
	ctx = withCodexLaunchGate(readers.WithLiveAdmission(ctx, live), live)
	// b9-owner-105 (owner 2026-12-04, revising D35): Codex's saved ChatGPT sign-in is read first,
	// as CodexBar's resolveStrategies orders it ([PAT,] OAuth, CLI); the app-server below is the
	// fallback for a sign-in it cannot use as it is (codex_oauth.go).
	var resp *rlResponse
	err = codexHandOff{"passive"}
	route := "app-server"
	// macrev2-1493-1: only its own grant (codex.account_usage.saved_login, an extension of the
	// runtime scope, never inherited from an older runtime-only allow) opens this route; the passive
	// mode never allows a credential scope.
	if first == routeCodexOAuth {
		octx, ocancel := context.WithTimeout(readers.WithLiveAdmission(ctx, func() bool {
			if !consent.CurrentFence(state.Fence()) {
				return false
			}
			sent.Store(true)
			return true
		}), timeout)
		resp, err = codexOAuthRead(octx, loginHome, now)
		ocancel()
		route = "oauth"
	}
	var handOff codexHandOff
	if errors.As(err, &handOff) {
		route = "app-server"
		bb.Route(route)
		if codex = resolve(ctx); codexLaunchRefused(ctx) != nil {
			return errCodexLaunchRevoked
		} else if codex == "" {
			// No runtime to fall back to: a refused or expired saved sign-in is the account's cause.
			code, reason := "not_found", "codex not found"
			if handOff.reason == "unauthorized" || handOff.reason == "expired" {
				code, reason = "login_expired", "login_expired"
			}
			end.failed = true
			return commit(&accountSnap{SchemaVersion: 1, ObservedAt: now.UTC(), Status: "error", Error: reason, ErrorCode: code})
		}
		actx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		ctx = actx
		resp, err = askCodex(ctx, codex)
		if err != nil && errors.As(err, new(codexProtocolError)) {
			if alt, altResp, altErr := codexFallbackRead(ctx, cache, codex); errors.Is(altErr, errCodexAccountChanged) {
				err = altErr
			} else if altResp != nil {
				codex, resp, err = alt, altResp, nil
			}
		}
	}
	bb.Route(route)
	// What the read got, before a consent change replaces it below. A stop by that change, a cancelled
	// read and a changed sign-in are no failure of the provider.
	end.serverWait = err != nil && errorCode(err) == "http_429"
	end.failed = err != nil && !errors.Is(err, errCodexLaunchRevoked) && !errors.Is(err, errCodexAccountChanged) &&
		!errors.Is(ctx.Err(), context.Canceled)
	if errors.Is(err, errCodexLaunchRevoked) || err != nil && codexLaunchRefused(ctx) != nil {
		if route == "app-server" {
			end.failed = false
		}
		bb.Discard("consent")
		return errCodexLaunchRevoked
	}
	if errors.Is(err, errCodexAccountChanged) {
		return consent.PublishContext(context.Background(), state.Fence(), accountChanged)
	}
	if err != nil {
		// Runtime and process errors may contain credentials, paths or identities.
		// Discard their text before either returning the failure or caching it.
		status, reason := "error", errorCode(err)
		if errors.Is(err, context.DeadlineExceeded) {
			reason = "timeout"
		}
		// D232: with another model provider (Bedrock or custom) Codex has no ChatGPT plan
		// limits to report; say so instead of a generic service error. Read-only config check.
		if (reason == "rpc_error" || reason == "not_signed_in") && codexUsesCustomProvider(CodexHome()) {
			reason = "codex_custom_provider"
		}
		code := reason
		safeErr := codeError(reason, reason)
		if errors.Is(err, toolcli.ErrRuntimeMissing) {
			status, reason, code = toolcli.RuntimeMissing, toolcli.RuntimeNextStep, "runtime_missing"
			safeErr = toolcli.ErrRuntimeMissing
		}
		failed := &accountSnap{SchemaVersion: 1, ObservedAt: now.UTC(), Status: status, Error: reason, ErrorCode: code, Route: route}
		if resp != nil {
			failed.loginCurrent = resp.loginCurrent
			failed.bindingConflict = resp.noSubscription
			if resp.identity != "" {
				ref := lookupSubscription(cache, "codex-account", resp.identity)
				failed.bindingConflict = ref == "" || ref != previous.binding().evidence.Ref
				if route == "oauth" {
					failed.SubscriptionRef = ref
				}
			}
		}
		return errors.Join(safeErr, commit(failed))
	}
	if resp.withheld {
		return commit(&accountSnap{SchemaVersion: 1, ObservedAt: now.UTC(), Status: "ok", Route: route, Withheld: true,
			loginCurrent: resp.loginCurrent, SubscriptionRef: lookupSubscription(cache, "codex-account", resp.identity)})
	}
	s := snapFrom(resp, now)
	s.Route = route
	s.loginCurrent = resp.loginCurrent
	s.ReportedModels = resp.models
	if route == "app-server" {
		at := now.UTC()
		s.ModelsTriedAt = &at
		if len(resp.models) > 0 {
			s.ModelsAt = &at
		}
	} else {
		codexModelsForOAuth(ctx, s, previous, resolve, now)
	}
	attachResetCardIdentities(s, resp, cache)
	if resp.identity != "" {
		s.SubscriptionRef = assignSubscription(cache, "codex-account", resp.identity, now)
	}
	return commit(s)
}

// codexProjectedCard maps the same report accounts to the rows the app displays.
func codexProjectedCard(report Report, admission consent.Admission, now time.Time) (string, int) {
	for i := range report.Accounts {
		Evaluate(&report.Accounts[i], now)
	}
	in := admission.RowsInput(now)
	in.Catalogue = []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}}
	AppendReportRows(&in, report, false)
	for _, row := range rows.Build(in).Rows {
		if row.ID != "codex" {
			continue
		}
		total, fresh := 0, false
		for _, account := range row.Accounts {
			total += len(account.Windows)
			fresh = fresh || len(account.Windows) > 0 && account.ValueState == rows.ValueStateCurrent
		}
		switch {
		case fresh:
			return "fresh", total
		case total > 0:
			return "stale", total
		case row.State == rows.StateEmpty:
			return "no_usage_windows", 0
		}
	}
	return "unreadable", 0
}

// short keeps an error message to one line of at most 160 bytes.
func short(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 160 {
		s = s[:160]
	}
	return s
}

func save(cache string, s *accountSnap) error {
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return codeError("parse_error", "parse_error")
	}
	p := accountPath(cache)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	return writeAtomic(p, b)
}

// CodexBar 51d986f22 UsageFetcher.swift:decodeResult accepts both RPC key styles.
// Decode the original object first, then apply only the supported aliases at
// this level. Never rewrite bucket keys or re-encode raw provider values.
type codexRPCField struct {
	snake, camel string
	target       any
}

func decodeCodexRPCFields(raw []byte, target any, aliases ...codexRPCField) error {
	if err := json.Unmarshal(raw, target); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	for _, alias := range aliases {
		value, ok := fields[alias.snake]
		if !ok {
			continue
		}
		if _, exists := fields[alias.camel]; exists {
			return errors.New("ambiguous Codex RPC field")
		}
		if err := json.Unmarshal(value, alias.target); err != nil {
			return err
		}
	}
	return nil
}

// Wire types: the part of account/rateLimits/read this client uses (Codex app-server v2).
type rlWindow struct {
	UsedPercent        *float64 `json:"usedPercent"`
	WindowDurationMins *int     `json:"windowDurationMins"`
	ResetsAt           *int64   `json:"resetsAt"`
}

func (w *rlWindow) UnmarshalJSON(raw []byte) error {
	type wire rlWindow
	return decodeCodexRPCFields(raw, (*wire)(w),
		codexRPCField{"used_percent", "usedPercent", &w.UsedPercent},
		codexRPCField{"window_duration_mins", "windowDurationMins", &w.WindowDurationMins},
		codexRPCField{"resets_at", "resetsAt", &w.ResetsAt},
	)
}

// CodexBar a26ca57b UsageFetcher.swift:codexCreditLimit and CodexOAuthUsageFetcher.swift:
// resolvedIndividualLimit. Keep optional fields raw so a malformed cap cannot spoil the reading.
type codexIndividualLimit struct {
	IndividualLimit      json.RawMessage `json:"individualLimit"`
	IndividualLimitSnake json.RawMessage `json:"individual_limit"`
}

func (l codexIndividualLimit) raw() json.RawMessage {
	if len(l.IndividualLimit) > 0 && string(l.IndividualLimit) != "null" {
		return l.IndividualLimit
	}
	if string(l.IndividualLimitSnake) == "null" {
		return nil
	}
	return l.IndividualLimitSnake
}

func codexMonthlyWindow(raw json.RawMessage, now time.Time) (Window, bool) {
	var fields struct {
		Enforcement      json.RawMessage `json:"enforcementMode"`
		EnforcementSnake json.RawMessage `json:"enforcement_mode"`
		Unit             json.RawMessage `json:"balanceUnit"`
		UnitSnake        json.RawMessage `json:"balance_unit"`
		Limit            json.RawMessage `json:"limit"`
		Used             json.RawMessage `json:"used"`
		Remaining        json.RawMessage `json:"remainingPercent"`
		RemainingSnake   json.RawMessage `json:"remaining_percent"`
		Reset            json.RawMessage `json:"resetsAt"`
		ResetSnake       json.RawMessage `json:"resets_at"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &fields) != nil {
		return Window{}, false
	}
	number := func(v json.RawMessage) *float64 {
		if len(v) == 0 {
			return nil
		}
		n, err := strconv.ParseFloat(strings.TrimSpace(strings.Trim(string(v), `"`)), 64)
		if err != nil {
			return nil
		}
		return finite(&n, 0, math.MaxFloat64)
	}
	limit := number(fields.Limit)
	w := Window{Kind: "monthly", Limit: "credits", ObservedAt: now.UTC(), ResetMode: "unknown", DurationUnreported: true}
	reset := number(fields.Reset)
	if reset == nil {
		reset = number(fields.ResetSnake)
	}
	if reset != nil && *reset >= 1 && *reset <= 253402300799 {
		at := time.Unix(int64(*reset), 0).UTC()
		w.ResetsAt = &at
		w.ResetMode = "fixed"
	}
	mode := fields.Enforcement
	if mode == nil {
		mode = fields.EnforcementSnake
	}
	// CodexBar 34f1dabdb, CodexSpendControlsMonthlyUsage.swift:uncappedCreditsUsed.
	// Use the amount in the existing individual limit reply and retain the same
	// window identity so a change in enforcement replaces the previous reading.
	inactive := false
	switch strings.ToLower(markerWord(mode)) {
	case "none", "off", "disabled", "no_limit":
		inactive = true
	}
	if inactive || limit == nil || *limit == 0 {
		unit := fields.Unit
		if unit == nil {
			unit = fields.UnitSnake
		}
		if unit != nil && string(unit) != "null" && !strings.EqualFold(markerWord(unit), "credit") {
			return Window{}, false
		}
		amount := finite(number(fields.Used), 0, 1e9)
		if amount == nil {
			return Window{}, false
		}
		if !inactive {
			if mode != nil && string(mode) != "null" {
				return Window{}, false
			}
			if limit == nil && fields.Limit != nil && string(fields.Limit) != "null" {
				return Window{}, false
			}
			// A bare 0/0 can be an empty placeholder.
			if limit != nil && *amount == 0 {
				return Window{}, false
			}
		}
		w.UsedCredits = amount
		return w, true
	}
	left := number(fields.Remaining)
	if left == nil {
		left = number(fields.RemainingSnake)
	}
	var used float64
	if left != nil && *left <= 100 {
		used = 100 - *left
	} else if amount := number(fields.Used); amount != nil {
		used = min(100, *amount / *limit * 100)
	} else {
		return Window{}, false
	}
	w.UsedPercent = &used
	w.ResetMode = "fixed"
	return w, true
}

type rlSnapshot struct {
	codexIndividualLimit
	LimitID   *string    `json:"limitId"`
	LimitName *string    `json:"limitName"`
	Primary   *rlWindow  `json:"primary"`
	Secondary *rlWindow  `json:"secondary"`
	PlanType  *string    `json:"planType"`
	Credits   *rlCredits `json:"credits"`
	// The provider's spent markers (markFullestSpent), raw: a value this reader does not know changes nothing.
	SpendControlReached  json.RawMessage `json:"spendControlReached"`
	RateLimitReachedType json.RawMessage `json:"rateLimitReachedType"`
}

func (s *rlSnapshot) UnmarshalJSON(raw []byte) error {
	type wire rlSnapshot
	return decodeCodexRPCFields(raw, (*wire)(s),
		codexRPCField{"limit_id", "limitId", &s.LimitID},
		codexRPCField{"limit_name", "limitName", &s.LimitName},
		codexRPCField{"plan_type", "planType", &s.PlanType},
		codexRPCField{"spend_control_reached", "spendControlReached", &s.SpendControlReached},
		codexRPCField{"rate_limit_reached_type", "rateLimitReachedType", &s.RateLimitReachedType},
	)
}

// rlCredits is a snapshot's usage-credit wallet. Both routes can report has_credits.
type rlCredits struct {
	HasCredits bool            `json:"hasCredits"`
	HasSnake   bool            `json:"has_credits"`
	Unlimited  bool            `json:"unlimited"`
	Balance    json.RawMessage `json:"balance"`
}

type rlResponse struct {
	loginCurrent         func() bool
	RateLimits           *rlSnapshot            `json:"rateLimits"`
	RateLimitsByLimitID  map[string]*rlSnapshot `json:"rateLimitsByLimitId"`
	identity             string                 // from account/read; never cached
	noSubscription       bool                   // account/read explicitly reported null or an API key
	withheld             bool                   // the account is hidden: no usage was asked for
	models               []string               // model/list: model ids only; empty when unanswered
	RateLimitResetCredit *rlResetCredits        `json:"rateLimitResetCredits"`
	OrdinaryUsageAllowed json.RawMessage        `json:"ordinaryUsageAllowed"`
}

func (r *rlResponse) UnmarshalJSON(raw []byte) error {
	type wire rlResponse
	return decodeCodexRPCFields(raw, (*wire)(r),
		codexRPCField{"rate_limits", "rateLimits", &r.RateLimits},
		codexRPCField{"rate_limits_by_limit_id", "rateLimitsByLimitId", &r.RateLimitsByLimitID},
		codexRPCField{"rate_limit_reset_credits", "rateLimitResetCredits", &r.RateLimitResetCredit},
		codexRPCField{"ordinary_usage_allowed", "ordinaryUsageAllowed", &r.OrdinaryUsageAllowed},
	)
}

type rlResetCredits struct {
	AvailableCount *int64          `json:"availableCount"`
	Credits        []rlResetCredit `json:"credits"`
}

func (c *rlResetCredits) UnmarshalJSON(raw []byte) error {
	type wire rlResetCredits
	return decodeCodexRPCFields(raw, (*wire)(c), codexRPCField{"available_count", "availableCount", &c.AvailableCount})
}

type rlResetCredit struct {
	ID        string `json:"id"`
	Status    string `json:"status"`
	ExpiresAt *int64 `json:"expiresAt"`
}

func (c *rlResetCredit) UnmarshalJSON(raw []byte) error {
	type wire rlResetCredit
	return decodeCodexRPCFields(raw, (*wire)(c), codexRPCField{"expires_at", "expiresAt", &c.ExpiresAt})
}

func askCodex(ctx context.Context, codex string) (*rlResponse, error) {
	return askCodexWith(ctx, codex, false)
}

// askCodexModelsOnly starts the runtime for model/list alone (initialize, initialized, model/list):
// the saved-sign-in route has no model list (no reference reads one over it), so codexaccount
// asks the runtime for just that, at most every codexModelsEvery.
func askCodexModelsOnly(ctx context.Context, codex string) []string {
	r, err := askCodexWith(ctx, codex, true)
	if err != nil {
		return nil
	}
	return r.models
}

// codexPluginsOff starts the app-server without plugins: #2474 reports that with them on, Codex
// 0.145.0 downloads the whole global plugin directory on every start before it answers.
// The flag and the single retry in askCodexWith follow Pulse f0dd7b1 CodexAppServer.swift.
var codexPluginsOff = []string{"-c", "features.plugins=false"}

// askCodexWith asks the app-server with plugins off. A CLI that exits with a failure before it
// answers initialize may not know the flag, so it is started once more without it, under the same
// deadline and launch gate.
func askCodexWith(ctx context.Context, codex string, modelsOnly bool) (*rlResponse, error) {
	failedStart := false
	r, err := askCodexOnce(ctx, codex, modelsOnly, &failedStart, codexPluginsOff...)
	if failedStart && ctx.Err() == nil {
		return askCodexOnce(ctx, codex, modelsOnly, &failedStart)
	}
	return r, err
}

// askCodexOnce is one app-server run. It sets failedStart when the CLI itself exited with a failure
// code before it answered initialize (not a clean exit, and not a process this read had to stop).
func askCodexOnce(ctx context.Context, codex string, modelsOnly bool, failedStart *bool, flags ...string) (*rlResponse, error) {
	if err := codexLaunchRefused(ctx); err != nil {
		return nil, err
	}
	cmd, err := toolcli.CommandContext(ctx, codex, append([]string{"app-server"}, flags...)...)
	if err != nil {
		return nil, err
	}
	cmd.Stderr = io.Discard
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
		return nil, err
	}
	answered := false // initialize got its answer, a result or an error
	defer func() {
		stop()
		_ = in.Close()
		_ = toolcli.Finish(cmd)
		// A process stopped by a signal, ours included, has no exit code (-1).
		*failedStart = !answered && cmd.ProcessState != nil && cmd.ProcessState.ExitCode() > 0
	}()
	writer := runtimeWriter{ctx, in}
	send := func(v any) error {
		b, _ := json.Marshal(v)
		_, err := writer.Write(append(b, '\n'))
		return err
	}
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	// rpcMessage: the text of the last JSON-RPC error, held in memory only to recover a rate-limit
	// body from it (rateLimitsFromErrorBody); it is never returned, logged or stored.
	rpcMessage := ""
	wait := func(id int) (json.RawMessage, error) {
		for sc.Scan() {
			var m struct {
				ID     *int            `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  *struct {
					Code    int    `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(sc.Bytes(), &m) != nil || m.ID == nil || *m.ID != id {
				continue
			}
			if id == 1 {
				answered = true
			}
			if m.Error != nil {
				rpcMessage = m.Error.Message
				code := codexRPCErrorCode(m.Error.Message)
				err := codeError(code, code)
				// D487 addendum: only a failure of the protocol itself (an unknown method or params,
				// an answer this CLI cannot decode) may be this CLI build, and another installed one
				// is tried once (codexFallbackRead). A provider outage or a sign-in failure is the
				// account's, whichever CLI asks (review macrevb-1316-2).
				unknown := m.Error.Code == -32601 || m.Error.Code == -32602 || strings.Contains(strings.ToLower(m.Error.Message), "method not found")
				if code == "schema_changed" || unknown && code == "rpc_error" {
					err = codexProtocolError{err}
				}
				return nil, err
			}
			return m.Result, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, codeError("closed", "closed")
	}
	if err := send(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": map[string]any{
		"clientInfo": map[string]any{"name": "modelplan", "title": "modelplan quota", "version": "1"}, "capabilities": map[string]any{"experimentalApi": true}}}); err != nil {
		// The runtime exited before it read the request: its pipe is closed, the same cause as a
		// closed stream while waiting.
		return nil, codeError("closed", "closed")
	}
	if _, err := wait(1); err != nil {
		return nil, err
	}
	_ = send(map[string]any{"jsonrpc": "2.0", "method": "initialized"})
	if modelsOnly {
		return &rlResponse{models: askCodexModels(send, wait)}, nil
	}
	hidden := hiddenAccountsOf(ctx)
	hasExclusions := hidden != nil && len(hidden.hidden()) > 0
	identity, noSubscription := "", false
	// Establish the identity before the limits request. Hidden accounts must
	// still be screened before any usage is requested.
	if hasExclusions || !IdentityOff() {
		raw, err := codexAccountRead(send, wait)
		if err == nil {
			identity, noSubscription = codexIdentity(raw)
		}
		if hidden != nil {
			// An error, or an answer that names no account: either may be the hidden one.
			if identity == "" && hidden.knows("codex-account") {
				if err == nil {
					err = codeError("rpc_error", "rpc_error")
				}
				return &rlResponse{noSubscription: noSubscription}, err
			}
			if hidden.codex(identity) {
				return &rlResponse{identity: identity, withheld: true}, nil
			}
		}
	}
	// An account observed before a failed request can disprove continuity.
	// Only matching reads on both sides can verify a successful request.
	observed := &rlResponse{identity: identity, noSubscription: noSubscription}
	if err := send(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read", "params": map[string]any{}}); err != nil {
		return observed, codeError("closed", "closed")
	}
	rpcMessage = ""
	raw, err := wait(2)
	var r rlResponse
	if err != nil {
		// G3-158: Codex fails the read when its own client cannot decode the usage response (a
		// plan or field it does not know yet), yet quotes the response body in the error.
		snap := rateLimitsFromErrorBody(rpcMessage, time.Now())
		if body := jsonObjectAfter(rpcMessage, "body="); body != "" {
			// D692-6: the usage body Codex quoted in its decode error, as a shape (never the message).
			blackboxAnswer(ctx, "codex.usage", 0, "application/json", []byte(body))
			if snap == nil {
				blackbox.From(ctx).ParseFailure()
			}
		}
		rpcMessage = ""
		if snap == nil {
			return observed, err
		}
		r.RateLimitsByLimitID = map[string]*rlSnapshot{"codex": snap}
	} else if blackboxAnswer(ctx, "codex.rpc_rate_limits", 0, "application/json", raw); json.Unmarshal(raw, &r) != nil {
		// An answer whose fields this reader cannot decode: the CLI speaks another protocol
		// version (review macrevb-1316-2), so it is schema_changed and another CLI may be tried.
		return observed, codexProtocolError{codeError("schema_changed", "schema_changed")}
	}
	if IdentityOff() {
		return &r, nil
	}
	// Only bind limits to an account observed on both sides of the request.
	if identity != "" {
		if raw, err := codexAccountRead(send, wait); err == nil {
			if after, _ := codexIdentity(raw); after != identity {
				return nil, errCodexAccountChanged
			}
			r.identity = identity
		}
	}
	r.models = askCodexModels(send, wait)
	return &r, nil
}

func codexAccountRead(send func(any) error, wait func(int) (json.RawMessage, error)) (json.RawMessage, error) {
	if err := send(map[string]any{"jsonrpc": "2.0", "id": 3, "method": "account/read", "params": map[string]any{"refreshToken": false}}); err != nil {
		return nil, codeError("closed", "closed")
	}
	return wait(3)
}

const (
	modelListTimeout = 3 * time.Second
	modelListPages   = 4
	modelListMax     = 256
)

// askCodexModels (D98) asks the app-server which models the signed-in account can use (model/list,
// hidden models excluded). It is best effort: an error, a timeout (a Codex that never answers it) or a
// malformed answer yields none and never fails the quota read. Only the model slug is kept. The list
// is all or nothing: a failed or malformed later page, or a list longer than the page/size caps, also
// yields none, because a partial list would hide the models on the pages that were not read.
func askCodexModels(send func(any) error, wait func(int) (json.RawMessage, error)) []string {
	done := make(chan []string, 1)
	go func() {
		var out []string
		seen := map[string]bool{}
		cursor := ""
		complete := false
		for p := 0; p < modelListPages; p++ {
			params := map[string]any{"limit": 100}
			if cursor != "" {
				params["cursor"] = cursor
			}
			if send(map[string]any{"jsonrpc": "2.0", "id": 4 + p, "method": "model/list", "params": params}) != nil {
				break
			}
			raw, err := wait(4 + p)
			if err != nil {
				break
			}
			// A page must carry its data array: a missing or null result or data is malformed, not the end.
			var r struct {
				Data *[]struct {
					ID     string `json:"id"`
					Model  string `json:"model"`
					Hidden bool   `json:"hidden"`
				} `json:"data"`
				NextCursor *string `json:"nextCursor"`
			}
			if json.Unmarshal(raw, &r) != nil || r.Data == nil {
				break
			}
			for _, m := range *r.Data {
				id := strings.TrimSpace(m.Model)
				if id == "" {
					id = strings.TrimSpace(m.ID)
				}
				if m.Hidden || id == "" || len(id) > 128 || seen[id] {
					continue
				}
				seen[id] = true
				out = append(out, id)
			}
			if len(out) > modelListMax {
				break
			}
			if r.NextCursor == nil || *r.NextCursor == "" {
				complete = true
				break
			}
			cursor = *r.NextCursor
		}
		if !complete {
			out = nil
		}
		done <- out
	}()
	select {
	case out := <-done:
		sort.Strings(out)
		return out
	case <-time.After(modelListTimeout):
		return nil
	}
}

// codexIdentity distinguishes an explicit non-subscription from an unreadable
// or incomplete account reply. Neither supplies a ChatGPT email.
func codexIdentity(raw json.RawMessage) (email string, noSubscription bool) {
	var a struct {
		Account json.RawMessage `json:"account"`
	}
	if json.Unmarshal(raw, &a) != nil || len(a.Account) == 0 {
		return "", false
	}
	if string(a.Account) == "null" {
		return "", true
	}
	var account struct {
		Type  string `json:"type"`
		Email string `json:"email"`
	}
	if json.Unmarshal(a.Account, &account) != nil {
		return "", false
	}
	if account.Type == "apiKey" {
		return "", true
	}
	return strings.ToLower(strings.TrimSpace(account.Email)), false
}

func snapFrom(r *rlResponse, now time.Time) *accountSnap {
	s := &accountSnap{SchemaVersion: 1, ObservedAt: now.UTC(), Status: "ok", Windows: []Window{}}
	snaps := r.RateLimitsByLimitID
	if len(snaps) == 0 && r.RateLimits != nil {
		snaps = map[string]*rlSnapshot{"": r.RateLimits}
	}
	keys := make([]string, 0, len(snaps))
	for k := range snaps {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	// Token Monitor@e154726c: the wallet is account-wide, so the main codex bucket's reading wins over whichever
	// extra bucket sorts first.
	if main := snaps["codex"]; main != nil && main.Credits != nil {
		c := main.Credits
		s.Usage, s.UsageRead = creditsFrom(c.HasCredits || c.HasSnake, c.Unlimited, c.Balance, now), true
	}
	for _, k := range keys {
		x := snaps[k]
		if x == nil {
			continue
		}
		limit, name := k, ""
		if x.LimitID != nil && *x.LimitID != "" {
			limit = *x.LimitID
		}
		if x.LimitName != nil {
			name = *x.LimitName
		}
		limit = codexLimit(limit, name)
		if x.PlanType != nil && s.Plan == "" && *x.PlanType != "unknown" {
			s.Plan = clip(*x.PlanType)
		}
		if c := x.Credits; c != nil && !s.UsageRead {
			s.Usage, s.UsageRead = creditsFrom(c.HasCredits || c.HasSnake, c.Unlimited, c.Balance, now), true
		}
		first := len(s.Windows)
		for _, w := range []*rlWindow{x.Primary, x.Secondary} {
			if w == nil || w.UsedPercent == nil || w.WindowDurationMins == nil || *w.WindowDurationMins <= 0 {
				continue
			}
			win := Window{Kind: kindOf(*w.WindowDurationMins), Limit: limit, UsedPercent: w.UsedPercent, WindowMinutes: *w.WindowDurationMins, ResetMode: "fixed", ObservedAt: now.UTC()}
			if w.ResetsAt != nil {
				t := time.Unix(*w.ResetsAt, 0).UTC()
				win.ResetsAt = &t
			}
			s.Windows = append(s.Windows, win)
		}
		// The refusal of ordinary usage is the account's; the other two marks are the group's.
		if markerIs(r.OrdinaryUsageAllowed, false) || markerIs(x.SpendControlReached, true) || codexReached(x.RateLimitReachedType) {
			markFullestSpent(s.Windows[first:], now)
		}
	}
	// The monthly cap is account-wide, even when repeated in multiple model buckets.
	candidates := []*rlSnapshot{r.RateLimits}
	for _, key := range keys {
		candidates = append(candidates, snaps[key])
	}
	for _, candidate := range candidates {
		if candidate == nil {
			continue
		}
		if w, ok := codexMonthlyWindow(candidate.raw(), now); ok {
			s.Windows = append(s.Windows, w)
			break
		}
	}
	if c := r.RateLimitResetCredit; c != nil && c.AvailableCount != nil && *c.AvailableCount >= 0 && *c.AvailableCount < 10000 {
		s.Credits = &accountResetCredits{Count: int(*c.AvailableCount)}
		seen := map[string]int{}
		for _, d := range c.Credits {
			if d.Status != "available" {
				continue
			}
			var t *time.Time
			if d.ExpiresAt != nil {
				if *d.ExpiresAt <= 0 || *d.ExpiresAt > maxCardUnix {
					// macrev2-1493-2: an expiry the snapshot cannot store leaves the cards unknown;
					// the usage reading itself is still published.
					s.Credits = nil
					r.RateLimitResetCredit = nil
					return s
				}
				x := time.Unix(*d.ExpiresAt, 0).UTC()
				t = &x
			}
			// Distinct credits may expire together. Only an ID identifies a repeat.
			if d.ID != "" {
				if i, ok := seen[d.ID]; ok {
					if previous := s.Credits.Expiries[i]; previous != nil && (t == nil || !previous.Equal(*t)) {
						s.Credits.Expiries[i] = nil
					}
					continue
				}
				seen[d.ID] = len(s.Credits.Expiries)
			}
			s.Credits.Expiries = append(s.Credits.Expiries, t)
		}
	}
	return s
}

// The spent markers of Codex's two answers (#3180; claudeaccount.go has the rule they share).
//
// Matched (behaviour, no code): Pulse 8f56b6fc (Apache-2.0) Sources/Pulse/Providers/
// CodexUsageService.swift parseUsageResponse, parseAppServerResponse and markingSpent. The
// differences are recorded in routes.registry.json.

// codexReached: rate_limit_reached_type names one of Codex's own RateLimitReachedType words (the
// app-server's schema, codex-cli 0.180.0). The app-server sends the word, wham/usage may wrap it in
// {"type": ...}.
func codexReached(raw json.RawMessage) bool {
	var wrapped struct {
		Type json.RawMessage `json:"type"`
	}
	if json.Unmarshal(raw, &wrapped) == nil {
		raw = wrapped.Type
	}
	switch markerWord(raw) {
	case "rate_limit_reached", "workspace_owner_credits_depleted", "workspace_member_credits_depleted",
		"workspace_owner_usage_limit_reached", "workspace_member_usage_limit_reached":
		return true
	}
	return false
}

// markerIs: the marker is the boolean want; null and other shapes are neither.
func markerIs(raw json.RawMessage, want bool) bool {
	var b *bool
	return json.Unmarshal(raw, &b) == nil && b != nil && *b == want
}

// markFullestSpent: Codex marks a whole group, which can hold a 5-hour and a weekly window of which
// only one is the reason. Show the fullest live window as spent, taking the first of equals.
func markFullestSpent(ws []Window, now time.Time) {
	var fullest *Window
	for i := range ws {
		w := &ws[i]
		if w.ResetsAt != nil && !w.ResetsAt.After(now) {
			continue
		}
		if w.UsedPercent != nil && (fullest == nil || *w.UsedPercent > *fullest.UsedPercent) {
			fullest = w
		}
	}
	if fullest != nil {
		markSpent(fullest)
	}
}

// maxCardUnix: the last second a snapshot timestamp can hold (9999-12-31T23:59:59Z).
const maxCardUnix = 253402300799

// Duplicate IDs with conflicting expiries make the set incomplete.
func attachResetCardIdentities(s *accountSnap, r *rlResponse, cache string) {
	if s.Credits == nil || r.RateLimitResetCredit == nil {
		return
	}
	s.Credits.IdentityObserved = true
	if IdentityOff() {
		s.Credits.IdentityComplete = s.Credits.Count == 0 && len(r.RateLimitResetCredit.Credits) == 0
		return
	}
	seen := map[string]*time.Time{}
	complete := true
	for index, c := range r.RateLimitResetCredit.Credits {
		if index >= 64 {
			s.Credits.Truncated = true
			complete = false
			break
		}
		if c.Status != "available" {
			continue
		}
		if c.ID == "" || len(c.ID) > 512 {
			complete = false
			continue
		}
		id := readerHash(cache, "codex-reset-card", c.ID)
		if len(id) != 64 {
			complete = false
			continue
		}
		var expiry *time.Time
		if c.ExpiresAt != nil {
			t := time.Unix(*c.ExpiresAt, 0).UTC()
			expiry = &t
		}
		if previous, ok := seen[id]; ok {
			if (previous == nil) != (expiry == nil) || previous != nil && !previous.Equal(*expiry) {
				complete = false
			}
			continue
		}
		seen[id] = expiry
	}
	ids := make([]string, 0, len(seen))
	for id := range seen {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		s.Credits.Items = append(s.Credits.Items, resetCardIdentity{ID: id, ExpiresAt: seen[id]})
	}
	s.Credits.IdentityComplete = complete && len(ids) == s.Credits.Count
}

// applyAccount merges only when an existing verified reference binds the local
// and runtime readings. Otherwise the runtime reading stands alone.

func applyAccount(r *Report, cache string, now time.Time, admissions ...consent.Admission) {
	admission := consent.Capture()
	if len(admissions) > 0 {
		admission = admissions[0]
	}
	if !admission.Allows("codex", consent.Runtime) {
		return
	}
	s := loadAccount(cache)
	if s != nil && !codexCaptureAllowed(admission, s) {
		return
	}
	if s != nil {
		if s.loginChanged(CodexLoginGeneration(CodexHome())) || s.AwaitingLoginWindows {
			// Session logs are unbound. An older log must not stand in while
			// the new login is still waiting for its first quota window.
			r.Accounts = slices.DeleteFunc(r.Accounts, func(a Account) bool { return a.Source == "codex" })
			r.Sources = slices.DeleteFunc(r.Sources, func(s SourceStatus) bool { return s.Source == "codex" })
			r.Sources = append(r.Sources, SourceStatus{Source: "codex-account", Status: "not_read_yet"})
			return
		}
		if s.LoginChangedAt != nil {
			r.Accounts = slices.DeleteFunc(r.Accounts, func(a Account) bool {
				return a.Source == "codex" && a.ObservedAt.Before(*s.LoginChangedAt)
			})
			for i := range r.Accounts {
				a := &r.Accounts[i]
				if a.Source == "codex" {
					a.Windows = slices.DeleteFunc(slices.Clone(a.Windows), func(w Window) bool {
						return w.ObservedAt.Before(*s.LoginChangedAt)
					})
				}
			}
		}
	}
	if s != nil && s.Withheld {
		account := Account{Source: toolid.Codex, ObservedAt: s.ObservedAt, Via: "codex-account"}
		if s.SubscriptionRef != "" && !IdentityOff() {
			account.Subscription = &Binding{Ref: s.SubscriptionRef, Status: "verified", Basis: "codex-account", ObservedAt: s.ObservedAt}
		}
		r.expiredAccounts = append(r.expiredAccounts, account)
		return
	}
	if s != nil && s.Status == toolcli.RuntimeMissing && now.Sub(s.ObservedAt) <= accountKeep && !s.ObservedAt.After(now) {
		r.Sources = append(r.Sources, SourceStatus{Source: "codex-account", Status: toolcli.RuntimeMissing, Reason: toolcli.RuntimeNextStep, ErrorCode: "runtime_missing"})
	}
	var failed *accountSnap
	if s != nil && s.Status != "ok" && !s.ObservedAt.After(now.Add(5*time.Minute)) {
		if s.Good != nil && !s.Good.ObservedAt.After(now) && codexCaptureAllowed(admission, s.Good) {
			failed, s = s, s.Good
		} else if s.UsageRead || s.Credits != nil {
			failed = s
			balance := *s
			balance.Status = "ok"
			s = &balance
		}
	}
	// failureSource names the failed refresh; shown says whether the retained windows are the ones shown.
	failureSource := func(shown bool) {
		if failed == nil || failed.Status == toolcli.RuntimeMissing {
			return
		}
		reason := "last refresh failed at " + failed.ObservedAt.UTC().Format(time.RFC3339)
		if shown {
			reason += "; showing the reading from " + s.ObservedAt.UTC().Format(time.RFC3339)
		} else {
			reason += "; the session-log reading is shown"
		}
		r.Sources = append(r.Sources, SourceStatus{Source: "codex-account", Status: "stale", ErrorCode: failed.failureCode(), Reason: reason})
	}
	// A recent failure with no usable retained reading (a first read that failed, or a retained
	// reading past accountKeep) still names its cause; runtime_missing is reported above.
	if failed == nil && s != nil && s.Status != "ok" && s.Status != toolcli.RuntimeMissing &&
		now.Sub(s.ObservedAt) <= accountKeep && !s.ObservedAt.After(now.Add(5*time.Minute)) {
		r.Sources = append(r.Sources, SourceStatus{Source: "codex-account", Status: "error", ErrorCode: s.failureCode(),
			Reason: "last refresh failed at " + s.ObservedAt.UTC().Format(time.RFC3339)})
	}
	if s == nil || s.Status != "ok" || s.ObservedAt.After(now.Add(5*time.Minute)) {
		return
	}
	revisionWindows := slices.Clone(s.Windows)
	current := *s
	expired := expiredQuotaWindows(s.Windows, s.ObservedAt, now, "", true)
	current.Windows = decideDisplay(displayReading{windows: s.Windows, lastGoodAt: s.ObservedAt},
		displayAttempt{}, now, displayBoundary{}).windows
	if failed != nil && failed.UsageRead {
		current.Usage, current.UsageRead = failed.Usage, true
		current.UsageRoute, current.UsageLoginGeneration = failed.UsageRoute, failed.UsageLoginGeneration
		current.UsageSubscriptionRef, current.UsageAdmission = failed.UsageSubscriptionRef, failed.UsageAdmission
	}
	if current.Usage != nil {
		usageRoute, usageStamp := current.UsageRoute, current.UsageAdmission
		if usageRoute == "" {
			usageRoute = current.Route
		}
		if usageStamp == nil {
			usageStamp = current.Admission
		}
		if !codexCaptureAllowed(admission, &accountSnap{Route: usageRoute, Admission: usageStamp}) {
			current.Usage, current.UsageRead = nil, false
		}
	}
	if current.Usage != nil {
		observedAt := current.Usage.ObservedAt
		if observedAt.IsZero() { // older snapshots used the account observation for this wallet
			observedAt = current.ObservedAt
			current.Usage.ObservedAt = observedAt
		}
		if observedAt.After(now) || !now.Before(observedAt.Add(accountKeep)) {
			current.Usage, current.UsageRead = nil, false
		}
	}
	freshWallet := current.UsageRead && current.Usage != nil
	if len(current.Windows) == 0 && !freshWallet && (failed != nil && !failed.UsageRead && failed.Credits == nil ||
		!now.Before(s.ObservedAt.Add(accountKeep))) {
		if failed != nil && now.Sub(failed.ObservedAt) <= accountKeep && failed.Status != toolcli.RuntimeMissing {
			reason := "last refresh failed at " + failed.ObservedAt.UTC().Format(time.RFC3339)
			r.Sources = append(r.Sources, SourceStatus{Source: "codex-account", Status: "error", ErrorCode: failed.failureCode(), Reason: reason})
			if len(revisionWindows) > 0 {
				var binding *Binding
				if s.SubscriptionRef != "" && !IdentityOff() {
					binding = &Binding{Ref: s.SubscriptionRef, Status: "verified", Basis: "codex-account", ObservedAt: s.ObservedAt}
				}
				r.RevisionAccounts = append(r.RevisionAccounts, Account{Source: "codex", Plan: s.Plan, ObservedAt: s.ObservedAt, Via: "codex-account", RevisionWindows: revisionWindows, Subscription: binding})
				r.RevisionSources = append(r.RevisionSources, SourceStatus{Source: "codex-account", Status: "stale", ErrorCode: failed.failureCode(),
					Reason: reason + "; showing the reading from " + s.ObservedAt.UTC().Format(time.RFC3339)})
				r.RevisionSources = append(r.RevisionSources, SourceStatus{Source: "codex", Status: "ok", Reason: "Codex account reading; no Codex log carries one"})
			}
		}
		if expired {
			var binding *Binding
			if s.SubscriptionRef != "" && !IdentityOff() {
				binding = &Binding{Ref: s.SubscriptionRef, Status: "verified", Basis: "codex-account", ObservedAt: s.ObservedAt}
			}
			r.expiredAccounts = append(r.expiredAccounts, Account{Source: "codex", Plan: s.Plan,
				ObservedAt: s.ObservedAt, Via: "codex-account", Subscription: binding, expiredQuotaReading: true})
		}
		return
	}
	s = &current
	// Owner decision (2026-11-06, G3-20 option B): while Codex's own live account reading is
	// available it is the only Codex account. Session logs carry no account, so they are not a
	// second source: no guessing which login wrote them, no joining, no second row. Only the
	// current session's harness (model, effort, allowance pool) carries over; the logs' plan,
	// windows and credits do not.
	// "Available" is CodexRuntimeAvailable, the predicate the scheduler uses to fall back to
	// local history (macrev2-602-2): not turned off, a successful admitted reading within
	// accountKeep, and at least one window not yet reset. Otherwise the session logs remain the
	// Codex reading, as before; the unusable runtime snapshot is only shown when there are no
	// logs at all.
	// G3-158: only session logs at least as new as the runtime reading stand in for it. A runtime
	// reading that is merely retained (its refresh failed) or past the freshness hour is still the
	// newest thing known; logs from days before it must not replace it (they showed 34% left for
	// a used-up week and dropped the plan name).
	live := CodexRuntimeAvailable(cache, admission, now)
	if !live {
		// Turned off, or no window of the runtime reading still in its cycle: the logs stand.
		newer := !off() && runtimeWindowCurrent(s.Windows, now)
		for _, candidate := range r.Accounts {
			if candidate.Source == "codex" && candidate.Via == "" && candidate.Subscription == nil && (!newer || (!candidate.ObservedAt.Before(s.ObservedAt) && logsCoverRuntimeWindows(candidate, s.Windows, now))) {
				failureSource(false) // the session-log reading wins; the retained windows are not merged
				// Keep an independently observed wallet visible without binding it to
				// the unbound session-log account that supplies the quota windows.
				if current.UsageRead && current.Usage != nil {
					r.Accounts = append(r.Accounts, Account{Source: "codex", Plan: current.Plan, ObservedAt: current.Usage.ObservedAt,
						Credits: current.Usage, Via: "codex-account"})
				}
				return
			}
		}
	}
	failureSource(true)
	var harness *Harness
	pool := ""
	hadLocal := false
	kept := r.Accounts[:0]
	for _, candidate := range r.Accounts {
		if candidate.Source == "codex" && candidate.Via == "" && candidate.Subscription == nil {
			hadLocal = true
			if harness == nil && candidate.Harness != nil {
				harness, pool = candidate.Harness, candidate.Pool
			}
			continue
		}
		kept = append(kept, candidate)
	}
	r.Accounts = kept
	var a *Account
	for i := range r.Accounts {
		candidate := &r.Accounts[i]
		if candidate.Source == "codex" {
			hadLocal = true
		}
		// A provider name is not an account binding. Without matching verified
		// references, keep the local and runtime readings separate.
		if candidate.Source == "codex" && !IdentityOff() && s.SubscriptionRef != "" &&
			candidate.Subscription != nil && candidate.Subscription.Status == "verified" &&
			candidate.Subscription.Ref == s.SubscriptionRef {
			a = candidate

			break
		}
	}
	if a == nil {
		r.Accounts = append(r.Accounts, Account{Source: "codex", Plan: s.Plan, ObservedAt: s.ObservedAt, Windows: []Window{}, RevisionWindows: slices.Clone(revisionWindows)})
		a = &r.Accounts[len(r.Accounts)-1]
		if !hadLocal {
			for i := range r.Sources {
				if r.Sources[i].Source == "codex" {
					r.Sources[i] = SourceStatus{Source: "codex", Status: "ok", Reason: "Codex account reading; no Codex log carries one"}
				}
			}
		}
	}
	if s.Plan != "" && a.Plan != "" && s.Plan != a.Plan && s.ObservedAt.After(a.ObservedAt) {
		a.Windows = []Window{} // the account changed plan since the logs were written
	}
	// An older runtime reading of a different plan says nothing about the newer plan's
	// windows: none of them is merged or fills a gap (macrevb-602-3).
	olderPlan := s.Plan != "" && a.Plan != "" && s.Plan != a.Plan && s.ObservedAt.Before(a.ObservedAt)
	if s.Plan != "" && (a.Plan == "" || !s.ObservedAt.Before(a.ObservedAt)) {
		a.Plan = s.Plan // an older runtime reading never undoes a newer plan (an upgrade)
	}
	if a.Harness == nil && harness != nil {
		a.Harness, a.Pool = harness, pool
	}
	if a.RevisionWindows == nil {
		a.RevisionWindows = slices.Clone(a.Windows)
	}
	for _, w := range revisionWindows {
		found := false
		for i := range a.RevisionWindows {
			x := &a.RevisionWindows[i]
			if x.Kind == w.Kind && x.WindowMinutes == w.WindowMinutes && x.Limit == w.Limit {
				found = true
				if w.ObservedAt.After(x.ObservedAt) {
					*x = withHistory(w, *x)
				} else {
					*x = withHistory(*x, w)
				}
			}
		}
		if !found {
			a.RevisionWindows = append(a.RevisionWindows, w)
		}
	}
	for _, w := range s.Windows {
		if olderPlan {
			break
		}
		w.Origin, w.savedLogin = "runtime", codexSavedLoginSnap(s)
		w.scopedCodexRuntime = !w.savedLogin
		found := false
		for i := range a.Windows {
			x := &a.Windows[i]
			if x.Kind == w.Kind && x.WindowMinutes == w.WindowMinutes && x.Limit == w.Limit {
				found = true
				if w.ObservedAt.After(x.ObservedAt) {
					*x = withHistory(w, *x)
				} else {
					*x = withHistory(*x, w)
				}
			}
		}
		if !found {
			a.Windows = append(a.Windows, w)
		}
	}
	if s.ObservedAt.After(a.ObservedAt) {
		a.ObservedAt = s.ObservedAt
	}
	if !olderPlan && failed == nil {
		a.ResetReadings = s.ResetReadings
	}
	a.Via = "codex-account"
	a.expiredQuotaReading = a.expiredQuotaReading || (!olderPlan && expiredQuotaWindows(revisionWindows, s.ObservedAt, now, a.Pool, true))
	a.ReportedModels = s.ReportedModels
	if failed != nil && !a.ObservedAt.After(s.ObservedAt) {
		a.retained = true // the newest reading of this row is the retained one
	}
	if s.SubscriptionRef != "" && !IdentityOff() {
		a.Subscription = &Binding{Ref: s.SubscriptionRef, Status: "verified", Basis: "codex-account", ObservedAt: s.ObservedAt}
	}
	if len(revisionWindows) > 0 {
		preserved := *a
		preserved.Windows = nil
		preserved.RevisionWindows = slices.Clone(revisionWindows)
		r.RevisionAccounts = append(r.RevisionAccounts, preserved)
	}
	balanceAt := s.ObservedAt
	if s.Usage != nil {
		balanceAt = s.Usage.ObservedAt
	} else if failed != nil && failed.UsageRead {
		balanceAt = failed.ObservedAt
	}
	if s.UsageRead && (a.Credits == nil || !balanceAt.Before(a.Credits.ObservedAt)) {
		a.Credits = s.Usage // the newer say wins, "none" included
	}
	if c := s.Credits; c != nil {
		if !c.countPresent {
			a.ResetCards = &rows.ResetCards{State: rows.ResetCardUnknown, Sources: []rows.ResetCardSource{}}
			return
		}
		if c.Count > 0 {
			a.Cards = append(a.Cards, creditCards(c.Count, c.Expiries)...)
		}
		if !c.IdentityObserved {
			a.ResetCards = &rows.ResetCards{State: rows.ResetCardUnknown, Sources: []rows.ResetCardSource{}}
			return
		}
		count := c.Count
		facts := &rows.ResetCards{State: "partial", Count: &count, Truncated: c.Truncated,
			Sources: []rows.ResetCardSource{{Source: "codex-account", ObservedAt: s.ObservedAt.UTC()}}}
		if c.IdentityComplete {
			facts.State = "complete"
		}
		for _, item := range c.Items {
			facts.Items = append(facts.Items, rows.ResetCardItem{ID: item.ID, ExpiresAt: item.ExpiresAt})
		}
		if c.IdentityComplete && len(c.Items) > 0 {
			allExpiring := true
			for _, item := range c.Items {
				if item.ExpiresAt == nil || !item.ExpiresAt.After(now) {
					allExpiring = false
					break
				}
				if facts.EarliestExpiresAt == nil || item.ExpiresAt.Before(*facts.EarliestExpiresAt) {
					facts.EarliestExpiresAt = item.ExpiresAt
				}
			}
			if !allExpiring {
				facts.EarliestExpiresAt = nil
			}
		}
		a.ResetCards = facts
	}
}

// creditCards: Codex reset credits restore every window ("full"). Credits sharing an expiry are
// one card; credits without details are counted with an unknown expiry.
func creditCards(count int, expiries []*time.Time) []Card {
	var cards []Card
	byTime := map[time.Time]int{}
	never := 0
	for _, t := range expiries {
		if t == nil {
			never++
		} else {
			byTime[*t]++
		}
	}
	times := make([]time.Time, 0, len(byTime))
	for t := range byTime {
		times = append(times, t)
	}
	sort.Slice(times, func(i, j int) bool { return times[i].Before(times[j]) })
	listed := never
	for _, t := range times {
		n, at := byTime[t], t
		listed += n
		cards = append(cards, Card{Kind: "full", Count: &n, ExpiresAt: &at})
	}
	if rest := count - listed + never; rest > 0 {
		cards = append(cards, Card{Kind: "full", Count: &rest})
	}
	return cards
}

// The independent attempt file survives Forget and is checked inside the
// existing provider lock by explicit CLI and app-server refreshes alike.
func codexRefreshNext(cache string) (time.Time, error) {
	budget, err := readReaderAttempt(cache, "codex")
	if err != nil {
		return time.Time{}, err
	}
	next := budget.NextAttemptAt
	state, _ := consent.Current()
	if snapshot := loadCurrentAccount(cache, state); snapshot != nil {
		wait := AccountEvery
		if snapshot.Status != "ok" {
			wait = accountFailureWait(snapshot)
		}
		until := snapshot.ObservedAt.Add(wait)
		// A previous version saved a longer local backoff for this same failed read.
		if snapshot.retryOnAccountInterval() &&
			budget.AttemptAt != nil && budget.AttemptAt.Equal(snapshot.ObservedAt) && budget.ServerUntil == nil {
			next = until
		}
		if until.After(next) {
			next = until
		}
	} else if loadAccount(cache) != nil {
		next = time.Time{} // snapshot and schedule both predate the present grant (G3-36)
	} else if _, status := readBounded(accountPath(cache), 256<<10); status != "missing" {
		return next, errors.New("reader budget unavailable")
	}
	return next, nil
}

// rateLimitsFromErrorBody reads the usage response that Codex quotes after "body=" in a failed
// account/rateLimits/read (ChatGPT's wham/usage shape, whamMainSnapshot). MATCH of CodexBar
// a26ca57b5 (MIT), UsageFetcher.swift recoverUsageFromRPCError and extractJSONObject.
func rateLimitsFromErrorBody(message string, now time.Time) *rlSnapshot {
	body := jsonObjectAfter(message, "body=")
	if body == "" {
		return nil
	}
	return whamMainSnapshot([]byte(body), now)
}

// whamRateLimit is the rate_limit object of ChatGPT's wham/usage response.
type whamRateLimit struct {
	codexIndividualLimit
	Primary   json.RawMessage `json:"primary_window"`
	Secondary json.RawMessage `json:"secondary_window"`
}

// whamMainSnapshot reads the main Codex allowance of a wham/usage response (plan_type,
// rate_limit.primary_window and secondary_window, credits), both the body Codex quotes in a failed
// RPC and the OAuth read's own answer (codex_oauth.go). A malformed 5h window, or no window at all,
// gives no reading. Only plan, windows and credits are taken; e-mail and ids are not decoded.
func whamMainSnapshot(body []byte, now time.Time) *rlSnapshot {
	return whamUsageSnapshot(body, now, false)
}

func whamUsageSnapshot(body []byte, now time.Time, savedLogin bool) *rlSnapshot {
	var b struct {
		codexIndividualLimit
		PlanType  *string        `json:"plan_type"`
		RateLimit *whamRateLimit `json:"rate_limit"`
		Credits   *struct {
			HasCredits bool            `json:"has_credits"`
			Unlimited  bool            `json:"unlimited"`
			Balance    json.RawMessage `json:"balance"`
		} `json:"credits"`
		SpendControl json.RawMessage `json:"spend_control"`
		ReachedType  json.RawMessage `json:"rate_limit_reached_type"`
	}
	if json.Unmarshal(body, &b) != nil {
		return nil
	}
	limit := "codex"
	snap := whamSnapshot(b.RateLimit, limit, now)
	if snap == nil && !savedLogin {
		return nil
	}
	// The account's spent markers sit beside rate_limit; they mark its group.
	var spend struct {
		codexIndividualLimit
		Reached json.RawMessage `json:"reached"`
	}
	_ = json.Unmarshal(b.SpendControl, &spend) // another shape marks nothing
	monthly := b.raw()
	if monthly == nil && b.RateLimit != nil {
		monthly = b.RateLimit.raw()
	}
	if monthly == nil {
		monthly = spend.raw()
	}
	if snap == nil {
		// A monthly cap can stand alone only when both interval windows are absent.
		// Keep the existing balance-only path independent of the cap.
		if b.Credits == nil {
			if b.RateLimit != nil && (!whamWindowAbsent(b.RateLimit.Primary) || !whamWindowAbsent(b.RateLimit.Secondary)) {
				return nil
			}
			if _, ok := codexMonthlyWindow(monthly, now); !ok {
				return nil
			}
		}
		snap = &rlSnapshot{LimitID: &limit}
	}
	snap.PlanType = b.PlanType
	snap.IndividualLimit = monthly
	snap.SpendControlReached, snap.RateLimitReachedType = spend.Reached, b.ReachedType
	if c := b.Credits; c != nil {
		snap.Credits = &rlCredits{HasCredits: c.HasCredits, Unlimited: c.Unlimited, Balance: c.Balance}
	}
	return snap
}

// whamSnapshot turns one wham/usage rate_limit object into the app-server's snapshot shape.
func whamSnapshot(rl *whamRateLimit, limit string, now time.Time) *rlSnapshot {
	if rl == nil {
		return nil
	}
	primary, primaryOK := whamWindow(rl.Primary, now)
	secondary, _ := whamWindow(rl.Secondary, now) // a malformed weekly window is dropped; the 5h window stands
	if !primaryOK || (primary == nil && secondary == nil) {
		return nil
	}
	return &rlSnapshot{LimitID: &limit, Primary: primary, Secondary: secondary}
}

func whamWindowAbsent(raw json.RawMessage) bool {
	return len(raw) == 0 || string(raw) == "null"
}

// whamWindow reads one wham/usage window: nil, true for an absent window; nil, false for a malformed one.
func whamWindow(raw json.RawMessage, now time.Time) (*rlWindow, bool) {
	if whamWindowAbsent(raw) {
		return nil, true
	}
	var w struct {
		UsedPercent        *float64 `json:"used_percent"`
		LimitWindowSeconds *int     `json:"limit_window_seconds"`
		ResetAt            *int64   `json:"reset_at"`
		ResetAfterSeconds  *int64   `json:"reset_after_seconds"`
	}
	if json.Unmarshal(raw, &w) != nil || w.UsedPercent == nil || finite(w.UsedPercent, 0, 100) == nil || w.LimitWindowSeconds == nil || *w.LimitWindowSeconds < 60 {
		return nil, false
	}
	minutes := *w.LimitWindowSeconds / 60
	out := &rlWindow{UsedPercent: w.UsedPercent, WindowDurationMins: &minutes}
	const maxJSONUnix = 253402300799 // 9999-12-31T23:59:59Z
	switch {
	case w.ResetAt != nil && *w.ResetAt > 0:
		if *w.ResetAt > maxJSONUnix {
			return nil, false
		}
		out.ResetsAt = w.ResetAt
	case w.ResetAfterSeconds != nil && *w.ResetAfterSeconds >= 0:
		if *w.ResetAfterSeconds > maxJSONUnix-now.Unix() {
			return nil, false
		}
		at := now.Unix() + *w.ResetAfterSeconds
		out.ResetsAt = &at
	}
	return out, true
}

// jsonObjectAfter returns the first balanced JSON object after marker in text, or "".
func jsonObjectAfter(text, marker string) string {
	i := strings.Index(text, marker)
	if i < 0 {
		return ""
	}
	rest := text[i+len(marker):]
	start := strings.IndexByte(rest, '{')
	if start < 0 {
		return ""
	}
	depth, inString, escaped := 0, false, false
	for j := start; j < len(rest); j++ {
		c := rest[j]
		if inString {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return rest[start : j+1]
			}
		}
	}
	return ""
}
