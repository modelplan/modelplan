// SPDX-License-Identifier: MIT
package testenv

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// RowsSchema reads a rows message as the app does in the one point that Go's own decoder forgives: a key that the wire
// schema declares as a list holds a list. The app refuses the whole message for a null there (#3351).
type RowsSchema struct {
	defs map[string]any
	// Seen counts the lists that were checked, by key.
	Seen map[string]int
}

// ReadRowsSchema reads the published wire schema.
func ReadRowsSchema(t *testing.T) *RowsSchema {
	t.Helper()
	_, here, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("no source path")
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(here), "..", "..", "..", "schema", "app-cli", "app-server.json"))
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Defs map[string]any `json:"$defs"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	return &RowsSchema{defs: file.Defs, Seen: map[string]int{}}
}

// NullLists names every key of a rows snapshot envelope that the schema declares as a list and that holds null.
func (s *RowsSchema) NullLists(t *testing.T, envelope json.RawMessage) (out []string) {
	t.Helper()
	var value any
	if err := json.Unmarshal(envelope, &value); err != nil {
		t.Fatal(err)
	}
	var walk func(node, value any, path, key string)
	walk = func(node, value any, path, key string) {
		n, ok := node.(map[string]any)
		if !ok {
			return
		}
		if ref, ok := n["$ref"].(string); ok {
			def := s.defs[strings.TrimPrefix(ref, "#/$defs/")]
			if def == nil {
				t.Fatalf("the schema has no %s", ref)
			}
			walk(def, value, path, key)
		}
		for _, combined := range []string{"anyOf", "oneOf", "allOf"} {
			branches, _ := n[combined].([]any)
			for _, branch := range branches {
				walk(branch, value, path, key)
			}
		}
		if n["type"] == "array" {
			if value == nil {
				out = append(out, path)
				return
			}
			s.Seen[key]++
			items, _ := value.([]any)
			for _, item := range items {
				walk(n["items"], item, path+"[]", key)
			}
		}
		object, _ := value.(map[string]any)
		properties, _ := n["properties"].(map[string]any)
		for name, v := range object {
			if property, declared := properties[name]; declared {
				walk(property, v, path+"."+name, name)
			} else {
				walk(n["additionalProperties"], v, path+".*", name)
			}
		}
	}
	walk(map[string]any{"$ref": "#/$defs/RowsSnapshotEnvelope"}, value, "rows", "rows")
	return out
}
