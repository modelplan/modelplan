// SPDX-License-Identifier: MIT
package swiftwire

import (
	"bytes"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
)

const captureDirectory = "schema/app-cli/captures"
const captureDispatcher = "CaptureTypes.swift"

// SyncCaptures writes or checks the captures and their generated Swift dispatcher.
func SyncCaptures(root string, write bool) (map[string][]byte, error) {
	files, err := Captures(root)
	if err != nil {
		return nil, err
	}
	return files, syncCaptureFiles(root, files, write)
}

func capturePath(root, name string) string {
	if name == captureDispatcher {
		return filepath.Join(root, "clients/swift/ModelPlanWire/Tests/ModelPlanWireTests", name)
	}
	return filepath.Join(root, captureDirectory, name)
}

func syncCaptureFiles(root string, files map[string][]byte, write bool) error {
	for _, name := range slices.Sorted(maps.Keys(files)) {
		path := capturePath(root, name)
		if write {
			if err := os.WriteFile(path, files[name], 0644); err != nil {
				return err
			}
			continue
		}
		checked, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("missing generated capture: %s; regenerate the wire outputs", path)
		}
		if err != nil {
			return err
		}
		if !bytes.Equal(checked, files[name]) {
			return fmt.Errorf("stale generated capture: %s; regenerate the wire outputs", path)
		}
	}
	if write {
		return nil
	}
	entries, err := os.ReadDir(filepath.Join(root, captureDirectory))
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		// The rows generator checks the first fixture. The second is maintained by hand.
		if name == "rows-model-scope.json" || name == "rows-subscribe-busy.json" {
			continue
		}
		if _, expected := files[name]; !expected || name == captureDispatcher || !entry.Type().IsRegular() {
			return fmt.Errorf("unexpected capture: %s; remove obsolete generated captures", name)
		}
	}
	return nil
}
