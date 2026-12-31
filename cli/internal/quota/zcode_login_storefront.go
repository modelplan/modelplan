// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// ZCode activity gate (b11-owner-4). Ported from Pulse@fd98328
// Sources/Pulse/Usage/AgentActivity.swift:904-920 (zcodeStorefront): ZCode can use many
// providers, so its lifecycle log is attributed to the GLM plan only while the provider of
// ZCode's main model matches the verified quota reading's storefront.

// ZCodeActivity returns the current log root, verified subscription and the cutoff for turns
// whose records do not identify a storefront.
func ZCodeActivity(cache string, admission consent.Admission, now time.Time) (root, ref string, since time.Time) {
	b := ZCodeActivityAttribution(cache, admission, now)
	return b.Root, b.Ref, b.Since
}

type ZCodeAttribution struct {
	Root, Ref    string
	Since        time.Time // cutoff when the turn cannot identify its storefront
	storefront   string
	accountSince time.Time
}

// Allows checks the account boundary for every turn. Its own storefront, when known, replaces
// the config timestamp as evidence of where it ran.
func (b ZCodeAttribution) Allows(start time.Time, storefront string) bool {
	if b.Ref == "" || start.IsZero() || start.Before(b.accountSince) {
		return false
	}
	if storefront != "" {
		return storefront == b.storefront
	}
	return !start.Before(b.Since)
}

// ZCodeActivityAttribution admits ZCode's history only with local-history consent, a verified
// reading of the current account, and a main-model endpoint that matches the reading.
//
// admission was captured by the caller before this ran. The one file opened here, ZCode's CLI config,
// is opened only while the consent store is still the captured one (macrevb-1641-1).
func ZCodeActivityAttribution(cache string, admission consent.Admission, now time.Time) ZCodeAttribution {
	home, _ := os.UserHomeDir()
	scope := consent.ScopeZaiLocalHistory
	if !admission.State().AllowsScope(scope, admission.Mode()) || admission.CleanupPending(scope) || admission.CleanupPending("zai") {
		zcodeForgetCutoffs(cache, home)
		return ZCodeAttribution{}
	}
	binding := zcodeBinding(cache, admission, now)
	if binding.ref == "" || binding.storefront == "" {
		// ZC-1, ZC-5: while the gate is closed nothing is watched, so a sign-in change (A -> B -> A)
		// or an endpoint change (GLM -> other -> GLM) can pass unseen. Neither memo survives it: on
		// reopening, both cutoffs are re-derived from the files as they are written now.
		zcodeForgetCutoffs(cache, home)
		return ZCodeAttribution{}
	}
	// The account files, CLI configuration and logs must belong to the same installation.
	dir := detect.ZCodeLoginDir(home)
	if len(binding.files) == 0 || slices.ContainsFunc(binding.files, func(file string) bool {
		return filepath.Dir(file) != dir
	}) {
		zcodeForgetCutoffs(cache, home)
		return ZCodeAttribution{}
	}
	storefront, glmSince := zcodeStorefrontSince(home, func() bool { return consent.CurrentFence(admission.Fence()) })
	if storefront != binding.storefront {
		return ZCodeAttribution{}
	}
	accountSince := zcodeBindingSince(cache, binding.ref+"\x00"+binding.generation+"\x00"+binding.storefront, binding.files)
	since := glmSince
	if accountSince.After(since) {
		since = accountSince
	}
	return ZCodeAttribution{Root: filepath.Dir(dir), Ref: binding.ref, Since: since,
		storefront: storefront, accountSince: accountSince}
}

type zcodeBindingMemo struct {
	key   string
	since time.Time
}

var zcodeBindingSeen sync.Map // cache -> zcodeBindingMemo

// zcodeForgetCutoffs drops the account and endpoint memos while the gate is closed (ZC-1, ZC-5): a
// reading that does not verify the account signed in now is a sign-in change as far as the cutoff
// is concerned, and returning to the same account or storefront takes the time of the files' new
// writes, never the cutoff from before.
func zcodeForgetCutoffs(cache, home string) {
	zcodeBindingSeen.Delete(cache)
	if home != "" {
		zcodeStorefrontSeen.Delete(ZCodeCLIConfig(home))
	}
}

