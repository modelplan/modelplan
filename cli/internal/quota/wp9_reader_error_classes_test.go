// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// WP9 A1: the reader result vocabulary has one class and one wording key per error code, so every surface maps the
// same provider result to the same words. ok and stale are results without an error code and never appear here.
type readerErrorClassTable struct {
	Classes []string `json:"classes"`
	Rows    []struct {
		Code       string `json:"code"`
		Class      string `json:"class"`
		WordingKey string `json:"wordingKey"`
	} `json:"rows"`
}

func loadReaderErrorClasses(t *testing.T) readerErrorClassTable {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "reader-error-classes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var tab readerErrorClassTable
	if err := json.Unmarshal(b, &tab); err != nil {
		t.Fatal(err)
	}
	return tab
}

func TestReaderErrorClassTableCoversTheVocabularyExactly(t *testing.T) {
	tab := loadReaderErrorClasses(t)
	classes := map[string]bool{}
	for _, c := range tab.Classes {
		classes[c] = true
	}
	var have []string
	keys := map[string]string{}
	for _, r := range tab.Rows {
		have = append(have, r.Code)
		if !classes[r.Class] || r.Class == "ok" || r.Class == "stale" {
			t.Errorf("%s: class %q is not an error class", r.Code, r.Class)
		}
		if r.WordingKey != "reader_error."+r.Code {
			t.Errorf("%s: wording key %q must be reader_error.<code>", r.Code, r.WordingKey)
		}
		if prev, dup := keys[r.WordingKey]; dup {
			t.Errorf("%s and %s share wording key %s", prev, r.Code, r.WordingKey)
		}
		keys[r.WordingKey] = r.Code
	}
	want := append([]string(nil), readerErrorCodes...)
	sort.Strings(have)
	sort.Strings(want)
	if strings.Join(have, ",") != strings.Join(want, ",") {
		t.Fatalf("class table codes %v\nvocabulary        %v", have, want)
	}
}

// Every code a reader assigns directly (not through codeError/ReaderErrorCode) must be in the vocabulary, or it is a
// result no surface can word. Known exceptions are listed with the reason; the list may only shrink.
var directErrorCodeAssign = regexp.MustCompile(`(?m)^\s*[\w.]*\bErrorCode = "([a-z_0-9]+)"`)

var knownOutOfVocabulary = map[string]string{
	"not_requested": "antigravity.go: a shape capture skips a response its user did not approve; never shown as a reading",
}

func TestDirectReaderErrorCodesAreInTheVocabulary(t *testing.T) {
	known := map[string]bool{}
	for _, c := range readerErrorCodes {
		known[c] = true
	}
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatal("no sources", err)
	}
	seen := map[string]bool{}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range directErrorCodeAssign.FindAllStringSubmatch(string(b), -1) {
			code := m[1]
			if known[code] {
				continue
			}
			if _, ok := knownOutOfVocabulary[code]; !ok {
				t.Errorf("%s assigns ErrorCode %q, which is not in readerErrorCodes", f, code)
			}
			seen[code] = true
		}
	}
	for code := range knownOutOfVocabulary {
		if !seen[code] {
			t.Errorf("knownOutOfVocabulary lists %q but no reader assigns it any more: delete the entry", code)
		}
	}
}
