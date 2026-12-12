package quota

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// AntigravityAccess is CLIJIT's admission seam. With no override, the legacy explicit
// native connection is the consent: only an enabled connection dispatches Collect.
// Passive blocks the authenticated runtime, including potential Keychain reads.
type AntigravityAccess struct {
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
}
type antigravityAccessKey struct{}

func WithAntigravityAccess(ctx context.Context, access AntigravityAccess) context.Context {
	return context.WithValue(ctx, antigravityAccessKey{}, access)
}

// AntigravityResult keeps availability, freshness and beta independent. CLIJIT must
// project these alongside the legacy account DTO. No membership is inferred.
type AntigravityResult struct {
	ErrorCode     string    `json:"errorCode,omitempty"`
	Availability  string    `json:"availability"`
	Freshness     string    `json:"freshness"`
	Confidence    string    `json:"confidence"`
	Beta          bool      `json:"beta"`
	NextStep      string    `json:"nextStep"`
	ObservedAt    time.Time `json:"observedAt,omitempty"`
	NextAttemptAt time.Time `json:"nextAttemptAt,omitempty"`
	Reading       *Account  `json:"reading,omitempty"`
}
type antigravityState struct {
	ErrorCode       string         `json:"errorCode,omitempty"`
	SchemaVersion   int            `json:"schemaVersion"`
	AttemptAt       time.Time      `json:"attemptAt"`
	NextAt          time.Time      `json:"nextAt"`
	Failures        int            `json:"failures"`
	Availability    string         `json:"availability"`
	LoginGeneration string         `json:"loginGeneration,omitempty"`
	GoodGeneration  string         `json:"goodGeneration,omitempty"`
	Good            *codexbarEntry `json:"lastGood,omitempty"`
}

func antigravityStatePath(cache string) string {
	return filepath.Join(cache, "observed", "antigravity-v1.json")
}
func loadAntigravityState(cache string) antigravityState {
	var s antigravityState
	b, status := readBounded(antigravityStatePath(cache), 128<<10)
	if status != "" || json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return antigravityState{SchemaVersion: 1}
	}
	return clampAntigravityNotRunning(s)
}

// clampAntigravityNotRunning: "not running" is not a failure. A deadline from a build that backed it off
// (up to an hour) counts as expired once antigravityRecheck has passed since the last check.
func clampAntigravityNotRunning(s antigravityState) antigravityState {
	if s.Availability == "not_detected" && !s.AttemptAt.IsZero() {
		if c := s.AttemptAt.Add(antigravityRecheck); s.NextAt.After(c) {
			s.NextAt = c
		}
		s.Failures = 0
	}
	return s
}

// antigravityClamp applies the same rule to the outer native reservation read for the provider.
func antigravityClamp(cache, provider string, next time.Time) time.Time {
	if provider != "antigravity" || next.IsZero() {
		return next
	}
	if s := loadAntigravityState(cache); s.Availability == "not_detected" && !s.AttemptAt.IsZero() {
		if c := s.AttemptAt.Add(antigravityRecheck); c.Before(next) {
			return c
		}
	}
	return next
}
func saveAntigravityState(cache string, s antigravityState) bool {
	path := antigravityStatePath(cache)
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return false
	}
	b, err := json.Marshal(s)
	return err == nil && writeAtomic(path, append(b, '\n')) == nil
}
func antigravityNext(state string) string {
	switch state {
	case "ok":
		return "Refresh when needed and allowed"
	case "not_detected":
		return "Open Antigravity"
	case "denied":
		return "Retry Antigravity in Settings"
	case "expired_login":
		return "Open Antigravity to refresh its sign-in"
	case "not_supported_yet":
		return "This Antigravity version (2.34 hub mode) cannot be read yet; report the runtime version if it is newer"
	case "consent_required", "privacy_blocked", "off":
		return "Review Antigravity consent and privacy settings"
	case "stale", "rate_limited":
		return "Wait until the next eligible Antigravity read"
	default:
		return "Check Antigravity connectivity and wait until the next eligible read"
	}
}
func antigravityAdmission(ctx context.Context) (AntigravityAccess, string) {
	a, ok := ctx.Value(antigravityAccessKey{}).(AntigravityAccess)
	if !ok {
		a.Allowed = true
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
	case mode == "passive" || a.Privacy == "passive":
		return a, "privacy_blocked"
	case mode != "" && mode != "automatic":
		return a, "privacy_blocked"
	}
	return a, ""
}

