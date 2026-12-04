// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// Copilot device sign-in methods (owner decision D563): copilotlogin/start, copilotlogin/poll and
// copilotlogin/cancel, capability "copilot_login". Only the user's Sign in starts one. The engine
// sends exactly the two pinned github.com requests (readers.CopilotDeviceCodeRoute and
// CopilotDeviceTokenRoute); the device code never leaves the engine; the token is answered once, to
// the poll that receives it, and is not kept. One sign-in at a time; polls closer together than
// GitHub's interval answer "pending" without a request.

// CopilotLoginConfig: Client is for tests (nil: the production client behind the pinned transport).
// Admitted is for tests too (nil: the live consent store). A sign-in starts only when the user has
// allowed the device-login scope with its Keychain choice: the Sign in click records both first.
type CopilotLoginConfig struct {
	Client   *http.Client
	Admitted func() bool
	ReadOnly bool
	Offline  bool
	Now      func() time.Time
}

type copilotLogin struct {
	id         string
	deviceCode string
	expires    time.Time
	interval   time.Duration
	nextPoll   time.Time
}

type copilotLoginState struct {
	mu     sync.Mutex
	active *copilotLogin
	busy   bool
}

func (c CopilotLoginConfig) admitted() bool {
	if c.Admitted != nil {
		return c.Admitted()
	}
	a := consent.Capture()
	scope := consent.ScopeCopilotAccountUsageDeviceLogin
	return a.Mode() == consent.Automatic && a.State().AllowsScope(scope, a.Mode()) && a.ScopeKeychainStatus(scope) == "allowed"
}

func (c CopilotLoginConfig) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// CopilotLoginHandlers returns the three methods.
func CopilotLoginHandlers(c CopilotLoginConfig) map[string]Handler {
	state := &copilotLoginState{}
	handler := func(run func(context.Context, wire.CopilotLoginParams) wire.CopilotLoginResult) Handler {
		return Handler{Capability: "copilot_login", Timeout: 30 * time.Second, Handle: func(ctx context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
			p, err := params[wire.CopilotLoginParams](raw)
			if err != nil || len(p.LoginID) > 64 {
				return Reply{}, ProtocolError{wire.CodeInvalidParams}
			}
			result := run(ctx, p)
			result.SchemaVersion = 1
			return Reply{Stamp: stamp, Data: result, Receipt: true}, nil
		}}
	}
	return map[string]Handler{
		"copilotlogin/start": handler(func(ctx context.Context, _ wire.CopilotLoginParams) wire.CopilotLoginResult {
			if c.ReadOnly || c.Offline {
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginUnavailable}
			}
			if !c.admitted() {
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginConsentRequired}
			}
			if !state.claim() {
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginFailed}
			}
			defer state.release()
			code, err := quota.CopilotDeviceStart(ctx, c.Client)
			if err != nil {
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginFailed}
			}
			id := make([]byte, 16)
			if _, err := rand.Read(id); err != nil {
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginFailed}
			}
			now := c.now()
			login := &copilotLogin{id: hex.EncodeToString(id), deviceCode: code.DeviceCode, expires: now.Add(time.Duration(code.ExpiresIn) * time.Second),
				interval: time.Duration(code.Interval) * time.Second}
			login.nextPoll = now.Add(login.interval)
			state.mu.Lock()
			state.active = login // a new sign-in replaces an unfinished one
			state.mu.Unlock()
			return wire.CopilotLoginResult{Outcome: wire.CopilotLoginStarted, LoginID: login.id, UserCode: code.UserCode,
				VerificationURI: code.VerificationURI, ExpiresIn: code.ExpiresIn, Interval: code.Interval}
		}),
		"copilotlogin/poll": handler(func(ctx context.Context, p wire.CopilotLoginParams) wire.CopilotLoginResult {
			if c.ReadOnly || c.Offline {
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginUnavailable, LoginID: p.LoginID}
			}
			if !c.admitted() {
				// Consent withdrawn mid sign-in: end it; a token must not arrive for a revoked scope.
				state.mu.Lock()
				state.active = nil
				state.mu.Unlock()
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginConsentRequired, LoginID: p.LoginID}
			}
			now := c.now()
			state.mu.Lock()
			login := state.active
			if login == nil || p.LoginID == "" || login.id != p.LoginID {
				state.mu.Unlock()
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginExpired, LoginID: p.LoginID}
			}
			if !now.Before(login.expires) {
				state.active = nil
				state.mu.Unlock()
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginExpired, LoginID: p.LoginID}
			}
			if now.Before(login.nextPoll) || state.busy {
				wait := int(login.interval / time.Second)
				state.mu.Unlock()
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginPending, LoginID: p.LoginID, Interval: wait}
			}
			state.busy = true
			deviceCode, interval := login.deviceCode, int(login.interval/time.Second)
			state.mu.Unlock()
			out := quota.CopilotDevicePoll(ctx, c.Client, deviceCode, interval)
			state.mu.Lock()
			defer state.mu.Unlock()
			state.busy = false
			if state.active != login {
				// Canceled or replaced while the poll ran: its answer belongs to nobody.
				return wire.CopilotLoginResult{Outcome: wire.CopilotLoginCanceled, LoginID: p.LoginID}
			}
			if out.Interval > 0 {
				login.interval = time.Duration(out.Interval) * time.Second
			}
			login.nextPoll = c.now().Add(login.interval)
			result := wire.CopilotLoginResult{LoginID: p.LoginID, Interval: int(login.interval / time.Second)}
			switch out.State {
			case quota.CopilotDeviceOK:
				state.active = nil
				result.Outcome, result.AccessToken = wire.CopilotLoginOK, out.Token
			case quota.CopilotDevicePending:
				result.Outcome = wire.CopilotLoginPending
			case quota.CopilotDeviceSlowDown:
				result.Outcome = wire.CopilotLoginSlowDown
			case quota.CopilotDeviceDenied:
				state.active = nil
				result.Outcome = wire.CopilotLoginDenied
			case quota.CopilotDeviceExpired:
				state.active = nil
				result.Outcome = wire.CopilotLoginExpired
			default:
				// A refused or unreadable poll ends this sign-in; the user starts again.
				state.active = nil
				result.Outcome = wire.CopilotLoginFailed
			}
			return result
		}),
		"copilotlogin/cancel": handler(func(_ context.Context, p wire.CopilotLoginParams) wire.CopilotLoginResult {
			state.mu.Lock()
			defer state.mu.Unlock()
			if state.active != nil && (p.LoginID == "" || state.active.id == p.LoginID) {
				state.active = nil
			}
			return wire.CopilotLoginResult{Outcome: wire.CopilotLoginCanceled, LoginID: p.LoginID}
		}),
	}
}

func (s *copilotLoginState) claim() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy {
		return false
	}
	s.busy = true
	return true
}

func (s *copilotLoginState) release() {
	s.mu.Lock()
	s.busy = false
	s.mu.Unlock()
}
