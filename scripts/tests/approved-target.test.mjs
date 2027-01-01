// SPDX-License-Identifier: MIT
// #3052: a product pull request may not change the approved target, and each issue a pull request names is open, in an
// open milestone. These tests run the shipped step of repo-checks.yml on scratch merge commits and against a local GitHub, so the
// base branch's rule judges them as it does in CI.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";
import { blob, declaredSurfaces, designSource, designVerdict, orderedIssue, issueProblems, TRUSTED, hasDoneWhen, isExempt, isProduct, isTarget, onlyMarksRemoved, ownIssues } from "../approved-target.mjs";
import { designTouch, needsCompile, parseDesignConf } from "../merge-gates/rules.mjs";
import { decide } from "../mac-compile/pr.mjs";
import { readCaptures } from "../design-captures-plan.mjs";
import { summary } from "../data-sync.mjs";
import { REVERT_BRANCH, renderIncident } from "../train/red.mjs";
import { render as ownerReport, tellReports } from "../train/owner-evidence.mjs";
import { renderBody as hostedReport } from "../merge-gates/post-merge.mjs";
import { hostedIssue } from "../rerun-once.mjs";
import { alertIssue, alertText } from "../ci-pool/deferrals.mjs";
import { followupIssue } from "../pr-review/codex-loop.mjs";
import { revertBody } from "../train/revert.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
// The shipped rule; only the waits between two tries are shorter, so an outage does not cost a test 20 seconds.
const SHIPPED = read("scripts/approved-target.mjs");
const RULE = SHIPPED.replace("WAITS = [5_000, 15_000]", "WAITS = [5, 15]");

const STEP = "approved target, and the issue a pull request belongs to (#3052)";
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
  const { code_differs: _mark, repair: _repair, ...rest } = row;
  return rest;
});
const edit = (rows, id, change) => rows.map((row) => (row.id === id ? { ...row, ...change } : row));

const TABLE = "desktop/tests/shared/states/quota.json";
const PICTURE = "desktop/official-visuals/cockpit-baselines/behaviour/quota.png";
const ADR = "docs/adr/0001-engine.md";
const DESIGN = "docs/design-reference.md";
const REGISTRY = "cli/internal/quota/routes.registry.json";
const DECISIONS = "scripts/required-route-decisions.json";
const TARGETS = [TABLE, PICTURE, ADR, DESIGN, DECISIONS];
const PRODUCT = ["cli/internal/quota/a.go", "desktop/cockpit/src/quota.ts", "clients/swift/Wire/Sources/A.swift"];

// ---- a local GitHub ----

