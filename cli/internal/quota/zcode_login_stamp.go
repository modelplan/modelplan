// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
)

// ZCode sign-in generation (owner build-6 #1, review macrev2-1284-1/-2/-4).
//
// Invariant: a retained ZCode reading is dropped only when the signed-in account changes.
//
// The account is decided the way Token Monitor decides it (zcodeDiscovery.js storedProfileIdentity
// and the credential it then selects; limits.js keys an account by its credential, here by the
// JWT's subject instead so the token itself never enters anything): the selected family and
// provider entry, the stored profile's identity, a Start Plan JWT's subject, and the plaintext
// mirror only where the read itself would use it. Nothing else counts: not telemetry-state.json,
// not modification times, not other provider entries, not a reseal of the same value with a new
// nonce, not a refreshed token with the same subject.
//
// A 3.11-3.18 (enc:v1) store opens with ZCode's machine secret, so the identity is resolved here,
// in memory. A 3.19+ Keychain-bound (enc:v2:os) store opens only inside a read; that read records
// which sealed values named which account (zcodeRememberSeal), and the projection looks them up.
// Sealed values the projection has not seen resolved are "unresolved": the previous reading is
// held back (never shown for a possibly different account) until the next read settles it.
//
// Everything persisted or emitted is an HMAC under the installation key (readerHash). When that key
// is not available yet the stamp is "" and the route is skipped for this projection (never an
// unkeyed digest, never memoized). A file that exists but cannot be read or parsed (ZCode writing
// it) keeps the last stamp.

// zcodeStampFiles decide the selected account. telemetry-state.json is deliberately absent.
var zcodeStampFiles = []string{"setting.json", "config.json", "credentials.json"}

const zcodeUnresolved = "unresolved:"

type zcodeStampMemoEntry struct{ meta, stamp, seal string }

// zcodeStampMemo: per cache and folder, the last stamp and the file metadata it was computed for.
var zcodeStampMemo sync.Map

// zcodeLoginStamp is the account part of the sign-in route's generation; "" when it cannot be
// keyed now.
func zcodeLoginStamp(cache, dir string) string {
	stamp, _ := zcodeLoginStampSeal(cache, dir, nil)
	return stamp
}

// zcodeStampWithdrawn is the seal zcodeLoginStampSeal returns when admit refused: the saved-login
// grant (or its Keychain choice) was withdrawn after the caller captured it. Nothing was opened.
const zcodeStampWithdrawn = "withdrawn"

// zcodeMemoStamp is the account stamp the projection last computed for exactly the sign-in files'
// current metadata, or "" when it has not looked at them yet. It opens no sign-in file (D632
// activity binding).
func zcodeMemoStamp(cache, dir string) string {
	m, ok := zcodeStampMemo.Load(cache + "\x00" + dir)
	if !ok {
		return ""
	}
	if last := m.(zcodeStampMemoEntry); last.meta == zcodeLoginMeta(dir) {
		return last.stamp
	}
	return ""
}

