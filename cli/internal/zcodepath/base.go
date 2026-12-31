// SPDX-License-Identifier: MIT
// Package zcodepath resolves ZCode's data folder without opening any files.
package zcodepath

import (
	"os"
	"path/filepath"
	"strings"
)

// BaseDir follows Token Monitor's zcodeDataBaseDir for absolute overrides.
// Relative paths fall back to home, as for ModelPlan's other path overrides.
func BaseDir(home string) string {
	if d := strings.TrimSpace(os.Getenv("ZCODE_DATA_BASE_DIR")); d != "" && filepath.IsAbs(d) {
		return filepath.Clean(d)
	}
	return home
}
