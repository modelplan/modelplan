package publication

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/store"
)

// testdata/codex-cache-v2 is what the Codex plugin's disk cache wrote for a schemaVersion 2 client (state.json and
// the manifest); its object is the published bytes in ../digest/testdata/client-v2-packed.json, which the Codex
// plugin stores unchanged. The CLI reads that shared cache, and never a changed object.
func TestLoadsCacheWrittenByCodex(t *testing.T) {
	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS("testdata/codex-cache-v2")); err != nil {
		t.Fatal(err)
	}
	var state store.State
	b, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil || json.Unmarshal(b, &state) != nil {
		t.Fatal("state", err)
	}
	packed, err := os.ReadFile("../digest/testdata/client-v2-packed.json")
	if err != nil {
		t.Fatal(err)
	}
	if hashOf(packed) != state.ComponentHash {
		t.Fatal("fixture object is not the cached component")
	}
	_ = os.MkdirAll(filepath.Join(dir, "objects"), 0o755)
	object := filepath.Join(dir, "objects", state.ComponentHash+".json")
	if err := os.WriteFile(object, packed, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_CACHE", dir)
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	d, s, err := Load(st)
	if err != nil || s.PublicationID != state.PublicationID || len(d.Models) == 0 {
		t.Fatalf("Codex-written cache: %+v %v", s, err)
	}
	// Only an unused record added: the data would expand the same, but the bytes are not the published ones.
	var v map[string]any
	_ = json.Unmarshal(packed, &v)
	table := v["data"].(map[string]any)
	table["records"] = append(table["records"].([]any), map[string]any{"o": []any{0}})
	changed, _ := json.Marshal(v)
	if err := os.WriteFile(object, changed, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Load(st); err == nil {
		t.Fatal("a changed packed object was read")
	}
}