// zcodeLoginStampSeal also returns the keyed seal: the stored values as they are, which a read in
// flight checks to know that nothing it opened was replaced meanwhile.
//
// PRIV-07: admit is the live saved-login admission (scope and Keychain choice, read from the
// consent store now, not from the caller's captured state). It is asked before each of ZCode's
// sign-in files is opened and before any derived stamp is written, so an operation that captured
// the grant before a withdrawal never opens the files or writes a stamp after it. nil admits
// (tests and callers that hold no grant-bound projection).
func zcodeLoginStampSeal(cache, dir string, admit func() bool) (stamp, seal string) {
	meta := zcodeLoginMeta(dir)
	key := cache + "\x00" + dir
	var last zcodeStampMemoEntry
	if m, ok := zcodeStampMemo.Load(key); ok {
		last = m.(zcodeStampMemoEntry)
		if last.meta == meta {
			// A warm memo opens nothing, but a stale projection still must not select the route.
			if admit != nil && !admit() {
				return "", zcodeStampWithdrawn
			}
			return last.stamp, last.seal
		}
	}
	in, transient, refused := zcodeStampInputs(dir, admit)
	if refused {
		return "", zcodeStampWithdrawn
	}
	if transient {
		if last.stamp == "" {
			last.stamp = zcodeLastStamp(cache, dir)
		}
		// Mid-write: keep the last stamp; do not memoize, the next projection looks again.
		return last.stamp, "transient"
	}
	seal = zcodeKeyed(cache, "zcode-login-seal", in.sealKey())
	if seal == "" {
		return "", ""
	}
	switch {
	case in.material != "":
		stamp = zcodeKeyed(cache, "zcode-login-stamp", in.material)
	default:
		stamp = zcodeSealStamp(cache, seal)
		if stamp == "" {
			stamp = zcodeUnresolved + seal
		}
	}
	if stamp == "" {
		return "", ""
	}
	if strings.HasPrefix(stamp, zcodeUnresolved) {
		// Nothing derived is written for an unresolved stamp; only the route needs the live grant.
		if admit != nil && !admit() {
			return "", zcodeStampWithdrawn
		}
	} else {
		// A04: the derived stamp commits under the consent fence, which asks admit again.
		switch zcodeSaveLastStamp(cache, dir, stamp, admit) {
		case zcodeCommitWithdrawn:
			return "", zcodeStampWithdrawn
		case zcodeCommitFailed:
			// Not persisted (lock busy, a read-only process with nothing to lock, or the save itself
			// failed, macrevb-1624-1): the stamp is
			// still right for this projection, but it is not memoized, so the next one writes it.
			return stamp, seal
		}
	}
	zcodeStampMemo.Store(key, zcodeStampMemoEntry{meta: meta, stamp: stamp, seal: seal})
	return stamp, seal
}

// zcodeLoginMeta: size, modification time and mode of the files the stamp reads; a cache key only.
func zcodeLoginMeta(dir string) string {
	var meta strings.Builder
	for _, name := range zcodeStampFiles {
		if fi, err := os.Lstat(filepath.Join(dir, name)); err == nil {
			meta.WriteString(strconv.FormatInt(fi.Size(), 10) + "." + strconv.FormatInt(fi.ModTime().UnixNano(), 10) + "." + strconv.FormatUint(uint64(fi.Mode()), 10))
		}
		meta.WriteByte(':')
	}
	meta.WriteString(strconv.FormatBool(detect.ZCodeKeychainMarkerPresent(dir)))
	return meta.String()
}

// zcodeStampInput holds, in memory only, what decides the account. material is set when the account
// is resolved (or the folder names no account); otherwise only the sealed values are known.
type zcodeStampInput struct {
	state    string // the selection's own refusal, or a missing file
	sel      zcodeSelected
	format   string
	sealed   [2]string // the stored profile and the Start Plan JWT, still sealed
	material string
}

func (in zcodeStampInput) sealKey() string {
	b, _ := json.Marshal(map[string]any{"state": in.state, "family": in.sel.family, "provider": in.sel.providerID, "kind": in.sel.kind,
		"mirror": in.sel.provider.Options.APIKey, "format": in.format, "sealed": in.sealed})
	return string(b)
}

