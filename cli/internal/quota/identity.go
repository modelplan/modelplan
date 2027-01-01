package quota

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// Subscriptions are known by random local references. When a reader sees which account a meter
// belongs to (Codex's account reading, Claude Code's own account metadata,
// the API key of a native reader), the collecting run maps a keyed hash of that identity to a
// reference in <cache>/observed/subscriptions.json, made at random the first time. The identity
// itself is never stored, and the hash never leaves that file: the snapshot and the ledgers carry
// only the reference, which says nothing about the account. Reading never writes: a read-only run
// shows only references made before.

// Binding: which subscription an account's meters belong to. Status is verified: the reader saw
// the account. Basis names how: codex-account, claude-config or api-key.
type Binding struct {
	Ref        string    `json:"subscriptionRef"`
	Status     string    `json:"status"`
	Basis      string    `json:"basis"`
	ObservedAt time.Time `json:"observedAt"`
}

// UniqueSubscriptionRefs is for the legacy source-level projection only. Two
// distinct verified accounts must not overwrite each other. Activity observation
// uses the stricter per-session ledger binding instead of this fallback.
func UniqueSubscriptionRefs(accounts []Account) map[string]string {
	refs := map[string]string{}
	ambiguous := map[string]bool{}
	for _, a := range accounts {
		if a.Subscription == nil || a.Subscription.Status != "verified" || a.Subscription.Ref == "" {
			continue
		}
		ref := a.Subscription.Ref
		if old := refs[a.Source]; old != "" && old != ref {
			ambiguous[a.Source] = true
		}
		refs[a.Source] = ref
	}
	for source := range ambiguous {
		delete(refs, source)
	}
	return refs
}

const maxSubscriptions = 200

type subscriptionMap struct {
	SchemaVersion int                         `json:"schemaVersion"`
	Key           string                      `json:"key"`
	Refs          map[string]subscriptionItem `json:"refs"` // keyed hash of basis and identity
}

type subscriptionItem struct {
	Ref    string    `json:"ref"`
	Basis  string    `json:"basis"`
	LastAt time.Time `json:"lastAt"`
	// OpenCodeStore (PRIV-11): a reference made under the shared OpenCode Go key basis before the
	// store scope (D529) had its own, and since seen carrying a store reading. Forget of that scope
	// erases it; nothing else reads the mark.
	OpenCodeStore bool `json:"openCodeStore,omitempty"`
}

func subscriptionID(key []byte, basis, identity string) string {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(basis + "\x00" + identity))
	return hex.EncodeToString(h.Sum(nil))
}

// readSubscriptionMap reads the map as it is, without the lock. Writers replace it
// atomically, so a reader sees one whole version. ok is false when it is missing or invalid.
func readSubscriptionMap(cache string) (subscriptionMap, bool) {
	var m subscriptionMap
	b, status := readBounded(subscriptionsPath(cache), 256<<10)
	if status != "" || json.Unmarshal(b, &m) != nil || m.SchemaVersion != 1 || m.Refs == nil {
		return subscriptionMap{}, false
	}
	return m, true
}

// installationKey is the existing 32-byte key, or nil when none has been made yet.
func (m subscriptionMap) installationKey() []byte {
	key, err := hex.DecodeString(m.Key)
	if err != nil || len(key) != 32 {
		return nil
	}
	return key
}

func subscriptionsPath(cache string) string {
	return filepath.Join(cache, "observed", "subscriptions.json")
}

// publishSubscription fences all durable changes, including a known reference's
// hourly recency update. Contention must not hide that reference from the reader.
func (g ReaderGrant) publishSubscription(cache, basis, identity string, now time.Time) string {
	identity = strings.TrimSpace(identity)
	if cache == "" || identity == "" || g.StillValid != nil && !g.StillValid() {
		return ""
	}
	known := lookupSubscriptionItem(cache, basis, identity)
	if known.Ref != "" && now.Sub(known.LastAt) < time.Hour {
		return known.Ref
	}
	var ref string
	write := func() error {
		if g.StillValid != nil && !g.StillValid() {
			return consent.ErrChanged
		}
		ref = writeSubscription(cache, basis, identity, now, known.Ref)
		return nil
	}
	var err error
	if g.Publish == nil {
		err = write()
	} else {
		err = g.Publish(write)
	}
	if err == nil {
		return ref
	}
	if errors.Is(err, consent.ErrBusy) && (g.StillValid == nil || g.StillValid()) {
		return known.Ref
	}
	return ""
}

