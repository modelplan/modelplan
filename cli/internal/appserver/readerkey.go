// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// Manual key methods (owner decision D90): readerkey/set, readerkey/test, readerkey/remove and
// readerkey/status.
// Capability "reader_key". The key travels only in the params of set and test; wire.ReaderKeyParams
// redacts itself in every formatter and log, a result never carries it, and quota.SetManualKey
// stores it in a 0600 file. A result carries one fixed outcome word.
//
// P2-54: an app that can keep the key in its own Keychain item declares CapabilityReaderKeyVault.
// readerkey/handoff gives it the file's key once per session, and only while the key's own scope is
// allowed (readerkey/moved checks it again); after it wrote the item, read it back
// and compared it, readerkey/moved drops the file's key. For a newly pasted key the app does the
// same first and then calls readerkey/kept; that key never passes through here.

// CapabilityReaderKeyVault: the app answers credentials/request for the pasted keys' own scopes.
const CapabilityReaderKeyVault = "readerKeyVaultV1"

// ReaderKeyConfig: Dir is the app support directory; Client is for tests (nil: the production
// reader client, which refuses every host but the compiled official ones).
type ReaderKeyConfig struct {
	Dir      string
	Client   *http.Client
	ReadOnly bool
	Offline  bool
	Now      func() time.Time
	// AskApp asks the app for a key it keeps in the Keychain (CredentialBroker.ManualKey), for a test of it.
	AskApp func(ctx context.Context, provider string) (key, status string)
}

func (c ReaderKeyConfig) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func readerKeyRegion(r wire.ReaderKeyRegion) (string, bool) {
	switch r {
	case wire.ReaderKeyRegionNone:
		return "", true
	case wire.ReaderKeyRegionGlobal, wire.ReaderKeyRegionChina:
		return string(r), true
	}
	return "", false
}

func wireRegion(region string) wire.ReaderKeyRegion {
	if region == "" {
		return wire.ReaderKeyRegionNone
	}
	return wire.ReaderKeyRegion(region)
}

