// SPDX-License-Identifier: MIT
package speed

import "github.com/modelplan/modelplan/cli/internal/historysource"

// TitleOrigin says where a session's title comes from (#4252). Only a title the person or the tool gave the session is
// kept or shown. A first message is the person's own words to the model and never becomes a title; a title whose origin
// nothing states may be one, so it is treated the same way.
type TitleOrigin string

const (
	TitleNamed        TitleOrigin = "named"         // given by the person or the tool
	TitleFirstMessage TitleOrigin = "first-message" // the tool has only the first message to call the session by
	TitleUnknown      TitleOrigin = "unknown"       // no title, or nothing says where it came from
)

// titleOriginOf is what a title from this tool's own store proves. The source registry says so: its title capability is
// "supported" only for a store that states a title as given.
//
//   - claude-code: named. Its transcript states each title in an entry of its own, set by the user or generated.
//   - codex: named, for a thread's name. Its first message is a separate column (codextitle.go).
//   - opencode: unknown. `opencode run --title` with no value stores the cut prompt in the same column as a given title
//     (published package opencode-linux-x64 1.19.6), and the row does not say which it is.
//   - zcode: unknown. Nothing ZCode stores beside a title, as far as this reader knows its schema, says who wrote it.
func titleOriginOf(source string) TitleOrigin {
	if spec, ok := historysource.Lookup(source); ok && spec.Capabilities.Title == "supported" {
		return TitleNamed
	}
	return TitleUnknown
}

// StatedTitle is the session's title when its origin is stated as given, "" otherwise. Every reader takes the title from
// here, so a ledger read in any other way cannot show one either.
func (s PerfSession) StatedTitle() string {
	if s.TitleOrigin == TitleNamed {
		return s.Title
	}
	return ""
}

// Origin is the origin of the session's title, unknown when none is recorded.
func (s PerfSession) Origin() TitleOrigin {
	switch {
	case s.StatedTitle() != "":
		return TitleNamed
	case s.TitleOrigin == TitleFirstMessage:
		return TitleFirstMessage
	}
	return TitleUnknown
}

// noteTitle keeps what a tool says about the session's title and reports whether that changed anything. A given title
// replaces an earlier one; any other origin never does, and its text is not kept.
func (s *PerfSession) noteTitle(title string, origin TitleOrigin) bool {
	title = cleanTitle(title)
	switch {
	case origin == TitleNamed && title != "":
		if s.Title == title && s.TitleOrigin == TitleNamed {
			return false
		}
		s.Title, s.TitleOrigin = title, TitleNamed
	case origin == TitleFirstMessage && s.Origin() == TitleUnknown:
		s.Title, s.TitleOrigin = "", TitleFirstMessage
	default:
		return false
	}
	return true
}

// clearTitle removes the title and what is known about it.
func (s *PerfSession) clearTitle() bool {
	changed := s.Title != "" || s.TitleOrigin != ""
	s.Title, s.TitleOrigin = "", ""
	return changed
}

// dropUnstatedTitles removes the text of every stored title not stated as given: an earlier version stored a first
// message in the same field. It runs where the ledger is read, so no reader sees one, and the next write erases them.
func (l *PerfLedger) dropUnstatedTitles() bool {
	changed := false
	for i := range l.Sessions {
		if s := &l.Sessions[i]; s.Title != "" && s.TitleOrigin != TitleNamed {
			s.Title, changed = "", true
		}
	}
	return changed
}