// assignSubscription: the reference for an identity seen by basis, made the first time. "" when
// the identity is empty or the map cannot be read or written (it is then left as it is).
func assignSubscription(cache, basis, identity string, now time.Time) string {
	identity = strings.TrimSpace(identity)
	if cache == "" || identity == "" {
		return ""
	}
	// A fresh reference needs no write, so it is answered without the lock (G3-147).
	if it := lookupSubscriptionItem(cache, basis, identity); it.Ref != "" && now.Sub(it.LastAt) < time.Hour {
		return it.Ref
	}
	return writeSubscription(cache, basis, identity, now, "")
}

// A recency update must never recreate an entry removed while publication waited.
func writeSubscription(cache, basis, identity string, now time.Time, expectedRef string) string {
	unlock, ok := consent.TryCacheLock(filepath.Join(cache, "observed", "subscriptions.lock"))
	if !ok {
		return expectedRef
	}
	defer unlock()
	m := subscriptionMap{SchemaVersion: 1, Refs: map[string]subscriptionItem{}}
	b, status := readBounded(subscriptionsPath(cache), 256<<10)
	switch status {
	case "":
		if json.Unmarshal(b, &m) != nil || m.SchemaVersion != 1 || m.Refs == nil {
			return "" // not ours to replace: every reference would change
		}
	case "missing":
	default:
		return ""
	}
	key, err := hex.DecodeString(m.Key)
	if err != nil || len(key) != 32 {
		if len(m.Refs) > 0 {
			return ""
		}
		key = randomBytes(32)
		if key == nil {
			return ""
		}
		m.Key = hex.EncodeToString(key)
	}
	id := subscriptionID(key, basis, identity)
	it, seen := m.Refs[id]
	if expectedRef != "" && it.Ref != expectedRef {
		return ""
	}
	if !seen {
		r := randomBytes(8)
		if r == nil {
			return ""
		}
		it = subscriptionItem{Ref: hex.EncodeToString(r), Basis: basis}
	}
	if seen && now.Sub(it.LastAt) < time.Hour {
		return it.Ref // fresh enough; no write
	}
	it.LastAt = now.UTC().Truncate(time.Minute)
	m.Refs[id] = it
	for len(m.Refs) > maxSubscriptions { // the one seen longest ago goes first
		var oldest string
		for k, v := range m.Refs {
			if oldest == "" || v.LastAt.Before(m.Refs[oldest].LastAt) {
				oldest = k
			}
		}
		delete(m.Refs, oldest)
	}
	out, _ := json.MarshalIndent(m, "", "  ")
	if os.MkdirAll(filepath.Dir(subscriptionsPath(cache)), 0o700) != nil || writeAtomic(subscriptionsPath(cache), append(out, '\n')) != nil {
		return expectedRef
	}
	return it.Ref
}

// markOpenCodeStoreRefs (PRIV-11) marks the shared-basis items among refs as seen with a store
// reading, so Forget of the store scope finds them after that reading is replaced or revoked. It
// never reads a credential: refs come from cached readings, or from a lookup by a key the caller
// already holds for its own read.
func markOpenCodeStoreRefs(cache string, refs []string, now time.Time) error {
	return markOpenCodeStoreRefsWithLock(cache, refs, func() (func(), bool) {
		return consent.TryCacheLock(filepath.Join(cache, "observed", "subscriptions.lock"))
	})
}

