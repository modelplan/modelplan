// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// credentialQuiet keeps automatic reads off a provider just after an explicit read.
const credentialQuiet = 15 * time.Second

// manualKeyScopes: the consent scope of each pasted key the app can keep in its Keychain item.
// The scope table names the provider.
var manualKeyScopes = func() map[string]string {
	out := map[string]string{}
	for _, id := range []string{consent.ScopeZaiAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageAPIKey} {
		if d, ok := consent.Definition(id); ok {
			out[d.Tool] = id
		}
	}
	return out
}()

type credentialReply struct {
	result wire.CredentialResult
	err    error
}

type credentialOperation struct {
	session string
	reply   chan credentialReply
	stamp   Stamp
	need    CredentialNeed
	expires time.Time
	timer   *time.Timer
}

// A committed explicit action waiting, in the same consent generation, for cleanup or for the
// answer to another provider's prompt.
type deferredCredentialGrant struct {
	need    CredentialNeed
	stamp   Stamp
	expires time.Time
}

func (g deferredCredentialGrant) current(stamp Stamp) bool {
	return g.stamp == stamp && time.Now().Before(g.expires)
}

func validCredential(p wire.CredentialResult) bool {
	if p.OperationID == "" {
		return false
	}
	switch p.Outcome {
	case wire.OutcomeOK:
		return p.AccessToken != nil && len(*p.AccessToken) > 0 && len(*p.AccessToken) <= 64<<10 && (p.ExpiresAt == nil || p.ExpiresAt.After(time.Now()))
	case wire.OutcomeCanceled, wire.OutcomeDenied, wire.OutcomeNotFound, wire.OutcomeInteractionRequired, wire.OutcomeTimeout, wire.OutcomeError, wire.OutcomeLoginExpired, wire.OutcomeTemporarilyUnavailable:
		return p.AccessToken == nil && p.ExpiresAt == nil
	default:
		return false
	}
}

// credentialParams enforces presence as well as decoded values. A non-success
// result cannot carry token/expiry keys, including explicit null, matching the
// wire schema and generated Swift decoder. Never format the raw payload.
func credentialParams(raw json.RawMessage) (wire.CredentialResult, error) {
	p, err := params[wire.CredentialResult](raw)
	if err != nil || !validCredential(p) {
		return wire.CredentialResult{}, ProtocolError{wire.CodeCredentialRejected}
	}
	if p.Outcome != wire.OutcomeOK {
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil {
			return wire.CredentialResult{}, ProtocolError{wire.CodeCredentialRejected}
		}
		_, token := fields["accessToken"]
		_, expiry := fields["expiresAt"]
		if token || expiry {
			return wire.CredentialResult{}, ProtocolError{wire.CodeCredentialRejected}
		}
	}
	return p, nil
}

// RequestCredential starts a background operation only. Interactive operations
// are admitted solely inside the explicit consent/grant Keychain action.
func (s *Server) RequestCredential(need CredentialNeed) (string, error) {
	if need.Interactive {
		return "", ProtocolError{wire.CodeCredentialRejected}
	}
	return s.requestCredential(need, false)
}
func (s *Server) requestCredential(need CredentialNeed, explicit bool) (string, error) {
	return s.openCredential(s.ctx, need, explicit, nil, nil)
}

func (s *Server) requestGrantedCredential(need CredentialNeed, stamp Stamp, deadline time.Time) {
	grant := deferredCredentialGrant{need: need, stamp: stamp, expires: deadline}
	_, _ = s.openCredential(s.ctx, need, true, nil, &grant)
}

