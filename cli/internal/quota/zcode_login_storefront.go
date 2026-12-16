// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
)

// ZCode activity gate (b11-owner-4). Ported from Pulse@fd98328
// Sources/Pulse/Usage/AgentActivity.swift:904-920 (zcodeStorefront): ZCode can use many
// providers, so its lifecycle log is attributed to the GLM plan only while the provider of
// ZCode's main model names a Z.ai or BigModel endpoint. Whichever ZCode route read the plan
// (provider-file key or QR-code sign-in) does not matter here; the account binding is
// ZCodeSubscription's.

// ZCodeActivity is the ZCode folder the activity observer may watch, the subscription ZCode work
// binds to, and since: only work that started at or after since is that subscription's (ZC-1, ZC-5).
// since is the later of the moment this account became the route's current one and the moment
// ZCode's main model was last switched to a GLM endpoint, each bounded from the files' modification
// times (the change happened no later than the write that recorded it). ("", "", zero) when ZCode's
// log must stay closed. In order, so nothing of
// ZCode is opened for a tool or account the user has not consented to:
//  1. the user allows ZCode's local history (zai.local_history, no cleanup pending);
//  2. the ZCode route production selects, the provider-file key or the QR-code sign-in (D632),
//     holds a verified, current reading of the account signed in now (ZCodeSubscription: ModelPlan's
//     cache and file metadata only);
//  3. ZCode's main model is configured against a Z.ai or BigModel endpoint (ZCodeStorefront).
//
// admission was captured by the caller before this ran. The one file opened here, ZCode's CLI config,
// is opened only while the consent store is still the captured one (macrevb-1641-1).
func ZCodeActivity(cache string, admission consent.Admission, now time.Time) (root, ref string, since time.Time) {
	home, _ := os.UserHomeDir()
	scope := consent.ScopeZaiLocalHistory
	if !admission.State().AllowsScope(scope, admission.Mode()) || admission.CleanupPending(scope) || admission.CleanupPending("zai") {
		zcodeForgetCutoffs(cache, home)
		return "", "", time.Time{}
	}
	ref, generation, files := zcodeBinding(cache, admission, now)
	if ref == "" {
		// ZC-1, ZC-5: while the gate is closed nothing is watched, so a sign-in change (A -> B -> A)
		// or an endpoint change (GLM -> other -> GLM) can pass unseen. Neither memo survives it: on
		// reopening, both cutoffs are re-derived from the files as they are written now.
		zcodeForgetCutoffs(cache, home)
		return "", "", time.Time{}
	}
	storefront, glmSince := zcodeStorefrontSince(home, func() bool { return consent.CurrentFence(admission.Fence()) })
	if storefront == "" {
		return "", "", time.Time{}
	}
	since = zcodeBindingSince(cache, ref+"\x00"+generation, files)
	if glmSince.After(since) {
		since = glmSince
	}
	return filepath.Join(home, ".zcode"), ref, since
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

// zcodeBindingSince (ZC-1): when the account behind key (reference and reading generation) became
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
	meta, storefront string
	// since (ZC-5): when the main model was last seen switched to this storefront; kept across
	// rewrites that leave it there.
	since time.Time
}

var zcodeStorefrontSeen sync.Map // path -> zcodeStorefrontMemo

// ZCodeCLIConfig is ZCode's CLI settings file, the one Pulse reads the main model's endpoint from.
func ZCodeCLIConfig(home string) string { return filepath.Join(home, ".zcode", "cli", "config.json") }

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

// zcodeStorefrontSince is ZCodeStorefront with the moment ZCode's main model was switched to that
// storefront (ZC-5): the config file's modification time when this process first saw it there, or
// saw it change to it; a rewrite that keeps the storefront keeps the moment.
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
	meta := strconv.FormatInt(fi.Size(), 10) + "." + strconv.FormatInt(fi.ModTime().UnixNano(), 10) + "." + strconv.FormatUint(uint64(fi.Mode()), 10)
	last, seen := zcodeStorefrontSeen.Load(path)
	if seen && last.(zcodeStorefrontMemo).meta == meta {
		return last.(zcodeStorefrontMemo).storefront, last.(zcodeStorefrontMemo).since
	}
	if !admit() {
		return "", time.Time{}
	}
	b, status := readBounded(path, zcodeCLIConfigLimit)
	if status != "" {
		// Mid-write or unreadable: not memoized, the next sample looks again.
		return "", time.Time{}
	}
	storefront := zcodeStorefrontOf(b)
	clear(b)
	since := fi.ModTime()
	if seen && storefront != "" && last.(zcodeStorefrontMemo).storefront == storefront {
		since = last.(zcodeStorefrontMemo).since
	}
	zcodeStorefrontSeen.Store(path, zcodeStorefrontMemo{meta: meta, storefront: storefront, since: since})
	return storefront, since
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
	u, err := url.Parse(strings.TrimSpace(provider.Options.BaseURL))
	if err != nil {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	switch {
	case host == "open.bigmodel.cn" || strings.HasSuffix(host, ".bigmodel.cn"):
		return "bigmodel-cn"
	case host == "api.z.ai" || strings.HasSuffix(host, ".z.ai"):
		return "global"
	}
	return ""
}
