package localusage

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func kiroFixture(t *testing.T, name string) string {
	t.Helper()
	b, e := os.ReadFile(filepath.Join("testdata", name))
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}

// Fixtures follow Pulse KiroReader.swift's input: ~/.kiro/sessions/cli/<id>.json headers with a
// sibling <id>.jsonl conversation.
func TestKiroHeaderCountersPerModelAndPrivacy(t *testing.T) {
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	fixtureFile(t, filepath.Join(root, "0b1f6a52-7c1e-4d0a-9a3b-5e2f8c9d1a01.json"), kiroFixture(t, "kiro-session.json"))
	// The conversation sidecar and unrelated stores are never opened (invalid JSON is deliberate).
	fixtureFile(t, filepath.Join(root, "0b1f6a52-7c1e-4d0a-9a3b-5e2f8c9d1a01.jsonl"), kiroFixture(t, "kiro-session.jsonl"))
	fixtureFile(t, filepath.Join(root, "nested", "other.json"), "PRIVATE NESTED")
	r := RefreshHistory(context.Background(), "kiro", root, cache, a, testNow)
	if !r.Beta || r.Measurement != "local-usage" || len(r.Unallocated) != 0 || len(r.Rows) != 1 {
		t.Fatalf("%+v", r)
	}
	row := r.Rows[0]
	if row.Model != "claude-sonnet-4.5" || row.Input == nil || *row.Input != 130 || row.Output == nil || *row.Output != 30 {
		t.Fatalf("%+v", row)
	}
	if row.CacheRead != nil || row.CacheWrite != nil || row.Reasoning != nil {
		t.Fatalf("Kiro has no cache/reasoning counter: %+v", row)
	}
	b, _ := json.Marshal(r)
	for _, secret := range []string{"private-session", "private-message", "PRIVATE", "/private/project", "200000"} {
		if strings.Contains(string(b), secret) {
			t.Fatalf("raw private value escaped: %s", secret)
		}
	}
	if historyAllowed("kiro", "0b1f6a52-7c1e-4d0a-9a3b-5e2f8c9d1a01.jsonl") || historyAllowed("kiro", "settings.json") || historyAllowed("kiro", "nested/other.json") || historyAllowed("kiro", "../x.json") {
		t.Fatal("sidecar or nested file admitted")
	}
}

func TestKiroModelIsNeverUnknown(t *testing.T) {
	for raw, want := range map[string]string{
		"":                       "auto",
		"auto":                   "auto",
		"claude-opus-4.5":        "claude-opus-4.5",
		"acme/Brand New Model!":  "Brand-New-Model",
		"???":                    "auto",
		strings.Repeat("m", 300): strings.Repeat("m", 96),
	} {
		if got := kiroModel(raw); got != want {
			t.Errorf("kiroModel(%q) = %q, want %q", raw, got, want)
		}
	}
	for _, model := range []string{"", "weird model id"} {
		rows, err := decodeKiro([]byte(strings.NewReplacer("@S@", "1792750000", "@MS@", "1792750600000").Replace(kiroHeaderJSON(model))))
		if err != nil || len(rows) != 2 {
			t.Fatal(err, rows)
		}
		for _, row := range rows {
			if row.Model == "" || row.Model == "unknown" {
				t.Fatalf("model %q became %q", model, row.Model)
			}
		}
	}
}

func kiroHeaderJSON(model string) string {
	info := ""
	if model != "" {
		info = `"rts_model_state":{"model_info":{"model_id":"` + model + `"}},`
	}
	return `{"session_state":{` + info + `"conversation_metadata":{"user_turn_metadatas":[{"input_token_count":5,"output_token_count":1,"end_timestamp":@S@},{"input_token_count":7,"end_timestamp":@MS@},{"input_token_count":0,"output_token_count":0}]}}}`
}

func TestKiroTimestampUnitsAndRealCountersOnly(t *testing.T) {
	rows, err := decodeKiro([]byte(strings.NewReplacer("@S@", "1792750000", "@MS@", "1792750000000").Replace(kiroHeaderJSON("auto"))))
	if err != nil || len(rows) != 2 {
		t.Fatal(err, rows)
	}
	want := time.Unix(1792750000, 0).UTC()
	if !rows[0].At.Equal(want) || !rows[1].At.Equal(want) {
		t.Fatalf("seconds and milliseconds must agree: %v %v", rows[0].At, rows[1].At)
	}
	// Zero, negative and missing counters are not measurements: no row, no estimate.
	rows, err = decodeKiro([]byte(`{"session_state":{"conversation_metadata":{"user_turn_metadatas":[{"input_token_count":-4,"output_token_count":0,"end_timestamp":1792750000},{"context_usage_percentage":90}]}}}`))
	if err != nil || len(rows) != 0 {
		t.Fatal(err, rows)
	}
	// A turn without an end time stays undated rather than taking the file's mtime.
	rows, _ = decodeKiro([]byte(kiroHeaderJSON("auto")[:0] + `{"session_state":{"conversation_metadata":{"user_turn_metadatas":[{"input_token_count":3}]}}}`))
	if len(rows) != 1 || !rows[0].At.IsZero() {
		t.Fatal(rows)
	}
	if _, err := decodeKiro([]byte("not json")); err == nil {
		t.Fatal("malformed header accepted")
	}
}