// When lock is nil the caller already holds subscriptions.lock.
func markOpenCodeStoreRefsWithLock(cache string, refs []string, lock func() (func(), bool)) error {
	want := map[string]bool{}
	for _, r := range refs {
		if r != "" {
			want[r] = true
		}
	}
	if cache == "" || len(want) == 0 {
		return nil
	}
	shared := nativeIdentityBasis(Selection{Provider: "opencodego"})
	pending := func(m subscriptionMap) bool {
		for _, it := range m.Refs {
			if want[it.Ref] && it.Basis == shared && !it.OpenCodeStore {
				return true
			}
		}
		return false
	}
	if m, ok := readSubscriptionMap(cache); !ok || !pending(m) {
		return nil // nothing to mark (an unreadable map is Forget's to report), so no lock or write
	}
	if lock != nil {
		unlock, ok := lock()
		if !ok {
			return errors.New("identity cleanup busy")
		}
		defer unlock()
	}
	m, ok := readSubscriptionMap(cache)
	if !ok {
		return nil
	}
	changed := false
	for id, it := range m.Refs {
		if want[it.Ref] && it.Basis == shared && !it.OpenCodeStore {
			it.OpenCodeStore = true
			m.Refs[id] = it
			changed = true
		}
	}
	if !changed {
		return nil
	}
	out, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(subscriptionsPath(cache), append(out, '\n'))
}

// openCodeStoreStampedRefs: the references carried by cached OpenCode Go readings stamped with the
// store scope (native.json).
func openCodeStoreStampedRefs(cache string) []string {
	b, status := readBounded(nativePath(cache), 4<<20)
	if status != "" {
		return nil
	}
	var doc struct {
		Providers []nativeCacheEntry `json:"providers"`
	}
	if json.Unmarshal(b, &doc) != nil {
		return nil
	}
	var refs []string
	for _, e := range doc.Providers {
		if e.Provider == "opencodego" && e.Admission != nil && e.Admission.Scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore && e.SubscriptionRef != "" {
			refs = append(refs, e.SubscriptionRef)
		}
	}
	return refs
}

func randomBytes(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return nil
	}
	return b
}

// IdentityOff: MODELPLAN_IDENTITY=off stops reading account identities; no reference is made or
// shown.
func IdentityOff() bool {
	v := strings.ToLower(os.Getenv("MODELPLAN_IDENTITY"))
	return v == "off" || v == "0" || v == "false"
}

// claudeIdentity: the previous snapshot's identity while the config file is unchanged, else the
// account read again from it. Nil when off, unreadable or signed out.
func claudeIdentity(cache string, prev *ccSnapshot, now time.Time) *ccIdentity {
	if IdentityOff() {
		return nil
	}
	home, _ := os.UserHomeDir()
	file := ClaudeConfigFile(home)
	fi, err := os.Stat(file)
	if err != nil {
		return nil
	}
	// An identity saved before it carried the reader's keys is read again, once.
	if prev != nil && prev.Identity != nil && prev.Identity.AccountKey != "" && prev.Identity.FileSize == fi.Size() && prev.Identity.FileTime.Equal(fi.ModTime().UTC()) {
		return prev.Identity
	}
	id, err := claudeAccount(file)
	if err != nil {
		return nil
	}
	ref := assignSubscription(cache, "claude-config", id, now)
	if ref == "" {
		return nil
	}
	account, org, _ := strings.Cut(id, "/")
	return &ccIdentity{Ref: ref, AccountKey: readerHash(cache, "claude:account", account), OrganizationKey: readerHash(cache, "claude:organization", org),
		FileSize: fi.Size(), FileTime: fi.ModTime().UTC(), ObservedAt: now.UTC().Truncate(time.Second)}
}

// CodexSubscription: the reference of the account in the recent Codex account reading, "" when
// unknown. ClaudeSubscription: the one the status line recorded for Claude Code.
// Both read their cache file only when its metadata moved (cache_memo.go).
func CodexSubscription(cache string, now time.Time) string {
	ref, _ := CodexSessionBinding(cache, now)
	return ref
}

// EraseCodexHolds also handles identity-off observation, which has no account
// publication to end the period. Only an unreadable ledger needs the account lock.
func EraseCodexHolds(cache string) error {
	return speed.EraseCodexHolds(cache, func() error {
		unlock, ok := consent.TryCacheLock(filepath.Join(cache, "observed", "codex-account.lock"))
		if !ok {
			return consent.ErrReaderBusy
		}
		defer unlock()
		return invalidateCodexHoldPeriod(cache)
	})
}

