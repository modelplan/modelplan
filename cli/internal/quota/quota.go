// Package quota reads the user's own usage windows from files the harnesses already write
// on this machine: Codex session logs, the Claude Code status-line snapshot that
// `modelplan statusline` records, admitted passive Claude session projections,
// the user-maintained local.json and, for providers the user
// enabled, a native reader's reading (quota_native.go: the vendor's
// usage endpoint, with an API key the user keeps in an environment variable, sent only to that
// vendor). Cursor optionally reuses its editor sign-in read-only for private dashboard
// requests; credentials are never cached. Which account a
// meter belongs to is kept only as a random local reference (identity.go).
package quota

import (
	"context"
	"encoding/json"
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

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// RequestUsage is the provider's request count, independent of token accounting.
type RequestUsage struct {
	Used      *int64 `json:"used"`
	Limit     *int64 `json:"limit"`
	Remaining *int64 `json:"remaining,omitempty"` // independently reported; never inferred as a limit
	Unlimited bool   `json:"unlimited,omitempty"`
	Reason    string `json:"reason,omitempty"`
	// Over: requests made beyond the allowance (used minus limit), reported honestly instead of a percent above 100.
	Over *float64 `json:"over,omitempty"` // a fractional overage (SDK Double) keeps its precision
}

// Window is one usage window as last observed, plus values derived at evaluation time.
// ObservedRequests identifies the original reading even after a reset hides its counts.
func (w *Window) ObservedRequests() *RequestUsage {
	if w.Requests != nil {
		return w.Requests
	}
	return w.observedRequests
}

func (w *Window) evalRequests(now time.Time) {
	if w.Requests != nil {
		w.observedRequests = w.Requests
	}
	if w.ResetsAt != nil && !now.Before(*w.ResetsAt) || w.expired(now) {
		w.Requests = nil
	} else if w.Requests == nil {
		w.Requests = w.observedRequests
	}
}

type Window struct {
	Disabled bool   `json:"disabled,omitempty"` // The provider explicitly disabled this window.
	Origin   string `json:"-"`
	// savedLogin: this reading came from the tool's saved sign-in. Forget of that
	// scope erases its derived ledger entries (AUD-01). Memory only.
	savedLogin         bool
	scopedCodexRuntime bool
	// fromSession: a Claude Code session reported this, and repeats it while idle. disputed: an open
	// session disagrees, or it belongs to another account (claude_shared_reading.go). Memory only.
	fromSession, disputed bool
	// ModelIDs records explicit provider scope; nil means plan-wide.
	ModelIDs []string `json:"modelIds,omitempty"`
	// ScopeName is the provider's own name for an unreviewed model scope (Claude), already reduced to
	// safe characters. The rows layer shows it as the label of an unknown-scoped extra window.
	ScopeName string `json:"scopeName,omitempty"`
	// OtherModel marks a per-model quota whose model has no reviewed name (G8): the row labels it "Other model",
	// numbered when an account has two or more. No provider text is kept for it.
	OtherModel bool `json:"otherModel,omitempty"`
	// ScopeKnown distinguishes fresh plan-wide windows from older cached records.
	ScopeKnown    bool     `json:"scopeKnown,omitempty"`
	Kind          string   `json:"kind"` // five_hour | weekly | monthly | spend | unknown
	Limit         string   `json:"limit,omitempty"`
	MCPRemaining  *int64   `json:"mcpRemaining,omitempty"`
	UsedPercent   *float64 `json:"usedPercent"`
	WindowMinutes int      `json:"windowMinutes,omitempty"`
	// DurationUnreported keeps WindowMinutes as a sort key when cycle length is unknown.
	DurationUnreported bool       `json:"durationUnreported,omitempty"`
	ResetsAt           *time.Time `json:"resetsAt"`
	ResetMode          string     `json:"resetMode,omitempty"` // fixed | rolling | none | unknown; harness windows are fixed
	// ExpiresAt is when a one-time grant (ResetMode "none") lapses with whatever is left of it. It is never
	// a reset: ResetsAt stays nil, and no pace, run-out or refill is derived from it.
	ExpiresAt  *time.Time `json:"expiresAt,omitempty"`
	ObservedAt time.Time  `json:"observedAt"`
	UsedUSD    *float64   `json:"usedUsd,omitempty"`
	LimitUSD   *float64   `json:"limitUsd,omitempty"`

	Requests *RequestUsage `json:"requests,omitempty"`
	// OverageAllowed: the provider states whether use may continue past this limit (Copilot overage). Nil when
	// it does not say, and then 100% still reads as spent. When true, 100% is "full", not "exhausted".
	OverageAllowed   *bool `json:"overageAllowed,omitempty"`
	observedRequests *RequestUsage

	RemainingPercent *float64 `json:"remainingPercent"`
	ResetsInMinutes  *int     `json:"resetsInMinutes"`
	ExpiresInMinutes *int     `json:"expiresInMinutes,omitempty"` // a one-time grant's time left, never a reset
	ElapsedPercent   *float64 `json:"elapsedPercent"`             // share of the window already elapsed
	ProjectedPercent *float64 `json:"projectedPercent"`           // share used at reset at the cycle-average pace
	AgeMinutes       *int     `json:"ageMinutes"`
	// Stale: this window's reading is older than ObservationFreshness; do not report it as current.
	Stale bool `json:"stale,omitempty"`
	// RecentPercentPerHour: how fast the window filled over the last readings (up to 45 minutes,
	// at least 10), in percentage points per hour; nil without enough fresh readings.
	RecentPercentPerHour *float64 `json:"recentPercentPerHour"`
	// RunsOutInMinutes: when the window is used up at that rate, only when that comes before its reset
	// (or at any time when the reset is unknown).
	RunsOutInMinutes *int   `json:"runsOutInMinutes"`
	UnknownReason    string `json:"unknownReason,omitempty"` // reset_passed: awaiting a reading of the new cycle; expired: a one-time grant lapsed
	Pace             string `json:"pace"`                    // exhausted | full | tight | on_track | surplus | reset_passed | unknown

	observedUsedPercent *float64 // retained only in memory for clock-independent snapshot revisions
	observedUsedUSD     *float64
	recentRateExact     float64  // the unrounded rate used by both recent run-out views
	recent              []Sample // earlier readings of this window in its current cycle, oldest first
	// cycleStart: with no reset time, the first reading after a drop that stood for an unseen
	// reset. Readings before it belong to an earlier cycle, whichever history merge brings them back.
	cycleStart time.Time
	// cycleAfter: the last reading seen before that drop. It bounds the cycle exclusively, so a
	// later merge can still bring a post-reset reading older than cycleStart (sampling 11-20 S2):
	// the inferred cycle never depends on the order rollouts are merged in.
	cycleAfter time.Time
}

// resetModeNone marks a one-time grant, such as Kiro's bonus credits: it is spent once and never refills.
const resetModeNone = "none"

// OneTime: the window is a grant that never refills. It adds to the plan and never limits it.
func (w Window) OneTime() bool { return w.ResetMode == resetModeNone }

func (w Window) expired(now time.Time) bool { return w.ExpiresAt != nil && !w.ExpiresAt.After(now) }

// inCycle: at is not before the window's inferred cycle (no reset time): after the last reading
// before a drop when one was seen, else not before the cycle start.
func (w Window) inCycle(at time.Time) bool {
	if !w.cycleAfter.IsZero() {
		return at.After(w.cycleAfter)
	}
	return !at.Before(w.cycleStart)
}

// MarshalJSON protects all quota JSON and cache output, including legacy
// cached values written before provider identifiers were normalized.
func (w Window) MarshalJSON() ([]byte, error) {
	type windowJSON Window
	w.ModelIDs = rows.SanitizeModelIDs(w.ModelIDs)
	return json.Marshal(windowJSON(w))
}

// Sample is one earlier reading of a window, kept to measure the recent rate of use.
type Sample struct {
	At       time.Time  `json:"at"`
	Used     float64    `json:"used"`
	ResetsAt *time.Time `json:"resetsAt,omitempty"`
}

// The recent rate looks back up to recentLook over at least recentMinSpan, from a reading no older
// than recentFresh (an idle harness has no recent rate), and projects a run-out only from a rise of
// recentMinRise points or more (meters move in whole points).
const (
	recentLook    = 45 * time.Minute
	recentMinSpan = 10 * time.Minute
	recentFresh   = 10 * time.Minute
	recentMinRise = 2.0
)

// PaceMargin is how many points allowance left must lead or trail the share of time left before
// a window is called surplus or tight.
const PaceMargin = 5.0

// RunsOutTight: a run-out at the recent rate within this many minutes, before the reset (or with
// no reset known), makes a window tight.
const RunsOutTight = 180

// Harness is what the harness itself reported about the session, when it did.
// For Codex the reading comes from one thread's log: attribution says which (current-thread when
// the caller named it, else recent-thread, the newest interactive thread on this machine), and
// observedAt when that thread last reported it. An empty effort means the turn context named none.
type Harness struct {
	SessionKey  string     `json:"sessionKey,omitempty"` // keyed hash, never a raw session ID or path
	Model       string     `json:"model,omitempty"`
	Effort      string     `json:"effort,omitempty"`
	FastMode    *bool      `json:"fastMode,omitempty"`
	Version     string     `json:"version,omitempty"`
	ServiceTier string     `json:"serviceTier,omitempty"`
	ObservedAt  *time.Time `json:"observedAt,omitempty"`
	Attribution string     `json:"attribution,omitempty"` // current-thread | recent-thread
	Origin      string     `json:"origin,omitempty"`      // cli, vscode, exec, …
	Endpoint    string     `json:"endpoint,omitempty"`    // Claude Code: ANTHROPIC_BASE_URL (scheme, host, path) when set
}

// IsFast covers the status line's explicit flag and the rollout's service tier.
func (h *Harness) IsFast() bool {
	return h != nil && (h.FastMode != nil && *h.FastMode || speed.CodexFast(h.ServiceTier))
}

type Card struct {
	Kind      string     `json:"kind"`
	Count     *int       `json:"count"`
	ExpiresAt *time.Time `json:"expiresAt"`
}

// Credits: the balance as the harness reported it, without account ids. Balance is nil when
// the harness sent none (unlimited, or an older reader).
type Credits struct {
	Unlimited  bool      `json:"unlimited,omitempty"`
	Balance    *float64  `json:"balance,omitempty"`
	Currency   string    `json:"currency,omitempty"` // explicit ISO currency for monetary wallets
	Scope      string    `json:"scope,omitempty"`    // compiled wallet scope, never a personal identifier
	Unit       string    `json:"unit,omitempty"`     // money | credits; absent for legacy readings
	ObservedAt time.Time `json:"observedAt"`
	AgeMinutes *int      `json:"ageMinutes,omitempty"`
	// DeepSeek (D543; the fields follow the reply that deepseek.go reads): the prepaid balance is money and nothing else.
	// Granted and ToppedUp split Balance; Peak is the highest balance seen since it last rose (the ring's
	// "since top-up" basis, never a guess), PeakSince when that was seen; Exhausted is the vendor's own
	// is_available=false; Wallets lists every currency the account holds (Balance is the chosen one).
	Granted   *float64   `json:"grantedBalance,omitempty"`
	ToppedUp  *float64   `json:"toppedUpBalance,omitempty"`
	Peak      *float64   `json:"peakBalance,omitempty"`
	PeakSince *time.Time `json:"peakSince,omitempty"`
	Exhausted bool       `json:"exhausted,omitempty"`
	Wallets   []Wallet   `json:"wallets,omitempty"`
}

// Wallet is one currency's money in a multi-currency prepaid account.
type Wallet struct {
	Currency string   `json:"currency"`
	Balance  float64  `json:"balance"`
	Granted  *float64 `json:"grantedBalance,omitempty"`
	ToppedUp *float64 `json:"toppedUpBalance,omitempty"`
}

// CreditsFresh: a balance read this recently is quoted without its age.
const CreditsFresh = 15 * time.Minute

var plainBalance = regexp.MustCompile(`^(?:\d+(?:\.\d+)?|\.\d+)$`)

// creditsFrom: has, unlimited and balance as sent (a decimal string, a number or null). Nil
// when the account has no credits.
func creditsFrom(has, unlimited bool, balance json.RawMessage, at time.Time) *Credits {
	// Codex's usage credits are credits (owner bad case 2026-11-28): without the unit the card's
	// reserve row repeated its own label ("储备 储备 1,865"). CodexBar a26ca57b5
	// Sources/CodexBarCore/UsageFetcher.swift:1508-1512 shows the balance as credits.
	c := &Credits{Unlimited: unlimited, Unit: "credits", ObservedAt: at.UTC()}
	raw := strings.Trim(strings.TrimSpace(string(balance)), `"`)
	// Token Monitor@e154726c: only a plain non-negative decimal is a balance (no exponent, hex or sign).
	if plainBalance.MatchString(raw) {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v < 1e12 {
			c.Balance = &v
		}
	}
	if c.Balance == nil && !unlimited {
		return nil // credits with no figure tell the user nothing they can check
	}
	// An unflagged zero is no wallet; a positive balance is one even when the flag is missing.
	if !has && !unlimited && *c.Balance <= 0 {
		return nil
	}
	return c
}

// Account groups the windows one subscription reports; Claude Code and Codex are separate accounts.
type Account struct {
	ResetReadings []ResetReading   `json:"-"`
	ResetCards    *rows.ResetCards `json:"-"`
	// ReportedModels (D98): model ids the tool itself lists for this account (Codex model/list), native ids as
	// the harness names them. Internal: it reaches the cockpit wire mapped to published ids, not this JSON.
	ReportedModels   []string  `json:"-"`
	Beta             bool      `json:"beta,omitempty"` // reader has not completed real-account verification
	Source           string    `json:"source"`         // claude-code | codex | user | native:<provider>
	Plan             string    `json:"plan,omitempty"`
	DeclaredPlanName string    `json:"-"` // optional local.json display text, never a matching key
	Region           string    `json:"region,omitempty"`
	Generation       string    `json:"generation,omitempty"` // user: the plan's metering generation, as declared
	ObservedAt       time.Time `json:"observedAt"`
	Stale            bool      `json:"stale"`
	// retained: the newest reading is one kept after a failed refresh; stale until a refresh succeeds.
	retained bool
	// sourceDetail: the finer lane of the route for the label ("cli": the tool's own CLI answered); never identity.
	sourceDetail string
	// Expiry evidence for rows survives pruning and is internal to the report.
	expiredQuotaReading bool
	// signedInAs: the account a status-line reading names, as the saved-login reader keys it.
	// standsFor: the profile whose retained login reading this one stands in for (#3232).
	signedInAs claudeAccountKeys
	standsFor  string
	// readScope: the consent scope of the capture, when the reader's cache names it. Memory only.
	readScope string
	Harness   *Harness `json:"harness,omitempty"`
	Windows   []Window `json:"windows"`
	// RevisionWindows preserves the source facts behind clock-projected Windows.
	// Snapshot revisions use these to remain stable when a reset hides a window.
	RevisionWindows []Window `json:"-"`
	Cards           []Card   `json:"cards,omitempty"`
	// Subscription: the account the windows belong to, when a reader saw it (identity.go).
	Subscription *Binding `json:"subscription,omitempty"`
	// Credits: the account's usage credits (Codex: bought or granted), which the harness draws on
	// once a plan window is used up. Unlike cards they restore no window.
	Credits  *Credits `json:"credits,omitempty"`
	Via      string   `json:"via,omitempty"` // codex-account: windows from Codex's account reading, not only the logs
	Headroom string   `json:"headroom"`      // spend | normal | conserve | exhausted | unknown
	Deciding string   `json:"deciding,omitempty"`
	// Pool: the allowance the session draws from when the account keeps more than one. Codex
	// meters some models from their own allowance under another limit id (GPT Reserve is a weekly
	// pool of its own, limit "reserve"); "" is the main one. Headroom and Deciding are the pool's.
	Pool       string             `json:"pool,omitempty"`
	SharedPool *SharedPoolBinding `json:"sharedPool,omitempty"`
}

// MarshalJSON also protects Gemini labels in caches written before model IDs
// were sanitized. Other providers have their own independent label vocabularies.
func (a Account) MarshalJSON() ([]byte, error) {
	type accountJSON Account
	if a.Source == "native:gemini" {
		a.Windows = append([]Window(nil), a.Windows...)
		for i := range a.Windows {
			a.Windows[i].Limit = a.SafeLimit(a.Windows[i].Limit)
		}
	}
	return json.Marshal(accountJSON(a))
}

// SafeLimit permits only reviewed IDs or the bounded opaque labels generated for
// fresh Gemini windows. ScopeKnown alone never makes provider text safe to emit.
func (a Account) SafeLimit(label string) string {
	if a.Source == "native:gemini" {
		for _, w := range a.Windows {
			if w.ScopeKnown && w.Limit == label && opaqueGeminiLimit.MatchString(label) {
				return label
			}
		}
		return safeGeminiLimit(label)
	}
	return label
}

var opaqueGeminiLimit = regexp.MustCompile(`^unknown-[0-9a-f]{16}( input tokens| output tokens| requests| tokens)?$`)

// Gemini labels consist only of a reviewed model ID and a fixed token suffix.
func safeGeminiLimit(label string) string {
	if label == "" {
		return ""
	}
	suffix := ""
	for _, candidate := range []string{" input tokens", " output tokens", " requests", " tokens"} {
		if strings.HasSuffix(label, candidate) {
			suffix = candidate
			label = strings.TrimSuffix(label, candidate)
			break
		}
	}
	return rows.SanitizeModelIDs([]string{label})[0] + suffix
}

// SharedPoolBinding describes eligibility without asserting a cross-tool account
// link. An unverified pool is never additive capacity, even across different refs.
type SharedPoolBinding struct {
	Kind     string `json:"kind"`
	Status   string `json:"status"`
	Additive bool   `json:"additive"`
}

// InPool: the window meters the account's pool. An account without a window of its pool keeps
// every window but its one-time grants, which are extra to the allowance.
func (a *Account) InPool(w *Window) bool {
	if w.OneTime() {
		return false
	}
	if w.Limit == a.Pool {
		return true
	}
	for i := range a.Windows {
		if a.Windows[i].Limit == a.Pool && !a.Windows[i].OneTime() {
			return false
		}
	}
	return true
}

type SourceStatus struct {
	kiroExit  *rows.KiroExit
	apiKey    bool   // this read used an API key, for a tool that also has a sign-in (#4290)
	ErrorCode string `json:"errorCode,omitempty"`
	Beta      bool   `json:"beta,omitempty"`
	Source    string `json:"source"`
	Status    string `json:"status"` // ok | missing | empty | invalid | unreadable | unsafe_path | too_large | unsupported_schema
	Reason    string `json:"reason,omitempty"`
}

type Report struct {
	ConsentStoreEpoch string         `json:"-"`
	ConsentGeneration uint64         `json:"-"` // framework fence for downstream cache writers
	SchemaVersion     int            `json:"schemaVersion"`
	EvaluatedAt       time.Time      `json:"evaluatedAt"`
	Accounts          []Account      `json:"accounts"`
	Sources           []SourceStatus `json:"sources"`
	// RevisionAccounts preserves raw reader facts when a clock-only projection hides
	// the entire account from the displayed report.
	RevisionAccounts []Account `json:"-"`
	// RevisionSources preserves source statuses hidden by clock-only projection.
	RevisionSources []SourceStatus `json:"-"`
	// Accounts whose last displayable reading was pruned from the legacy report.
	expiredAccounts []Account
	// Refresh: what `quota --refresh-account` did, so old figures never pass for a fresh reading.
	Refresh *AccountRefresh `json:"refresh,omitempty"`
	Note    string          `json:"note"`

	ZaiSubscriptionEstablished bool `json:"-"` // local presentation evidence, independent of quota values
	// Established (b8-owner-61): per tool, the identity an established subscription keeps while it has
	// no reading (rows.Input.Established). Local presentation evidence only.
	Established map[string]rows.Established `json:"-"`
}

const note = "Local observations only, read from files on this machine; never sent anywhere. Percentages are the harness's own usage meters, not token or task counts. Pace and headroom are estimates that assume the recent rate of use continues."

// ObservationFreshness is the age after which a harness observation may have moved.
const ObservationFreshness = 60 * time.Minute

const staleAfter = ObservationFreshness

var defaultMinutes = map[string]int{"five_hour": 300, "weekly": 10080, "monthly": 43200}

// Paths lets tests point every reader at a temporary tree.
type Paths struct {
	// Doctor can inspect cached readings and file metadata without opening credential stores.
	diagnosticsOnly             bool
	Admission                   *consent.Admission // immutable command input; live reader/publication fences remain live
	CLIVersion                  string             // framework admission: minCli for the verified catalogue
	Cache, CodexHome, LocalFile string
	CodexIndex                  *CodexRolloutIndex        // optional process-local index shared by the engine and its watcher
	CodexTicket                 logindex.Ticket           // the index's withdrawal count, taken with Admission (zero: taken at the call)
	CodexBarFile                string                    // ~/.config/modelplan/codexbar.json: the removed helper's settings, read only for GLM (connect.go)
	ConnectionsFile             string                    // ~/.config/modelplan/connections.json: which backend reads each provider
	CodexThread                 string                    // the calling Codex thread, when known (CODEX_THREAD_ID)
	ClaudeSession               string                    // the calling Claude Code session, when known
	ClaudeSessionRoot           string                    // transient locally admitted profile root, never persisted
	ClaudeKeychainPending       bool                      // a Keychain-only Claude Code login awaits the user's choice (D41)
	ClaudeSessionAccess         *localusage.HistoryAccess // explicit consent/profile scope for cache-only session projection
	ReaderAccess                *ReaderAccess             // explicit shared-consent admission for saved-login readers
	// ProjectionHidden is the app session's live do-not-read list. It restricts
	// login checks during projection while leaving the cached account visible.
	ProjectionHidden     func(id string) bool
	ZCodeNoProviderFile  bool   // ZCode is present on the default route but keeps no provider file (G3-21)
	ZCodeKeychainPending string // D380: ZCode's Keychain-bound sign-in awaits the Keychain choice ("unset" | "denied")
	ZCodeLoginConsent    bool   // ZCode's sign-in is there but its saved-login scope is undecided (D369)
	ZCodeLoginDenied     bool   // ZCode's sign-in is there but the user denied its saved-login scope
	// ZCodeLoginRoute (b8-owner-61, doctor only): which branch of applyZCodeLogin decided the sign-in
	// route, a fixed name ("selected", "login_file_missing:setting.json", "login_stamp_unkeyed", ...).
	// "selected_unresolved": selected, but the projection could not name the account of the sealed
	// (Keychain-bound) store, so it waits for a read to settle it.
	ZCodeLoginRoute string
	// ZCodeLoginSkipped: the fixed error code an established ZCode subscription reports when the
	// sign-in route was skipped for this projection (file_missing, file_unreadable, file_linked, other); "" otherwise.
	ZCodeLoginSkipped string
	// ZaiSourceLinked (#3081): a file GLM could be read from is reached through a link, so a missing key is
	// not the cause to show.
	ZaiSourceLinked bool
	// ZaiPastedKeyPassed (#2986): the provider refused the pasted GLM key and this projection reads another
	// allowed source instead; the key stays saved and is not read (passOverRefusedPastedKey).
	ZaiPastedKeyPassed bool
	// ManualKeychain (P2-54) asks the app for a pasted key it keeps in the Keychain, for one background
	// read: the key with "ok", or a credential outcome word. nil outside the app's engine.
	ManualKeychain func(ctx context.Context, provider string) (key, status string)
	// UnlockedAt: when the user last unlocked this Mac, as the app reported it to this process; zero
	// otherwise. It lets one Keychain read that failed temporarily before it go again early.
	UnlockedAt time.Time
	// LookedAt and WokeAt: when the user last opened a view of these readings, and when this Mac
	// last woke, as reported to this process; zero when unknown. With the local agent activity they
	// set the read rhythm (#3166, refresh_schedule.go).
	LookedAt, WokeAt time.Time
	// Only a system report can lift the first-read pause. Either signal ends a network back-off.
	NetworkReturnedAt time.Time
	NetworkAnsweredAt time.Time
	eraseGuard        consent.EraseGuard // retry erasure fence, checked under the reader lock (macrevb-1218-5)
}

// Read gathers every available source and evaluates it at now.
func Read(p Paths, now time.Time) Report {
	r := Report{SchemaVersion: 1, EvaluatedAt: now.UTC(), Note: note, Accounts: []Account{}}
	add := func(a []Account, st SourceStatus) {
		r.Accounts = append(r.Accounts, a...)
		r.Sources = append(r.Sources, st)
	}
	add(readClaudeCode(p.Cache, p.ClaudeSession, now))
	add(readCodex(p.CodexHome, p.CodexThread))
	add(readLocal(p.LocalFile, now))
	if p.CodexHome != "" {
		applyAccount(&r, p.Cache, now)
	}
	applyNative(&r, p, now)
	for i := range r.Accounts {
		Evaluate(&r.Accounts[i], now)
	}
	return r
}

// QuotaWindowKeep bounds cached quota, independently of the shorter period
// during which a reading is fresh. A window can expire earlier at its own reset.
const QuotaWindowKeep = 24 * time.Hour

// viaKeepsQuota: the producers whose cached windows live under QuotaWindowKeep. Claude Code's
// status-line windows (Window.fromSession) live under it too.
func viaKeepsQuota(via string) bool {
	switch via {
	case "native", "codex-account":
		return true
	}
	return false
}

// retentionCeiling (Q1) is the instant a reading observed at at stops being shown; nil when unknown.
// The rows projection takes the earlier of it and the window's reset as the display deadline.
func retentionCeiling(at time.Time) *time.Time {
	if at.IsZero() {
		return nil
	}
	until := at.Add(QuotaWindowKeep).UTC()
	return &until
}

func quotaWindowObservedAt(w Window, fallback time.Time) time.Time {
	if w.ObservedAt.IsZero() {
		return fallback // Older captures may stamp only the account envelope.
	}
	return w.ObservedAt
}

func withinQuotaWindow(w Window, fallback, now time.Time) bool {
	at := quotaWindowObservedAt(w, fallback)
	return (at.IsZero() || now.Before(at.Add(QuotaWindowKeep))) &&
		(w.ResetsAt == nil || w.ResetsAt.After(now)) && !w.expired(now)
}

func visibleQuotaWindows(windows []Window, observedAt, now time.Time) []Window {
	var visible []Window
	for _, w := range windows {
		if withinQuotaWindow(w, observedAt, now) {
			visible = append(visible, w)
		}
	}
	return visible
}

// expiredQuotaWindows reports clock withdrawal of a previously usable plan-wide percentage meter.
func expiredQuotaWindows(windows []Window, observedAt, now time.Time, pool string, keep bool) bool {
	for _, w := range windows {
		if w.ModelIDs != nil {
			continue
		}
		if key := windowPool(pool, w); key != "" && key != "main" {
			continue
		}
		at := quotaWindowObservedAt(w, observedAt)
		if at.IsZero() || at.After(now) {
			continue
		}
		reset := false
		if w.ResetsAt != nil && !w.ResetsAt.IsZero() {
			if !w.ResetsAt.After(at) {
				continue // The window had already reset when it was read.
			}
			reset = !w.ResetsAt.After(now)
		}
		if !reset && (!keep || now.Before(at.Add(QuotaWindowKeep))) {
			continue
		}
		used := w.UsedPercent
		if w.UnknownReason == "reset_passed" {
			used = w.observedUsedPercent
		}
		if finite(used, 0, 1000) != nil {
			return true
		}
	}
	return false
}

type displayReading struct {
	plan       string
	windows    []Window
	lastGoodAt time.Time
	stale      bool
	reason     string

	// Of a reading that Claude Code sessions repeat to each other (sessionEvidence): its endpoint,
	// what backs each window kind, whether an open session shows other numbers, and whether the
	// report just decided on could not be ordered against it. Its windows also hold those past
	// retention, which later reports are compared with; a reader shows visibleQuotaWindows of them.
	endpoint            string
	backing             map[string]ccEvidence
	disputed, unordered bool
	// carried: a window shared before stays instead of the render's.
	carried bool
}

type displayAttempt struct {
	plan       string
	ok         bool
	code       string
	windows    []Window // A balance-only answer supplies no windows.
	observedAt time.Time
	endpoint   string
	// sessions is the evidence behind a Claude Code status-line render. Nil for a provider's
	// answer, which is current as of observedAt.
	sessions *sessionEvidence
}

// windowSaid is what one status-line render says about one window.
type windowSaid uint8

const (
	saidNothing    windowSaid = iota // no news of the window
	saidResponse                     // the session's numbers changed: a new response, current
	saidRepeat                       // what the session reported before: no news of its age
	saidFirstSight                   // the session is not known: its numbers cannot be ordered by time
	saidOmitted                      // a new response left the window out: it is not running
)

type sessionEvidence struct {
	said map[string]windowSaid // by window kind
	// report is what the rendering session holds, since when and under which subscription; others
	// is what the other sessions last reported.
	report ccSessionReading
	others []ccSessionReading
	// subscription pays for the endpoint; "" when not known.
	subscription string
}

type displayBoundary struct {
	accountChanged bool
	consentRevoked bool
	signedOut      bool
}

// decideDisplay reconciles windows for a single admitted subscription on one endpoint. Window
// values and clocks travel together so a failed read cannot renew the old data. It is the one
// place that decides which reading of a window stays, for providers and for Claude Code sessions.
func decideDisplay(previous displayReading, attempt displayAttempt, now time.Time, boundary displayBoundary) displayReading {
	if boundary.consentRevoked || boundary.signedOut {
		return displayReading{}
	}
	if boundary.accountChanged || previous.endpoint != attempt.endpoint {
		previous = displayReading{}
	}
	if attempt.sessions != nil {
		return decideSessionReport(previous, attempt, now)
	}
	// A partial answer can fill gaps only within the same known plan.
	if attempt.ok && !attempt.observedAt.Before(previous.lastGoodAt) &&
		previous.plan != "" && attempt.plan != "" && previous.plan != attempt.plan {
		previous = displayReading{}
	}
	current := displayReading{lastGoodAt: previous.lastGoodAt, reason: attempt.code}
	for _, window := range previous.windows {
		if displayWindowCurrent(window, previous.lastGoodAt, now) {
			window.ObservedAt = quotaWindowObservedAt(window, previous.lastGoodAt)
			current.windows = append(current.windows, window)
		}
	}
	if attempt.ok && !attempt.observedAt.Before(previous.lastGoodAt) {
		for _, window := range attempt.windows {
			if !displayWindowCurrent(window, attempt.observedAt, now) {
				continue
			}
			window.ObservedAt = quotaWindowObservedAt(window, attempt.observedAt)
			replaced := false
			for i, old := range current.windows {
				if old.Kind == window.Kind && old.Limit == window.Limit && old.WindowMinutes == window.WindowMinutes {
					current.windows[i] = window
					replaced = true
					break
				}
			}
			if !replaced {
				current.windows = append(current.windows, window)
			}
			current.lastGoodAt = attempt.observedAt
		}
	}
	current.stale = len(current.windows) > 0 && (current.lastGoodAt.Equal(previous.lastGoodAt) ||
		now.Sub(current.lastGoodAt) > staleAfter)
	if len(current.windows) == 0 {
		current.lastGoodAt = time.Time{}
	}
	return current
}

// decideSessionReport is decideDisplay for a status-line render. The time of a render says nothing
// about the age of its numbers, so each window is decided by what the render is evidence of.
func decideSessionReport(previous displayReading, attempt displayAttempt, now time.Time) displayReading {
	evidence := attempt.sessions
	report, seen := evidence.report, attempt.observedAt
	// Another account's numbers, or ones reported before any account was known, are not this one's.
	current := evidence.subscription == "" || report.Ref == evidence.subscription
	result := displayReading{endpoint: attempt.endpoint, windows: []Window{}, backing: map[string]ccEvidence{}}
	for _, kind := range ccKinds {
		cur, w := windowOf(previous.windows, kind), windowOf(attempt.windows, kind)
		said, ev := evidence.said[kind], previous.backing[kind]
		fresh := said == saidResponse || said == saidOmitted
		take, agree := false, false
		switch {
		case w == nil:
			// A session without this window (no response yet) says nothing about
			// it; a new response that omits it says the window is not running.
			if said == saidOmitted {
				if cur != nil {
					ev = ccEvidence{Dropped: true, DroppedReset: cur.ResetsAt}
				}
				if ev.Dropped {
					ev.Since = seen
				}
			}
			if ev.Dropped {
				result.backing[kind] = ev
			}
			// A window only past retention stays: without it a repeat of its numbers would pass for new.
			if cur == nil || ev.Dropped || expired(cur.ResetsAt, now) {
				continue
			}
		case cur == nil:
			// current is false for numbers of another or an unknown account, repeated under this one.
			take = current
			if ev.Dropped && !fresh {
				later := w.ResetsAt != nil && (ev.DroppedReset == nil || w.ResetsAt.After(*ev.DroppedReset)) && !SameCycle(w.ResetsAt, ev.DroppedReset)
				take = take && (said == saidRepeat && report.Since.After(ev.Since) || said == saidFirstSight && later && !expired(w.ResetsAt, now))
			}
			if !take {
				if ev.Dropped {
					result.backing[kind] = ev
				}
				continue
			}
			ev = ccEvidence{Since: ev.Since}
		case reportedUsage(*w).same(reportedUsage(*cur)):
			take, agree = fresh, !fresh // a repeat is no response: the reading keeps its age
		case said == saidResponse:
			take = !expired(w.ResetsAt, now) || expired(cur.ResetsAt, now)
		case said == saidRepeat:
			take = current && !report.Unproven && report.Since.After(ev.Since)
		default:
			take = canOnlyBeNewer(*w, *cur, ev, now)
			result.unordered = result.unordered || !take
		}
		out, older := Window{}, Window{}
		if cur != nil {
			older = *cur
		}
		if take {
			out = *w
			if said == saidRepeat {
				out.ObservedAt = report.Since // its numbers are as old as when they were first reported
			}
			u := reportedUsage(out)
			if cur != nil && rise(reportedUsage(*cur), u) > PaceMargin {
				// Repeats since the last response said nothing about use, so a large step to this one
				// is a rise over the whole time between the two, not a burst since the last repeat.
				older.recent = slices.DeleteFunc(slices.Clone(older.recent), func(x Sample) bool { return x.At.After(cur.ObservedAt) })
			}
			if cur == nil || !u.same(reportedUsage(*cur)) {
				fell := cur != nil && u.below(reportedUsage(*cur))
				if fell && rise(u, reportedUsage(*cur)) >= recentMinRise {
					ev.Lowered, ev.LoweredReset = true, out.ResetsAt
					older = Window{} // the readings before an early reset are another cycle's
				} else if ev.Lowered && !sameOrUnknownCycle(ev.LoweredReset, out.ResetsAt) {
					ev.Lowered, ev.LoweredReset = false, nil
				}
				if ev.FirstSeen && cur != nil && rise(reportedUsage(*cur), u) >= recentMinRise {
					older = withoutValue(older, *cur)
				}
				ev.Since, ev.FirstSeen = report.Since, said == saidFirstSight && report.Key != ""
			}
		} else {
			out, result.carried = *cur, true
			if w != nil && said == saidFirstSight && !agree {
				// First seen repeating an old value, as after an update from a version that
				// recorded it: what it left in the history goes too.
				older.recent = withoutValue(older, *w).recent
			}
		}
		if fresh {
			ev.Since, ev.FirstSeen = seen, false // a new response vouches for the numbers it leaves unchanged too
		}
		out.recent = nil
		kept := out
		kept.ObservedAt = seen // repeats stay in the history, for the day rate, after the reading's own time
		out.recent = withHistory(kept, older).recent
		if n := len(out.recent); agree && seen.Sub(out.ObservedAt) >= sampleEvery && (n == 0 || seen.Sub(out.recent[n-1].At) >= sampleEvery) && out.UsedPercent != nil {
			out.recent = append(out.recent, Sample{At: seen, Used: *out.UsedPercent, ResetsAt: out.ResetsAt})
		}
		out.recent = trueSamples(out)
		result.backing[kind] = ev
		result.windows = append(result.windows, out)
	}
	// Only a window still shown can be disputed.
	report.Unproven = report.Unproven || result.unordered
	shown := visibleQuotaWindows(result.windows, seen, now)
	differs := func(r ccSessionReading) bool {
		return r.Endpoint == report.Endpoint && disputes(r, shown, evidence.subscription, now)
	}
	result.disputed = differs(report) || slices.ContainsFunc(evidence.others, differs)
	return result
}

func displayWindowCurrent(window Window, observedAt, now time.Time) bool {
	return hasQuotaFact(window) && withinQuotaWindow(window, observedAt, now)
}

func hasQuotaFact(window Window) bool {
	if finite(window.UsedPercent, 0, 1000) != nil || finite(window.UsedUSD, 0, 1e9) != nil {
		return true
	}
	r := window.Requests
	return r != nil && (r.Unlimited || r.Limit != nil || r.Used != nil || r.Remaining != nil)
}

// Evaluate fills the derived fields and the account's headroom.
func Evaluate(a *Account, now time.Time) {
	a.Stale = a.retained || !a.ObservedAt.IsZero() && now.Sub(a.ObservedAt) > staleAfter
	for i := range a.Windows {
		a.Windows[i].evalRequests(now)
		evalWindow(&a.Windows[i], now)
	}
	var pool []Window
	for i := range a.Windows {
		if a.InPool(&a.Windows[i]) {
			pool = append(pool, a.Windows[i])
		}
	}
	a.Headroom, a.Deciding = headroom(pool)
	if c := a.Credits; c != nil {
		age := int(math.Max(0, now.Sub(c.ObservedAt).Minutes()))
		c.AgeMinutes = &age
	}
}

// Boundaries: the instants at which Evaluate gives the account other verdicts from the same
// readings, only because the clock passed them: it goes stale, a window resets, its recent rate
// lapses, or its elapsed share crosses a pace threshold (a tenth, a fifth, a half, the last
// quarter, or where the projection passes 100% or 60%). Past instants are included; callers filter.
func Boundaries(a *Account) []time.Time {
	var out []time.Time
	if !a.ObservedAt.IsZero() {
		out = append(out, a.ObservedAt.Add(staleAfter))
	}
	if c := a.Credits; c != nil {
		out = append(out, c.ObservedAt.Add(CreditsFresh))
	}
	for i := range a.Windows {
		w := &a.Windows[i]
		if hasQuotaFact(*w) && !w.ObservedAt.IsZero() && (viaKeepsQuota(a.Via) || w.fromSession) {
			out = append(out, w.ObservedAt.Add(QuotaWindowKeep))
		}
		if w.ExpiresAt != nil {
			out = append(out, *w.ExpiresAt)
		}
		if w.UsedPercent == nil {
			if hasQuotaFact(*w) && w.ResetsAt != nil {
				out = append(out, *w.ResetsAt)
			}
			continue
		}
		// The reading's own freshness expires with or without a reset time: its recent rate (and a
		// run-out forecast from it) lapses, and later the window goes stale.
		if !w.ObservedAt.IsZero() {
			out = append(out, w.ObservedAt.Add(recentFresh), w.ObservedAt.Add(staleAfter))
		}
		if w.ResetsAt == nil {
			continue
		}
		out = append(out, *w.ResetsAt)
		length := w.WindowMinutes
		if length == 0 {
			length = defaultMinutes[w.Kind]
		}
		if length == 0 || w.DurationUnreported || w.ResetMode == "rolling" {
			continue
		}
		used := *w.UsedPercent
		for _, e := range []float64{0.1, 0.2, 0.5, 0.75, used / 100, used / 60} {
			if e > 0 && e < 1 {
				out = append(out, w.ResetsAt.Add(-time.Duration((1-e)*float64(length)*float64(time.Minute))))
			}
		}
	}
	return out
}

func round1(v float64) *float64 { x := math.Round(v*10) / 10; return &x }

// RemainingForDisplay keeps the report's one-decimal value for notices and
// supplies the unrounded remainder to rows and whole-percent displays.
func (w Window) RemainingForDisplay() *float64 {
	if w.RemainingPercent == nil || w.UsedPercent == nil {
		return w.RemainingPercent
	}
	left := math.Max(0, 100-*w.UsedPercent)
	// A provider fraction such as 0.42 can come back one float below 42
	// after conversion to used percent. Never snap a positive value to zero.
	if whole := math.Round(left); whole > 0 && whole < 100 && math.Nextafter(left, whole) == whole {
		left = whole
	}
	return &left
}

// ObservedUsage returns the original reading, including after evaluation hides an expired
// cycle. It is for identifying observation changes, never for displaying current allowance.
func (w *Window) ObservedUsage() (*float64, *float64) {
	if w.withdrawn() {
		return w.observedUsedPercent, w.observedUsedUSD
	}
	return w.UsedPercent, w.UsedUSD
}

// withdrawn: evaluation hid the reading because its cycle or its grant ended.
func (w *Window) withdrawn() bool {
	return w.UnknownReason == "reset_passed" || w.UnknownReason == "expired"
}

// unsure: a session reading that is stale, disputed or another account's never gives a surplus hint.
func (w *Window) unsure() bool { return w.fromSession && (w.Stale || w.disputed) }

func evalWindow(w *Window, now time.Time) {
	if w.withdrawn() {
		w.UsedPercent, w.UsedUSD = w.observedUsedPercent, w.observedUsedUSD
	}
	w.UnknownReason = ""
	w.ExpiresInMinutes = nil
	w.RemainingPercent, w.ResetsInMinutes, w.ElapsedPercent, w.ProjectedPercent, w.AgeMinutes = nil, nil, nil, nil, nil
	w.RecentPercentPerHour, w.RunsOutInMinutes, w.recentRateExact = nil, nil, 0
	if !w.ObservedAt.IsZero() {
		age := int(math.Max(0, now.Sub(w.ObservedAt).Minutes()))
		w.AgeMinutes = &age
	}
	w.Stale = !w.ObservedAt.IsZero() && now.Sub(w.ObservedAt) > staleAfter
	if w.WindowMinutes == 0 {
		w.WindowMinutes = defaultMinutes[w.Kind]
	}
	w.Pace = "unknown"
	if w.ResetsAt != nil && !now.Before(*w.ResetsAt) {
		// A passed boundary says nothing about the new cycle. Even a runtime returning an
		// already expired reset cannot establish current allowance.
		w.observedUsedPercent, w.observedUsedUSD = w.UsedPercent, w.UsedUSD
		w.UsedPercent, w.UsedUSD = nil, nil
		w.Pace, w.UnknownReason = "reset_passed", "reset_passed"
		return
	}
	if w.expired(now) {
		w.observedUsedPercent, w.observedUsedUSD = w.UsedPercent, w.UsedUSD
		w.UsedPercent, w.UsedUSD = nil, nil
		w.UnknownReason = "expired"
		return
	}
	if w.UsedPercent == nil {
		return
	}
	used := *w.UsedPercent
	w.RemainingPercent = round1(math.Max(0, 100-used))
	if w.ResetsAt != nil {
		in := w.ResetsAt.Sub(now)
		m := int(math.Ceil(in.Minutes()))
		w.ResetsInMinutes = &m
	}
	if w.ExpiresAt != nil {
		m := int(math.Ceil(w.ExpiresAt.Sub(now).Minutes()))
		w.ExpiresInMinutes = &m
	}
	if used >= 100 {
		w.Pace = "exhausted"
		if w.OverageAllowed != nil && *w.OverageAllowed {
			w.Pace = "full" // Pulse b22fcc3: a limit that may run over is full at 100%, not spent
		}
		return
	}
	if w.OneTime() {
		return // No cycle to pace against: a grant is only used up or not.
	}
	if w.ResetsAt == nil || w.WindowMinutes == 0 || w.DurationUnreported || w.ResetMode == "rolling" {
		if w.ResetsAt == nil {
			// No reset to beat: the burn rate alone forecasts the run-out (CKP-ENG-26, D277).
			recentRate(w, now)
		}
		if used >= 90 || (w.RunsOutInMinutes != nil && *w.RunsOutInMinutes <= RunsOutTight) {
			w.Pace = "tight"
		}
		return
	}
	length := float64(w.WindowMinutes)
	left := float64(*w.ResetsInMinutes)
	elapsed := math.Max(0, math.Min(1, 1-left/length))
	w.ElapsedPercent = round1(elapsed * 100)
	// D539: half a window already spent is meaningful even before 10% of its clock has elapsed.
	if elapsed > 0 && (elapsed >= 0.1 || used >= 50) {
		w.ProjectedPercent = round1(used / elapsed)
	}
	recentRate(w, now)
	// One measure: allowance left against time left in the window (usage runs ahead of or behind
	// time). Tight needs the window to be underway (a fifth of it gone or half used), or a recent
	// burst that runs it out within three hours, before the reset, whatever the average. A burst
	// that runs it out later never makes it surplus. A nearly full window is not tight while
	// less of it remains to wait: 8% left with 6% of the week to go is on track.
	rem, timeLeft := 100-used, left/length*100
	switch {
	case (rem < timeLeft-PaceMargin && (elapsed >= 0.2 || used >= 50)) ||
		(w.RunsOutInMinutes != nil && *w.RunsOutInMinutes <= RunsOutTight) ||
		(rem < 10 && rem < timeLeft):
		w.Pace = "tight"
	case w.RunsOutInMinutes == nil && !w.unsure() && rem >= timeLeft+PaceMargin && rem >= 5:
		w.Pace = "surplus"
	default:
		w.Pace = "on_track"
	}
}

// recentRate: the rate between the oldest reading within recentLook of the latest one and the
// latest, for readings of the same cycle (a reset in between starts the count again). With no
// reset time known, a drop in the readings stands for an unseen reset: the count starts after it.
func recentRate(w *Window, now time.Time) {
	if w.UsedPercent == nil || w.ObservedAt.IsZero() || now.Sub(w.ObservedAt) > recentFresh {
		return
	}
	base := Sample{At: w.ObservedAt, Used: *w.UsedPercent}
	if w.ResetsAt == nil {
		base = unknownCycleBase(w)
	} else {
		for _, s := range w.recent {
			if SameCycle(s.ResetsAt, w.ResetsAt) && !s.At.After(w.ObservedAt) && w.ObservedAt.Sub(s.At) <= recentLook && s.At.Before(base.At) {
				base = s
			}
		}
	}
	span := w.ObservedAt.Sub(base.At)
	rise := *w.UsedPercent - base.Used
	if span < recentMinSpan || rise < 0 {
		return
	}
	rate := rise / span.Hours()
	w.RecentPercentPerHour, w.recentRateExact = round1(rate), rate
	if rise < recentMinRise || *w.UsedPercent >= 100 || (w.ResetsAt != nil && w.ResetsInMinutes == nil) {
		return
	}
	w.RunsOutInMinutes = projectedRunout(w, rate, now)
}

// unknownCycleBase: for a window with no reset time, the oldest reading within recentLook from
// which the readings never drop up to the latest one.
func unknownCycleBase(w *Window) Sample {
	base := Sample{At: w.ObservedAt, Used: *w.UsedPercent}
	var in []Sample
	for _, s := range w.recent {
		if s.ResetsAt == nil && w.inCycle(s.At) && s.At.Before(w.ObservedAt) && w.ObservedAt.Sub(s.At) <= recentLook {
			in = append(in, s)
		}
	}
	sort.SliceStable(in, func(i, j int) bool { return in[i].At.After(in[j].At) }) // newest first
	for _, s := range in {
		if s.Used > base.Used {
			break // a drop after s: an earlier cycle
		}
		base = s
	}
	return base
}

// sameOrUnknownCycle is SameCycle, and also two readings that both lack a reset time.
func sameOrUnknownCycle(a, b *time.Time) bool {
	return (a == nil && b == nil) || SameCycle(a, b)
}

// SameCycle: two readings name the same reset, within the jitter of a computed reset time.
func SameCycle(a, b *time.Time) bool {
	if a == nil || b == nil {
		return false
	}
	d := a.Sub(*b)
	return d < 2*time.Minute && d > -2*time.Minute
}

// ObservedCycleReset requires a reading beyond the old boundary and outside
// the existing cycle's jitter tolerance.
func ObservedCycleReset(previous, next *time.Time, observedAt time.Time) bool {
	return previous != nil && next != nil && !observedAt.Before(*previous) &&
		next.After(observedAt) && !SameCycle(previous, next)
}

// History keeps a sparse day for the full-day rate and a dense hour for bursts.
const (
	recentKeep  = 25 * time.Hour
	sampleEvery = 2 * time.Minute
)

// withHistory is w, which replaces older, keeping older's readings (and older itself) as samples.
// Without a reset time, the later of the two inferred cycle starts holds: a merge never brings
// back readings from before a drop either side has seen.
// Provenance names the reading behind a window for the derived quota-history ledgers, which keep
// it per cycle so a scoped Forget can find what that scope produced (AUD-01).
func (w Window) Provenance() string {
	switch {
	case w.savedLogin:
		return ProvenanceSavedLogin
	case w.scopedCodexRuntime:
		return ProvenanceCodexRuntime
	case w.Origin == "runtime" || w.Origin == "local_history":
		return w.Origin
	}
	return ProvenanceOther
}

const (
	ProvenanceSavedLogin   = "saved_login"
	ProvenanceCodexRuntime = "codex_runtime"
	ProvenanceOther        = "other"
	// ProvenanceUnknown marks a cycle that was begun before the ledgers tracked provenance.
	ProvenanceUnknown = "unknown"
)

func withHistory(w, older Window) Window { return mergeHistory(w, older, true) }

// mergeHistory is withHistory; spaced false keeps every reading of the cycle unthinned, for a
// caller that merges readings out of time order and thins once at the end (sampling 11-21 S7):
// thinning before every reading is in could drop the peak that marks a later-merged drop.
func mergeHistory(w, older Window, spaced bool) Window {
	rec := append(append([]Sample(nil), older.recent...), w.recent...)
	if s, ok := older.sampleOf(); ok {
		rec = append(rec, s)
	}
	if w.ResetsAt != nil {
		w.cycleStart, w.cycleAfter = time.Time{}, time.Time{}
	} else if older.ResetsAt == nil {
		if older.cycleStart.After(w.cycleStart) {
			w.cycleStart = older.cycleStart
		}
		if older.cycleAfter.After(w.cycleAfter) {
			w.cycleAfter = older.cycleAfter
		}
	}
	w.recent, w.cycleStart, w.cycleAfter = thinSpaced(rec, w, spaced)
	return w
}

// thinHistory applies the deferred spacing to a window merged with spaced false.
func thinHistory(w Window) Window {
	w.recent, w.cycleStart, w.cycleAfter = thin(w.recent, w)
	return w
}

// thin keeps this cycle's readings, oldest first: ten minutes apart before
// the recent hour, two minutes apart within it. History off keeps only the hour. It also returns
// the cycle start and the last reading before it, moved forward when a drop in the readings
// shows an unseen reset.
func thin(ss []Sample, w Window) ([]Sample, time.Time, time.Time) { return thinSpaced(ss, w, true) }

func thinSpaced(ss []Sample, w Window, spaced bool) ([]Sample, time.Time, time.Time) {
	keep := recentKeep
	if os.Getenv("MODELPLAN_HISTORY") == "off" {
		keep = time.Hour
	}
	var in []Sample
	for _, s := range ss {
		if sameOrUnknownCycle(s.ResetsAt, w.ResetsAt) && w.inCycle(s.At) && s.At.Before(w.ObservedAt) && w.ObservedAt.Sub(s.At) <= keep {
			in = append(in, s)
		}
	}
	sort.SliceStable(in, func(i, j int) bool { return in[i].At.Before(in[j].At) })
	start, after := w.cycleStart, w.cycleAfter
	if w.ResetsAt == nil {
		in, start, after = afterLastDrop(in, w)
	}
	if !spaced {
		return in, start, after
	}
	var out []Sample
	for _, s := range in {
		spacing := sampleEvery
		if w.ObservedAt.Sub(s.At) > time.Hour {
			spacing = 10 * time.Minute
		}
		if len(out) == 0 || s.At.Sub(out[len(out)-1].At) >= spacing {
			out = append(out, s)
		}
	}
	return out, start, after
}

// afterLastDrop: with no reset time, a drop in the readings (the latest included) stands for an
// unseen reset. Readings before it are of an earlier cycle; cut them before the sparse sampling
// can thin the peak that marks the drop and leave a rate spanning two cycles. It returns the
// readings kept, the cycle start: the first reading after the last drop (w's own when w drops),
// or w's earlier cycle start when there is no drop (moved back to the earliest kept reading,
// which a later merge can supply), and the last reading before the drop.
func afterLastDrop(in []Sample, w Window) ([]Sample, time.Time, time.Time) {
	cut := 0
	for i := 1; i < len(in); i++ {
		if in[i].Used < in[i-1].Used {
			cut = i
		}
	}
	if n := len(in); n > 0 && w.UsedPercent != nil && *w.UsedPercent < in[n-1].Used {
		cut = n
	}
	switch {
	case cut == len(in) && cut > 0:
		return in[cut:], w.ObservedAt, in[cut-1].At
	case cut > 0:
		return in[cut:], in[cut].At, in[cut-1].At
	}
	start := w.cycleStart
	if !w.cycleAfter.IsZero() && len(in) > 0 && in[0].At.Before(start) {
		start = in[0].At
	}
	return in, start, w.cycleAfter
}

// addSample appends a reading to a window's history: the readers attach what they kept.
func (w *Window) addSample(s Sample) { w.recent = append(w.recent, s) }

// sampleOf is the window's own reading as a sample.
func (w Window) sampleOf() (Sample, bool) {
	if w.UsedPercent == nil || w.ObservedAt.IsZero() {
		return Sample{}, false
	}
	return Sample{At: w.ObservedAt, Used: *w.UsedPercent, ResetsAt: w.ResetsAt}, true
}

// headroom: an exhausted window decides; else the longest window with a known pace decides in
// both directions (tight: conserve, surplus: spend, on pace: normal). A tight shorter window under
// a relaxed longer one is a short wait, not a reason to save: it never makes the account conserve.
func headroom(ws []Window) (string, string) {
	sorted := append([]Window(nil), ws...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].WindowMinutes > sorted[j].WindowMinutes })
	for _, w := range sorted {
		if w.Pace == "exhausted" {
			return "exhausted", w.Kind
		}
	}
	for _, w := range sorted {
		switch w.Pace {
		case "tight":
			return "conserve", w.Kind
		case "surplus":
			return "spend", w.Kind
		case "on_track":
			return "normal", w.Kind
		}
	}
	return "unknown", ""
}

