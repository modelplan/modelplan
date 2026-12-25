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
//   added ones in block comments.
// Rule 1: each unpaired removal (including in a deleted file) fails, unless the
//   body says `Supersedes: D<n> by D<m>` or `Supersedes: D<n> by #<issue>` for that D<n>. Rule 2: `Decisions: D<n>[, D<n> ...]`
//   needs, for each D<n> not marked `(no-build)`, an unpaired added title naming it in some test file; `Decisions: none` or no
//   line = nothing claimed.
// #3355: a decision recorded in an issue has no number; both lines name it `#<issue>`. That issue must be the one the PR closes
//   or is part of, or one whose comment address (https://github.com/<repo>/issues/<issue>#issuecomment-<id>) is in the body.
//   On `Decisions:` only the items of the list that opens the line count ("on #12" in words is no claim), and a claim needs an
//   added title naming the issue: `#<issue>` in a JS or t.Run title, `Issue<issue>` in a Go or Swift name (TestIssue12...,
//   testIssue12...). A comment line never counts for an issue. Rule 1 does not guard titles that name only an issue.
// NOT detected: changed assertions or bodies under an unchanged title; a test file with no patch (binary, too large, or
//   renamed without edits); a title that builds the ID at run time; tests in files this module does not treat as test files;
//   a test whose title was split over several lines. Rule 2 with no patch cannot be proven and fails closed.
// A decision number is matched whole: D49 never matches D493.

import { ownIssues, visible } from "../approved-target.mjs";

export const DECISION_TESTS_RULE = "D493";
const REPO = "modelplan/modelplan";

