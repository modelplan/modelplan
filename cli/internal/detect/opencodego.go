// SPDX-License-Identifier: MIT
package detect

import (
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite" // pure Go; read-only, query-only open
)

// OpenCode Go subscription evidence (G3-105, owner decision D230, 2026-11-13). Finding OpenCode says
// nothing about an OpenCode Go subscription; an "opencode-go" entry in OpenCode's own key store does.
// This checks that the entry EXISTS and nothing else: the SQLite query selects no value column, and
// auth.json is scanned for its top-level key names only; every value byte is skipped, never copied,
// and the read buffer is zeroed before returning. Nothing is stored, logged or sent.

// OpenCodeGoScope is the account-usage path that only an OpenCode Go subscription can serve.
const OpenCodeGoScope = "opencodego.account_usage.api_key"

// OpenCodeGoStoreScope (D529) reads the OpenCode Go key from OpenCode's own store after its own consent.
// Its fact is detected only when that store has an opencode-go entry (an OPENCODE_API_KEY alone is not).
const OpenCodeGoStoreScope = "opencodego.account_usage.opencode_store"

const (
	SubscriptionFound    = "found"
	SubscriptionNotFound = "not-found"
)

// The consent package's scope id; detect does not import it.
const antigravityRuntimeScope = "antigravity.runtime_usage"

// UndetectedScopes lists the tool's paths whose own evidence is missing although the tool is
// detected (OpenCode installed, no OpenCode Go key): consent facts report them as not detected.
func (t Tool) UndetectedScopes() []string {
	if t.historyOnly {
		return []string{antigravityRuntimeScope}
	}
	if t.ProviderID == "opencodego" && t.Detected {
		var out []string
		if t.Subscription == SubscriptionNotFound {
			out = append(out, OpenCodeGoScope)
		}
		if !t.openCodeGoStore {
			out = append(out, OpenCodeGoStoreScope)
		}
		return out
	}
	if t.ProviderID == "zai" && t.Detected && !t.zcodeLogin {
		return []string{ZaiSavedLoginScope}
	}
	return nil
}

// OpenCodeDataDir resolves the directory shared by the database and legacy file.
func (e Env) OpenCodeDataDir() string {
	if filepath.IsAbs(e.DataHome) {
		return filepath.Join(e.DataHome, "opencode")
	}
	if e.Home == "" {
		return ""
	}
	return filepath.Join(e.Home, ".local", "share", "opencode")
}

// OpenCodeStoreState distinguishes a confirmed absence from a failed inspection.
type OpenCodeStoreState int

const (
	OpenCodeStoreUnknown OpenCodeStoreState = iota
	OpenCodeStoreAbsent
	OpenCodeStoreUsable
)

// OpenCodeGoDatabase resolves the selected database without following a link at its path.
func (e Env) OpenCodeGoDatabase() (string, OpenCodeStoreState) {
	dir := e.OpenCodeDataDir()
	if dir == "" {
		return "", OpenCodeStoreUnknown
	}
	db := filepath.Join(dir, "opencode.db")
	switch {
	case e.OpenCodeDB == ":memory:":
		return "", OpenCodeStoreAbsent
	case filepath.IsAbs(e.OpenCodeDB):
		db = e.OpenCodeDB
	case e.OpenCodeDB != "":
		db = filepath.Join(dir, e.OpenCodeDB)
	}
	info, err := os.Lstat(db)
	if os.IsNotExist(err) {
		return "", OpenCodeStoreAbsent
	}
	if err != nil || !info.Mode().IsRegular() {
		return "", OpenCodeStoreUnknown
	}
	return db, OpenCodeStoreUsable
}

// OpenCodeCredentialTable checks whether the modern store owns the answer, even after sign-out.
func OpenCodeCredentialTable(db *sql.DB) OpenCodeStoreState {
	var exists bool
	err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credential')`).Scan(&exists)
	if err != nil {
		return OpenCodeStoreUnknown
	}
	if !exists {
		return OpenCodeStoreAbsent
	}
	return OpenCodeStoreUsable
}

// OpenCodeGoStorePresent checks for an active entry, or just a possible store
// file when the caller is limited to filesystem metadata.
func (e Env) OpenCodeGoStorePresent() bool {
	if e.OpenCodeStoreEvidence != nil {
		return *e.OpenCodeStoreEvidence
	}
	db, state := e.OpenCodeGoDatabase()
	if state == OpenCodeStoreUnknown {
		return false
	}
	auth := filepath.Join(e.OpenCodeDataDir(), "auth.json")
	if e.OpenCodeStoreFilesOnly {
		if state == OpenCodeStoreUsable {
			return true
		}
		info, err := os.Lstat(auth)
		return err == nil && info.Mode().IsRegular()
	}
	if OpenCodeStoreProbeHook != nil {
		OpenCodeStoreProbeHook()
	}
	if state == OpenCodeStoreUsable {
		found, result := openCodeDBHasGoEntry(db)
		if result != OpenCodeStoreAbsent {
			return found
		}
	}
	return authFileHasKey(auth, "opencode-go")
}

