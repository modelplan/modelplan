// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func columnTableJSON(shapes, texts, records, data string) json.RawMessage {
	return json.RawMessage(`{"format":"record-table-v2","shapes":` + shapes + `,"texts":` + texts + `,"records":` + records + `,"data":` + data + `}`)
}

func TestCalendarColumnsMatchRecordTable(t *testing.T) {
	const shapes = `[["widgets","featured"],["id","colour","size","label","source"],["id","note"],["url","checked"],["zh","en"]]`
	const texts = `["Sample widget"]`
	const records = `[{"o":[3,"https://example.test/catalogue",true]}]`
	const want = `{"widgets":[{"id":10,"colour":"red","size":2,"label":"Sample widget","source":{"url":"https://example.test/catalogue","checked":true}},{"id":11,"colour":"blue","size":2,"label":{"zh":"样例","en":"sample"},"source":{"url":"https://example.test/catalogue","checked":true}},{"id":"w-12","note":"retired"},{"id":13,"colour":"red","size":2,"label":"Sample widget","source":{"url":"https://example.test/catalogue","checked":true}}],"featured":{"url":"https://example.test/catalogue","checked":true}}`
	for version, raw := range map[string]json.RawMessage{
		"v1": recordTableJSON(shapes, texts, records, `{"o":[0,[{"o":[1,10,"red",2,{"s":0},{"r":0}]},{"o":[1,11,"blue",2,{"o":[4,"样例","sample"]},{"r":0}]},{"o":[2,"w-12","retired"]},{"o":[1,13,"red",2,{"s":0},{"r":0}]}],{"r":0}]}`),
		"v2": columnTableJSON(shapes, texts, records, `{"o":[0,{"t":[4,[1,[0,1,3],[10,11,13],{"d":[["red","blue"],[0,1,0]]},{"k":2},[{"s":0},{"o":[4,"样例","sample"]},{"s":0}],{"k":{"r":0}}],[2,[2],["w-12"],["retired"]]]},{"r":0}]}`),
	} {
		out, err := expandCalendarTable(raw)
		if err != nil || string(out) != want || cap(out) != len(out) {
			t.Errorf("%s: got %s, %v, measured %d bytes", version, out, err, cap(out))
		}
	}
}

func TestCalendarColumnsNestedAndShared(t *testing.T) {
	raw := columnTableJSON(`[["__proto__","t"],["Key"],["ſecret"]]`, `[]`,
		`[[0,2],[1,0],{"t":[2,[1,null,["<&>","\u2028"]]]},{"r":2}]`,
		`{"t":[3,[0,{"r":0},{"r":3},{"d":[{"r":2},{"r":1}]}],[2,[1],{"k":null}]]}`)
	out, err := expandCalendarTable(raw)
	const want = `[{"__proto__":{"Key":"<&>"},"t":{"Key":"` + "\u2028" + `"}},{"ſecret":null},{"__proto__":{"Key":"` + "\u2028" + `"},"t":{"Key":"<&>"}}]`
	if err != nil || string(out) != want || cap(out) != len(out) {
		t.Fatalf("got %s, %v, measured %d bytes", out, err, cap(out))
	}
}

func TestCalendarColumnsRefuseMalformed(t *testing.T) {
	for name, raw := range map[string]json.RawMessage{
		"duplicate tag":    columnTableJSON(`[]`, `["a"]`, `[]`, `{"s":0,"s":0}`),
		"missing data":     json.RawMessage(`{"format":"record-table-v2","shapes":[],"texts":[],"records":[]}`),
		"extra key":        json.RawMessage(`{"format":"record-table-v2","shapes":[],"texts":[],"records":[],"data":null,"extra":0}`),
		"null text":        columnTableJSON(`[]`, `[null]`, `[]`, `null`),
		"null shape":       columnTableJSON(`[null]`, `[]`, `[]`, `null`),
		"unused duplicate": columnTableJSON(`[["x","x"]]`, `[]`, `[]`, `null`),
		"unused private":   columnTableJSON(`[["ApiKey"]]`, `[]`, `[]`, `null`),
		"unused cycle":     columnTableJSON(`[]`, `[]`, `[{"r":1},{"r":0}]`, `null`),
		"unused tag":       columnTableJSON(`[]`, `[]`, `[{"k":1}]`, `null`),
		"v1 with columns":  recordTableJSON(`[[]]`, `[]`, `[]`, `{"t":[1,[0,null]]}`),
	} {
		out, err := expandCalendarTable(raw)
		if !errors.Is(err, errCalendarTable) || out != nil {
			t.Errorf("%s: %v %s", name, err, out)
		}
	}
	for _, data := range []string{
		`{}`, `{"x":0}`, `{"d":[[],[]]}`, `{"k":0}`, `{"s":0,"r":0}`,
		`{"t":[0,[0,null]]}`, `{"t":[1]}`, `{"t":[1,[]]}`, `{"t":[1,[1,null]]}`,
		`{"t":[1,[0,null],[0,[0]]]}`, `{"t":[1,[0,[]]]}`, `{"t":[2,[0,[0]]]}`,
		`{"t":[2,[0,[0]],[0,[0]]]}`, `{"t":[2,[0,[1,0]]]}`, `{"t":[2,[0,[0,0]]]}`,
		`{"t":[1,[0,[1]]]}`, `{"t":[1,[0,[0.5]]]}`, `{"t":[1,[0,["0"]]]}`,
		`{"t":[1,[1,null]]}`, `{"t":[1,[0,null,[]]]}`, `{"t":[1,[1,null,1]]}`,
		`{"t":[1,[1,null,[]]]}`, `{"t":[1,[1,null,[1,2]]]}`, `{"t":[1,[1,null,{"k":0,"x":1}]]}`,
		`{"t":[1,[1,null,{"d":[[1]]}]]}`, `{"t":[1,[1,null,{"d":[[1],[]]}]]}`,
		`{"t":[1,[1,null,{"d":[[1],[1]]}]]}`, `{"t":[1,[1,null,{"d":[[1],[-1]]}]]}`,
		`{"t":[1,[1,null,{"d":[[1],[0.1]]}]]}`, `{"t":[1,[1,null,{"d":[[1],["0"]]}]]}`,
	} {
		out, err := expandCalendarTable(columnTableJSON(`[[],["x"]]`, `["a"]`, `[1]`, data))
		if !errors.Is(err, errCalendarTable) || out != nil {
			t.Errorf("%s: %v %s", data, err, out)
		}
	}
}

