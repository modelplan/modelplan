// SPDX-License-Identifier: MIT
package detect

import (
	"os"
	"path/filepath"
	"strings"
)

// The independent places the Antigravity IDE, CLI and variants keep conversations
// (ccusage paths.rs). No environment override is read.
var AntigravityRoots = []string{
	".gemini/antigravity", ".gemini/antigravity-cli", ".gemini/antigravity-ide",
	".gemini/antigravity-backup", ".gemini/antigravity-acp", ".config/antigravity",
}

// Orca and T3 Code run Antigravity with one folder per profile, so a conversation folder is
// <home>/<parent>/<profile>/<below> (ccusage 9dc125a5 rust/adapters/antigravity/src/paths.rs).
// Orca's antigravity-chat parent follows Token Monitor 6c2626c1
// src/shared/providers/antigravity/acpPaths.js (ORCA_ANTIGRAVITY_SESSION_CONTAINERS).
// These are fixed folders below home: ccusage's ORCA_USER_DATA_PATH, T3CODE_HOME and
// ANTIGRAVITY_DATA_DIR overrides are not read.
var AntigravityProfileRoots = []struct{ Parent, Below string }{
	{".gemini/sessions", "conversations"},
	{".config/orca/agy-sessions", "conversations"},
	{"Library/Application Support/orca/agy-sessions", "conversations"},
	{"AppData/Roaming/orca/agy-sessions", "conversations"},
	{".config/orca/antigravity-chat", "conversations"},
	{"Library/Application Support/orca/antigravity-chat", "conversations"},
	{"AppData/Roaming/orca/antigravity-chat", "conversations"},
	{".t3/userdata/providers/antigravity", "antigravity-acp/conversations"},
	{".t3/dev/providers/antigravity", "antigravity-acp/conversations"},
}

// AntigravityHistoryFolder reports whether a conversation folder or a profile parent folder
// exists below home. It checks metadata only and lists nothing; like the reader, it refuses a
// symlink anywhere on the path.
func AntigravityHistoryFolder(home string) bool {
	for _, root := range AntigravityRoots {
		if plainDir(filepath.Join(home, filepath.FromSlash(root), "conversations")) {
			return true
		}
	}
	for _, r := range AntigravityProfileRoots {
		if plainDir(filepath.Join(home, filepath.FromSlash(r.Parent))) {
			return true
		}
	}
	return false
}

// plainDir: an absolute path to a directory with no symlink in any component.
func plainDir(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	cur := filepath.VolumeName(path) + string(filepath.Separator)
	for _, part := range strings.Split(strings.TrimPrefix(filepath.Clean(path), cur), string(filepath.Separator)) {
		cur = filepath.Join(cur, part)
		if info, err := os.Lstat(cur); err != nil || info.Mode()&os.ModeSymlink != 0 {
			return false
		}
	}
	return LocalRoot(path)
}
