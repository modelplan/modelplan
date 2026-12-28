// SPDX-License-Identifier: MIT
package toolcli

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// A wrapper script in PATH can run a program inside another app's bundle although neither its own
// path nor a link target says so (#2985). What a #! file names is therefore judged too.

// ErrScriptNotJudged: a launch script whose target cannot be told from its text. An automatic read
// does not start it; a read the user asked for (WithUserAsked) does. Callers that handle
// ErrInsideAppBundle handle it the same way.
var ErrScriptNotJudged = fmt.Errorf("script_not_judged: cannot tell what this launch script runs: %w", ErrInsideAppBundle)

// scriptMax: a launch wrapper is a small text file. A larger #! file is the program itself (a
// bundled Node CLI, whose text names editors' apps without running them) or, for a shell, a script
// that cannot be judged.
const scriptMax = 64 << 10

type scriptVerdict int

const (
	notScript scriptVerdict = iota // a binary, or nothing readable
	scriptClean
	scriptIntoBundle // names a program or folder inside another app's bundle
	scriptUnjudged
)

var (
	// bundleMention: "<name>.app/Contents" in lowered text, followed by a separator or nothing that
	// continues the word.
	bundleMention = regexp.MustCompile(`\.app/+(?:\./+)*contents(?:$|[^a-z0-9_.-])`)
	// bundleBuilt: a path into a bundle put together from parts: a variable or substitution before
	// "/Contents", or one right after "<name>.app/".
	bundleBuilt = regexp.MustCompile(`(?:\$[a-z_][a-z0-9_]*|\$[0-9@*]|[})])/+contents(?:$|[^a-z0-9_.-])|\.app/+\$`)
	// The two halves of a bundle path split over words: a value ending in "<name>.app", one starting at "Contents".
	bundleHead = regexp.MustCompile(`\.app/*$`)
	bundleTail = regexp.MustCompile(`^(?:\./+)*contents(?:/|$)`)
	// joinedVar: a variable or substitution used as a part of a path.
	joinedVar = regexp.MustCompile(`\$[{(]?[a-z_0-9@*]*[})]?/|/\$`)
	homeVar   = regexp.MustCompile(`\$\{HOME\}|\$HOME\b`)
	homeTilde = regexp.MustCompile(`(^|[\s=:(])~/`)
	// A dirname substitution outside quotes would otherwise split at the parentheses.
	scriptDir = regexp.MustCompile(`^\$\(dirname[ \t]+(?:"\$0"|\$0)\)/`)
)

const scriptWordBreaks = " \t\r\n;|&=:<>(){}`,"

func isScriptWordBreak(r rune) bool { return strings.ContainsRune(scriptWordBreaks, r) }

// judgeScript reads no more of a regular file than scriptMax and one byte, and runs nothing.
func judgeScript(p string) scriptVerdict {
	// A descriptor path names a file of the child, not of this process (the verified Amp copy).
	if p == "" || strings.HasPrefix(p, "/proc/") || strings.HasPrefix(p, "/dev/") {
		return notScript
	}
	if info, err := os.Stat(p); err != nil || !info.Mode().IsRegular() {
		return notScript
	}
	f, err := os.Open(p)
	if err != nil {
		return notScript
	}
	defer f.Close()
	magic := make([]byte, 2)
	if _, err := io.ReadFull(f, magic); err != nil || string(magic) != "#!" {
		return notScript
	}
	// b is the file after "#!"; one byte over the limit tells a larger file.
	b, err := io.ReadAll(io.LimitReader(f, scriptMax-1))
	if err != nil {
		return notScript
	}
	shebang, _, _ := strings.Cut(string(b), "\n")
	if len(b) > scriptMax-2 || bytes.IndexByte(b, 0) >= 0 {
		switch {
		case textNamesBundle(plainScriptText(shebang)) || linksIntoBundle(shellWords(shebang)):
			return scriptIntoBundle
		case shellShebang(shebang):
			return scriptUnjudged
		}
		return scriptClean
	}
	text := plainScriptText(string(b))
	words := shellWords(string(b))
	switch {
	case textNamesBundle(text) || linksIntoBundle(words):
		return scriptIntoBundle
	}
	if shellShebang(shebang) {
		if verdict := shellTargets(p, words); verdict != scriptClean {
			return verdict
		}
	}
	if bundleBuilt.MatchString(asciiLower(text)) || splitBundlePath(words) {
		return scriptUnjudged
	}
	return scriptClean
}

// shellTargets resolves the directory named by $0 as invoked, even when the wrapper itself
// is a symlink. A known bundle target takes precedence over any unresolved command.
func shellTargets(script string, words []string) scriptVerdict {
	verdict := scriptClean
	for i, word := range words {
		prefix := scriptDir.FindString(word)
		if prefix == "" {
			// An unquoted substitution other than dirname splits at '(' and leaves "$".
			if i > 0 && words[i-1] == "exec" && (word == "$" || strings.Contains(word, "$(") || strings.Contains(word, "`")) {
				verdict = scriptUnjudged
			}
			continue
		}
		relative := word[len(prefix):]
		if relative == "" || strings.ContainsAny(relative, "$`*?[") {
			verdict = scriptUnjudged
			continue
		}
		// Keep .. until symlinks have been followed, as the shell does.
		target := filepath.Dir(script) + "/" + relative
		real, err := filepath.EvalSymlinks(target)
		if otherBundle(target) || err == nil && otherBundle(real) {
			return scriptIntoBundle
		}
		if err != nil {
			verdict = scriptUnjudged
		}
	}
	return verdict
}

