// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/klauspost/compress/zstd"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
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
	// Forked after the parent's last turn: the header and the replayed history are stamped with the
	// fork instant, and only the last turn is later. The replay is dropped only by matching the
	// stored parent; an unread parent also gives 3, so its own two responses are checked too.
	const fork, cfg = -2.5 * dayS, `{"model":"codex-fixture","effort":"high"}`
	lines := []string{cx(fork, "session_meta", `{"id":"0199bbbb-0000-7000-8000-000000000002","forked_from_id":"0199aaaa-0000-7000-8000-000000000001","source":"cli"}`)}
	for range 2 {
		lines = append(lines, cxTurnLines(fork, cfg, 0.3, req{out: 300, gen: 0.1, ttft: 0.1})...)
	}
	lines = append(lines, cxTurnLines(-2*dayS, cfg, 30, req{out: 300, gen: 10, ttft: 1})...)
	child := filepath.Join(dir, "rollout-c-0199bbbb-0000-7000-8000-000000000002.jsonl")
	writeLines(t, child, lines...)
	os.Chtimes(child, f.now, f.now)
	z := zstOf(t, f, parent, parent[:len(parent)-len(".jsonl")])
	os.Remove(parent)
	f.run(30, both())
	if n := codexResponses(f.cache); n != 3 {
		t.Fatalf("codex responses %d, want 3 (2 parent + 1 new in the fork)", n)
	}
	if l, _ := loadAccounting(f.cache); len(l.Files[fileKey(z)].Records) != 2 {
		t.Fatalf("compressed parent stored %d responses, want 2", len(l.Files[fileKey(z)].Records))
	}
}

// importedCodex is how many Codex requests the import ledger holds.
func importedCodex(f *fixture) int {
	f.t.Helper()
	l, _ := LoadImported(f.cache)
	n, _ := total(l, "codex")
	return n
}

// cutZst shortens a compressed rollout, as an interrupted write leaves it.
func cutZst(t *testing.T, p string) {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, b[:len(b)/2], 0o600); err != nil {
		t.Fatal(err)
	}
}

// A damaged compressed log is not a finished one: it counts nothing and stays owed, and once it
// reads again it is counted once.
func TestImportRetriesACutZstdRollout(t *testing.T) {
	f := newFixture(t)
	p := f.codexLog("rollout-cut.jsonl", -3, -2)
	plain, _ := os.ReadFile(p)
	z := zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
	os.Remove(p)
	cutZst(t, z)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if n := importedCodex(f); n != 0 || len(l.Coverage["codex"].Retry) != 1 {
		t.Fatalf("cut log: %d requests, retry %+v", n, l.Coverage["codex"].Retry)
	}
	// Codex restores the plain copy under the other name: it is the same owed log.
	os.Remove(z)
	os.WriteFile(p, plain, 0o600)
	for range 2 {
		f.run(30, both())
		l, _ = LoadImported(f.cache)
		if n := importedCodex(f); n != 2 || len(l.Coverage["codex"].Retry) != 0 {
			t.Fatalf("restored log: %d requests, retry %+v", n, l.Coverage["codex"].Retry)
		}
	}
}

// A log that could not be read and was compressed before the next import is still owed, not gone.
func TestImportRetriesALogCompressedSinceItFailed(t *testing.T) {
	f := newFixture(t)
	p := f.codexLog("rollout-owed.jsonl", -3, -2)
	open := importOpen
	t.Cleanup(func() { importOpen = open })
	importOpen = func(string) (*os.File, error) { return nil, os.ErrPermission }
	f.run(30, both())
	importOpen = open
	if n := importedCodex(f); n != 0 {
		t.Fatalf("unreadable log counted %d", n)
	}
	zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
	os.Remove(p)
	f.run(30, both())
	if n := importedCodex(f); n != 2 {
		t.Fatalf("owed log compressed since: %d requests, want 2", n)
	}
}

// Codex can compress a log after the import listed it and before the import opens it.
func TestImportReadsALogCompressedDuringTheRun(t *testing.T) {
	f := newFixture(t)
	f.codexLog("rollout-a.jsonl", -3)
	p := f.codexLog("rollout-b.jsonl", -2)
	moved := false
	_, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, Now: f.now, Admission: both(),
		Codex: &ImportRoot{Dir: f.home, Background: func(string) bool {
			if !moved {
				moved = true
				zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
				os.Remove(p)
			}
			return false
		}}})
	if err != nil {
		t.Fatal(err)
	}
	if n := importedCodex(f); n != 2 || !moved {
		t.Fatalf("requests %d (moved %v), want 2", n, moved)
	}
}

