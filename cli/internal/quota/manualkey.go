// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Manual key (owner decision D90, 2026-11-09). A key the user pastes for a key-only provider is
// kept in one 0600 JSON file in the app support directory, one entry per provider; a signed Mac app
// keeps the key itself in the Keychain instead (manualkey_keychain.go). It is the
// first source for that provider; auto-detected sources follow. The key is sent only to the
// compiled official host of the chosen region (zaiHosts, opencodegoHosts, deepseekHosts), never to a
// host taken from a tool's configuration. It never appears in a log, row, diagnostic or error: every
// function here returns fixed outcome words, not the key or any text that could contain it.

const manualKeyFileName = "reader-keys-v1.json"

// ManualKeyRegions: the region names the user sees (Global / China) and the compiled reader
// region each one selects.
var manualKeyRegions = map[string]string{"global": "global", "china": "bigmodel-cn"}

// manualKeyProviders: providers that take a pasted key, and whether they have a region choice.
var manualKeyProviders = map[string]bool{"zai": true, "opencodego": false, deepseekVendor: false}

// ManualKey is one stored entry. Region is "global" or "china" (zai only). Keychain: the ModelPlan
// app holds the key (manualkey_keychain.go) and Key is empty. Generation counts the saves (#4292): it is in the
// same atomic write as the entry, so it changes exactly when a save is recorded. 0: saved before it was counted.
type ManualKey struct {
	Key        string `json:"key,omitempty"`
	Region     string `json:"region,omitempty"`
	Keychain   bool   `json:"keychain,omitempty"`
	Generation uint64 `json:"generation,omitempty"`
}

type manualKeyFile struct {
	SchemaVersion int                        `json:"schemaVersion"`
	Providers     map[string]json.RawMessage `json:"providers"`
}

// ManualKeyPath is the file; the caller passes the app support directory.
func ManualKeyPath(dir string) string { return filepath.Join(dir, manualKeyFileName) }

// ManualKeyProviders: every provider that takes a pasted key, in the provider descriptor's order. The wire
// generators list them from here, so a new one needs no literal there.
func ManualKeyProviders() []string {
	out := []string{}
	for _, d := range providerdesc.All().Providers {
		if ManualKeyProvider(d.ID) {
			out = append(out, d.ID)
		}
	}
	return out
}

// ManualKeyProvider reports whether provider accepts a pasted key.
func ManualKeyProvider(provider string) bool { _, ok := manualKeyProviders[provider]; return ok }

func validManualKey(key string) bool {
	if key == "" || len(key) > 4096 {
		return false
	}
	for _, r := range key {
		if r <= 0x20 || r >= 0x7f {
			return false
		}
	}
	return true
}

// normalizeManualKey trims surrounding space (a paste usually brings a newline) and applies the
// provider's region rule. ok is false for an unusable key or region.
func normalizeManualKey(provider, key, region string) (ManualKey, bool) {
	haveRegion, known := manualKeyProviders[provider]
	key = strings.TrimSpace(key)
	if !known || !validManualKey(key) {
		return ManualKey{}, false
	}
	if !haveRegion {
		return ManualKey{Key: key}, true
	}
	if region == "" {
		region = "global"
	}
	if _, ok := manualKeyRegions[region]; !ok {
		return ManualKey{}, false
	}
	return ManualKey{Key: key, Region: region}, true
}

// Tests can observe every attempt to open the credential file, even when the OS denies it.
var readManualKeyFile = readBounded

// A missing file is no keys. A file that other users can read or
// write, or one that is not a plain file, is refused (fail closed) and reported as unreadable.
func manualKeyData(dir string) ([]byte, error) {
	if dir == "" {
		return nil, nil
	}
	path := ManualKeyPath(dir)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return nil, errors.New("manual key file unreadable")
	}
	b, status := readManualKeyFile(path, 64<<10)
	if status != "" {
		return nil, errors.New("manual key file unreadable")
	}
	return b, nil
}

// loadManualKeyEntries returns every entry as the file holds it. Each edit changes its own provider's entry and
// writes the rest back as it was: an entry nobody can use still blocks that provider's lower routes until the
// user replaces or removes it, and one of a provider this build does not know is not ours to drop.
func loadManualKeyEntries(dir string) (map[string]json.RawMessage, error) {
	b, err := manualKeyData(dir)
	if b == nil || err != nil {
		return nil, err
	}
	var f manualKeyFile
	if json.Unmarshal(b, &f) != nil || f.SchemaVersion != 1 {
		return nil, errors.New("manual key file unreadable")
	}
	if f.Providers == nil {
		return map[string]json.RawMessage{}, nil
	}
	return f.Providers, nil
}