// ReadAntigravityCache does no detection, subprocess or credential I/O. Expired
// windows disappear without changing the original capture time or stored read.
func ReadAntigravityCache(ctx context.Context, cache string, now time.Time) AntigravityResult {
	r := AntigravityResult{Beta: true, Confidence: "exact", Freshness: "unknown"}
	access, blocked := antigravityAdmission(ctx)
	if blocked != "" {
		r.Availability = blocked
		r.NextStep = antigravityNext(blocked)
		return r
	}
	s := loadAntigravityState(cache)
	if s.Good != nil && !typedCaptureAllowed(s.Good.Admission, consent.ScopeAntigravityRuntimeUsage, access.CaptureAllowed) {
		s.Good = nil
	}
	r.Availability = s.Availability
	if r.Availability == "" || s.LoginGeneration != access.LoginGeneration {
		r.Availability = "stale"
	}
	if r.Availability != "ok" && r.Availability == s.Availability && s.ErrorCode != "" {
		r.ErrorCode = ReaderErrorCode(s.ErrorCode)
	}
	r.NextAttemptAt = s.NextAt
	// A last-good reading belongs only to its capture generation. Cache-only
	// requests for a new generation must not expose the preceding login's quota.
	// Older unbound cache entries remain usable only by the legacy empty scope.
	if s.Good != nil && s.GoodGeneration != access.LoginGeneration {
		if r.Availability == "ok" {
			r.Availability = "stale"
		}
		r.NextStep = antigravityNext(r.Availability)
		return r
	}
	r.NextStep = antigravityNext(r.Availability)
	if s.Good != nil && !s.Good.ObservedAt.IsZero() && !s.Good.ObservedAt.After(now) {
		r.ObservedAt = s.Good.ObservedAt
		a := Account{Source: "native:antigravity", ObservedAt: r.ObservedAt, Via: "native", Windows: []Window{}, ReportedModels: s.Good.ReportedModels, sourceDetail: nativeSourceDetail("antigravity", *s.Good)}
		for _, w := range s.Good.Windows {
			if w.ResetsAt == nil || w.ResetsAt.After(now) {
				a.Windows = append(a.Windows, w)
			}
		}
		r.Freshness = "fresh"
		if r.Availability != "ok" || now.Sub(r.ObservedAt) > staleAfter || len(a.Windows) == 0 {
			r.Freshness = "stale"
			a.Stale = true
		}
		r.Reading = &a
	}
	return r
}
func antigravityCachedEntry(s antigravityState, now time.Time, generation string) codexbarEntry {
	if s.Good != nil && !typedCaptureAllowed(s.Good.Admission, consent.ScopeAntigravityRuntimeUsage, nil) {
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
		return codexbarEntry{Status: "error", ErrorCode: s.ErrorCode, ObservedAt: now.UTC(), Error: antigravityNext(availability)}
	}
	if s.Good == nil {
		return codexbarEntry{Status: "error", ErrorCode: s.ErrorCode, ObservedAt: now.UTC(), Error: antigravityNext(s.Availability)}
	}
	e := *s.Good
	// The native dispatcher must receive the latest attempt's availability,
	// independently of the retained historical payload. It persists this error
	// in native.json, so RefreshNative -> Read cannot call a failed source ok.
	if availability != "ok" {
		e.Status = "error"
		e.ErrorCode = s.ErrorCode
		e.Error = antigravityNext(availability)
	}
	e.Windows = nil
	for _, w := range s.Good.Windows {
		if w.ResetsAt == nil || w.ResetsAt.After(now) {
			e.Windows = append(e.Windows, w)
		}
	}
	return e
}

