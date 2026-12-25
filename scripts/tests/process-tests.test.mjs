// SPDX-License-Identifier: MIT
// #3368: a pull request leaves out the self-tests of the process scripts only when it changes nothing they read, and never
// because something went wrong. These tests run the shipped scope step on scratch merge commits.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { LIST, PROCESS_INPUTS, PRODUCT, outsideReads, processChanged, selfTests } from "../process-tests.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const text = read(".github/workflows/repo-checks.yml"), list = JSON.parse(read(LIST));
const steps = text.slice(text.indexOf("\n  checks:\n"), text.indexOf("\n  mac-tail:\n")).split(/^ {6}- /m).slice(1).map((block) => ({
  name: /^(?: {8})?name: "?(.*?)"?$/m.exec(block)?.[1], if: /^ {8}if: (.*)$/m.exec(block)?.[1] ?? "",
  run: /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(block)?.[1].replace(/^ {10}/gm, "") ?? /^ {8}run: "?(.*?)"?$/m.exec(block)?.[1] ?? "" }));
const LEFT_OUT = "${{ !cancelled() && steps.proof.outputs.reuse != 'true' && steps.scope.outputs.process-tests != 'false' }}";
const INSTEAD = LEFT_OUT.replace("process-tests != 'false'", "process-tests == 'false'");

test("a change runs the process tests when it touches scripts/, .github/ or an input a listed test reads", () => {
  const small = { "scripts/tests/a.test.mjs": [], "scripts/tests/b.test.mjs": ["desktop/native/tools/ci/gui-test-map.json"] };
  for (const path of ["scripts/x.mjs", "scripts/tests/fixtures/a.json", ".github/workflows/ci.yml", ".github/actions/a/action.yml", "desktop/native/tools/ci/gui-test-map.json"]) {
    assert.equal(processChanged(["desktop/a.swift", path], small), true, path);
  }
  for (const path of ["desktop/a.swift", "cli/main.go", "docs/other.md", "desktop/scripts/x.mjs", "scripts-old/x.mjs"]) assert.equal(processChanged([path], small), false, path);
});

test("a list or a change that cannot be read is an error, never a no", () => {
  for (const bad of [null, [], {}, "x", { a: "desktop/native/tools/ci/gui-test-map.json" }, { a: [], b: null }, { a: ["desktop/native/Sources/a.swift"] }]) {
    assert.throws(() => processChanged(["cli/main.go"], bad), /not a list/, JSON.stringify(bad));
  }
  assert.throws(() => processChanged([], list), /names no file/);
});

// A pull request's merge commit in a scratch repository that has the shipped script and list.
function merged(t, change) {
  const dir = mkdtempSync(join(tmpdir(), "process-tests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
  const put = (path, content = "x\n".repeat(40)) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content); };
  mkdirSync(join(dir, "scripts"));
  for (const path of ["scripts/process-tests.mjs", LIST]) cpSync(new URL(`../../${path}`, import.meta.url), join(dir, path));
  put("scripts/moved.mjs");
  put("desktop/a.swift", "a\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "pr");
  change({ git, put });
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "head");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "--no-edit", "pr");
  return { dir, git, put };
}
// The shipped step; `node` replaces the node on its PATH. -> its process-tests output, or undefined when it wrote none.
function scope(t, { dir }, { event = "pull_request", node } = {}) {
  const bin = mkdtempSync(join(tmpdir(), "process-tests-bin-")), output = join(bin, "output");
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(output, "");
  if (node) writeFileSync(join(bin, "node"), `#!/bin/bash\n${node}\n`, { mode: 0o755 });
  const { run } = steps.find((s) => s.name === "Scope (which inputs changed)");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", run], { cwd: dir, encoding: "utf8",
    env: { PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter), HOME: bin, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output } });
  assert.equal(result.status, 0, result.stderr);
  const said = readFileSync(output, "utf8").split("\n").filter((line) => line.startsWith("process-tests="));
  assert.ok(said.length < 2);
  return said[0]?.slice("process-tests=".length);
}

test("the shipped step: only a clean no leaves the tests out", (t) => {
  const app = merged(t, ({ put }) => put("desktop/a.swift", "b\n"));
  assert.equal(scope(t, app), "false");
  for (const [why, node] of [["an error", "exit 1"], ["a no and then an error", "echo false; exit 1"], ["no answer", "true"], ["another answer", "echo no"], ["more than a no", "echo false; echo x"]]) {
    assert.equal(scope(t, app, { node }), "true", why);
  }
  for (const [why, change] of [
    ["a script", ({ put }) => put("scripts/new.mjs")],
    ["a script moved away", ({ git }) => git("mv", "scripts/moved.mjs", "desktop/moved.mjs")],
    ["an input", ({ put }) => put("desktop/native/tools/ci/gui-test-map.json")],
    ["a name Git would quote", ({ put }) => put(".github/\u00fc.yml")],
    ["nothing", () => {}],
    ["no list", ({ git }) => git("rm", "-q", LIST)],
    ["a broken list", ({ put }) => put(LIST, "{")],
  ]) assert.equal(scope(t, merged(t, change)), "true", why);
  // Not a merge commit: there is no change to read.
  const root = merged(t, () => {});
  root.git("checkout", "-q", "--orphan", "alone");
  root.git("commit", "-q", "-m", "alone");
  assert.equal(spawnSync(process.execPath, ["scripts/process-tests.mjs"], { cwd: root.dir, encoding: "utf8" }).stdout, "");
});