// OpenCodeStoreProbeHook counts entry probes that can open a credential store in tests.
var OpenCodeStoreProbeHook func()

// OpenCodeDBCopyHook, when set (tests only), runs after the database file is copied and before its sidecars are.
var OpenCodeDBCopyHook func()

// openCodeDBCopyPrefix names ModelPlan's private copies of OpenCode's database in the temporary directory.
const openCodeDBCopyPrefix = "modelplan-opencode-"

// openCodeDBCopyAttempts bounds the copies tried while OpenCode keeps changing its files (macrevb-1388-10).
const openCodeDBCopyAttempts = 3

// openCodeDBCopyOwnerFile is the lock file in each private copy directory. The owning process creates it before it
// copies anything and holds an exclusive lock on it until the directory is removed; the system drops the lock when the
// process ends, however it ends, so a free lock means the owner is gone (macrevb-1388-9, round 4).
const openCodeDBCopyOwnerFile = ".owner"

// OpenCodeDBRemoveHook, when set (tests only), runs before each entry of a copy directory is removed.
var OpenCodeDBRemoveHook func(path string)

// openCodeDBCopyStart identifies this process run in the names of its copy directories, with its pid.
var openCodeDBCopyStart = time.Now().UnixNano()

// WithOpenCodeDBCopy opens OpenCode's database to read the credential value, and is used only after the saved-key
// scope is granted (D529; existence detection uses the no-copy probe openCodeDBHasGoEntry instead, macrevb-1388-9).
// The database and its -wal are copied into a new private temporary directory (0700), the copy is opened read-only
// and query-only, read is called, and the directory is removed afterwards, also on error. Nothing is ever opened for
// writing, created or changed in OpenCode's own directory (macrevb-1388-1).
//
// The copy is consistent (macrevb-1388-10): the database and the -wal are stat'ed (existence, size, mtime, inode)
// before and after copying; if anything changed (for example OpenCode closed its last connection between the two
// copies, checkpointed a newer credential into the database and removed the WAL), the copy is discarded and taken
// again, up to three times; after that ok is false and no credential is read (fail closed).
// OpenCode's -shm is not copied: it is only an index of the WAL, which SQLite rebuilds from the copied -wal, and an
// index taken at a different moment than the WAL could hide committed frames. ok is false when no consistent copy
// could be made or opened.
func WithOpenCodeDBCopy(path string, read func(*sql.DB) error) (ok bool, err error) {
	if fi, err := os.Lstat(path); err != nil || !fi.Mode().IsRegular() {
		return false, nil
	}
	RemoveStaleOpenCodeDBCopies(time.Now()) // every read also clears copies whose owner process is gone
	for attempt := 0; attempt < openCodeDBCopyAttempts; attempt++ {
		dir, release, consistent := copyOpenCodeDB(path)
		if dir == "" {
			return false, nil
		}
		if !consistent {
			removeOpenCodeCopyDir(dir)
			release()
			continue
		}
		ok, err := readOpenCodeDBCopy(filepath.Join(dir, "opencode.db"), read)
		removeOpenCodeCopyDir(dir)
		release()
		return ok, err
	}
	return false, nil
}

