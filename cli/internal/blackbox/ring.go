// SPDX-License-Identifier: MIT
package blackbox

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// Ring limits (D692): seven days and five megabytes for the whole folder (lines, previews, state),
// whichever is reached first, checked against what is on disk.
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

var sessionShape = regexp.MustCompile(`^[0-9a-f]{16}$`)

// Session is the current enable session, "" while the black box is off. Each "on" after an "off" starts
// a new session; a round belongs to the session it began in and is never written into another (D692-4).
func Session(cache string) string {
	fi, err := os.Lstat(switchPath(cache))
	if err != nil || !fi.Mode().IsRegular() {
		return ""
	}
	b, err := os.ReadFile(switchPath(cache))
	if err != nil {
		return ""
	}
	var s struct {
		Session string `json:"session"`
	}
	if json.Unmarshal(b, &s) != nil || !sessionShape.MatchString(s.Session) {
		return ""
	}
	return s.Session
}

// Enabled reports whether the owner turned the black box on.
func Enabled(cache string) bool { return Session(cache) != "" }

// Enable turns recording on. Nothing is recorded before. Turning it on while it is on keeps the session.
func Enable(cache string) error {
	if cache == "" {
		return errors.New("no cache")
	}
	if err := os.MkdirAll(filepath.Dir(Dir(cache)), 0o700); err != nil {
		return err
	}
	unlock, ok := lockRing(cache)
	if !ok {
		return errors.New("black box busy")
	}
	defer unlock()
	if Enabled(cache) {
		return nil
	}
	if err := os.MkdirAll(Dir(cache), 0o700); err != nil {
		return err
	}
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return err
	}
	s, _ := json.Marshal(map[string]string{"session": hex.EncodeToString(b[:]), "since": now().UTC().Format(time.RFC3339)})
	return writeAtomic(switchPath(cache), append(s, '\n'))
}

