// SPDX-License-Identifier: MIT
package swiftwire

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestProviderDescriptorGeneration(t *testing.T) {
	root := repoRoot(t)
	first, err := ProviderOutputs(root)
	if err != nil {
		t.Fatal(err)
	}
	second, err := ProviderOutputs(root)
	if err != nil {
		t.Fatal(err)
	}
	for path, data := range first {
		checked, err := os.ReadFile(filepath.Join(root, path))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(data, second[path]) || !bytes.Equal(data, checked) {
			t.Errorf("generated provider drift: %s", path)
		}
	}
}
