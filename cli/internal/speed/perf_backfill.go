package speed

import "strings"

// A recorded session gets its title and project when its turns are read. A session read before titles existed, one
// whose Codex rollout was only read from its tail (a long first read starts near the end, so the session's first
// record, which names the folder, was never seen) or one that no new turn has touched since keeps neither, so the
// 30-day 去向 sessions view listed "Codex · no project" rows with no title next to a session strip that had both
// (b11-owner-16). Both views read the same stored sessions; the gap is only that nothing asked the tool's own store
// again. The backfill does: it fills only an empty title or a missing project from what the tool itself keeps
// (Codex threads, ZCode and OpenCode sessions), never replaces one, reads nothing from a log's text and only asks
// for a title while project labels are on (a stored title and label are cleared when they are off).

// sessionHint is what a tool's own store says about one session.
type sessionHint struct {
	cwd   string
	np    nativeProject
	title string
}

// openCodePlaceholder: the titles OpenCode gives a session before it has named it.
func openCodePlaceholder(t string) bool {
	t = strings.ToLower(strings.TrimSpace(t))
	return strings.HasPrefix(t, "new session - ") || strings.HasPrefix(t, "child session - ")
}

// needsBackfill: the session lacks a title (while labels are on) or a project.
func (l *PerfLedger) needsBackfill(s *PerfSession) bool {
	return l.titles && (s.Title == "" || s.ProjectLabel == "" && s.namedProject()) || s.ProjectRef == "" || s.ProjectKind == KindNone
}

// namedProject: the project is a folder with a name of its own, which a label can then show.
func (s *PerfSession) namedProject() bool {
	return s.ProjectKind == KindRepo || s.ProjectKind == KindWorkspace
}

// backfillSession fills s from h and reports whether anything changed.
func (l *PerfLedger) backfillSession(s *PerfSession, h sessionHint) bool {
	if !l.needsBackfill(s) {
		return false
	}
	changed := false
	if l.titles && s.Title == "" {
		if t := cleanTitle(h.title); t != "" {
			s.Title, changed = t, true
		}
	}
	fill := s.ProjectRef == "" || s.ProjectKind == KindNone
	relabel := l.titles && s.ProjectLabel == "" && s.namedProject()
	if l.project != nil && (fill || relabel) && (h.cwd != "" || h.np.ID != "" || h.np.Thread != "") {
		ref, label, kind := s.ProjectRef, s.ProjectLabel, s.ProjectKind
		if fill {
			s.ProjectRef = "" // a bucket from a log that never named a folder is recomputed; a named project is never touched
		}
		l.attribute(s, s.Key, s.Source, h.cwd, h.np, s.GrantEpoch)
		if s.ProjectRef == "" {
			s.ProjectRef, s.ProjectLabel, s.ProjectKind = ref, label, kind
		} else if s.ProjectRef != ref || s.ProjectLabel != label || s.ProjectKind != kind {
			changed = true
		}
	}
	return changed
}

// backfillByKey fills every session of the source from the hints, keyed as the sessions are (Key).
func (l *PerfLedger) backfillByKey(source string, hints map[string]sessionHint) bool {
	changed := false
	for i := range l.Sessions {
		s := &l.Sessions[i]
		if s.Source != source {
			continue
		}
		if h, ok := hints[s.Key]; ok && l.backfillSession(s, h) {
			changed = true
		}
	}
	return changed
}

// anyNeedsBackfill: some session of the source lacks something.
func (l *PerfLedger) anyNeedsBackfill(source string) bool {
	for i := range l.Sessions {
		if s := &l.Sessions[i]; s.Source == source && l.needsBackfill(s) {
			return true
		}
	}
	return false
}
