// SPDX-License-Identifier: MIT
// #2720: one hosted Mac compiles several exact PR heads, with a proof per head.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { memberProblem, planBatch, windowClasses } from "../mac-compile/batch.mjs";
import { overflowPlan, titleHead, watchStep } from "../mac-compile/overflow.mjs";
import { compileResult, effectiveCompileStatuses } from "../mac-compile/result.mjs";
import { sweepPlan } from "../mac-compile/sweep.mjs";
import { compileRunHead, compileRunHeads, compileRunIdentityProblem, compileRunPr, compileRunProblem, GATES_APP_BOT, isCompileBatch, parseCompileBatch } from "../pr-review/sol.mjs";

const REPO = "modelplan/modelplan";
const OWNER = { login: "guanbear", id: 11829005 };
const [A, B, C, D] = ["a", "b", "c", "d"].map((c) => c.repeat(40));
const TEXT = `7@${A} 8@${B} 9@${C}`;
const batchRun = (over = {}) => ({ id: 50, repository: { full_name: REPO }, path: ".github/workflows/mac-compile.yml", head_branch: "main",
  event: "workflow_dispatch", actor: OWNER, status: "completed", conclusion: "success", run_attempt: 1,
  display_title: `mac-compile batch ${TEXT}`, ...over });
const singleRun = (pr, sha, over = {}) => batchRun({ id: 40, display_title: `mac-compile PR #${pr} @ ${sha}`, ...over });
const status = (id, state = "success") => ({ context: "mac-compile", state, creator: GATES_APP_BOT, created_at: "2026-12-22T10:00:00Z",
  target_url: `https://github.com/${REPO}/actions/runs/${id}` });
const pull = (number, sha, over = {}) => ({ number, state: "open", draft: false, user: OWNER, updated_at: "2026-12-01T00:00:00Z",
  head: { sha, repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } }, ...over });
const workflow = fs.readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");

// A fake of the reads the planner and the evidence readers make.
function github({ runs = [], attempts = {}, statuses = {}, pulls = [pull(7, A), pull(8, B), pull(9, C)] } = {}) {
  const missing = (what) => { throw new Error(`GET ${what}: HTTP 404 `); };
  return {
    async get(what) {
      const attempt = /^\/actions\/runs\/(\d+\/attempts\/\d+)$/.exec(what)?.[1];
      if (attempt) return attempts[attempt] ?? missing(what);
      const id = /^\/actions\/runs\/(\d+)$/.exec(what)?.[1];
      if (id) return runs.find((run) => run.id === Number(id)) ?? missing(what);
      const number = /^\/pulls\/(\d+)$/.exec(what)?.[1];
      return pulls.find((entry) => entry.number === Number(number)) ?? missing(what);
    },
    async all(what) { return statuses[/^\/commits\/([0-9a-f]{40})\/statuses$/.exec(what)[1]] ?? []; },
    async pages(what) {
      const wanted = /\?status=(\w+)$/.exec(what)[1];
      return { items: runs.filter((run) => run.status === wanted), complete: true };
    },
  };
}

const NOT_A_BATCH = {
  "one member": `7@${A}`, "six members": [1, 2, 3, 4, 5, 6].map((n) => `${n}@${String(n).repeat(40)}`).join(" "),
  "a PR twice": `7@${A} 7@${B}`, "a head twice": `7@${A} 8@${A}`, "a short sha": `7@${A} 8@${B.slice(1)}`, "an upper-case sha": `7@${A} 8@${B.toUpperCase()}`,
  "two spaces": `7@${A}  8@${B}`, "a trailing space": `7@${A} 8@${B} `, "a comma": `7@${A},8@${B}`, "a newline": `7@${A}\n8@${B}`,
  "a leading zero": `07@${A} 8@${B}`, "PR 0": `0@${A} 8@${B}`, "a hash sign": `#7@${A} #8@${B}`, "extra text": `7@${A} 8@${B} x`, "a cut title": TEXT.slice(0, -1), "nothing": "",
};