// It answers the rule's GraphQL request from a state file, in its own process, because the steps run synchronously. Every
// request is logged, so a test can count them.
const SERVER = `
const { createServer } = require("node:http"), fs = require("node:fs"), [, state, log] = process.argv;
createServer((req, res) => {
  let body = "";
  req.on("data", (part) => { body += part; }).on("end", () => {
    const world = JSON.parse(fs.readFileSync(state, "utf8"));
    if (req.method === "GET") return res.end(JSON.stringify(world.comments ?? []));
    const { query } = JSON.parse(body);
    const nth = fs.readFileSync(log, "utf8").split("\\n").length - 1, status = world.statuses?.[nth] ?? world.status ?? 200;
    fs.appendFileSync(log, JSON.stringify({ query, token: req.headers.authorization }) + "\\n");
    const repository = {}, errors = [...(world.errors ?? [])];
    for (const [, kind, n] of query.matchAll(/\\b([pi])(\\d+):/g)) {
      const node = (kind === "p" ? world.pulls : world.issues)[n];
      repository[kind + n] = node ?? null;
      // As GitHub: a reason is given only when asked, and a duplicate reads as not planned unless asked for by name.
      const asked = /stateReason(\\(enableDuplicate:true\\))?/.exec(query);
      for (const blocker of node?.blockedBy?.nodes ?? []) {
        if (!asked) delete blocker.stateReason;
        else if (!asked[1] && blocker.stateReason === "DUPLICATE") blocker.stateReason = "NOT_PLANNED";
      }
      if (!node) errors.push({ type: "NOT_FOUND", path: ["repository", kind + n] });
    }
    if (status === "cut") return req.socket.destroy();
    res.writeHead(status, { "content-type": "application/json", ...(status === 200 ? {} : world.headers) });
    res.end(world.raw ?? JSON.stringify({ data: world.noData ? null : { repository }, ...(errors.length ? { errors } : {}) }));
  });
}).listen(0, "127.0.0.1", function () { console.log(this.address().port); });`;
const REPO = "modelplan/modelplan";
const github = { dir: mkdtempSync(join(tmpdir(), "approved-target-github-")) };
before(async () => {
  github.child = spawn(process.execPath, ["-e", SERVER, join(github.dir, "state.json"), join(github.dir, "log")], { stdio: ["ignore", "pipe", "inherit"] });
  github.port = await new Promise((done, failed) => { github.child.stdout.once("data", (port) => done(Number(port))); github.child.once("error", failed); });
});
after(() => { github.child.kill(); rmSync(github.dir, { recursive: true, force: true }); });
const serve = (world) => { writeFileSync(join(github.dir, "state.json"), JSON.stringify(world)); writeFileSync(join(github.dir, "log"), ""); };
const requests = () => readFileSync(join(github.dir, "log"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

const issue = (number, { state = "OPEN", body = "Text.\n\n## Done when\nIt works.\n", milestone = { title: "Release", state: "OPEN" }, blockers = [], hidden = 0 } = {}) => ({
  number, state, body, milestone,
  issueDependenciesSummary: { blockedBy: blockers.filter((b) => b.state === "OPEN").length + hidden },
  blockedBy: { nodes: blockers.map((b) => ({ repository: { nameWithOwner: REPO }, ...b })) },
});
const pull = (number, body, state = "OPEN", { ref = "claude/work", own = true, bot = false } = {}) => ({ number, body, state, headRefName: ref, isCrossRepository: !own,
  author: bot ? { __typename: "Bot", login: "github-actions" } : { __typename: "User", login: "someone" } });
const world = ({ issues = [issue(5)], pulls = [pull(7, "Closes #5")], ...rest } = {}) => ({ ...rest, issues: Object.fromEntries(issues.map((i) => [i.number, i])), pulls: Object.fromEntries(pulls.map((p) => [p.number, p])) });
const GOOD = world();
const pullEvent = (body = "Closes #5", { ref = "claude/work", own = true, bot = false } = {}) => ({ pull_request: { number: 7, body,
  head: { ref, repo: { full_name: own ? REPO : "someone/modelplan" } }, user: { login: bot ? "github-actions[bot]" : "someone" } } });

// A base commit holding the rule and one file of each kind; `judge` merges one change into it and runs the shipped step.
function fixture(t, { files = {}, rule = RULE } = {}) {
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
    [REGISTRY]: '{"routes":[]}',
    [DECISIONS]: read(DECISIONS),
    ...files,
  };
  put(Object.fromEntries(Object.entries(base).filter(([, content]) => content !== null)));
  git("commit", "-qm", "base");
  const merge = (changes, renames = {}, { number = 7, onto = "main", from = "modelplan/claude/work" } = {}) => {
    git("checkout", "-q", "-f", "-B", "pr", onto);
    for (const [from, to] of Object.entries(renames)) {
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      git("mv", from, to);
    }
    put(changes);
    git("commit", "-q", "--allow-empty", "-m", "pr");
    git("checkout", "-q", "-f", "-B", "merge", onto);
    git("merge", "-q", "--no-ff", "-m", `Merge pull request #${number} from ${from}\n\nTitle`, "pr");
    return git("rev-parse", "HEAD");
  };
  // Runs the shipped step on the checked-out commit for one event.
  const step = (event, env = {}) => {
    const path = join(temp, "event.json");
    writeFileSync(path, JSON.stringify(event));
    const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", stepRun], { cwd: dir, encoding: "utf8", env: {
      PATH: process.env.PATH, HOME: temp, RUNNER_TEMP: temp, GITHUB_EVENT_NAME: event.merge_group ? "merge_group" : "pull_request", GITHUB_EVENT_PATH: path,
      GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "t", GITHUB_API_URL: `http://127.0.0.1:${github.port}`, GITHUB_GRAPHQL_URL: `http://127.0.0.1:${github.port}/graphql`, ...env } });
    return { status: run.status, log: `${run.stdout}${run.stderr}` };
  };
  const judge = (changes, renames) => {
    serve(GOOD);
    merge(changes, renames);
    return step(pullEvent());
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
  return { passes, fails, git, merge, step, dir };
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

// #3406: the closing tag of a note says whose words still differ. One who meets the row takes its own name out.
const TAGGED = [
  { id: "calm", en: "Lasts to the reset", code_differs: "Code writes another sentence. [differs: engine, web, native]" },
  { id: "used", en: "Used", code_differs: "[differs: engine, native]" },
  { id: "old", en: "12m ago", code_differs: "No scene yet." },
];
const noted = (id, note) => table(edit(TAGGED, id, { code_differs: note }));

test("#3406: a row may lose names of the closing tag of its note together with product code", (t) => {
  const f = fixture(t, { files: { [TABLE]: table(TAGGED) } });
  const text = "Code writes another sentence.";
  for (const [label, after] of [
    ["the first name", noted("calm", `${text} [differs: web, native]`)],
    ["a middle name", noted("calm", `${text} [differs: engine, native]`)],
    ["the last name in the list", noted("calm", `${text} [differs: engine, web]`)],
    ["two names", noted("calm", `${text} [differs: web]`)],
    ["every name, and the tag with its space", noted("calm", text)],
    ["a name of a note that is only a tag", noted("used", "[differs: native]")],
    ["the key of a tagged note", table(without(TAGGED, "calm"))],
    ["a name in one row and the key of another", table(without(edit(TAGGED, "calm", { code_differs: `${text} [differs: web]` }), "used"))],
  ]) f.passes(label, { [TABLE]: after, ...code() });
});

test("#3583: the rejection explains which changes may travel with product code", (t) => {
  const f = fixture(t);
  const log = f.fails("changed words", { [TABLE]: table(edit(ROWS, "old", { en: "Old" })), ...code() });
  assert.match(log, /remove its `code_differs` mark/);
  assert.match(log, /remove names from the closing `\[differs: \.\.\.\]` tag/);
  assert.match(log, /add or replace engine scene names in `scene`/);
});

test("#3141: a row may name another engine scene together with product code, and nothing else with it", (t) => {
  const f = fixture(t, { files: { [TABLE]: table(edit(ROWS, "used", { scene: "normal" })) } });
  const named = edit(edit(ROWS, "used", { scene: "used_up" }), "old", { scene: "old_week" });
  f.passes("a new and another scene", { [TABLE]: table(named), ...code() });
  f.passes("a list of scenes", { [TABLE]: table(edit(named, "old", { scene: ["old_week", "old"] })), ...code() });
  f.passes("a scene and a mark that goes", { [TABLE]: table(without(edit(named, "calm", { scene: "calm" }), "calm")), ...code() });
  for (const [why, rows] of [
    ["a scene and a changed word", edit(named, "old", { en: "Old" })],
    ["a scene and a new mark", edit(named, "old", { code_differs: "Code differs." })],
    ["a lost scene", ROWS],
    ["words in the place of a scene", edit(ROWS, "old", { scene: "Shows the old week" })],
    ["no name", edit(ROWS, "old", { scene: null })],
    ["an empty list", edit(ROWS, "old", { scene: [] })],
    ["another new field", edit(named, "old", { action: "none" })],
  ]) f.fails(why, { [TABLE]: table(rows), ...code() });
});

test("#3406: any other change of a tagged note fails", (t) => {
  const f = fixture(t, { files: { [TABLE]: table(TAGGED) } });
  const text = "Code writes another sentence.";
  for (const [label, after] of [
    ["a new name", noted("calm", `${text} [differs: engine, web, native, cli]`)],
    ["a name replaced", noted("calm", `${text} [differs: engine, cli]`)],
    ["names reordered", noted("calm", `${text} [differs: native, web, engine]`)],
    ["fewer names, reordered", noted("calm", `${text} [differs: native, engine]`)],
    ["a name twice", noted("calm", `${text} [differs: web, web]`)],
    ["another text before fewer names", noted("calm", "Code writes another word. [differs: web]")],
    ["another text without the tag", noted("calm", "Code writes another word.")],
    ["a space left where the tag was", noted("calm", `${text} `)],
    ["the tag no longer at the end", noted("calm", `${text} [differs: web] Soon.`)],
    ["an empty tag", noted("calm", `${text} [differs: ]`)],
    ["an empty note", noted("used", "")],
    ["a tag added to a note without one", noted("old", "No scene yet. [differs: engine]")],
    ["fewer names and another word of the row", table(edit(TAGGED, "calm", { code_differs: `${text} [differs: web]`, en: "Lasts" }))],
    ["fewer names in one row and a new name in another", table(edit(edit(TAGGED, "calm", { code_differs: text }), "used", { code_differs: "[differs: engine, native, web]" }))],
  ]) f.fails(label, { [TABLE]: after, ...code() });
  // A tag in the middle of a note is text like any other.
  const middle = edit(TAGGED, "calm", { code_differs: "Code [differs: engine, web] writes another sentence." });
  const g = fixture(t, { files: { [TABLE]: table(middle) } });
  g.fails("a name out of a tag in the middle of a note", { [TABLE]: table(edit(middle, "calm", { code_differs: "Code [differs: web] writes another sentence." })), ...code() });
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

test("#4504: a newly null mark needs one repair line, even in a target-only change", (t) => {
  const rows = edit(ROWS, "old", { code_differs: null });
  const f = fixture(t, { files: { [TABLE]: table(rows) } });
  const changed = { [TABLE]: table(edit(rows, "calm", { code_differs: null })) };
  for (const diff of [changed, { ...changed, ...code() }]) {
    const log = f.fails("null mark", diff);
    assert.equal(log.match(/code_differs is null\. Remove the key\./g)?.length, 1);
  }
  f.passes("old null retained", { [TABLE]: table(without(rows, "calm")), ...code() });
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
    "desktop/native/tools/ci/design-captures.d/example.json": "{}\n",
    "desktop/official-visuals/cockpit-baselines/README.md": "pictures\n",
    "desktop/cockpit/README.md": "cockpit\n",
    "source-policy.json": "{}\n",
  });
});

test("#3645: observation self-tests may travel with a state table change", (t) => {
  fixture(t).passes("table and self-tests", {
    [TABLE]: table(edit(ROWS, "old", { en: "13m ago" })),
    "desktop/native/verification/ObservationSelfTests.swift": "test\n",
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

test("#3052: the step runs on every pull request event and on a merge group, never on reused evidence", () => {
  // github.event_name is merge_group in ci.yml's call of this workflow, push or schedule in the train's. An issue changes
  // while the head does not, so the reuse of an earlier run (#2740) does not count here.
  assert.equal(stepIf, "${{ !cancelled() && (github.event_name == 'pull_request' || github.event_name == 'merge_group') }}");
  assert.match(workflow, /^    types: \[opened, synchronize, reopened, ready_for_review, edited,/m, "drafts are judged from their first push");
  assert.doesNotMatch(stepIf, /draft/);
  assert.match(blocks[0], /^ {10}GITHUB_TOKEN: \$\{\{ github\.token \}\}$/m);
  assert.match(blocks[0], /^ {10}ISSUE_CHECK: \$\{\{ vars\.ISSUE_CHECK \}\}$/m);
});

// ---- the issues a pull request belongs to ----

const ISSUE_ERROR = /::error title=issue of a pull request \(#3052\)::/;
// One pull request event on an unchanged merge commit; only GitHub's state differs between the calls.
function onPull(t) {
  const f = fixture(t);
  f.merge(code());
  const run = (state, body = state.pulls[7]?.body ?? "Closes #5", env) => { serve(state); return f.step(pullEvent(body), env); };
  return {
    green: (why, state, body) => { const { status, log } = run(state, body); assert.equal(status, 0, `${why}: ${log}`); return log; },
    red: (why, state, message, body, env) => {
      const { status, log } = run(state, body, env);
      assert.equal(status, 1, `${why}: ${log}`);
      assert.match(log, ISSUE_ERROR, why);
      assert.match(log, message, why);
      return log;
    },
  };
}

test("#3052: no issue is red, one named issue is green", (t) => {
  const { green, red } = onPull(t);
  for (const body of ["Closes #5", "fixes: #5", `Resolves ${REPO}#5`, `Closes https://github.com/${REPO}/issues/5.`, "Part of #5, left: #6 (the rest)", "- Part of #5 (the code follows)",
    "Closes #5\n\nPart of #5, left: nothing. Refs #8, #9."]) {
    green(body, world({ pulls: [pull(7, body)] }));
    assert.equal(requests().length, 1, `${body}: one batched read`);
  }
  for (const body of ["", "Refs #5", "See #5", "<!-- Closes #5 -->", "`Closes #5`", "```\nCloses #5\n```", "Closes other/repo#5", "the first part of #5"]) {
    red(JSON.stringify(body), world({ pulls: [pull(7, body)] }), /names no issue.*Write "Closes #<n>"/);
  }
  red("a pull request's number", world({ pulls: [pull(7, "Closes #99")] }), /#99 is not an issue of this repository/);
});

test("#3388: several named issues pass when each of them does", (t) => {
  const { green, red } = onPull(t);
  for (const body of ["Closes #5, closes #6", "Closes #5\nPart of #6, left: #8", "Part of #5, left: #8. Part of #6, left: #8"]) {
    const log = green(body, world({ issues: [issue(5), issue(6)], pulls: [pull(7, body)] }), body);
    assert.match(log, /Issue of #7: open, in an open milestone/);
    assert.equal(requests().length, 1, `${body}: one batched read`);
  }
  const both = "Closes #5, closes #6";
  const two = (five, six) => world({ issues: [issue(5, five), issue(6, six)], pulls: [pull(7, both)] });
  for (const [why, over, message] of [
    ["closed", { state: "CLOSED" }, /Issue #6 is closed/],
    ["blocked", { blockers: [{ number: 9, state: "OPEN" }] }, /Issue #6 has an open blocker \(#9\)/],
    ["no done-when", { body: "Text." }, /Issue #6 has no done-when/],
    ["put off", { milestone: { title: "Later", state: "OPEN" } }, /Issue #6 sits in "Later"/],
  ]) assert.doesNotMatch(red(why, two({}, over), message, both), /Issue #5 /, why);
  const log = red("every bad one is named", two({ state: "CLOSED" }, { milestone: null }), /Issue #5 is closed/, both);
  assert.match(log, /Issue #6 has no milestone/);
  red("one of them is no issue", world({ pulls: [pull(7, "Closes #5, closes #99")] }), /#99 is not an issue of this repository/, "Closes #5, closes #99");
  // A number GitHub cannot be asked for does not take the question from the other issue.
  const huge = "Closes #5, closes #99999999999";
  const asked = red("a number too large", world({ issues: [issue(5, { state: "CLOSED" })], pulls: [pull(7, huge)] }), /#99999999999 is not an issue/, "");
  assert.match(asked, /Issue #5 is closed/);
  assert.ok(requests().every(({ query }) => !query.includes("99999999999")), "it is never asked for");
  // An issue that cannot be read is told, and hides nothing about the others.
  const half = red("one unreadable", world({ issues: [issue(5, { state: "CLOSED" }), issue(6)], pulls: [pull(7, both)], errors: [refused(6)] }), /Issue #5 is closed/, both);
  assert.match(half, /could not be read from GitHub \(GraphQL error FORBIDDEN\)/);
  red("unreadable alone", world({ issues: [issue(5), issue(6)], pulls: [pull(7, both)], errors: [refused(6)] }), /could not be read from GitHub/, both);
});

test("#3388: a merge group checks every issue of every pull request", (t) => {
  const { run } = queued(t);
  const many = (seven = {}) => world({ issues: [issue(5), issue(6), issue(9, seven)], pulls: [pull(7, "Closes #5, closes #9"), pull(8, "Closes #6")] });
  const green = run(many());
  assert.equal(green.status, 0, green.log);
  assert.match(green.log, /Issue of #7: open/);
  const red = run(many({ state: "CLOSED" }));
  assert.equal(red.status, 1, red.log);
  assert.match(red.log, /::error [^\n]*Pull request #7: Issue #9 is closed/);
  assert.match(red.log, /Issue of #8: open/);
});

test("#3052: a closed issue is red, reopened it is green", (t) => {
  const { green, red } = onPull(t);
  red("closed", world({ issues: [issue(5, { state: "CLOSED" })] }), /Issue #5 is closed\. Reopen it/);
  green("open", world());
});

test("#3052: an issue without an open milestone, or in Later, is red; in an open milestone it is green", (t) => {
  const { green, red } = onPull(t);
  const MOVE = /move the issue to an open milestone other than "Later"/;
  assert.match(red("none", world({ issues: [issue(5, { milestone: null })] }), MOVE), /Issue #5 has no milestone/);
  assert.match(red("closed", world({ issues: [issue(5, { milestone: { title: "Release", state: "CLOSED" } })] }), MOVE), /closed milestone/);
  for (const title of ["Later", " later"]) assert.match(red(title, world({ issues: [issue(5, { milestone: { title, state: "OPEN" } })] }), MOVE), /sits in "Later"/);
  green("open", world({ issues: [issue(5, { milestone: { title: "Later fixes", state: "OPEN" } })] }));
});

const laterIncident = {
  ...issue(5, { milestone: { title: "Later", state: "OPEN" } }),
  author: { __typename: "Bot", login: "github-actions" },
  labels: { nodes: [{ name: "train-red" }] },
};

test("#4095: a workflow train-red incident in Later is green", (t) => {
  onPull(t).green("incident", world({ issues: [laterIncident] }));
  assert.match(requests()[0].query, /labels\(first:\d+\)\{nodes\{name\}\}/);
});

test("#4095: an ordinary issue in Later is red even from the workflow", (t) => {
  const ordinary = { ...laterIncident, labels: { nodes: [] } };
  onPull(t).red("no incident label", world({ issues: [ordinary] }), /Issue #5 sits in "Later"/);
});

test("#4095: train-red in Later is red for another author", (t) => {
  const other = { ...laterIncident, author: { __typename: "User", login: "someone" } };
  onPull(t).red("another author", world({ issues: [other] }), /Issue #5 sits in "Later"/);
});

test("#3052: no done-when is red, text on the line or below it is green", (t) => {
  const { green, red } = onPull(t);
  red("none", world({ issues: [issue(5, { body: "Text." })] }), /Issue #5 has no done-when\. Add a "## Done when" section/);
  green("one", world());
  for (const body of ["## Done when\nit works", "## Done when\n- it works", "## Done when it works", "**Done when**\n- [ ] a", "**Done when:** it works", "Done when: it works", "Done when\n\n* [x] a",
    "### Done-when (rest)\n  1. a\n## Next", "Done when\r\n- [ ] a\r\n", "## Done when\n\n**First**\nit works", "## Done when\n<!-- hint -->\n完成"]) assert.equal(hasDoneWhen(body), true, body);
  for (const body of [null, "", "it works", "## Done when", "## Done when\n- [ ] ", "## Done when\n- [ ]\n- [x]\n-\n*\n1.\n", "## Done when\n\n## Notes\nit works", "**Done when**\n\n**Notes**\nit works",
    "## Done when\n<!-- it works -->", "<!--\n## Done when\nit works\n-->", "```\n## Done when\nit works\n```", "it works\n## Done when", "It is done when\nit works"]) assert.equal(hasDoneWhen(body), false, body);
});

test("#3052: a reopened blocker is red on the unchanged head, a closed one is green", (t) => {
  const { green, red } = onPull(t);
  green("closed blocker", world({ issues: [issue(5, { blockers: [{ number: 6, state: "CLOSED" }] })] }));
  red("reopened", world({ issues: [issue(5, { blockers: [{ number: 6, state: "OPEN" }] })] }), /Issue #5 has an open blocker \(#6\)\. Finish the blocker first/);
  red("one GitHub counts but does not show", world({ issues: [issue(5, { hidden: 1 })] }), /open blocker \(1 that cannot be named here\)/);
  const log = red("one of another repository", world({ issues: [issue(5, { blockers: [{ number: 6, state: "OPEN", repository: { nameWithOwner: "o/private" } }] })] }), /1 that cannot be named here/);
  assert.doesNotMatch(log, /private/);
});

const closed = (number, stateReason, more = {}) => ({ number, state: "CLOSED", stateReason, ...more });

test("#4251: a blocker closed as not planned is red and names it", (t) => {
  const { green, red } = onPull(t);
  const blocked = (blockers, hidden) => world({ issues: [issue(5, { blockers, hidden })] });
  red("not planned", blocked([closed(6, "NOT_PLANNED")]),
    /Pull request #7: Issue #5 has a blocker closed as not planned \(#6\), so that work was not done\. Remove the "blocked by" link if it no longer holds/);
  for (const [why, blocker] of [["completed", closed(6, "COMPLETED")], ["duplicate", closed(6, "DUPLICATE")], ["closed before reasons", closed(6, null)]]) {
    green(why, blocked([blocker]));
  }
  red("reopened", blocked([{ number: 6, state: "OPEN", stateReason: "REOPENED" }]), /Issue #5 has an open blocker \(#6\)/);
  const other = red("of another repository", blocked([closed(6, "NOT_PLANNED", { repository: { nameWithOwner: "o/private" } })]),
    /closed as not planned \(1 that cannot be named here\)/);
  assert.doesNotMatch(other, /private/);
  // Each kind is told on its own, and neither hides or counts for the other.
  const both = red("beside an open one that cannot be shown", blocked([closed(6, "NOT_PLANNED"), closed(8, "COMPLETED")], 1),
    /Issue #5 has an open blocker \(1 that cannot be named here\)/);
  assert.match(both, /closed as not planned \(#6\)/);
});

test("#3052: a GitHub that stays unreadable is red on a pull request and says so", (t) => {
  const { green, red } = onPull(t);
  const WHY = /The issue could not be read from GitHub \(.*\), so nothing shows .* Re-run the failed job/;
  for (const [why, tries, over] of [["an outage", 3, { status: 502 }], ["a cut connection", 3, { status: "cut" }], ["too many requests", 3, { status: 429 }],
    ["a rate limit", 3, { errors: [{ type: "RATE_LIMITED" }] }], ["no permission", 1, { status: 401 }], ["refused, no rate limit", 1, { status: 403 }], ["not JSON", 1, { raw: "<html>" }],
    ["no data", 1, { noData: true }], ["blockers withheld", 1, { errors: [{ type: "FORBIDDEN", path: ["repository", "i5", "blockedBy", "nodes", 0] }] }],
    ["half an issue", 1, { issues: [{ ...issue(5), blockedBy: null }] }], ["no milestone field", 1, { issues: [{ ...issue(5), milestone: undefined }] }]]) {
    red(why, world(over), WHY);
    assert.equal(requests().length, tries, why);
  }
  red("no pull request", world({ pulls: [] }), WHY, "Closes #5");
  red("no token", world(), WHY, "Closes #5", { GITHUB_TOKEN: "" });
  red("no server", world(), WHY, "Closes #5", { GITHUB_GRAPHQL_URL: "http://127.0.0.1:1/graphql" });
  green("readable again", world());
});

test("#3052: a short outage is read again: 502, then 200, is green", (t) => {
  const { green, red } = onPull(t);
  for (const [why, over, tries] of [["502", { statuses: [502] }, 2], ["twice", { statuses: [502, 503] }, 3], ["cut", { statuses: ["cut"] }, 2], ["429", { statuses: [429] }, 2],
    ["a rate limit as 403", { statuses: [403], headers: { "x-ratelimit-remaining": "0" } }, 2]]) {
    green(why, world(over));
    assert.equal(requests().length, tries, why);
  }
  // GitHub asks for a longer wait than the run has.
  red("retry-after beyond the budget", world({ statuses: [429], headers: { "retry-after": "120" } }), /HTTP 429, rate limit/);
  assert.equal(requests().length, 1);
  // The three tries belong to the run, not to one of its two reads.
  red("across both reads", world({ issues: [issue(6)], pulls: [pull(7, "Closes #6")], statuses: [502, 200, 502, 502] }), /HTTP 502/, "Closes #5");
  assert.equal(requests().length, 4);
  // As shipped, the tries and the waits between them fit into 60 seconds.
  const [, tries, budget, each, waits] = /const TRIES = (\d+), BUDGET = ([\d_]+), TRY = ([\d_]+), WAITS = \[([^\]]+)\];/.exec(SHIPPED);
  const ms = (text) => Number(text.replaceAll("_", ""));
  assert.deepEqual([ms(tries), ms(budget)], [3, 60_000]);
  assert.ok(3 * ms(each) + waits.split(",").map(ms).reduce((a, b) => a + b) <= 60_000);
  assert.notEqual(RULE, SHIPPED, "the tests shorten the waits");
});

test("#3052: ISSUE_CHECK=off switches the issue question off and leaves the target question on", (t) => {
  const f = fixture(t);
  f.merge(code());
  const run = (value) => { serve(world({ pulls: [pull(7, "")] })); return f.step(pullEvent(""), { ISSUE_CHECK: value }); };
  const off = run("off");
  assert.equal(off.status, 0, off.log);
  assert.match(off.log, /::notice::The repository variable ISSUE_CHECK is off/);
  assert.equal(off.log.match(/Approved target of #7/g).length, 1, "the step's look at the rule does not run it");
  assert.equal(requests().length, 0);
  for (const value of ["", "on", "false"]) assert.equal(run(value).status, 1, value);
  f.merge({ [ADR]: "new\n", ...code() });
  const mixed = run("off");
  assert.equal(mixed.status, 1);
  assert.match(mixed.log, /changes the approved target/);
});

test("#3052: ISSUE_CHECK=off also covers a rule that does not load", (t) => {
  for (const [why, rule] of [["a syntax error", "const = ;\n"], ["a missing export", 'import { nothing } from "node:fs";\n'], ["a throw at the top", 'throw new Error("broken rule");\n']]) {
    const f = fixture(t, { rule });
    const base = f.git("rev-parse", "main");
    f.git("update-ref", "refs/remotes/origin/main", base);
    f.merge(code());
    for (const event of [pullEvent(), { merge_group: { base_sha: base } }]) {
      const off = f.step(event, { ISSUE_CHECK: "off" });
      assert.equal(off.status, 0, `${why}: ${off.log}`);
      assert.match(off.log, /::warning title=approved target \(#3052\)::ISSUE_CHECK is off and the rule does not load/, why);
      for (const value of ["", "on"]) assert.notEqual(f.step(event, { ISSUE_CHECK: value }).status, 0, `${why}, switch "${value}"`);
    }
  }
});

// ---- pull requests of this repository's own workflows ----

// The bodies as their generators write them.
const PIN = /gh pr create --head "\$b" .* --body "([^"]+)"/.exec(read(".github/workflows/codexbar-pin.yml"))?.[1].replaceAll("$V", "0.40.0");
const SHA = "a".repeat(40);

test("#3981: every automated issue passes the PR gate's Done when check", async (t) => {
  const run = { id: 1, path: ".github/workflows/train.yml", head_sha: SHA, head_branch: "main", event: "push", status: "completed" };
  const latest = { sha: SHA, run: 1, keys: ["gui"] };
  const deferred = [{ pr: 2, sha: SHA, run: 1 }];
  const bodies = {
    "red main": renderIncident({ green: SHA, red: SHA, latest: SHA, run: 1, attempt: 1, failed: [{ key: "gui", cls: "product" }] }, REPO),
    "owner evidence": ownerReport({ latest, since: 0, candidates: [] }, REPO),
    "hosted legs": hostedReport([{ sha: SHA, workflow: "ci", job: "mac", conclusion: "failure", run_id: 1 }], REPO),
    "hosted retry": hostedIssue({ ...run, run_attempt: 2 }, "retry limit").body,
    "nightly GUI": alertIssue(deferred, alertText(deferred), 1).body,
    "review follow-up": followupIssue(REPO, 2, { claim: "Missing check", path: "file.js", commentId: 3, sev: "P2" }).body,
  };
  const gh = {
    all: async () => [],
    post: async (path, issue) => { if (path === "/issues") bodies.performance = issue.body; },
  };
  const judge = async () => ({ train: { reports: [{ key: "perf", conclusion: "failure", runner: "mac", attempt: 1 }] } });
  await tellReports({ gh, order: [SHA], trains: [run], judge, repo: REPO });
  assert.ok(bodies.performance);

  const { doc, error } = parseWorkflowYaml(read(".github/workflows/route-selectors-weekly.yml"));
  assert.ok(doc, error);
  const step = doc.jobs.compare.steps.find((s) => s.run?.includes("gh issue create"));
  const dir = mkdtempSync(join(tmpdir(), "weekly-issue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "report.txt"), "Selector changed");
  const mock = 'gh() { if [[ "$2" == create ]]; then cat "$RUNNER_TEMP/body.md"; fi; }';
  bodies.weekly = execFileSync("bash", ["-c", mock + "\n" + step.run], {
    env: { PATH: process.env.PATH, RUNNER_TEMP: dir, CODE: "10", RUN_URL: "https://example.org/run" }, encoding: "utf8",
  });

  const rejected = Object.keys(bodies).filter((name) => !hasDoneWhen(bodies[name]));
  assert.deepEqual(rejected, []);
  assert.match(bodies["red main"], /## Done when\n+The repair is on main and the next train is green in the failed leg\./);
});

const GENERATED = [
  { ref: "data/sync-0.27.24-51789194923", bot: true, body: summary({ version: "0.27.24", previous: "0.27.10", changes: [{ name: "a.json", what: "2 values changed" }] }) },
  { ref: "deps/codexbar-v0.40.0", bot: true, body: PIN },
  { ref: REVERT_BRANCH(12, SHA), bot: true, body: revertBody({ plan: { pr: 12, sha: SHA, red: SHA, green: SHA, run: 1, attempt: 2, legs: [] }, pull: { body: "Closes #5" }, incidentUrl: `https://github.com/${REPO}/issues/9`, why: "only merge", repo: REPO }) },
];

test("#3052: the three generated pull requests pass without an issue; the same body on another branch is red", (t) => {
  const f = fixture(t);
  const mixed = { [ADR]: "new\n", ...code() };
  for (const { body, ...head } of GENERATED) {
    assert.ok(body?.length > 100, head.ref);
    const run = (from, changes = code()) => {
      f.merge(changes, {}, { from: `${from.own === false ? "someone" : "modelplan"}/${from.ref}` });
      serve(world({ pulls: [pull(7, body, "OPEN", from)] }));
      const base = f.git("rev-parse", "HEAD^1");
      f.git("update-ref", "refs/remotes/origin/main", base);
      return [f.step(pullEvent(body, from)), f.step({ merge_group: { base_sha: base } })];
    };
    for (const { status, log } of [...run(head), ...run(head, mixed)]) {
      assert.equal(status, 0, `${head.ref}: ${log}`);
      assert.match(log, /not asked, opened by a workflow of this repository/);
    }
    for (const other of [{ ...head, ref: "claude/work" }, { ...head, ref: `x/${head.ref}` }, { ...head, own: false }, ...(head.bot ? [{ ...head, bot: false }] : [])]) {
      for (const { status, log } of run(other)) {
        assert.equal(status, 1, `${JSON.stringify(other)}: ${log}`);
        assert.match(log, /names no issue/);
      }
      for (const { log } of run(other, mixed)) assert.match(log, /changes the approved target/);
    }
  }
  assert.equal(isExempt({ ref: "claude/work", own: true, bot: true }), false);
});

test("#3781: the author token's recorded train revert passes at its exact head only", (t) => {
  const f = fixture(t);
  const { ref, body } = GENERATED[2];
  f.merge({ [ADR]: "new\n", ...code() }, {}, { from: `modelplan/${ref}` });
  const head = f.git("rev-parse", "HEAD^2");
  const base = f.git("rev-parse", "HEAD^1");
  f.git("update-ref", "refs/remotes/origin/main", base);
  const pr = { ...pull(7, body, "OPEN", { ref }), headRefOid: head };
  const state = { green: SHA, red: SHA, latest: SHA, run: 1, attempt: 2,
    attribution: { kind: "culprit", culprit: { pr: 12, sha: SHA } }, revertPr: 7, revertHead: head };
  const incident = (over = {}) => ({
    ...issue(9, { body: renderIncident({ ...state, ...over }, REPO), milestone: null }),
    author: { __typename: "Bot", login: "github-actions" },
  });
  const events = [pullEvent(body, { ref }), { merge_group: { base_sha: base } }];
  for (const event of events) {
    serve(world({ pulls: [pr], issues: [incident()] }));
    const accepted = f.step(event);
    assert.equal(accepted.status, 0, accepted.log);
    assert.match(accepted.log, /not asked, opened by a workflow of this repository/);
    const off = f.step(event, { ISSUE_CHECK: "off" });
    assert.equal(off.status, 0, off.log);
    assert.match(off.log, /Approved target of #7: not asked, opened by a workflow of this repository/);
    serve(world({ pulls: [{ ...pr, headRefOid: SHA }], issues: [incident()] }));
    assert.equal(f.step(event).status, 1, "a later push requires the ordinary checks");
    assert.match(f.step(event, { ISSUE_CHECK: "off" }).log, /changes the approved target/);
    for (const invalid of [incident({ revertPr: 8 }), incident({ revertHead: SHA }), incident({ revertHead: null }),
      { ...incident(), author: pr.author }]) {
      serve(world({ pulls: [pr], issues: [invalid] }));
      const rejected = f.step(event);
      assert.equal(rejected.status, 1, rejected.log);
      assert.match(rejected.log, /names no issue/);
      assert.match(rejected.log, /changes the approved target/);
    }
  }
});

test("#3645: a person on a train revert branch still needs both checks", (t) => {
  const f = fixture(t);
  const from = { ref: REVERT_BRANCH(12, SHA), bot: false };
  f.merge({ [ADR]: "new\n", ...code() }, {}, { from: `modelplan/${from.ref}` });
  serve(world({ pulls: [pull(7, "Refs #5", "OPEN", from)] }));
  const result = f.step(pullEvent("Refs #5", from));
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /names no issue/);
  assert.match(result.log, /changes the approved target/);
  const off = f.step(pullEvent("Refs #5", from), { ISSUE_CHECK: "off" });
  assert.equal(off.status, 1, off.log);
  assert.match(off.log, /changes the approved target/);
  assert.doesNotMatch(off.log, /names no issue/);
});

test("#3052: the workflows still open their pull requests from the exempt branches", () => {
  assert.match(read(".github/workflows/data-sync.yml"), /branch="data\/sync-\$version-\$GITHUB_RUN_ID"/);
  assert.match(read(".github/workflows/codexbar-pin.yml"), /b="deps\/codexbar-v\$V"/);
  assert.equal(isExempt({ ref: REVERT_BRANCH(12, SHA), own: true, bot: true }), true);
});

test("#3052: the current body counts, not the event's, and a closed pull request is not asked", (t) => {
  const { green, red } = onPull(t);
  red("the issue was taken out since", world({ pulls: [pull(7, "Refs #5")] }), /names no issue/, "Closes #5");
  green("another issue since", world({ issues: [issue(6)], pulls: [pull(7, "Closes #6")] }), "Closes #5");
  assert.equal(requests().length, 2, "a body with a number nobody gave costs the one second read");
  assert.match(green("landed", world({ issues: [issue(5, { state: "CLOSED" })], pulls: [pull(7, "Closes #5", "MERGED")] })), /not asked/);
});

test("#3052: both questions are answered in one run", (t) => {
  const f = fixture(t);
  f.merge({ [ADR]: "new\n", ...code() });
  serve(world({ issues: [issue(5, { state: "CLOSED", body: "" })] }));
  const { status, log } = f.step(pullEvent());
  assert.equal(status, 1);
  assert.equal(log.match(/::error/g).length, 3, log);
});

// #4329: the shipped step reads the base's rule, the two registries and the current body.
const required = {
  id: "reader.login", candidate: { required: true },
  journey: { cases: [
    { fixture: "file", remaining: { session: 75, weekly: 60 }, steps: [{ answer: "first" }, { answer: "again", state: "current" }] },
    { fixture: "store", steps: [{ answer: "first" }] },
  ] },
};
const registry = (...routes) => ({ [REGISTRY]: JSON.stringify({ routes }) });
const proof = (route) => route && { required: route.candidate.required, cases: route.journey.cases };
const decision = (after) => ({ id: required.id, before: proof(required), after: proof(after) });
const citation = "Closes #5\nRoute decision: #42";
const enforcing = (records = {}) => ({ [DECISIONS]: JSON.stringify({ enforce: true, ...records }) });

test("#4329: the same head stays eligible while main introduces the evidence format", (t) => {
  const [file, store] = required.journey.cases;
  const changed = { ...required, journey: { cases: [{ ...file, remaining: { session: 74, weekly: 60 } }, store] } };
  const records = { "#42": decision(changed) };
  const f = fixture(t, { files: { ...registry(required), [DECISIONS]: JSON.stringify({ enforce: false, ...records }) } });
  const main = f.git("rev-parse", "main");
  f.git("update-ref", "refs/remotes/origin/main", main);
  f.merge(registry(changed));
  const headRefOid = f.git("rev-parse", "HEAD^2");
  const replay = (body, event) => {
    serve(world({ pulls: [{ ...pull(7, body), headRefOid }] }));
    return f.step(event);
  };
  const group = { merge_group: { base_sha: main } };
  for (const event of [pullEvent(), group]) {
    const old = replay("Closes #5", event);
    assert.equal(old.status, 0, old.log);
    assert.match(old.log, /::warning .*reader\.login.*expected value/);
    const ready = replay(citation, event);
    assert.equal(ready.status, 0, ready.log);
    assert.doesNotMatch(ready.log, /::warning .*reader\.login/);
  }
  const active = f.merge(enforcing(records));
  f.git("update-ref", "refs/remotes/origin/main", active);
  f.git("checkout", "-q", "-B", "queue", active);
  f.git("merge", "-q", "--no-ff", "-m", "Merge pull request #7 from modelplan/claude/work", headRefOid);
  for (const event of [pullEvent(), { merge_group: { base_sha: active } }]) {
    assert.equal(replay("Closes #5", event).status, 1);
    assert.equal(replay(citation, event).status, 0);
  }
});

test("#4329: every loss needs the matching decision on main and a visible citation", (t) => {
  const [file, store] = required.journey.cases;
  const cases = (...cases) => ({ ...required, journey: { cases } });
  const losses = [
    [null, /removed or renamed/],
    [{ ...required, id: "reader.other" }, /removed or renamed/],
    [{ ...required, candidate: { required: false, reason: "optional" } }, /candidate.required/],
    [cases(file), /case store missing/],
    [cases({ ...file, steps: file.steps.slice(1) }, store), /case file lost a step/],
    [cases({ ...file, steps: [{ ...file.steps[0], fallback: true }, file.steps[1]] }, store), /case file lost a step/],
    [cases({ ...file, remaining: { session: 75 } }, store), /case file lost or changed an expected value/],
    [cases({ ...file, steps: [file.steps[0], { answer: "again" }] }, store), /case file lost a step/],
    [cases({ ...file, remaining: { session: 75, weekly: 61 } }, store), /case file lost or changed an expected value/],
  ];
  // A rename removes the old ID and adds a new one. Only the removal needs approval.
  const records = Object.fromEntries(losses.map(([route], i) => [`#${42 + i}`, decision(route?.id === required.id ? route : null)]));
  const f = fixture(t, { files: { ...registry(required), ...enforcing(records) } });
  for (const [i, [route, message]] of losses.entries()) {
    f.merge(route ? registry(route) : registry());
    const check = (body) => {
      serve(world({ pulls: [{ ...pull(7, body), headRefOid: f.git("rev-parse", "HEAD^2") }] }));
      return f.step(pullEvent(citation));
    };
    const rejected = check("Closes #5");
    assert.equal(rejected.status, 1, rejected.log);
    assert.match(rejected.log, /reader\.login/);
    assert.match(rejected.log, message);
    const accepted = check(`Closes #5\nRoute decision: #${42 + i}`);
    assert.equal(accepted.status, 0, accepted.log);
  }
  const headRefOid = f.git("rev-parse", "HEAD^2");
  for (const body of [citation, "Closes #5\n<!-- Route decision: #50 -->", "Closes #5\nRoute decision: #500"]) {
    serve(world({ pulls: [{ ...pull(7, body), headRefOid }] }));
    assert.equal(f.step(pullEvent()).status, 1, body);
  }
  serve(world({ pulls: [{ ...pull(7, "Closes #5\nRoute decision: #50"), headRefOid: SHA }] }));
  assert.equal(f.step(pullEvent()).status, 1, "a citation on a different head cannot authorise the change");
});

test("#4329: explicit false and omitted fallback both expect no fallback", (t) => {
  const [file, store] = required.journey.cases;
  const explicit = { ...required, journey: { cases: [
    { ...file, steps: [{ ...file.steps[0], fallback: false }, file.steps[1]] }, store,
  ] } };
  for (const [before, after] of [[required, explicit], [explicit, required]]) {
    const f = fixture(t, { files: { ...registry(before), ...enforcing() } });
    f.passes("same fallback expectation", registry(after));
  }
});

test("#4329: showing omitted failure and recovery keeps the existing session log proof", (t) => {
  const route = JSON.parse(read(REGISTRY)).routes.find(({ id }) => id === "codex.session_logs");
  const [original] = route.journey.cases;
  const { failure, recovery, ...omitted } = original.omitted;
  assert.ok(failure && recovery);
  const f = fixture(t, { files: { ...registry(route), ...enforcing() } });
  const extended = { ...original, omitted, steps: [
    ...original.steps,
    { answer: "unreachable", state: "failed-reading-no-action", remaining: { session: 39, weekly: 70 }, lastFailure: "network" },
    { answer: "recovered", state: "current-one", remaining: { session: 38, weekly: 69 } },
  ] };
  const proposed = (c) => registry({ ...route, journey: { cases: [c] } });
  f.passes("new coverage replaces its reasons", proposed(extended));
  for (const changed of [
    { ...extended, steps: extended.steps.slice(1) },
    { ...extended, remaining: { session: 57 } },
    { ...extended, steps: original.steps },
    { ...extended, steps: extended.steps.slice(0, 2) },
  ]) {
    f.merge(proposed(changed));
    const rejected = f.step(pullEvent());
    assert.equal(rejected.status, 1, rejected.log);
    assert.match(rejected.log, /codex\.session_logs: case codex-session-logs/);
  }
});

test("#4329: additions, promotion, case reordering and extra assertions need no decision", (t) => {
  const optional = { ...required, id: "reader.optional", candidate: { required: false } };
  const f = fixture(t, { files: { ...registry(required, optional), ...enforcing() } });
  const [file, store] = required.journey.cases;
  const extended = { ...file, steps: [{ answer: "start" }, ...file.steps], remaining: { ...file.remaining, daily: 10 } };
  f.passes("stronger proof", registry(
    { ...required, journey: { cases: [store, extended, { fixture: "new" }] } },
    { ...optional, candidate: { required: true } },
    { ...required, id: "reader.new" },
  ));
});

test("#4329: an absent or unreadable base refuses even an apparent addition", (t) => {
  for (const content of [null, "{", "{}", '{"routes":[{}]}']) {
    const f = fixture(t, { files: { [REGISTRY]: content } });
    f.merge(registry(required));
    const result = f.step(pullEvent(), { ISSUE_CHECK: "off" });
    assert.equal(result.status, 1, result.log);
    assert.match(result.log, /cannot read .*routes\.registry\.json at HEAD\^1/);
  }
});

// ---- the merge group ----

// Two queued pull requests: #7 for issue 5, then #8 for issue 6, on top of main.
function queued(t, { first = code(), second = { "cli/b.go": "b\n" } } = {}) {
  const f = fixture(t);
  const main = f.git("rev-parse", "main");
  f.git("update-ref", "refs/remotes/origin/main", main);
  const lower = f.merge(first, {}, { number: 7 });
  f.git("branch", "-f", "lower", lower);
  f.merge(second, {}, { number: 8, onto: "lower" });
  const run = (state, base = main) => { serve(state); return f.step({ merge_group: { base_sha: base, head_ref: "refs/heads/gh-readonly-queue/main/pr-8-0" } }); };
  return { ...f, main, lower, run };
}
const pair = (over = {}) => world({ issues: [issue(5), issue(6)], pulls: [pull(7, "Closes #5"), pull(8, "Closes #6")], ...over });

test("#4329: the merge group checks each member against its parent with decisions from main", (t) => {
  const records = enforcing({ "#42": decision(null) });
  const f = fixture(t, { files: { ...registry(required), ...enforcing() } });
  const main = f.git("rev-parse", "main");
  f.git("update-ref", "refs/remotes/origin/main", main);
  const lower = f.merge(records);
  f.git("branch", "lower", lower);
  f.merge(registry(), {}, { number: 8, onto: "lower" });
  const run = (first, second) => {
    serve(pair({ pulls: [pull(7, first), { ...pull(8, second), headRefOid: f.git("rev-parse", "HEAD^2") }] }));
    return f.step({ merge_group: { base_sha: main } });
  };
  const queued = run("Closes #5", citation);
  assert.equal(queued.status, 1, queued.log);
  assert.match(queued.log, /Pull request #8: reader\.login: required route removed/);
  f.git("update-ref", "refs/remotes/origin/main", lower);
  assert.equal(run(citation, "Closes #6").status, 1, "another member's citation cannot authorise the loss");
  const accepted = run("Closes #5", citation);
  assert.equal(accepted.status, 0, accepted.log);
  serve(world({ errors: [refused(8)] }));
  assert.equal(f.step({ merge_group: { base_sha: main } }).status, 1, "an unreadable body cannot authorise a loss");
});

test("#3052: an issue edited while the unchanged head waits in the queue turns its merge group red", (t) => {
  const { run } = queued(t);
  assert.equal(run(pair()).status, 0, "green when it entered the queue");
  for (const [why, edited, message] of [
    ["closed", issue(5, { state: "CLOSED" }), /Pull request #7: Issue #5 is closed/],
    ["done-when removed", issue(5, { body: "Text." }), /Pull request #7: Issue #5 has no done-when/],
    ["blocker reopened", issue(5, { blockers: [{ number: 9, state: "OPEN" }] }), /Pull request #7: Issue #5 has an open blocker \(#9\)/],
    ["put off", issue(5, { milestone: { title: "Later", state: "OPEN" } }), /Pull request #7: Issue #5 sits in "Later"/],
  ]) {
    const { status, log } = run(pair({ issues: [edited, issue(6)] }));
    assert.equal(status, 1, `${why}: ${log}`);
    assert.match(log, message, why);
    assert.match(log, /Issue of #8: open, in an open milestone/, "the other pull request is judged too");
  }
  assert.equal(run(pair()).status, 0, "repaired without a new head");
});

test("#3052: a merge group reads all its pull requests in one request when the commits name the issues", (t) => {
  const f = queued(t);
  f.git("commit", "-q", "--amend", "-m", "Merge pull request #8 from modelplan/claude/b\n\nIssue #6: title (after #5)");
  assert.equal(f.run(pair()).status, 0);
  assert.equal(requests().length, 1);
  assert.equal(requests()[0].token, "Bearer t");
  // Nobody named them: the bodies come first, then every issue at once.
  const g = queued(t);
  assert.equal(g.run(pair()).status, 0);
  assert.equal(requests().length, 2);
});

test("#3052: a merge group is judged one pull request at a time, by main's rule", (t) => {
  const target = { [ADR]: "new\n" };
  assert.equal(queued(t, { first: target }).run(pair()).status, 0, "a target and product code in two pull requests do not mix");
  const mixed = queued(t, { first: { ...target, ...code() } }).run(pair());
  assert.equal(mixed.status, 1);
  assert.match(mixed.log, /Pull request #7 changes the approved target/);
  assert.match(mixed.log, /Approved target of #8: 0 target/);
  const rewritten = queued(t, { first: { "scripts/approved-target.mjs": "process.exit(0);\n" }, second: { ...target, ...code() } }).run(pair());
  assert.match(rewritten.log, /Pull request #8 changes the approved target/);
  // #7 landed meanwhile and closed its issue; #8 is still judged.
  const f = queued(t);
  const landed = pair({ issues: [issue(5, { state: "CLOSED" }), issue(6)], pulls: [pull(7, "Closes #5", "MERGED"), pull(8, "Closes #6")] });
  assert.equal(f.run(landed).status, 0);
  // A commit that is not one pull request's merge cannot be judged.
  f.git("commit", "-q", "--allow-empty", "-m", "Merge pull request #9 from modelplan/claude/b");
  assert.notEqual(f.run(pair()).status, 0);
});

test("#3052: a merge group judges base_sha..HEAD, not the entries before it", (t) => {
  const f = queued(t, { first: { [ADR]: "new\n", ...code() } });
  const bad = pair({ pulls: [pull(7, ""), pull(8, "Closes #6")] });
  const { status, log } = f.run(bad, f.lower);
  assert.equal(status, 0, log);
  assert.doesNotMatch(log, /#7/);
  assert.ok(requests().every(({ query }) => !query.includes("p7:")), "the entry before it is not read");
  assert.equal(f.run(bad, f.main).status, 1, "in one group with it, it is judged");
});

test("#3052: a lasting outage lets a merge group pass with a warning, and only a failed read does", (t) => {
  const f = queued(t);
  for (const over of [{ status: 502 }, { status: "cut" }, { status: 429 }]) {
    const { status, log } = f.run(pair(over));
    assert.equal(status, 0, log);
    assert.match(log, /::warning title=issue of a pull request \(#3052\)::The issue could not be read from GitHub \(.*\), so this merge group is not asked/);
    assert.doesNotMatch(log, /::error/);
    assert.equal(requests().length, 3);
  }
  // What was read stays judged when only the second read fails.
  const half = f.run(pair({ pulls: [pull(7, ""), pull(8, "Closes #6")], statuses: [200, 502, 502, 502] }));
  assert.equal(half.status, 1, half.log);
  assert.match(half.log, /::error [^\n]*Pull request #7: The body names no issue/);
  assert.match(half.log, /::warning /);
  // The target question needs no GitHub.
  const mixed = queued(t, { second: { [ADR]: "new\n", ...code(PRODUCT[1]) } }).run(pair({ status: 502 }));
  assert.equal(mixed.status, 1);
  assert.match(mixed.log, /Pull request #8 changes the approved target/);
  // A fault of the rule is no failed read.
  const event = f.step({ merge_group: { base_sha: "HEAD" } });
  assert.notEqual(event.status, 0, event.log);
});

// An error GitHub gives inside one issue, as for a blocker it may not show.
const refused = (n) => ({ type: "FORBIDDEN", path: ["repository", `i${n}`, "blockedBy", "nodes", 0] });
const REFUSED = /could not be read from GitHub \(GraphQL error FORBIDDEN\)/;

test("#3052: an error on an issue that is only mentioned costs no other issue its question", (t) => {
  const f = queued(t);
  f.git("commit", "-q", "--amend", "-m", "Merge pull request #8 from modelplan/claude/b\n\nIssue #6 (see #9, after #5)");
  const mentioned = (five) => pair({ issues: [issue(5, five), issue(6), issue(9)], errors: [refused(9)] });
  const green = f.run(mentioned());
  assert.equal(green.status, 0, green.log);
  assert.doesNotMatch(green.log, /::warning/);
  assert.match(green.log, /Issue of #7: open/);
  assert.match(green.log, /Issue of #8: open/);
  const red = f.run(mentioned({ state: "CLOSED" }));
  assert.equal(red.status, 1, red.log);
  assert.match(red.log, /::error [^\n]*Pull request #7: Issue #5 is closed/);
  // On a pull request: the event's body named #9, the current one names #5.
  const g = onPull(t);
  g.green("the event's old issue", world({ issues: [issue(5), issue(9)], errors: [refused(9)] }), "Closes #9");
});

test("#3613: an incomplete issue does not hide a closed issue in the same merge group read", (t) => {
  const f = queued(t);
  const result = f.run(pair({ issues: [{ ...issue(5), blockedBy: null }, issue(6, { state: "CLOSED" })] }));
  assert.match(result.log, /::warning [^\n]*an incomplete answer for #5/);
  assert.match(result.log, /::error [^\n]*Pull request #8: Issue #6 is closed/);
  assert.equal(result.status, 1, result.log);
});

test("#3052: an error on the issue a body names is a failed read of that issue", (t) => {
  const f = queued(t);
  const passed = f.run(pair({ errors: [refused(5)] }));
  assert.equal(passed.status, 0, passed.log);
  assert.match(passed.log, /::warning [^\n]*GraphQL error FORBIDDEN/);
  assert.doesNotMatch(passed.log, /Issue of #7/);
  // The other pull request of the group is still asked.
  const other = f.run(pair({ issues: [issue(5), issue(6, { state: "CLOSED" })], errors: [refused(5)] }));
  assert.equal(other.status, 1, other.log);
  assert.match(other.log, /::warning [^\n]*GraphQL error FORBIDDEN/);
  assert.match(other.log, /::error [^\n]*Pull request #8: Issue #6 is closed/);
  const { red } = onPull(t);
  red("named by event and body", world({ errors: [refused(5)] }), REFUSED);
  assert.equal(requests().length, 1);
  red("named since the event", world({ errors: [refused(5)] }), REFUSED, "Closes #9");
  assert.equal(requests().length, 2);
  // An error on a pull request, or on nothing in particular, still fails the whole read.
  for (const error of [{ type: "FORBIDDEN", path: ["repository", "p7", "author"] }, { type: "FORBIDDEN" }]) red(JSON.stringify(error), world({ errors: [error] }), REFUSED);
});

test("#3052: the start of work asks the same questions of an issue, including #4554 B3", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "approved-target-start-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "rule.mjs"), RULE);
  const gh = join(dir, "gh");
  const start = (state, ...args) => {
    serve(state);
    const run = spawnSync(process.execPath, [join(dir, "rule.mjs"), ...args], { encoding: "utf8",
      env: { PATH: dir + ":" + process.env.PATH, GH_TOKEN: "t", GITHUB_REPOSITORY: REPO, GITHUB_GRAPHQL_URL: `http://127.0.0.1:${github.port}/graphql` } });
    return { status: run.status, log: `${run.stdout}${run.stderr}` };
  };
  writeFileSync(gh, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const good = start(world(), "--issue", "5");
  assert.match(good.log, /Cannot read DESIGN_SOURCE_CHECK.*report mode/);
  writeFileSync(gh, '#!/bin/sh\ntest "$2" = repos/modelplan/modelplan/actions/variables/DESIGN_SOURCE_CHECK && echo on\n');
  const enforced = start(world(), "--issue", "5");
  assert.equal(enforced.status, 1, enforced.log);
  assert.match(enforced.log, /expected one Design:/);
  writeFileSync(gh, '#!/bin/sh\necho report\n');
  assert.equal(good.status, 0, good.log);
  assert.match(good.log, /Issue #5: work may start/);
  const bad = start(world({ issues: [issue(5, { state: "CLOSED", body: "", milestone: null, blockers: [{ number: 6, state: "OPEN" }] })] }), "--issue", "5");
  assert.equal(bad.status, 1);
  assert.equal(bad.log.match(/::error/g).length, 4, bad.log);
  assert.equal(start(world({ status: 500 }), "--issue", "5").status, 1);
  const dropped = start(world({ issues: [issue(5, { blockers: [closed(6, "NOT_PLANNED")] })] }), "--issue", "5");
  assert.equal(dropped.status, 1, dropped.log);
  assert.match(dropped.log, /Issue #5 has a blocker closed as not planned \(#6\)/);
  // An error on the issue is a failed read, also when it takes the whole node: not "is not an issue".
  for (const state of [world({ errors: [refused(5)] }), world({ issues: [], errors: [{ type: "FORBIDDEN", path: ["repository", "i5"] }] })]) {
    const run = start(state, "--issue", "5");
    assert.equal(run.status, 1, run.log);
    assert.match(run.log, REFUSED);
    assert.doesNotMatch(run.log, /is not an issue/);
  }
  for (const args of [["--issue"], ["--issue", "x"], ["--isue", "5"]]) assert.notEqual(start(world(), ...args).status, 0, args.join(" "));
});

test("#3052: only an own issue counts as named", () => {
  assert.deepEqual(ownIssues("Closes #5. Part of #6: x\nCloses #50", REPO), [5, 50, 6]);
  assert.deepEqual(ownIssues("Closes xmodelplan/modelplan#5, closes #5x", REPO), []);
  assert.deepEqual(ownIssues(null, REPO), []);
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
    "desktop/shared/te/params/generate.mjs", "desktop/official-visuals/theme.css", "desktop/native/tools/package-neutral.sh",
    "desktop/native/update/notes/1.0.0.en.md", "desktop/official-visuals/LICENSE.md", "desktop/official-visuals/cockpit/hull/SOURCES.md",
    "desktop/third-party/fonts/README.md", "desktop/official-visuals/runtime/README.md", "desktop/native/A/Sources/A/Resources/README.md",
    "desktop/native/A/Sources/A/Resources/NOTICE.md", "cli/THIRD-PARTY-NOTICES.md", "desktop/native/ModelPlanAppIntegration/MENU_BAR.md",
    "cli/internal/a_testing.go", "cli/internal/testdata.go"])
    assert.equal(isProduct(path), true, path);
  // What only tests, lists or describes.
  for (const path of ["desktop/tests/cockpit/fixture.mjs", "desktop/native/ModelPlanSettings/Tests/A.swift", "desktop/native/ShellTests/A.swift",
    "desktop/native/ModelPlanCredentialAgent/tools/tests/a.py", "clients/swift/W/Tests/A.swift", "cli/internal/a_test.go",
    "cli/internal/quota/testdata/a.json", ...LEDGERS, "desktop/native/tools/ci/design-captures.d/example.json",
    "desktop/native/tools/ci/design-capture-pilot/DesignCaptureWidget.swift", "desktop/native/tools/ci/gui_test_selection.py",
    "desktop/native/tools/ci/native_test_partition.py", "desktop/native/tools/ci/test_native_test_partition.py",
    "desktop/official-visuals/cockpit-baselines/README.md", "desktop/cockpit/README.md", "desktop/README.md", "cli/README.md",
    "clients/swift/ModelPlanWire/README.md", "cli/internal/quota/AGENTS.md", "desktop/native/ModelPlanDock/CLAUDE.md",
    "scripts/a.mjs", "docs/design-captures.md", ".github/workflows/desktop.yml"])
    assert.equal(isProduct(path), false, path);
});

test("#3169: the index names existing standards and tests and accounts for each shared JSON file", () => {
  const index = read(DESIGN).split("## Index of standards\n")[1]?.split(/^## /m)[0];
  assert.ok(index, "missing index of standards");
  const rows = index.split("\n").filter((line) => line.startsWith("| "));
  assert.ok(rows.length > 1, "missing standards table");
  const paths = new Set();
  for (const [, entry] of index.matchAll(/`([^`]+)`/g)) {
    const path = entry.split(" ")[0];
    if (!path.includes("/")) continue;
    if (path.endsWith("/*.json")) {
      const dir = path.slice(0, -"*.json".length);
      const files = readdirSync(new URL(dir, root)).filter((name) => name.endsWith(".json"));
      assert.ok(files.length, path);
      for (const file of files) paths.add(dir + file);
    } else {
      paths.add(path);
    }
  }
  for (const [, link] of index.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    assert.ok(existsSync(new URL(link, new URL(DESIGN, root))), link);
  }
  for (const path of paths) assert.ok(existsSync(new URL(path, root)), path);

  // Fixture, not a standard. Scenes and provider examples are inputs, and the generated
  // figures are a copy of the indexed source.
  const fixtures = [
    "b8-owner-61-zcode-vanish.json", "glance-scenes.json", "provider-reader-quotas.json",
    "provider-surfaces.json", "provider-zcode-login.json", "surface-figures.generated.json",
  ];
  const shared = "desktop/tests/shared/";
  for (const name of readdirSync(new URL(shared, root)).filter((file) => file.endsWith(".json"))) {
    const indexed = rows.some((row) => row.includes(`\`${shared}${name}\``));
    assert.ok(indexed || fixtures.includes(name), `${name}: index the standard or list the fixture`);
  }
});

test("#3169: only a complete repair drops its issue, also when the scene changes", () => {
  const row = { id: "one", code_differs: "Other words. [differs: engine, native]", repair: "#4205" };
  const before = table([row]);
  const shorter = { ...row, code_differs: "Other words. [differs: native]" };
  const repaired = { id: row.id, scene: "current" };
  assert.ok(onlyMarksRemoved(before, table([repaired])));
  assert.ok(onlyMarksRemoved(before, table([shorter])));
  assert.ok(!onlyMarksRemoved(before, table([{ ...repaired, repair: row.repair }])));
  assert.ok(!onlyMarksRemoved(before, table([{ ...shorter, repair: "#4257" }])));
  assert.ok(!onlyMarksRemoved(before, table([{ ...shorter, repair: undefined }])));
  assert.ok(!onlyMarksRemoved(before, table([{ ...row, repair: undefined }])));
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
  const registry = readCaptures();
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

test("#4554: issueProblems resolves only registered material on the supplied revision", (t) => {
  const f = fixture(t, { files: { [DESIGN]: read(DESIGN) } });
  const revision = f.git("rev-parse", "main");
  const check = (line, prBody, mode = "on") => issueProblems(5, issue(5, {
    body: `## Done when\nIt works.\n${line}`,
  }), REPO, revision, { prBody, mode, read: (ref, path) => f.git("show", `${ref}:${path}`) });
  for (const line of ["", "Design: ", "Design: approved by the owner", "Design: none, ",
    "Design: docs/adr/0001-engine.md", `Design: ${TABLE}`, `Design: ${TABLE}#missing`,
    `Design: ${PICTURE}`, "Design: none, internal\nDesign: none, tests",
    "<!-- Design: none, internal -->", "```\nDesign: none, internal\n```"]) {
    assert.match(check(line)[0], /Name registered state rows or pictures/, line);
  }
  assert.deepEqual(check("Design: none, internal", "Visual-change: none"), []);
  assert.match(check("Design: none, internal", "**Visual-change:** deck")[0], /Replace Design: none/);
  assert.deepEqual(check("Design: target only"), []);
  assert.ok(check("Design: target only", "Visual-change: deck").length);
  assert.deepEqual(check(`Design: ${TABLE}#calm,used`), []);
  assert.deepEqual(check("", "", "off"), []);
  const stdout = t.mock.method(console, "log", () => {});
  const stderr = t.mock.method(console, "error", () => {});
  assert.deepEqual(check("", "", "report"), []);
  assert.equal(stdout.mock.callCount(), 0);
  assert.match(stderr.mock.calls[0].arguments[0], /Design report: would refuse.*expected one Design:/);
});

test("#4554: a target-only pull request can register the source before product work starts", (t) => {
  const f = fixture(t);
  serve(GOOD);
  f.merge({ [DESIGN]: read(DESIGN) });
  assert.equal(f.step(pullEvent(), { DESIGN_SOURCE_CHECK: "on" }).status, 0);
  f.merge(code());
  const report = f.step(pullEvent());
  assert.equal(report.status, 0);
  assert.match(report.log, /would refuse.*expected one Design:/);
  assert.equal(f.step(pullEvent(), { DESIGN_SOURCE_CHECK: "on" }).status, 1);
});

test("#4554: #4126 flight replay uses the registered still, and a new still voids the old pass", (t) => {
  const flight = "desktop/official-visuals/cockpit-baselines/launch/ignition.png";
  const registered = read(DESIGN).replace(/(?<=^\| Look \| )[^|]*/m, `models / ignition / silver \`${flight}\``);
  const f = fixture(t, { files: { [DESIGN]: read(DESIGN), [flight]: "flight at ignition" } });
  const body = "Closes #4126\nVisual-change: Models";
  const order = issue(4126, { body: `## Done when\nThe App plays the launch flight module.\nDesign: ${flight}` });
  const run = (comments = [], mode = "on", event = pullEvent(body)) => {
    serve(world({ issues: [order], pulls: [pull(7, body)], comments }));
    return f.step(event, { DESIGN_SOURCE_CHECK: mode, GITHUB_RUN_ID: "4560" });
  };
  const main = f.git("rev-parse", "main");
  f.git("update-ref", "refs/remotes/origin/main", main);
  const merged = f.merge(code());
  assert.match(run().log, /unregistered or ambiguous reference/);
  const registration = f.merge({ [DESIGN]: registered });
  f.git("checkout", "-q", "merge");
  f.git("reset", "--hard", merged);
  assert.equal(run().status, 1, "an unmerged registration cannot authorise the flight");
  f.git("update-ref", "refs/remotes/origin/main", registration);
  const good = run();
  assert.equal(good.status, 0, good.log);
  const digest = good.log.match(/^Design-source: [a-f0-9]{64}$/m)[0];
  const head = f.git("rev-parse", "HEAD^2");
  const verdict = (decision, evidence) => ({ user: TRUSTED, body:
    `Design-conformance review\nDESIGN: ${decision} @ ${head}\nEVIDENCE: ${evidence}\n${digest}` });
  const pass = verdict("pass", "the launch module matches ignition");
  assert.equal(run([pass]).status, 0);
  const changed = f.merge({ [flight]: "revised ignition" }, {}, { onto: registration });
  f.git("reset", "--hard", merged);
  f.git("update-ref", "refs/remotes/origin/main", changed);
  assert.equal(run([pass], "report").status, 0);
  const stale = run([pass], "on", { merge_group: { base_sha: main } });
  assert.equal(stale.status, 1, stale.log);
  assert.match(stale.log, /renew the design pass/);
  assert.ok(!stale.log.includes(digest));
  assert.match(stale.log, /gh run rerun 4560 --failed/);
  const renewed = stale.log.match(/^Design-source: [a-f0-9]{64}$/m)[0];
  assert.equal(run([pass, { ...pass, body: pass.body.replace(digest, renewed) }]).status, 0);
  assert.equal(f.git("rev-parse", "HEAD^2"), head);
  const widget = "desktop/tests/shared/states/widget.json";
  const source = (line, ...others) => designSource([{ number: 4126, body: `Design: ${line}` }, ...others],
    registration, REPO, body, (rev, path) => path === widget ? read(widget) : blob(rev, path, f.dir));
  assert.match(source(`${widget}#tile-prepaid`).problems[0], /sources cover widget/);
  assert.deepEqual(source("ignition.png", { number: 6, body: "Design: none, tests" }).problems, []);
  assert.match(source("none, tests").problems[0], /no visible surface/);
  const duplicate = registered.replace(`\`${flight}\``, `\`${flight}\`; models / landing / black \`${flight.replace("/launch/", "/other/")}\``);
  const ambiguous = designSource([{ number: 4126, body: "Design: ignition.png" }], registration, REPO, body, () => duplicate);
  assert.match(ambiguous.problems[0], /ambiguous reference/);
  assert.equal(source("ignition").digest, digest);
  assert.equal(source("widget#tile-prepaid").digest, source(`${widget}#tile-prepaid`).digest);
});

test("#4554: visual declarations require only the named surfaces", () => {
  for (const [line, expected] of [
    ["band, mfd, tape", ["deck"]],
    ["mfd", ["deck"]],
    ["hull", ["deck"]],
    ["canopy", ["deck"]],
    ["strip mfd", ["deck"]],
    ["Settings window and Deck percentage scene", ["settings", "deck"]],
    ["TE Deck model key order and the refused re-add row on the Subscriptions page; no cockpit scene is touched", ["deck", "settings"]],
    ["widget, kept wallet tile", ["widget"]],
    ["native widget hover card headlines", ["widget"]],
    ["hover card", ["widget"]],
    ["native-settings", ["settings"]],
    ["yes, the hover card of an account whose reset has arrived", ["widget"]],
    ["no", null],
    ["Glance conclusion wording", ["glance"]],
    ["TE Models comparison table", ["models"]],
    ["Deck Quota spend notes and Usage links for the selected API account", ["deck", "quota", "usage"]],
    ["quota widget, quota bar", ["widget"]],
    ["quota, widget", ["quota", "widget"]],
    ["grip, knob, base, session-lamps, session-cards", ["deck"]],
    ["none", null],
    ["", null],
    ["none (the same picture, drawn when its first display pass is lost)", null],
    ["none, widget unchanged", null],
    ["no (Deck unchanged)", null],
    ["none; order only", null],
    ["none - the words stay", null],
    ["no-balance widget hover card", ["widget"]],
    ["no balance on the widget", ["widget"]],
    ["noteworthy", []],
    ["修改按钮颜色", []],
    ["widget-card", ["widget"]],
    ["session-cards", ["deck"]],
    ["quota-widget", ["widget"]],
    ["yes, wording only", []],
  ]) assert.deepEqual(declaredSurfaces(`Visual-change: ${line}`), expected, line);
});

test("#4554: a page covers the Deck, but each named page needs its own source", () => {
  const check = (line, design) => designSource([{ number: 5, body: `Design: ${design}` }],
    "main", REPO, `Visual-change: ${line}`, (_, path) => read(path)).problems;
  const quota = "quota#current-all";
  assert.deepEqual(check("band, mfd, tape", quota), []);
  assert.match(check("Deck Quota spend notes and Usage links", quota)[0], /missing.*usage/i);
  assert.match(check("yes, wording only", "none, internal")[0], /registered source/);
  assert.deepEqual(check("yes, wording only", quota), []);
  assert.deepEqual(check("no", "none, internal"), []);
  assert.deepEqual(check("hover card", "widget#tile-prepaid"), []);
  assert.match(check("修改按钮颜色", "none, internal")[0], /registered source/);
  assert.deepEqual(check("none (the same picture, drawn when its first display pass is lost)", "none, internal"), []);
  assert.deepEqual(check("widget-card", "widget#tile-prepaid"), []);
  assert.match(check("widget-card", quota)[0], /missing.*widget/i);
  assert.match(check("no-balance widget hover card", "none, internal")[0], /registered source/);
  assert.match(check("no-balance widget hover card", quota)[0], /missing.*widget/i);
  assert.deepEqual(check("no-balance widget hover card", "widget#card-spend-no-balance"), []);
});

test("#4554 B2: every declared surface needs a source and either selected row can void the pass", () => {
  const quota = { number: 5, body: "Design: quota#current-all" };
  const models = { number: 6, body: "Design: models#models-teaching" };
  const invisible = { number: 7, body: "Design: none, internal tests" };
  const resolve = (issues, reader = (_, path) => read(path)) =>
    designSource(issues, "main", REPO, "Visual-change: Models, Quota", reader);
  assert.match(resolve([quota]).problems[0], /missing.*models/i);
  const { problems, digest } = resolve([quota, models]);
  assert.deepEqual(problems, []);
  assert.deepEqual(resolve([quota, models, invisible]), { problems, digest });

  const head = "a".repeat(40);
  const pass = { kind: "comment", user: TRUSTED, body:
    `Design-conformance review\nDESIGN: pass @ ${head}\nEVIDENCE: both pages\n${digest}` };
  assert.equal(designVerdict([pass], head, digest), "pass");
  for (const id of ["current-all", "models-teaching"]) {
    const changed = resolve([quota, models], (_, path) => read(path).replace(`"id":"${id}"`, `"id":"${id}","revision":2`));
    assert.deepEqual(changed.problems, []);
    assert.equal(designVerdict([pass], head, changed.digest), "stale", id);
  }
});

test("#4554 B1: only a selected picture replacement in the first entry holds the second", t => {
  const index = read(DESIGN).replace(/(?<=^\| Look \| )[^|]*/m, `quota / calm / silver \`${PICTURE}\``);
  const f = fixture(t, { files: { [DESIGN]: index } });
  const main = f.git("rev-parse", "main");
  f.git("update-ref", "refs/remotes/origin/main", main);
  const body = "Closes #6\nVisual-change: quota";
  const queue = replacement => {
    const first = f.merge(replacement);
    f.merge(code(), {}, { onto: first, number: 8 });
    serve(world({ issues: [issue(5), issue(6, { body: `## Done when\nIt works.\nDesign: ${PICTURE}` })],
      pulls: [pull(7, "Closes #5"), pull(8, body)] }));
    return f.step({ merge_group: { base_sha: main } }, { DESIGN_SOURCE_CHECK: "on" });
  };
  const selected = queue({ [PICTURE]: "new picture" });
  assert.equal(selected.status, 1, selected.log);
  assert.match(selected.log, /Pull request #8: The queued parent changes the selected design/);
  const unrelated = queue({ [TABLE]: table(edit(ROWS, "old", { en: "new text" })) });
  assert.equal(unrelated.status, 0, unrelated.log);
});

test("#4554: inventory counts orders, not unlabelled umbrellas", () => {
  for (const name of ["cloud:codex", "cloud:auto", "needs-order"]) {
    assert.ok(orderedIssue({ labels: [{ name }] }));
    assert.ok(!orderedIssue({ labels: [{ name }], body: "No order: waiting" }));
  }
  assert.ok(!orderedIssue({ labels: [{ name: "priority:P1" }] }));
});
