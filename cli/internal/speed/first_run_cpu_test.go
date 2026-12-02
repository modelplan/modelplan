// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// firstRunCache imports a generated 30-day history the way the first run does and returns the
// cache and the newest Claude Code logs (the ones an observation pass reads).
func firstRunCache(tb testing.TB, scale, logs int) (string, []string) {
	tb.Helper()
	grantLocalHistory(tb)
	root := tb.TempDir()
	claude, codex := filepath.Join(root, "claude"), filepath.Join(root, "codex")
	genImportFixture(tb, claude, codex, fixtureNow, scale, 1)
	cache := tb.TempDir()
	seedPerf(tb, cache, fixtureNow.Add(-time.Hour))
	res, err := Import(context.Background(), cache, ImportOptions{Days: 30, Claude: &ImportRoot{Dir: claude}, Codex: &ImportRoot{Dir: codex}, Now: fixtureNow, Auto: true})
	if err != nil || res.Cancelled {
		tb.Fatalf("import: %+v %v", res, err)
	}
	type log struct {
		path string
		mod  time.Time
	}
	var all []log
	filepath.WalkDir(filepath.Join(claude, "projects"), func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && filepath.Ext(p) == ".jsonl" {
			if fi, err := d.Info(); err == nil {
				all = append(all, log{p, fi.ModTime()})
			}
		}
		return nil
	})
	sort.Slice(all, func(i, j int) bool { return all[i].mod.After(all[j].mod) })
	var out []string
	for i := 0; i < len(all) && i < logs; i++ {
		out = append(out, all[i].path)
	}
	if len(out) == 0 {
		tb.Fatal("no Claude logs in the fixture")
	}
	return cache, out
}

// observePass is the app's 30 s observation of the active Claude Code logs: one ObserveClaude per
// log, each its own load of the ledgers (reader_writes.go observeClaude).
func observePass(tb testing.TB, cache string, logs []string) {
	for _, l := range logs {
		if err := ObserveClaude(cache, l, false, Ingest{}, fixtureNow); err != nil {
			tb.Fatal(err)
		}
	}
}

// BenchmarkFirstRunAfterImport is the engine's work right after a first-run import
// (first-run-cpu-throttle): "pass" is one observation pass over the 32 newest Claude Code logs
// with nothing new in them, "view" one view of the ledgers admitted to the grant (what every
// cockpit and row query builds). MODELPLAN_IMPORT_FIXTURE_SCALE sets the history size (4 by default).
func BenchmarkFirstRunAfterImport(b *testing.B) {
	old := time.Local
	time.Local = time.UTC
	defer func() { time.Local = old }()
	scale := 4
	if s := os.Getenv("MODELPLAN_IMPORT_FIXTURE_SCALE"); s != "" {
		json.Unmarshal([]byte(s), &scale)
	}
	cache, logs := firstRunCache(b, scale, 32)
	observePass(b, cache, logs) // the first pass after the import records the logs as observed
	b.Run("pass", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			observePass(b, cache, logs)
		}
	})
	b.Run("view", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			if v := (&PerfReadMemo{}).Read(cache, consent.Capture(), fixtureNow); !v.OK {
				b.Fatal("no view")
			}
		}
	})
}

// The memo of the accounting ledger reads exactly as the file: after the import and an
// observation pass (both write it), a load from memory equals a fresh decode, and the views
// built from either are the same. A caller changing what it loaded never reaches the memo.
func TestAccountingMemoReadsAsTheFile(t *testing.T) {
	old := time.Local
	time.Local = time.FixedZone("UTC+8", 8*3600) // non-UTC times take the round-trip path
	defer func() { time.Local = old }()
	cache, logs := firstRunCache(t, 1, 8)
	observePass(t, cache, logs)
	memo, ok := loadAccounting(cache)
	if !ok || len(memo.Files) == 0 {
		t.Fatal("no accounting ledger")
	}
	rowsMemo, sourcesMemo, sessionsMemo := accountingRowsBySession(cache)
	accountingMemo.forget()
	disk, ok := loadAccounting(cache)
	if !ok {
		t.Fatal("unreadable")
	}
	a, _ := json.Marshal(memo)
	d, _ := json.Marshal(disk)
	if string(a) != string(d) {
		t.Fatal("the memo differs from the file")
	}
	accountingMemo.forget()
	rowsDisk, sourcesDisk, sessionsDisk := accountingRowsBySession(cache)
	accountingMemo.forget()
	if again, _, againSessions := accountingRowsBySession(cache); canonicalJSON(again) != canonicalJSON(rowsDisk) || canonicalJSON(againSessions) != canonicalJSON(sessionsDisk) {
		t.Fatal("rows from the same file differ between two builds: the comparison below would mean nothing")
	}
	if canonicalJSON(rowsMemo) != canonicalJSON(rowsDisk) || !reflect.DeepEqual(sourcesMemo, sourcesDisk) || canonicalJSON(sessionsMemo) != canonicalJSON(sessionsDisk) {
		t.Fatal("rows built from the memo differ from rows built from the file")
	}
	// A loaded copy is the caller's: filtering its records in place leaves the memo whole.
	l, _ := loadAccounting(cache)
	for k, f := range l.Files {
		f.Records = f.Records[:0]
		l.Files[k] = f
		delete(l.Files, k)
	}
	again, _ := loadAccounting(cache)
	if b, _ := json.Marshal(again); string(b) != string(d) {
		t.Fatal("a caller's change reached the memo")
	}
	// A ledger replaced by another writer (a new file) is read from the file, not the memo.
	again.Files = map[string]usageFile{}
	raw, _ := json.Marshal(again)
	if err := saveAccountingRaw(cache, raw); err != nil {
		t.Fatal(err)
	}
	if l, ok := loadAccounting(cache); !ok || len(l.Files) != 0 {
		t.Fatalf("a replaced ledger was served from the memo: %d files", len(l.Files))
	}
}

