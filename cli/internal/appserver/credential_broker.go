// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// CredentialBroker binds the app operation to the existing production reader.
// Bind Request to Server.ReadCredential before Serve; PathsFor is the original
// production constructor, never the wrapped Paths method. It stores no tokens.
type CredentialBroker struct {
	Request  func(context.Context, CredentialNeed) (wire.CredentialResult, error)
	PathsFor func(consent.Admission) quota.Paths
	Changed  func()
	// UserRead runs the read that follows an explicit grant as the user's own
	// (RefreshScheduler.UserRead), so its result counts and shows like any other.
	UserRead          func(context.Context, quota.Paths, string, Stamp, func(context.Context, time.Time) error) error
	Offline, ReadOnly bool
}

// Paths supplies a noninteractive callback; the managed reader invokes it only
// after reserving the shared budget. It never issues a second remote reading.
func (b *CredentialBroker) Paths(a consent.Admission) quota.Paths {
	p := b.PathsFor(a)
	p.ManualKeychain = b.ManualKey
	if p.ReaderAccess == nil {
		return p
	}
	grants := map[string]quota.ReaderGrant{}
	for provider, g := range p.ReaderAccess.Grants {
		if provider == "claude" {
			g.Credential = func(ctx context.Context) ([]byte, string) {
				if b.Request == nil || b.Offline || b.ReadOnly || !credentialAdmission(a) {
					return nil, "app_required"
				}
				result, err := b.Request(ctx, CredentialNeed{Provider: "claude", Scope: consent.ScopeClaudeAccountUsageSavedLogin})
				if err != nil {
					if ctx.Err() != nil {
						return nil, "timeout"
					}
					return nil, "unavailable"
				}
				defer func() { result.AccessToken = nil }()
				if !validCredential(result) || !credentialCurrent(a) {
					return nil, "unavailable"
				}
				token := ""
				if result.AccessToken != nil {
					token = *result.AccessToken
				}
				paths, release := quota.WithClaudeCredential(p, string(result.Outcome), token, result.ExpiresAt)
				defer release()
				grant, ok := paths.ReaderAccessGrant("claude")
				if !ok || grant.Credential == nil {
					return nil, "unavailable"
				}
				return grant.Credential(ctx)
			}
		}
		grants[provider] = g
	}
	p.ReaderAccess = &quota.ReaderAccess{Grants: grants}
	// D380: ZCode's Keychain-bound sign-in gets the same background operation. The app answers
	// it without UI (a prior "Always Allow" lets it read); nothing is held after the read.
	return quota.WithZCodeKeychain(p, func(ctx context.Context) ([]byte, string) {
		if b.Request == nil || b.Offline || b.ReadOnly || !zcodeCredentialAdmission(a) {
			return nil, "app_required"
		}
		result, err := b.Request(ctx, CredentialNeed{Provider: "zai", Scope: consent.ScopeZaiAccountUsageSavedLogin})
		quota.Diag("background zcode credential outcome=%s err=%v", result.Outcome, err)
		defer func() { result.AccessToken = nil }()
		if err != nil {
			if ctx.Err() != nil {
				return nil, "timeout"
			}
			return nil, "unavailable"
		}
		if !validCredential(result) || !zcodeCredentialCurrent(a) {
			return nil, "unavailable"
		}
		return zcodeCredentialValue(result)
	})
}

// ManualKey asks the app for a pasted key it keeps in the Keychain (P2-54), for one read. The
// server admits it only under the key's own allowed scope; the reader checks that scope again
// before the request and at the dispatch. The status is a credential outcome word.
func (b *CredentialBroker) ManualKey(ctx context.Context, provider string) (string, string) {
	if b.Request == nil || b.Offline || b.ReadOnly {
		return "", "app_required"
	}
	result, err := b.Request(ctx, CredentialNeed{Provider: provider, Scope: manualKeyScopes[provider]})
	defer func() { result.AccessToken = nil }()
	if err != nil || !validCredential(result) {
		return "", "unavailable"
	}
	if result.AccessToken == nil {
		return "", string(result.Outcome)
	}
	return *result.AccessToken, string(result.Outcome)
}

