// SPDX-License-Identifier: MIT
package rows

import "time"

// Input is a single command's immutable projection facts. Adapters own the I/O
// and generation fence. Callers must finish populating these slices before
// building and must not mutate them until the build completes. All fields are
// excluded from JSON: raw adapter facts must never be exported as display rows.
type Input struct {
	Activities        []ActivityInput `json:"-"`
	Now               time.Time       `json:"-"`
	ConsentGeneration uint64          `json:"-"`
	// ConsentChanged requests the fail-closed shape after the publication retry: declared rows only.
	ConsentChanged bool             `json:"-"`
	ReadersOff     bool             `json:"-"`
	PrivacyBlocked bool             `json:"-"`
	ReadOnly       bool             `json:"-"`
	Offline        bool             `json:"-"`
	IdentityOff    bool             `json:"-"`
	Catalogue      []CatalogueEntry `json:"-"`
	Consents       []ConsentRecord  `json:"-"`
	Profiles       []ProfileState   `json:"-"`
	Accounts       []AccountInput   `json:"-"`
	Sources        []SourceState    `json:"-"`
	Admissions     []Admission      `json:"-"`
	// Union of keys from local.json plans, windows and resetCards, not array positions.
	DeclaredPlanIDs   []string          `json:"-"`
	DeclaredPlanNames map[string]string `json:"-"` // explicit labels by declaration ID
	KeychainBlocks    []KeychainBlock   `json:"-"`
	// Established (D943; b8-owner-61, after Pulse AppSettings+Accounts.shownAccounts): the tools that
	// were read before on this Mac, keyed by canonical tool id. An entry is the proof; it can outlive
	// the windows, the account identity and the detection. A row that keeps its place while the user must
	// act carries the entry's references, so every surface keeps the members it showed before.
	Established map[string]Established `json:"-"`
}

// Established is the identity an established subscription keeps while it has no reading.
type Established struct {
	// SubscriptionRefs are the last verified references; empty when the route keeps none or the
	// reading may belong to another account.
	SubscriptionRefs []string
	// ReadAt is when each was last read successfully, by its reference; "" is a subscription without one.
	ReadAt map[string]time.Time
}

// ActivityInput is admitted session provenance, not a provider-level working flag.
type ActivityInput struct {
	ToolID, SubscriptionRef, SessionRef string
	BindingVerified                     bool
	Phase                               ActivityPhase
	RecordAt, ExpiresAt                 time.Time
	SubagentAt                          *time.Time
}

// CatalogueEntry contains evaluated catalogue facts, not remote display text,
// paths, signals or hosts. Output names/art keys come from the CLI's title table.
type CatalogueEntry struct {
	// A saved key can need a decision before its first successful reading.
	SavedKey bool
	ToolID       string
	ReaderID     string
	Backend      string
	Detected     bool
	Retired      bool
	ReaderExists bool
	Status       string
	// InstalledLater: detected now, and absent when this Mac's engine first looked (D238).
	InstalledLater bool
	// NeverRead: no read of this tool ever succeeded and its automatic reading is paused (#3001).
	NeverRead bool
}

// ConsentRecord includes persisted allow/deny decisions and computed implicit
// facts from the same captured consent view used by admission. Omit an absent
// decision unless an adapter established implicit local/runtime permission.
// State must never be inferred from a reader's status string.
type ConsentRecord struct {
	ToolID         string
	Generation     uint64
	State          Consent
	Outdated       bool
	CleanupPending bool
}

// Admission describes a veto independently of saved consent. Veto is a raw
// compiled blocked value for the mapping table, not a message or credential.
// Empty Veto means there is no admission veto; reader existence is separate.
type Admission struct {
	ToolID string
	Veto   string
}

// ProfileState comes from READERS, or a corresponding cache-only adapter for a
// legacy/local source. (ToolID, DeclaredPlanID, ProfileKey) joins an AccountInput.
// ProfileKey is an internal correlation key, never a row/window id or locator.
// A declared account sets DeclaredPlanID and leaves ToolID empty.
type ProfileState struct {
	ToolID         string
	DeclaredPlanID string
	ProfileKey     string
	LatestAttempt  AttemptResult
	AttemptedAt    *time.Time
	// Keep raw time, including nil/future: the classifier must distinguish it.
	ObservedAt      *time.Time
	WithinFreshness bool
	FreshUntil      *time.Time
	LastFailure     *FailureInput
	// LoginChanged/GenerationChanged discard old numbers, not retain them.
	LoginChanged      bool
	GenerationChanged bool
	AccountLocator    *string
	Busy              bool
	CoolingDown       bool
	// NextAttemptAt is a known lower bound, not permission to bypass CoolingDown/Busy.
	NextAttemptAt *time.Time
}