// ReaderKeyHandlers returns set, test, remove and status, and the app vault's handoff, moved and kept.
func ReaderKeyHandlers(c ReaderKeyConfig) map[string]Handler {
	handler := func(run func(context.Context, wire.ReaderKeyParams, string) wire.ReaderKeyOutcome) Handler {
		return Handler{Capability: "reader_key", Timeout: 30 * time.Second, Handle: func(ctx context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
			p, err := params[wire.ReaderKeyParams](raw)
			region, regionOK := readerKeyRegion(p.Region)
			if err != nil || !regionOK || !quota.ManualKeyProvider(string(p.Provider)) {
				return Reply{}, ProtocolError{wire.CodeInvalidParams}
			}
			outcome := run(ctx, p, region)
			provider := string(p.Provider)
			// First, because it waits for a save in progress; the facts after it then belong to the same record.
			record := quota.ReadManualKeyRecord(c.Dir, provider)
			result := wire.ReaderKeyResult{SchemaVersion: 1, Provider: p.Provider, Outcome: outcome,
				Present: quota.ManualKeyHeld(c.Dir, provider), InKeychain: record.InKeychain, Region: wireRegion(record.Region), SavedGeneration: record.Generation,
				OtherKeyFound: quota.ManualKeyOtherKeyFound(c.Dir, provider), Refused: quota.ManualKeyRefusedNow(c.Dir, provider),
				Unusable: quota.ManualKeyUnusable(c.Dir, provider)}
			return Reply{Stamp: stamp, Data: result, Receipt: true}, nil
		}}
	}
	var mu sync.Mutex
	handed := map[string][sha256.Size]byte{} // digests of the file keys given to the app
	vault := func(h Handler) Handler {
		h.Capability, h.ClientCapability = CapabilityReaderKeyVault, CapabilityReaderKeyVault
		return h
	}
	return map[string]Handler{
		// The one reply that carries a key. It is private: it keeps the stamp its read was admitted with and is
		// checked against the live consent up to the write. Unscoped, because an empty answer names no scope.
		"readerkey/handoff": vault(Handler{Timeout: 30 * time.Second, Private: true, Unscoped: true, Handle: func(_ context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
			p, err := params[wire.ReaderKeyParams](raw)
			provider := string(p.Provider)
			if err != nil || p.Key != "" || !quota.ManualKeyProvider(provider) {
				return Reply{}, ProtocolError{wire.CodeInvalidParams}
			}
			result := wire.ReaderKeyHandoff{SchemaVersion: 1, Provider: p.Provider, Region: wire.ReaderKeyRegionNone}
			var scopes []string
			mu.Lock()
			defer mu.Unlock()
			if _, once := handed[provider]; !once && !c.ReadOnly && !c.Offline {
				if k, ok, err := quota.FileManualKey(c.Dir, provider); err == nil && ok {
					handed[provider] = k.Digest()
					result.Region, result.Key = wireRegion(k.Region), k.Key
					scopes = []string{manualKeyScopes[provider]}
				}
			}
			return Reply{Stamp: stamp, Scopes: scopes, Data: result}, nil
		}}),
		"readerkey/moved": vault(handler(func(_ context.Context, p wire.ReaderKeyParams, _ string) wire.ReaderKeyOutcome {
			mu.Lock()
			digest, ok := handed[string(p.Provider)]
			mu.Unlock()
			if !ok || c.ReadOnly || c.Offline || quota.DropMovedManualKey(c.Dir, string(p.Provider), digest) != nil {
				return wire.ReaderKeyFailed
			}
			return wire.ReaderKeySaved
		})),
		"readerkey/kept": vault(handler(func(_ context.Context, p wire.ReaderKeyParams, region string) wire.ReaderKeyOutcome {
			if c.ReadOnly || c.Offline || p.Key != "" {
				return wire.ReaderKeyFailed
			}
			switch err := quota.KeepManualKeyInKeychain(c.Dir, string(p.Provider), region); {
			case errors.Is(err, quota.ErrManualKeyFileUnsafe):
				return wire.ReaderKeyFileUnsafe
			case err != nil:
				return wire.ReaderKeyFailed
			}
			return wire.ReaderKeySaved
		})),
		"readerkey/set": handler(func(_ context.Context, p wire.ReaderKeyParams, region string) wire.ReaderKeyOutcome {
			if c.ReadOnly || c.Offline {
				return wire.ReaderKeyFailed
			}
			switch err := quota.SetManualKey(c.Dir, string(p.Provider), p.Key, region); {
			case errors.Is(err, quota.ErrManualKeyFileUnsafe):
				return wire.ReaderKeyFileUnsafe
			case err != nil:
				return wire.ReaderKeyNotAccepted
			}
			return wire.ReaderKeySaved
		}),
		// status reports the stored key's presence and region (in the result) without any request.
		"readerkey/status": handler(func(context.Context, wire.ReaderKeyParams, string) wire.ReaderKeyOutcome {
			return wire.ReaderKeyOK
		}),
		"readerkey/remove": handler(func(_ context.Context, p wire.ReaderKeyParams, _ string) wire.ReaderKeyOutcome {
			if c.ReadOnly || c.Offline {
				return wire.ReaderKeyFailed
			}
			err := quota.RemoveManualKey(c.Dir, string(p.Provider))
			if errors.Is(err, quota.ErrManualKeyFileUnsafe) {
				return wire.ReaderKeyFileUnsafe
			}
			if err != nil {
				return wire.ReaderKeyFailed
			}
			return wire.ReaderKeyRemoved
		}),
		"readerkey/test": handler(func(ctx context.Context, p wire.ReaderKeyParams, region string) wire.ReaderKeyOutcome {
			if c.Offline || c.ReadOnly {
				return wire.ReaderKeyUnreachable
			}
			// With no key in the call, the stored key is tested, wherever it is kept, while its scope is allowed.
			// The grant just before it may have started an automatic read, so the app's key is asked for in turn (#2979).
			if p.Key == "" {
				return wire.ReaderKeyOutcome(quota.TestStoredManualKey(inCredentialTurn(ctx), c.Client, c.Dir, string(p.Provider), c.now(), c.AskApp))
			}
			return wire.ReaderKeyOutcome(quota.TestManualKey(ctx, c.Client, string(p.Provider), p.Key, region, c.now()))
		}),
	}
}
