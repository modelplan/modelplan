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

// ZCodeActivity is the ZCode folder the activity observer may watch and the subscription every
// ZCode turn binds to, or ("", "") when ZCode's log must stay closed. In order, so nothing of
// ZCode is opened for a tool or account the user has not consented to:
//  1. the user allows ZCode's local history (zai.local_history, no cleanup pending);
//  2. the ZCode route production selects, the provider-file key or the QR-code sign-in (D632),
//     holds a verified, current reading of the account signed in now (ZCodeSubscription: ModelPlan's
//     cache and file metadata only);
//  3. ZCode's main model is configured against a Z.ai or BigModel endpoint (ZCodeStorefront).
func ZCodeActivity(cache string, admission consent.Admission, now time.Time) (root, ref string) {
	scope := consent.ScopeZaiLocalHistory
	if !admission.State().AllowsScope(scope, admission.Mode()) || admission.CleanupPending(scope) || admission.CleanupPending("zai") {
		return "", ""
	}
	if ref = ZCodeSubscription(cache, admission, now); ref == "" {
		return "", ""
	}
	home, _ := os.UserHomeDir()
	if ZCodeStorefront(home) == "" {
		return "", ""
	}
	return filepath.Join(home, ".zcode"), ref
}

// zcodeCLIConfigLimit bounds the one read of ~/.zcode/cli/config.json.
const zcodeCLIConfigLimit = 1 << 20

type zcodeStorefrontMemo struct{ meta, storefront string }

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
// (size, modification time, mode) is not opened again.
func ZCodeStorefront(home string) string {
	if home == "" {
		return ""
	}
	path := ZCodeCLIConfig(home)
	if !detect.LocalRoot(filepath.Dir(path)) {
		return ""
	}
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() {
		zcodeStorefrontSeen.Delete(path)
		return ""
	}
	meta := strconv.FormatInt(fi.Size(), 10) + "." + strconv.FormatInt(fi.ModTime().UnixNano(), 10) + "." + strconv.FormatUint(uint64(fi.Mode()), 10)
	if m, ok := zcodeStorefrontSeen.Load(path); ok && m.(zcodeStorefrontMemo).meta == meta {
		return m.(zcodeStorefrontMemo).storefront
	}
	b, status := readBounded(path, zcodeCLIConfigLimit)
	if status != "" {
		// Mid-write or unreadable: not memoized, the next sample looks again.
		return ""
	}
	storefront := zcodeStorefrontOf(b)
	clear(b)
	zcodeStorefrontSeen.Store(path, zcodeStorefrontMemo{meta: meta, storefront: storefront})
	return storefront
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
