// SPDX-License-Identifier: MIT
package consent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Grant is the engine mutation boundary. Only Allow is subject to detection,
// reader availability and policy gates. Deny and Forget accept retired scopes.
type Grant struct {
	RequestID          string            `json:"requestId"`
	ExpectStoreEpoch   string            `json:"expectStoreEpoch"`
	ExpectGeneration   uint64            `json:"expectGeneration"`
	ConsentTextVersion int               `json:"consentTextVersion"`
	Allow              []string          `json:"allow"`
	Deny               []string          `json:"deny"`
	Forget             []string          `json:"forget,omitempty"`
	Keychain           map[string]string `json:"keychain,omitempty"`
	// StopHistory withdraws access while preserving the capture epoch and saved usage.
	StopHistory []string `json:"stopHistory,omitempty"`
	// Partial saves the choices that can be admitted and names the tools that cannot in the
	// receipt. Without it one such tool refuses the whole grant (#2984).
	Partial bool `json:"partial,omitempty"`
}

// RefusedTool is one tool whose Allow was not recorded: none of its allowed scopes nor their
// Keychain choices changed. Its Deny and Forget in the same grant still apply.
type RefusedTool struct {
	Tool   string `json:"tool"`
	Reason string `json:"reason"`
}

// toolRefusals are the admission errors about one tool alone. Any other error is about the
// whole request or the store, and a partial grant fails on it too.
var toolRefusals = map[string]bool{"unknown_tool": true, "unknown_scope": true, "reader_unavailable": true, "policy_pending": true, "keychain_not_supported": true}

type GrantReceipt struct {
	Replayed            bool     `json:"-"`
	RequestID           string   `json:"requestId"`
	StoreEpoch          string   `json:"storeEpoch"`
	Committed           bool     `json:"committed"`
	CommittedGeneration *uint64  `json:"committedGeneration"`
	CleanupPending      []string `json:"cleanupPending,omitempty"`
	Code                string   `json:"code"`
	CleanupError        string   `json:"cleanupError,omitempty"`
	// Refused names the tools a partial grant left as they were, sorted by tool.
	Refused []RefusedTool `json:"refused,omitempty"`
}

// GrantHooks belongs to the engine. Admit must return route metadata for an
// allowed scope; Cleanup may erase only ModelPlan-owned values. Deny erases
// readings; Forget also erases derived history and identity. Neither erases
// request budgets. A nil cleanup keeps the durable obligation pending.
type GrantHooks struct {
	Admit   func(ScopeDefinition) (Record, error)
	Cleanup func(scope string, forget bool) error
	// HistoryOnly reports a tool detected for its local history alone (#2893); its other
	// scopes were not offered.
	HistoryOnly func(tool string) bool
}

// EnsureStore establishes an epoch before a client takes its first floor. The
// cache-only Load path remains read-only on a fresh home.
func EnsureStore(file string) (State, error) {
	if err := writable(); err != nil {
		return Empty(), err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return Empty(), err
	}
	unlock, err := lockConsent(file)
	if err != nil {
		return Empty(), err
	}
	defer unlock()
	s, err := loadLocked(file)
	if err != nil {
		return Empty(), err
	}
	if s.StoreEpoch == "" {
		s.StoreEpoch = newEpoch()
		err = save(file, s)
	}
	return s, err
}