func TestCalendarColumnsLimits(t *testing.T) {
	// One table visit, one constant visit, then one object and one cell per row.
	for _, rows := range []int{999999, 1000000} {
		data := fmt.Sprintf(`{"t":[%d,[0,null,{"k":0}]]}`, rows)
		out, err := expandCalendarTable(columnTableJSON(`[["x"]]`, `[]`, `[]`, data))
		if rows == 999999 && (err != nil || len(out) != rows*8+1) {
			t.Fatal("at the node limit", err, len(out))
		}
		if rows == 1000000 && (!errors.Is(err, errCalendarExpanded) || out != nil) {
			t.Fatal("over the node limit", err)
		}
	}
	// The enclosing array adds exactly one visit to the 2,000,000-node table.
	over := columnTableJSON(`[["x"]]`, `[]`, `[]`, `[{"t":[999999,[0,null,{"k":0}]]}]`)
	if out, err := expandCalendarTable(over); !errors.Is(err, errCalendarExpanded) || out != nil {
		t.Fatal("at 2,000,001 nodes", err, len(out))
	}
	// A single shared text expands to exactly 50,000,000 bytes, then one more.
	for _, extra := range []int{0, 1} {
		// 1,000 rows of 50,000 bytes including each comma, plus one byte
		// for the brackets, minus one character in the first row.
		data := `{"t":[1000,[0,null,{"k":{"s":0}},` + repeated(`"x"`, 1000) + `]]}`
		data = strings.Replace(data, `["x"`, `["`+strings.Repeat("x", extra)+`"`, 1)
		texts := `["` + strings.Repeat("<", 49_983) + `"]`
		out, err := expandCalendarTable(columnTableJSON(`[["x","y"]]`, texts, `[]`, data))
		if extra == 0 && (err != nil || len(out) != calendarTableBytes || cap(out) != len(out)) {
			t.Fatal("at the byte limit", err, len(out))
		}
		if extra == 1 && (!errors.Is(err, errCalendarExpanded) || out != nil) {
			t.Fatal("over the byte limit", err, len(out))
		}
	}
}

func TestCalendarColumnsRecordDepth(t *testing.T) {
	for _, depth := range []int{60, 61} {
		record := strings.Repeat("[", depth) + "0" + strings.Repeat("]", depth)
		// The second use is four levels down including the reference.
		out, err := expandCalendarTable(columnTableJSON(`[["x"]]`, `[]`, `[`+record+`]`, `[{"r":0},{"t":[1,[0,null,{"k":{"r":0}}]]}]`))
		if depth == 60 && err != nil {
			t.Fatal("at the depth limit", err)
		}
		if depth == 61 && (!errors.Is(err, errCalendarTable) || out != nil) {
			t.Fatal("over the depth limit", err)
		}
	}
}

func TestCalendarColumnsStringEscapes(t *testing.T) {
	raw := columnTableJSON(`[["\ud800","\ufffd"]]`, `["\uDFFF\ud83d\ude00"]`, `[]`, `{"o":[0,{"s":0},"\\ud800\u0001<>&"]}`)
	out, err := expandCalendarTable(raw)
	if err != nil || string(out) != `{"\ud800":"\udfff😀","�":"\\ud800\u0001<>&"}` || len(out) != cap(out) {
		t.Fatalf("got %s, %v, measured %d bytes", out, err, cap(out))
	}
}

func TestCalendarColumnsRefuseBeforeAllocatingExpansion(t *testing.T) {
	for name, raw := range map[string]json.RawMessage{
		"oversized row count": columnTableJSON(`[[]]`, `[]`, `[]`, `{"t":[2000000,[0,null]]}`),
		"constant":            columnTableJSON(`[["x"]]`, `["`+strings.Repeat("a", 100)+`"]`, `[]`, `{"t":[900000,[0,null,{"k":{"s":0}}]]}`),
		"key":                 columnTableJSON(`[["`+strings.Repeat("a", 100)+`"]]`, `[]`, `[]`, `{"t":[900000,[0,null,{"k":0}]]}`),
		"unused definition":   columnTableJSON(`[["x"]]`, `[]`, `[{"t":[900000,[0,null,{"k":"`+strings.Repeat("a", 100)+`"}]]}]`, `null`),
	} {
		var out json.RawMessage
		var err error
		taken := allocatedBy(func() { out, err = expandCalendarTable(raw) })
		if !errors.Is(err, errCalendarExpanded) || out != nil || taken > 1<<20 {
			t.Errorf("%s: %v, %d bytes allocated, %d bytes returned", name, err, taken, len(out))
		}
	}
}
