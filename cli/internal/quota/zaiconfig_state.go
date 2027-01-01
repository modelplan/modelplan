package quota

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ZaiConfigAccess is CLIJIT's fail-closed admission seam. Explicit configured
// keys are allowed in Passive mode. No credential-store import is performed.
type ZaiConfigAccess struct {
	Admission      *consent.CaptureStamp
	CaptureAllowed func(*consent.CaptureStamp) bool
	StillValid     func() bool
	Publish        func(func() error) error
	Allowed        bool
	Denied         bool
	Privacy        string
	// An opaque keyed generation changed after login changes or Settings Retry.
	// Never pass a token, account ID or path.
	LoginGeneration string
	// RereadOnMove (b8-owner-61): ZCode's own routes (sign-in, provider file) read at once when the
	// generation moved since the last attempt; other configured sources keep their floor.
	RereadOnMove bool
	// SignedInAgain: the sign-in store was written after the last failed read, which releases an
	// expired login for one automatic read (#3219).
	SignedInAgain bool
}

// zaiConfigAfterAdmission is a test seam: it runs right after a read's final admission check.
var zaiConfigAfterAdmission func()

type zaiConfigAccessKey struct{}

func WithZaiConfigAccess(ctx context.Context, access ZaiConfigAccess) context.Context {
	return context.WithValue(ctx, zaiConfigAccessKey{}, access)
}

// ZaiConfigResult keeps availability, freshness and beta independent. CLIJIT must
// project these alongside the legacy account DTO. No membership is inferred.
type ZaiConfigResult struct {
	ErrorCode     string    `json:"errorCode,omitempty"`
	Availability  string    `json:"availability"`
	Freshness     string    `json:"freshness"`
	Confidence    string    `json:"confidence"`
	Beta          bool      `json:"beta"`
	NextStep      string    `json:"nextStep"`
	ObservedAt    time.Time `json:"observedAt,omitempty"`
	NextAttemptAt time.Time `json:"nextAttemptAt,omitempty"`
	Reading       *Account  `json:"reading,omitempty"`
	refresh       *ZaiRefreshDiagnostic
	authHeld      bool
}
type zaiConfigState struct {
	ErrorCode       string    `json:"errorCode,omitempty"`
	SchemaVersion   int       `json:"schemaVersion"`
	AttemptAt       time.Time `json:"attemptAt"`
	NextAt          time.Time `json:"nextAt"`
	Failures        int       `json:"failures"`
	Availability    string    `json:"availability"`
	LoginGeneration string    `json:"loginGeneration,omitempty"`
	// AttemptGeneration: the route generation the latest attempt was admitted under (before a sign-in
	// read files its result under the account it opened). A different current generation makes a
	// read due at once (b8-owner-61, zcodeGenerationRetryDue).
	AttemptGeneration string `json:"attemptGeneration,omitempty"`
	// AttemptRoute: the configured route AttemptAt was made for (zaiSelectedSource); "" for an earlier version.
	AttemptRoute   string                `json:"attemptRoute,omitempty"`
	GoodGeneration string                `json:"goodGeneration,omitempty"`
	Good           *nativeCacheEntry     `json:"lastGood,omitempty"`
	Refresh        *ZaiRefreshDiagnostic `json:"refresh,omitempty"`
}

// A supplied generation permits an authentication hold until a proven tool
// state change or Settings Retry. Legacy dispatch retries after backoff.
func (s zaiConfigState) authenticationHeld(generation string) bool {
	return s.Availability == "expired_login" && generation != "" && s.LoginGeneration == generation
}

func zaiConfigStatePath(cache string) string {
	return filepath.Join(cache, "observed", "zai-config-v1.json")
}
func loadZaiConfigState(cache string) zaiConfigState {
	var s zaiConfigState
	b, status := readBounded(zaiConfigStatePath(cache), 128<<10)
	if status != "" || json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return zaiConfigState{SchemaVersion: 1}
	}
	return s
}