const TEST_FILE = /(^|\/)(Tests?|tests?)\/|_test\.go$|\.(test|spec)\.[cm]?[jt]sx?$|Tests?\.swift$/;
const JS_TEST = /\b(?:test|it|describe)(?:\.(?:skip|only|todo|concurrent|serial|fixme))?\s*\(\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/;
const GO_FUNC = /^\s*func\s+(Test\w*)/;
const GO_RUN = /\bt\.Run\s*\(\s*(["`])((?:(?!\1)[^\\]|\\.)*)\1/;
const SWIFT_FUNC = /^\s*(?:@\w+\s+)*(?:public\s+|private\s+|override\s+)*func\s+(test\w*)/;
const GO_COMMENT = /^\s*\/\/\s*D\d+\b/;
const ID = /(?<![A-Za-z0-9])D(\d{1,4})(?![A-Za-z0-9])/g;   // free text (titles, comments, bodies): a delimited token
const GO_NAME_ID = /(?:^Test|_)D(\d{1,4})(?!\d)/g;           // Go function names: right after Test or _
const SWIFT_NAME_ID = /(?:^test|_)D(\d{1,4})(?!\d)/g;        // Swift function names: right after test or _
const ISSUE_ID = /(?<![A-Za-z0-9&/])#(\d+)(?![A-Za-z0-9])/g;  // titles: a delimited #<issue>
const ISSUE_NAME_ID = /(?:^[Tt]est|_)Issue(\d+)(?!\d)/g;      // Go and Swift function names, which cannot hold '#'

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

// The same title line with the issues it names, as ids `#<n>`. A `// D<n>` comment line is not one.
export function issueTitle(path, text) {
  const title = GO_COMMENT.test(text) ? null : testTitle(path, text);
  if (!title) return null;
  const found = [ISSUE_ID, ISSUE_NAME_ID].flatMap((re) => [...title.key.matchAll(re)].map((m) => `#${m[1]}`));
  return { key: title.key, ids: [...new Set(found)] };
}

// One line without its block comments: { text, inside }, where inside says that a block comment stays open at the end. Quoted
// strings are kept whole, so a glob such as "tests/**/*.ts" opens no comment.
export function withoutBlockComments(line, inside = false) {
  let text = "", i = 0;
  while (i < line.length) {
    if (inside) {
      const end = line.indexOf("*/", i);
      if (end < 0) return { text, inside };
      inside = false; i = end + 2; text += " ";
      continue;
    }
    const quoted = /^(["'`])(?:(?!\1)[^\\]|\\.)*\1/.exec(line.slice(i));
    if (quoted) { text += quoted[0]; i += quoted[0].length; continue; }
    if (line.startsWith("//", i)) { text += line.slice(i); break; }
    if (line.startsWith("/*", i)) { inside = true; i += 2; continue; }
    text += line[i++];
  }
  return { text, inside };
}

// { removed: [{id, path, line}], added: [{id, path, line}] }: test titles taken out of / put into test files by the patches.
// A removed title that is added again unchanged in the same file is a move or a body edit, not a removal. A title that moves to
// another test file (a split spec) is paired one to one, so two removed copies need two added ones; a moved title is not new.
export function testLineChanges(files, titleOf = testTitle) {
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
    let inside = false;   // a block comment is open in the new file; a hunk starts outside one
    for (const raw of f.patch.split("\n")) {
      if (raw.startsWith("@@")) inside = false;
      let line = raw.slice(1);
      if (/^[ +]/.test(raw) && !raw.startsWith("+++")) ({ text: line, inside } = withoutBlockComments(line, inside));
      if (!/^[+-]/.test(raw) || raw.startsWith("+++") || raw.startsWith("---")) continue;
      const title = titleOf(path, line);
      if (!title) continue;
      const list = raw.startsWith("+") ? plus : minus;
      for (const id of title.ids) list.push({ id, path, line: title.key });
    }
    removed.push(...unpaired(minus, plus));
    added.push(...unpaired(plus, minus));
  }
  return { removed: unpaired(removed, added), added: unpaired(added, removed) };
}

// (n) => may the body name issue n as the holder of a decision: the issue the PR closes or is part of, or one with the address
// of a comment on it in the text GitHub shows.
export function decisionIssue(body, repo = REPO) {
  const own = new Set(ownIssues(body, repo)), shown = visible(body);
  const at = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (n) => own.has(n) || new RegExp(`https://github\\.com/${at}/issues/${n}#issuecomment-\\d+`).test(shown);
}

const SUPERSEDES = /^\s*\**Supersedes:?\**:?\s*(D\d+)\s+by\s+(D\d+|#\d+)\s*$/i;
const supersedesLines = (body) => String(body ?? "").split("\n").map((l) => SUPERSEDES.exec(l.replace(/\r$/, ""))).filter(Boolean)
  .map((m) => ({ old: m[1].toUpperCase(), by: m[2].toUpperCase() }));
export function parseSupersedes(body, repo = REPO) {
  const holds = decisionIssue(body, repo);
  return new Set(supersedesLines(body).filter(({ old, by }) => (by[0] === "#" ? holds(Number(by.slice(1))) : old !== by)).map(({ old }) => old));
}

const DECISIONS_LINE = /^\s*\**Decisions(?::\**|\**:)\s*(.*)$/i;
// One item of the list that opens a `Decisions:` line.
const LIST_ITEM = /^\s*(?:(?:[,;&+]|and\b)\s*)*(D\d{1,4}|#\d+)(?![A-Za-z0-9])(\s*\(\s*no-build\s*\))?/i;
// { claimed: [D<n> | #<issue>], noBuild: [...] } from every `Decisions:` line. `(no-build)` marks a process-only decision.
export function parseDecisions(body) {
  const claimed = new Set(), noBuild = new Set();
  for (const l of String(body ?? "").split("\n")) {
    const m = DECISIONS_LINE.exec(l.replace(/\r$/, ""));
    if (!m) continue;
    for (const t of m[1].matchAll(/(?<![A-Za-z0-9])D(\d{1,4})(?![A-Za-z0-9])(\s*\(\s*no-build\s*\))?/g)) (t[2] ? noBuild : claimed).add(`D${t[1]}`);
    for (let rest = m[1], t; (t = LIST_ITEM.exec(rest)); rest = rest.slice(t[0].length)) if (t[1][0] === "#") (t[2] ? noBuild : claimed).add(t[1]);
  }
  return { claimed: [...claimed], noBuild: [...noBuild] };
}

const short = (s) => (s.length > 48 ? s.slice(0, 47) + "…" : s);

// null, or why the PR falls short (offending test and decision first, so the 140-character description keeps them).
export function decisionTestProblem(pr, files) {
  const repo = pr.base?.repo?.full_name ?? REPO;
  const { removed, added } = testLineChanges(files);
  const superseded = parseSupersedes(pr.body, repo);
  const gone = removed.filter((r) => !superseded.has(r.id));
  if (gone.length) {
    const r = gone[0];
    const unbacked = supersedesLines(pr.body).find((l) => l.old === r.id && l.by[0] === "#");
    const fix = unbacked ? `${unbacked.by} needs Closes/Part of it, or its comment address`
      : `add Supersedes: ${r.id} by D<m> or by #<issue> (Closes/Part of, else with its comment address)`;
    return `${DECISION_TESTS_RULE}: ${r.id} test removed/retitled: ${short(r.line)} in ${r.path.split("/").pop()}${gone.length > 1 ? ` +${gone.length - 1}` : ""}; ${fix}`;
  }
  const { claimed, noBuild } = parseDecisions(pr.body);
  const holds = decisionIssue(pr.body, repo);
  const foreign = [...claimed, ...noBuild].filter((id) => id[0] === "#" && !holds(Number(id.slice(1))));
  if (foreign.length) return `${DECISION_TESTS_RULE}: Decisions names ${foreign.join(", ")}: needs Closes/Part of it, or its comment address`;
  const have = new Set([...added, ...testLineChanges(files, issueTitle).added].map((a) => a.id));
  const lacking = claimed.filter((id) => !have.has(id));
  if (lacking.length) return `${DECISION_TESTS_RULE}: Decisions claims ${lacking.join(", ")} but no added test title names it (or mark (no-build))`;
  return null;
}
