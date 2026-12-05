// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/klauspost/compress/zstd"
)

// zstOf replaces a rollout with its .jsonl.zst twin (Codex compresses cold rollouts), keeping
// the modification time, and returns the new path.
func zstOf(t *testing.T, f *fixture, p, to string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	fi, _ := os.Stat(p)
	enc, err := zstd.NewWriter(nil)
	if err != nil {
		t.Fatal(err)
	}
	out := to + ".jsonl.zst"
	if err := os.MkdirAll(filepath.Dir(out), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(out, enc.EncodeAll(b, nil), 0o600); err != nil {
		t.Fatal(err)
	}
	os.Chtimes(out, fi.ModTime(), fi.ModTime())
	return out
}

// D507 step 3 / ccusage codex reader.rs: a rollout Codex compressed to .jsonl.zst is history too,
// in sessions and in archived_sessions.
func TestImportReadsCodexZstdRollouts(t *testing.T) {
	f := newFixture(t)
	live := f.codexLog("rollout-live.jsonl", -2)
	zstOf(t, f, live, live[:len(live)-len(".jsonl")])
	os.Remove(live)
	p := f.codexLog("rollout-archived.jsonl", -6, -5)
	zstOf(t, f, p, filepath.Join(f.home, "archived_sessions", "rollout-archived"))
	os.Remove(p)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if r, _ := total(l, "codex"); r != 3 {
		t.Fatalf("codex requests %d, want 3 (compressed live 1 + compressed archived 2)", r)
	}
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if r, _ := total(l, "codex"); r != 3 {
		t.Fatalf("second import counted %d, want 3", r)
	}
}

// metaLog is a Codex rollout with a session id, as Codex always writes one: copies of the thread
// (a restored .zst, an archived copy, a fork's replayed prefix) then carry the same id.
func (f *fixture) metaLog(dir, name string, offsets ...float64) string {
	lines := []string{cx(offsets[0]*dayS, "session_meta", `{"id":"0199aaaa-0000-7000-8000-000000000001","source":"cli"}`)}
	for _, o := range offsets {
		lines = append(lines, cxTurnLines(o*dayS, `{"model":"codex-fixture","effort":"high","cwd":"/`+canaryPath+`"}`, 30, req{out: 300, gen: 10, ttft: 1})...)
	}
	p := filepath.Join(dir, name)
	writeLines(f.t, p, lines...)
	os.Chtimes(p, f.now, f.now)
	return p
}

func codexResponses(cache string) int {
	rows, _ := accountingRows(cache)
	n := 0
	for _, r := range rows {
		if r.Source == "codex" {
			n += r.ObservedRequests
		}
	}
	return n
}

// Codex restores a compressed rollout before removing the .zst, and a fork or an archive keeps a
// copy of the thread: the plain file, its compressed twin and a copy in archived_sessions are one
// thread, and every response is counted once.
func TestImportCountsPlainZstdAndArchivedCopiesOnce(t *testing.T) {
	f := newFixture(t)
	dir := filepath.Join(f.home, "sessions", "2026", "10")
	p := f.metaLog(dir, "rollout-a-0199aaaa-0000-7000-8000-000000000001.jsonl", -4, -3)
	zstOf(t, f, p, p[:len(p)-len(".jsonl")])
	arch := filepath.Join(f.home, "archived_sessions")
	zstOf(t, f, p, filepath.Join(arch, "rollout-a-0199aaaa-0000-7000-8000-000000000001"))
	f.run(30, both())
	if n := codexResponses(f.cache); n != 2 {
		t.Fatalf("codex responses %d, want 2 (one thread, three copies)", n)
	}
	// The same thread after Codex removed the plain file: only compressed copies remain.
	os.Remove(p)
	f.run(30, both())
	if n := codexResponses(f.cache); n != 2 {
		t.Fatalf("after the plain copy was removed %d, want 2", n)
	}
}

// A forked thread replays its parent's history under a new id and then adds its own responses:
// the replayed ones are not counted twice, also when the parent is compressed.
func TestImportForkOfCompressedParentCountsReplayOnce(t *testing.T) {
	f := newFixture(t)
	dir := filepath.Join(f.home, "sessions", "2026", "10")
	parent := f.metaLog(dir, "rollout-p-0199aaaa-0000-7000-8000-000000000001.jsonl", -4, -3)
	child := f.metaLog(dir, "rollout-c-0199bbbb-0000-7000-8000-000000000002.jsonl", -4, -3, -2)
	b, _ := os.ReadFile(child)
	_, turns, _ := strings.Cut(string(b), "\n")
	meta := cx(-2*dayS, "session_meta", `{"id":"0199bbbb-0000-7000-8000-000000000002","forked_from_id":"0199aaaa-0000-7000-8000-000000000001","source":"cli"}`)
	if err := os.WriteFile(child, []byte(meta+"\n"+turns), 0o600); err != nil {
		t.Fatal(err)
	}
	os.Chtimes(child, f.now, f.now)
	zstOf(t, f, parent, parent[:len(parent)-len(".jsonl")])
	os.Remove(parent)
	f.run(30, both())
	if n := codexResponses(f.cache); n != 3 {
		t.Fatalf("codex responses %d, want 3 (2 parent + 1 new in the fork)", n)
	}
}