// Keep the quota and its session cutoff. A restored hold must fail even when
// the same account is still verified and the clock has not advanced.
func invalidateCodexHoldPeriod(cache string) error {
	s := readAccountSnapshot(cache)
	if s == nil {
		return nil
	}
	if s.FailedReadBinding != nil {
		s.FailedReadBinding.HoldPeriod = rand.Text()
	} else {
		s.HoldPeriod = rand.Text()
	}
	return save(cache, s)
}

// CodexSessionBinding reads the reference and the earliest eligible turn from one snapshot.
func CodexSessionBinding(cache string, now time.Time) (string, time.Time) {
	in := CodexSessionIngest(cache, now)
	if in.CodexHold != nil {
		return "", time.Time{}
	}
	return in.Subscription, in.SubscriptionSince
}

// CodexSessionIngest keeps renewal evidence separate from the account exposed to readers.
func CodexSessionIngest(cache string, now time.Time) speed.Ingest {
	if IdentityOff() {
		return speed.Ingest{}
	}
	s, ok := codexAccountBinding(cache)
	if !ok || s.evidence.Ref == "" {
		return speed.Ingest{}
	}
	admission := consent.Capture()
	if allowed, _, _, _ := admission.ScopeGrant(consent.ScopeCodexRuntimeUsage); !allowed {
		return speed.Ingest{}
	}
	// Legacy runtime snapshots have no stamp. current checks their original
	// grant separately. Only a stamped, present file can support a hold.
	if s.generation != "" && (!codexCaptureAllowed(admission, &accountSnap{Route: s.route, Admission: s.admission}) ||
		!codexCaptureAllowed(admission, &accountSnap{Admission: s.evidence.Admission})) {
		return speed.Ingest{}
	}
	generation, seen := codexLoginFile(CodexHome())
	e := s.current(admission, generation, now)
	if e.Ref == "" && seen && generation != s.evidence.Generation {
		if prior := s.acrossRenewal(admission, now); prior.Ref != "" {
			return speed.Ingest{SubscriptionSince: prior.Since, CodexHold: &speed.CodexHold{Ref: prior.Ref, Period: prior.HoldPeriod, VerifiedAt: prior.Observed}}
		}
	}
	// A failed refresh keeps the last verification, with its own time and period.
	return speed.Ingest{Subscription: e.Ref, SubscriptionSince: e.Since, CodexVerification: e.verification()}
}

func (e codexSessionEvidence) verification() speed.CodexVerification {
	return speed.CodexVerification{Ref: e.Ref, Period: e.HoldPeriod, Since: e.Since, Observed: e.Observed}
}

func (b codexBinding) current(admission consent.Admission, generation string, now time.Time) codexSessionEvidence {
	e := b.evidence
	if IdentityOff() || b.withheld || e.Ref == "" || e.Observed.IsZero() || e.Since.IsZero() ||
		e.Since.After(e.Observed) || e.Observed.After(now) || now.Sub(e.Observed) >= accountKeep {
		return codexSessionEvidence{}
	}
	if b.ref != "" && b.ref != e.Ref {
		return codexSessionEvidence{}
	}
	allowed, _, revoked, _ := admission.ScopeGrant(consent.ScopeCodexRuntimeUsage)
	if !allowed {
		return codexSessionEvidence{}
	}
	// A legacy runtime success may identify its own account, but cannot
	// establish continuity across a failure or a newer grant.
	if b.status == "ok" && b.generation == "" && generation == codexLoginAbsent && b.route != "oauth" {
		if revoked == 0 && (b.admission == nil || codexStampAllowed(admission.State(), b.admission)) {
			return e
		}
	}
	if generation == "" || b.generation != generation || e.Generation != generation {
		return codexSessionEvidence{}
	}
	if b.status != "ok" && !b.retainsEvidence() {
		return codexSessionEvidence{}
	}
	if !codexCaptureAllowed(admission, &accountSnap{Route: b.route, Admission: b.admission}) ||
		!codexCaptureAllowed(admission, &accountSnap{Admission: e.Admission}) {
		return codexSessionEvidence{}
	}
	return e
}

func (b codexBinding) retainsEvidence() bool {
	return b.status == "error" && b.generation != codexLoginAbsent &&
		(b.code == "schema_changed" || transientFailure(b.code))
}