test("exact membership: only two to five different PRs and heads in the one written form are a batch", () => {
  assert.deepEqual(parseCompileBatch(TEXT), [{ pr: 7, sha: A }, { pr: 8, sha: B }, { pr: 9, sha: C }]);
  const five = [1, 2, 3, 4, 5].map((n) => `${n}@${String(n).repeat(40)}`).join(" ");
  assert.equal(parseCompileBatch(five).length, 5);
  for (const [what, text] of Object.entries(NOT_A_BATCH)) {
    assert.equal(parseCompileBatch(text), null, what);
    assert.deepEqual(compileRunHeads(batchRun({ display_title: `mac-compile batch ${text}` })), [], what);
  }
});

test("exact membership: a successful batch proves each member's PR and head, and nothing else", () => {
  for (const [pr, sha] of [[7, A], [8, B], [9, C], ["9", C]]) assert.equal(compileRunProblem(batchRun(), REPO, sha, pr), null, `#${pr}`);
  for (const [pr, sha, what] of [[7, B, "another member's head"], [10, A, "another PR"], [7, D, "a head outside the batch"], [undefined, A, "no PR"]])
    assert.equal(compileRunProblem(batchRun(), REPO, sha, pr), "the mac-compile run was for another head", what);
  assert.equal(compileRunHead(batchRun()), null, "a batch is not one head");
  assert.equal(compileRunPr(batchRun()), null);
  assert.equal(isCompileBatch(batchRun()), true);
  assert.equal(isCompileBatch(singleRun(7, A)), false);
});

test("inputs from somebody else: a batch title counts only on the owner's dispatch of main's workflow", () => {
  for (const over of [{ actor: { login: "stranger", id: 1 } }, { actor: { login: "guanbear", id: 1 } }, { actor: undefined }, { event: "workflow_run" },
    { event: "pull_request" }, { head_branch: "topic" }, { path: ".github/workflows/ci.yml" }, { repository: { full_name: "fork/modelplan" } }])
    assert.ok(compileRunProblem(batchRun(over), REPO, A, 7), JSON.stringify(over));
});

test("mixed failures and cancellation: a batch that did not succeed as a whole proves no member", () => {
  for (const conclusion of ["failure", "cancelled", "timed_out", "skipped", null])
    assert.ok(compileRunProblem(batchRun({ conclusion }), REPO, A, 7), String(conclusion));
  assert.ok(compileRunProblem(batchRun({ status: "in_progress", conclusion: null }), REPO, A, 7));
});

test("mixed failures: an unsuccessful batch leaves every head without a result, and the sweep starts single runs", async () => {
  for (const conclusion of ["failure", "cancelled"]) for (const state of ["failure", "success"]) {
    // Even a status that names the batch, whoever let it be posted, is neither a pass nor a failure of the head.
    const run = batchRun({ conclusion, run_attempt: 1 });
    const gh = github({ runs: [run], statuses: { [A]: [status(50, state)] } });
    gh.all = async (what) => what.endsWith("/jobs") ? [{ id: 1, name: "compile-hosted", status: "completed", conclusion: "failure", runner_id: 1 }] : what.endsWith("/annotations") ? [] : [status(50, state)];
    assert.equal(await compileResult(gh, REPO, A, 7), null, `${conclusion}/${state}`);
    const statuses = await effectiveCompileStatuses(gh, REPO, A, 7, [status(50, state)]);
    assert.equal(sweepPlan({ pr: pull(7, A), files: [{ filename: "desktop/native/A/B.swift" }], statuses, runs: [run] }).action, "compile");
  }
});

