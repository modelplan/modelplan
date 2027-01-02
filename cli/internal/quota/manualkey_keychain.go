// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// P2-54: on a Mac the ModelPlan app keeps a pasted key in its own Keychain item. The key file then
// holds an entry without the key (ManualKey.Keychain): the region and the fact that a key exists,
// so every presence and route check works unchanged and an older build sees no key. The engine asks
// the app for the key for each read (Paths.ManualKeychain) and keeps it for that read alone. The
// app writes the item, reads it back and compares it before any function here drops the file's key.

// manualKeychainCode is the one reader code for a pasted key the Keychain did not give: refused,
// waiting for an answer, or gone. It is apart from the keychain_* codes of ZCode's own sign-in,
// because its next step is to paste the key again, never to allow reading ZCode's item.
const manualKeychainCode = "keychain_not_found"

// manualKeyUnconfirmedCode: the app holds two pasted keys and cannot tell which one it recorded here, so
// it gives neither (#4292). No Keychain access is missing: the user removes both and pastes one again.
const manualKeyUnconfirmedCode = "key_save_unconfirmed"

const manualKeyRemovalCode = "key_removal_unfinished"

// ManualKeyNeedsApp: the pasted key can only be read while the app runs the engine. The command
// line alone leaves that provider to the app: no request, no budget, no change to its reading. The
// selected ZCode sign-in never reads the pasted key, so it goes on.
func ManualKeyNeedsApp(p Paths, provider string) bool {
	if p.ManualKeychain != nil || !ManualKeyProvider(provider) || zcodeLoginRoute(p, provider) {
		return false
	}
	k, ok, _ := p.pastedKey(provider)
	return ok && k.Keychain
}

// ManualKeyNeedsAppText says so in one sentence, with the environment variable as the alternative.
func ManualKeyNeedsAppText(provider, lang string) string {
	name, env := ProviderName(provider), ""
	if n := nativeFor(provider); n != nil {
		env = n.KeyEnv
	}
	if lang == "zh" {
		return name + " 的密钥由 ModelPlan App 保管；要只用命令行读取，请在 App 里移除它，再设置 " + env + "。"
	}
	return "The " + name + " key is kept by the ModelPlan app; to read with the command line alone, remove it in the app and set " + env + "."
}

// manualKeyForRead: the key for one read. code is a reader error code when there is none.
func manualKeyForRead(ctx context.Context, p Paths, provider string, k ManualKey) (ManualKey, string) {
	if !k.Keychain {
		return k, ""
	}
	if p.ManualKeychain == nil {
		return ManualKey{}, manualKeychainCode
	}
	key, status := p.ManualKeychain(ctx, provider)
	switch status {
	case "ok":
		if held, ok := normalizeManualKey(provider, key, k.Region); ok {
			return held, ""
		}
		return ManualKey{}, manualKeychainCode
	case "denied", "canceled", "not_found", "interaction_required":
		return ManualKey{}, manualKeychainCode
	case "save_unconfirmed":
		return ManualKey{}, manualKeyUnconfirmedCode
	case "removal_unfinished":
		return ManualKey{}, manualKeyRemovalCode
	}
	return ManualKey{}, "timeout" // the app did not answer this time; the next read asks again
}

// manualKeyChanged: the entry now is not the one a read was made with. A key in the Keychain cannot
// be compared here, so its generation (bumped by every save and remove) decides. Moving the same key
// from the file to the Keychain keeps the generation and the reading.
func manualKeyChanged(dir, provider string, before, after ManualKey, generation uint64) bool {
	if before.Keychain || after.Keychain {
		return before.Region != after.Region || manualKeyGenerations(dir)[provider] != generation
	}
	return before.Key != after.Key || before.Region != after.Region
}

// manualKeyMovable: the live consent choice names the key's own scope and allows it. An undecided
// scope may still allow a read by default, but the app channel serves only a scope the user decided.
// The fence binds what follows to this choice.
func manualKeyMovable(provider string) (consent.Fence, bool) {
	state, mode := consent.Current()
	return state.Fence(), state.ScopeDecided(provider, consent.ExplicitKey) && state.Allows(provider, consent.ExplicitKey, mode)
}

// FileManualKey returns the key the file still holds, for the app to move into the Keychain. ok is
// false when there is none or its scope is not allowed. The scope is checked before the file is
// opened and again after it was read; without it the key stays where it is.
func FileManualKey(dir, provider string) (ManualKey, bool, error) {
	fence, allowed := manualKeyMovable(provider)
	if !allowed {
		return ManualKey{}, false, nil
	}
	k, ok, err := loadManualKeyChecked(dir, provider)
	if err != nil {
		return ManualKey{}, false, ErrManualKeyFileUnsafe
	}
	if !ok || k.Keychain || !consent.CurrentFence(fence) {
		return ManualKey{}, false, nil
	}
	return k, true, nil
}

// Digest identifies a file entry between handing it out and dropping it, without holding the key.
func (k ManualKey) Digest() [sha256.Size]byte { return sha256.Sum256([]byte(k.Region + "\n" + k.Key)) }

// DropMovedManualKey drops the file's key after the app verified its own copy. moved is the digest
// of the entry the app was given; any other entry (replaced, removed, already moved) is left alone.
// The scope must still be allowed, and no consent change can commit between that check and the write.
func DropMovedManualKey(dir, provider string, moved [sha256.Size]byte) error {
	fence, allowed := manualKeyMovable(provider)
	if !allowed {
		return errors.New("manual key scope not allowed")
	}
	return consent.Publish(fence, func() error { return dropMovedManualKey(dir, provider, moved) })
}

func dropMovedManualKey(dir, provider string, moved [sha256.Size]byte) error {
	unlock, err := lockManualKeys(dir)
	if err != nil {
		return errors.New("manual key file not written")
	}
	defer unlock()
	keys, err := loadManualKeyEntries(dir)
	if err != nil {
		return ErrManualKeyFileUnsafe
	}
	var held ManualKey
	if raw, saved := keys[provider]; !saved || json.Unmarshal(raw, &held) != nil {
		return errors.New("manual key changed")
	}
	k, ok := storedManualKey(provider, held)
	if !ok || k.Keychain || k.Digest() != moved {
		return errors.New("manual key changed")
	}
	entry, err := json.Marshal(ManualKey{Region: k.Region, Keychain: true, Generation: k.Generation})
	if err != nil {
		return errors.New("manual key file not written")
	}
	keys[provider] = entry
	return writeManualKeys(dir, keys)
}

// KeepManualKeyInKeychain records a newly pasted key that the app has already written and verified.
// It replaces the file's entry and drops the readings of the key before it, as SetManualKey does.
func KeepManualKeyInKeychain(dir, provider, region string) error {
	k, ok := keychainEntry(provider, region)
	if !ok {
		return errors.New("manual key not accepted")
	}
	return storeManualKey(dir, provider, k)
}

// keychainEntry is the file's entry for a key the app holds, with the provider's region rule.
func keychainEntry(provider, region string) (ManualKey, bool) {
	k, ok := normalizeManualKey(provider, "keychain", region)
	k.Key, k.Keychain = "", true
	return k, ok
}
