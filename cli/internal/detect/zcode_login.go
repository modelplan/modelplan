// SPDX-License-Identifier: MIT
package detect

import (
	"os"
	"path/filepath"
	"strings"
)

// ZaiSavedLoginScope is the account-usage path only ZCode's own sign-in (QR code / OAuth) can serve
// (D369). It is listed as detected only when that sign-in's files are there.
const ZaiSavedLoginScope = "zai.account_usage.saved_login"

// ZCodeDataBaseDir: ZCode's data base directory. An absolute ZCODE_DATA_BASE_DIR replaces the
// home directory (Token Monitor zcodeDiscovery.js:218-231); a relative value is ignored, as for
// ModelPlan's other path overrides.
func ZCodeDataBaseDir(home string) string {
	if d := strings.TrimSpace(os.Getenv("ZCODE_DATA_BASE_DIR")); d != "" && filepath.IsAbs(d) {
		return filepath.Clean(d)
	}
	return home
}

// ZCodeLoginDir: the folder ZCode keeps its sign-in in: <data base>/.zcode/v2.
func ZCodeLoginDir(home string) string {
	return filepath.Join(ZCodeDataBaseDir(home), ".zcode", "v2")
}

// ZCodeLoginPresent: ZCode Desktop's sign-in layout (<data base>/.zcode/v2 setting.json,
// config.json and credentials.json) exists as regular files. A store ZCode 3.19+ bound to the
// macOS Keychain ("credential-source", enc:v2:os) is present too: it is read only after the user's
// own Keychain choice (D380). Presence metadata only: nothing is opened or read.
func ZCodeLoginPresent(home string) bool {
	return ZCodeLoginPresentIn(ZCodeLoginDir(home))
}

// ZCodeLoginPresentIn: ZCode's sign-in layout exists as regular files in dir. Presence metadata
// only: nothing is opened or read.
func ZCodeLoginPresentIn(dir string) bool {
	if dir == "" || !filepath.IsAbs(dir) {
		return false
	}
	for _, name := range []string{"setting.json", "config.json", "credentials.json"} {
		fi, err := os.Lstat(filepath.Join(dir, name))
		if err != nil || !fi.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// ZCodeKeychainMarkerPresent probes only metadata. An unreadable or unexpected
// marker also requires consent because the vendor may have pinned the store.
func ZCodeKeychainMarkerPresent(dir string) bool {
	_, err := os.Lstat(filepath.Join(dir, "credential-source"))
	return !os.IsNotExist(err)
}