// ReadCredential is the waitable background capability used by a budgeted
// reader. Interactive operations originate only in the committed grant flow.
func (s *Server) ReadCredential(ctx context.Context, need CredentialNeed) (wire.CredentialResult, error) {
	if err := ctx.Err(); err != nil {
		return wire.CredentialResult{}, err
	}
	if need.Interactive {
		return wire.CredentialResult{}, ProtocolError{wire.CodeCredentialRejected}
	}
	reply := make(chan credentialReply, 1)
	id, err := s.openCredentialInTurn(ctx, need, reply)
	if err != nil {
		return wire.CredentialResult{}, err
	}
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if op, ok := s.credentials[id]; ok {
			op.timer.Stop()
			delete(s.credentials, id)
		}
	}()
	select {
	case out := <-reply:
		return out.result, out.err
	case <-ctx.Done():
		return wire.CredentialResult{}, ctx.Err()
	case <-s.ctx.Done():
		return wire.CredentialResult{}, context.Canceled
	}
}

// credentialTurnPoll is how often a read that waits its turn looks for the end of the operation before it.
const credentialTurnPoll = 20 * time.Millisecond

type credentialTurnContextKey struct{}

// inCredentialTurn marks the one read behind a user's own test of a saved key: while the provider's one
// credential operation is taken, it waits for its turn instead of failing. Every other read stays "busy".
func inCredentialTurn(ctx context.Context) context.Context {
	return context.WithValue(ctx, credentialTurnContextKey{}, true)
}

// openCredentialInTurn opens a background operation, after the open one when the read may wait. Every attempt
// refreshes the consent and checks the scope again, so a withdrawal during the wait asks the app for nothing.
func (s *Server) openCredentialInTurn(ctx context.Context, need CredentialNeed, reply chan credentialReply) (string, error) {
	if waits, _ := ctx.Value(credentialTurnContextKey{}).(bool); !waits || s.ctx == nil {
		return s.openCredential(ctx, need, false, reply, nil)
	}
	for {
		s.mu.Lock()
		taken := s.credentialActiveLocked(need.Provider) || s.credentialSettling[need.Provider] > 0
		s.mu.Unlock()
		if !taken {
			// Busy again when another read was first: its operation is waited for too.
			if id, err := s.openCredential(ctx, need, false, reply, nil); err == nil || errorCode(err) != wire.CodeBusy {
				return id, err
			}
		}
		select {
		case <-time.After(credentialTurnPoll):
		case <-ctx.Done():
			return "", ctx.Err()
		case <-s.ctx.Done():
			return "", context.Canceled
		}
	}
}

// ownKeyNeed: a pasted key the app keeps itself (P2-54). Its scope needs no Keychain choice, because the
// item is the app's own, and no read of it is ever interactive.
func ownKeyNeed(need CredentialNeed) bool {
	return manualKeyScopes[need.Provider] != "" && manualKeyScopes[need.Provider] == need.Scope
}

func (s *Server) openCredential(parent context.Context, need CredentialNeed, explicit bool, reply chan credentialReply, grant *deferredCredentialGrant) (string, error) {
	own := ownKeyNeed(need)
	if !own && need.Provider != "claude" && need.Provider != "zai" || need.Interactive && (!explicit || own) {
		return "", ProtocolError{wire.CodeCredentialRejected}
	}
	if _, ok := s.backend.(CredentialReceiver); !ok {
		return "", ProtocolError{wire.CodeCredentialRejected}
	}
	if s.ctx == nil {
		return "", ProtocolError{wire.CodeNotInitialized}
	}
	ctx, cancel := context.WithTimeout(parent, s.config.RequestTimeout)
	defer cancel()
	if err := s.refresh(ctx); err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.openCredentialLocked(need, explicit, reply, grant)
}

