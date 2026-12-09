package speed

import (
	"database/sql"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// A Codex thread's title is threads.name in its state database, the app-generated or user-set name. Most threads
// have none (the owner's own database: about half), so the session list would read "Codex · no project · date" for
// them; the thread's title column, which Codex fills with the first message, then names the session (b8-owner-64,
// Pulse's session list titles each row from the session's own task text). The text is cut to one bounded line
// (cleanTitle) and, like every title, is kept only while project labels are on and never leaves this machine. The
// database is opened read-only; only the title of a thread this ledger already tracks is read.

var codexRolloutThread = regexp.MustCompile(`(?i)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$`)

// codexThreadOfPath: the thread id a rollout file name ends with.
func codexThreadOfPath(p string) string {
	if m := codexRolloutThread.FindStringSubmatch(filepath.Base(p)); m != nil {
		return strings.ToLower(m[1])
	}
	return ""
}

// codexStateDBs: the state databases of the Codex home, the newest version first.
func codexStateDBs() []string {
	home := codexHomeDir()
	if home == "" {
		return nil
	}
	type v struct {
		p string
		n int
	}
	var found []v
	for _, dir := range []string{home, filepath.Join(home, "sqlite")} {
		ents, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range ents {
			name := e.Name()
			if strings.HasPrefix(name, "state_") && strings.HasSuffix(name, ".sqlite") {
				if n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(name, "state_"), ".sqlite")); err == nil {
					found = append(found, v{filepath.Join(dir, name), n})
				}
			}
		}
	}
	sort.Slice(found, func(i, j int) bool { return found[i].n > found[j].n })
	out := make([]string, len(found))
	for i, f := range found {
		out[i] = f.p
	}
	return out
}

type codexThreadLabels struct {
	name  string // the actual thread name, also used for the project attribution guard
	title string // display title, which may fall back to the first message
	cwd   string // the thread's working folder, "" when the store has none
}

const maxCodexTitleInput = 1024

// codexLabels resolves one tracked thread per observation. The first-message column is queried only
// while project labels are enabled, and its value is never used for project attribution.
func (l *PerfLedger) codexLabels(thread string) codexThreadLabels {
	if labels, ok := l.codexNames[thread]; ok {
		return labels
	}
	if l.codexNames == nil {
		l.codexNames = map[string]codexThreadLabels{}
	}
	var labels codexThreadLabels
	for _, path := range codexStateDBs() {
		db, err := openRO(path)
		if err != nil {
			continue
		}
		if hasColumns(db, "threads", "id", "name") {
			var n sql.NullString
			if db.QueryRow(`SELECT name FROM threads WHERE id = ?`, thread).Scan(&n) == nil && strings.TrimSpace(n.String) != "" {
				labels.name, labels.title = n.String, n.String
			}
		}
		if hasColumns(db, "threads", "id", "cwd") {
			var c sql.NullString
			if db.QueryRow(`SELECT cwd FROM threads WHERE id = ?`, thread).Scan(&c) == nil {
				labels.cwd = strings.TrimSpace(c.String)
			}
		}
		if l.titles && labels.name == "" && hasColumns(db, "threads", "id", "title") {
			var n sql.NullString
			if db.QueryRow(`SELECT substr(title, 1, ?) FROM threads WHERE id = ?`, maxCodexTitleInput, thread).Scan(&n) == nil {
				labels.title = cleanTitle(n.String)
			}
		}
		db.Close()
		if labels.title != "" || labels.cwd != "" {
			break
		}
	}
	l.codexNames[thread] = labels
	return labels
}

// codexHint is codexLabels as a hint for a session of the thread.
func (l *PerfLedger) codexHint(thread string) sessionHint {
	x := l.codexLabels(thread)
	return sessionHint{cwd: x.cwd, np: nativeProject{Thread: thread, Title: x.name}, title: x.title}
}

// backfillCodexThread fills the recorded sessions of one rollout from its thread, found by the id in the file name.
func (l *PerfLedger) backfillCodexThread(key, thread string) bool {
	changed := false
	var h *sessionHint
	for i := range l.Sessions {
		s := &l.Sessions[i]
		if s.Source != "codex" || s.Key != key || !l.needsBackfill(s) {
			continue
		}
		if h == nil {
			x := l.codexHint(thread)
			h = &x
		}
		changed = l.backfillSession(s, *h) || changed
	}
	return changed
}

// codexHintsByRollout reads every thread of the state databases once, keyed as a session of its rollout is (the file
// key of rollout_path). It reaches sessions whose rollout is no longer among the recent ones, and does not depend on
// the id in the file name. Titles are read only while project labels are on. A database without the columns is skipped.
func (l *PerfLedger) codexHintsByRollout() map[string]sessionHint {
	out := map[string]sessionHint{}
	for _, path := range codexStateDBs() {
		db, err := openRO(path)
		if err != nil {
			continue
		}
		if hasColumns(db, "threads", "id", "rollout_path") {
			name, title, cwd := "''", "''", "''"
			if hasColumns(db, "threads", "name") {
				name = "COALESCE(name, '')"
			}
			if l.titles && hasColumns(db, "threads", "title") {
				title = "COALESCE(substr(title, 1, " + itoa64(maxCodexTitleInput) + "), '')"
			}
			if hasColumns(db, "threads", "cwd") {
				cwd = "COALESCE(cwd, '')"
			}
			if rows, err := db.Query("SELECT id, COALESCE(rollout_path, ''), " + name + ", " + title + ", " + cwd + " FROM threads"); err == nil {
				for rows.Next() {
					var id, rp, n, t, c string
					if rows.Scan(&id, &rp, &n, &t, &c) != nil || rp == "" {
						continue
					}
					key := fileKey(rp)
					if _, done := out[key]; done {
						continue // the newest database first
					}
					h := sessionHint{cwd: strings.TrimSpace(c), np: nativeProject{Thread: strings.ToLower(id), Title: n}, title: n}
					if strings.TrimSpace(n) == "" {
						h.title = cleanTitle(t)
					}
					out[key] = h
				}
				rows.Close()
			}
		}
		db.Close()
	}
	return out
}

// backfillCodex fills the Codex sessions that lack a title or a project from the state databases.
func (l *PerfLedger) backfillCodex() bool {
	if !l.anyNeedsBackfill("codex") {
		return false
	}
	return l.backfillByKey("codex", l.codexHintsByRollout())
}