// copyOpenCodeDB copies path and its -wal into a new private directory named after this process (pid and start
// stamp) and holds the directory's owner lock while it exists; the caller removes the directory, then calls release.
// dir is "" when nothing could be copied (the directory is already removed and released); consistent is false when
// either file changed while it was copied.
func copyOpenCodeDB(path string) (dir string, release func(), consistent bool) {
	dbBefore, walBefore := statOpenCodeFile(path), statOpenCodeFile(path+"-wal")
	if !dbBefore.exists || dbBefore.err || walBefore.err {
		return "", nil, false
	}
	// The owner lock is held before any credential byte is copied. A directory without its marker is an orphan to any
	// cleanup, so one that removed this directory before the marker existed makes the lock fail: try a new directory.
	var unlock func()
	for try := 0; try < openCodeDBCopyAttempts && unlock == nil; try++ {
		d, err := os.MkdirTemp("", fmt.Sprintf("%s%d-%d-", openCodeDBCopyPrefix, os.Getpid(), openCodeDBCopyStart))
		if err != nil {
			return "", nil, false
		}
		u, held, err := lockOpenCodeCopyOwner(filepath.Join(d, openCodeDBCopyOwnerFile), true)
		if err != nil || !held {
			removeOpenCodeCopyDir(d)
			continue
		}
		dir, unlock = d, u
	}
	if unlock == nil {
		return "", nil, false
	}
	release = unlock
	fail := func() (string, func(), bool) { removeOpenCodeCopyDir(dir); release(); return "", nil, false }
	if err := os.Chmod(dir, 0o700); err != nil {
		return fail()
	}
	copyPath := filepath.Join(dir, "opencode.db")
	copied, err := copyRegular(path, copyPath)
	if err != nil {
		return fail()
	}
	if OpenCodeDBCopyHook != nil {
		OpenCodeDBCopyHook()
	}
	if !copied {
		return dir, release, false // removed while copying: changed, try again
	}
	if _, err := copyRegular(path+"-wal", copyPath+"-wal"); err != nil {
		return dir, release, false
	}
	same := dbBefore.same(statOpenCodeFile(path)) && walBefore.same(statOpenCodeFile(path+"-wal"))
	return dir, release, same
}

func readOpenCodeDBCopy(copyPath string, read func(*sql.DB) error) (bool, error) {
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(copyPath), RawQuery: "mode=ro&_pragma=query_only(1)&_pragma=trusted_schema(0)&_pragma=busy_timeout(100)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return false, nil
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	return true, read(db)
}

// openCodeFileStat is what the copy compares before and after: existence, size, modification time and identity.
type openCodeFileStat struct {
	exists, err bool
	fi          os.FileInfo
}

func statOpenCodeFile(path string) openCodeFileStat {
	fi, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return openCodeFileStat{}
	}
	if err != nil || !fi.Mode().IsRegular() {
		return openCodeFileStat{err: true}
	}
	return openCodeFileStat{exists: true, fi: fi}
}

func (a openCodeFileStat) same(b openCodeFileStat) bool {
	if a.err || b.err || a.exists != b.exists {
		return false
	}
	if !a.exists {
		return true
	}
	return a.fi.Size() == b.fi.Size() && a.fi.ModTime().Equal(b.fi.ModTime()) && os.SameFile(a.fi, b.fi)
}

// RemoveStaleOpenCodeDBCopies removes private copies of OpenCode's database whose owner process is gone, whatever
// their age (macrevb-1388-9, round 4): a process that ended between copying and its own cleanup. It runs at startup
// and before every read. Each copy directory is named modelplan-opencode-<pid>-<start>-* and holds an owner lock for
// as long as its process is reading; a directory whose lock can be taken has no live owner and is removed while the
// lock is held, a directory without a marker is an orphan and removed, and a live reader's directory (lock held, in
// this or another process) is never touched. Pid reuse
// cannot keep an orphan alive: the lock, not the pid, decides. Symbolic links are never followed or removed.
func RemoveStaleOpenCodeDBCopies(now time.Time) {
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), openCodeDBCopyPrefix+"*"))
	for _, m := range matches {
		fi, err := os.Lstat(m)
		if err != nil || !fi.IsDir() {
			continue
		}
		owner := filepath.Join(m, openCodeDBCopyOwnerFile)
		if ofi, err := os.Lstat(owner); os.IsNotExist(err) {
			removeOpenCodeCopyDir(m) // no marker: an orphan (a removal interrupted after its marker), never a fresh copy
			continue
		} else if err != nil || !ofi.Mode().IsRegular() {
			continue
		}
		unlock, gone, err := lockOpenCodeCopyOwner(owner, false)
		if err != nil || !gone {
			continue // a live reader holds it
		}
		removeOpenCodeCopyDir(m)
		unlock()
	}
}

// removeOpenCodeCopyDir removes a copy directory in an order a kill cannot turn into a retained copy (macrevb-1388-9,
// round 5): the database copy and its sidecars first, the owner marker last, then the empty directory. Interrupted
// at any point, the directory still has its marker (free once its process is gone) or has nothing left but the marker
// or itself, and the next startup or read removes it.
func removeOpenCodeCopyDir(dir string) {
	owner := filepath.Join(dir, openCodeDBCopyOwnerFile)
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if e.Name() == openCodeDBCopyOwnerFile {
			continue
		}
		p := filepath.Join(dir, e.Name())
		if OpenCodeDBRemoveHook != nil {
			OpenCodeDBRemoveHook(p)
		}
		os.RemoveAll(p)
	}
	if OpenCodeDBRemoveHook != nil {
		OpenCodeDBRemoveHook(owner)
	}
	os.Remove(owner)
	os.Remove(dir)
}