// zcodeStampInputs reads the three files. transient: one exists but cannot be read or parsed.
// refused: admit withdrew the grant before a file (or ZCode's machine secret) was opened.
func zcodeStampInputs(dir string, admit func() bool) (in zcodeStampInput, transient, refused bool) {
	read := func(name string, into any) (present, transient bool) {
		if admit != nil && !admit() {
			refused = true
			return false, false
		}
		b, err := zcodeLoginRead(filepath.Join(dir, name))
		if err != nil {
			if errorCode(err) == "file_missing" {
				return false, false
			}
			return false, true
		}
		if json.Unmarshal(b, into) != nil {
			return false, true
		}
		return true, false
	}
	var settings zcodeSettings
	var registry struct {
		Provider map[string]zcodeProvider `json:"provider"`
	}
	var store map[string]any
	for _, f := range []struct {
		name string
		into any
	}{{"setting.json", &settings}, {"config.json", &registry}, {"credentials.json", &store}} {
		present, transient := read(f.name, f.into)
		if refused {
			return in, false, true
		}
		if transient {
			return in, true, false
		}
		if !present && f.name != "credentials.json" {
			in.state = "missing:" + f.name
		}
	}
	if in.state == "" {
		in.sel, in.state = zcodeSelect(settings, registry.Provider)
	}
	if in.state != "" {
		in.material = zcodeMaterial(map[string]any{"state": in.state})
		return in, false, false
	}
	in.format = zcodeStoreFormat(detect.ZCodeKeychainMarkerPresent(dir), store)
	in.sealed[0], _ = store["oauth:"+in.sel.family+":user_info"].(string)
	in.sealed[1], _ = store["zcodejwttoken"].(string)
	switch in.format {
	case "unsupported":
		in.material = zcodeMaterial(map[string]any{"state": "unsupported_login"})
	case "os":
		// Opens only inside a read (Keychain); resolved through zcodeRememberSeal.
	default:
		if admit != nil && !admit() {
			return in, false, true
		}
		secret := zcodeCredentialSecret()
		in.material, _ = zcodeAccountMaterial(in.sel, in.format, store, func(v string) string { return zcodeDecrypt(v, secret) })
	}
	return in, false, false
}

// zcodeAccountMaterial names the account the read would use, in memory only. It follows
// readZCodeLogin's choice of credential, without its time checks. identified is true when a
// non-secret identity names the account (the stored profile's identity or a Start Plan JWT's
// subject), false when only the plaintext key mirror does: then the material may separate
// generations but is never the basis of a subscription reference (D632, review ZC-3).
func zcodeAccountMaterial(sel zcodeSelected, format string, store map[string]any, open func(string) string) (material string, identified bool) {
	identity := ""
	if store != nil {
		identity = zcodeIdentity(store, open, sel.family)
	}
	mirror := strings.TrimSpace(sel.provider.Options.APIKey)
	subject, useMirror := "", false
	if sel.start {
		raw, _ := store["zcodejwttoken"].(string)
		token := open(raw)
		subject = zcodeJWTSubject(token)
		useMirror = token == "" && identity == "" && format != "os"
	} else {
		useMirror = identity == "" && format != "os"
	}
	if !useMirror {
		mirror = ""
	}
	return zcodeMaterial(map[string]any{"family": sel.family, "provider": sel.providerID, "kind": sel.kind,
		"identity": identity, "subject": subject, "mirror": mirror}), identity != "" || subject != ""
}

func zcodeMaterial(v map[string]any) string {
	b, _ := json.Marshal(v) // map keys sort: equal content, equal bytes
	return string(b)
}

// zcodeJWTSubject: the token's sub claim, "" when it is not a JWT or has none. Only the subject is
// used; the token is never hashed or kept.
func zcodeJWTSubject(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return ""
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return ""
	}
	var claims struct {
		Sub any `json:"sub"`
	}
	if json.Unmarshal(payload, &claims) != nil {
		return ""
	}
	switch v := claims.Sub.(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	return ""
}

// zcodeKeyed is readerHash, given a moment if the installation key is being created; "" otherwise.
var zcodeKeyed = func(cache, domain, value string) string {
	for i := 0; i < 5; i++ {
		if h := readerHash(cache, domain, value); h != "" || cache == "" {
			return h
		}
		time.Sleep(40 * time.Millisecond)
	}
	return ""
}

// ---- Seals a read resolved, and the last stamp (observed/zcode-login.json; keyed hashes only).