func ApplyGrant(file string, grant Grant, hooks GrantHooks) (GrantReceipt, error) {
	var result GrantReceipt
	if grant.RequestID == "" || len(grant.RequestID) > 128 || !validEpoch(grant.ExpectStoreEpoch) {
		return result, errors.New("invalid_request")
	}
	seen := map[string]bool{}
	for _, ids := range [][]string{grant.Allow, grant.Deny, grant.Forget, grant.StopHistory} {
		for _, id := range ids {
			if !ValidScope(id) || strings.HasSuffix(id, ".local_history"+QuotaOnlySuffix) || seen[id] {
				return result, errors.New("invalid_request")
			}
			seen[id] = true
		}
	}
	for _, id := range grant.StopHistory {
		if !strings.HasSuffix(id, ".local_history") {
			return result, errors.New("invalid_request")
		}
	}
	for id, choice := range grant.Keychain {
		if !seen[id] || (choice != "allow" && choice != "deny") {
			return result, errors.New("invalid_request")
		}
	}
	raw, _ := json.Marshal(grant)
	hash := sha256.Sum256(raw)
	requestHash := hex.EncodeToString(hash[:])
	key := ReceiptKey(grant.ExpectStoreEpoch, grant.RequestID)
	revoke := append(append([]string{}, grant.Deny...), grant.Forget...)
	cleanup := slices.Clone(revoke)
	for _, id := range grant.StopHistory {
		cleanup = append(cleanup, quotaCleanupID(id))
	}
	var runtimeInFlight bool
	err := Transaction(file, func(s *State) error {
		// Check the epoch before tuple-keyed receipt lookup, even at the same numeric generation.
		if grant.ExpectStoreEpoch != s.StoreEpoch {
			return errors.New("consent_stale")
		}
		if receipt, ok := s.Requests[key]; ok {
			if receipt.RequestHash != requestHash {
				return errors.New("request_mismatch")
			}
			if json.Unmarshal(receipt.Result, &result) != nil {
				return errors.New("consent_unavailable")
			}
			result.Replayed = true
			return ErrUnchanged
		}
		if s.Generation != grant.ExpectGeneration {
			return errors.New("stale_generation")
		}
		if len(grant.Allow) > 0 && grant.ConsentTextVersion != TextVersion {
			return errors.New("stale_consent_text")
		}
		// D232 (sampling 11-21 S1): an extension scope has its own opt-in. A grant that allows
		// it together with any other scope is a bulk choice (first-run Done, a tool switched
		// on, Select all) and is refused whole; only an allow of the extension by itself
		// grants it. Denying it with the rest of its tool stays one request.
		for _, id := range grant.Allow {
			if d, known := Definition(id); known && d.Requires != "" && len(grant.Allow) > 1 {
				return errors.New("invalid_request")
			}
		}
		admitted := map[string]Record{}
		refused := map[string]string{}
		// refuse sets one tool aside in a partial grant; otherwise its error ends the grant.
		refuse := func(id string, err error) error {
			if !grant.Partial || !toolRefusals[err.Error()] {
				return err
			}
			if tool := scopeTool(id); refused[tool] == "" {
				refused[tool] = err.Error()
			}
			return nil
		}
		for _, id := range grant.Allow {
			d, known := Definition(id)
			if !known {
				if err := refuse(id, errors.New("unknown_scope")); err != nil {
					return err
				}
				continue
			}
			if s.Effective(os.Getenv("MODELPLAN_READERS")) == Off {
				return errors.New("readers_off")
			}
			if hooks.Admit == nil {
				return errors.New("reader_unavailable")
			}
			r, err := hooks.Admit(d)
			if err != nil {
				if err = refuse(id, err); err != nil {
					return err
				}
				continue
			}
			admitted[id] = r
		}
		for id, choice := range grant.Keychain {
			d, known := Definition(id)
			if !known || !d.Keychain {
				err := errors.New("keychain_not_supported")
				if slices.Contains(grant.Allow, id) {
					err = refuse(id, err)
				}
				if err != nil {
					return err
				}
				continue
			}
			if choice == "allow" {
				if _, ok := admitted[id]; !ok && (refused[d.Tool] == "" || !slices.Contains(grant.Allow, id)) {
					return errors.New("invalid_request")
				}
			}
		}
		// A refused tool is refused whole: a record for one of its scopes would admit its
		// undecided default readers (#924), which the user was told is not saved.
		for _, id := range grant.Allow {
			if tool := scopeTool(id); refused[tool] != "" {
				delete(admitted, id)
				delete(seen, id)
			}
		}
		for tool, reason := range refused {
			result.Refused = append(result.Refused, RefusedTool{Tool: tool, Reason: reason})
		}
		sort.Slice(result.Refused, func(i, j int) bool { return result.Refused[i].Tool < result.Refused[j].Tool })
		if len(refused) > 0 && len(seen) == 0 {
			// Nothing is left to save: no write, no new generation, no receipt to replay.
			result.RequestID, result.StoreEpoch, result.Code = grant.RequestID, s.StoreEpoch, "rejected"
			return ErrUnchanged
		}
		// The tool record a local-log grant writes would admit an undecided runtime reader
		// (#924). Where it was not offered and not yet admitted, record it as off.
		closed := []string{}
		for id := range admitted {
			d, _ := Definition(id)
			// A dropped helper selection (#2539) keeps that runtime and account readers closed too.
			dropped := s.Tools[d.Tool].Backend == BackendDropped
			if !s.RequireConsent && !s.Tools[d.Tool].Allowed && (dropped || hooks.HistoryOnly != nil && hooks.HistoryOnly(d.Tool)) {
				closed = append(closed, AutoLaterClosedScopes(*s, []string{id})...)
			}
		}
		for _, id := range closed {
			if !seen[id] {
				s.Scopes[id] = Record{ConsentTextVersion: TextVersion, At: time.Now().UTC()}
			}
		}
		for id, r := range admitted {
			d, _ := Definition(id)
			old := s.Scopes[id]
			r.Allowed, r.ConsentTextVersion, r.At = true, TextVersion, time.Now().UTC()
			r.DeniedSources = cloneRecord(old).DeniedSources
			delete(r.DeniedSources, d.Class)
			if d.Keychain {
				r.Keychain = old.Keychain
				choice := grant.Keychain[id]
				// A legacy native grant can be allowed without an explicit
				// Keychain field. Preserve that existing permission and make
				// its scope readback explicit; never infer a new grant.
				if choice == "" && old.Keychain == "" && s.AllowsScope(id, Automatic) &&
					!old.DeniedSources["keychain"] && !old.DeniedSources[keychainUnset] &&
					s.KeychainStatus(d.Tool, Automatic) == "allowed" && KeychainSupported(d.Tool, r.Backend, r.ReaderID) {
					choice = "allow"
				}
				SetKeychain(&r, choice)
			}
			s.Scopes[id] = r
			// Tools retains route descriptors for legacy collectors, never scope authority.
			tool := s.Tools[d.Tool]
			tool.ReaderID, tool.Backend, tool.Region, tool.KeyEnv = r.ReaderID, r.Backend, r.Region, r.KeyEnv
			// First run can grant login, history and key together. A present key
			// wins regardless of the order in which the admitted map is visited.
			if d.Tool == toolid.Kimi && admitted[ScopeKimiAccountUsageAPIKey].KeyEnv != "" {
				tool.KeyEnv = admitted[ScopeKimiAccountUsageAPIKey].KeyEnv
			}
			tool.Allowed, tool.ConsentTextVersion = true, TextVersion
			// Only Claude's tool record carries the legacy Keychain fields; ZCode's choice (D380)
			// lives on its scope record alone, so the shared GLM tool record is left as it was.
			if d.Keychain && d.Tool == "claude" {
				tool.Keychain, tool.DeniedSources = r.Keychain, r.DeniedSources
			}
			s.Tools[d.Tool] = tool
		}
		// A stop keeps what was read. Note which history had been read, before the
		// revocations below change what is admitted.
		kept := map[string]uint64{}
		for _, id := range grant.StopHistory {
			if s.Scopes[id].Allowed || s.HistoryStopped(id) || s.AllowsScope(id, Automatic) {
				kept[id] = s.Generation + 1
			}
		}
		for _, id := range revoke {
			s.RevokeScope(id)
		}
		for _, id := range append(slices.Clone(revoke), grant.StopHistory...) {
			r := s.Scopes[id]
			r.Allowed, r.ConsentTextVersion, r.At, r.HistoryKeptAt = false, TextVersion, time.Now().UTC(), kept[id]
			if grant.Keychain[id] == "deny" {
				SetKeychain(&r, "deny")
			}
			s.Scopes[id] = r
		}
		touched := map[string]bool{}
		for id := range seen {
			tool, _, _ := strings.Cut(id, ".")
			touched[tool] = true
		}
		for tool := range touched {
			syncScopeTool(s, tool)
		}
		// A grant that changes only extension scopes keeps the reading key (S2): revoking the
		// Gemini token-refresh extension must not discard the saved-login reading it extends.
		s.extensionOnly = len(seen) > 0 && len(grant.Keychain) == 0
		for id := range seen {
			if d, known := Definition(id); !known || d.Requires == "" {
				s.extensionOnly = false
			}
		}
		generation := s.Generation + 1
		result = GrantReceipt{RequestID: grant.RequestID, StoreEpoch: s.StoreEpoch, Committed: true, CommittedGeneration: &generation, Code: "ok", Refused: result.Refused}
		if len(cleanup) > 0 {
			result.Code = "cleanup_pending"
			result.CleanupError = "cleanup_incomplete"
			result.CleanupPending = pendingScopes(cleanup)
		}
		encoded, _ := json.Marshal(result)
		if s.Requests == nil {
			s.Requests = map[string]Receipt{}
		}
		forgetScopes := map[string]bool{}
		for _, id := range grant.Forget {
			forgetScopes[id] = true
		}
		s.Requests[key] = Receipt{RequestHash: requestHash, Result: encoded, PendingForget: cleanup, ForgetScopes: forgetScopes}
		pruneReceipts(s, key)
		// Sample the reader lock before publishing the denial. A runtime can
		// stop and release it as soon as the new fence is visible, while the
		// cleanup hook is still waiting. Leave that denial for RetryCleanup.
		if slices.ContainsFunc(grant.Deny, runtimeScope) {
			unlock, err := lockFileSharedOS(file + ".readers.lock")
			if err == nil {
				unlock()
			}
			runtimeInFlight = errors.Is(err, ErrBusy)
		}
		return nil
	}, func(s *State) error {
		if len(cleanup) == 0 {
			return ErrUnchanged
		}
		pending := []string{}
		for _, id := range cleanup {
			forget := false
			for _, f := range grant.Forget {
				forget = forget || f == id
			}
			deferred := runtimeInFlight && !forget && runtimeScope(id)
			if deferred || hooks.Cleanup == nil || hooks.Cleanup(id, forget) != nil {
				pending = append(pending, id)
			}
		}
		result.CleanupPending = pendingScopes(pending)
		result.Code = "ok"
		result.CleanupError = ""
		if len(pending) > 0 {
			result.CleanupError = "cleanup_incomplete"
			result.Code = "cleanup_pending"
		}
		encoded, _ := json.Marshal(result)
		receipt := s.Requests[key]
		receipt.Result, receipt.PendingForget = encoded, pending
		s.Requests[key] = receipt
		return nil
	})
	if err != nil {
		var committed *FinalizationError
		if errors.As(err, &committed) {
			if receipt, ok := committed.Receipt(key); ok && json.Unmarshal(receipt.Result, &result) == nil {
				return result, nil
			}
		}
		return GrantReceipt{}, err
	}
	return result, nil
}

