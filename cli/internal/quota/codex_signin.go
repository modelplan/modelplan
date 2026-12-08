// SPDX-License-Identifier: MIT
package quota

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// AUD-02/AUD-03 account binding (design: exchange/aud02-03-design/design.md, Sol r1/r2, owner D624).
//
// Reference: CodexBar fb5adb1a5 UsageStore+CodexAccountState.swift shouldApplyCodexUsageResult takes an
// account guard (provider account id, e-mail, auth.json fingerprint) before a refresh and a fresh one before
// the result is applied, and refuses on any mismatch; CodexAccountReconciliation.swift CodexIdentityMatcher
// never matches an unresolved identity. Here the guard is the pair of samples S0/S1 of one refresh, and the
// only persisted trace of an account is a per-reading proof inside the snapshot it protects.

// codexAuthOpens counts ModelPlan's own opens of Codex's auth.json (tests; never Codex's own reads).
var codexAuthOpens atomic.Int64

// codexBeforeSignInRead, codexAfterSignInRead: test seams around the open (a consent commit there).
var codexBeforeSignInRead, codexAfterSignInRead func()

// codexSample is one gated read of the saved sign-in, held in memory for one refresh only.
type codexSample struct {
	in      *codexSignIn
	expired bool
	account string // normalized provider account id ("" unresolved)
	email   string // normalized e-mail claim
	digest  [32]byte
}

// codexOpenSignIn is the only reader of Codex's auth.json (design I1). The gate is checked immediately
// before the open and again once the bytes are in memory; a failed second check discards them and
// reports errCodexLaunchRevoked (consent changed mid-read: nothing is recorded).
func codexOpenSignIn(gate consent.Gate, home string, now time.Time) (*codexSample, error) {
	if home == "" || !filepath.IsAbs(home) {
		return nil, codexHandOff{"missing"}
	}
	if codexBeforeSignInRead != nil {
		codexBeforeSignInRead()
	}
	if !gate.Live() {
		return nil, errCodexLaunchRevoked
	}
	codexAuthOpens.Add(1)
	b, status := readBounded(filepath.Join(home, "auth.json"), codexAuthMaxBytes)
	defer clear(b)
	if codexAfterSignInRead != nil {
		codexAfterSignInRead()
	}
	if !gate.Live() {
		return nil, errCodexLaunchRevoked
	}
	switch status {
	case "":
	case "missing":
		return nil, codexHandOff{"missing"}
	default:
		return nil, codexHandOff{"unreadable"}
	}
	in, expired, err := parseCodexSignIn(b, now)
	if err != nil {
		return nil, err
	}
	return &codexSample{in: in, expired: expired, account: normalizeCodexID(in.account), email: normalizeCodexID(in.email), digest: sha256.Sum256(b)}, nil
}

func normalizeCodexID(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

// sameSignIn (design I4): S1 is the account S0 was. A resolved pair compares provider account id and
// e-mail (CodexBar CodexIdentityMatcher.matches); an unresolved one (no account id) only matches the very
// same file bytes.
func (a *codexSample) sameSignIn(b *codexSample) bool {
	if a == nil || b == nil {
		return false
	}
	if a.account == "" || b.account == "" {
		return a.account == b.account && a.email == b.email && a.digest == b.digest
	}
	return a.account == b.account && a.email == b.email
}

// codexProof binds a saved-sign-in reading to its account (design section 2, Sol r1 D2): a fresh nonce per
// reading, keyed with the installation key, so two proofs of one account differ and a snapshot alone cannot
// test a candidate account. Made only with identity tracking on and a resolved account.
type codexProof struct {
	Source string `json:"source"` // saved_login
	Nonce  string `json:"nonce"`
	MAC    string `json:"mac"`
}

const codexProofSavedLogin = "saved_login"

func codexProofMAC(key []byte, nonce string, s *codexSample) string {
	h := hmac.New(sha256.New, key)
	h.Write([]byte("codex-binding\x00" + nonce + "\x00" + s.account + "\x00" + s.email))
	return hex.EncodeToString(h.Sum(nil))
}

// newCodexProof: nil with identity off, an unresolved sample, or no installation key.
func newCodexProof(cache string, s *codexSample) *codexProof {
	if IdentityOff() || s == nil || s.account == "" {
		return nil
	}
	key := installationKey(cache)
	n := randomBytes(16)
	if key == nil || n == nil {
		return nil
	}
	nonce := hex.EncodeToString(n)
	return &codexProof{Source: codexProofSavedLogin, Nonce: nonce, MAC: codexProofMAC(key, nonce, s)}
}

// verifies: the proof was made for the account in s. False for any missing part.
func (p *codexProof) verifies(cache string, s *codexSample) bool {
	if p == nil || s == nil || s.account == "" || p.Nonce == "" || p.Source != codexProofSavedLogin || IdentityOff() {
		return false
	}
	key := installationKey(cache)
	return key != nil && hmac.Equal([]byte(p.MAC), []byte(codexProofMAC(key, p.Nonce, s)))
}

// installationKey is the existing identity key (identity.go), read only: nil when none was made.
func installationKey(cache string) []byte {
	m, ok := readSubscriptionMap(cache)
	if !ok {
		return nil
	}
	return m.installationKey()
}

// forgetSubscriptionBasis removes every reference of one basis from the identity map, under its lock.
func forgetSubscriptionBasis(cache, basis string) error {
	m, ok := readSubscriptionMap(cache)
	if !ok {
		return nil
	}
	found := false
	for _, it := range m.Refs {
		found = found || it.Basis == basis
	}
	if !found {
		return nil
	}
	unlock, locked := lockFile(filepath.Join(cache, "observed", "subscriptions.lock"), time.Now(), 10*time.Second)
	if !locked {
		return errors.New("identity map busy; retry cleanup")
	}
	defer unlock()
	if m, ok = readSubscriptionMap(cache); !ok {
		return nil
	}
	for id, it := range m.Refs {
		if it.Basis == basis {
			delete(m.Refs, id)
		}
	}
	out, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(subscriptionsPath(cache), append(out, '\n'))
}