type zcodeStampFile struct {
	Seals   []struct{ Seal, Stamp string } `json:"seals"`
	Last    string                         `json:"last,omitempty"`
	LastDir string                         `json:"lastDir,omitempty"` // keyed hash of the data directory Last came from
}

const zcodeSealsKept = 8

var zcodeStampFileMu sync.Mutex

// zcodeStampBeforeCommit is a test seam: it runs after a stamp write passed the caller's admission
// checks and before zcodeStampCommit takes the consent fence.
var zcodeStampBeforeCommit = func() {}

type zcodeCommitResult int

const (
	zcodeCommitted zcodeCommitResult = iota
	zcodeCommitWithdrawn
	zcodeCommitFailed
)

// zcodeStampCommit persists something derived from ZCode's sign-in files (the last stamp or a
// resolved seal) for a grant-bound caller (A04, follow-up to PRIV-07).
//
// Invariant: once a withdrawal of the saved-login scope (or its Keychain choice) commits in any
// process, nothing derived under the old grant is written.
//
// write runs inside consent.Publish: the consent publication lock serializes it with every consent
// commit, in this process and others, and admit (the live admission) is asked again inside that
// lock, right before the write. A withdrawal that lands after the caller's earlier admit checks
// either commits first (admit refuses inside the lock) or waits until the write is done (the write
// was admitted before the withdrawal, like any reading published under the same lock). Publish compares the store against
// the fence read just before locking; a consent commit in between, for any scope, returns
// ErrChanged and the commit is tried again against the new store, where admit decides.
//
// Lock order: the consent publication lock, then zcodeStampFileMu. Nothing holds zcodeStampFileMu
// while taking the consent lock, and consent commits (and their cleanup hooks, EraseScope) never
// take zcodeStampFileMu, so the two cannot deadlock. nil admit (no grant-bound projection) writes
// under zcodeStampFileMu alone, as before.
func zcodeStampCommit(admit func() bool, write func() error) zcodeCommitResult {
	zcodeStampBeforeCommit()
	if admit == nil {
		zcodeStampFileMu.Lock()
		defer zcodeStampFileMu.Unlock()
		if write() != nil {
			return zcodeCommitFailed
		}
		return zcodeCommitted
	}
	for attempt := 0; attempt < 3; attempt++ {
		withdrawn, writeFailed := false, false
		current, _ := consent.Current()
		err := consent.Publish(current.Fence(), func() error {
			if !admit() {
				withdrawn = true
				return nil
			}
			zcodeStampFileMu.Lock()
			defer zcodeStampFileMu.Unlock()
			if err := write(); err != nil {
				writeFailed = true
				return err
			}
			return nil
		})
		switch {
		case withdrawn:
			return zcodeCommitWithdrawn
		case writeFailed:
			// macrevb-1624-1: the save itself failed; nothing is persisted, so it is not a commit.
			return zcodeCommitFailed
		case err == nil:
			return zcodeCommitted
		case !errors.Is(err, consent.ErrChanged):
			// Busy or not lockable: nothing was written; report a withdrawal if that is what it is.
			if !admit() {
				return zcodeCommitWithdrawn
			}
			return zcodeCommitFailed
		}
	}
	if !admit() {
		return zcodeCommitWithdrawn
	}
	return zcodeCommitFailed
}

func zcodeStampPath(cache string) string { return filepath.Join(cache, "observed", "zcode-login.json") }

func loadZCodeStampFile(cache string) zcodeStampFile {
	var f zcodeStampFile
	if b, status := readBounded(zcodeStampPath(cache), 64<<10); status == "" {
		_ = json.Unmarshal(b, &f)
	}
	return f
}

