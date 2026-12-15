// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// AUD-02: an OpenCode Go reading is shown or kept only while it is proven to come from the key selected now. CodexBar
// (OpenCodeGoUsageFetcher.fetch @a26ca57b) and Token Monitor (goApi.js @30cb21d1) load the key for every request and
// keep no reading across keys; ModelPlan caches readings, so each one carries a proof of its key (accountProof).

const openCodeGoProofPurpose = "opencodego"

// openCodeGoKeyChanged marks a read during which the stored key changed, or could not be read again: the whole
// result is void and nothing of it, or of the reading before it, is published.
const openCodeGoKeyChanged = "key_changed"

// openCodeGoReadingBound: the cached reading e belongs to the key selected now. Callers checked its admission.
func openCodeGoReadingBound(p Paths, x Selection, e codexbarEntry) bool {
	if e.AccountProof == nil || e.AccountProof.Version != accountProofVersion {
		return false // an older format: no key is opened for it
	}
	switch openCodeGoSource(p, x.KeyEnv) {
	case openCodeGoFromManual:
		k, ok, err := loadManualKeyChecked(p.Cache, "opencodego")
		return err == nil && ok && e.AccountProof.matches(p.Cache, openCodeGoProofPurpose, k.Key)
	case openCodeGoFromEnv:
		return e.AccountProof.matches(p.Cache, openCodeGoProofPurpose, nativeDetectedKey(p, x))
	case openCodeGoFromStore:
		return openCodeGoStoreBound(p, e)
	}
	return false
}

// openCodeGoStoreMemo remembers, in memory only, whether a proof matched the stored key while the store's files and
// the consent were as they were then. One entry per proof.
var openCodeGoStoreMemo struct {
	sync.Mutex
	m map[string]openCodeGoStoreVerdict
}

type openCodeGoStoreVerdict struct {
	fence consent.Fence
	files openCodeGoStoreFiles
	bound bool
}

func forgetOpenCodeGoStoreMemo() {
	openCodeGoStoreMemo.Lock()
	openCodeGoStoreMemo.m = nil
	openCodeGoStoreMemo.Unlock()
}

// openCodeGoStoreBound compares e's proof with the key in OpenCode's store. The store is opened only while the view's
// own admission is still the consent store's, and only when its files moved since the last comparison. When they
// moved during the sample, the key is sampled once more: the two must agree, so a switch during the projection
// withdraws the reading in that projection, while OpenCode's constant other writes do not blank it.
func openCodeGoStoreBound(p Paths, e codexbarEntry) bool {
	fence := admissionFor(p).State().Fence()
	live := func() bool {
		s, err := consent.Load(consent.Path())
		return err == nil && s.Fence() == fence && e.Admission != nil &&
			s.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, s.Effective(os.Getenv("MODELPLAN_READERS"))) &&
			s.CaptureAllowed(e.Admission, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore)
	}
	if !live() {
		return false
	}
	before := statOpenCodeGoStore()
	openCodeGoStoreMemo.Lock()
	known, hit := openCodeGoStoreMemo.m[e.AccountProof.MAC]
	openCodeGoStoreMemo.Unlock()
	if hit && known.fence == fence && known.files.same(before) {
		return known.bound
	}
	key := readOpenCodeGoStoredKey(live)
	if !live() || key == "" {
		return false // signed out, or unreadable now: not proven, and asked again next time
	}
	settled := before.same(statOpenCodeGoStore())
	if !settled && (readOpenCodeGoStoredKey(live) != key || !live()) {
		return false
	}
	bound := e.AccountProof.matches(p.Cache, openCodeGoProofPurpose, key)
	if settled && before.old(time.Now()) {
		openCodeGoStoreMemo.Lock()
		if openCodeGoStoreMemo.m == nil || len(openCodeGoStoreMemo.m) >= 16 {
			openCodeGoStoreMemo.m = map[string]openCodeGoStoreVerdict{}
		}
		openCodeGoStoreMemo.m[e.AccountProof.MAC] = openCodeGoStoreVerdict{fence: fence, files: before, bound: bound}
		openCodeGoStoreMemo.Unlock()
	}
	return bound
}

// openCodeGoStoreFiles is the metadata of the files the stored key can come from: the database, its -wal and -shm,
// and the legacy auth.json; nil for a missing one. No content is read.
type openCodeGoStoreFiles struct {
	paths [4]string
	infos [4]os.FileInfo
	bad   bool // one could not be looked at: never the same as anything
}

func statOpenCodeGoStore() openCodeGoStoreFiles {
	db, auth := openCodeGoStorePaths()
	s := openCodeGoStoreFiles{paths: [4]string{"", "", "", auth}}
	if db != "" {
		s.paths[0], s.paths[1], s.paths[2] = db, db+"-wal", db+"-shm"
	}
	for i, path := range s.paths {
		if path == "" {
			continue
		}
		fi, err := os.Lstat(path)
		if err == nil {
			s.infos[i] = fi
		} else if !os.IsNotExist(err) {
			s.bad = true
		}
	}
	return s
}

func (a openCodeGoStoreFiles) same(b openCodeGoStoreFiles) bool {
	if a.bad || b.bad || a.paths != b.paths {
		return false
	}
	for i, x := range a.infos {
		y := b.infos[i]
		if (x == nil) != (y == nil) ||
			x != nil && (x.Size() != y.Size() || !x.ModTime().Equal(y.ModTime()) || !os.SameFile(x, y)) {
			return false
		}
	}
	return true
}

// old: no file changed so recently that a second write in the same timestamp tick could go unseen (cache_memo.go).
func (a openCodeGoStoreFiles) old(now time.Time) bool {
	for _, fi := range a.infos {
		if fi != nil {
			if since := now.Sub(fi.ModTime()); since < cacheMemoRacy && since > -cacheMemoRacy {
				return false
			}
		}
	}
	return true
}