// In-process time.Time values retain their monotonic component; persisted wall
// gates cover restart and rollback. Never reset this gate on consent changes.
var antigravityAttempts sync.Map

// antigravityRecheck is how soon a "not running" result is looked at again.
const antigravityRecheck = 45 * time.Second

func collectAntigravity(ctx context.Context, _ *http.Client, cache string, now time.Time) codexbarEntry {
	access, blocked := antigravityAdmission(ctx)
	if access.Admission == nil {
		state, _ := consent.Current()
		access.Admission = state.CaptureStamp(consent.ScopeAntigravityRuntimeUsage)
	}
	if blocked != "" {
		return codexbarEntry{Status: "error", ObservedAt: now.UTC(), Error: antigravityNext(blocked)}
	}
	if cache == "" {
		return codexbarEntry{Status: "error", ObservedAt: now.UTC(), Error: "Antigravity cache unavailable"}
	}
	unlock, ok := lockFile(filepath.Join(cache, "observed", "antigravity.lock"), time.Now(), 2*nativeTimeout)
	if !ok {
		return antigravityCachedEntry(loadAntigravityState(cache), now, access.LoginGeneration)
	}
	defer unlock()
	s := loadAntigravityState(cache)
	// "Not running" is a normal state for a desktop app, not a failure: re-check quickly, with no
	// backoff, and let a changed login generation (Settings Retry) skip the gate at once.
	floor := 5 * time.Minute
	retry := false
	if s.Availability == "not_detected" {
		floor = antigravityRecheck
		retry = s.LoginGeneration != access.LoginGeneration
	}
	if last, ok := antigravityAttempts.Load(cache); ok && now.Sub(last.(time.Time)) < floor && !retry {
		return antigravityCachedEntry(s, now, access.LoginGeneration)
	}
	next := s.NextAt
	if IsManualRefresh(ctx) {
		next = runtimeRetryDeadline(next, s.AttemptAt, s.ErrorCode)
	}
	if !retry && (now.Before(next) || now.Before(s.AttemptAt.Add(floor))) {
		return antigravityCachedEntry(s, now, access.LoginGeneration)
	}
	// A supplied generation permits an authentication hold until a proven tool
	// state change/Settings Retry. Legacy dispatch has no generation handoff:
	// retry only after its persisted adaptive backoff, never hold it forever.
	if s.Availability == "expired_login" && access.LoginGeneration != "" && s.LoginGeneration == access.LoginGeneration {
		return antigravityCachedEntry(s, now, access.LoginGeneration)
	}
	s.AttemptAt = now.UTC()
	s.NextAt = now.Add(5 * time.Minute).UTC()
	s.LoginGeneration = access.LoginGeneration
	if !publishReaderCache(access.Publish, func() bool { return saveAntigravityState(cache, s) }) {
		return codexbarEntry{Status: "error", ObservedAt: now.UTC(), Error: "Antigravity attempt gate unavailable"}
	}
	antigravityAttempts.Store(cache, now)
	keepGrouped := s.Good != nil && s.GoodGeneration == access.LoginGeneration &&
		typedCaptureAllowed(s.Good.Admission, consent.ScopeAntigravityRuntimeUsage, access.CaptureAllowed) &&
		slices.ContainsFunc(s.Good.Windows, func(w Window) bool { return w.Kind == "five_hour" || w.Kind == "weekly" })
	e := fetchAntigravityQuota(ctx, nil, now, keepGrouped)
	// D563/D628: the standalone agy CLI only when no language server produced figures. Its failure keeps the
	// language server's reason (Pulse@7e248229 AntigravityCLIUsage.swift:weigh). Admission is checked again here
	// (a revoke can commit during the language-server read) and again before each agy launch.
	if _, blocked := antigravityAdmission(ctx); e.Status != "ok" && ctx.Err() == nil && blocked == "" {
		if got := fetchAntigravityAgy(ctx, now); got.Status == "ok" {
			e = got
		}
	}
	// CLIJIT cancels in-flight reads on revocation. Never republish their result.
	if _, blocked := antigravityAdmission(ctx); ctx.Err() != nil || blocked != "" {
		return codexbarEntry{Status: "error", ObservedAt: now.UTC(), Error: antigravityNext("consent_required")}
	}
	if e.Status == "ok" {
		if s.Good != nil && s.GoodGeneration == access.LoginGeneration && s.Good.Source == e.Source &&
			typedCaptureAllowed(s.Good.Admission, consent.ScopeAntigravityRuntimeUsage, access.CaptureAllowed) {
			e = antigravityReconcileBuckets(*s.Good, e, now)
		}
		e.Admission = access.Admission
		s.Good = &e
		s.GoodGeneration = access.LoginGeneration
		s.Failures = 0
		s.Availability = "ok"
		s.ErrorCode = ""
		s.NextAt = now.Add(10 * time.Minute).UTC()
	} else {
		s.ErrorCode = ReaderErrorCode(e.ErrorCode)
		s.Availability = "upstream_changed"
		for _, state := range []string{"not_detected", "expired_login", "not_supported_yet"} {
			if e.Error == antigravityNext(state) {
				s.Availability = state
			}
		}
		if s.Availability == "not_detected" {
			s.Failures = 0
			s.NextAt = now.Add(antigravityRecheck).UTC()
		} else {
			s.Failures = min(s.Failures+1, 4)
			wait := time.Duration(10*(1<<(s.Failures-1))) * time.Minute
			if s.Failures == 4 {
				wait = time.Hour
			}
			s.NextAt = now.Add(wait).UTC()
		}
	}
	if !publishReaderCache(access.Publish, func() bool { return saveAntigravityState(cache, s) }) {
		return codexbarEntry{Status: "error", ObservedAt: now.UTC(), Error: "Antigravity result cache unavailable"}
	}
	return antigravityCachedEntry(s, now, access.LoginGeneration)
}