// copyRegular copies src (opened read-only, a regular file only) to a new 0600 dst. A missing src is not copied
// and not an error.
func copyRegular(src, dst string) (bool, error) {
	fi, err := os.Lstat(src)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil || !fi.Mode().IsRegular() {
		return false, errors.New("not a regular file")
	}
	in, err := os.Open(src)
	if os.IsNotExist(err) {
		return false, nil // removed between the check and the open
	}
	if err != nil {
		return false, err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return false, err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return false, err
	}
	return true, out.Close()
}

// openCodeDBHasGoEntry asks only whether an active opencode-go credential row exists (D230 existence detection),
// before any saved-key scope is granted, so it never copies the database (macrevb-1388-9): OpenCode's file is
// opened in place with immutable=1 and mode=ro, which takes no lock and opens no -wal or -shm, so nothing in
// OpenCode's directory is created or changed, and the query selects no value column. A row committed only in
// OpenCode's live WAL is seen once OpenCode checkpoints it (at the latest when it closes the database); a torn
// read while OpenCode writes fails closed (not found until the next detection).
func openCodeDBHasGoEntry(path string) (bool, OpenCodeStoreState) {
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=ro&immutable=1&_pragma=query_only(1)&_pragma=trusted_schema(0)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return false, OpenCodeStoreUnknown
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if state := OpenCodeCredentialTable(db); state != OpenCodeStoreUsable {
		return false, state
	}
	exists := 0
	err = db.QueryRow(`SELECT EXISTS(SELECT 1 FROM credential WHERE active = 1 AND integration_id = 'opencode-go')`).Scan(&exists)
	if err != nil {
		return false, OpenCodeStoreUnknown
	}
	return exists == 1, OpenCodeStoreUsable
}

// authFileHasKey reads at most 64 KiB, reports whether the top-level object has the key, and zeroes
// the buffer before returning.
func authFileHasKey(path, key string) bool {
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > 64<<10 {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	buf := make([]byte, 64<<10+1)
	n, _ := io.ReadFull(f, buf)
	defer clear(buf)
	if n > 64<<10 {
		return false
	}
	found := false
	topLevelKeys(buf[:n], func(k []byte) { found = found || string(k) == key })
	return found
}

// topLevelKeys calls visit with each key of the top-level JSON object. Values (strings, numbers,
// objects, arrays) are stepped over byte by byte and never copied or handed out. Malformed input
// stops the scan.
func topLevelKeys(b []byte, visit func([]byte)) {
	i := skipSpace(b, 0)
	if i >= len(b) || b[i] != '{' {
		return
	}
	i++
	for {
		i = skipSpace(b, i)
		if i < len(b) && b[i] == '}' {
			return
		}
		if i >= len(b) || b[i] != '"' {
			return
		}
		end, ok := stringEnd(b, i)
		if !ok {
			return
		}
		name := b[i+1 : end]
		i = skipSpace(b, end+1)
		if i >= len(b) || b[i] != ':' {
			return
		}
		if i, ok = skipValue(b, skipSpace(b, i+1)); !ok {
			return
		}
		visit(name) // only a key whose value was complete
		i = skipSpace(b, i)
		if i < len(b) && b[i] == ',' {
			i++
			continue
		}
		return
	}
}

func skipSpace(b []byte, i int) int {
	for i < len(b) && (b[i] == ' ' || b[i] == '\t' || b[i] == '\n' || b[i] == '\r') {
		i++
	}
	return i
}

// stringEnd returns the index of the closing quote of the string starting at b[i] == '"'.
func stringEnd(b []byte, i int) (int, bool) {
	for j := i + 1; j < len(b); j++ {
		switch b[j] {
		case '\\':
			j++
		case '"':
			return j, true
		}
	}
	return 0, false
}

// skipValue returns the index just past the value starting at b[i].
func skipValue(b []byte, i int) (int, bool) {
	if i >= len(b) {
		return 0, false
	}
	if b[i] == '"' {
		end, ok := stringEnd(b, i)
		return end + 1, ok
	}
	depth := 0
	for j := i; j < len(b); j++ {
		switch b[j] {
		case '"':
			end, ok := stringEnd(b, j)
			if !ok {
				return 0, false
			}
			j = end
		case '{', '[':
			depth++
		case '}', ']':
			if depth == 0 {
				return j, true
			}
			depth--
			if depth == 0 {
				return j + 1, true
			}
		case ',':
			if depth == 0 {
				return j, true
			}
		}
	}
	return len(b), depth == 0
}