func (s *Server) openCredentialLocked(need CredentialNeed, explicit bool, reply chan credentialReply, grant *deferredCredentialGrant) (string, error) {
	if !s.initialized || s.stopping || s.ctx.Err() != nil {
		return "", ProtocolError{wire.CodeNotInitialized}
	}
	own := ownKeyNeed(need)
	if capability := map[bool]string{true: CapabilityReaderKeyVault, false: "credentials"}[own]; !s.clientCapabilities[capability] || grant != nil && !grant.current(s.view.Stamp) {
		return "", ProtocolError{wire.CodeCredentialRejected}
	}
	allowed := false
	for _, scope := range s.view.Consent.Scopes {
		if scope.Scope != need.Scope || scope.Tool != need.Provider || scope.State != wire.ConsentAllowed || !own && (scope.Keychain == nil || *scope.Keychain != wire.KeychainAllow) || scope.Disabled != nil {
			continue
		}
		if scope.CleanupPending && grant != nil && need.Interactive {
			s.deferCredentialLocked(*grant)
			return "", nil
		}
		allowed = !scope.CleanupPending
		break
	}
	if !allowed {
		return "", ProtocolError{wire.CodeCredentialRejected}
	}
	// The grant's own operation goes ahead of its hold and of an earlier read, which the reader
	// lock orders; only an operation still waiting for its result stands in the way.
	busy := s.credentialActiveLocked(need.Provider)
	if explicit {
		busy = s.credentialOpenLocked(need.Provider)
	}
	if busy {
		quota.Diag("credential request busy provider=%s explicit=%v", need.Provider, explicit)
		return "", ProtocolError{wire.CodeBusy}
	}
	// The app shows one macOS prompt at a time. A second one waits here, so the time of its
	// operation starts, on both sides, when its prompt can open (#3006).
	if grant != nil && need.Interactive && s.credentialPromptOpenLocked() {
		s.deferCredentialLocked(*grant)
		return "", nil
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", ProtocolError{wire.CodeInternal}
	}
	if grant != nil {
		delete(s.deferredCredentialGrants, need.Provider)
	}
	id := "op-" + hex.EncodeToString(random[:])
	stamp, session := s.view.Stamp, s.session
	op := &credentialOperation{session: session, reply: reply, stamp: stamp, need: need, expires: time.Now().Add(s.config.RequestTimeout)}
	op.timer = time.AfterFunc(s.config.RequestTimeout, func() {
		s.mu.Lock()
		delete(s.credentials, id)
		s.mu.Unlock()
		op.reject()
	})
	s.credentials[id] = op
	quota.Diag("credential request sent provider=%s interactive=%v explicit=%v op=%s", need.Provider, need.Interactive, explicit, id)
	if !s.out.controlMessage(notification(session, "credentials/request", stamp, nil, wire.CredentialRequest{OperationID: id, Provider: need.Provider, Scope: need.Scope, Interactive: need.Interactive})) {
		op.timer.Stop()
		delete(s.credentials, id)
		return "", ProtocolError{wire.CodeInternal}
	}
	return id, nil
}

func (s *Server) deferCredentialLocked(grant deferredCredentialGrant) {
	quota.Diag("credential request deferred provider=%s", grant.need.Provider)
	if s.deferredCredentialGrants == nil {
		s.deferredCredentialGrants = make(map[string]deferredCredentialGrant)
	}
	s.deferredCredentialGrants[grant.need.Provider] = grant
}

// Called after the refreshed consent facts are queued. Retrying against that
// view keeps the original generation and expiry, and drops superseded grants.
func (s *Server) resumeDeferredCredentials() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.resumeDeferredCredentialsLocked()
}

// An answer to a prompt resumes the next one here too. A prompt that ends without an answer has
// outlived every action that waited for it: they are of one grant, whose time began first.
func (s *Server) resumeDeferredCredentialsLocked() {
	for provider, grant := range s.deferredCredentialGrants {
		if _, err := s.openCredentialLocked(grant.need, true, nil, &grant); err != nil {
			delete(s.deferredCredentialGrants, provider)
		}
	}
}