// Disable turns recording off and deletes everything it recorded, previews included.
func Disable(cache string) error {
	if cache == "" {
		return errors.New("no cache")
	}
	if _, err := os.Stat(filepath.Dir(Dir(cache))); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	unlock, ok := lockRing(cache)
	if !ok {
		return errors.New("black box busy")
	}
	defer unlock()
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

// folderBytes is everything in the folder that is not a day file (previews, state).
func folderBytes(cache string, skip map[string]bool) int {
	total := 0
	entries, _ := os.ReadDir(Dir(cache))
	for _, e := range entries {
		p := filepath.Join(Dir(cache), e.Name())
		if skip[p] {
			continue
		}
		if fi, err := e.Info(); err == nil && fi.Mode().IsRegular() {
			total += int(fi.Size())
		}
	}
	return total
}

// prune enforces the limits on disk: expired previews go; day files wholly older than KeepFor go; lines
// older than KeepFor are cut from the remaining files; then the oldest files (and at last the oldest lines)
// go while the folder plus need would pass MaxBytes. The caller holds the ring lock.
func prune(cache string, at time.Time, need int) {
	prunePreviews(cache, at)
	cut := at.Add(-KeepFor)
	files := dayFiles(cache)
	kept := files[:0]
	for _, f := range files {
		if d, ok := fileDay(f); !ok || !d.Add(24*time.Hour).After(cut) {
			_ = os.Remove(f)
			continue
		}
		if d, _ := fileDay(f); d.Before(cut) {
			dropOlder(f, cut) // the day that straddles the cut-off
		}
		kept = append(kept, f)
	}
	inRing := map[string]bool{}
	for _, f := range kept {
		inRing[f] = true
	}
	total := folderBytes(cache, nil)
	sizes := map[string]int{}
	for _, f := range kept {
		if fi, err := os.Stat(f); err == nil {
			sizes[f] = int(fi.Size())
		}
	}
	for len(kept) > 1 && total+need > MaxBytes {
		_ = os.Remove(kept[0])
		total -= sizes[kept[0]]
		kept = kept[1:]
	}
	if len(kept) == 1 && total+need > MaxBytes {
		other := folderBytes(cache, map[string]bool{kept[0]: true})
		trimFile(kept[0], (MaxBytes-need-other)*4/5) // trim to 80 % so the next lines append without a rewrite
	}
}

// dropOlder rewrites path without the lines recorded before cut.
func dropOlder(path string, cut time.Time) {
	b, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var out []byte
	changed := false
	for _, line := range bytes.SplitAfter(b, []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var r struct {
			At time.Time `json:"at"`
		}
		if json.Unmarshal(line, &r) != nil || r.At.Before(cut) {
			changed = true
			continue
		}
		out = append(out, line...)
	}
	if changed {
		_ = writeAtomic(path, out)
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

// Maintain applies the limits now (status, preview and export call it; every append does too).
func Maintain(cache string, at time.Time) {
	if !Enabled(cache) {
		return
	}
	if unlock, ok := lockRing(cache); ok {
		defer unlock()
		if session := Session(cache); session != "" {
			maintainLocked(cache, session, at)
		}
	}
}

// maintainLocked finalizes diagnostics for the active session under the ring lock.
func maintainLocked(cache, session string, at time.Time) {
	prune(cache, at, 0)
	maintainDailyHealth(cache, session, at)
}

// encodeLine is the one canonical spelling of a line; Records accepts only lines spelled exactly so.
func encodeLine(rec Record) ([]byte, error) {
	return json.Marshal(sanitize(rec))
}

// appendRecord writes one line for session, after pruning the ring to make room. It writes nothing
// when the session ended while the round ran.
func appendRecord(cache, session string, rec Record, at time.Time) error {
	unlock, ok := lockRing(cache)
	if !ok {
		return errors.New("black box busy")
	}
	defer unlock()
	if Session(cache) != session {
		return nil
	}
	line, err := encodeLine(rec)
	if err != nil {
		return err
	}
	if len(line)+1 > maxLine {
		rec.Responses = stripShapes(rec.Responses)
		if line, err = encodeLine(rec); err != nil {
			return err
		}
	}
	line = append(line, '\n')
	prune(cache, at, len(line))
	f, err := os.OpenFile(dayPath(cache, at), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, werr := f.Write(line)
	cerr := f.Close()
	if werr == nil && cerr == nil {
		maintainDailyHealth(cache, session, at)
	}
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

// lockRing uses a create-exclusive file beside the ring. Disable can erase the
// entire ring while keeping the lock until the toggle completes.
func lockRing(cache string) (func(), bool) {
	path := filepath.Join(filepath.Dir(Dir(cache)), "blackbox.lock")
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
		if os.IsNotExist(err) {
			return nil, false // the observed directory is unavailable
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

func rememberWindows(cache, session, key string, n int) {
	unlock, ok := lockRing(cache)
	if !ok {
		return
	}
	defer unlock()
	if Session(cache) != session {
		return // never seed a new session's baseline from an old session's round
	}
	m := map[string]int{}
	if b, err := os.ReadFile(lastPath(cache)); err == nil {
		_ = json.Unmarshal(b, &m)
	}
	m[key] = n
	b, _ := json.Marshal(m)
	_ = writeAtomic(lastPath(cache), b)
}

// Records returns the ring's lines from the last KeepFor, oldest first. A line is accepted only when it
// is spelled exactly as the writer spells it after sanitizing (encodeLine): an edited line, a duplicate
// member or a word off its vocabulary drops the line instead of passing it on (D692-2).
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
			if canon, err := encodeLine(r); err != nil || !bytes.Equal(canon, sc.Bytes()) {
				continue
			}
			out = append(out, sanitize(r))
		}
		file.Close()
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out
}

// Usage is the ring's size on disk: day files and the whole folder.
func Usage(cache string) (files int, bytes int64) {
	files = len(dayFiles(cache))
	return files, int64(folderBytes(cache, nil))
}