// lastAttempt and deadline are what this state holds the next read back with: both zero when the read
// that recorded them gave its reservation back (readinglease.go), as readerState.deadline. AttemptAt
// itself stays for display.
func (s zaiConfigState) lastAttempt(cache string) time.Time {
	if readingReleased(cache, toolid.Zai, s.AttemptAt) {
		return time.Time{}
	}
	return s.AttemptAt
}

func (s zaiConfigState) deadline(cache string) time.Time {
	if readingReleased(cache, toolid.Zai, s.AttemptAt) {
		return time.Time{}
	}
	return s.NextAt
}

func saveZaiConfigState(cache string, s zaiConfigState) bool {
	path := zaiConfigStatePath(cache)
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return false
	}
	b, err := json.Marshal(s)
	return err == nil && writeAtomic(path, append(b, '\n')) == nil
}
func zaiConfigNext(state string) string {
	switch state {
	case "ok":
		return "Refresh when needed and allowed"
	case "not_detected":
		return "Open the configured tool to review its GLM connection"
	case "denied":
		return "Retry ZaiConfig in Settings"
	case "expired_login":
		return "Open the configured tool to refresh its GLM key"
	case "not_supported_yet":
		return "Review the selected GLM provider endpoint and login type"
	case "consent_required", "privacy_blocked", "off":
		return "Review ZaiConfig consent and privacy settings"
	case "stale", "rate_limited":
		return "Wait until the next eligible ZaiConfig read"
	case "keychain":
		return "Allow Keychain for ZCode in Settings"
	default:
		return "Check ZaiConfig connectivity and wait until the next eligible read"
	}
}

// zaiConfigScope: the consent scope a ZaiConfig reading is captured under. ZCode's sign-in has its
// own (D369); every configured key shares the GLM key scope.
func zaiConfigScope(ctx context.Context) string {
	if source, ok := ctx.Value(zaiConfigSourceKey{}).(ZaiConfigSource); ok && source.Tool == zcodeLoginTool {
		return consent.ScopeZaiAccountUsageSavedLogin
	}
	return consent.ScopeZaiAccountUsageAPIKey
}

func zaiConfigAdmission(ctx context.Context) (ZaiConfigAccess, string) {
	a, ok := ctx.Value(zaiConfigAccessKey{}).(ZaiConfigAccess)
	if !ok {
		a.Allowed = false
	}
	if a.LoginGeneration != "" {
		decoded, err := hex.DecodeString(a.LoginGeneration)
		if err != nil || len(decoded) != 32 {
			return a, "privacy_blocked"
		}
	}
	if a.StillValid != nil && !a.StillValid() {
		return a, "consent_required"
	}
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("MODELPLAN_READERS")))
	switch {
	case mode == "off" || a.Privacy == "off":
		return a, "off"
	case a.Denied:
		return a, "denied"
	case !a.Allowed:
		return a, "consent_required"

	case mode != "" && mode != "automatic" && mode != "passive":
		return a, "privacy_blocked"
	}
	return a, ""
}

// zaiReadAdmitted asks the read's live grant, if it carries one, immediately before a credential file is opened.
func zaiReadAdmitted(ctx context.Context) bool {
	a, ok := ctx.Value(zaiConfigAccessKey{}).(ZaiConfigAccess)
	return !ok || a.StillValid == nil || a.StillValid()
}

