// SPDX-License-Identifier: MIT
// D493: approved decisions are protected by tests, not by mentions. Two pure checks on a PR's file patches
// (the `patch` field of GET /pulls/N/files) and body; rules.mjs turns a problem into a failing modelplan-gates status.
//
// NAMING CONVENTION (D493): a decision ID counts only as a delimited token. In JS/TS titles, t.Run titles and `// D<n>` comments:
// D<n> with no letter or digit before or after it ("D12 title", "(D12)", "x - D12"). In Go function names: right after `Test` or
// `_` (TestD493Foo, TestFoo_D493_Bar). In Swift function names: right after `test` or `_` (testD493Foo, testFoo_D493). So
// TestCLID123Example and a build label such as "A-D12B" do NOT name D123 or D12. Name decision tests that way.
// Detected (a "test line" is one line of a test file that names a decision D<n> in a test title or test name):
//   JS/TS  test(...) it(...) describe(...) (also .skip/.only/.todo/.concurrent), e.g. test("D12 title", ...)
//   Go     func Test...D<n>..., t.Run("...D<n>...", and a `// D<n>` comment line (the title comment of the next test)
//   Swift  func test...D<n>...
// Pair equal titles one copy at a time, first within each file, then across files. Ignore declarations in line comments and
//   in block comments, on both sides of the diff.
// Rule 1: each unpaired removal (including in a deleted file) fails, unless the
//   body says `Supersedes: D<n> by D<m>` for that D<n>. Rule 2: `Decisions: D<n>[, D<n> ...]` needs, for each D<n> not marked
//   `(no-build)`, an unpaired added title naming it in some test file; `Decisions: none` or no line = nothing claimed.
// NOT detected: changed assertions or bodies under an unchanged title; a test file with no patch (binary, too large, or
//   renamed without edits); a title that builds the ID at run time; tests in files this module does not treat as test files;
//   a test whose title was split over several lines. Rule 2 with no patch cannot be proven and fails closed.
// A decision number is matched whole: D49 never matches D493.

export const DECISION_TESTS_RULE = "D493";