// ScopeFacts includes persisted retired scopes so tightening remains reachable.
type ScopeFact struct {
	Disabled       *string `json:"disabledReason,omitempty"`
	Scope          string  `json:"scope"`
	Tool           string  `json:"tool"`
	Route          string  `json:"route"`
	Detected       bool    `json:"detected"`
	Retired        bool    `json:"retired"`
	State          string  `json:"state"`
	DefaultCheck   bool    `json:"defaultCheck"`
	Keychain       *string `json:"keychain"`
	CleanupPending bool    `json:"cleanupPending"`
	HistoryStopped bool    `json:"historyStopped,omitempty"`
}

// HistoryStopped reports a stop that preserved the capture epoch.
// Only the usage stores can establish whether that epoch contains records.
func (s State) HistoryStopped(id string) bool {
	r, ok := s.Scopes[id]
	return ok && !r.Allowed && r.HistoryKeptAt > s.Revoked[id]
}

func (a Admission) ScopeFacts(detected map[string]bool) []ScopeFact {
	ids := map[string]bool{}
	for _, d := range Definitions() {
		if detected[d.Tool] {
			ids[d.ID] = true
		} else if _, persisted := a.state.Tools[d.Tool]; persisted {
			ids[d.ID] = true
		}
	}
	for id := range a.state.Scopes {
		ids[id] = true
	}
	ordered := []string{}
	for id := range ids {
		ordered = append(ordered, id)
	}
	sort.Strings(ordered)
	out := []ScopeFact{}
	for _, id := range ordered {
		d, known := Definition(id)
		if !known {
			d.Tool, _, _ = strings.Cut(id, ".")
		}
		// A scope-id key narrows its tool's detection (D230: OpenCode installed, no OpenCode Go key).
		det := detected[d.Tool]
		if own, ok := detected[id]; ok {
			det = det && own
		}
		fact := ScopeFact{Scope: id, Tool: d.Tool, Route: d.Route, Detected: det, Retired: !known, State: "unset", DefaultCheck: d.DefaultCheck, CleanupPending: a.CleanupPending(id) || a.state.disconnectCleanupPending(d.Tool)}
		if d.Keychain {
			v := "unset"
			fact.Keychain = &v
		}
		fact.HistoryStopped = a.state.HistoryStopped(id)
		if r, ok := a.state.Scopes[id]; ok {
			fact.State = "denied"
			if r.Allowed {
				fact.State = "allowed"
			}
			if d.Keychain {
				v := r.Keychain
				if v == "" {
					v = "unset"
				}
				fact.Keychain = &v
			}
		}
		out = append(out, fact)
	}
	return out
}

