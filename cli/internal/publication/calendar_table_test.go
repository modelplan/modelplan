// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"testing"
)

func recordTableJSON(shapes, texts, records, data string) json.RawMessage {
	return json.RawMessage(`{"format":"record-table-v1","shapes":` + shapes + `,"texts":` + texts + `,"records":` + records + `,"data":` + data + `}`)
}

func repeated(entry string, n int) string {
	return "[" + strings.TrimSuffix(strings.Repeat(entry+",", n), ",") + "]"
}

func TestCalendarTableExpansionKeepsValues(t *testing.T) {
	out, err := expandCalendarTable(recordTableJSON(`[["b","a"],[]]`, `["shared <text>","é\n"]`, `[{"o":[0,{"s":0},1e+21]},[{"r":0},{"s":1}]]`, `[{"r":1},{"r":1},{"r":0},null,true,false,-0.5,1000000,{"o":[1]},[],""]`))
	if err != nil {
		t.Fatal(err)
	}
	record := `{"b":"shared \u003ctext\u003e","a":1e+21}`
	pair := `[` + record + `,"é\n"]`
	if want := `[` + pair + `,` + pair + `,` + record + `,null,true,false,-0.5,1000000,{},[],""]`; string(out) != want {
		t.Fatalf("got  %s\nwant %s", out, want)
	}
	// The measured size is exact, so the output never grows past what the limits admitted.
	if len(out) != cap(out) {
		t.Fatalf("measured %d bytes, wrote %d", cap(out), len(out))
	}
}

func TestCalendarTableRefusesMalformedTables(t *testing.T) {
	deep := strings.Repeat("[", 66) + strings.Repeat("]", 66)
	// Each record is within the depth limit alone; reached the second time, further down, it is not.
	chain := strings.Repeat("[", 40) + strings.Repeat("]", 40)
	nestedReference := strings.Repeat("[", 30) + `{"r":0}` + strings.Repeat("]", 30)
	for name, raw := range map[string]json.RawMessage{
		"not json":                  json.RawMessage(`{`),
		"wrong format":              json.RawMessage(`{"format":"record-table-v2","data":null}`),
		"text index":                recordTableJSON(`[]`, `["a"]`, `[]`, `{"s":1}`),
		"negative record":           recordTableJSON(`[]`, `[]`, `[1]`, `{"r":-1}`),
		"fractional record":         recordTableJSON(`[]`, `[]`, `[1]`, `{"r":0.5}`),
		"unknown node":              recordTableJSON(`[]`, `[]`, `[]`, `{"x":0}`),
		"two keys":                  recordTableJSON(`[]`, `["a"]`, `[]`, `{"s":0,"r":0}`),
		"empty object node":         recordTableJSON(`[]`, `[]`, `[]`, `{"o":[]}`),
		"shape index":               recordTableJSON(`[["a"]]`, `[]`, `[]`, `{"o":[1,2]}`),
		"field count":               recordTableJSON(`[["a"]]`, `[]`, `[]`, `{"o":[0,1,2]}`),
		"duplicate key":             recordTableJSON(`[["a","a"]]`, `[]`, `[]`, `{"o":[0,1,2]}`),
		"cycle":                     recordTableJSON(`[]`, `[]`, `[{"r":0}]`, `{"r":0}`),
		"branching cycle":           recordTableJSON(`[]`, `[]`, `[[{"r":0},{"r":0}]]`, `{"r":0}`),
		"too deep":                  recordTableJSON(`[]`, `[]`, `[]`, deep),
		"too deep through a record": recordTableJSON(`[]`, `[]`, `[`+chain+`]`, `[{"r":0},`+nestedReference+`]`),
	} {
		out, err := expandCalendarTable(raw)
		if !errors.Is(err, errCalendarTable) || out != nil {
			t.Errorf("%s: %v %.80s", name, err, out)
		}
	}
}