// The same for an owed log: compressed between its lookup and its retry, it is read, not dropped.
func TestImportRetriesALogCompressedDuringTheRun(t *testing.T) {
	f := newFixture(t)
	p := f.codexLog("rollout-owed.jsonl", -3, -2)
	open := importOpen
	t.Cleanup(func() { importOpen = open })
	importOpen = func(string) (*os.File, error) { return nil, os.ErrPermission }
	f.run(30, both())
	importOpen = open
	moved := false
	_, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, Now: f.now, Admission: both(), Codex: &ImportRoot{Dir: f.home},
		Progress: func(int, int) { // first called after the logs are listed, before any is read
			if !moved {
				moved = true
				zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
				os.Remove(p)
			}
		}})
	if err != nil {
		t.Fatal(err)
	}
	if n := importedCodex(f); n != 2 || !moved {
		t.Fatalf("requests %d (moved %v), want 2", n, moved)
	}
}

// The plain twin wins only while the import would read it itself: one too old for the span does
// not hide its compressed copy.
func TestImportStalePlainTwinDoesNotHideZstd(t *testing.T) {
	f := newFixture(t)
	p := f.codexLog("rollout-twin.jsonl", -2)
	zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
	f.run(30, both())
	if n := importedCodex(f); n != 1 {
		t.Fatalf("both copies current: %d requests, want 1", n)
	}
	old := f.now.AddDate(0, 0, -60)
	os.Chtimes(p, old, old)
	os.RemoveAll(f.cache)
	f.run(30, both())
	if n := importedCodex(f); n != 1 {
		t.Fatalf("stale plain copy: %d requests, want 1", n)
	}
}

// Only Codex compresses its logs this way: a .jsonl.zst in another tool's folder is not history.
func TestImportIgnoresZstdOutsideCodex(t *testing.T) {
	f := newFixture(t)
	f.claudeLog("a.jsonl", -3)
	p := f.claudeLog("b.jsonl", -2, -1) // its second request id is in no other log
	zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
	os.Remove(p)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if n, _ := total(l, "claude-code"); n != 1 || len(l.Coverage["claude-code"].Retry) != 0 {
		t.Fatalf("claude requests %d, coverage %+v", n, l.Coverage["claude-code"])
	}
}

// The doctor's count reads compressed rollouts, and reports a damaged one as a failure.
func TestCheckUsageReadsZstdRollouts(t *testing.T) {
	f := newFixture(t)
	p := f.metaLog(filepath.Join(f.home, "sessions", "2026", "10"), "rollout-doctor.jsonl", -2)
	z := zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
	os.Remove(p)
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, "config"))
	t.Setenv("CODEX_HOME", f.home)
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[toolid.LocalHistoryScope(toolid.Codex)] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	check := func() (int, string) {
		n, _, state := CheckUsage(context.Background(), toolid.Codex, home, f.home, f.now, consent.Capture())
		return n, state
	}
	if n, state := check(); n != 1 || state != "" {
		t.Fatalf("compressed: %d sessions, state %q", n, state)
	}
	// A log compressed after the listing is read under its new name.
	late := f.codexLog("rollout-late.jsonl", -1)
	open := importOpen
	t.Cleanup(func() { importOpen = open })
	importOpen = func(path string) (*os.File, error) {
		if _, err := os.Lstat(late); err == nil {
			zstOf(t, f, late, strings.TrimSuffix(late, ".jsonl"))
			os.Remove(late)
		}
		return open(path)
	}
	if n, state := check(); n != 2 || state != "" {
		t.Fatalf("compressed during the check: %d sessions, state %q", n, state)
	}
	importOpen = open
	cutZst(t, z)
	if n, state := check(); n != 0 || state != "FAIL" {
		t.Fatalf("damaged: %d sessions, state %q", n, state)
	}
	os.WriteFile(z, nil, 0o600)
	if n, state := check(); n != 0 || state != "FAIL" {
		t.Fatalf("empty: %d sessions, state %q", n, state)
	}
}

