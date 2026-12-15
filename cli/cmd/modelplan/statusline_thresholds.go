// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"

	"github.com/modelplan/modelplan/cli/internal/profile"
)

// Read only the two display preferences from the app's atomic Foundation settings document.
func statuslineThresholds() (int, int) {
	var support string
	if root := profile.Root(); root != "" {
		support = filepath.Join(root, "app", "Application Support")
	} else if runtime.GOOS == "darwin" {
		home, err := os.UserHomeDir()
		if err != nil {
			return 0, 0
		}
		support = filepath.Join(home, "Library", "Application Support")
	} else {
		return 0, 0
	}
	path := filepath.Join(support, "ModelPlan", "settings.json")
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return 0, 0
	}
	f, err := os.Open(path)
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	var config struct {
		SchemaVersion int `json:"schemaVersion"`
		Settings      struct {
			Red    int `json:"redBelow"`
			Yellow int `json:"yellowBelow"`
		} `json:"settings"`
	}
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(data) > limit || json.Unmarshal(data, &config) != nil || config.SchemaVersion != 1 {
		return 0, 0
	}
	return config.Settings.Red, config.Settings.Yellow
}