// The remote reader can explicitly disable one bucket. Remove that old fact
// ahead of the shared decision. A missing or unknown bucket can keep its old
// observation, and a bucket without a measurement still has its own row.
func antigravityReconcileBuckets(previous, entry codexbarEntry, now time.Time) codexbarEntry {
	grouped := func(w Window) bool { return w.Kind == "five_hour" || w.Kind == "weekly" }
	if !slices.ContainsFunc(entry.Windows, grouped) || !slices.ContainsFunc(previous.Windows, grouped) {
		return entry
	}
	same := func(a, b Window) bool {
		return a.Kind == b.Kind && a.Limit == b.Limit && a.WindowMinutes == b.WindowMinutes
	}
	prior := make([]Window, 0, len(previous.Windows))
	for _, window := range previous.Windows {
		if !slices.ContainsFunc(entry.Windows, func(w Window) bool { return w.antigravityDisabled && same(w, window) }) {
			prior = append(prior, window)
		}
	}
	measured := decideDisplay(displayReading{windows: prior, lastGoodAt: previous.ObservedAt},
		displayAttempt{ok: true, windows: entry.Windows, observedAt: entry.ObservedAt}, now, displayBoundary{})
	for _, window := range entry.Windows {
		if !slices.ContainsFunc(measured.windows, func(w Window) bool { return same(w, window) }) {
			measured.windows = append(measured.windows, window)
		}
	}
	entry.Windows = measured.windows
	if !measured.lastGoodAt.IsZero() {
		entry.ObservedAt = measured.lastGoodAt
	}
	return entry
}

// antigravityRetryDue: the app was not running at the last look and the login generation has since
// changed (Settings Retry or a new sign-in), so the next read must not wait for the re-check interval.
func antigravityRetryDue(p Paths) bool {
	if p.ReaderAccess == nil || p.Cache == "" {
		return false
	}
	g, ok := p.ReaderAccess.Grants["antigravity"]
	if !ok {
		return false
	}
	s := loadAntigravityState(p.Cache)
	return s.Availability == "not_detected" && s.LoginGeneration != readerGenerationID(g.Generation)
}