func storedManualKey(provider string, entry ManualKey) (k ManualKey, ok bool) {
	if entry.Keychain && entry.Key == "" {
		k, ok = keychainEntry(provider, entry.Region)
	} else {
		k, ok = normalizeManualKey(provider, entry.Key, entry.Region)
	}
	if ok {
		k.Generation = entry.Generation
	}
	return k, ok
}

// loadManualKey: the stored key for provider, if there is a usable one.
func loadManualKey(dir, provider string) (ManualKey, bool) {
	key, ok, _ := loadManualKeyChecked(dir, provider)
	return key, ok
}

// loadManualKeyChecked is loadManualKey that keeps the difference between "no saved key" and "a saved
// file that is unsafe or unreadable". A refresh must fail closed on the latter, not use another key.
func loadManualKeyChecked(dir, provider string) (ManualKey, bool, error) {
	if !ManualKeyProvider(provider) {
		// Providers without a manual key file never look at it: a bad file must not affect them.
		return ManualKey{}, false, nil
	}
	revision := readerFileRevision(ManualKeyPath(dir))
	b, err := manualKeyData(dir)
	if b == nil || err != nil {
		return ManualKey{}, false, err
	}
	// Decode only the requested provider's credential from the shared file.
	var f manualKeyFile
	if json.Unmarshal(b, &f) != nil || f.SchemaVersion != 1 {
		return ManualKey{}, false, errors.New("manual key file unreadable")
	}
	raw, ok := f.Providers[provider]
	if !ok {
		return ManualKey{}, false, nil
	}
	var entry ManualKey
	if json.Unmarshal(raw, &entry) != nil {
		return ManualKey{}, false, errors.New("manual key file unreadable")
	}
	k, ok := storedManualKey(provider, entry)
	if !ok {
		if revision != "" && revision == readerFileRevision(ManualKeyPath(dir)) {
			unusableManualKeys.Store(unusableKeyID{dir, provider}, revision)
		}
		// The user saved a key here. An entry nobody can use is not an absent one, and its save was counted too.
		return ManualKey{Generation: entry.Generation}, false, errManualKeyUnusable
	}
	return k, true, nil
}

// Diagnostics can reuse an unusable verdict for the same provider and file revision
// without opening the credential file. A replacement or removal invalidates it.
type unusableKeyID struct {
	dir, provider string
}

var unusableManualKeys sync.Map // unusableKeyID -> file revision

func knownUnusableKey(dir, provider string) bool {
	revision, ok := unusableManualKeys.Load(unusableKeyID{dir, provider})
	return ok && revision == readerFileRevision(ManualKeyPath(dir))
}

var errManualKeyUnusable = errors.New("manual key entry unusable")

// ManualKeyHeld: a key is saved for provider. Unlike ManualKeyPresent it also knows an older file without an index,
// which it opens only where the key may be read.
func ManualKeyHeld(dir, provider string) bool {
	state, mode := consent.Current()
	if !ManualKeyProvider(provider) || !manualKeyFileUnclassified(dir) || !manualKeyReadAllowed(dir, provider, state, mode) {
		return ManualKeyPresent(dir, provider)
	}
	_, held, err := loadManualKeyChecked(dir, provider)
	return held || errors.Is(err, errManualKeyUnusable)
}

// OlderManualKeyHeld: provider's key is in a key file without a usable index, where detection cannot see it.
func OlderManualKeyHeld(dir, provider string) bool {
	return manualKeyFileUnclassified(dir) && ManualKeyHeld(dir, provider)
}

// ManualKeyUnusable: the user saved an entry for provider that holds no usable key. It blocks the lower routes
// until it is replaced or removed, so it counts as saved. The file is opened only where the key may be read.
func ManualKeyUnusable(dir, provider string) bool {
	state, mode := consent.Current()
	if !ManualKeyProvider(provider) || !manualKeyReadAllowed(dir, provider, state, mode) {
		return false
	}
	_, _, err := loadManualKeyChecked(dir, provider)
	return errors.Is(err, errManualKeyUnusable)
}

func manualKeyProvidersPath(dir string) string {
	return filepath.Join(dir, "observed", "manual-key-providers.json")
}

// A legacy counter above one can mean either replacement or removal.
// Preserve that selection until the next write records the exact names.
const (
	ManualKeyMigrationNeeded = "migration-needed"
	manualKeySaved           = "present"
)

func savedManualKeyProviders(dir string) map[string]string {
	if dir == "" {
		return nil
	}
	info, err := os.Lstat(ManualKeyPath(dir))
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return nil
	}
	presence, err := recordedManualKeyProviders(dir)
	if errors.Is(err, os.ErrNotExist) {
		presence = map[string]string{}
		generations := manualKeyGenerations(dir)
		for id, generation := range generations {
			if !ManualKeyProvider(id) || generation == 0 {
				continue
			}
			presence[id] = manualKeySaved
			if generation > 1 && len(generations) > 1 {
				presence[id] = ManualKeyMigrationNeeded
			}
		}
		return presence
	}
	return presence
}

