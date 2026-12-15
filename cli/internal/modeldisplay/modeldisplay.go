// SPDX-License-Identifier: MIT

// Package modeldisplay shows a model the verified publication does not list by its own sanitised provider name
// (G3-134, D541). It is the one raw-to-display function: the session strip, the faders and the readers that store a
// model name all read it, so an unlisted model never gets two spellings. The name passes through as the provider wrote
// it (ccusage rust/adapters/antigravity/src/parser/model.rs, commit 5e5c475c); only letters, digits, spaces, dots,
// hyphens and parentheses are allowed, at most 48 characters, and anything else (a key, a path, an e-mail, free
// text with other punctuation) is refused, so it never reaches a screen or a snapshot.
package modeldisplay

import (
	"regexp"
	"strings"
	"unicode"
)

var (
	safe   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 .()-]*$`)
	secret = regexp.MustCompile(`(?i)(^|[-_./ ])(sk|key|token|secret|pk)([-_./ ]|$)`)
	spaces = regexp.MustCompile(` {2,}`)
)

// MaxDisplay is the longest display name; the wire field carries the same bound (modelDisplay maxLength).
const MaxDisplay = 48

// Display returns the sanitised provider name of an unlisted model ("Gemini 4 Hydrogen", "glm-5.4") and whether it
// was fit to show. Runs of spaces collapse to one; a name over MaxDisplay characters is refused, not cut.
func Display(raw string) (string, bool) {
	name := spaces.ReplaceAllString(strings.TrimSpace(raw), " ")
	if len(name) == 0 || len(name) > MaxDisplay || !safe.MatchString(name) || secret.MatchString(name) || strings.EqualFold(name, "unknown") {
		return "", false
	}
	for _, r := range name {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return name, true
		}
	}
	return "", false
}
