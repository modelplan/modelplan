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
	// A second request of the same size in the same second must still be added
	// after the upgrade, without reading the old prefix as new usage.
	f, err := os.OpenFile(wire, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, writeErr := f.WriteString(strings.Replace(kimiLegacyRecord(at, 10, 2, 5, 1), `"m"`, `"m2"`, 1))
	if err := f.Close(); err != nil || writeErr != nil {
		t.Fatalf("append: %v, close: %v", writeErr, err)
	}
	r = RefreshHistory(context.Background(), "kimi", root, cache, a, testNow.Add(2*time.Hour))
	if got := kimiInputTotal(r); got != 27 {
		t.Fatalf("upgrade followed by append: got %d, want 27", got)
	}
}

func TestKimiLegacyCacheRetainsUncoveredFiles(t *testing.T) {
	for _, remaining := range []string{"removed", "partial", "rescanned"} {
		t.Run(remaining, func(t *testing.T) {
			a := historyTestAccess(t)
			root, cache := t.TempDir(), t.TempDir()
			at := testNow.Add(-2 * time.Hour)
			gone := filepath.Join(root, "grp/gone/wire.jsonl")
			live := filepath.Join(root, "grp/live/wire.jsonl")
			fixtureFile(t, gone, kimiLegacyRecord(at, 10, 2, 5, 1))
			want := int64(10)
			if remaining != "removed" {
				fixtureFile(t, live, kimiLegacyRecord(at, 7, 1, 0, 0))
				want += 7
			}
			if r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow); kimiInputTotal(r) != want {
				t.Fatalf("seed total: got %d, want %d", kimiInputTotal(r), want)
			}
			s := historyReadState(cache, "kimi", a)
			s.KimiDecoder = 0
			old := s.Entries
			s.Entries = map[string]historyStored{}
			var liveID, goneID string
			for _, entry := range old {
				s.Entries["legacy-"+entry.File] = entry
				if *entry.Input == 10 {
					goneID = "legacy-" + entry.File
				} else {
					liveID = "legacy-" + entry.File
				}
			}
			if !historySave(historyPath(cache, "kimi", a), s) {
				t.Fatal("write legacy cache")
			}
			if err := os.Remove(gone); err != nil {
				t.Fatal(err)
			}
			if remaining == "partial" {
				fixtureFile(t, live, kimiLegacyRecord(at, 7, 1, 0, 0)+"{broken\n")
			} else if remaining == "rescanned" {
				fixtureFile(t, live, kimiLegacyRecord(at, 7, 1, 0, 0)+kimiLegacyRecord(at.Add(time.Minute), 3, 1, 0, 0))
				want += 3
			}
			now := testNow.Add(time.Hour)
			RefreshHistory(context.Background(), "kimi", root, cache, a, now)
			if got := kimiInputTotal(ReadHistoryCache(cache, "kimi", a, now)); got != want {
				t.Fatalf("persisted total after migration: got %d, want %d", got, want)
			}
			migrated := historyReadState(cache, "kimi", a)
			if _, kept := migrated.Entries[goneID]; !kept {
				t.Fatal("removed source's cached turn was replaced")
			}
			if _, kept := migrated.Entries[liveID]; liveID != "" && kept != (remaining == "partial") {
				t.Fatalf("live source's old key kept = %t after %s rescan", kept, remaining)
			}
			if remaining == "partial" {
				fixtureFile(t, live, kimiLegacyRecord(at, 7, 1, 0, 0)+kimiLegacyRecord(at.Add(time.Minute), 3, 1, 0, 0))
				r := RefreshHistory(context.Background(), "kimi", root, cache, a, now.Add(time.Hour))
				if got := kimiInputTotal(r); got != 20 {
					t.Fatalf("replay after repair: got %d, want 20", got)
				}
			}
		})
	}
}

func TestKimiSameSecondSameSizeTurnsStayDistinct(t *testing.T) {
	for _, store := range []string{"legacy", "code"} {
		t.Run(store, func(t *testing.T) {
			a := historyTestAccess(t)
			root, cache := t.TempDir(), t.TempDir()
			at := testNow.Add(-time.Hour)
			for _, session := range []string{"session_1", "session_2"} {
				if store == "legacy" {
					fixtureFile(t, filepath.Join(root, "wd_proj_abc", session, "wire.jsonl"), kimiLegacyRecord(at, 10, 2, 5, 1))
				} else {
					wire := strings.Replace(kimiCodeWire, "session_1", session, 1)
					fixtureFile(t, filepath.Join(root, wire), kimiCodeRecord("turn", "p/k3", at, 10, 2, 5, 1))
				}
			}
			r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow)
			if got := kimiInputTotal(r); got != 20 {
				t.Fatalf("distinct turns: got %d, want 20", got)
			}
		})
	}
}