// codexRenewalGap (#4238) is the longest time between two good readings that a rewritten sign-in
// file may lie in without ending the verified period: 10 minutes 30 seconds, inclusive. That is one
// missed reading: the ordinary interval, the first retry with its largest spread, and one read
// timeout. Longer backoffs and sleep do not extend it.
var codexRenewalGap = AccountEvery + transientRetries[0] + RetrySpread(transientRetries[0]) + accountTimeout

// acrossRenewal is the evidence that can outlive a rewrite of Codex's sign-in file, as in a token
// renewal: verified at most codexRenewalGap ago, under a file that was present then and at the last
// attempt. It passes every check of current against its own generation. Observations can hold
// that evidence, but only the next good reading can confirm the account.
//
// Accepted: the file is not opened and nothing is inferred from use, so a change from account A to
// B and back to A that no account reading saw within the gap looks like a renewal. The same holds
// for a sign-out or an API key that no account reading saw. A reading that saw one leaves no
// evidence, which ends the period at once.
func (b codexBinding) acrossRenewal(admission consent.Admission, now time.Time) codexSessionEvidence {
	if !b.fileSeen || !b.evidence.FileSeen || now.Sub(b.evidence.Observed) > codexRenewalGap {
		return codexSessionEvidence{}
	}
	b.generation = b.evidence.Generation
	return b.current(admission, b.generation, now)
}

func (s *accountSnap) updateSessionBinding(previous *accountSnap, admission consent.Admission, now time.Time) {
	if IdentityOff() || s.Withheld || s.bindingConflict {
		return
	}
	prior := previous.binding().current(admission, s.LoginGeneration, now)
	attempt := s.binding()
	renewed := false
	if prior.Ref == "" && attempt.fileSeen {
		prior = previous.binding().acrossRenewal(admission, now)
		renewed = prior.Ref != ""
	}
	if s.Status == "ok" {
		if s.SubscriptionRef != "" {
			since := s.ObservedAt
			continues := prior.Ref == s.SubscriptionRef && (renewed || prior.Generation == s.LoginGeneration) &&
				attempt.current(admission, s.LoginGeneration, now).Ref != ""
			if continues {
				since = prior.Since
			}
			// The period is what settles held work, so it continues only from reading to reading.
			// After a longer pause another account may have signed in and out again, even when the
			// same file is back. A clock correction can also reuse a timestamp across an account switch.
			if continues && s.ObservedAt.Sub(prior.Observed) <= codexRenewalGap {
				s.HoldPeriod = prior.HoldPeriod
			} else {
				s.HoldPeriod = rand.Text()
			}
			s.SessionBindingSince = &since
		}
		return
	}
	// The evidence keeps its own time and generation: a failed attempt verifies nothing.
	attempt.evidence = prior
	kept := attempt.current(admission, s.LoginGeneration, now)
	if renewed {
		kept = attempt.acrossRenewal(admission, now)
	}
	if kept.Ref != "" {
		s.FailedReadBinding = &prior
	}
}

func (s *accountSnap) sessionBindingStart() time.Time {
	if s.SessionBindingSince != nil {
		return *s.SessionBindingSince
	}
	// Older snapshots may have changed subscriptions without a login file change.
	return s.ObservedAt
}

// zcodeLoginBasis is the identity basis of ZCode's QR-code sign-in (D632).
const zcodeLoginBasis = "zcode-login:zai"

// ZCodeSubscription returns the recorded reference only while the same provider
// file and consent scope are current. It reads metadata and sanitized cache only.
// On ZCode's QR-code sign-in (D632) it is the sign-in's local reference while that
// route is the one production selects and the sign-in is still the good reading's.
func ZCodeSubscription(cache string, admission consent.Admission, now time.Time) string {
	return zcodeBinding(cache, admission, now).ref
}

// zcodeAccountBinding ties the reference to the good reading's storefront and generation.
type zcodeAccountBinding struct {
	ref, storefront, generation string
	// The route's files bound when the account became current (zcodeBindingSince).
	files []string
}