// ReadZaiConfigCache does no detection, subprocess or credential I/O. Expired
// windows disappear without changing the original capture time or stored read.
func ReadZaiConfigCache(ctx context.Context, cache string, now time.Time) ZaiConfigResult {
	r := ZaiConfigResult{Beta: true, Confidence: "exact", Freshness: "unknown"}
	access, blocked := zaiConfigAdmission(ctx)
	if blocked != "" {
		r.Availability = blocked
		r.NextStep = zaiConfigNext(blocked)
		return r
	}
	s := loadZaiConfigState(cache)
	if s.Good != nil && !typedCaptureAllowed(s.Good.Admission, zaiConfigScope(ctx), access.CaptureAllowed) {
		s.Good = nil
	}
	r.Availability = s.Availability
	if r.Availability == "" || s.LoginGeneration != access.LoginGeneration {
		r.Availability = "stale"
	}
	if s.LoginGeneration == access.LoginGeneration {
		r.refresh = s.Refresh
	}
	if r.Availability != "ok" && r.Availability == s.Availability && s.ErrorCode != "" {
		r.ErrorCode = ReaderErrorCode(s.ErrorCode)
	}
	r.NextAttemptAt = s.deadline(cache)
	r.authHeld = s.authenticationHeld(access.LoginGeneration)
	// A last-good reading belongs only to its capture generation. Cache-only
	// requests for a new generation must not expose the preceding login's quota.
	// Older unbound cache entries remain usable only by the legacy empty scope.
	if s.Good != nil && s.GoodGeneration != access.LoginGeneration {
		if r.Availability == "ok" {
			r.Availability = "stale"
		}
		r.NextStep = zaiConfigNext(r.Availability)
		return r
	}
	r.NextStep = zaiConfigNext(r.Availability)
	if s.Good != nil && !s.Good.ObservedAt.IsZero() && !s.Good.ObservedAt.After(now) {
		r.ObservedAt = s.Good.ObservedAt
		current := decideDisplay(displayReading{windows: s.Good.Windows, lastGoodAt: r.ObservedAt},
			displayAttempt{}, now, displayBoundary{})
		a := Account{Source: "native:zai", ObservedAt: r.ObservedAt, Via: "native", Windows: current.windows}
		r.Freshness = "fresh"
		if r.Availability != "ok" || now.Sub(r.ObservedAt) > staleAfter || len(a.Windows) == 0 {
			r.Freshness = "stale"
			a.Stale = true
		}
		r.Reading = &a
	}
	return r
}
func zaiConfigCachedEntry(s zaiConfigState, now time.Time, generation string) nativeCacheEntry {
	return zaiConfigCachedEntryScope(s, now, generation, consent.ScopeZaiAccountUsageAPIKey)
}
func zaiConfigCachedEntryScope(s zaiConfigState, now time.Time, generation, scope string) nativeCacheEntry {
	if s.Good != nil && !typedCaptureAllowed(s.Good.Admission, scope, nil) {
		s.Good = nil
	}
	availability := s.Availability
	if s.LoginGeneration != generation {
		availability = "stale"
	}
	if s.Good != nil && s.GoodGeneration != generation {
		if availability == "ok" {
			availability = "stale"
		}
		return nativeCacheEntry{Status: "error", ErrorCode: s.ErrorCode, ObservedAt: now.UTC(), Error: zaiConfigNext(availability)}
	}
	if s.Good == nil {
		return nativeCacheEntry{Status: "error", ErrorCode: s.ErrorCode, ObservedAt: now.UTC(), Error: zaiConfigNext(s.Availability)}
	}
	e := *s.Good
	if scope == consent.ScopeZaiAccountUsageSavedLogin {
		e.ZCodeLoginGeneration = s.GoodGeneration
	}
	// The native dispatcher must receive the latest attempt's availability,
	// independently of the retained historical payload. It persists this error
	// in native.json, so RefreshNative -> Read cannot call a failed source ok.
	if availability != "ok" {
		e.Status = "error"
		e.ErrorCode = s.ErrorCode
		e.Error = zaiConfigNext(availability)
	}
	e.expiredQuotaReading = expiredQuotaWindows(e.Windows, e.ObservedAt, now, "", true)
	e.Windows = decideDisplay(displayReading{windows: e.Windows, lastGoodAt: e.ObservedAt},
		displayAttempt{}, now, displayBoundary{}).windows
	return e
}