func TestKimiCrossStoreTurnsMatchOneForOne(t *testing.T) {
	for _, extra := range []string{"legacy", "code"} {
		t.Run(extra, func(t *testing.T) {
			a := historyTestAccess(t)
			legacy, code, cache := t.TempDir(), t.TempDir(), t.TempDir()
			root := strings.Join([]string{legacy, code}, string(os.PathListSeparator))
			at := testNow.Add(-time.Hour)
			line := kimiCodeRecord("turn", "p/k3", at, 10, 2, 5, 1)
			fixtureFile(t, filepath.Join(legacy, "grp/ses/wire.jsonl"), kimiLegacyRecord(at, 10, 2, 5, 1))
			fixtureFile(t, filepath.Join(code, kimiCodeWire), line)
			r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow)
			if got := kimiInputTotal(r); got != 10 || len(r.Rows) != 1 || r.Rows[0].Model != "k3" {
				t.Fatalf("one migrated turn: got %d, want 10 attributed to k3: %+v", got, r.Rows)
			}
			if extra == "legacy" {
				fixtureFile(t, filepath.Join(legacy, "grp/other/wire.jsonl"), kimiLegacyRecord(at, 10, 2, 5, 1))
			} else {
				// Same timestamp, same model, same file, two distinct records.
				fixtureFile(t, filepath.Join(code, kimiCodeWire), line+line)
			}
			r = RefreshHistory(context.Background(), "kimi", root, cache, a, testNow.Add(time.Hour))
			if got := kimiInputTotal(r); got != 20 {
				t.Fatalf("one pair and one independent turn: got %d, want 20", got)
			}
			var named int64
			for _, row := range r.Rows {
				if row.Model == "k3" {
					named = *row.Input
				}
			}
			want := int64(10)
			if extra == "code" {
				want = 20
			}
			if named != want {
				t.Fatalf("Kimi Code model attribution: got %d, want %d", named, want)
			}
		})
	}
}

func TestKimiVersionOneCachePairsRetainedTurnAcrossStores(t *testing.T) {
	a := historyTestAccess(t)
	code, legacy, cache := t.TempDir(), t.TempDir(), t.TempDir()
	root := strings.Join([]string{code, legacy}, string(os.PathListSeparator))
	at := testNow.Add(-2 * time.Hour)
	wire := filepath.Join(code, kimiCodeWire)
	fixtureFile(t, wire, kimiCodeRecord("turn", "p/k3", at, 10, 2, 5, 1))
	if r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow); kimiInputTotal(r) != 10 {
		t.Fatalf("seed Code cache: %+v", r)
	}
	s := historyReadState(cache, "kimi", a)
	s.KimiDecoder = 1
	for id, entry := range s.Entries {
		delete(s.Entries, id)
		s.Entries["version-one-key"] = historyStored{
			File: entry.File, At: entry.At, CapturedAt: entry.CapturedAt, Model: entry.Model, HistoryCounts: entry.HistoryCounts,
		}
	}
	if !historySave(historyPath(cache, "kimi", a), s) {
		t.Fatal("write version-one cache")
	}
	if err := os.Remove(wire); err != nil {
		t.Fatal(err)
	}
	fixtureFile(t, filepath.Join(legacy, "grp/ses/wire.jsonl"), kimiLegacyRecord(at, 10, 2, 5, 1))
	r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow.Add(time.Hour))
	if got := kimiInputTotal(r); got != 10 || len(r.Rows) != 1 || r.Rows[0].Model != "k3" {
		t.Fatalf("retained Code copy: got %d, want 10 attributed to k3: %+v", got, r.Rows)
	}
}

