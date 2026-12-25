// SPDX-License-Identifier: MIT
package testenv

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// AppCapabilities is what the Mac app declares in initialize when it has both of its credential agents, read from the
// app's own list so that a test client cannot ask for less than the app (#3351: the server copies a row for a client
// that asks for less, and the copy hid a list the app could not read).
func AppCapabilities(t *testing.T) []string {
	t.Helper()
	_, here, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("no source path")
	}
	path := filepath.Join(filepath.Dir(here), "..", "..", "..", "clients", "swift", "ModelPlanEngineClient", "Sources", "ModelPlanEngineClient", "ProcessEngineClient.swift")
	source, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	_, body, found := strings.Cut(string(source), "static func declaredCapabilities(")
	body, _, closed := strings.Cut(body, "\n    }")
	_, body, opened := strings.Cut(body, "{")
	if !found || !closed || !opened {
		t.Fatal("declaredCapabilities not found in ProcessEngineClient.swift")
	}
	body = regexp.MustCompile(`//[^\n]*`).ReplaceAllString(body, "")
	var out []string
	for _, match := range regexp.MustCompile(`"([^"]*)"`).FindAllStringSubmatch(body, -1) {
		out = append(out, match[1])
	}
	for _, needed := range []string{"rows", "quotaDisplayV1", "credentials", "readerKeyVaultV1"} {
		if !slices.Contains(out, needed) {
			t.Fatalf("the app's capability list was not read: no %q in %v", needed, out)
		}
	}
	return out
}