func unixTime(v *int64) *time.Time {
	if v == nil || *v <= 0 {
		return nil
	}
	t := time.Unix(*v, 0).UTC()
	return &t
}

func finite(v *float64, lo, hi float64) *float64 {
	if v == nil || math.IsNaN(*v) || math.IsInf(*v, 0) || *v < lo || *v > hi {
		return nil
	}
	return v
}

func marshal(v any) []byte {
	b, _ := json.MarshalIndent(v, "", "  ")
	return append(b, '\n')
}

// ---- One provider's cached reading, and the helpers every reader shares.

type codexbarEntry struct {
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
	Source              string          `json:"source,omitempty"` // how the reader got it: api | oauth | local | …
	Status              string          `json:"status"`           // ok | estimated | error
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
	// SubscriptionRef: the account's reference (identity.go), from the account id or the API key; neither is kept.
	SubscriptionRef string `json:"subscriptionRef,omitempty"`
	// ReportedModels (D99): model slugs the tool itself lists for the signed-in account; slugs only.
	ReportedModels []string `json:"reportedModels,omitempty"`
	// Cards: the account's reserve (extra resets) when the reader reads one (ZCode Coding Plan, zcode_reset.go).
	Cards   []Card   `json:"cards,omitempty"`
	PoolKey string   `json:"pool,omitempty"`
	Balance *Credits `json:"balance,omitempty"`
	// Withheld: the account is hidden in the app; this entry only names it (hidden_account.go).
	Withheld bool `json:"withheld,omitempty"`

	identity string
}