func saveZCodeStampFile(cache string, f zcodeStampFile) error {
	// Publication can hold a shared lock in read-only mode. Both stamp and seal
	// writes also need a writable cache lock, which read-only processes cannot take.
	path := zcodeStampPath(cache)
	unlock, ok := consent.TryCacheLock(path + ".lock")
	if !ok {
		return consent.ErrBusy
	}
	defer unlock()
	b, _ := json.Marshal(f)
	return writeAtomic(path, append(b, '\n'))
}

func zcodeSealStamp(cache, seal string) string {
	for _, s := range loadZCodeStampFile(cache).Seals {
		if s.Seal == seal {
			return s.Stamp
		}
	}
	return ""
}

// zcodeDirKey: the resolved data directory as a keyed hash; a path is never stored.
func zcodeDirKey(cache, dir string) string {
	return lookupReaderHash(cache, "zcode-login-dir", dir)
}

// zcodeLastStamp: the last resolved stamp, only for the data directory it came from.
func zcodeLastStamp(cache, dir string) string {
	f := loadZCodeStampFile(cache)
	if f.Last == "" || f.LastDir == "" || f.LastDir != zcodeDirKey(cache, dir) {
		return ""
	}
	return f.Last
}

// zcodeSaveLastStamp records the last resolved stamp through zcodeStampCommit (admit: see there).
func zcodeSaveLastStamp(cache, dir, stamp string, admit func() bool) zcodeCommitResult {
	if cache == "" || zcodeLastStamp(cache, dir) == stamp {
		// Nothing to write (unchanged: no write and no lock, so no watcher wake-up, G3-147).
		if admit != nil && !admit() {
			return zcodeCommitWithdrawn
		}
		return zcodeCommitted
	}
	dirKey := zcodeDirKey(cache, dir)
	if dirKey == "" {
		return zcodeCommitFailed
	}
	return zcodeStampCommit(admit, func() error {
		f := loadZCodeStampFile(cache)
		if f.Last == stamp && f.LastDir == dirKey {
			return nil
		}
		f.Last, f.LastDir = stamp, dirKey
		return saveZCodeStampFile(cache, f)
	})
}

// zcodeRememberSeal records, after a read opened the store, which account its sealed values name.
// The projection then resolves the same sealed values to the same stamp without opening anything.
// It returns the keyed stamp and seal of what the read opened ("" without the installation key).
// PRIV-07: admit (the live saved-login admission, nil admits) fences the write: a read that
// finishes after a withdrawal records nothing derived from the files it opened.
func zcodeRememberSeal(cache, dir string, sel zcodeSelected, format string, store map[string]any, material string, admit func() bool) (string, string) {
	if cache == "" || admit != nil && !admit() {
		return "", ""
	}
	in := zcodeStampInput{sel: sel, format: format}
	in.sealed[0], _ = store["oauth:"+sel.family+":user_info"].(string)
	in.sealed[1], _ = store["zcodejwttoken"].(string)
	seal := zcodeKeyed(cache, "zcode-login-seal", in.sealKey())
	stamp := zcodeKeyed(cache, "zcode-login-stamp", material)
	dirKey := zcodeDirKey(cache, dir)
	if seal == "" || stamp == "" || dirKey == "" {
		return "", ""
	}
	// A04: the seal commits under the consent fence, which asks admit again right before the write.
	if zcodeStampCommit(admit, func() error {
		f := loadZCodeStampFile(cache)
		kept := f.Seals[:0]
		for _, s := range f.Seals {
			if s.Seal != seal {
				kept = append(kept, s)
			}
		}
		f.Seals = append(kept, struct{ Seal, Stamp string }{seal, stamp})
		if len(f.Seals) > zcodeSealsKept {
			f.Seals = f.Seals[len(f.Seals)-zcodeSealsKept:]
		}
		f.Last, f.LastDir = stamp, dirKey
		return saveZCodeStampFile(cache, f)
	}) != zcodeCommitted {
		return "", ""
	}
	zcodeStampMemo.Delete(cache + "\x00" + dir)
	return stamp, seal
}