const TEST_FILE = /(^|\/)(Tests?|tests?)\/|_test\.go$|\.(test|spec)\.[cm]?[jt]sx?$|Tests?\.swift$/;
const JS_TEST = /\b(?:test|it|describe)(?:\.(?:skip|only|todo|concurrent|serial|fixme))?\s*\(\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/;
const GO_FUNC = /^\s*func\s+(Test\w*)/;
const GO_RUN = /\bt\.Run\s*\(\s*(["`])((?:(?!\1)[^\\]|\\.)*)\1/;
const SWIFT_FUNC = /^\s*(?:@\w+\s+)*(?:public\s+|private\s+|override\s+)*func\s+(test\w*)/;
const GO_COMMENT = /^\s*\/\/\s*D\d+\b/;
const ID = /(?<![A-Za-z0-9])D(\d{1,4})(?![A-Za-z0-9])/g;   // free text (titles, comments, bodies): a delimited token
const GO_NAME_ID = /(?:^Test|_)D(\d{1,4})(?!\d)/g;           // Go function names: right after Test or _
const SWIFT_NAME_ID = /(?:^test|_)D(\d{1,4})(?!\d)/g;        // Swift function names: right after test or _

export const isTestFile = (path) => TEST_FILE.test(path);

export function decisionIds(text, re = ID) {
  return [...String(text).matchAll(re)].map((m) => `D${m[1]}`);
}

// The title of a test line, or null when the line is not a test title line: {key, ids}. Only the title argument (JS string,
// t.Run string), the function name (Go, Swift) or the `// D<n>` comment text counts; the rest of the physical line (an async
// callback, an inline assertion) is neither identity nor evidence.
export function testTitle(path, text) {
  const t = String(text);
  let key = null, re = ID, m;
  if (/\.go$/.test(path) && GO_COMMENT.test(t)) key = t.trim();
  else if ((m = JS_TEST.exec(t))) key = m[2];
  else if ((m = GO_FUNC.exec(t))) { key = m[1]; re = GO_NAME_ID; }
  else if ((m = SWIFT_FUNC.exec(t))) { key = m[1]; re = SWIFT_NAME_ID; }
  else if ((m = GO_RUN.exec(t))) key = m[2];
  // Skip quoted strings before the declaration so a URL does not start a comment.
  if (m && t.slice(0, m.index).replace(/(["'`])(?:(?!\1)[^\\]|\\.)*\1/g, "").includes("//")) return null;
  if (key === null) return null;
  return { key, ids: [...new Set(decisionIds(key, re))] };
}

// A JavaScript regex literal, and what may stand before one (elsewhere a slash divides). Its closing slash is never the one
// of a following "/*".
const JS_FILE = /\.[cm]?[jt]sx?$/;
const JS_REGEX = /^\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\/(?!\*)/;
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};}*%>~^]|(?<!\+)\+|(?<!-)-|\b(?:return|typeof|case|delete|void|throw|yield|await|in|of))\s*$/;

// One line of the file `path` without its block comments: { text, depth }, where depth counts the block comments open at the
// end (only Swift nests them). Quoted strings and regex literals are kept whole, so a glob such as "tests/**/*.ts" opens none.
export function withoutBlockComments(line, depth = 0, path = "") {
  let text = "", i = 0;
  const nests = path.endsWith(".swift"), regexes = JS_FILE.test(path);
  while (i < line.length) {
    if (depth) {
      if (line.startsWith("*/", i)) { depth--; i += 2; if (!depth) text += " "; }
      else if (nests && line.startsWith("/*", i)) { depth++; i += 2; }
      else i++;
      continue;
    }
    const rest = line.slice(i);
    const whole = /^(["'`])(?:(?!\1)[^\\]|\\.)*\1/.exec(rest) ?? /^\\./.exec(rest)
      ?? (regexes && BEFORE_REGEX.test(text) ? JS_REGEX.exec(rest) : null);
    if (whole) { text += whole[0]; i += whole[0].length; continue; }
    if (rest.startsWith("//")) { text += rest; break; }
    if (rest.startsWith("/*")) { depth = 1; i += 2; continue; }
    text += line[i++];
  }
  return { text, depth };
}

// { removed: [{id, path, line}], added: [{id, path, line}] }: test titles taken out of / put into test files by the patches.
// A removed title that is added again unchanged in the same file is a move or a body edit, not a removal. A title that moves to
// another test file (a split spec) is paired one to one, so two removed copies need two added ones; a moved title is not new.
export function testLineChanges(files) {
  const removed = [], added = [];
  const count = (list) => list.reduce((n, x) => n.set(x.id + " " + x.line, (n.get(x.id + " " + x.line) ?? 0) + 1), new Map());
  const unpaired = (list, other) => {
    const others = count(other);
    return list.filter((x) => {
      const key = x.id + " " + x.line, left = others.get(key) ?? 0;
      if (left) others.set(key, left - 1);
      return !left;
    });
  };
  for (const f of files ?? []) {
    const path = f.filename;
    if (!isTestFile(path) || typeof f.patch !== "string") continue;
    const plus = [], minus = [];
    // Whether a block comment is open in the old and in the new file; each hunk starts outside one.
    let oldDepth = 0, newDepth = 0;
    for (const raw of f.patch.split("\n")) {
      if (raw.startsWith("@@")) oldDepth = newDepth = 0;
      if (raw.startsWith("+++") || raw.startsWith("---")) continue;
      let line = raw.slice(1);
      // A context line belongs to both files, so it moves both states; only changed lines are read for titles.
      if (/^[ -]/.test(raw)) ({ text: line, depth: oldDepth } = withoutBlockComments(raw.slice(1), oldDepth, path));
      if (/^[ +]/.test(raw)) ({ text: line, depth: newDepth } = withoutBlockComments(raw.slice(1), newDepth, path));
      if (!/^[+-]/.test(raw)) continue;
      const title = testTitle(path, line);
      if (!title) continue;
      const list = raw.startsWith("+") ? plus : minus;
      for (const id of title.ids) list.push({ id, path, line: title.key });
    }
    removed.push(...unpaired(minus, plus));
    added.push(...unpaired(plus, minus));
  }
  return { removed: unpaired(removed, added), added: unpaired(added, removed) };
}

const SUPERSEDES = /^\s*\**Supersedes:?\**:?\s*(D\d+)\s+by\s+(D\d+)\s*$/i;
export function parseSupersedes(body) {
  const out = new Set();
  for (const l of String(body ?? "").split("\n")) {
    const m = SUPERSEDES.exec(l.replace(/\r$/, ""));
    if (m && m[1].toUpperCase() !== m[2].toUpperCase()) out.add(m[1].toUpperCase());
  }
  return out;
}

const DECISIONS_LINE = /^\s*\**Decisions(?::\**|\**:)\s*(.*)$/i;
// { claimed: [D<n>], noBuild: [D<n>] } from every `Decisions:` line. `D<n> (no-build)` marks a process-only decision.
export function parseDecisions(body) {
  const claimed = new Set(), noBuild = new Set();
  for (const l of String(body ?? "").split("\n")) {
    const m = DECISIONS_LINE.exec(l.replace(/\r$/, ""));
    if (!m) continue;
    for (const t of m[1].matchAll(/(?<![A-Za-z0-9])D(\d{1,4})(?![A-Za-z0-9])(\s*\(\s*no-build\s*\))?/g)) (t[2] ? noBuild : claimed).add(`D${t[1]}`);
  }
  return { claimed: [...claimed], noBuild: [...noBuild] };
}

const short = (s) => (s.length > 48 ? s.slice(0, 47) + "…" : s);

// null, or why the PR falls short (offending test and decision first, so the 140-character description keeps them).
export function decisionTestProblem(pr, files) {
  const { removed, added } = testLineChanges(files);
  const superseded = parseSupersedes(pr.body);
  const gone = removed.filter((r) => !superseded.has(r.id));
  if (gone.length) {
    const r = gone[0];
    return `${DECISION_TESTS_RULE}: ${r.id} test removed/retitled: ${short(r.line)} in ${r.path.split("/").pop()}${gone.length > 1 ? ` +${gone.length - 1}` : ""}; add Supersedes: ${r.id} by D<m>`;
  }
  const { claimed } = parseDecisions(pr.body);
  const have = new Set(added.map((a) => a.id));
  const lacking = claimed.filter((id) => !have.has(id));
  if (lacking.length) return `${DECISION_TESTS_RULE}: Decisions claims ${lacking.join(", ")} but no added test title names it (or mark (no-build))`;
  return null;
}
