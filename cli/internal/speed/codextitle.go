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
		if l.titles && labels.name == "" && hasColumns(db, "threads", "id", "title") {
			var n sql.NullString
			if db.QueryRow(`SELECT substr(title, 1, ?) FROM threads WHERE id = ?`, maxCodexTitleInput, thread).Scan(&n) == nil {
				labels.title = cleanTitle(n.String)
			}
		}
		db.Close()
		if labels.title != "" {
			break
		}
	}
	l.codexNames[thread] = labels
	return labels
}
