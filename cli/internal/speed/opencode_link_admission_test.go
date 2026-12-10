package speed

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/profile"
)

// claudeHistory writes a consent store, in a private home, whose Claude local history scope is allowed or denied.
func claudeHistory(t testing.TB, allowed bool) {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv(profile.RootEnv, t.TempDir())
	state := consent.Empty()
	state.StoreEpoch = "0123456789abcdef0123456789abcdef"
	state.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: allowed, ConsentTextVersion: consent.TextVersion}
	b, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	p := consent.Path()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

type linkFixture struct {
	cache, home string
	msg         func(id, provider, content string, at time.Time, out int)
	link        func(id string)
}

func newLinkFixture(t *testing.T) linkFixture {
	t.Helper()
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, OpenCodeDB(home), `
		CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL);
		CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
		CREATE TABLE session_part (message_id TEXT, data TEXT);`)
	exec(t, db, `INSERT INTO session_v2 VALUES ('ses-a', '/redacted')`)
	return linkFixture{cache: cache, home: home,
		msg: func(id, provider, content string, at time.Time, out int) {
			data := fmt.Sprintf(`{"id":%q,"time":{"created":%d,"completed":%d},"model":{"id":"opus","providerID":%q},"content":%s,"tokens":{"input":1000,"output":%d,"reasoning":0,"cache":{"read":0,"write":0}}}`,
				id, ms(at), ms(at.Add(2*time.Second)), provider, content, out)
			exec(t, db, `INSERT INTO session_message VALUES (?, 'ses-a', 'assistant', ?)`, id, data)
		},
		link: func(id string) {
			exec(t, db, `INSERT INTO session_part VALUES (?, '{"type":"text","native":{"sessionID":"claude-x"}}')`, id)
		}}
}

func (f linkFixture) observe(t *testing.T, after time.Duration) {
	t.Helper()
	if err := ObserveOpenCode(f.cache, f.home, Ingest{}, t0.Add(after)); err != nil {
		t.Fatal(err)
	}
}

func (f linkFixture) totals(t *testing.T, after time.Duration) (reqs int, out int64) {
	t.Helper()
	for _, r := range view(t, f.cache, t0.Add(after)).Daily() {
		reqs += r.ObservedRequests
		out += r.ObservedOutputTokens
	}
	return
}

// MP-03. Invariant: a linked request is left out of the OpenCode ledger only while the Claude usage that holds it is in
// the admitted view; with the Claude history denied the OpenCode usage the user allowed is kept.
func TestOpenCodeLinkedRequestIsKeptWhileClaudeHistoryIsDenied(t *testing.T) {
	utc(t)
	claudeHistory(t, false)
	f := newLinkFixture(t)
	f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(10*time.Second), 80)
	f.observe(t, time.Minute)
	if reqs, out := f.totals(t, time.Minute); reqs != 2 || out != 90 {
		t.Fatalf("Claude denied: %d requests %d output, want the linked one kept (2, 90)", reqs, out)
	}
}

// MP-05. Invariant: usage saved by the build that counted linked requests twice is reconciled once, from the admitted
// OpenCode database alone, and only where the database vouches for the whole saved figure. The Seen window is gone here
// (a cursor far past the request), so only the reconciliation can repair it.
func openCodeUpgradeFixture(t *testing.T, claudeAtFirst bool) linkFixture {
	t.Helper()
	claudeHistory(t, claudeAtFirst)
	f := newLinkFixture(t)
	f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(10*time.Second), 80)
	f.observe(t, time.Minute)
	// The build before the rule: no Seen window, no stamp.
	b, err := os.ReadFile(PerfPath(f.cache))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	for _, s := range doc["stores"].(map[string]any) {
		c := s.(map[string]any)
		delete(c, "seen")
		delete(c, "linkRule")
	}
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(PerfPath(f.cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestOpenCodeUpgradeReconcilesVouchedDuplicates(t *testing.T) {
	utc(t)
	f := openCodeUpgradeFixture(t, false) // counted both while Claude was denied: the old build counted them alike
	if reqs, _ := f.totals(t, time.Minute); reqs != 2 {
		t.Fatalf("fixture: %d requests", reqs)
	}
	claudeHistory(t, true) // Claude history is admitted now: its transcript counts the linked request
	f.observe(t, 2*time.Minute)
	if reqs, out := f.totals(t, 2*time.Minute); reqs != 1 || out != 80 {
		t.Fatalf("after reconciliation: %d requests %d output, want 1 and 80", reqs, out)
	}
	f.observe(t, 3*time.Minute)
	if reqs, _ := f.totals(t, 3*time.Minute); reqs != 1 {
		t.Fatalf("reconciled twice: %d requests", reqs)
	}
}

func TestOpenCodeUpgradeLeavesABucketTheDatabaseDoesNotVouchFor(t *testing.T) {
	utc(t)
	f := openCodeUpgradeFixture(t, true) // the rule already kept the linked request out: the bucket is 1 request
	if reqs, _ := f.totals(t, time.Minute); reqs != 1 {
		t.Fatalf("fixture: %d requests", reqs)
	}
	f.observe(t, 2*time.Minute)
	if reqs, out := f.totals(t, 2*time.Minute); reqs != 1 || out != 80 {
		t.Fatalf("a bucket that already excludes the linked request must stay: %d requests %d output", reqs, out)
	}
}

func TestOpenCodeUpgradeWaitsWhileClaudeHistoryIsDenied(t *testing.T) {
	utc(t)
	f := openCodeUpgradeFixture(t, false)
	f.observe(t, 2*time.Minute)
	if reqs, _ := f.totals(t, 2*time.Minute); reqs != 2 {
		t.Fatalf("nothing else counts the linked request while Claude is denied: %d requests", reqs)
	}
	b, _ := os.ReadFile(PerfPath(f.cache))
	if containsBytes(b, `"linkRule":1`) {
		t.Fatal("stamped without reconciling")
	}
}
