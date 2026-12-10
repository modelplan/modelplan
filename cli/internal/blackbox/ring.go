// SPDX-License-Identifier: MIT
package blackbox

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Ring limits (D692): seven days and five megabytes, whichever is reached first.
const (
	KeepFor  = 7 * 24 * time.Hour
	MaxBytes = 5 << 20
	maxLine  = 64 << 10
)

// Dir is the black box folder inside the reader cache.
func Dir(cache string) string { return filepath.Join(cache, "observed", "blackbox") }

func switchPath(cache string) string { return filepath.Join(Dir(cache), "enabled") }
func lastPath(cache string) string   { return filepath.Join(Dir(cache), "last.json") }
func dayPath(cache string, t time.Time) string {
	return filepath.Join(Dir(cache), "rounds-"+t.UTC().Format("20060102")+".jsonl")
}

// Enabled reports whether the owner turned the black box on.
func Enabled(cache string) bool {
	fi, err := os.Lstat(switchPath(cache))
	return err == nil && fi.Mode().IsRegular()
}

// Enable turns recording on. Nothing is recorded before.
func Enable(cache string) error {
	if err := os.MkdirAll(Dir(cache), 0o700); err != nil {
		return err
	}
	return os.WriteFile(switchPath(cache), []byte(now().UTC().Format(time.RFC3339)+"\n"), 0o600)
}

// Disable turns recording off and deletes everything it recorded, previews included.
func Disable(cache string) error {
	if cache == "" {
		return errors.New("no cache")
	}
	return os.RemoveAll(Dir(cache))
}

func dayFiles(cache string) []string {
	entries, err := os.ReadDir(Dir(cache))
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		n := e.Name()
		if e.Type().IsRegular() && strings.HasPrefix(n, "rounds-") && strings.HasSuffix(n, ".jsonl") && len(n) == len("rounds-20060102.jsonl") {
			out = append(out, filepath.Join(Dir(cache), n))
		}
	}
	sort.Strings(out) // oldest day first
	return out
}

func fileDay(path string) (time.Time, bool) {
	n := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(path), "rounds-"), ".jsonl")
	t, err := time.Parse("20060102", n)
	return t, err == nil
}

// prune deletes day files wholly older than KeepFor, then the oldest files while the ring plus need
// would pass MaxBytes. When today's file alone is too big, its oldest lines go.
func prune(cache string, at time.Time, need int) {
	cut := at.Add(-KeepFor)
	files := dayFiles(cache)
	kept := files[:0]
	for _, f := range files {
		if d, ok := fileDay(f); !ok || !d.Add(24*time.Hour).After(cut) {
			_ = os.Remove(f)
			continue
		}
		kept = append(kept, f)
	}
	total := 0
	sizes := map[string]int{}
	for _, f := range kept {
		if fi, err := os.Stat(f); err == nil {
			sizes[f] = int(fi.Size())
			total += int(fi.Size())
		}
	}
	for len(kept) > 1 && total+need > MaxBytes {
		_ = os.Remove(kept[0])
		total -= sizes[kept[0]]
		kept = kept[1:]
	}
	if len(kept) == 1 && total+need > MaxBytes {
		trimFile(kept[0], (MaxBytes-need)*4/5) // trim to 80 % so the next lines append without a rewrite
	}
}

// trimFile keeps the newest whole lines of path within budget bytes.
func trimFile(path string, budget int) {
	b, err := os.ReadFile(path)
	if err != nil {
		return
	}
	lines := bytes.SplitAfter(b, []byte("\n"))
	size, start := 0, len(lines)
	for i := len(lines) - 1; i >= 0; i-- {
		if size+len(lines[i]) > budget {
			break
		}
		size += len(lines[i])
		start = i
	}
	_ = writeAtomic(path, bytes.Join(lines[start:], nil))
}

func writeAtomic(path string, b []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	return os.Rename(name, path)
}

// appendRecord writes one line, after pruning the ring to make room. It writes nothing when the switch
// was turned off while the round ran.
func appendRecord(cache string, rec Record, at time.Time) error {
	if !Enabled(cache) {
		return nil
	}
	line, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	if len(line) > maxLine {
		rec.Responses = stripShapes(rec.Responses)
		if line, err = json.Marshal(rec); err != nil {
			return err
		}
		line = append(line, '\n')
	}
	unlock, ok := lockRing(cache, at)
	if !ok {
		return errors.New("black box busy")
	}
	defer unlock()
	prune(cache, at, len(line))
	f, err := os.OpenFile(dayPath(cache, at), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, werr := f.Write(line)
	cerr := f.Close()
	return errors.Join(werr, cerr)
}

func stripShapes(in []Response) []Response {
	out := make([]Response, len(in))
	for i, r := range in {
		r.Shape = json.RawMessage(`{"$withheld":"size"}`)
		out[i] = r
	}
	return out
}

// lockRing is a create-exclusive lock file, taken over after 30 s (a writer that died).
func lockRing(cache string, at time.Time) (func(), bool) {
	path := filepath.Join(Dir(cache), "ring.lock")
	for i := 0; i < 50; i++ {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			f.Close()
			return func() { os.Remove(path) }, true
		}
		if fi, serr := os.Stat(path); serr == nil && time.Since(fi.ModTime()) > 30*time.Second {
			os.Remove(path)
			continue
		}
		time.Sleep(10 * time.Millisecond)
	}
	return nil, false
}

func lastWindows(cache, key string) (int, bool) {
	m := map[string]int{}
	b, err := os.ReadFile(lastPath(cache))
	if err != nil || json.Unmarshal(b, &m) != nil {
		return 0, false
	}
	n, ok := m[key]
	return n, ok
}

func rememberWindows(cache, key string, n int) {
	m := map[string]int{}
	if b, err := os.ReadFile(lastPath(cache)); err == nil {
		_ = json.Unmarshal(b, &m)
	}
	m[key] = n
	b, _ := json.Marshal(m)
	_ = writeAtomic(lastPath(cache), b)
}

// Records returns the ring's lines from the last KeepFor, oldest first. Each line is decoded and
// sanitized again, so a hand-edited file cannot carry free text out.
func Records(cache string, at time.Time) []Record {
	cut := at.Add(-KeepFor)
	out := []Record{}
	for _, f := range dayFiles(cache) {
		file, err := os.Open(f)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(file)
		sc.Buffer(make([]byte, 0, 4096), maxLine+1)
		for sc.Scan() {
			var r Record
			if json.Unmarshal(sc.Bytes(), &r) != nil || r.At.Before(cut) || r.At.After(at.Add(time.Hour)) {
				continue
			}
			out = append(out, sanitize(r))
		}
		file.Close()
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out
}

// Usage is the ring's size on disk.
func Usage(cache string) (files int, bytes int64) {
	for _, f := range dayFiles(cache) {
		if fi, err := os.Stat(f); err == nil {
			files++
			bytes += fi.Size()
		}
	}
	return files, bytes
}
