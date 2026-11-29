// SPDX-License-Identifier: MIT
// D493: approved decisions are protected by tests, not by mentions. Two pure checks on a PR's file patches
// (the `patch` field of GET /pulls/N/files) and body; rules.mjs turns a problem into a failing modelplan-gates status.
//
// Detected (a "test line" is one line of a test file that names a decision D<n> in a test title or test name):
//   JS/TS  test(...) it(...) describe(...) (also .skip/.only/.todo/.concurrent), e.g. test("D12 title", ...)
//   Go     func Test...D<n>..., t.Run("...D<n>...", and a `// D<n>` comment line (the title comment of the next test)
//   Swift  func test...D<n>...
// Rule 1: a removed test line whose exact text is not added again in the same file (a deleted file counts) fails, unless the
//   body says `Supersedes: D<n> by D<m>` for that D<n>. Rule 2: `Decisions: D<n>[, D<n> ...]` needs, for each D<n> not marked
//   `(no-build)`, an added test line naming it in some test file; `Decisions: none` or no line = nothing claimed.
// NOT detected: changed assertions or bodies under an unchanged title; a test file with no patch (binary, too large, or
//   renamed without edits); a title that builds the ID at run time; tests in files this module does not treat as test files;
//   a test whose title was split over several lines. Rule 2 with no patch cannot be proven and fails closed.
// A decision number is matched whole: D49 never matches D493.

export const DECISION_TESTS_RULE = "D493";

const TEST_FILE = /(^|\/)(Tests?|tests?)\/|_test\.go$|\.(test|spec)\.[cm]?[jt]sx?$|Tests?\.swift$/;
const JS_TEST = /\b(test|it|describe)(\.(skip|only|todo|concurrent|serial|fixme))?\s*\(/;
const GO_FUNC = /^\s*func\s+Test\w*/;
const GO_RUN = /\bt\.Run\s*\(/;
const SWIFT_FUNC = /^\s*(@\w+\s+)*(public\s+|private\s+|override\s+)*func\s+test\w*/;
const GO_COMMENT = /^\s*\/\/\s*D\d+\b/;
const ID = /(?<![A-Z0-9])D(\d{1,4})(?!\d)/g;

export const isTestFile = (path) => TEST_FILE.test(path);

export function decisionIds(text) {
  return [...String(text).matchAll(ID)].map((m) => `D${m[1]}`);
}

// The decision IDs a test line names, or [] when the line is not a test title line.
export function testLineIds(path, text) {
  const t = String(text);
  const titled = JS_TEST.test(t) || GO_FUNC.test(t) || GO_RUN.test(t) || SWIFT_FUNC.test(t) || (/\.go$/.test(path) && GO_COMMENT.test(t));
  return titled ? [...new Set(decisionIds(t))] : [];
}

// { removed: [{id, path, line}], added: [{id, path, line}] }: test lines taken out of / put into test files by the patches.
// A removed line that is added again unchanged in the same file is a move, not a removal.
export function testLineChanges(files) {
  const removed = [], added = [];
  for (const f of files ?? []) {
    const path = f.filename;
    if (!isTestFile(path) || typeof f.patch !== "string") continue;
    const plus = [], minus = [];
    for (const raw of f.patch.split("\n")) {
      if (raw.startsWith("+") && !raw.startsWith("+++")) plus.push(raw.slice(1));
      else if (raw.startsWith("-") && !raw.startsWith("---")) minus.push(raw.slice(1));
    }
    const norm = (s) => s.trim();
    const kept = new Set(plus.map(norm));
    for (const line of minus) for (const id of testLineIds(path, line)) if (!kept.has(norm(line))) removed.push({ id, path, line: norm(line) });
    for (const line of plus) for (const id of testLineIds(path, line)) added.push({ id, path, line: norm(line) });
  }
  return { removed, added };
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
    for (const part of m[1].split(",")) {
      const ids = decisionIds(part);
      if (ids.length !== 1) continue;
      if (/\(\s*no-build\s*\)/i.test(part)) noBuild.add(ids[0]); else claimed.add(ids[0]);
    }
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