// holdCredentialForGrant keeps the provider for a Keychain Allow from before the consent commit:
// from then on a background reader is admitted, and if it opened the one operation the user's
// prompt would be dropped. The returned function ends the hold.
func (s *Server) holdCredentialForGrant(p wire.ConsentGrantParams) func() {
	providers := []string{}
	for scope, choice := range p.Keychain {
		if definition, ok := consent.Definition(scope); ok && choice == wire.KeychainAllow {
			providers = append(providers, definition.Tool)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.credentialGrants == nil {
		s.credentialGrants = map[string]int{}
	}
	for _, provider := range providers {
		s.credentialGrants[provider]++
	}
	return func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, provider := range providers {
			s.credentialGrants[provider]--
		}
	}
}

// CredentialHold reports an operation for the provider that is waiting for its result, or an
// explicit one whose read is still running, and when the quiet time after an explicit read ends.
// One user action is one credential read, whatever its outcome.
func (s *Server) CredentialHold(provider string) (bool, time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.credentialActiveLocked(provider), s.credentialReadEnded[provider].Add(credentialQuiet)
}
func (s *Server) credentialActiveLocked(provider string) bool {
	return s.credentialGrants[provider] > 0 || s.deferredCredentialGrants[provider].current(s.view.Stamp) ||
		s.credentialReads[provider] > 0 || s.credentialOpenLocked(provider)
}
func (s *Server) credentialOpenLocked(provider string) bool {
	for _, op := range s.credentials {
		if op.need.Provider == provider {
			return true
		}
	}
	return false
}

func (s *Server) credentialPromptOpenLocked() bool {
	for _, op := range s.credentials {
		if op.need.Interactive {
			return true
		}
	}
	return false
}

func (s *Server) acceptCredential(ctx context.Context, p wire.CredentialResult) error {
	// Refresh before matching: an external CLI revoke need not have reached the
	// watcher yet. The receiver repeats the atomic U2 admission/fence before use.
	if err := s.refresh(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	op, ok := s.credentials[p.OperationID]
	if ok {
		delete(s.credentials, p.OperationID)
		op.timer.Stop()
		// The app may refuse a new operation until it has the answer to this result. That answer is queued before
		// the request's context ends, so a read that waits its turn follows it on the wire.
		if s.credentialSettling == nil {
			s.credentialSettling = map[string]int{}
		}
		s.credentialSettling[op.need.Provider]++
		context.AfterFunc(ctx, func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			s.credentialSettling[op.need.Provider]--
		})
		if op.reply == nil {
			// The operation is spent, but its read has only begun.
			if s.credentialReads == nil {
				s.credentialReads = map[string]int{}
			}
			s.credentialReads[op.need.Provider]++
			defer func() {
				s.mu.Lock()
				defer s.mu.Unlock()
				s.credentialReads[op.need.Provider]--
				if s.credentialReadEnded == nil {
					s.credentialReadEnded = map[string]time.Time{}
				}
				s.credentialReadEnded[op.need.Provider] = time.Now()
			}()
		}
		if op.need.Interactive {
			// Any answer, a refusal too, lets the next prompt open. The consent was refreshed above.
			s.resumeDeferredCredentialsLocked()
		}
	}
	recovery := s.clientCapabilities[CapabilityCredentialRecoveryV1]
	valid := ok && op.session == s.session && op.stamp == s.view.Stamp && time.Now().Before(op.expires)
	quota.Diag("credential answer op=%s outcome=%s token=%v known=%v valid=%v waitingReader=%v", p.OperationID, p.Outcome, p.AccessToken != nil, ok, valid, ok && op.reply != nil)
	s.mu.Unlock()
	if !valid {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	if p.Outcome == wire.OutcomeLoginExpired && op.need.Provider != "claude" || p.Outcome == wire.OutcomeTemporarilyUnavailable && !recovery {
		op.reject()
		return ProtocolError{wire.CodeCredentialRejected}
	}
	if op.reply != nil {
		select {
		case op.reply <- credentialReply{result: p}:
			return nil
		default:
			return ProtocolError{wire.CodeCredentialRejected}
		}
	}
	receiver, ok := s.backend.(CredentialReceiver)
	if !ok {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	return receiver.AcceptCredential(ctx, op.stamp, op.need, p)
}

// reject wakes a background reader without retaining a credential or error text.
func (op *credentialOperation) reject() {
	if op.reply != nil {
		select {
		case op.reply <- credentialReply{err: ProtocolError{wire.CodeCredentialRejected}}:
		default:
		}
	}
}