// recordedManualKeyProviders reads the provider index. It returns os.ErrNotExist when there is none, and no
// names when the index cannot be trusted.
func recordedManualKeyProviders(dir string) (map[string]string, error) {
	path := manualKeyProvidersPath(dir)
	record, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	unreadable := errors.New("manual key index unreadable")
	keys, err := os.Lstat(ManualKeyPath(dir))
	if !record.Mode().IsRegular() || record.Mode().Perm()&0o077 != 0 || err == nil && os.SameFile(keys, record) {
		return nil, unreadable
	}
	b, status := readBounded(path, 4<<10)
	var providers []string
	if status != "" || json.Unmarshal(b, &providers) != nil || providers == nil {
		return nil, unreadable
	}
	presence := map[string]string{}
	for _, id := range providers {
		if !ManualKeyProvider(id) {
			return nil, unreadable
		}
		presence[id] = manualKeySaved
	}
	return presence, nil
}

// manualKeyFileUnclassified: a key file exists, but no usable index names whose keys it holds.
func manualKeyFileUnclassified(dir string) bool {
	if dir == "" {
		return false
	}
	if _, err := os.Lstat(ManualKeyPath(dir)); errors.Is(err, os.ErrNotExist) {
		return false
	}
	_, err := recordedManualKeyProviders(dir)
	return err != nil
}

// errManualKeyNeedsDecision: the key file may hold this provider's key, and only the user's decision on the
// key scope allows opening it. Until then no other source of the provider may be sent.
var errManualKeyNeedsDecision = errors.New("saved key needs a decision")

// manualKeyNeedsDecision is that state (#4291). A connection made before the scopes existed admits the
// provider, but cannot authorize opening an unclassified file, so "cannot tell" must not read as "no saved key".
// Nothing is opened here for a scope that is off by default.
func (p Paths) manualKeyNeedsDecision(admission consent.Admission, provider string) bool {
	if !ManualKeyProvider(provider) || !manualKeyFileUnclassified(p.Cache) {
		return false
	}
	state, mode := admission.State(), admission.Mode()
	if state.ScopeDecided(provider, consent.ExplicitKey) || !pastedKeyScopeAllowed(provider, state, mode) {
		return false
	}
	switch provider {
	case zaiVendor:
		// The GLM key scope is on by default, so its projection may classify the file by itself.
		if p.ZaiPastedKeyPassed || zcodeLoginRoute(p, provider) {
			return false
		}
		if _, known := zaiManualKeyVerdictNow(p.Cache); p.diagnosticsOnly && !known && ManualKeyPresence(p.Cache, provider) != manualKeySaved {
			return false // a metadata-only check has not looked, so it cannot say that the user must decide
		}
		return zaiManualKeyMayBePresent(p.Cache) && p.projectZaiManualKeyPresent()
	case deepseekVendor:
		// Every version that could save a DeepSeek key also counted it, so counters without one rule it out.
		generations := manualKeyGenerations(p.Cache)
		return len(generations) == 0 || generations[provider] != 0
	}
	return !openCodeGoKeyConfirmedAbsent(p.Cache)
}

// openCodeGoStoreWaitsForKey: OpenCode's own store is allowed, the key scope is undecided, and the unclassified
// file may hold a saved key, which would win over the store's.
func (p Paths) openCodeGoStoreWaitsForKey(admission consent.Admission) bool {
	state, mode := admission.State(), admission.Mode()
	return manualKeyFileUnclassified(p.Cache) && !state.ScopeDecided(toolid.OpenCodeGo, consent.ExplicitKey) &&
		state.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode) &&
		p.openCodeGoManualPresence(admission, ManualKeyPresence(p.Cache, toolid.OpenCodeGo)) != ""
}

// SavedKeysWaiting names the providers whose reading waits until the user decides about a possible older saved
// key, with the scope that decides it. No key is opened for a scope that is off by default.
func SavedKeysWaiting(p Paths, admission consent.Admission) map[string]string {
	if !manualKeyFileUnclassified(p.Cache) || admission.Mode() == consent.Off || nativeOff() {
		return nil
	}
	selections, err := SelectionsWithAdmission(p, admission)
	if err != nil {
		return nil
	}
	waiting := map[string]string{}
	selected := false
	for _, x := range selections {
		selected = selected || x.Provider == zaiVendor
		if x.SavedKeyWaits {
			waiting[x.Provider] = manualKeyScope(x.Provider)
		}
	}
	// The GLM key scope is on by default, so the engine can find an older saved key without any connection.
	if !selected && p.manualKeyNeedsDecision(admission, zaiVendor) {
		waiting[zaiVendor] = manualKeyScope(zaiVendor)
	}
	return waiting
}

func manualKeyScope(provider string) string {
	for _, d := range consent.Definitions() {
		if d.Tool == provider && d.Class == consent.ExplicitKey {
			return d.ID
		}
	}
	return ""
}

