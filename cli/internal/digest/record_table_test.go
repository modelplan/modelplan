package digest

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// testdata/client-v2-packed.json is the codex fixture's client component packed by the
// producer's record codec (schemaVersion 2). Regenerate it whenever that fixture changes:
// the producer's packPublicRecords over component.data, envelope schemaVersion 2.
func TestClientSchemaV2ReadsLikeV1(t *testing.T) {
	var fixture struct {
		Component json.RawMessage `json:"component"`
	}
	b, err := os.ReadFile("../../../codex/tests/fixtures/client-publication.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &fixture); err != nil {
		t.Fatal(err)
	}
	packed, err := os.ReadFile("testdata/client-v2-packed.json")
	if err != nil {
		t.Fatal(err)
	}
	if len(packed) >= len(fixture.Component) {
		t.Fatalf("packed body is not smaller: %d >= %d", len(packed), len(fixture.Component))
	}
	var compactComponent bytes.Buffer // the producer publishes compact JSON
	if err := json.Compact(&compactComponent, fixture.Component); err != nil {
		t.Fatal(err)
	}
	plain, err := Parse(ComponentClient, compactComponent.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	v2, err := Parse(ComponentClient, packed)
	if err != nil {
		t.Fatal(err)
	}
	if len(v2.Models) == 0 || !reflect.DeepEqual(plain, v2) {
		t.Fatal("schemaVersion 2 digest differs from the schemaVersion 1 digest of the same data")
	}
	// The expansion keeps key order and number text: it reproduces the plain data byte for byte.
	var envelope struct {
		Data json.RawMessage `json:"data"`
	}
	_ = json.Unmarshal(packed, &envelope)
	expanded, err := expandRecordTable(envelope.Data)
	if err != nil {
		t.Fatal(err)
	}
	var original struct {
		Data json.RawMessage `json:"data"`
	}
	_ = json.Unmarshal(fixture.Component, &original)
	var compact bytes.Buffer
	if err := json.Compact(&compact, original.Data); err != nil {
		t.Fatal(err)
	}
	if string(expanded) != compact.String() {
		t.Fatal("expanded data is not the original JSON text")
	}
}

func TestRecordTableRejectsMalformedTables(t *testing.T) {
	base := `"format":"record-table-v1","shapes":[["a"]],"texts":["t"]`
	for name, table := range map[string]string{
		"plain object":                         `{"units":{}}`,
		"wrong format":                         `{"format":"record-table-v2","shapes":[],"texts":[],"records":[],"data":null}`,
		"extra key":                            `{` + base + `,"records":[],"data":null,"x":1}`,
		"missing key":                          `{` + base + `,"data":null}`,
		"null arrays":                          `{"format":"record-table-v1","shapes":null,"texts":[],"records":[],"data":null}`,
		"duplicate shape":                      `{"format":"record-table-v1","shapes":[["a","a"]],"texts":[],"records":[],"data":{"o":[0,1,2]}}`,
		"shape arity":                          `{` + base + `,"records":[],"data":{"o":[0,1,2]}}`,
		"bad shape index":                      `{` + base + `,"records":[],"data":{"o":[1,1]}}`,
		"bad text index":                       `{` + base + `,"records":[],"data":{"s":1}}`,
		"fractional index":                     `{` + base + `,"records":[],"data":{"s":0.5}}`,
		"bad record index":                     `{` + base + `,"records":[],"data":{"r":0}}`,
		"cycle":                                `{` + base + `,"records":[{"o":[0,{"r":0}]}],"data":{"r":0}}`,
		"unused bad record":                    `{` + base + `,"records":[{"s":9}],"data":null}`,
		"two-key tag":                          `{` + base + `,"records":[],"data":{"s":0,"r":0}}`,
		"untagged object":                      `{` + base + `,"records":[],"data":{"a":1}}`,
		"null text":                            `{"format":"record-table-v1","shapes":[],"texts":[null],"records":[],"data":{"s":0}}`,
		"null shape key":                       `{"format":"record-table-v1","shapes":[[null]],"texts":[],"records":[],"data":{"o":[0,1]}}`,
		"private field":                        `{"format":"record-table-v1","shapes":[["apiKey"]],"texts":[],"records":[],"data":{"o":[0,1]}}`,
		"shared record past the depth limit":   `{` + base + `,"records":[` + strings.Repeat("[", 55) + strings.Repeat("]", 55) + `],"data":[{"r":0},` + strings.Repeat("[", 10) + `{"r":0}` + strings.Repeat("]", 10) + `]}`,
		"unused records past the total budget": `{"format":"record-table-v1","shapes":[],"texts":["` + strings.Repeat("x", 1<<20) + `"],"records":[` + strings.TrimSuffix(strings.Repeat(`[{"s":0}],`, 9), ",") + `],"data":null}`,
		"too deep":                             `{` + base + `,"records":[],"data":` + strings.Repeat("[", 70) + strings.Repeat("]", 70) + `}`,
	} {
		if _, err := expandRecordTable(json.RawMessage(table)); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	// Repeated references to one large record are bounded by the expanded size.
	big := strings.Repeat("x", 1<<20)
	bomb := `{"format":"record-table-v1","shapes":[],"texts":["` + big + `"],"records":[],"data":[` + strings.TrimSuffix(strings.Repeat(`{"s":0},`, 9), ",") + `]}`
	if _, err := expandRecordTable(json.RawMessage(bomb)); err == nil {
		t.Error("expansion past the limit accepted")
	}
	ok := `{"format":"record-table-v1","shapes":[["b","a"]],"texts":["shared text"],"records":[{"o":[0,{"s":0},1e+21]}],"data":[{"r":0},{"r":0},-0.5]}`
	got, err := expandRecordTable(json.RawMessage(ok))
	if err != nil || string(got) != `[{"b":"shared text","a":1e+21},{"b":"shared text","a":1e+21},-0.5]` {
		t.Fatalf("expand: %s %v", got, err)
	}
}