// zcodeBindingSince (ZC-1): when the account behind key (reference, generation and storefront) became
// the route's current one, as far as this process can tell. While the same key stays current the
// first answer is kept, so a token refresh rewriting the route's files moves nothing. A new key, or
// the first look in this process, takes the latest modification time of the route's files: the
// switch was written no later than that, so work started before it is never the new account's.
func zcodeBindingSince(cache, key string, files []string) time.Time {
	if m, ok := zcodeBindingSeen.Load(cache); ok && m.(zcodeBindingMemo).key == key {
		return m.(zcodeBindingMemo).since
	}
	var since time.Time
	for _, f := range files {
		if fi, err := os.Lstat(f); err == nil && fi.ModTime().After(since) {
			since = fi.ModTime()
		}
	}
	zcodeBindingSeen.Store(cache, zcodeBindingMemo{key: key, since: since})
	return since
}

// zcodeCLIConfigLimit bounds the one read of ~/.zcode/cli/config.json.
const zcodeCLIConfigLimit = 1 << 20

type zcodeStorefrontMemo struct {
	info       os.FileInfo
	storefront string
}

func sameZCodeConfig(a, b os.FileInfo) bool {
	return os.SameFile(a, b) && a.Mode() == b.Mode() && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

var zcodeStorefrontSeen sync.Map // path -> zcodeStorefrontMemo

// ZCodeCLIConfig is ZCode's CLI settings file, the one Pulse reads the main model's endpoint from.
func ZCodeCLIConfig(home string) string {
	return filepath.Join(detect.ZCodeDataBaseDir(home), ".zcode", "cli", "config.json")
}

// ZCodeStorefront names the GLM storefront ZCode's main model is configured against: "global"
// (api.z.ai or a *.z.ai host), "bigmodel-cn" (open.bigmodel.cn or a *.bigmodel.cn host), or ""
// for any other provider, a missing, linked or oversized file, or one that cannot be parsed.
//
// Privacy: callers ask only after the user's ZCode consent and a verified ZCode account
// (app_activity.go). Only model.main and that provider's options.baseURL are decoded; any key
// the file holds is never decoded or kept, and the buffer is cleared. An unchanged file
// (size, modification time, mode) is not opened again. admit is the live consent check, asked
// immediately before every open; when it refuses, nothing is opened or remembered.
func ZCodeStorefront(home string, admit func() bool) string {
	storefront, _ := zcodeStorefrontSince(home, admit)
	return storefront
}

// A new config revision sets a new boundary even when its endpoint matches the last sample.
// The model could have switched away and back between reads.
func zcodeStorefrontSince(home string, admit func() bool) (string, time.Time) {
	if home == "" {
		return "", time.Time{}
	}
	path := ZCodeCLIConfig(home)
	if !detect.LocalRoot(filepath.Dir(path)) {
		return "", time.Time{}
	}
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() {
		zcodeStorefrontSeen.Delete(path)
		return "", time.Time{}
	}
	if value, ok := zcodeStorefrontSeen.Load(path); ok {
		last := value.(zcodeStorefrontMemo)
		if sameZCodeConfig(last.info, fi) {
			return last.storefront, fi.ModTime()
		}
	}
	if !admit() {
		return "", time.Time{}
	}
	b, status := readBounded(path, zcodeCLIConfigLimit)
	if status != "" {
		// Mid-write or unreadable: not memoized, the next sample looks again.
		return "", time.Time{}
	}
	defer clear(b)
	after, err := os.Lstat(path)
	if err != nil || !sameZCodeConfig(fi, after) {
		return "", time.Time{}
	}
	storefront := zcodeStorefrontOf(b)
	zcodeStorefrontSeen.Store(path, zcodeStorefrontMemo{info: fi, storefront: storefront})
	return storefront, fi.ModTime()
}

func zcodeStorefrontOf(b []byte) string {
	var config struct {
		Model struct {
			Main string `json:"main"`
		} `json:"model"`
		Provider map[string]struct {
			Options struct {
				BaseURL string `json:"baseURL"`
			} `json:"options"`
		} `json:"provider"`
	}
	if json.Unmarshal(b, &config) != nil {
		return ""
	}
	id, _, _ := strings.Cut(config.Model.Main, "/")
	provider, ok := config.Provider[id]
	if id == "" || !ok {
		return ""
	}
	return speed.ZCodeStorefrontForURL(provider.Options.BaseURL)
}