func zcodeBinding(cache string, admission consent.Admission, now time.Time) zcodeAccountBinding {
	if IdentityOff() {
		return zcodeAccountBinding{}
	}
	home, _ := os.UserHomeDir()
	state, mode := admission.State(), admission.Mode()
	// ZC-2: the same configured-source veto production applies (applyZCodeLogin, defaultZCodeGrant):
	// a GLM source chosen in ModelPlan's own connections file takes the route from ZCode.
	files := Paths{Cache: cache, ConnectionsFile: profile.ConfigFile(home, "connections.json")}
	configured := home == "" || glmSourceConfigured(files)
	claudeGivesWay := zcodeLoginReady(home, state, mode) && zaiClaudeKeyGivesWay(files, state, loadZaiRefusedKeys(cache))
	if configured && !claudeGivesWay {
		return zcodeAccountBinding{}
	}
	g, ok := defaultZCodeGrantBeside(home, state, mode, configured, zaiRefusedPastedBesideDefault(Paths{Cache: cache}, state))
	// The provider-file key route is selected unless its file was classified keyless (G3-158, the
	// same rule as applyZCodeLogin); then the sign-in is. A selected key route never falls back.
	if ok && !(ZCodeLoginPresent(home) && (zcodeProviderCachedKeyless(cache, ZCodeProviderConfig(home)) || zcodeLoginReady(home, state, mode) && loadZaiRefusedKeys(cache).providerFile(ZCodeProviderConfig(home)))) {
		if !g.StillValid() {
			return zcodeAccountBinding{}
		}
		s := loadZaiConfigState(cache)
		generation := readerGenerationID(g.Generation)
		if s.Good == nil || s.LoginGeneration != generation || s.GoodGeneration != generation ||
			!g.CaptureAllowed(s.Good.Admission) || now.Sub(s.Good.ObservedAt) > zcodeKeep ||
			(s.Availability != "ok" && !zaiTransientFailure(s.ErrorCode)) || !zcodeReadingCurrent(s.Good, now) {
			return zcodeAccountBinding{}
		}
		return zcodeAccountBinding{
			ref: s.Good.SubscriptionRef, storefront: s.Good.Region, generation: generation,
			files: []string{ZCodeProviderConfig(home)},
		}
	}
	return zcodeSignInBinding(cache, home, admission, claudeGivesWay, now)
}

// zcodeReadingCurrent (ZC-4): a reading binds only while it still says something now: at least one
// of its windows has not reset yet. A reading without windows (a Start Plan balance) is current
// within zcodeKeep, as the row shows it.
func zcodeReadingCurrent(e *nativeCacheEntry, now time.Time) bool {
	if len(e.Windows) == 0 {
		return true
	}
	for _, w := range e.Windows {
		if w.ResetsAt == nil || now.Before(*w.ResetsAt) {
			return true
		}
	}
	return false
}

