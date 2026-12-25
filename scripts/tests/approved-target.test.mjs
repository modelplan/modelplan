// SPDX-License-Identifier: MIT
// #3052: a product pull request may not change the approved target. These tests run the shipped step of repo-checks.yml
// on scratch merge commits, so the base branch's rule judges them as it does in CI.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { isProduct, isTarget, onlyMarksRemoved } from "../approved-target.mjs";
import { designTouch, needsCompile, parseDesignConf } from "../merge-gates/rules.mjs";
import { decide } from "../mac-compile/pr.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const STEP = "approved target: not changed together with product code (#3052)";
const workflow = read(".github/workflows/repo-checks.yml");
const checksJob = workflow.slice(workflow.indexOf("\n  checks:\n"), workflow.indexOf("\n  mac-tail:\n"));
const blocks = checksJob.split(/^ {6}- /m).slice(1).filter((block) => block.startsWith(`name: "${STEP}"\n`));
const stepIf = /^ {8}if: (.*)$/m.exec(blocks[0] ?? "")?.[1];
const stepRun = /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(blocks[0] ?? "")?.[1].replace(/^ {10}/gm, "");

const ROWS = [
  { id: "calm", en: "Lasts to the reset", zh: "够用到恢复", code_differs: "Code writes another sentence." },
  { id: "used", en: "Used", zh: "用完", code_differs: "Code writes \"Time unknown\"." },
  { id: "old", en: "12m ago", zh: "12 分钟前" },
];
// One row a line, as the committed tables are written.
const table = (rows) => `[\n${rows.map((row) => JSON.stringify(row)).join(",\n")}\n]\n`;
const without = (rows, ...ids) => rows.map((row) => {
  if (!ids.includes(row.id)) return row;
  const { code_differs: _mark, ...rest } = row;
  return rest;
});
const edit = (rows, id, change) => rows.map((row) => (row.id === id ? { ...row, ...change } : row));

const TABLE = "desktop/tests/shared/states/quota.json";
const PICTURE = "desktop/official-visuals/cockpit-baselines/behaviour/quota.png";
const ADR = "docs/adr/0001-engine.md";
const DESIGN = "docs/design-reference.md";
const TARGETS = [TABLE, PICTURE, ADR, DESIGN];
const PRODUCT = ["cli/internal/quota/a.go", "desktop/cockpit/src/quota.ts", "clients/swift/Wire/Sources/A.swift"];

// A base commit holding the rule and one file of each kind; `judge` merges one change into it and runs the shipped step.
function fixture(t, { files = {}, rule = read("scripts/approved-target.mjs") } = {}) {
  assert.equal(blocks.length, 1, `repo-checks.yml needs exactly one step "${STEP}" in the checks job`);
  const dir = mkdtempSync(join(tmpdir(), "approved-target-")), temp = mkdtempSync(join(tmpdir(), "approved-target-run-"));
  t.after(() => [dir, temp].forEach((path) => rmSync(path, { recursive: true, force: true })));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();
  const put = (changes) => {
    for (const [path, content] of Object.entries(changes)) {
      const file = join(dir, path);
      if (content === null) rmSync(file);
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
    }
    git("add", "-A");
  };
  git("init", "-q", "-b", "main");
  const base = {
    ...(rule === null ? {} : { "scripts/approved-target.mjs": rule }),
    ...Object.fromEntries([...TARGETS, ...PRODUCT].map((path) => [path, `base of ${path}\n`])),
    [TABLE]: table(ROWS),
    ...files,
  };
  put(Object.fromEntries(Object.entries(base).filter(([, content]) => content !== null)));
  git("commit", "-qm", "base");
  const judge = (changes, renames = {}) => {
    git("checkout", "-q", "-f", "-B", "pr", "main");
    for (const [from, to] of Object.entries(renames)) {
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      git("mv", from, to);
    }
    put(changes);
    git("commit", "-qm", "pr");
    git("checkout", "-q", "-f", "-B", "merge", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "pr");
    const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepRun],
      { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: temp, RUNNER_TEMP: temp } });
    return { status: run.status, log: `${run.stdout}${run.stderr}` };
  };
  const passes = (why, changes, renames) => {
    const { status, log } = judge(changes, renames);
    assert.equal(status, 0, `${why}: ${log}`);
    return log;
  };
  // A failure must be the rule's own, not a broken script.
  const fails = (why, changes, renames) => {
    const { status, log } = judge(changes, renames);
    assert.equal(status, 1, `${why}: ${log}`);
    assert.match(log, /::error title=approved target \(#3052\)::/, why);
    return log;
  };
  return { passes, fails, git };
}

const code = (path = PRODUCT[0]) => ({ [path]: "changed code\n" });

test("#3052: a target file and product code together fail, for every target and every product tree", (t) => {
  const f = fixture(t);
  for (const target of TARGETS) {
    for (const product of PRODUCT) {
      const changed = target === TABLE ? table(edit(ROWS, "old", { en: "13m ago" })) : "another target\n";
      const log = f.fails(`${target} with ${product}`, { [target]: changed, [product]: "changed code\n" });
      assert.ok(log.includes(JSON.stringify(target)) && log.includes(JSON.stringify(product)), "both sides are named");
    }
    // Adding a target is changing it.
    const added = target.replace(/[^/]+$/, `new-${target.split("/").pop()}`);
    if (isTarget(added)) f.fails(`added ${added}`, { [added]: "[]\n", ...code() });
  }
});

test("#3052: a row may lose its code_differs mark together with product code", (t) => {
  const f = fixture(t);
  f.passes("one mark", { [TABLE]: table(without(ROWS, "calm")), ...code() });
  f.passes("every mark", { [TABLE]: table(without(ROWS, "calm", "used")), ...code(PRODUCT[1]) });
});

test("#3052: a mark removed together with any other change of the table fails", (t) => {
  const f = fixture(t);
  const gone = without(ROWS, "calm");
  for (const [why, rows] of [
    ["a changed word in the same row", edit(gone, "calm", { en: "Lasts" })],
    ["a changed word in another row", edit(gone, "old", { zh: "12分钟前" })],
    ["another row's mark reworded", edit(gone, "used", { code_differs: "Now agrees." })],
    ["a new field in the row", edit(gone, "calm", { action: "none" })],
    ["a lost field in the row", gone.map((row) => (row.id === "calm" ? { id: row.id, en: row.en } : row))],
    ["a new row", [...gone, { id: "new", en: "New" }]],
    ["a removed row", gone.slice(0, -1)],
    ["moved rows", [gone[1], gone[0], gone[2]]],
    ["a new mark", edit(gone, "old", { code_differs: "Code differs." })],
  ]) f.fails(why, { [TABLE]: table(rows), ...code() });
});

test("#3052: without a removed mark a changed table counts, and so does a table that cannot be read", (t) => {
  const f = fixture(t);
  f.fails("only the layout changed", { [TABLE]: `${JSON.stringify(ROWS, null, 2)}\n`, ...code() });
  f.fails("a mark added", { [TABLE]: table(edit(ROWS, "old", { code_differs: "Code differs." })), ...code() });
  f.fails("a mark reworded", { [TABLE]: table(edit(ROWS, "calm", { code_differs: "Other words." })), ...code() });
  f.fails("not JSON", { [TABLE]: "[\n", ...code() });
  f.fails("not a list of rows", { [TABLE]: `${JSON.stringify({ rows: without(ROWS, "calm") })}\n`, ...code() });
  // The exception is for state tables alone: a mark removed elsewhere is just a changed target.
  const g = fixture(t, { files: { "docs/adr/table.json": table(ROWS) } });
  g.fails("a JSON file among the ADRs", { "docs/adr/table.json": table(without(ROWS, "calm")), ...code() });
});

test("#3052: renames and deletions of targets count, from either side", (t) => {
  const f = fixture(t);
  for (const target of TARGETS) f.fails(`deleted ${target}`, { [target]: null, ...code() });
  for (const target of TARGETS) f.fails(`moved away ${target}`, code(), { [target]: `notes/${target.split("/").pop()}` });
  f.fails("renamed inside the targets", code(), { [TABLE]: "desktop/tests/shared/states/quota2.json" });
  f.fails("moved into the targets", code(), { "scripts/approved-target.mjs": "docs/adr/rule.mjs" });
  // A product file that leaves or goes is product code changed.
  const moved = { [ADR]: "another decision\n" };
  f.fails("deleted product", { ...moved, [PRODUCT[0]]: null });
  f.fails("product moved out", moved, { [PRODUCT[1]]: "notes/quota.ts" });
  // A rename with the mark removed is a deletion and a new table.
  f.fails("renamed table without its mark", { "desktop/tests/shared/states/q.json": table(without(ROWS, "calm")), [TABLE]: null, ...code() });
});

test("#3052: target files alone pass, however they change", (t) => {
  const f = fixture(t);
  f.passes("every target changed", { [TABLE]: table(edit(ROWS, "old", { en: "13m ago" })), [PICTURE]: "new picture\n", [ADR]: "new\n", [DESIGN]: "new\n" });
  f.passes("deleted and renamed", { [PICTURE]: null }, { [ADR]: "docs/adr/0009-engine.md" });
  // What a target-only pull request brings along: the views, specs, tests and records of the tables.
  f.passes("targets with their tests", {
    [TABLE]: table(edit(ROWS, "old", { en: "13m ago" })),
    "desktop/tests/shared/states/quota.zh.md": "view\n",
    "desktop/tests/shared/states/quota-view.mjs": "view\n",
    "desktop/tests/cockpit/browser/quota-states.spec.mjs": "spec\n",
    "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/WidgetStateTableTests.swift": "test\n",
    "desktop/native/tools/ci/design-capture-registry.json": "{}\n",
    "desktop/official-visuals/cockpit-baselines/README.md": "pictures\n",
    "desktop/cockpit/README.md": "cockpit\n",
    "source-policy.json": "{}\n",
  });
});

// The files of #3029 at 5db5aa22f: state tables with their specs, native tests and both test lists.
const NATIVE_TESTS = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
const LEDGERS = ["desktop/native/tools/ci/gui-test-map.json", "desktop/native/tools/ci/native-test-partition.json"];
const PR_3029 = [
  `${NATIVE_TESTS}CardMovementStateTableTests.swift`,
  `${NATIVE_TESTS}MovementStateTableTests.swift`,
  `${NATIVE_TESTS}WidgetStateTableTests.swift`,
  ...LEDGERS,
  "desktop/tests/cockpit/browser/te-glance-states.spec.mjs",
  "desktop/tests/cockpit/glance-states-fixture.mjs",
  "desktop/tests/cockpit/unit/glance-widget-states-view.test.mjs",
  "desktop/tests/shared/states/glance-widget-view.mjs",
  "desktop/tests/shared/states/glance.json",
  "desktop/tests/shared/states/glance.zh.md",
  "desktop/tests/shared/states/movements.json",
  "desktop/tests/shared/states/widget.json",
  "desktop/tests/shared/states/widget.zh.md",
];

test("#3052: the files of #3029 pass, and one source file among them fails", (t) => {
  const f = fixture(t, { files: Object.fromEntries(LEDGERS.map((path) => [path, "{}\n"])) });
  const files = Object.fromEntries(PR_3029.map((path) => [path, "[]\n"]));
  for (const path of LEDGERS) files[path] = "{\"more\": 1}\n";
  f.passes("#3029", files);
  const source = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/Card.swift";
  const log = f.fails("#3029 with a source file", { ...files, [source]: "code\n" });
  assert.ok(log.includes(`together with product code (${JSON.stringify(source)}).`), `only the source file is product code: ${log}`);
});

test("#3052: product code alone passes", (t) => {
  const f = fixture(t);
  f.passes("product", { ...code(PRODUCT[0]), ...code(PRODUCT[1]), ...code(PRODUCT[2]), "desktop/tests/cockpit/unit/a.test.mjs": "test\n" });
});

test("#3052: the rule works before the state tables exist", (t) => {
  const f = fixture(t, { files: { [TABLE]: null } });
  f.passes("product", code());
  f.passes("a first table alone", { [TABLE]: table(ROWS) });
  f.fails("a first table with product code", { [TABLE]: table(ROWS), ...code() });
  f.fails("another target with product code", { [ADR]: "new\n", ...code() });
});

test("#3052: the base branch's rule judges; a pull request cannot loosen it, and odd paths do not slip through", (t) => {
  const f = fixture(t);
  f.fails("the pull request rewrites the rule", { "scripts/approved-target.mjs": "process.exit(0);\n", [ADR]: "new\n", ...code() });
  f.fails("the pull request deletes the rule", { "scripts/approved-target.mjs": null, [ADR]: "new\n", ...code() });
  for (const name of ["a b.go", "a\tb.go", "a\"b.go", "a\nb.go", "ü中.go", "100%.go"]) {
    const log = f.fails(JSON.stringify(name), { [`cli/${name}`]: "x\n", [ADR]: "new\n" });
    assert.equal(log.match(/::error/g).length, 1, "one annotation on one line");
    assert.match(log, /::error [^\n]*together with product code [^\n]*\.go"\)\./);
    if (name.includes("%")) assert.ok(log.includes("cli/100%25.go"), "a percent sign cannot start an escape in the annotation");
  }
  // Before the rule is on the base there is nothing to judge with.
  const first = fixture(t, { rule: null });
  assert.match(first.passes("introduction", { "scripts/approved-target.mjs": read("scripts/approved-target.mjs"), [ADR]: "new\n", ...code() }),
    /::notice::The approved target rule is awaiting its introduction/);
});

test("#3052: the step judges a pull request only, never a merge group", () => {
  // github.event_name is merge_group in ci.yml's call of this workflow, push or schedule in the train's.
  assert.equal(stepIf, "${{ !cancelled() && github.event_name == 'pull_request' && steps.proof.outputs.reuse != 'true' }}");
});

test("#3052: what counts as target and as product code", () => {
  for (const path of [...TARGETS, "desktop/tests/shared/states/glance.json", "desktop/official-visuals/cockpit-baselines/rocket/a/b.png"]) {
    assert.equal(isTarget(path), true, path);
    assert.equal(isProduct(path), false, path);
  }
  for (const path of ["desktop/tests/shared/states/quota.zh.md", "desktop/tests/shared/provider-surfaces.json", "docs/adr.md",
    "docs/design-reference.md.bak", "desktop/official-visuals/cockpit-baselines/README.md", "desktop/official-visuals/theme.css"])
    assert.equal(isTarget(path), false, path);
  // What ships or drives the build of the app.
  for (const path of ["cli/internal/quota/routes.registry.json", "clients/swift/W/Sources/A.swift", "desktop/cockpit/web/cockpit.css",
    "desktop/shared/te/params/params.json", "desktop/official-visuals/theme.css", "desktop/native/tools/package-neutral.sh",
    "desktop/native/update/notes/1.0.0.en.md", "desktop/official-visuals/LICENSE.md", "desktop/official-visuals/cockpit/hull/SOURCES.md",
    "desktop/third-party/fonts/README.md", "desktop/official-visuals/runtime/README.md", "desktop/native/A/Sources/A/Resources/README.md",
    "desktop/native/A/Sources/A/Resources/NOTICE.md", "cli/THIRD-PARTY-NOTICES.md", "desktop/native/ModelPlanAppIntegration/MENU_BAR.md",
    "cli/internal/a_testing.go", "cli/internal/testdata.go"])
    assert.equal(isProduct(path), true, path);
  // What only tests, lists or describes.
  for (const path of ["desktop/tests/cockpit/fixture.mjs", "desktop/native/ModelPlanSettings/Tests/A.swift", "desktop/native/ShellTests/A.swift",
    "desktop/native/ModelPlanCredentialAgent/tools/tests/a.py", "clients/swift/W/Tests/A.swift", "cli/internal/a_test.go",
    "cli/internal/quota/testdata/a.json", ...LEDGERS, "desktop/native/tools/ci/design-capture-registry.json",
    "desktop/native/tools/ci/design-capture-pilot/DesignCaptureWidget.swift", "desktop/native/tools/ci/gui_test_selection.py",
    "desktop/native/tools/ci/native_test_partition.py", "desktop/native/tools/ci/test_native_test_partition.py",
    "desktop/official-visuals/cockpit-baselines/README.md", "desktop/cockpit/README.md", "desktop/README.md", "cli/README.md",
    "clients/swift/ModelPlanWire/README.md", "cli/internal/quota/AGENTS.md", "desktop/native/ModelPlanDock/CLAUDE.md",
    "scripts/a.mjs", "docs/design-captures.md", ".github/workflows/desktop.yml"])
    assert.equal(isProduct(path), false, path);
});

test("#3052: every committed state table may drop one of its marks", () => {
  const dir = new URL("desktop/tests/shared/states/", root);
  // The tables arrive one page at a time.
  const names = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : [];
  for (const name of names) {
    const text = readFileSync(new URL(name, dir), "utf8"), rows = JSON.parse(text);
    assert.ok(Array.isArray(rows), `${name} is a list of rows, or the exception cannot read it`);
    const marked = rows.find((row) => Object.hasOwn(row, "code_differs"));
    if (marked) assert.equal(onlyMarksRemoved(text, table(without(rows, marked.id))), true, name);
    assert.equal(onlyMarksRemoved(text, text), false, `${name}: no mark gone`);
  }
});

test("#3052: a pull request of targets alone starts no Mac job, capture or design round", (t) => {
  // desktop.yml: its own scope step decides.
  const desktop = read(".github/workflows/desktop.yml");
  const block = desktop.slice(desktop.indexOf("\n  pr-scope:\n"));
  const script = /run: \|\n((?: {10}.*\n|\n)+)/.exec(block.slice(block.indexOf("- id: scope")))[1].replace(/^ {10}/gm, "");
  const MAC_PATHS = /^ {2}MAC_PATHS: (.*)$/m.exec(desktop)[1];
  const dir = mkdtempSync(join(tmpdir(), "approved-target-mac-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const mac = (paths) => {
    git("checkout", "-q", "-f", "-B", "pr", "main");
    for (const path of paths) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), "x\n");
    }
    git("add", "-A");
    git("commit", "-qm", "pr");
    git("checkout", "-q", "-f", "-B", "merge", "main");
    git("merge", "-q", "--no-ff", "-m", "m", "pr");
    const output = join(dir, ".git", "output");
    writeFileSync(output, "");
    execFileSync("bash", ["-c", script], { cwd: dir, env: { PATH: process.env.PATH, MAC_PATHS, RUNNER_TEMP: join(dir, ".git"), GITHUB_OUTPUT: output } });
    return readFileSync(output, "utf8").trim();
  };
  assert.equal(mac(TARGETS), "mac=false");
  assert.equal(mac([PICTURE]), "mac=false");
  assert.equal(mac([PICTURE, "desktop/official-visuals/theme.css"]), "mac=true", "other visuals still do");
  // #3032: the pull request Mac job (compile, tests, captures) starts on every pull request and decides for itself, so
  // its decision is read here, not the paths list of a trigger.
  const registry = JSON.parse(read("desktop/native/tools/ci/design-capture-registry.json"));
  const job = (paths, over = {}) => decide({ pr: { draft: false, labels: [], body: "", ...over }, paths, registry, event: "pull_request" });
  for (const paths of [TARGETS, ...TARGETS.map((path) => [path])]) {
    for (const over of [{}, { labels: [{ name: "pictures" }] }, { draft: true, labels: [{ name: "pictures" }] }]) {
      const { mac: started, captures } = job(paths, over);
      assert.deepEqual({ started, captures }, { started: false, captures: false }, paths.join());
    }
    assert.equal(needsCompile(paths), false, `${paths.join()}: the merge gate waits for no mac-compile`);
  }
  assert.equal(job([TABLE, "desktop/native/A/Sources/A/A.swift"]).mac, true, "beside product code a table is one more input");
  assert.equal(needsCompile([TABLE, "desktop/official-visuals/theme.css"]), true);
  const design = parseDesignConf(read("scripts/merge-gates/design-paths.conf"));
  assert.deepEqual(designTouch(TARGETS.map((filename) => ({ filename, status: "modified" })), design), { touching: false, surfaces: [] });
});