// FreshAt reports whether the latest attempt can support a current claim.
func (p ProfileState) FreshAt(now time.Time) bool {
	return p.LatestAttempt == AttemptResultSucceeded && p.WithinFreshness &&
		p.FreshUntil != nil && now.Before(*p.FreshUntil)
}

type FailureInput struct {
	// Compiled status/error value, mapped and validated before export.
	Code string
	At   *time.Time
}

// AccountInput carries measurements only. ProfileState is authoritative for
// attempts, freshness, discards and locators. SubscriptionRef is an already
// allocated, verified random local reference; no hash or positional substitute.
type AccountInput struct {
	ResetCards *ResetCards
	// Route is the reviewed read path; never infer it from provider text.
	Route Route
	// SourceDetail labels a finer lane of Route (display only, never identity).
	SourceDetail    SourceDetail
	ToolID          string
	DeclaredPlanID  string
	ProfileKey      string
	Source          string
	SubscriptionRef *string
	PlanID          string
	Beta            bool
	Estimated       bool
	Credits         *CreditsInput
	Windows         []WindowInput
	// ExpiredQuotaReading records a displayable quota reading withdrawn by the adapter at its deadline.
	ExpiredQuotaReading bool
}

type CreditsInput struct {
	Balance  *float64
	Unit     string
	Currency string
	// Peak/PeakSince: the watched since-top-up mark (D543/D544), projected as Credits.Baseline.
	Peak      *float64
	PeakSince *time.Time
	// ObservedAt is when the balance was read; KeepUntil is the producer's retention ceiling for it (Q1).
	ObservedAt *time.Time
	KeepUntil  *time.Time
}

// WindowInput keys/roles/plans may contain raw provider values. The projection
// applies allow-lists and generic fallbacks before forming any exported field.
type WindowInput struct {
	Source WindowSource
	// ReadScope is the consent scope this reading was taken under; "" when the producer cannot tell.
	ReadScope string
	// ModelIDs is explicit provider scope; nil means plan-wide.
	ModelIDs []string
	// ScopeName names an unreviewed model scope. Only its safe form is ever shown (SafeScopeName).
	ScopeName string
	// OtherModel: a per-model quota without a reviewed model name (G8), labelled "Other model" / 其他模型.
	OtherModel       bool
	Kind             string
	DurationSeconds  *int64
	Limit            string
	Pool             string
	ResetMode        string
	MCPRemaining     *int64
	UsedCredits      *float64
	RemainingPercent *float64
	ResetsAt         *time.Time
	// OneTime: a grant that never refills (Kiro bonus credits). ExpiresAt is when it lapses, when known.
	OneTime    bool
	ExpiresAt  *time.Time
	ObservedAt *time.Time
	// KeepUntil is the producer's retention ceiling for this window's own observation (quota.QuotaWindowKeep
	// after it); nil when the producer keeps no ceiling. The projection takes the earlier of it and ResetsAt.
	KeepUntil *time.Time
	Forecast  *WindowForecast
}

// KiroExit carries only a normal process exit and the ACP request awaiting a reply.
type KiroExit struct {
	ExitCode uint8  `json:"exitCode"`
	Step     string `json:"step"`
}

func (e *KiroExit) Valid() bool {
	return e != nil && (e.Step == "initialize" || e.Step == "getUsage")
}

// SourceState preserves distinct emitting channels so exhaustive mapping tests
// can cover status/reason/errorCode/blocked independently. No raw text is copied
// into an exported message. Source is internal, never a row identity.
type SourceState struct {
	KiroExit  *KiroExit
	ToolID    string
	Source    string
	Status    string
	Reason    string
	ErrorCode string
	Blocked   string
	// APIKey: this read went out with an API key, for a tool that can also be read with a sign-in (#4290).
	APIKey bool
}

// KeychainBlock is READERS' actual credential-read-blocked fact. A saved unset
// or denied choice alone is insufficient: Blocked is false when a readable
// credentials file supplied the read. Status maps the closed Keychain vocabulary.
type KeychainBlock struct {
	ToolID  string
	Blocked bool
	Status  string
}