func runtimeScope(id string) bool {
	d, ok := Definition(id)
	return ok && d.Class == Runtime
}

func scopeTool(id string) string {
	tool, _, _ := strings.Cut(id, ".")
	return tool
}

// ReceiptKey is the persistent idempotency identity, including the reset epoch.
func ReceiptKey(epoch, requestID string) string { return epoch + "/" + requestID }

func syncScopeTool(s *State, tool string) {
	record := s.Tools[tool]
	if record.Backend == BackendDropped {
		record.Backend = "" // the user decided again: a refusal now reads as one
	}
	// The independent Z.ai key can still be admitted by default after the saved
	// login is denied or forgotten. Preserve the legacy route descriptor in that case.
	record.Allowed = tool == "zai" && s.AllowsScope(ScopeZaiAccountUsageAPIKey, Automatic)
	record.ConsentTextVersion = TextVersion
	// Prefer an explicitly configured key when both key and saved-login scopes
	// are granted. Local scope metadata never changes an account reader's route.
	for _, class := range []string{Local, Runtime, Credential, ExplicitKey} {
		for _, d := range Definitions() {
			r, ok := s.Scopes[d.ID]
			if ok && d.Tool == tool && d.Class == class && d.Requires == "" && r.Allowed {
				record = r
				record.Allowed = true
			}
		}
	}
	if r, ok := s.Scopes[ScopeClaudeAccountUsageSavedLogin]; tool == "claude" && ok {
		record.Keychain = r.Keychain
		record.DeniedSources = cloneRecord(r).DeniedSources
	}
	// Preserve the original cookie-cache obligation across scoped re-grants.
	if s.disconnectCleanupPending(tool) {
		record.BrowserCookieCache = s.Tools[tool].BrowserCookieCache
	}
	s.Tools[tool] = record
}