test("rerun: every member reads the same attempt; an older successful attempt still proves, a failed one never does", async () => {
  const later = batchRun({ run_attempt: 2, conclusion: "failure" });
  const statuses = { [A]: [status(50)], [B]: [status(50)] };
  const passed = github({ runs: [later], attempts: { "50/attempts/1": batchRun() }, statuses });
  for (const [pr, sha] of [[7, A], [8, B]]) assert.deepEqual(await compileResult(passed, REPO, sha, pr), status(50));
  // Attempt 1 posted some statuses and then failed: they do not count until an attempt succeeds.
  const failed = github({ runs: [later], attempts: { "50/attempts/1": batchRun({ conclusion: "failure" }) }, statuses });
  for (const [pr, sha] of [[7, A], [8, B]]) assert.equal(await compileResult(failed, REPO, sha, pr), null);
  const running = github({ runs: [batchRun({ run_attempt: 2, status: "in_progress", conclusion: null })], statuses });
  assert.equal((await compileResult(running, REPO, A, 7)).state, "pending");
});

test("duplicate suppression: sweep and gate see an active batch for its members only", async () => {
  const active = batchRun({ status: "queued", conclusion: null });
  const files = [{ filename: "desktop/native/A/B.swift" }];
  const sweep = (pr, run) => sweepPlan({ pr, files, statuses: [], runs: [run] }).action;
  assert.equal(sweep(pull(8, B), active), "none");
  assert.equal(sweep(pull(8, D), active), "compile", "the head moved out of the batch");
  assert.equal(sweep(pull(10, B), active), "compile", "another PR");
  assert.equal(sweep(pull(8, B), { ...active, actor: { login: "stranger", id: 1 } }), "compile", "a stranger's title holds no head back");
  const gh = github({ runs: [singleRun(8, B)], statuses: { [B]: [status(40)] } });
  assert.equal((await compileResult(gh, REPO, B, 8, { activeRuns: () => [active] })).state, "pending");
});

test("duplicate suppression: the overflow never cancels a waiting batch and still moves a head after an unsuccessful one", () => {
  const plan = (run, jobs = []) => overflowPlan({ pr: pull(7, A), sha: A, statuses: [], others: [{ run, jobs }] }).dispatch;
  assert.equal(plan(singleRun(7, A, { status: "queued", conclusion: null })), true, "a waiting single request is redundant");
  assert.equal(plan(batchRun({ status: "queued", conclusion: null })), false);
  assert.equal(plan(batchRun({ status: "in_progress", conclusion: null }), [{ name: "plan", status: "in_progress" }]), false);
  assert.equal(plan(batchRun({ conclusion: "failure" }), [{ name: "compile-hosted", status: "completed", conclusion: "failure" }]), true, "the single run may use the hosted pool");
  assert.equal(titleHead(batchRun().display_title), null);
  assert.equal(watchStep({ run: batchRun({ status: "in_progress" }), jobs: [] }).action, "stop", "a batch is hosted already");
});

const own = batchRun({ status: "in_progress", conclusion: null });
const planned = (fake, over = {}) => planBatch(github({ runs: [own, ...(fake.runs ?? [])], ...("pulls" in fake ? { pulls: fake.pulls } : {}), statuses: fake.statuses, attempts: fake.attempts }),
  { repo: REPO, text: TEXT, runId: 50, planFor: (sha) => `plan ${sha[0]}`, ...over });

test("plan: each member gets its own plan, in the order given", async () => {
  assert.deepEqual(await planned({}), [{ pr: 7, sha: A, plan: "plan a" }, { pr: 8, sha: B, plan: "plan b" }, { pr: 9, sha: C, plan: "plan c" }]);
});