// zcodeSignInBinding (D632; review PRIV-2, ACT-1): the sign-in's reference while production
// would select the sign-in route (applyZCodeLogin), its scope and Keychain choice are allowed, the
// sign-in files are present, and the account they name now (the projection's stamp for exactly the
// current file metadata; nothing is opened here) is the account the good reading was filed under.
func zcodeSignInBinding(cache, home string, admission consent.Admission, claudeGivesWay bool, now time.Time) zcodeAccountBinding {
	scope := consent.ScopeZaiAccountUsageSavedLogin
	state, mode := admission.State(), admission.Mode()
	if mode != consent.Automatic || nativeOff() || !state.AllowsScope(scope, mode) || admission.CleanupPending(scope) ||
		state.ScopeKeychainStatus(scope, mode) != "allowed" || !ZCodeLoginPresent(home) {
		return zcodeAccountBinding{}
	}
	keyAllowed := state.AllowsScope(consent.ScopeZaiAccountUsageAPIKey, mode)
	refused := loadZaiRefusedKeys(cache) // the same rule as applyZCodeLogin; the sign-in is ready here
	pasted := func() bool { return zaiManualKeyMayBePresent(cache) && !refused.pasted() }
	if r, decided := state.Tools["zai"]; decided && (!r.Allowed || zaiRecordHoldsRoute(r, refused, pasted)) {
		return zcodeAccountBinding{}
	}
	if env := os.Getenv(nativeFor("zai").KeyEnv); keyAllowed && (env != "" && !refused.environment(env) && !claudeGivesWay || pasted()) {
		return zcodeAccountBinding{}
	}
	stamp := zcodeMemoStamp(cache, ZCodeLoginDir(home))
	if stamp == "" || strings.HasPrefix(stamp, zcodeUnresolved) {
		return zcodeAccountBinding{}
	}
	fence := state.Fence()
	generation := readerGenerationID(fence.StoreEpoch + ":" + strconv.FormatUint(state.Revoked[scope], 10) + ":zcode-login:" + stamp)
	s := loadZaiConfigState(cache)
	if s.Good == nil || s.Good.SubscriptionRef == "" || s.GoodGeneration != generation || s.LoginGeneration != generation ||
		!state.CaptureAllowed(s.Good.Admission, scope) || now.Sub(s.Good.ObservedAt) > zcodeKeep ||
		(s.Availability != "ok" && !zaiTransientFailure(s.ErrorCode)) || !zcodeReadingCurrent(s.Good, now) ||
		subscriptionBasisOf(cache, s.Good.SubscriptionRef) != zcodeLoginBasis {
		return zcodeAccountBinding{}
	}
	binding := zcodeAccountBinding{ref: s.Good.SubscriptionRef, storefront: s.Good.Region, generation: generation}
	dir := ZCodeLoginDir(home)
	for _, name := range zcodeStampFiles {
		binding.files = append(binding.files, filepath.Join(dir, name))
	}
	return binding
}

// subscriptionBasisOf names the identity basis a reference was made under, "" when it is not known.
func subscriptionBasisOf(cache, ref string) string {
	b, status := readBounded(subscriptionsPath(cache), 256<<10)
	var m subscriptionMap
	if ref == "" || status != "" || json.Unmarshal(b, &m) != nil || m.SchemaVersion != 1 {
		return ""
	}
	for _, item := range m.Refs {
		if item.Ref == ref {
			return item.Basis
		}
	}
	return ""
}

func ClaudeSubscription(cache string) string {
	if IdentityOff() {
		return ""
	}
	return claudeSnapshotRef(cache)
}

// ---- Claude Code: the account metadata Claude Code keeps beside its settings. Only
// oauthAccount.accountUuid and organizationUuid are read, never the e-mail, names or any token
// (tokens are not in this file); the owner agreed to this on 2026-10-22.

// ClaudeConfigFile: $CLAUDE_CONFIG_DIR/.claude.json, else ~/.claude.json.
func ClaudeConfigFile(home string) string {
	if d := os.Getenv("CLAUDE_CONFIG_DIR"); d != "" && filepath.IsAbs(d) {
		return filepath.Join(d, ".claude.json")
	}
	return filepath.Join(home, ".claude.json")
}

const maxClaudeConfig = 64 << 20

// claudeAccount reads the account and organization ids from the file, decoding nothing else
// into memory.
func claudeAccount(file string) (string, error) {
	fi, err := os.Lstat(file)
	if err != nil {
		return "", err
	}
	if !fi.Mode().IsRegular() || fi.Size() > maxClaudeConfig {
		return "", errors.New("not a regular file of a usable size")
	}
	f, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer f.Close()
	d := json.NewDecoder(io.LimitReader(f, maxClaudeConfig))
	if t, err := d.Token(); err != nil || t != json.Delim('{') {
		return "", errors.New("not a JSON object")
	}
	for d.More() {
		t, err := d.Token()
		if err != nil {
			return "", err
		}
		if k, _ := t.(string); k == "oauthAccount" {
			var a struct {
				Account string `json:"accountUuid"`
				Org     string `json:"organizationUuid"`
			}
			if err := d.Decode(&a); err != nil || a.Account == "" {
				return "", errors.New("no account")
			}
			return a.Account + "/" + a.Org, nil
		}
		var skip json.RawMessage
		if err := d.Decode(&skip); err != nil {
			return "", err
		}
	}
	return "", errors.New("no account")
}

// lookupSubscription checks a cached binding without creating or updating it.
func lookupSubscription(cache, basis, identity string) string {
	return lookupSubscriptionItem(cache, basis, strings.TrimSpace(identity)).Ref
}