test("a merge group, the main train, a push and a manual run never leave a test out", (t) => {
  const app = merged(t, ({ put }) => put("desktop/a.swift", "b\n"));
  // A called workflow sees the event of its caller: the train's push, dispatch or schedule.
  for (const event of ["merge_group", "push", "workflow_dispatch", "schedule"]) assert.equal(scope(t, app, { event }), undefined, event);
  assert.match(LEFT_OUT, /process-tests != 'false'/, "no answer runs the step");
});

test("exactly the steps whose every test is listed are left out, and every listed test exists", () => {
  const plain = /^node --test(?: scripts\/tests\/[\w.-]+\.test\.mjs)+$/;
  let left = 0;
  for (const step of steps) {
    if (step.if === INSTEAD) continue;
    const tests = selfTests(step.run), out = plain.test(step.run) && tests.length > 0 && tests.every((path) => Object.hasOwn(list, path));
    assert.equal(step.if === LEFT_OUT, out, `${step.name}: ${out ? "all its tests are listed" : "it runs something that is not listed"}`);
    if (!out) assert.doesNotMatch(step.if, /process-tests/, step.name);
    left += out;
  }
  assert.ok(left > 15);
  const run = selfTests(text);
  for (const [path, reads] of Object.entries(list)) {
    assert.ok(run.includes(path), `${path} is listed but repo-checks.yml does not run it`);
    assert.deepEqual(reads.filter((p) => !PROCESS_INPUTS.includes(p) || !existsSync(new URL(`../../${p}`, import.meta.url))), [], path);
  }
  // An input that no listed test reads would run the tests for nothing.
  assert.deepEqual(PROCESS_INPUTS.filter((p) => !Object.values(list).flat().includes(p)), []);
});

test("in a file that is left out, the tests that read product files run instead", () => {
  const instead = steps.filter((s) => s.if === INSTEAD);
  assert.equal(instead.length, 1);
  assert.match(instead[0].run, new RegExp(`^node --test --test-name-pattern='\\^${PRODUCT}' scripts/`));
  const marked = Object.keys(list).filter((path) => /^product\.test\("/m.test(read(path)));
  assert.ok(marked.length > 0);
  assert.deepEqual(selfTests(instead[0].run), marked);
  for (const path of marked) assert.match(read(path), /^const product = marked\(test\);$/m, path);
});

test("the trace: reads of the checkout count, also by a child process, a listing or Git; scratch directories do not", async () => {
  const top = "/work/repo";
  const reads = (...lines) => outsideReads(lines, top, (path) => !path.includes("missing"));
  assert.deepEqual(await reads('7 openat(AT_FDCWD</work/repo>, "cli/main.go", O_RDONLY) = 3</work/repo/cli/main.go>'), ["cli/main.go"]);
  assert.deepEqual(await reads('7 openat(AT_FDCWD</tmp/x>, "/work/repo/desktop/a.swift", O_RDONLY <unfinished ...>'), ["desktop/a.swift"]);
  assert.deepEqual(await reads('7 openat(AT_FDCWD</work/repo>, "desktop", O_RDONLY|O_DIRECTORY) = 3'), ["desktop"], "a listing");
  assert.deepEqual(await reads('7 openat(AT_FDCWD</work/repo>, ".", O_RDONLY|O_DIRECTORY) = 3'), ["."]);
  assert.deepEqual(await reads('7 openat(AT_FDCWD</work/repo>, ".git/index", O_RDONLY) = 3'), [".git"]);
  assert.deepEqual(await reads('7 openat(AT_FDCWD</work/repo>, ".git/objects/pack", O_RDONLY|O_DIRECTORY) = 3'), [".git"]);
  assert.deepEqual(await reads('7 access("/work/repo/.git/objects", X_OK) = 0'), [], "Git only looks for its repository");
  assert.deepEqual(await reads('7 newfstatat(AT_FDCWD</work/repo>, "docs", {st_mode=S_IFDIR|0755}, 0) = 0', '7 openat(AT_FDCWD</work/repo>, "docs/mac-ci.md", O_RDONLY) = 3'), ["docs/mac-ci.md"]);
  // A call that names no directory: the last known one of its process, else the checkout.
  assert.deepEqual(await reads('8 access("cli/main.go", R_OK) = 0'), ["cli/main.go"]);
  assert.deepEqual(await reads('8 openat(AT_FDCWD</tmp/x>, "/lib/a", O_RDONLY) = 3', '8 access("cli/main.go", R_OK) = 0'), []);
  assert.deepEqual(await reads('8 openat(AT_FDCWD</tmp/x>, "/lib/a", O_RDONLY) = 3', '8 chdir("/work/repo") = 0', '8 access("cli/main.go", R_OK) = 0'), ["cli/main.go"]);
  assert.deepEqual(await reads('7 openat(AT_FDCWD</work/repo>, "scripts/a.mjs", O_RDONLY) = 3', '7 openat(AT_FDCWD</work/repo>, ".github/a.yml", O_RDONLY) = 3',
    '7 openat(AT_FDCWD</work/repo>, "missing.json", O_RDONLY) = -1 ENOENT', '7 openat(AT_FDCWD</work/repo-2>, "cli/main.go", O_RDONLY) = 3', '7 openat(AT_FDCWD</tmp/x>, "cli/main.go", O_RDONLY) = 3'), []);
});