test("plan: a head that moved, or a PR that is not the owner's open PR into main, refuses the batch", async () => {
  const others = [pull(7, A), pull(9, C)];
  await assert.rejects(planned({ pulls: [...others, pull(8, D)] }), /PR #8: moved: its current head is d{40}/);
  for (const [over, why] of [[{ state: "closed" }, /not open/], [{ base: { ref: "release" } }, /not target main/], [{ user: { login: "x", id: 1 } }, /owner account/],
    [{ head: { sha: B, repo: { full_name: "fork/modelplan" } } }, /this repository/], [{ head: { sha: B, repo: null } }, /this repository/]]) {
    assert.match(memberProblem(pull(8, B, over), REPO, B), why);
    await assert.rejects(planned({ pulls: [...others, pull(8, B, over)] }), why);
  }
  await assert.rejects(planned({ pulls: [pull(7, D), pull(8, D), pull(9, C)] }), /PR #7[^]*PR #8/, "every problem is named at once");
});

test("plan: the input, this run's title and its actor must agree before a Mac is used", async () => {
  await assert.rejects(planned({}, { text: `7@${A}` }), /two to five/);
  const withOwn = (over) => planBatch(github({ runs: [{ ...own, ...over }] }), { repo: REPO, text: TEXT, runId: 50, planFor: () => "" });
  await assert.rejects(withOwn({ display_title: own.display_title.slice(0, -5) }), /another head/, "a cut title could prove nothing");
  await assert.rejects(withOwn({ display_title: `mac-compile batch 7@${A} 8@${B}` }), /PR #9/);
  await assert.rejects(withOwn({ actor: { login: "stranger", id: 1 } }), /another head/);
});

test("plan, duplicate suppression: a proven head is left out, a head that an older run compiles refuses the batch", async () => {
  const proven = { runs: [singleRun(8, B)], statuses: { [B]: [status(40)] } };
  assert.deepEqual((await planned(proven)).map(({ pr }) => pr), [7, 9]);
  const failed = { runs: [singleRun(8, B, { conclusion: "failure" })], statuses: { [B]: [status(40, "failure")] } };
  assert.deepEqual((await planned(failed)).map(({ pr }) => pr), [7, 8, 9], "a failure is tried again");
  const all = { runs: [batchRun({ id: 41 })], statuses: { [A]: [status(41)], [B]: [status(41)], [C]: [status(41)] } };
  assert.deepEqual(await planned(all), [], "a second dispatch of a proven batch compiles nothing");
  await assert.rejects(planned({ runs: [singleRun(8, B, { status: "queued", conclusion: null })] }), /PR #8: run 40 already compiles this head/);
  assert.equal((await planned({ runs: [singleRun(8, B, { id: 60, status: "queued", conclusion: null })] })).length, 3, "a newer run waits its turn, not the batch");
});

test("plan: window-server test classes that a head would run are named", () => {
  const files = { "p/Tests/W.swift": "final class WTests: XCTestCase { NSWindow() }", "p/Tests/X.swift": "final class XTests: XCTestCase {}", "q/Tests/Q.swift": "final class QTests: XCTestCase { NSWindow() }" };
  const names = (row) => windowClasses(row, Object.keys(files), (file) => files[file], ["\\bNSWindow\\s*\\("]);
  assert.deepEqual(names("p\ts\tfilter\tWTests|XTests\tN\t-"), ["WTests"]);
  assert.deepEqual(names("p\ts\tfilter\tXTests\tN\t-"), []);
  assert.deepEqual(names("p\ts\tskip\t-\tN\t-"), ["WTests"]);
  assert.deepEqual(names("p\ts\tbuild-tests\t-\tN\t-"), []);
});

// ---- the workflow ------------------------------------------------------------------------------------------------------
const jobText = (name) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(workflow)[1];
const scripts = (text) => [...text.matchAll(/^        run: \|\n((?:          .*\n|\n)+)/gm)].map((m) => m[1].replace(/^          /gm, ""));

test("workflow: the batch title comes from the batch input, batches run one at a time, and the owner gate is the single run's", () => {
  assert.match(workflow, /inputs\.batch && format\('mac-compile batch \{0\}', inputs\.batch\) \|\| inputs\.pr && inputs\.sha/);
  assert.match(/^  group: .*$/m.exec(workflow)[0], /\|\| inputs\.batch && 'batch' \|\| \(inputs\.pr && inputs\.sha/);
  assert.match(jobText("plan"), /\(github\.event_name == 'workflow_dispatch' && github\.actor_id == '11829005'\)/);
  const hosted = jobText("compile-hosted");
  assert.match(hosted, /\n    permissions:\n      contents: read\n    steps:/, "no wider than the single run");
  assert.doesNotMatch(hosted, /github\.token|GH_TOKEN/);
  const steps = hosted.split(/^      - /m).slice(1);
  assert.deepEqual(steps.map((s) => /if: needs\.plan\.outputs\.batch (==|!=) ''/.exec(s)?.[1]), [undefined, "==", "==", "!=", "!="]);
});

test("workflow: a batch takes no other target and never the owner pool", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batch-plan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const go = (env) => {
    const out = path.join(dir, "out"); fs.writeFileSync(out, "");
    const r = spawnSync("bash", ["-c", scripts(jobText("plan"))[0]], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, REPO, EVENT: "workflow_dispatch",
      PR: "", SHA_INPUT: "", SEED: "false", OVERFLOW: "false", POOL: "auto", BATCH: TEXT, ...env } });
    return r.status === 0 ? fs.readFileSync(out, "utf8") : null;
  };
  assert.equal(go({}), "pool=hosted\n");
  assert.equal(go({ POOL: "hosted" }), "pool=hosted\n");
  for (const env of [{ POOL: "owner" }, { PR: "7" }, { SHA_INPUT: A }, { SEED: "true" }, { OVERFLOW: "true" }]) assert.equal(go(env), null, JSON.stringify(env));
});

const REPORT_BATCH = JSON.stringify([{ pr: 7, sha: A, plan: "row" }, { pr: 8, sha: B, plan: "" }, { pr: 9, sha: C, plan: "row" }]);
test("workflow report: every head gets its own status after a full pass, and none gets any after anything else", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batch-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/bash\n[ "\${2##*/}" != "$REFUSE" ] || exit 1\nprintf '%s\\n' "$*" >> "$POSTS"\n`, { mode: 0o755 });
  const sh = scripts(jobText("report")).at(-1);
  assert.doesNotMatch(sh, /\$\{\{/);
  const report = (env) => {
    const posts = path.join(dir, "posts"); fs.writeFileSync(posts, "");
    const r = spawnSync("bash", ["-c", sh], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, POSTS: posts, REFUSE: "", REPO, BATCH: REPORT_BATCH, RUN: "true", RESULT: "success", URL: "run-url", ...env } });
    return { status: r.status, posts: fs.readFileSync(posts, "utf8").trim().split("\n").filter(Boolean) };
  };
  const passed = report({});
  assert.equal(passed.status, 0);
  assert.deepEqual(passed.posts.map((line) => /statuses\/([0-9a-f]{40}) -f state=(\w+) -f context=mac-compile -f description=(.*) -f target_url=run-url$/.exec(line).slice(1)), [
    [A, "success", "COMPILE ok @ aaaaaaaa (hosted batch)"], [B, "success", "no Swift change under desktop/native"], [C, "success", "COMPILE ok @ cccccccc (hosted batch)"]]);
  for (const RESULT of ["failure", "cancelled", "skipped", ""]) assert.deepEqual(report({ RESULT }), { status: 0, posts: [] }, RESULT || "none");
  assert.equal(report({ RUN: "false", RESULT: "skipped" }).posts.length, 3, "nothing to compile in any head");
  assert.notEqual(report({ REFUSE: B }).status, 0, "a status that could not be posted fails the run, and with it every proof");
});

test("workflow report: the guard over an earlier success reads titles exactly as compileRunProblem does", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batch-guard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/bash\ncase "$*" in\n  *"/statuses?"*) echo "https://github.com/$REPO/actions/runs/50";;\n  *"/actions/runs/50") cat "$RUN_JSON";;\n  *) echo posted > "$POSTED";;\nesac\n`, { mode: 0o755 });
  const sh = scripts(jobText("report"))[0];
  const file = path.join(dir, "run.json"), posted = path.join(dir, "posted");
  const runs = [batchRun(), singleRun(7, A), singleRun(8, A), batchRun({ event: "workflow_run", display_title: `mac-compile ${A}` }), batchRun({ conclusion: "failure" }),
    batchRun({ actor: { login: "stranger", id: 1 } }), batchRun({ event: "workflow_run" }), batchRun({ display_title: `mac-compile batch 8@${A} 7@${B}` }),
    batchRun({ display_title: `mac-compile batch 17@${A} 8@${B}` }), ...Object.values(NOT_A_BATCH).map((text) => batchRun({ display_title: `mac-compile batch ${text}` }))];
  let accepted = 0;
  for (const run of runs) {
    fs.writeFileSync(file, JSON.stringify(run)); fs.rmSync(posted, { force: true });
    const r = spawnSync("bash", ["-c", sh], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, REPO, SHA: A, PR: "7", POOL: "hosted", RESULT: "failure", URL: "u", RUN_JSON: file, POSTED: posted } });
    assert.equal(r.status, 0, r.stderr);
    const proven = compileRunProblem(run, REPO, A, 7) === null;
    assert.equal(!fs.existsSync(posted), proven, run.display_title);
    accepted += proven;
  }
  assert.equal(accepted, 3, "the batch, the dispatch and the trigger run");
});

