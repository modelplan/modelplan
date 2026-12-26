// SPDX-License-Identifier: MIT
package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// #3135: an app opened from the Finder has no DEEPSEEK_API_KEY. A key saved in ModelPlan is what detects the
// DeepSeek account, so that its consent can be given.
func TestSavedDeepSeekKeyDetectsTheAccount(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("DEEPSEEK_API_KEY", "")
	st := &store.Store{Dir: t.TempDir()}
	detected := func() bool {
		for _, tool := range detection(st).Tools {
			if tool.ProviderID == "deepseek" {
				return tool.Detected
			}
		}
		t.Fatal("no DeepSeek entry")
		return false
	}
	if detected() {
		t.Fatal("detected without a key")
	}
	if err := quota.SetManualKey(st.Dir, "deepseek", "sk-synthetic-detect-0001", ""); err != nil {
		t.Fatal(err)
	}
	path := quota.ManualKeyPath(st.Dir)
	if err := os.Chmod(path, 0); err != nil {
		t.Fatal(err)
	}
	if !detected() {
		t.Fatal("a saved key does not detect the account")
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := quota.RemoveManualKey(st.Dir, "deepseek"); err != nil {
		t.Fatal(err)
	}
	if detected() {
		t.Fatal("still detected after Remove")
	}
}

func TestDetectMixedLegacySavedKeys(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("DEEPSEEK_API_KEY", "")
	st := &store.Store{Dir: t.TempDir()}
	observed := filepath.Join(st.Dir, "observed")
	if err := os.Mkdir(observed, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(observed, "manual-key-generations.json"), []byte(`{"deepseek":2,"zai":1}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(quota.ManualKeyPath(st.Dir), []byte(`{"schemaVersion":1,"providers":{"deepseek":{"key":"synthetic-deepseek"},"zai":{"key":"synthetic-glm","region":"global"}}}`), 0); err != nil {
		t.Fatal(err)
	}
	for _, tool := range detection(st).Tools {
		if tool.ProviderID == "deepseek" {
			if !tool.Detected || tool.NextStep != "saved key migration needed" {
				t.Fatal("expected the saved account with a migration notice")
			}
			return
		}
	}
	t.Fatal("missing DeepSeek entry")
}