// splitBundlePath: the words hold a path into another app's bundle in pieces that the shell may put together: both
// halves of it, or one half beside a path joined from a variable. Comments are not among the words.
func splitBundlePath(words []string) bool {
	head, tail, joined := false, false, false
	own := ownBundle()
	for _, word := range words {
		lower := asciiLower(word)
		head = head || bundleHead.MatchString(lower) && (own == "" || bundleRoot(strings.TrimRight(lower, "/")+"/contents/") != own)
		tail = tail || bundleTail.MatchString(lower)
		joined = joined || joinedVar.MatchString(lower)
	}
	return head && tail || (head || tail) && joined
}

// plainScriptText drops quoting and expands $HOME and a leading ~, so a path reads as the shell
// would see it.
func plainScriptText(s string) string {
	return plainHome(strings.NewReplacer(`"`, "", `'`, "", `\`, "").Replace(s))
}

// plainHome expands $HOME and a leading ~.
func plainHome(s string) string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return s
	}
	home = filepath.ToSlash(home)
	s = homeVar.ReplaceAllLiteralString(s, home)
	return homeTilde.ReplaceAllString(s, "${1}"+strings.ReplaceAll(home, "$", "$$")+"/")
}

// textNamesBundle: the text names a path inside another app's bundle, as spelled or through a link
// it names.
func textNamesBundle(text string) bool {
	lower := asciiLower(text)
	own := ownBundle()
	for _, m := range bundleMention.FindAllStringIndex(lower, -1) {
		end := m[0] + len(".app")
		word := lower[strings.LastIndexFunc(lower[:m[0]], isScriptWordBreak)+1 : end]
		if own == "" || bundleRoot(word+"/contents/") != own {
			return true
		}
	}
	return linksIntoBundle(strings.FieldsFunc(text, isScriptWordBreak))
}

// linksIntoBundle: one of the words is an absolute path that links into another app's bundle.
func linksIntoBundle(words []string) bool {
	for _, word := range words {
		if !filepath.IsAbs(word) {
			continue
		}
		if real, err := filepath.EvalSymlinks(word); err == nil && otherBundle(real) {
			return true
		}
	}
	return false
}

// shellWords splits a script at the word breaks the shell would act on, so that a quoted or escaped path keeps its
// spaces; $HOME and a leading ~ are expanded in each word. Lines are read one by one, so an unmatched quote (a comment,
// a here-document) reaches no further than its line. It adds to the plain split, which still reads every part.
func shellWords(script string) []string {
	var words []string
	var word strings.Builder
	end := func() {
		if word.Len() > 0 {
			words = append(words, plainHome(word.String()))
			word.Reset()
		}
	}
	// "${HOME}" would otherwise break at its braces when it is not quoted.
	script = strings.ReplaceAll(strings.ReplaceAll(script, "\\\n", ""), "${HOME}", "$HOME")
	for _, line := range strings.Split(script, "\n") {
		var quote byte
		for i := 0; i < len(line); i++ {
			if quote == 0 && strings.HasPrefix(line[i:], "$(") {
				if prefix := scriptDir.FindString(line[i:]); prefix != "" {
					word.WriteString(prefix)
					i += len(prefix) - 1
					continue
				}
			}
			switch c := line[i]; {
			case quote != 0 && c == quote:
				quote = 0
			case c == '\\' && quote != '\'' && i+1 < len(line) && (quote == 0 || strings.IndexByte("$`\"\\", line[i+1]) >= 0):
				i++
				word.WriteByte(line[i])
			case quote != 0:
				word.WriteByte(c)
			case c == '"' || c == '\'':
				quote = c
			case c == '#' && word.Len() == 0:
				i = len(line)
			case isScriptWordBreak(rune(c)):
				end()
			default:
				word.WriteByte(c)
			}
		}
		end()
	}
	return words
}

// shellShebang: the #! line (without "#!") starts a shell, directly or through env.
func shellShebang(line string) bool {
	fields := strings.Fields(line)
	if len(fields) > 1 && filepath.Base(fields[0]) == "env" {
		fields = fields[1:]
		for len(fields) > 1 && (strings.HasPrefix(fields[0], "-") || strings.Contains(fields[0], "=")) {
			fields = fields[1:]
		}
	}
	if len(fields) == 0 {
		return false
	}
	switch filepath.Base(fields[0]) {
	case "sh", "bash", "zsh", "dash", "ksh", "ash", "fish":
		return true
	}
	return false
}

type userAskedKey struct{}

// WithUserAsked marks ctx as a read the user asked for, which may start a script that an automatic
// read leaves alone.
func WithUserAsked(ctx context.Context) context.Context {
	return context.WithValue(ctx, userAskedKey{}, true)
}

// unjudgedRefusal is ErrScriptNotJudged when an automatic read would start such a script.
func unjudgedRefusal(ctx context.Context, p string) error {
	if asked, _ := ctx.Value(userAskedKey{}).(bool); asked || codexAppAllowed(p) || judgeScript(p) != scriptUnjudged {
		return nil
	}
	return ErrScriptNotJudged
}

// What kind of file a tool program is; doctor reports this word and never a path.
const (
	KindStandalone = "standalone"
	KindScript     = "script"
	KindBundle     = "bundle" // it is inside another app's bundle, or a script that leads into one
)

// RuntimeKind classifies an installed tool program without running it; "" when p is not a file.
func RuntimeKind(p string) string {
	if info, err := os.Stat(p); err != nil || !info.Mode().IsRegular() {
		return ""
	}
	switch v := judgeScript(p); {
	case v == scriptIntoBundle || pathInOtherBundle(p):
		return KindBundle
	case v != notScript:
		return KindScript
	}
	return KindStandalone
}