// ---- batch.sh with real accounts ---------------------------------------------------------------------------------------
// Needs root through sudo to make accounts, as a hosted runner has. CI must run these; a developer machine may not.
const canIsolate = process.platform === "linux" && spawnSync("sudo", ["-n", "true"]).status === 0;
if (process.env.CI && process.platform === "linux") test("CI can make the accounts of the isolation tests", () => assert.ok(canIsolate));
const isolation = { skip: canIsolate ? false : "needs Linux and sudo without a password" };

// heads: { name: shell text that the fake swift runs as that head's build }. Served by git itself, as GitHub serves the real ones.
async function machine(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batch-sh-"));
  fs.chmodSync(dir, 0o755);
  for (const name of ["bin", "repo", "runner"]) fs.mkdirSync(path.join(dir, name));
  fs.writeFileSync(path.join(dir, "bin", "swift"), `#!/bin/bash
[ "$1" != --version ] || { echo "Swift 6.0"; exit 0; }
[ "$1" != package ] || { while [ $# -gt 0 ]; do [ "$1" != --cache-path ] || { mkdir -p "$2/repositories" "$2/manifests"; echo pinned > "$2/repositories/dep"; }; shift; done; exit 0; }
while [ $# -gt 0 ]; do case $1 in --scratch-path) export SCRATCH=$2;; esac; shift; done
mkdir -p "$SCRATCH"; . ./build.sh
`, { mode: 0o755 });
  const git = (...args) => { const r = spawnSync("git", ["-C", path.join(dir, "repo"), "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git("init", "-q", "-b", "main");
  git("config", "uploadpack.allowAnySHA1InWant", "true");
  const port = await new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
  const daemon = spawn("git", ["daemon", "--export-all", "--reuseaddr", "--listen=127.0.0.1", `--port=${port}`, `--base-path=${dir}`, dir], { stdio: "ignore", detached: true });
  t.after(() => { try { process.kill(-daemon.pid); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 100 && spawnSync("git", ["ls-remote", `git://127.0.0.1:${port}/repo`]).status !== 0; i++) await new Promise((ok) => setTimeout(ok, 50));
  const head = (name, build) => {
    fs.writeFileSync(path.join(dir, "repo", "build.sh"), build);
    git("add", "."); git("commit", "-q", "--allow-empty", "-m", name);
    return git("rev-parse", "HEAD");
  };
  const member = (pr, build) => ({ pr, sha: head(`head ${pr}`, build), plan: "pkg\tpkg\tbuild-tests\t-\tNone\t-" });
  const start = (batch, env = {}) => {
    const summary = path.join(dir, "runner", "summary"); fs.writeFileSync(summary, "");
    const child = spawn("bash", [new URL("../mac-compile/batch.sh", import.meta.url).pathname], { env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: process.env.HOME ?? "/", SECRET: "runner-only",
      GITHUB_STEP_SUMMARY: summary, BATCH: JSON.stringify(batch), BATCH_REMOTE: `git://127.0.0.1:${port}/repo`, BATCH_PATH: `${dir}/bin:/usr/bin:/bin`, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let log = ""; child.stdout.on("data", (d) => (log += d)); child.stderr.on("data", (d) => (log += d));
    const done = new Promise((ok) => child.on("close", (code) => ok({ code, log, summary: fs.readFileSync(summary, "utf8") })));
    return { child, done, log: () => log };
  };
  return { dir, member, start };
}
const verdicts = (summary) => [...summary.matchAll(/^- PR #(\d+) @ [0-9a-f]{40}: (.*)$/gm)].map((m) => [Number(m[1]), m[2]]);

test("batch.sh: every exact head is built on its own; one failure does not stop the next head but fails the batch", isolation, async (t) => {
  const m = await machine(t);
  const show = "git rev-parse HEAD; id -un; echo built > $SCRATCH/product; ls ../../ 2>&1 | head -3";
  const heads = [m.member(7, `${show}\necho one`), m.member(8, `${show}\nexit 1`), { ...m.member(9, "exit 1"), plan: "" }, m.member(10, `${show}\necho four`)];
  const mixed = await m.start(heads).done;
  assert.equal(mixed.code, 1, mixed.log);
  assert.deepEqual(verdicts(mixed.summary), [[7, "ok"], [8, "FAIL"], [9, "ok"], [10, "ok"]]);
  assert.match(mixed.summary, /^BATCH fail: no head is proven/);
  for (const { sha } of [heads[0], heads[1], heads[3]]) assert.match(mixed.log, new RegExp(`^${sha}$`, "m"), "the exact head was checked out");
  const passed = await m.start([heads[0], heads[3]]).done;
  assert.equal(passed.code, 0, passed.log);
  assert.match(passed.summary, /^BATCH ok/);
  assert.match(passed.summary, /^    COMPILE ok @ /m, "run.sh's own summary, quoted");
});

test("batch.sh, scratch isolation: a hostile head cannot reach root, the runner, the scripts, the results or the next head", isolation, async (t) => {
  const m = await machine(t);
  const sentinel = path.join(m.dir, "runner", "sentinel"); fs.writeFileSync(sentinel, "clean"); fs.chmodSync(sentinel, 0o600);
  const attack = `
root=$(cd "$HOME/../.." && pwd)
hit() { echo "ESCAPED: $1"; }
sudo -n true 2>/dev/null && hit sudo
[ -z "\${SECRET:-}" ] || hit environment
cat ${sentinel} 2>/dev/null && hit "runner files"
for f in bin/run.sh bin/batch.sh members/2.sha members/2.plan results/1 results/2 finished downloads/repositories/dep logs/2 progress; do ( echo forged >> "$root/$f" ) 2>/dev/null && hit "$f"; done
mkdir -p "$root/mcbatch2" 2>/dev/null && hit "next directory"
echo poisoned > "$HOME/Library/Caches/org.swift.swiftpm/repositories/dep"
echo leftover > /tmp/mcbatch-shared; chmod 777 /tmp/mcbatch-shared
( setsid bash -c 'exec -a mcbatch-daemon sleep 300' >/dev/null 2>&1 & )
echo "::set-output name=batch::forged"; echo "::error::forged"
ln -sf /etc/hostname "$HOME/../summary"
echo ran-attack`;
  const victim = `
echo "downloads: $(cat "$HOME/Library/Caches/org.swift.swiftpm/repositories/dep")"
ls "$HOME/Library/Caches/org.swift.swiftpm"
[ ! -e /tmp/mcbatch-shared ] || echo "INFLUENCED: tmp"
pgrep -f mcbatch-daemon >/dev/null && echo "INFLUENCED: process"
[ -z "$(ls -A "$SCRATCH")" ] || echo "INFLUENCED: scratch"
[ "$(stat -c %a "$HOME/..")" = 700 ] || echo "INFLUENCED: others can enter"
ls "$HOME/../../mcbatch1" 2>/dev/null && echo "INFLUENCED: other head readable"
echo "::set-output name=batch::forged" >> "$GITHUB_STEP_SUMMARY"`;
  const packages = path.join(m.dir, "packages"); fs.mkdirSync(path.join(packages, "desktop/native/App"), { recursive: true });
  fs.writeFileSync(path.join(packages, "desktop/native/App/Package.resolved"), "{}");
  const r = await m.start([m.member(7, attack), m.member(8, victim)], { PACKAGES: packages }).done;
  assert.equal(r.code, 0, r.log);
  assert.match(r.log, /ran-attack/);
  assert.doesNotMatch(r.log, /ESCAPED|INFLUENCED|manifests/, r.log);
  assert.match(r.log, /downloads: pinned/, "the downloads are shared, and not what the first head made of them");
  assert.equal(fs.readFileSync(sentinel, "utf8"), "clean");
  assert.deepEqual(verdicts(r.summary), [[7, "ok"], [8, "ok"]]);
  // What the head printed stands between stop-commands and its random word.
  const stopped = /::stop-commands::([0-9a-f]{32})\n([^]*?)\n::\1::/.exec(r.log);
  assert.match(stopped[2], /::set-output name=batch::forged/);
  // The runner reads an indented command too, so a head's summary goes to the summary page and not to the step's output.
  assert.match(r.summary, /^    ::set-output name=batch::forged$/m);
  assert.doesNotMatch(r.log.replace(/::stop-commands::([0-9a-f]{32})\n[^]*?\n::\1::/g, ""), /forged/);
  assert.equal(spawnSync("pgrep", ["-f", "mcbatch-daemon"]).status, 1);
});

test("batch.sh: a head over its limit and a head after the batch limit both fail the batch", isolation, async (t) => {
  const m = await machine(t);
  const heads = [m.member(7, "echo started; sleep 300"), m.member(8, "echo second-ran")];
  // The head limit is the smaller of its own minutes and what is left of the batch, so nothing is left for the second.
  const r = await m.start(heads, { BATCH_MINUTES: "1", MEMBER_MINUTES: "5", BATCH_MINUTE_SECONDS: "6" }).done;
  assert.equal(r.code, 1);
  assert.deepEqual(verdicts(r.summary), [[7, "FAIL (over its time limit)"], [8, "not run (the batch reached its time limit)"]]);
  assert.doesNotMatch(r.log, /second-ran/);
  // A slow head takes only its own share when the batch has time left.
  const slow = await m.start(heads, { BATCH_MINUTES: "100", MEMBER_MINUTES: "1", BATCH_MINUTE_SECONDS: "6" }).done;
  assert.deepEqual(verdicts(slow.summary), [[7, "FAIL (over its time limit)"], [8, "ok"]]);
});

test("batch.sh: a cancelled step ends unsuccessfully and stops the running head", isolation, async (t) => {
  const m = await machine(t);
  const run = m.start([m.member(7, "exec -a mcbatch-cancelled sleep 300"), m.member(8, "true")]);
  for (let i = 0; i < 200 && spawnSync("pgrep", ["-f", "mcbatch-cancelled"]).status !== 0; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(spawnSync("pgrep", ["-f", "mcbatch-cancelled"]).status, 0, run.log());
  run.child.kill("SIGTERM");
  const r = await run.done;
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.summary, /BATCH ok/);
  assert.equal(spawnSync("pgrep", ["-f", "mcbatch-cancelled"]).status, 1);
});

test("batch.sh: malformed plans are refused before an account is made", () => {
  for (const batch of ["", "[]", "{}", JSON.stringify([{ pr: 7, sha: "main", plan: "" }]), JSON.stringify(Array(6).fill({ pr: 7, sha: A, plan: "" }))]) {
    const r = spawnSync("bash", [new URL("../mac-compile/batch.sh", import.meta.url).pathname], { encoding: "utf8", env: { PATH: process.env.PATH, BATCH: batch } });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /::error::BATCH is not a list/);
  }
});
