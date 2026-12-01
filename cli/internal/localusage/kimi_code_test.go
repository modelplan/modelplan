package localusage

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func kimiCodeRecord(scope, model string, at time.Time, in, out, read, write int) string {
	return fmt.Sprintf(`{"type":"usage.record","time":%d,"agentId":"main","model":%q,"usageScope":%q,"usage":{"inputOther":%d,"output":%d,"inputCacheRead":%d,"inputCacheCreation":%d}}`+"\n", at.UnixMilli(), model, scope, in, out, read, write)
}

func kimiLegacyRecord(at time.Time, in, out, read, write int) string {
	return fmt.Sprintf(`{"timestamp":%d.25,"message":{"type":"StatusUpdate","payload":{"message_id":"m","token_usage":{"input_other":%d,"output":%d,"input_cache_read":%d,"input_cache_creation":%d}}}}`+"\n", at.Unix(), in, out, read, write)
}

const kimiCodeWire = "wd_proj_abc/session_1/agents/main/wire.jsonl"

func TestKimiCodeWireCountsTurnsOnly(t *testing.T) {
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	at := testNow.Add(-time.Hour)
	body := `{"type":"metadata","protocol_version":"3.0-new"}` + "\n" +
		kimiCodeRecord("turn", "kimi-code/k3-256k", at, 4340, 38, 9216, 2) +
		kimiCodeRecord("session", "kimi-code/k3-256k", at, 99999, 99999, 99999, 99999) +
		kimiCodeRecord("turn", "kimi-code/k3-256k", at.Add(time.Minute), 0, 0, 0, 0) +
		`{"type":"step.end","event":{"usage":{"inputOther":777}}}` + "\n"
	fixtureFile(t, filepath.Join(root, kimiCodeWire), body)
	fixtureFile(t, filepath.Join(root, "wd_proj_abc/session_1/agents/sub/notwire.jsonl"), body)
	r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow)
	if r.Availability != "ok" || len(r.Rows) != 1 {
		t.Fatalf("%+v", r)
	}
	row := r.Rows[0]
	if *row.Input != 4340 || *row.Output != 38 || *row.CacheRead != 9216 || *row.CacheWrite != 2 || row.Model != "k3-256k" {
		t.Fatalf("%+v", row)
	}
}

func TestKimiBothStoresCountMigratedRequestOnce(t *testing.T) {
	a := historyTestAccess(t)
	home, cache := t.TempDir(), t.TempDir()
	legacy := filepath.Join(home, ".kimi", "sessions")
	code := filepath.Join(home, ".kimi-code", "sessions")
	at := testNow.Add(-2 * time.Hour)
	fixtureFile(t, filepath.Join(legacy, "grp/ses/wire.jsonl"), kimiLegacyRecord(at, 10, 2, 5, 1)+kimiLegacyRecord(at.Add(time.Hour), 7, 1, 0, 0))
	fixtureFile(t, filepath.Join(code, kimiCodeWire), kimiCodeRecord("turn", "p/k3", at, 10, 2, 5, 1))
	t.Setenv("KIMI_DATA_DIR", "")
	root := kimiHistoryRoot(home)
	if len(filepath.SplitList(root)) != 2 {
		t.Fatal(root)
	}
	r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow)
	var in, total int64
	models := ""
	for _, row := range r.Rows {
		in += *row.Input
		total++
		models += row.Model + ","
	}
	if in != 17 {
		t.Fatalf("migrated request counted twice or lost: %+v", r.Rows)
	}
	if !strings.Contains(models, "k3") {
		t.Fatal("the copy that names the model was dropped", models)
	}
}

func TestKimiDataDirOverridesDefaultsAndEmptyIsHonest(t *testing.T) {
	home, custom := t.TempDir(), t.TempDir()
	t.Setenv("KIMI_DATA_DIR", custom)
	fixtureFile(t, filepath.Join(home, ".kimi", "sessions", "g/s/wire.jsonl"), "")
	if got := kimiHistoryRoot(home); got != filepath.Join(custom, "sessions") {
		t.Fatalf("missing custom root must stay the only candidate: %s", got)
	}
	if err := os.MkdirAll(filepath.Join(custom, "sessions"), 0o700); err != nil {
		t.Fatal(err)
	}
	if got := kimiHistoryRoot(home); got != filepath.Join(custom, "sessions") {
		t.Fatal(got)
	}
	a := historyTestAccess(t)
	r := RefreshHistory(context.Background(), "kimi", kimiHistoryRoot(home), t.TempDir(), a, testNow)
	if len(r.Rows) != 0 || len(r.Unallocated) != 0 {
		t.Fatalf("empty store invented usage: %+v", r)
	}
}

func kimiInputTotal(r HistoryResult) (total int64) {
	for _, row := range r.Rows {
		total += *row.Input
	}
	return total
}

func TestKimiProductionPathReadsBothStoresOnce(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("KIMI_DATA_DIR", "")
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_HISTORY", "")
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	at := testNow.Add(-2 * time.Hour)
	fixtureFile(t, filepath.Join(home, ".kimi", "sessions", "grp/ses/wire.jsonl"), kimiLegacyRecord(at, 10, 2, 5, 1)+kimiLegacyRecord(at.Add(time.Hour), 7, 1, 0, 0))
	fixtureFile(t, filepath.Join(home, ".kimi-code", "sessions", kimiCodeWire), kimiCodeRecord("turn", "p/k3", at, 10, 2, 5, 1))
	if err := consent.Change(consent.Path(), func(s *consent.State) error { return consent.Set(s, "kimi", true, "native:kimi", "native", testNow) }); err != nil {
		t.Fatal(err)
	}
	root, a := ProductionHistoryAccess(home, "kimi", true)
	if len(filepath.SplitList(root)) != 2 || len(a.Key) != 32 || a.ProfileRef == "" {
		t.Fatalf("two-store root lost admission: %q %+v", root, a)
	}
	if !ProductionHistoryDue(home, cache, testNow) {
		t.Fatal("two-store history never due")
	}
	r := ProductionHistory(home, cache, "kimi", false, testNow)
	if kimiInputTotal(r) != 17 || r.Availability == "consent_required" {
		t.Fatalf("both stores not read once: %+v", r)
	}
}

func TestKimiLegacyCacheRebuildsWithoutDoubleCount(t *testing.T) {
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	at := testNow.Add(-2 * time.Hour)
	wire := filepath.Join(root, "grp/ses/wire.jsonl")
	fixtureFile(t, wire, kimiLegacyRecord(at, 10, 2, 5, 1))
	if r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow); kimiInputTotal(r) != 10 {
		t.Fatalf("%+v", r)
	}
	// Downgrade the cache to what the old decoder wrote: another key, no decoder version.
	s := historyReadState(cache, "kimi", a)
	old := historyState{SchemaVersion: 1, Files: s.Files, Entries: map[string]historyStored{}}
	for _, e := range s.Entries {
		old.Entries["legacy-session-message-key"] = e
	}
	b, _ := json.Marshal(old)
	if err := os.WriteFile(historyPath(cache, "kimi", a), b, 0o600); err != nil {
		t.Fatal(err)
	}
	fixtureFile(t, wire, kimiLegacyRecord(at, 10, 2, 5, 1)+kimiLegacyRecord(at.Add(time.Hour), 7, 1, 0, 0))
	r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow.Add(time.Hour))
	if got := kimiInputTotal(r); got != 17 {
		t.Fatalf("upgrade double counted or lost history: %d %+v", got, r.Rows)
	}
}