// #2978: an owed log that this run also lists for a new interval is one log, also when Codex
// compresses it after either listing. Read as two, the owed pass replaced the new interval's usage
// while that interval was marked covered.
func TestImportKeepsNewUsageOfAnOwedLogCompressedDuringTheRun(t *testing.T) {
	for _, when := range []string{"between the listings", "after the listings"} {
		t.Run(when, func(t *testing.T) {
			f := newFixture(t)
			dir := filepath.Join(f.home, "sessions", "2026", "10")
			p := f.metaLog(dir, "rollout-owed.jsonl", -3, -2)
			end := f.now
			open, walk := importOpen, importWalkDir
			t.Cleanup(func() { importOpen, importWalkDir = open, walk })
			importOpen = func(string) (*os.File, error) { return nil, os.ErrPermission }
			f.now = t0
			f.run(30, both()) // covers up to t0; the log is owed
			importOpen = open
			f.now = end
			// The thread goes on in the new interval.
			writeLines(t, p, cxTurnLines(dayS, `{"model":"codex-fixture","effort":"high"}`, 30, req{out: 300, gen: 10, ttft: 1})...)
			os.Chtimes(p, f.now, f.now)

			moved := false
			compress := func() {
				if !moved {
					moved = true
					zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
					os.Remove(p)
				}
			}
			o := ImportOptions{Days: 30, Now: f.now, Admission: both(), Codex: &ImportRoot{Dir: f.home}}
			if when == "after the listings" {
				o.Progress = func(int, int) { compress() } // first called once every log is listed
			} else {
				sessions := 0
				importWalkDir = func(root string, fn fs.WalkDirFunc) error {
					if filepath.Base(root) == "sessions" {
						if sessions++; sessions == 2 { // the second listing looks for the owed logs
							compress()
						}
					}
					return walk(root, fn)
				}
			}
			if _, err := Import(context.Background(), f.cache, o); err != nil {
				t.Fatal(err)
			}
			if !moved {
				t.Fatal("the log was not compressed during the run")
			}
			if n := codexResponses(f.cache); n != 3 {
				t.Fatalf("usage has %d responses, want 3 (2 owed + 1 new)", n)
			}
			l, _ := LoadImported(f.cache)
			if n := importedCodex(f); n != 3 || len(l.Coverage["codex"].Retry) != 0 {
				t.Fatalf("turn rows have %d requests, want 3; retry %+v", n, l.Coverage["codex"].Retry)
			}
		})
	}
}

// #2978: the turn rows and the folder names count a thread once too when a copy of it lies in
// archived_sessions, and a copy that goes further still adds its later turns.
func TestImportCountsArchivedCopyOnceInTurnRows(t *testing.T) {
	const name = "rollout-a-0199aaaa-0000-7000-8000-000000000001"
	for _, compressed := range []bool{false, true} {
		f := newFixture(t)
		arch := filepath.Join(f.home, "archived_sessions")
		os.MkdirAll(arch, 0o700)
		live := f.metaLog(filepath.Join(f.home, "sessions", "2026", "10"), name+".jsonl", -4, -3, -2)
		p := f.metaLog(arch, name+".jsonl", -4, -3)
		if compressed {
			for _, c := range []string{live, p} {
				zstOf(t, f, c, strings.TrimSuffix(c, ".jsonl"))
				os.Remove(c)
			}
		}
		res := f.run(30, both())
		if n := importedCodex(f); n != 3 || res.Sources[1].Turns != 3 {
			t.Fatalf("compressed %v: turn rows have %d requests, result %+v, want 3", compressed, n, res.Sources[1])
		}
		l, _ := LoadImported(f.cache)
		turns := 0
		for _, r := range l.Projects {
			turns += r.Turns
		}
		if turns != 3 {
			t.Fatalf("compressed %v: folder rows have %d turns, want 3", compressed, turns)
		}
	}
}

// #2978: an interrupted write can leave a compressed log with no bytes. Even an empty log has a
// zstd frame, so this is a damaged one: it stays owed and is counted once restored.
func TestImportRetriesAnEmptyZstdRollout(t *testing.T) {
	f := newFixture(t)
	p := f.codexLog("rollout-empty.jsonl", -3, -2)
	z := zstOf(t, f, p, strings.TrimSuffix(p, ".jsonl"))
	os.Remove(p)
	whole, _ := os.ReadFile(z)
	for _, size := range []int{0, 1, 3} {
		if err := os.WriteFile(z, whole[:size], 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := readWhole(func() error { return nil }, z, newCodex()); err == nil {
			t.Fatalf("a compressed log cut to %d bytes read as a complete one", size)
		}
	}
	os.WriteFile(z, nil, 0o600)
	f.run(30, both())
	l, _ := LoadImported(f.cache)
	if n := importedCodex(f); n != 0 || len(l.Coverage["codex"].Retry) != 1 {
		t.Fatalf("empty log: %d requests, retry %+v", n, l.Coverage["codex"].Retry)
	}
	os.WriteFile(z, whole, 0o600)
	f.run(30, both())
	l, _ = LoadImported(f.cache)
	if n := importedCodex(f); n != 2 || len(l.Coverage["codex"].Retry) != 0 {
		t.Fatalf("restored log: %d requests, retry %+v", n, l.Coverage["codex"].Retry)
	}
}