// In-process time.Time values retain their monotonic component; persisted wall
// gates cover restart and rollback. Never reset this gate on consent changes.
// zaiManualFloor spaces the reads of a user-asked refresh of the ZCode sign-in route.
const zaiManualFloor = 30 * time.Second

var zaiConfigAttempts sync.Map

// zaiDeferredPath (b15-owner-1, macrev2-1794-1/2): a user-asked refresh of an admitted ZCode/GLM route
// that did not read (another read held the lock, or the attempt budget held it) notes the deferral
// here, never in the reading cache. A refresh without the provider lock must not rewrite
// zai-config-v1.json: a read completing meanwhile would lose its reading, availability and generation
// (D692 last-good retention).
func zaiDeferredPath(cache string) string {
	return filepath.Join(cache, "observed", "zai-deferred.json")
}

// zaiDeferredBeforeWrite is a test seam for a read finishing during the note write.
var zaiDeferredBeforeWrite func()

// noteZaiDeferredRefresh records that a user-asked refresh was deferred, so doctor names a cause
// instead of "not read". It writes only its own small file and never touches the reading cache or
// the attempt reservation. The note carries a fixed source and time.
func noteZaiDeferredRefresh(ctx context.Context, cache, source string, now time.Time) {
	if !(IsManualRefresh(ctx) || deferralNoted(ctx)) || cache == "" {
		return
	}
	if zaiDeferredBeforeWrite != nil {
		zaiDeferredBeforeWrite()
	}
	path := zaiDeferredPath(cache)
	if os.MkdirAll(filepath.Dir(path), 0o700) != nil {
		return
	}
	b, _ := json.Marshal(struct {
		SchemaVersion int       `json:"schemaVersion"`
		Source        string    `json:"source"`
		At            time.Time `json:"at"`
	}{1, source, now.UTC()})
	_ = writeAtomic(path, append(b, '\n'))
}

// zaiDeferredAt is the time of the recorded deferral note, zero when there is none.
func zaiDeferredAt(cache, source string) time.Time {
	b, status := readBounded(zaiDeferredPath(cache), 4096)
	if status != "" {
		return time.Time{}
	}
	var n struct {
		Source string    `json:"source"`
		At     time.Time `json:"at"`
	}
	if json.Unmarshal(b, &n) != nil || n.Source != "" && n.Source != source {
		return time.Time{}
	}
	return n.At
}