// Only an admitted inspection can confirm a removal. Keep the file revision
// alone so a later store-only read can use that fact without opening the file.
var openCodeGoAbsentRevisions sync.Map // cache directory -> file revision

func openCodeGoKeyConfirmedAbsent(dir string) bool {
	revision := readerFileRevision(ManualKeyPath(dir))
	absent, ok := openCodeGoAbsentRevisions.Load(dir)
	return ok && revision != "" && absent == revision
}

func (p Paths) openCodeGoManualPresence(admission consent.Admission, status string) string {
	dir := p.Cache
	if dir == "" || status == manualKeySaved {
		return status
	}
	if _, err := os.Lstat(ManualKeyPath(dir)); err == nil && !manualKeyFileUnclassified(dir) {
		return status
	}
	path := ManualKeyPath(dir)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return ""
	}
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return ManualKeyMigrationNeeded
	}
	if openCodeGoKeyConfirmedAbsent(dir) {
		return ""
	}
	revision := readerFileRevision(path)
	state, mode := consent.Current()
	const scope = consent.ScopeOpenCodeGoAccountUsageAPIKey
	if p.diagnosticsOnly || state.Fence() != admission.Fence() || !admission.State().AllowsScope(scope, admission.Mode()) ||
		!state.AllowsScope(scope, mode) {
		// A store grant cannot establish absence from ambiguous counters.
		if state.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode) {
			return ManualKeyMigrationNeeded
		}
		return status
	}
	var index struct {
		SchemaVersion int                 `json:"schemaVersion"`
		Providers     map[string]struct{} `json:"providers"`
	}
	data, problem := readBounded(path, 64<<10)
	if problem != "" || json.Unmarshal(data, &index) != nil || index.SchemaVersion != 1 || index.Providers == nil {
		return ManualKeyMigrationNeeded
	}
	if _, ok := index.Providers[toolid.OpenCodeGo]; ok {
		return manualKeySaved
	}
	if revision != "" && readerFileRevision(path) == revision {
		openCodeGoAbsentRevisions.Store(dir, revision)
	}
	return ""
}

// ManualKeyPresence returns the provider's metadata-only status. An empty
// status means absent. A pending migration is evidence of a possible key.
func ManualKeyPresence(dir, provider string) string {
	if !ManualKeyProvider(provider) {
		return ""
	}
	return savedManualKeyProviders(dir)[provider]
}

// ManualKeyPresent conservatively retains a possible saved source until migration.
func ManualKeyPresent(dir, provider string) bool {
	return ManualKeyPresence(dir, provider) != ""
}

type zaiManualKeyVerdict struct {
	revision string
	present  bool
}

var zaiManualKeyVerdicts sync.Map // cache directory -> zaiManualKeyVerdict

// Keep only the presence verdict for the exact file revision. Activity observers
// and doctor can reuse the verdict without opening the shared credential file.
func (p Paths) projectZaiManualKeyPresent() bool {
	dir := p.Cache
	path := ManualKeyPath(dir)
	revision := readerFileRevision(path)
	status := ManualKeyPresence(dir, zaiVendor)
	present := status != ""
	// An unclassified file cannot prove that the pasted key is absent. Counters of other providers do not
	// either: with the key scope allowed, the file itself answers.
	admitted := admissionFor(p)
	if manualKeyFileUnclassified(dir) && (len(manualKeyGenerations(dir)) == 0 || status != manualKeySaved &&
		(p.diagnosticsOnly || admitted.State().AllowsScope(consent.ScopeZaiAccountUsageAPIKey, admitted.Mode()))) {
		if p.diagnosticsOnly || revision == "" {
			return zaiManualKeyMayBePresent(dir)
		}
		admission := admitted
		const scope = consent.ScopeZaiAccountUsageAPIKey
		live := func() bool {
			state, mode := consent.Current()
			return state.Fence() == admission.Fence() && state.AllowsScope(scope, mode)
		}
		if !admission.State().AllowsScope(scope, admission.Mode()) || !live() {
			return true
		}
		_, found, err := loadManualKeyChecked(dir, zaiVendor)
		if err != nil || !live() || readerFileRevision(path) != revision {
			return true
		}
		present = found
	}
	if revision != "" && readerFileRevision(path) == revision {
		zaiManualKeyVerdicts.Store(dir, zaiManualKeyVerdict{revision: revision, present: present})
	}
	return present
}

// zaiManualKeyMayBePresent holds back sign-in attribution while an existing key file is
// unclassified or has changed. An absent file cannot supply a pasted key.
func zaiManualKeyMayBePresent(dir string) bool {
	if dir == "" {
		return false
	}
	path := ManualKeyPath(dir)
	if _, err := os.Lstat(path); os.IsNotExist(err) {
		return false
	}
	present, known := zaiManualKeyVerdictNow(dir)
	return present || !known
}