func (e codexbarEntry) binding(basis string) *Binding {
	if e.SubscriptionRef == "" || IdentityOff() {
		return nil
	}
	return &Binding{Ref: e.SubscriptionRef, Status: "verified", Basis: basis, ObservedAt: e.ObservedAt}
}

func lockFile(p string, now time.Time, stale time.Duration) (func(), bool) {
	_ = os.MkdirAll(filepath.Dir(p), 0o700)
	if fi, err := os.Stat(p); err == nil && now.Sub(fi.ModTime()) > stale {
		_ = os.Remove(p) // left behind by a killed refresh
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, false
	}
	f.Close()
	return func() { _ = os.Remove(p) }, true
}

type limited struct {
	w io.Writer
	n int
}

func (l *limited) Write(p []byte) (int, error) {
	if len(p) > l.n {
		_, _ = l.w.Write(p[:l.n])
		l.n = 0
		return len(p), nil
	}
	l.n -= len(p)
	return l.w.Write(p)
}

var labelRe = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} ._:/+()-]{0,39}$`)

// label keeps a display label a vendor reported (a window title, a plan name) short and plain.
func label(s string) string {
	s = strings.TrimSpace(s)
	if !labelRe.MatchString(s) {
		return ""
	}
	return s
}

var (
	emailRe = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	tokenRe = regexp.MustCompile(`[A-Za-z0-9_\-]{24,}`)
	userDir = regexp.MustCompile(`(/Users|/home)/[^/\s]+`)
)

// clean: one short line without the home directory, e-mail addresses or token-like strings.
func clean(s, home string) string {
	if home != "" {
		s = strings.ReplaceAll(s, home, "~")
	}
	s = userDir.ReplaceAllString(s, "~")
	s = emailRe.ReplaceAllString(s, "<email>")
	s = tokenRe.ReplaceAllString(s, "<id>")
	return short(s)
}