// zcodeCredentialValue turns one app result into the Keychain value or a closed status.
func zcodeCredentialValue(result wire.CredentialResult) ([]byte, string) {
	if result.Outcome == wire.OutcomeOK && result.AccessToken != nil {
		return []byte(*result.AccessToken), ""
	}
	return nil, string(result.Outcome)
}
func zcodeCredentialAdmission(a consent.Admission) bool {
	return a.ScopeKeychainStatus(consent.ScopeZaiAccountUsageSavedLogin) == "allowed"
}
func zcodeCredentialCurrent(a consent.Admission) bool {
	current := consent.Capture()
	return current.Fence() == a.Fence() && zcodeCredentialAdmission(current)
}

// AcceptCredential consumes the explicit grant's operation. The result itself
// is transient; status and measurements use the reader's fenced writers. The
// interactive operation has already happened even when the remote budget is shut.
func (b *CredentialBroker) AcceptCredential(ctx context.Context, stamp Stamp, need CredentialNeed, result wire.CredentialResult) error {
	defer func() {
		result.AccessToken = nil
		if b.Changed != nil {
			b.Changed()
		}
	}()
	if need.Provider == "zai" {
		return b.acceptZCode(ctx, stamp, need, result)
	}
	if !validCredential(result) || need.Provider != "claude" || need.Scope != consent.ScopeClaudeAccountUsageSavedLogin || !need.Interactive || b.PathsFor == nil || b.UserRead == nil {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	a := consent.Capture()
	if credentialStamp(a) != stamp || !credentialAdmission(a) || !credentialCurrent(a) {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	if b.Offline || b.ReadOnly {
		return nil
	}
	token := ""
	if result.AccessToken != nil {
		token = *result.AccessToken
	}
	p, release := quota.WithClaudeCredential(b.PathsFor(a), string(result.Outcome), token, result.ExpiresAt)
	defer release()
	return b.UserRead(ctx, p, need.Scope, stamp, func(ctx context.Context, at time.Time) error {
		return quota.KeychainGrantRead(ctx, p, "claude", at)
	})
}
func credentialStamp(a consent.Admission) Stamp {
	f := a.Fence()
	return Stamp{Epoch: f.StoreEpoch, Generation: f.Generation}
}
func credentialAdmission(a consent.Admission) bool {
	return a.Allows("claude", consent.Credential) && a.KeychainStatus("claude") == "allowed"
}
func credentialCurrent(a consent.Admission) bool {
	current := consent.Capture()
	return current.Fence() == a.Fence() && credentialAdmission(current)
}

// acceptZCode: the foreground read right after the user's Keychain Allow for ZCode (D380). The
// operation's value is used for this one read only; the shared budget still applies.
func (b *CredentialBroker) acceptZCode(ctx context.Context, stamp Stamp, need CredentialNeed, result wire.CredentialResult) (err error) {
	quota.Diag("acceptZCode start outcome=%s offline=%v readOnly=%v interactive=%v", result.Outcome, b.Offline, b.ReadOnly, need.Interactive)
	defer func() { quota.Diag("acceptZCode end err=%v", err) }()
	if !validCredential(result) || need.Scope != consent.ScopeZaiAccountUsageSavedLogin || !need.Interactive || b.PathsFor == nil || b.UserRead == nil {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	a := consent.Capture()
	if credentialStamp(a) != stamp || !zcodeCredentialAdmission(a) {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	if b.Offline || b.ReadOnly {
		return nil
	}
	used := false
	p := quota.WithZCodeKeychain(b.PathsFor(a), func(context.Context) ([]byte, string) {
		if used {
			return nil, "unavailable"
		}
		used = true
		return zcodeCredentialValue(result)
	})
	return b.UserRead(ctx, p, need.Scope, stamp, func(ctx context.Context, at time.Time) error {
		return quota.ExecuteScopeRefresh(ctx, p, need.Scope, at)
	})
}