// zaiManualKeyVerdictNow is what this process found in the key file as it is now; known is false until it looked.
func zaiManualKeyVerdictNow(dir string) (present, known bool) {
	value, ok := zaiManualKeyVerdicts.Load(dir)
	if !ok {
		return false, false
	}
	verdict := value.(zaiManualKeyVerdict)
	return verdict.present, verdict.revision == readerFileRevision(ManualKeyPath(dir))
}

// ManualKeyRecord is what the file says about provider's entry, read once and without its key. Region is "" when
// there is no entry. Generation is the count of its last recorded save, 0 without an entry or a count, and nil when
// the file cannot be read or locked, so that nobody takes an unknown record for an unchanged one (#4292).
type ManualKeyRecord struct {
	Region     string
	InKeychain bool
	Generation *uint64
}

// ReadManualKeyRecord waits for a save in progress, so its answer is the state before or after that save.
func ReadManualKeyRecord(dir, provider string) ManualKeyRecord {
	// The lock creates the directory. Without one there is no entry and nothing to wait for.
	settled := true
	if _, err := os.Stat(dir); err == nil {
		if unlock, err := lockManualKeys(dir); err == nil {
			defer unlock()
		} else {
			settled = false
		}
	}
	k, _, err := loadManualKeyChecked(dir, provider)
	record := ManualKeyRecord{Region: k.Region, InKeychain: k.Keychain}
	if (err == nil || errors.Is(err, errManualKeyUnusable)) && settled {
		record.Generation = &k.Generation
	}
	return record
}

// writeManualKeys replaces the file atomically with mode 0600 in a 0700 directory. An empty set
// removes the file.
func writeManualKeys(dir string, keys map[string]json.RawMessage) error {
	if len(keys) == 0 {
		return publishManualKeys(dir, "", keys)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return errors.New("manual key file not written")
	}
	b, err := json.Marshal(manualKeyFile{SchemaVersion: 1, Providers: keys})
	if err != nil {
		return errors.New("manual key file not written")
	}
	f, err := os.CreateTemp(dir, ".keys-*")
	if err != nil {
		return errors.New("manual key file not written")
	}
	tmp := f.Name()
	fail := func() error {
		f.Close()
		os.Remove(tmp)
		return errors.New("manual key file not written")
	}
	if err := f.Chmod(0o600); err != nil {
		return fail()
	}
	if _, err := f.Write(append(b, '\n')); err != nil {
		return fail()
	}
	if err := f.Sync(); err != nil {
		return fail()
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return errors.New("manual key file not written")
	}
	defer os.Remove(tmp)
	return publishManualKeys(dir, tmp, keys)
}