func lookupSubscriptionItem(cache, basis, identity string) subscriptionItem {
	if cache == "" || identity == "" {
		return subscriptionItem{}
	}
	m, ok := readSubscriptionMap(cache)
	if !ok {
		return subscriptionItem{}
	}
	key := m.installationKey()
	if key == nil {
		return subscriptionItem{}
	}
	return m.Refs[subscriptionID(key, basis, identity)]
}

// lookupReaderHash uses the existing installation key without creating a key,
// reference, lock or directory. Profile matching in read-only commands must not
// call readerHash, which initializes the identity store during collection.
func lookupReaderHash(cache, domain, value string) string {
	if cache == "" || value == "" {
		return ""
	}
	b, status := readBounded(subscriptionsPath(cache), 256<<10)
	var m subscriptionMap
	if status != "" || json.Unmarshal(b, &m) != nil || m.SchemaVersion != 1 {
		return ""
	}
	key, err := hex.DecodeString(m.Key)
	if err != nil || len(key) != 32 {
		return ""
	}
	h := hmac.New(sha256.New, key)
	_, _ = h.Write([]byte("reader:" + domain + "\x00" + value))
	return hex.EncodeToString(h.Sum(nil))
}

// readerProfileLocator returns only a reference already bound to this exact
// profile in the existing identity store. Profile hashes never leave the cache.
func readerProfileLocator(cache, provider, profileKey string) string {
	if IdentityOff() || profileKey == "" {
		return ""
	}
	basis := readerProfileBasis(provider)
	b, status := readBounded(subscriptionsPath(cache), 256<<10)
	var m subscriptionMap
	if status != "" || json.Unmarshal(b, &m) != nil || m.SchemaVersion != 1 {
		return ""
	}
	key, err := hex.DecodeString(m.Key)
	if err != nil || len(key) != 32 {
		return ""
	}
	h := hmac.New(sha256.New, key)
	_, _ = h.Write([]byte(basis + "\x00" + profileKey))
	item, ok := m.Refs[hex.EncodeToString(h.Sum(nil))]
	if !ok || item.Basis != basis {
		return ""
	}
	ref := item.Ref
	// Syntax is supplementary to the exact identity-store membership above;
	// a profile hash is never a reference.
	raw, err := hex.DecodeString(ref)
	if err != nil || len(raw) != 8 || hex.EncodeToString(raw) != ref {
		return ""
	}
	return ref
}

// existingReaderSubscription verifies provenance in the local reference table;
// accepting an arbitrary hex string from a reading is not a privacy boundary.
func existingReaderSubscription(cache, provider string, binding *Binding) string {
	if IdentityOff() || binding == nil || binding.Status != "verified" {
		return ""
	}
	// Gemini's verified Binding and identity store intentionally use different
	// existing vocabularies. Validate both independently; changing either one
	// would alter legacy quota output or lose the already allocated reference.
	bases := map[string]struct{ binding, stored string }{
		"claude": {"claude-oauth", "claude-oauth"},
		"cursor": {"cursor-auth", "cursor-auth"},
		"gemini": {"gemini-cli-local-account-project", "gemini-cli-account-project"},
		"grok":   {"grok-auth-principal", "grok-auth-principal"},
		"kimi":   {"kimi-code-login:china", "kimi-code-login:china"},
	}[provider]
	if bases.binding == "" || binding.Basis != bases.binding {
		return ""
	}
	b, status := readBounded(subscriptionsPath(cache), 256<<10)
	var m subscriptionMap
	if status != "" || json.Unmarshal(b, &m) != nil || m.SchemaVersion != 1 {
		return ""
	}
	key, err := hex.DecodeString(m.Key)
	if err != nil || len(key) != 32 {
		return ""
	}
	raw, err := hex.DecodeString(binding.Ref)
	if err != nil || len(raw) != 8 || hex.EncodeToString(raw) != binding.Ref {
		return ""
	}
	for _, item := range m.Refs {
		if item.Ref == binding.Ref && item.Basis == bases.stored {
			return binding.Ref
		}
	}
	return ""
}
