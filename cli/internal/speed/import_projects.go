// SPDX-License-Identifier: MIT
package speed

import (
	"path/filepath"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// HIST-IMP-10 (D168): imported history also keeps the project folder's name, as per-day sums.
// Only the last component of a turn's working directory is kept: never the path above it, a file
// name, a prompt, a reply or an id. The sums live in imported.json beside the imported rows, on
// this machine only, and go with them ("Remove imported history", a revoke of the history grant).

// ImportProject is one local day of one tool's turns in one project folder.
type ImportProject struct {
	Day    string `json:"day"`
	Source string `json:"source"`
	// Name is the folder's own name (the last path component), never a path.
	Name                 string      `json:"name"`
	ObservedOutputTokens int64       `json:"observedOutputTokens"`
	Turns                int         `json:"turns"`
	GrantEpoch           *GrantEpoch `json:"grantEpoch,omitempty"`
}

const (
	maxFolderName     = 200
	maxImportProjects = maxRows
)

type importProjectKey struct{ day, name string }

// projectsVersion: the version of the folder naming a span was read with. 2 is the live resolver's rules
// (D470); a span read with 1 (the plain last component) is read once more for names.
const projectsVersion = 2

// FolderName is the last component of an absolute working directory, "" when there is none worth
// keeping (relative, root, too long, or holding control characters). Imports do not use it to name a
// project: they take the live resolver's label and only clean it with safeName.
func FolderName(cwd string) string {
	if cwd == "" || len(cwd) > 4096 || !filepath.IsAbs(cwd) {
		return ""
	}
	return safeName(filepath.Base(filepath.Clean(cwd)))
}

// safeName keeps a folder name only when it is a name: not empty or a separator, valid text with no
// control characters, at most maxFolderName characters.
func safeName(name string) string {
	if name == "" || name == "." || name == string(filepath.Separator) || !utf8.ValidString(name) {
		return ""
	}
	if strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return ""
	}
	if r := []rune(name); len(r) > maxFolderName {
		name = string(r[:maxFolderName])
	}
	return name
}

// projectName is the label the live resolver gives the turn's working directory (D470, the same code as the
// ledger's sessions): never the home folder, the account name, a temp or id-like folder; a linked worktree
// takes its repository's label, a generic checkout its origin's name. "" for a bucket or when no project key exists.
func (j *importJob) projectName(cwd string) string {
	if cwd == "" {
		return ""
	}
	if !j.namerReady {
		j.namerReady = true
		// The live resolver's rules, but it is never saved: a name learned from imported history is kept only
		// in imported.json, which Remove and a revoke delete. It still reads what live recording remembered.
		if key := projectKey(j.cache); key != nil {
			j.namer = newProjectResolver(j.cache, key, true).resolve
		}
	}
	if j.namer == nil {
		return ""
	}
	if name, ok := j.names[cwd]; ok {
		return name
	}
	name := safeName(j.namer(j.source, cwd, nativeProject{}).Label)
	if j.names == nil {
		j.names = map[string]string{}
	}
	j.names[cwd] = name
	return name
}

// addProject adds one read turn to the run's per-day, per-folder sums.
func (j *importJob) addProject(t turn) {
	if j.noProjects {
		return
	}
	name := j.projectName(t.cwd)
	if name == "" {
		return
	}
	if j.projects == nil {
		j.projects = map[importProjectKey]*ImportProject{}
	}
	k := importProjectKey{day(t.at), name}
	p := j.projects[k]
	if p == nil {
		p = &ImportProject{Day: k.day, Source: j.source, Name: name}
		j.projects[k] = p
	}
	for _, q := range t.all {
		if q.cfg.model != "" {
			p.ObservedOutputTokens += q.out
		}
	}
	p.Turns++
}

// projectRows are the run's sums, oldest day first.
func (j *importJob) projectRows() []ImportProject {
	out := make([]ImportProject, 0, len(j.projects))
	for _, p := range j.projects {
		out = append(out, *p)
	}
	sort.Slice(out, func(a, b int) bool {
		if out[a].Day != out[b].Day {
			return out[a].Day < out[b].Day
		}
		return out[a].Name < out[b].Name
	})
	return out
}

// mergeProject adds a day's sums to the ledger's entry of the same day, tool and folder.
func (l *ImportLedger) mergeProject(p ImportProject) {
	for i := range l.Projects {
		x := &l.Projects[i]
		if x.Day == p.Day && x.Source == p.Source && x.Name == p.Name && sameEpoch(x.GrantEpoch, p.GrantEpoch) {
			x.ObservedOutputTokens += p.ObservedOutputTokens
			x.Turns += p.Turns
			return
		}
	}
	l.Projects = append(l.Projects, p)
}

// pruneProjects keeps the days the rows keep, and at most maxImportProjects entries (newest).
func (l *ImportLedger) pruneProjects(from string) {
	kept := l.Projects[:0]
	for _, p := range l.Projects {
		if p.Day >= from {
			kept = append(kept, p)
		}
	}
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].Day < kept[j].Day })
	if len(kept) > maxImportProjects {
		kept = kept[len(kept)-maxImportProjects:]
	}
	l.Projects = kept
}