// The caller holds lockManualKeys. Publish the provider names first so a failure
// to write the record leaves the credentials intact. Restore the previous record
// if the final rename or removal fails.
func publishManualKeys(dir, tmp string, keys map[string]json.RawMessage) error {
	failure := errors.New("manual key file not written")
	record := manualKeyProvidersPath(dir)
	previous, status := readBounded(record, 4<<10)
	if status != "" && status != "missing" {
		return failure
	}
	ids := make([]string, 0, len(keys))
	for id := range keys {
		if ManualKeyProvider(id) { // an index that names an unknown provider cannot be trusted
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	names, _ := json.Marshal(ids)
	if err := os.MkdirAll(filepath.Dir(record), 0o700); err != nil { // an older file can stand without the folder
		return failure
	}
	if err := writeAtomic(record, append(names, '\n')); err != nil {
		return failure
	}
	var err error
	if tmp == "" {
		err = os.Remove(ManualKeyPath(dir))
	} else {
		err = os.Rename(tmp, ManualKeyPath(dir))
	}
	if err == nil {
		return nil
	}
	if status == "missing" {
		os.Remove(record)
	} else if writeAtomic(record, previous) != nil {
		os.Remove(record)
	}
	return failure
}

// ErrManualKeyFileUnsafe: the key file exists but is unreadable or has loose permissions. A write
// is refused so another provider's key is never dropped; the user fixes or removes the file.
var ErrManualKeyFileUnsafe = errors.New("manual key file unsafe")

// SetManualKey stores (replaces) the key for provider. The error never contains the key.
func SetManualKey(dir, provider, key, region string) error {
	k, ok := normalizeManualKey(provider, key, region)
	if !ok {
		return errors.New("manual key not accepted")
	}
	return storeManualKey(dir, provider, k)
}

// storeManualKey replaces provider's entry and drops the readings of the key before it.
func storeManualKey(dir, provider string, k ManualKey) error {
	unlock, lerr := lockManualKeys(dir)
	if lerr != nil {
		return errors.New("manual key file not written")
	}
	defer unlock()
	keys, err := loadManualKeyEntries(dir)
	if err != nil {
		// An unreadable or unsafe file may hold the other provider's key: refuse, never replace it.
		return ErrManualKeyFileUnsafe
	}
	if keys == nil {
		keys = map[string]json.RawMessage{}
	}
	// Invalidate first while holding the lock. If that fails, the earlier entry, or its absence, is still what the
	// file holds, so the app may take back the Keychain item it wrote. Writing first and undoing it could fail twice.
	if err := invalidateManualKeyReadings(dir, provider); err != nil {
		return err
	}
	// The counter alone would also move when the write below fails. The entry's own count changes with the entry,
	// and never repeats the one it replaces, also when the counter file was lost or that entry cannot be used.
	var before ManualKey
	_ = json.Unmarshal(keys[provider], &before)
	k.Generation = max(manualKeyGenerations(dir)[provider], before.Generation+1)
	entry, err := json.Marshal(k)
	if err != nil {
		return errors.New("manual key file not written")
	}
	keys[provider] = entry
	if err := writeManualKeys(dir, keys); err != nil {
		return err
	}
	// A new key is a new sign-in: the never-read count starts again.
	return resetFirstRead(dir, provider, false)
}

// manualKeyGenerationFile holds one counter per manual-key provider, bumped on every replace and remove. Refresh compares
// it at its publish; both run under lockManualKeys (a short lock, never held across a network read).
const manualKeyGenerationFile = "manual-key-generations.json"

func manualKeyGenerationPath(dir string) string {
	return filepath.Join(dir, "observed", manualKeyGenerationFile)
}

// manualKeyGenerations returns the current counters (empty when none was ever bumped).
func manualKeyGenerations(dir string) map[string]uint64 {
	out := map[string]uint64{}
	if dir == "" {
		return out
	}
	b, status := readBounded(manualKeyGenerationPath(dir), 4<<10)
	if status != "" {
		return out
	}
	_ = json.Unmarshal(b, &out)
	return out
}

// It rewrites native.json from a copy read inside the lock; a Forget cleanup filters native.json under the same lock
// (forgetTool), so an erased reading is never written back. Lock order: see lockManualKeys.
// invalidateManualKeyReadings runs under lockManualKeys (before a key is stored and before GLM is removed, after another provider is removed): it bumps the provider's generation, so any
// reading in flight or carried by a running refresh is dropped at its publish, and (OpenCode Go) removes the provider's
// cached reading, read with the previous key and possibly another account's. The request-budget reservation is kept:
// this never makes the provider due sooner.
func invalidateManualKeyReadings(dir, provider string) error {
	// The cached reading goes first and the generation is bumped after it, both inside the lock; RefreshNative takes its
	// generation snapshot and reads the cache under the same lock, so it sees either the state before this change or the
	// one after it, never a mix.
	if err := forgetReminderReads(dir, provider, "", nil); err != nil {
		return err
	}
	if provider == "opencodego" {
		// PRIV-11: the cached reading may be a store reading carrying a legacy shared-basis reference.
		if err := markOpenCodeStoreRefs(dir, openCodeStoreStampedRefs(dir), time.Now()); err != nil {
			return err
		}
	}
	// GLM keeps a reference-only entry (below). Every other provider's cached reading goes, a balance with its
	// since-top-up marks too.
	if provider != zaiVendor {
		if _, err := os.Stat(nativePath(dir)); err == nil {
			_ = filterCachedSource(nativePath(dir), "native.json", provider, false, nil)
		}
	}
	if provider == "zai" {
		if s := loadNative(dir); s != nil {
			state, _ := consent.Current()
			s.ZaiMembership = zaiMembership(dir, s, state)
			for i, e := range s.Providers {
				if e.Provider == "zai" {
					e.ReadingErasedAt = nil
					s.Providers[i] = glmReferenceOnly(e)
				}
			}
			b, _ := json.MarshalIndent(s, "", "  ")
			if err := writeGLMNativeCache(nativePath(dir), append(b, '\n')); err != nil {
				return errors.New("manual key cache not written")
			}
		}
	}
	if manualKeyChangeHook != nil {
		manualKeyChangeHook()
	}
	gens := manualKeyGenerations(dir)
	gens[provider]++
	b, _ := json.Marshal(gens)
	if err := os.MkdirAll(filepath.Dir(manualKeyGenerationPath(dir)), 0o700); err != nil {
		return errors.New("manual key generation not written")
	}
	if err := writeAtomic(manualKeyGenerationPath(dir), append(b, '\n')); err != nil {
		return errors.New("manual key generation not written")
	}
	return nil
}

func glmReferenceOnly(e nativeCacheEntry) nativeCacheEntry {
	next := e.NativeNextAttemptAt
	if next == nil && !e.ObservedAt.IsZero() {
		wait := NativeEvery
		if e.Status != "ok" {
			wait = nativeRetryAfter
		}
		deadline := e.ObservedAt.Add(wait)
		next = &deadline
	}
	erased := e.ReadingErasedAt
	if erased == nil {
		now := time.Now().UTC()
		erased = &now
	}
	return nativeCacheEntry{Provider: "zai", DetectedKeyRef: e.DetectedKeyRef, NativeNextAttemptAt: next, ReadingErasedAt: erased}
}

// writeGLMNativeCache allows the cache-write error path to be exercised without changing other writes.
var writeGLMNativeCache = writeAtomic

// manualKeyChangeHook is a test seam: it runs inside the change, between the cache removal and the generation bump.
var manualKeyChangeHook func()

// RemoveManualKey deletes the key for provider; removing an absent key succeeds.
func RemoveManualKey(dir, provider string) error {
	if !ManualKeyProvider(provider) {
		return errors.New("manual key not accepted")
	}
	unlock, lerr := lockManualKeys(dir)
	if lerr != nil {
		return errors.New("manual key file not written")
	}
	defer unlock()
	keys, err := loadManualKeyEntries(dir)
	if err != nil {
		return ErrManualKeyFileUnsafe
	}
	if _, ok := keys[provider]; !ok {
		return nil // nothing saved; an entry that cannot be used is taken out like any other
	}
	if provider == "zai" {
		if err := invalidateManualKeyReadings(dir, provider); err != nil {
			return err
		}
	}
	delete(keys, provider)
	if err := writeManualKeys(dir, keys); err != nil {
		return err
	}
	if provider == "zai" {
		return nil
	}
	return invalidateManualKeyReadings(dir, provider)
}

// Outcomes of a manual key test. Fixed words only.
const (
	ManualKeyOK          = "ok"
	ManualKeyRefused     = "key_refused" // the host does not accept this key (wrong key or wrong region)
	ManualKeyPlanLapsed  = "plan_lapsed" // the key is good but the account has no active plan
	ManualKeyNoKey       = "no_key"
	ManualKeyUnreachable = "unreachable"
	ManualKeyFailed      = "failed"
	ManualKeyNotAccepted = "not_accepted"         // the text cannot be a key, or the provider/region is unknown
	ManualKeyNotAllowed  = "not_allowed"          // reading is refused or revoked: the saved key was neither read nor sent
	ManualKeyKeychain    = "keychain_unavailable" // the app could not give the key it keeps in the Keychain
)

// fetchManualKey reads quota with a stored key, through the same official-host fetchers the
// other sources use. The host comes from the compiled region table alone.
func fetchManualKey(ctx context.Context, c *http.Client, provider string, k ManualKey, now time.Time) nativeCacheEntry {
	switch provider {
	case "zai":
		return fetchZai(ctx, c, manualKeyRegions[k.Region], k.Key, now)
	case "opencodego":
		return fetchOpenCodeGo(ctx, c, "global", k.Key, now)
	case deepseekVendor:
		e, _ := fetchDeepSeek(ctx, c, "global", k.Key, now) // the key test needs the outcome, not the money
		return e
	}
	return nativeCacheEntry{Status: "error", ErrorCode: "other", ObservedAt: now.UTC()}
}

// detectedZaiKey: the key the detected GLM source would use (the consented configuration file, else
// Z_AI_API_KEY), read on this Mac only to compare with the entered key. "" when there is none.
func detectedZaiKey(p Paths, x Selection) string {
	if g, ok := p.ReaderAccessGrant("zai"); ok && g.ConfigSource != nil {
		if g.StillValid != nil && !g.StillValid() {
			return ""
		}
		_, key, state, _ := zaiConfiguredKeyCode(*g.ConfigSource)
		if state != "" {
			return ""
		}
		return strings.TrimSpace(key)
	}
	return strings.TrimSpace(os.Getenv(x.KeyEnv))
}

// zaiKeyBasis: the identity basis of a GLM key, shared by every GLM source (nativeIdentityBasis, ZaiConfig).
const zaiKeyBasis = "api-key:zai"

// ManualKeyOtherKeyFound (owner decision 2026-11-14): a key is entered for provider and the GLM key detected
// at the latest reading is a different key. It is worked out on every call from the key saved now (its
// keyed-hash reference, looked up without writing anything) and the detected key's reference, so it follows
// Save, Remove and a change of the detected key at the next reading. Only a boolean leaves this function.
// With MODELPLAN_IDENTITY=off no reference exists and the line is not shown.
func ManualKeyOtherKeyFound(dir, provider string) bool {
	if provider != "zai" || IdentityOff() {
		return false
	}
	mk, ok := loadManualKey(dir, provider)
	if !ok {
		return false
	}
	detected, entered := "", ""
	if s := loadNative(dir); s != nil {
		for _, e := range s.Providers {
			if e.Provider == provider {
				detected = e.DetectedKeyRef
				if e.ManualKeyGeneration == manualKeyGenerations(dir)[provider] {
					entered = e.SubscriptionRef
				}
			}
		}
	}
	if mk.Keychain {
		// The key is not here to look up: its reference is the one its own last reading carries.
		return detected != "" && entered != "" && entered != detected
	}
	return detected != "" && lookupSubscription(dir, zaiKeyBasis, mk.Key) != detected
}

// manualKeyOutcome turns a reader entry into one outcome word.
func manualKeyOutcome(provider string, e nativeCacheEntry) string {
	if e.Status == "ok" {
		return ManualKeyOK
	}
	switch {
	case e.ErrorCode == "no_plan":
		// z.ai answers a working key without a Coding Plan with body code 500 (parseZai: no_plan).
		return ManualKeyPlanLapsed
	case e.ErrorCode == "http_401":
		return ManualKeyRefused
	case e.ErrorCode == "http_403" && provider == deepseekVendor:
		return ManualKeyFailed // a prepaid account has no plan that could have lapsed
	case e.ErrorCode == "http_403":
		// z.ai answers a lapsed plan with a body code (handled above) and a refused key with 401;
		// OpenCode Go answers a good key whose workspace has no Go plan with 403.
		return ManualKeyPlanLapsed
	case e.ErrorCode == "no_key":
		return ManualKeyNoKey
	case e.ErrorCode == "network" || e.ErrorCode == "timeout":
		return ManualKeyUnreachable
	}
	return ManualKeyFailed
}

// TestManualKey asks the official host once with the candidate key, without storing it.
func TestManualKey(ctx context.Context, c *http.Client, provider, key, region string, now time.Time) string {
	k, ok := normalizeManualKey(provider, key, region)
	if !ok {
		if strings.TrimSpace(key) == "" && ManualKeyProvider(provider) {
			return ManualKeyNoKey
		}
		return ManualKeyNotAccepted
	}
	if c == nil {
		c = nativeClient
	}
	client := *c
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return manualKeyOutcome(provider, fetchManualKey(ctx, &client, provider, k, now))
}

// Check under the same lock as replacement and removal, including while a change
// is between its file write and generation bump. Never hold it across a request.
func manualKeyGenerationCurrent(dir, provider string, generation uint64) bool {
	unlock, err := lockManualKeys(dir)
	if err != nil {
		return false
	}
	defer unlock()
	return manualKeyGenerations(dir)[provider] == generation
}

// A legacy file without a provider index may contain only another provider's key.
// The old connection fallback cannot authorize opening it to find out.
func manualKeyReadAllowed(dir, provider string, state consent.State, mode string) bool {
	if !pastedKeyScopeAllowed(provider, state, mode) {
		return false
	}
	if state.ScopeDecided(provider, consent.ExplicitKey) {
		return true
	}
	_, err := recordedManualKeyProviders(dir)
	return err == nil
}

// TestStoredManualKey tests the key already saved for provider, in the file or in the app's Keychain item
// (askApp, nil when no app is there). It is a use of a saved key, so the key's own scope decides: it is
// asked live before the key is read, again after it was read, and at the dispatch.
func TestStoredManualKey(ctx context.Context, c *http.Client, dir, provider string, now time.Time, askApp func(context.Context, string) (key, status string)) string {
	allowed := func() bool {
		state, mode := consent.Current()
		return manualKeyReadAllowed(dir, provider, state, mode)
	}
	if !allowed() {
		if _, err := os.Lstat(ManualKeyPath(dir)); errors.Is(err, os.ErrNotExist) {
			return ManualKeyNoKey
		}
		return ManualKeyNotAllowed
	}
	unlock, err := lockManualKeys(dir)
	if err != nil {
		return ManualKeyFailed
	}
	k, ok := loadManualKey(dir, provider)
	generation := manualKeyGenerations(dir)[provider]
	unlock()
	if !ok {
		return ManualKeyNoKey
	}
	if k.Keychain && askApp == nil {
		return ManualKeyFailed
	}
	k, code := manualKeyForRead(ctx, Paths{ManualKeychain: askApp}, provider, k)
	if !allowed() {
		return ManualKeyNotAllowed
	}
	switch code {
	case "":
	case manualKeychainCode, manualKeyUnconfirmedCode, manualKeyRemovalCode: // the app supplies the specific reason
		return ManualKeyKeychain
	default:
		return ManualKeyFailed
	}
	current := func() bool {
		return manualKeyGenerationCurrent(dir, provider, generation)
	}
	outcome := TestManualKey(readers.WithLiveAdmission(ctx, func() bool {
		return current() && allowed()
	}), c, provider, k.Key, k.Region, now)
	if outcome != ManualKeyOK && !allowed() {
		return ManualKeyNotAllowed
	}
	if !current() {
		return ManualKeyFailed
	}
	if outcome == ManualKeyOK {
		acceptStoredManualKey(dir, provider, generation)
	}
	return outcome
}