// canonicalJSON: v's JSON with the elements of each top-level slice (and of each map value that is
// a slice) in sorted order, as row building iterates maps.
func canonicalJSON(v any) string {
	b, _ := json.Marshal(v)
	var top any
	json.Unmarshal(b, &top)
	sortAll := func(x any) any {
		xs, ok := x.([]any)
		if !ok {
			return x
		}
		keys := make([]string, len(xs))
		for i, e := range xs {
			k, _ := json.Marshal(e)
			keys[i] = string(k)
		}
		sort.Strings(keys)
		return keys
	}
	switch t := top.(type) {
	case []any:
		top = sortAll(t)
	case map[string]any:
		for k, e := range t {
			t[k] = sortAll(e)
		}
	}
	out, _ := json.Marshal(top)
	return string(out)
}

// saveAccountingRaw writes the ledger as another process would: gzip of raw, by rename, without
// telling the memo.
func saveAccountingRaw(cache string, raw []byte) error {
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	z.Write(raw)
	if err := z.Close(); err != nil {
		return err
	}
	return write(accountingPath(cache), b.Bytes())
}

// Midnight jumps: Santiago skips 2026-09-06 00:00 (forward), Sao Paulo repeats 2018-02-17 23:00
// (backward at midnight). Walking minute by minute through the days around them, in both
// directions, the memo must read as the plain computation (macrevb-1389-1).
func TestDayMemoAcrossMidnightDSTJumps(t *testing.T) {
	old := time.Local
	defer func() { time.Local = old }()
	cases := []struct {
		zone string
		from time.Time
	}{
		{"America/Santiago", time.Date(2026, 9, 4, 12, 0, 0, 0, time.UTC)},
		{"America/Sao_Paulo", time.Date(2018, 2, 15, 12, 0, 0, 0, time.UTC)},
		{"Asia/Beirut", time.Date(2026, 10, 23, 12, 0, 0, 0, time.UTC)},
	}
	for _, c := range cases {
		z, err := time.LoadLocation(c.zone)
		if err != nil {
			t.Skipf("no tzdata for %s", c.zone)
		}
		time.Local = z
		plainDay := func(t time.Time) string { return t.In(z).Format("2006-01-02") }
		plainWindow := func(now time.Time, n int) string {
			l := now.In(z)
			return time.Date(l.Year(), l.Month(), l.Day()-(n-1), 12, 0, 0, 0, z).Format("2006-01-02")
		}
		const steps = 6 * 24 * 60
		for _, backwards := range []bool{false, true} {
			for i := 0; i < steps; i++ {
				k := i
				if backwards {
					k = steps - 1 - i
				}
				x := c.from.Add(time.Duration(k) * time.Minute)
				if got, want := day(x), plainDay(x); got != want {
					t.Fatalf("%s: day(%v) = %s, want %s", c.zone, x, got, want)
				}
				for _, n := range []int{1, 7} {
					if got, want := windowFrom(x, n), plainWindow(x, n); got != want {
						t.Fatalf("%s: windowFrom(%v, %d) = %s, want %s", c.zone, x, n, got, want)
					}
				}
			}
		}
	}
}

// day and windowFrom keep their plain results across zones, day ends and daylight saving.
func TestDayMemoMatchesThePlainComputation(t *testing.T) {
	old := time.Local
	defer func() { time.Local = old }()
	zones := []*time.Location{time.UTC, time.FixedZone("UTC-9:30", -(9*3600 + 1800))}
	for _, name := range []string{"America/Los_Angeles", "Australia/Lord_Howe", "America/Santiago", "Asia/Shanghai", "America/Sao_Paulo", "Asia/Beirut"} {
		if z, err := time.LoadLocation(name); err == nil {
			zones = append(zones, z)
		}
	}
	plainDay := func(t time.Time) string { return t.Local().Format("2006-01-02") }
	plainWindow := func(now time.Time, n int) string {
		l := now.Local()
		return time.Date(l.Year(), l.Month(), l.Day()-(n-1), 12, 0, 0, 0, time.Local).Format("2006-01-02")
	}
	start := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	for _, z := range zones {
		time.Local = z
		for s := int64(0); s < 400*86400; s += 1799 { // half-hour steps, off the hour, across both DST changes
			at := start.Add(time.Duration(s) * time.Second)
			for _, x := range []time.Time{at, at.Add(-time.Nanosecond), at.In(z), at.Add(time.Second / 3)} {
				if got, want := day(x), plainDay(x); got != want {
					t.Fatalf("%s: day(%v) = %s, want %s", z, x, got, want)
				}
				for _, n := range []int{1, 7, 30, 35} {
					if got, want := windowFrom(x, n), plainWindow(x, n); got != want {
						t.Fatalf("%s: windowFrom(%v, %d) = %s, want %s", z, x, n, got, want)
					}
				}
			}
		}
	}
}