func TestCalendarTableRefusesUnboundedExpansionWithoutTakingItsMemory(t *testing.T) {
	// Twelve records, each ten references to the one before: 10^12 values from under 1 KB.
	chain := []string{`[1,1,1,1,1,1,1,1,1,1]`}
	for i := range 11 {
		chain = append(chain, repeated(fmt.Sprintf(`{"r":%d}`, i), 10))
	}
	long := `["` + strings.Repeat("x", 1<<20) + `"]`
	longKey := `[["` + strings.Repeat("k", 1<<20) + `"]]`
	for name, raw := range map[string]json.RawMessage{
		"doubling records":   recordTableJSON(`[]`, `[]`, `[`+strings.Join(chain, ",")+`]`, `{"r":11}`),
		"one long text":      recordTableJSON(`[]`, long, `[]`, repeated(`{"s":0}`, 1000)),
		"one long key":       recordTableJSON(longKey, `[]`, `[]`, repeated(`{"o":[0,1]}`, 1000)),
		"many short values":  recordTableJSON(`[]`, `[]`, `[`+repeated(`null`, 1<<12)+`]`, repeated(`{"r":0}`, 1<<11)),
		"a list with itself": recordTableJSON(`[]`, `[]`, `[`+repeated(`{"r":1}`, 1<<16)+`,`+repeated(`0`, 1<<10)+`]`, `{"r":0}`),
	} {
		// What reading the table alone allocates, which the Go version and the table's own size set.
		decoding := allocatedBy(func() {
			var table struct {
				Format  string
				Shapes  [][]string
				Texts   []string
				Records []any
				Data    any
			}
			if err := json.Unmarshal(raw, &table); err != nil {
				t.Fatal(err)
			}
		})
		var out json.RawMessage
		var err error
		taken := allocatedBy(func() { out, err = expandCalendarTable(raw) })
		if !errors.Is(err, errCalendarExpanded) || out != nil {
			t.Errorf("%s: %v", name, err)
		}
		// Refused on the measuring pass: what is allocated is the decoded table, not its expansion. That
		// pass encodes each text and key once (at most 1 MiB here), however often it is referenced.
		if taken > uint64(32<<20+4*len(raw)) || taken > decoding+8<<20 {
			t.Errorf("%s: %d bytes allocated for a %d byte table that takes %d to read", name, taken, len(raw), decoding)
		}
	}
}

func allocatedBy(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

func TestCalendarTableLimits(t *testing.T) {
	// A list of one reference to a text of n bytes counts 6n+48: the limit is met exactly, then passed.
	n := (calendarExpandLimit - 48) / 6
	text := func(n int) string { return `["` + strings.Repeat("x", n) + `"]` }
	if _, err := expandCalendarTable(recordTableJSON(`[]`, text(n), `[]`, `[{"s":0}]`)); err != nil {
		t.Fatal("at the count limit:", err)
	}
	if _, err := expandCalendarTable(recordTableJSON(`[]`, text(n+1), `[]`, `[{"s":0}]`)); !errors.Is(err, errCalendarExpanded) {
		t.Fatal("over the count limit:", err)
	}
	// records and data together reach exactly `total`: full references to a record of 1023, then single items.
	list := func(item string, total, each, per int) (string, string) {
		full := total / each
		return `[` + repeated(item, per) + `]`, "[" + strings.TrimSuffix(strings.Repeat(`{"r":0},`, full)+strings.Repeat(item+",", total-full*each), ",") + "]"
	}
	// A record of 1023 numbers is 1024 values and 1025 through its reference; the outer list is one more.
	records, data := list(`0`, calendarValueLimit-1, 1025, 1023)
	if _, err := expandCalendarTable(recordTableJSON(`[]`, `[]`, records, data)); err != nil {
		t.Fatal("at the value limit:", err)
	}
	if _, err := expandCalendarTable(recordTableJSON(`[]`, `[]`, records, strings.TrimSuffix(data, "]")+`,0]`)); !errors.Is(err, errCalendarExpanded) {
		t.Fatal("over the value limit:", err)
	}
	// Objects and nulls in lists are entries, also when a record holds them.
	for _, item := range []string{`{"o":[0]}`, `null`, `{"r":1}`} {
		full := calendarEntryLimit / 1024
		records := `[` + repeated(item, 1024) + `,null]`
		data := repeated(`{"r":0}`, full)
		if _, err := expandCalendarTable(recordTableJSON(`[[]]`, `[]`, records, data)); err != nil {
			t.Fatal(item, "at the entry limit:", err)
		}
		over := strings.TrimSuffix(data, "]") + "," + item + "]"
		if _, err := expandCalendarTable(recordTableJSON(`[[]]`, `[]`, records, over)); !errors.Is(err, errCalendarExpanded) {
			t.Fatal(item, "over the entry limit:", err)
		}
	}
}
