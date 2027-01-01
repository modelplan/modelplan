// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// A read of the scheduler learns whose login it is before it asks for that login's usage. When the
// account is hidden in the app (the do-not-read list, ADR 0002), the reader stops there: it sends no
// usage request and keeps only the local reference the app already knows the account by, so that the
// app can still offer to show it again. No plan, window, balance, reset card or model list is kept.

type hiddenAccountsKey struct{}

type hiddenAccounts struct {
	cache  string
	hidden func() map[string]bool
}

// WithHiddenAccounts supplies the current immutable list at each check. Without it, or for the user's own
// refresh of one subscription, every account is read.
func WithHiddenAccounts(ctx context.Context, cache string, hidden func() map[string]bool) context.Context {
	return context.WithValue(ctx, hiddenAccountsKey{}, &hiddenAccounts{cache: cache, hidden: hidden})
}

func hiddenAccountsOf(ctx context.Context) *hiddenAccounts {
	h, _ := ctx.Value(hiddenAccountsKey{}).(*hiddenAccounts)
	return h
}

// HiddenAccount reports whether this read must stop at the account known by the member id.
func HiddenAccount(ctx context.Context, id string) bool { return hiddenAccountsOf(ctx).ref(id) }

// account reports whether the account known by basis and identity is hidden, and its existing
// reference. It never makes a reference: an account without one was never shown, so it is not hidden.
func (h *hiddenAccounts) account(basis, identity string) (string, bool) {
	if h == nil || IdentityOff() {
		return "", false
	}
	ref := lookupSubscription(h.cache, basis, identity)
	return ref, h.ref(ref)
}

func (h *hiddenAccounts) ref(ref string) bool {
	return h != nil && ref != "" && h.hidden()[ref]
}

// unverified reports whether a tool's account without a reference is hidden. Its member id is the
// row and route, which is known without reading anything.
func (h *hiddenAccounts) unverified(tool string) bool {
	source := "native:" + tool
	route := string(RouteForSource(source))
	if tool == toolid.Codex {
		route = "runtime_rpc"
	}
	return h != nil && h.hidden()[tool+"#"+route]
}

// codex is the check of both Codex routes, made before the usage request.
func (h *hiddenAccounts) codex(identity string) bool {
	if identity == "" || IdentityOff() {
		return h.unverified(toolid.Codex)
	}
	_, hidden := h.account("codex-account", identity)
	return hidden
}

// knows reports whether any account that basis ever named is hidden.
func (h *hiddenAccounts) knows(basis string) bool {
	if h == nil {
		return false
	}
	b, status := readBounded(subscriptionsPath(h.cache), 256<<10)
	var m subscriptionMap
	if status != "" || json.Unmarshal(b, &m) != nil {
		return false
	}
	for _, item := range m.Refs {
		if item.Basis == basis && h.ref(item.Ref) {
			return true
		}
	}
	return false
}

// managed is the check of a saved-login reader, made between its sign-in and its usage request.
// storedBasis names the identity in the reference table, bindingBasis in the reading.
func (h *hiddenAccounts) managed(r readerContext, provider, source, storedBasis, bindingBasis, identity string, meta readerMetadata) (readerOutcome, bool) {
	if h == nil {
		return readerOutcome{}, false
	}
	var binding *Binding
	if identity != "" && !IdentityOff() {
		ref, hidden := h.account(storedBasis, identity)
		if !hidden {
			return readerOutcome{}, false
		}
		binding = &Binding{Ref: ref, Status: "verified", Basis: bindingBasis, ObservedAt: r.Now.UTC()}
	} else if !h.unverified(provider) {
		return readerOutcome{}, false
	}
	return hiddenOutcome(r, source, binding, meta), true
}

func hiddenOutcome(r readerContext, source string, binding *Binding, meta readerMetadata) readerOutcome {
	// Unverified: the read after the account is shown again checks the sign-in and its plan anew.
	meta.VerifiedAt, meta.Plan, meta.PlanDetails = time.Time{}, "", nil
	return readerOutcome{Hidden: true, Entry: readerEntry{Status: "ok", Metadata: meta,
		Account: &Account{Source: source, Via: "native", ObservedAt: r.Now.UTC(), Windows: []Window{}, Subscription: binding}}}
}

// hiddenNative is the check of the readers that share native.json. A key names its account by itself;
// Kiro, Copilot and Antigravity name none, so their one member id decides. Nothing is sent, and no
// attempt or budget is used. The Z.ai configuration and sign-in routes check in their own collector.
func hiddenNative(ctx context.Context, p Paths, x Selection, fence consent.Fence) (e nativeCacheEntry, scope string, hidden bool, storeKey *string) {
	h := hiddenAccountsOf(ctx)
	if h == nil {
		return e, "", false, nil
	}
	e = nativeCacheEntry{Status: "ok", Withheld: true}
	if zcodeLoginRoute(p, x.Provider) {
		return e, "", false, nil
	}
	if IdentityOff() {
		return e, "", h.unverified(x.Provider), nil
	}
	key := ""
	manual, pasted, err := p.pastedKey(x.Provider)
	g, granted := p.ReaderAccessGrant(x.Provider)
	switch {
	case err != nil:
		return e, "", false, nil // the read fails closed by itself
	case pasted:
		if !nativePastedKeyAdmitted(p, x.Provider) {
			return e, "", false, nil
		}
		key = manual.Key
	case granted && g.ConfigSource != nil:
		return e, "", false, nil
	case x.Provider == toolid.OpenCodeGo:
		switch openCodeGoSource(p, x.KeyEnv) {
		case openCodeGoFromStore:
			scope = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
			if !openCodeGoStoreLive(fence)() {
				return e, "", false, nil
			}
			key = readOpenCodeGoStoredKey()
			storeKey = &key // the dispatch must use the very key checked here
		case openCodeGoFromEnv:
			scope = consent.ScopeOpenCodeGoAccountUsageAPIKey
			key = nativeDetectedKey(p, x)
		default:
			return e, "", false, nil
		}
	case nativeFor(x.Provider).KeyEnv != "":
		key = nativeDetectedKey(p, x)
	default:
		return e, "", h.unverified(x.Provider), nil
	}
	if key == "" {
		return e, "", false, storeKey // a key in the Keychain is checked once the app has handed it over (hiddenManualKey)
	}
	e.SubscriptionRef, hidden = h.account(nativeKeyBasis(x, scope), key)
	return e, scope, hidden, storeKey
}

// hiddenManualKey is the check of a pasted key that the app keeps in the Keychain. Only the key names
// its account, so the check stands between the app's answer and the usage request.
func hiddenManualKey(ctx context.Context, p Paths, x Selection, held ManualKey, now time.Time) (e nativeCacheEntry, hidden bool) {
	h := hiddenAccountsOf(ctx)
	e = nativeCacheEntry{Status: "ok", Withheld: true, Region: manualKeyRegions[held.Region], ObservedAt: now.UTC()}
	if h == nil {
		return e, false
	}
	if IdentityOff() {
		return e, h.unverified(x.Provider)
	}
	e.SubscriptionRef, hidden = h.account(nativeIdentityBasis(x), held.Key)
	return e, hidden
}
