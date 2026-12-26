// SPDX-License-Identifier: MIT
package surfaces

import (
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// #3357: a state table may go ahead of the code. The row then says so in its code_differs note, and these tests read it
// here and nowhere else. A note that ends in "[differs: engine]" expects the engine not to meet the row's words: that
// failure is the pass, and a row the engine meets turns the test red until the tag is deleted. A new row with no scene to
// check it on says "no scene yet" in its note. Every other row is held to its words as written, marked or not: many marks
// are about what a client draws, and the engine meets those rows.
type tableMarks struct{ differs, sceneless map[string]bool }

var differsTag = regexp.MustCompile(`\[differs: ([a-z, ]+)\]$`)

func readTableMarks(t *testing.T, table string) tableMarks {
	t.Helper()
	raw, err := os.ReadFile("../../../desktop/tests/shared/states/" + table + ".json")
	if err != nil {
		t.Fatal(err)
	}
	var file []struct {
		ID   string
		Mark string `json:"code_differs"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	out := tableMarks{differs: map[string]bool{}, sceneless: map[string]bool{}}
	for _, row := range file {
		tag := differsTag.FindStringSubmatch(row.Mark)
		out.differs[row.ID] = tag != nil && slices.Contains(strings.Split(tag[1], ", "), "engine")
		out.sceneless[row.ID] = strings.Contains(row.Mark, "no scene yet")
	}
	return out
}

// markedRow judges one test's comparisons with the words of one Glance row.
type markedRow struct {
	t              *testing.T
	differs, unmet bool
}

// glanceRow is for the test of the row: where the row is marked, at least one of its comparisons must fail.
func glanceRow(t *testing.T, id string) *markedRow {
	t.Helper()
	r := glanceRowElsewhere(t, id)
	t.Cleanup(func() {
		if r.differs && !r.unmet && !t.Failed() {
			t.Errorf("%s: the engine meets the row: delete the mark ([differs: engine] in its code_differs)", id)
		}
	})
	return r
}

// glanceRowElsewhere is for another test that compares some of the row's words: it expects nothing of a marked row.
func glanceRowElsewhere(t *testing.T, id string) *markedRow {
	t.Helper()
	return &markedRow{t: t, differs: readTableMarks(t, "glance").differs[id]}
}

func (r *markedRow) holds(ok bool, format string, a ...any) {
	r.t.Helper()
	switch {
	case ok:
	case r.differs:
		r.unmet = true
		r.t.Logf("expected to differ: "+format, a...)
	default:
		r.t.Errorf(format, a...)
	}
}