func TestKimiProductionProfileSurvivesStoreChanges(t *testing.T) {
	for _, previousBoth := range []bool{false, true} {
		t.Run(fmt.Sprintf("previous-both-%t", previousBoth), func(t *testing.T) {
			testenv.IsolateHome(t)
			t.Setenv("KIMI_DATA_DIR", "")
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_HISTORY", "")
			home, _ := os.UserHomeDir()
			cache := t.TempDir()
			at := testNow.Add(-2 * time.Hour)
			legacy := filepath.Join(home, ".kimi", "sessions")
			code := filepath.Join(home, ".kimi-code", "sessions")
			legacyWire := filepath.Join(legacy, "grp/ses/wire.jsonl")
			codeWire := filepath.Join(code, kimiCodeWire)
			fixtureFile(t, legacyWire, kimiLegacyRecord(at, 10, 2, 5, 1)+kimiLegacyRecord(at.Add(time.Minute), 7, 1, 0, 0))
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, "kimi", true, "native:kimi", "native", testNow)
			}); err != nil {
				t.Fatal(err)
			}
			_, a := ProductionHistoryAccess(home, "kimi", true)
			oldAccess := func(root string) HistoryAccess {
				return HistoryAccess{Allowed: true, Key: a.Key, Admission: a.Admission, CaptureAllowed: a.CaptureAllowed,
					ProfileRef: historyHash(a.Key, "production/profile", "kimi\x00"+root)}
			}
			if got := kimiInputTotal(RefreshHistory(context.Background(), "kimi", legacy, cache, oldAccess(legacy), testNow)); got != 17 {
				t.Fatalf("legacy-only seed = %d, want 17", got)
			}
			codeTurns := kimiCodeRecord("turn", "p/k3", at, 10, 2, 5, 1) + kimiCodeRecord("turn", "p/k3", at.Add(2*time.Minute), 4, 1, 0, 0)
			fixtureFile(t, codeWire, codeTurns)
			if previousBoth {
				// A previous dual-store cache has replayed the shared turn, but
				// the other retained legacy turn has already rotated out.
				fixtureFile(t, legacyWire, kimiLegacyRecord(at, 10, 2, 5, 1))
				both := strings.Join([]string{legacy, code}, string(os.PathListSeparator))
				if got := kimiInputTotal(RefreshHistory(context.Background(), "kimi", both, cache, oldAccess(both), testNow.Add(time.Hour))); got != 14 {
					t.Fatalf("dual-store seed = %d, want 14", got)
				}
			}
			if err := os.Rename(legacy, legacy+".inactive"); err != nil {
				t.Fatal(err)
			}
			now := testNow.Add(2 * time.Hour)
			want := int64(17)
			if previousBoth {
				want = 21
			}
			if r := ProductionHistory(home, cache, "kimi", true, now); kimiInputTotal(r) != want {
				t.Fatalf("retained usage before refresh = %d, want %d: %+v", kimiInputTotal(r), want, r)
			}
			fixtureFile(t, codeWire, codeTurns+kimiCodeRecord("turn", "p/k3", at.Add(3*time.Minute), 3, 1, 0, 0))
			if r := ProductionHistory(home, cache, "kimi", false, now); kimiInputTotal(r) != 24 {
				t.Fatalf("after store transition = %d, want 24: %+v", kimiInputTotal(r), r)
			}
			if err := os.Rename(code, code+".inactive"); err != nil {
				t.Fatal(err)
			}
			_, changed := ProductionHistoryAccess(home, "kimi", false)
			if changed.ProfileRef != a.ProfileRef {
				t.Fatalf("availability changed the profile: %q -> %q", a.ProfileRef, changed.ProfileRef)
			}
			if r := ProductionHistory(home, cache, "kimi", true, now); kimiInputTotal(r) != 24 {
				t.Fatalf("after both stores rotated = %d, want 24: %+v", kimiInputTotal(r), r)
			}
		})
	}
}

// macrev2-1425-1: an existing version-2 cache already pairs migrated copies at
// read time, so a cache-only read before any replay counts the turn once.
func TestReview1425CacheOnlyV2CountsMigratedTurnOnce(t *testing.T) {
	a := historyTestAccess(t)
	code, legacy, cache := t.TempDir(), t.TempDir(), t.TempDir()
	root := strings.Join([]string{code, legacy}, string(os.PathListSeparator))
	at := testNow.Add(-2 * time.Hour)
	fixtureFile(t, filepath.Join(code, kimiCodeWire), kimiCodeRecord("turn", "p/k3", at, 10, 2, 5, 1))
	fixtureFile(t, filepath.Join(legacy, "grp/ses/wire.jsonl"), kimiLegacyRecord(at, 10, 2, 5, 1))
	if r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow); kimiInputTotal(r) != 10 {
		t.Fatalf("seed pair: %+v", r)
	}
	s := historyReadState(cache, "kimi", a)
	s.KimiDecoder = 2
	if !historySave(historyPath(cache, "kimi", a), s) {
		t.Fatal("write version-two cache")
	}
	if got := kimiInputTotal(ReadHistoryCache(cache, "kimi", a, testNow)); got != 10 {
		t.Fatalf("cache-only V2: input=%d want 10", got)
	}
	if got := kimiInputTotal(RefreshHistory(context.Background(), "kimi", root, cache, a, testNow.Add(time.Hour))); got != 10 {
		t.Fatalf("after replay: input=%d want 10", got)
	}
}
