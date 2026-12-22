// SPDX-License-Identifier: MIT
package consent

import (
	"debug/buildinfo"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Only these old, empty O_EXCL markers have a known writer protocol. An
// arbitrary file at another lock path is not evidence of an interrupted write.
func legacyMarker(info os.FileInfo, marker string) bool {
	switch filepath.Base(marker) {
	case "cycles.lock", "pace.lock", "native.lock", "codexbar.lock", "codex-account.lock":
		return info.Mode().IsRegular() && info.Size() == 0 && time.Since(info.ModTime()) > 10*time.Second
	}
	return false
}

// legacyExecutableClear classifies the actual executable image. All released
// legacy writers were Go module builds of ModelPlan; an ambiguous image is
// treated as a possible writer. Go test binaries are not released writers.
func legacyExecutableClear(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	info, err := buildinfo.Read(f)
	if err != nil {
		// debug/buildinfo distinguishes a valid non-Go executable from an
		// unrecognized or inaccessible image. Only the former establishes safety.
		return err.Error() == "not a Go executable"
	}
	if strings.HasPrefix(info.Path, "cmd/") && info.Main.Path == "" {
		return true // Go toolchain executables have no module metadata.
	}
	if info.Path == "" || info.Main.Path == "" {
		return false
	}
	return !strings.HasPrefix(info.Main.Path, "github.com/modelplan/modelplan") || strings.HasSuffix(info.Path, ".test")
}

// legacyCacheQuiescent is the process census used for legacy migration.
var legacyCacheQuiescent = legacyWritersQuiescent

// recoverLegacyMarker runs with the stable kernel lock held. The older
// exclusive-create code optionally removes a marker older than ten seconds.
// First check all possible legacy processes, then refresh this exact inode
// and check again: a legacy process starting after the second census must
// see a fresh marker and cannot have made a stale-marker removal decision.
// A failed census never unlinks the marker.
func recoverLegacyMarker(marker string) bool {
	info, err := os.Lstat(marker)
	if err != nil || !legacyMarker(info, marker) || !privateLegacyMarker(marker, info) || !legacyCacheQuiescent() {
		return false
	}
	f, err := os.Open(marker)
	if err != nil {
		return false
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return false
	}
	refreshed := time.Now()
	if !refreshLegacyMarker(f, refreshed) || !legacyCacheQuiescent() || time.Since(refreshed) >= 5*time.Second {
		return false
	}
	current, err := os.Lstat(marker)
	if err != nil || !os.SameFile(info, current) {
		return false
	}
	return os.Remove(marker) == nil
}