func collectZaiConfig(ctx context.Context, _ *http.Client, cache string, now time.Time) (result nativeCacheEntry) {
	access, blocked := zaiConfigAdmission(ctx)
	source := zaiProviderFile
	if zaiConfigScope(ctx) == consent.ScopeZaiAccountUsageSavedLogin {
		source = zaiSavedLogin
	}
	if access.Admission == nil {
		state, _ := consent.Current()
		access.Admission = state.CaptureStamp(zaiConfigScope(ctx))
	}
	if blocked != "" {
		return nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: zaiConfigNext(blocked)}
	}
	if cache == "" {
		return nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: "ZaiConfig cache unavailable"}
	}
	unlock, ok := lockFile(filepath.Join(cache, "observed", "zai.lock"), time.Now(), 2*nativeTimeout)
	if !ok {
		// Without the lock nothing is written to the reading cache (macrev2-1794-1).
		noteZaiDeferredRefresh(ctx, cache, source, now)
		return zaiConfigCachedEntryScope(loadZaiConfigState(cache), now, access.LoginGeneration, zaiConfigScope(ctx))
	}
	defer unlock()
	s := loadZaiConfigState(cache)
	// b8-owner-61 (2): a moved route generation (a token reseal, a provider-file rewrite) is read at
	// once, at most once a minute, to settle which account the files name now.
	attempted := s.AttemptGeneration
	if attempted == "" {
		attempted = s.LoginGeneration
	}
	moved := access.RereadOnMove && access.LoginGeneration != "" && attempted != "" && attempted != access.LoginGeneration
	standalone := currentReaderAttempt(ctx) == nil
	var lease *readingLease
	if standalone {
		budget, err := readReaderAttempt(cache, "zai")
		local := laterRefreshTime(s.deadline(cache), s.lastAttempt(cache).Add(5*time.Minute))
		if moved {
			local = s.lastAttempt(cache).Add(zcodeGenerationRetryFloor)
		}
		if last, ok := zaiConfigAttempts.Load(cache); ok && s.AttemptAt.Before(last.(time.Time)) {
			s.AttemptAt = last.(time.Time)
		}
		if err != nil || now.Before(budget.deadline(local, s.lastAttempt(cache), s.ErrorCode, IsManualRefresh(ctx))) {
			noteZaiDeferredRefresh(ctx, cache, source, now)
			return zaiConfigCachedEntryScope(s, now, access.LoginGeneration, zaiConfigScope(ctx))
		}
		lease = leaseReading(cache, "zai", now)
		ctx, err = startReaderAttempt(ctx, cache, "zai", source, now, now.Add(5*time.Minute))
		if err != nil {
			return nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: "ZaiConfig attempt gate unavailable"}
		}
		lease.hold()
	}
	// Every exit below settles the read here, under the provider lock; readingEnd.keeps decides. Inside a
	// native round the lease is the round's own (settleReadings), so a discarded read hands its end over.
	ctx, sent := trackReadingDispatch(ctx)
	var end readingEnd
	undo := func() {}
	defer func() {
		_, blocked := zaiConfigAdmission(ctx)
		end.consentChanged = blocked != ""
		end.unsent = !end.published && !sent.Load() && (end.consentChanged || ctx.Err() != nil)
		if end.unsent {
			undo()
		}
		lease.settle(end)
		if end.consentChanged && !end.published {
			result.discarded = &end
		}
	}()

	if !IsManualRefresh(ctx) && !access.SignedInAgain && s.authenticationHeld(access.LoginGeneration) {
		return zaiConfigCachedEntryScope(s, now, access.LoginGeneration, zaiConfigScope(ctx))
	}
	s.AttemptAt = now.UTC()
	s.NextAt = now.Add(5 * time.Minute).UTC()
	s.AttemptGeneration = access.LoginGeneration
	s.AttemptRoute = source
	undo = restoreUnsentCheckpoint(zaiConfigStatePath(cache), 128<<10, &zaiConfigAttempts, cache, now, s)
	if !publishReaderCache(access.Publish, func() bool { return saveZaiConfigState(cache, s) }) {
		return nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: "ZaiConfig attempt gate unavailable"}
	}
	zaiConfigAttempts.Store(cache, now)
	readCtx, observation := observeZaiRead(ctx)
	e, key := fetchZaiConfigKey(readCtx, nativeClient, now)
	attempt := currentReaderAttempt(ctx)
	end.serverWait = e.ErrorCode == "http_429" || attempt != nil && attempt.serverUntil.After(now)
	end.failed = e.Status != "ok" && e.ErrorCode != "consent_required" && !errors.Is(ctx.Err(), context.Canceled)
	// CLIJIT cancels in-flight reads on revocation. Never republish their result.
	if _, blocked := zaiConfigAdmission(ctx); ctx.Err() != nil || blocked != "" {
		reason := runtimeReadStopReason(ctx, blocked)
		code := reason
		if sent.Load() && blocked != "" {
			code = ""
		}
		return nativeCacheEntry{Status: "error", ErrorCode: code, ObservedAt: now.UTC(), Error: zaiConfigNext(reason)}
	}
	if zaiConfigAfterAdmission != nil {
		zaiConfigAfterAdmission()
	}
	// ZCode's sign-in route (macrev2-1284-5): the result is filed under the account the read itself
	// opened, never under whatever the files say by now. A read that opened another account than
	// the one this attempt was admitted for publishes nothing.
	if e.zcodeMismatch {
		return nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: zaiConfigNext("consent_required")}
	}
	if e.zcodeGeneration != "" {
		access.LoginGeneration = e.zcodeGeneration
		s.LoginGeneration = e.zcodeGeneration
		// macrevb-1413-6: the read settled the generation it was admitted under (an unresolved sealed
		// store now names its account); the attempt counts for that generation, so no extra read follows.
		s.AttemptGeneration = e.zcodeGeneration
	}
	s.LoginGeneration = access.LoginGeneration
	s.Refresh = observation.result(e, source, now)
	var old nativeCacheEntry
	if s.Good != nil {
		old = *s.Good
	}
	sameAccount := s.GoodGeneration == access.LoginGeneration
	if key != "" && old.SubscriptionRef != "" && !IdentityOff() {
		ref := lookupSubscription(cache, "api-key:zai", key)
		sameAccount = ref == old.SubscriptionRef
	}
	if e.Status == "ok" {
		e.Admission = access.Admission
		if key != "" && !IdentityOff() {
			e.SubscriptionRef = assignSubscription(cache, "api-key:zai", key, now) // a key is one subscription
		} else if key == "" && e.zcodeAccount != "" && !IdentityOff() {
			// D632 (owner 2026-12-08): ZCode's QR-code sign-in gets a local reference like the other
			// routes. Its basis is the keyed account stamp the read resolved, never a credential.
			e.SubscriptionRef = assignSubscription(cache, zcodeLoginBasis, e.zcodeAccount, now)
		}
	}
	oldAllowed := typedCaptureAllowed(old.Admission, zaiConfigScope(ctx), access.CaptureAllowed)
	decision := decideNativeWindows(old, e, now, displayBoundary{
		accountChanged: !sameAccount || !oldAllowed,
	})
	if e.Withheld {
		decision = e // nothing of an earlier reading stays with a hidden account
	}
	switch {
	case e.Status == "ok":
		s.Good, s.GoodGeneration = &decision, access.LoginGeneration
	case len(decision.Windows) > 0:
		old.Windows = decision.Windows
		s.Good, s.GoodGeneration = &old, access.LoginGeneration
	case sameAccount || !oldAllowed:
		s.Good, s.GoodGeneration = nil, ""
	}
	if e.Status == "ok" {
		s.Failures = 0
		s.Availability = "ok"
		s.ErrorCode = ""
		s.NextAt = now.Add(10 * time.Minute).UTC()
	} else {
		s.ErrorCode = ReaderErrorCode(e.ErrorCode)
		s.Failures = min(s.Failures+1, 4)
		wait := time.Duration(10*(1<<(s.Failures-1))) * time.Minute
		if s.Failures == 4 {
			wait = time.Hour
		}
		if e.ErrorCode == zaiNoLimitsCode {
			// b10-owner-146: an empty answer is not an outage. The kept reading shows stale and the next read
			// comes at the normal cadence; the native dispatcher sees the code and does the same.
			s.ErrorCode, s.Failures, wait = zaiNoLimitsCode, 0, zaiEmptyRetry
		}
		s.NextAt = now.Add(wait).UTC()
		s.Availability = "upstream_changed"
		for _, state := range []string{"not_detected", "expired_login", "not_supported_yet"} {
			if e.Error == zaiConfigNext(state) {
				s.Availability = state
			}
		}
	}
	if standalone {
		if finishReaderAttempt(ctx, cache, "zai", s.ErrorCode, s.NextAt) != nil {
			return nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: "ZaiConfig attempt gate unavailable"}
		}
		lease.hold()
	}
	if !publishReaderCache(access.Publish, func() bool { return saveZaiConfigState(cache, s) }) {
		return nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: "ZaiConfig result cache unavailable"}
	}
	end.published = true
	return zaiConfigCachedEntryScope(s, now, access.LoginGeneration, zaiConfigScope(ctx))
}
