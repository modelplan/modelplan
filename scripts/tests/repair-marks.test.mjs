// SPDX-License-Identifier: MIT
// #3094: a pull request is refused while the tree still marks "repair: #<its number>". These tests run the shipped step of
// repo-checks.yml on a scratch tree, with a pull_request and a merge_group event.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/repo-checks.yml", import.meta.url), "utf8");
const STEP = "repair marks: none names this pull request (#3094)";
const step = () => {
  const block = workflow.split(/^ {6}- /m).find((b) => b.startsWith(`name: "${STEP}"\n`)) ?? assert.fail(`repo-checks.yml has no step "${STEP}"`);
  return { if: /^ {8}if: (.*)$/m.exec(block)?.[1], run: /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(block)?.[1].replace(/^ {10}/gm, "") };
};

const SWIFT = "desktop/native/Pkg/Tests/PkgTests/WidgetStateTableTests.swift";
const TABLE = "desktop/tests/shared/states/movements.json";
const TREE = {
  [SWIFT]: [
    "let repair: String?",
    'check("a", language, repair: "#41", holds)',
    'check("b", language, repair: "follow-up of #30", holds)',
    'case "c": repair = "#52"',
    'check("d", language, repair: nil, shows("#99"))',
  ].join("\n"),
  [TABLE]: [
    "[",
    '{"id":"e","source":"#99","repair":"#410","open_question":"#99"},',
    '{"id":"f","repair":"#52 (duration); follow-up of #30 (Reduce Motion)"},',
    '{"id":"g","repair":null}',
    "]",
  ].join("\n"),
  "docs/notes.md": 'repair: "#99"\n',
};

// Runs the shipped step on the tree with one event.
function run(t, event, bodies = {}) {
  const dir = mkdtempSync(join(tmpdir(), "repair-marks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries({ ...TREE, "scripts/repair-marks.mjs": "" })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  copyFileSync(new URL("../repair-marks.mjs", import.meta.url), join(dir, "scripts/repair-marks.mjs"));
  copyFileSync(new URL("../approved-target.mjs", import.meta.url), join(dir, "scripts/approved-target.mjs"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd: dir, encoding: "utf8" }).trim();
  const repository = {};
  const number = event.merge_group?.head_ref.match(/\/pr-(\d+)-/)?.[1];
  if (number) {
    const tree = git("write-tree");
    let head = event.merge_group.base_sha = git("commit-tree", tree, "-m", "base");
    const members = Object.entries(bodies).filter(([n]) => n !== number);
    members.push([number, bodies[number] ?? ""]);
    for (const [n, body] of members) {
      const side = git("commit-tree", tree, "-p", head, "-m", "change");
      head = git("commit-tree", tree, "-p", head, "-p", side, "-m", `Merge pull request #${n} from owner/work`);
      repository[`p${n}`] = { number: Number(n), body, state: "OPEN", headRefName: "work", isCrossRepository: false };
    }
    git("update-ref", "HEAD", head);
  }
  const mock = `globalThis.fetch = async () => Response.json(${JSON.stringify({ data: { repository } })})`;
  const file = join(dir, event.merge_group ? "event.json" : "pr-event.json");
  writeFileSync(file, JSON.stringify({ repository: { full_name: "owner/repo" }, ...event }));
  const child = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step().run], { cwd: dir, encoding: "utf8", env: {
    PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_EVENT_NAME: event.merge_group ? "merge_group" : "pull_request", GITHUB_EVENT_PATH: file,
    GITHUB_REPOSITORY: "owner/repo", GITHUB_TOKEN: "t", NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(mock)}` } });
  const lines = [...child.stdout.matchAll(/^::error file=([^,]+),line=(\d+),/gm)].map((m) => `${m[1].replaceAll("%3A", ":")}:${m[2]}`);
  return { status: child.status, lines: lines.sort(), log: child.stdout + child.stderr };
}
const pr = (number, body = "") => ({ pull_request: { number, body } });
const group = (number) => ({ merge_group: { head_ref: `refs/heads/gh-readonly-queue/main/pr-${number}-${"a".repeat(40)}` } });

test("#3094: the step runs on the current pull request and in the merge group, never skipped by evidence reuse", () => {
  assert.equal(step().if, "${{ !cancelled() && (steps.metadata.outputs.current == 'true' || github.event_name == 'merge_group') }}");
});

test("#3094: a marked number is refused with file and line, on the pull request and in the group", (t) => {
  for (const event of [pr(41), group(41)]) {
    const result = run(t, event);
    assert.equal(result.status, 1, result.log);
    assert.deepEqual(result.lines, [`${SWIFT}:2`], "#410 is another number");
    assert.match(result.log, new RegExp(`${SWIFT}:2 still marks repair: "#41"`));
  }
});

test("#3094: a compound value counts; another number, another field and another file do not", (t) => {
  assert.deepEqual(run(t, group(52)).lines, [`${SWIFT}:4`, `${TABLE}:3`]);
  assert.deepEqual(run(t, group(30)).lines, [`${SWIFT}:3`, `${TABLE}:3`]);
  const clean = run(t, pr(99));
  assert.equal(clean.status, 0, clean.log);
});

test("#3094: an issue the body closes counts on the pull request", (t) => {
  for (const body of ["Closes #52", "fixes: owner/repo#52", "Resolved https://github.com/owner/repo/issues/52"]) {
    assert.deepEqual(run(t, pr(7, body)).lines, [`${SWIFT}:4`, `${TABLE}:3`], body);
  }
  for (const body of ["See #52", "Closes other/repo#52", "`Closes #52`", "<!-- Closes #52 -->", "Closes #520", null]) {
    const result = run(t, pr(7, body));
    assert.equal(result.status, 0, `${body}: ${result.log}`);
  }
  assert.equal(run(t, group(7)).status, 0);
});

test("#3645: a group checks the numbers and closing issues of every pull request", (t) => {
  const result = run(t, group(7), { 7: "Closes #52", 41: "Fixes #30\nRefs #410" });
  assert.equal(result.status, 1, result.log);
  assert.deepEqual(result.lines, [`${SWIFT}:2`, `${SWIFT}:3`, `${SWIFT}:4`, `${TABLE}:3`]);
});

test("#3094: a group ref without a number fails", (t) => {
  const result = run(t, { merge_group: { head_ref: "refs/heads/main" } });
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /no pull request number/);
});