// receiptWindow bounds the grant receipts a store keeps (review 11-24 #2). Every committed request
// used to keep its receipt for ever, so a long-lived profile could fill the 256 KiB store and then
// refuse the next Deny or Forget, leaving the old grant authoritative.
const receiptWindow = 64

// owedReceiptID names the receipt that carries erasure still owed by receipts that left the
// window (macrevb-1218-1). It is longer than any request ID ApplyGrant accepts, so no request can
// replay or overwrite it. Older CLIs read it as an ordinary pending receipt and retry it.
var owedReceiptID = strings.Repeat("~", 129) + "owed-erasure"

var owedReceiptHash = strings.Repeat("0", 64)

// pruneReceipts keeps the receipt being written and the newest receipts up to receiptWindow,
// whether or not they still owe cleanup. A dropped receipt's owed erasure moves into one owed
// receipt, merged per scope (a Forget stays a Forget), so obligations are bounded by the scopes
// that exist rather than by how many revocations failed to erase. A dropped receipt's request
// expected a generation older than the store's, so replaying its ID is refused as
// stale_generation and can never apply a second time.
func pruneReceipts(s *State, keep string) {
	type entry struct {
		key        string
		generation uint64
	}
	owedKey := ReceiptKey(s.StoreEpoch, owedReceiptID)
	disconnectKey := ReceiptKey(s.StoreEpoch, disconnectReceiptID)
	var all []entry
	for key, receipt := range s.Requests {
		if key == keep || key == owedKey || key == disconnectKey {
			continue
		}
		var result GrantReceipt
		var generation uint64
		if json.Unmarshal(receipt.Result, &result) == nil && result.CommittedGeneration != nil {
			generation = *result.CommittedGeneration
		}
		all = append(all, entry{key, generation})
	}
	if len(all) < receiptWindow {
		return
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].generation != all[j].generation {
			return all[i].generation > all[j].generation
		}
		return all[i].key < all[j].key
	})
	owed := s.Requests[owedKey]
	for _, old := range all[receiptWindow-1:] {
		receipt := s.Requests[old.key]
		delete(s.Requests, old.key)
		for _, scope := range receipt.PendingForget {
			owed = owe(owed, scope, receipt.ForgetScopes[scope])
		}
	}
	if len(owed.PendingForget) > 0 {
		owed.RequestHash, owed.Result = owedReceiptHash, json.RawMessage(`{}`)
		s.Requests[owedKey] = owed
	}
}

func owe(r Receipt, scope string, forget bool) Receipt {
	found := false
	for _, have := range r.PendingForget {
		found = found || have == scope
	}
	if !found {
		r.PendingForget = append(r.PendingForget, scope)
		sort.Strings(r.PendingForget)
	}
	if forget {
		if r.ForgetScopes == nil {
			r.ForgetScopes = map[string]bool{}
		}
		r.ForgetScopes[scope] = true
	}
	return r
}
