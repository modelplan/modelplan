// SPDX-License-Identifier: MIT
// #3032, the architecture review of #3086: who defines the mac-compile proof (point 1) and that red stays red (point 7).
// Counterexamples against the merge gate's evaluatePr and the planner's doneBy.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { GUI_STEP, GUI_UNCAPPED_MS, macBaseCovers, planRows, rowsCover } from "../mac-compile/base.mjs";
import { APP as INTEGRATION, leftOut, macSteps, nativeFiles, TESTS, TYPES, types } from "./mac-base-fixture.mjs";
import { CAPTURES_DONE_STEP, CAPTURES_TRIED_STEP, comparisonBase, decide, doneBy, reused } from "../mac-compile/pr.mjs";
import * as R from "../merge-gates/rules.mjs";

const conf = R.parseDesignConf(readFileSync(new URL("../merge-gates/design-paths.conf", import.meta.url), "utf8"));
const H = "a".repeat(40), OLD = "b".repeat(40), REPO = "modelplan/modelplan";
const ME = { login: "guanbear", id: 11829005 };
const APP = { login: R.REVIEWER_APP.login, id: R.REVIEWER_APP.id, type: "Bot" };
const pr = (over = {}) => ({ number: 7, state: "open", draft: false, user: ME, body: "",
  head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } }, ...over });
const macRun = (id, over = {}) => ({ id, workflow_id: R.MAC_PR_WORKFLOW, path: R.MAC_PR_WORKFLOW, name: "mac pr", status: "completed", conclusion: "success",
  head_sha: H, head_repository: { full_name: REPO }, head_branch: "feature/x", event: "pull_request", pull_requests: [{ number: 7 }],
  display_title: `mac pr #7 @ ${H}`, run_attempt: 1, ...over });
const ci = { ...macRun(1, { path: ".github/workflows/ci.yml", workflow_id: ".github/workflows/ci.yml", name: "ci" }) };
const status = (runId, state = "success") => ({ context: "mac-compile", state, target_url: `https://github.com/${REPO}/actions/runs/${runId}` });
const mainBase = `main:${OLD}`;
const verdictStep = { name: "Publish the compile verdict", conclusion: "success" };
const build = (conclusion = "success", { base = mainBase, steps = [], ...over } = {}) => ({
  name: "mac / build", status: "completed", conclusion, run_attempt: 1,
  steps: [{ name: R.MAC_HEAD_CHECK_STEP, conclusion: "success" }, { name: `Mac comparison base ${base}`, conclusion: "success" },
    { name: "Build", conclusion: "success" }, verdictStep, ...steps], ...over,
});
const evaluate = ({ files = ["desktop/native/Package.swift"], runs = [ci, macRun(10)], statuses = [status(10)], reviews = [], macBuild = { job: build() }, body = "", listed, macBase = OLD, macBaseCovers: covers, base = pr().base, head = H } = {}) =>
  R.evaluatePr({ pr: pr({ body, base, head: { ...pr().head, sha: head } }), conf, runs, statuses, reviews, macBuild, macBase, macBaseCovers: covers, verifiedEdge: () => false,
    admission: base.ref === "main" ? null : { state: R.SUCCESS, stack: { trunk: "main", members: [
      { number: 6, sha: OLD, base: "main" }, { number: 7, sha: H, base: base.ref, baseSha: base.sha },
    ] } },
    files: listed ?? files.map((filename) => ({ filename, patch: "@@ -1 +1 @@\n-a\n+b" })),
    items: R.feed([{ user: ME, body: `VERDICT: merge @ ${head} (macrev2)`, created_at: "2026-12-24T00:00:00Z" }], reviews) });
const approval = (body, over = {}) => ({ user: APP, state: "APPROVED", commit_id: H, submitted_at: "2026-12-24T01:00:00Z", body, ...over });
const translated = approval(`CODEX-TRANSLATOR: ${"f".repeat(64)}\n\nCodex connector completed its review.`);
const PROOF = /needs the reviewer App's approval of this head/;

test("#4129: reuse and admission require the hosted Deck light v1 result on the exact comparison", async () => {
  const source = "desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/TEDeckLight.swift";
  const tests = "desktop/native/ModelPlanTEShell/Tests/ModelPlanTEShellTests/TEDeckLightTests.swift";
  const step = { name: "Tests of the touched packages (Deck light v1)", conclusion: "success" };
  const hosted = (over = {}) => {
    const job = build("success", { steps: [step], ...over });
    job.steps.splice(2, 0, { name: `Merge head ${H} into base ${OLD}`, conclusion: "success" });
    return { labels: ["macos-15"], runner_group_name: "GitHub Actions", runner_group_id: 0,
      head_sha: H, runner_id: 7, runner_name: "GitHub Actions 7", run_id: 10,
      ...job, steps: job.steps.map(s => ({ status: "completed", ...s })) };
  };
  const good = hosted();
  const queueRuns = R.QUEUE_WORKFLOWS.map(path => ({ ...ci, path, workflow_id: path, event: "merge_group",
    head_branch: `gh-readonly-queue/main/pr-7-${OLD}`, pull_requests: [] }));
  const check = async (run, job, expected, base = { ...pr().base, sha: H }, jobs = [job]) => {
    const gh = { get: async () => ({ workflow_runs: [run] }), all: async () => jobs };
    const comparison = R.macComparison({ base }, OLD);
    for (const path of [source, tests]) {
      const listed = [{ filename: path }, { filename: path, status: "removed" },
        { filename: "other.swift", previous_filename: path, status: "renamed" }];
      for (const file of listed) {
        const paths = R.prPaths([file]);
        assert.equal(await reused(gh, REPO, 7, H, "99", false, "pull_request", "1", comparison, paths), expected ? 10 : null);
        for (const statuses of [[status(10)], [status(99)]]) {
          const result = evaluate({ listed: [file], base, statuses, macBuild: await R.newestMacBuild([run], gh.all) });
          assert.equal(result.state, expected ? R.SUCCESS : R.PENDING, result.why);
          if (base.ref !== "main") continue;
          const group = R.evaluateGroup({ steps: [
            { pr: 6, sha: OLD, prResult: { state: R.SUCCESS, head: OLD }, mergeProof: { ok: true } },
            { pr: 7, sha: H, prResult: result, mergeProof: { ok: true } },
          ], queueRuns });
          assert.equal(group.state, expected ? R.SUCCESS : R.FAILURE, group.why);
        }
      }
    }
  };
  await check(macRun(10), good, true);
  // A green owner status alone supplies no hosted job for this head and comparison.
  const ownerOnly = { get: async () => ({ workflow_runs: [] }), all: async () => [] };
  for (const path of [source, tests]) {
    assert.equal(await reused(ownerOnly, REPO, 7, H, "99", false, "pull_request", "1", mainBase, [path]), null);
    const prResult = evaluate({ files: [path], runs: [ci], statuses: [status(99)], macBuild: null });
    assert.equal(prResult.state, R.PENDING);
    assert.equal(R.evaluateGroup({ steps: [{ pr: 7, sha: H, prResult, mergeProof: { ok: true } }], queueRuns }).state, R.FAILURE);
  }
  const parent = { ...pr().base, ref: "feature/parent", sha: OLD };
  await check(macRun(10), hosted({ base: `parent:${OLD}` }), true, parent);
  await check(macRun(10), good, false, parent);
  await check(macRun(10), hosted({ base: `parent:${"c".repeat(40)}` }), false, parent);
  await check(macRun(10), hosted({ base: `main:${H}` }), false);
  for (const over of [
    { runner_group_name: undefined }, { runner_group_name: "" }, { runner_group_name: "Owner" },
    { runner_group_id: -1 }, { runner_id: 0 }, { runner_name: "owner-mac" }, { runner_name: "GitHub Actions 8" },
    { labels: ["ubuntu-latest"] }, { labels: ["macos-15", "self-hosted"] },
    { head_sha: OLD }, { run_id: 9 }, { steps: [] },
    { steps: [step, step] }, { steps: [{ ...step, status: "in_progress" }] },
    { steps: [{ ...step, conclusion: "failure" }] }, { steps: [{ ...step, conclusion: "skipped" }] },
    { steps: [{ ...step, name: "Tests of the touched packages (Deck light v2)" }] },
  ]) await check(macRun(10), hosted(over), false);
  const next = macRun(10, { run_attempt: 2 });
  for (const run of [macRun(10, { display_title: `mac pr #8 @ ${H}` }), macRun(10, { head_sha: OLD })]) {
    const gh = { get: async () => ({ workflow_runs: [run] }), all: async () => [good] };
    assert.equal(await doneBy(gh, REPO, 7, H, "99", false, mainBase, false, [source]), null);
    assert.equal(evaluate({ files: [source], macBuild: { run, job: good } }).state, R.PENDING);
  }
  await check(next, good, true, undefined, [good, { ...good, run_attempt: 2, conclusion: "skipped" }]);
  const incompatible = hosted({ run_attempt: 2, base: `parent:${OLD}` });
  await check(next, incompatible, false, undefined, [good, incompatible]);
  for (const newer of [hosted({ run_attempt: 2, status: "in_progress", conclusion: null }),
    hosted({ run_attempt: 2, conclusion: "failure" })]) {
    const gh = { get: async () => ({ workflow_runs: [next] }), all: async () => [good, newer] };
    await assert.rejects(reused(gh, REPO, 7, H, "99", false, "pull_request", "1", mainBase, [source]), /has not succeeded/);
    const macBuild = await R.newestMacBuild([next], gh.all);
    assert.equal(evaluate({ files: [source], macBuild }).state, newer.status === "completed" ? R.FAILURE : R.PENDING);
  }
  const legacy = hosted({ steps: [{ name: "Tests of the touched packages, the test-only-SPI ones included", conclusion: "success" }] });
  const oldRun = { get: async () => ({ workflow_runs: [macRun(10)] }), all: async () => [legacy] };
  assert.equal(await reused(oldRun, REPO, 7, H, "99", false, "pull_request", "1", mainBase, ["desktop/native/Package.swift"]), 10);
  await check(macRun(10), legacy, false);
  await check(macRun(10, { event: "workflow_dispatch" }), legacy, false);
  await check(macRun(10, { event: "workflow_dispatch" }), good, true);
  for (const job of [legacy, good]) {
    await check(macRun(10), { ...job, steps: [...job.steps, job.steps[1]] }, false);
    await check(macRun(10), { ...job, steps: job.steps.map(s => s.name.startsWith("Mac comparison base ")
      ? { ...s, name: `Mac comparison base parent:${OLD}` } : s) }, false);
    const failed = { ...job, conclusion: "failure", steps: job.steps.map(s => s.name.startsWith("Tests of the touched packages")
      ? { ...s, conclusion: "failure" } : s) };
    const run = macRun(10, { conclusion: "failure" });
    const gh = { get: async () => ({ workflow_runs: [run] }), all: async () => [failed] };
    await assert.rejects(doneBy(gh, REPO, 7, H, "99", false, mainBase, false, [source]), /has not succeeded/);
    const prResult = evaluate({ files: [source], macBuild: { run, job: failed } });
    assert.equal(prResult.state, R.FAILURE);
    assert.equal(R.evaluateGroup({ steps: [{ pr: 7, sha: H, prResult, mergeProof: { ok: true } }], queueRuns }).state, R.FAILURE);
    const green = evaluate({ files: [source], macBuild: { run: macRun(10), job: good } });
    assert.equal(R.evaluateGroup({ steps: [{ pr: 7, sha: H, prResult: green, mergeProof: { ok: true } }],
      queueRuns: queueRuns.slice(1) }).state, R.PENDING);
    assert.equal(evaluate({ files: [source], statuses: [], macBuild: { run: macRun(10), job } }).state, R.PENDING);
    assert.equal(evaluate({ files: ["desktop/native/Package.swift"], macBuild: { run, job } }).state, R.SUCCESS);
  }
});

test("point 1: a pull request that turns the verdict step into success stays blocked until the reviewer App approves that head", () => {
  // The job file is the pull request's own, so a forged success status and a green run are what such a head would show.
  for (const file of [".github/workflows/mac-compile-pr-job.yml", ".github/workflows/mac-compile-pr.yml", "scripts/mac-compile/run.sh", "scripts/design-captures-plan.mjs"]) {
    const blocked = evaluate({ files: [file] });
    assert.equal(blocked.state, R.PENDING, `${file}: ${blocked.why}`);
    assert.match(blocked.why, PROOF, file);
    assert.equal(evaluate({ files: [file], reviews: [translated] }).state, R.SUCCESS, file);
  }
  const job = [".github/workflows/mac-compile-pr-job.yml"];
  const ask = (...reviews) => evaluate({ files: job, reviews });
  assert.equal(ask(approval(`REVIEWER-APP: merge @ ${H} (ghsol)`)).state, R.SUCCESS);
  assert.equal(ask(approval(`REVIEWER-APP: merge @ ${H} (ghclaude)`)).state, R.SUCCESS);
  for (const [why, review] of [
    ["another head", { ...translated, commit_id: OLD }],
    ["a lane that never decides an important pull request", approval(`REVIEWER-APP: merge @ ${H} (ghglm)`)],
    ["a clearance or free text", approval("LGTM")],
    ["not the App", { ...translated, user: ME }],
    ["a comment", { ...translated, state: "COMMENTED" }],
  ]) assert.match(ask(review).why, PROOF, why);
  assert.notEqual(ask(translated, { ...translated, state: "DISMISSED", submitted_at: "2026-12-24T02:00:00Z" }).state, R.SUCCESS, "dismissed");
  // Another native file asks for no approval; a proof file renamed away, or listed past GitHub's cap, still does.
  assert.equal(evaluate().state, R.SUCCESS);
  assert.match(evaluate({ listed: [{ filename: "docs/a.md", previous_filename: "scripts/mac-compile/run.sh", status: "renamed" }] }).why, PROOF);
  const many = [...Array.from({ length: R.FILE_LIST_LIMIT }, (_, i) => ({ filename: `docs/${i}.md` })), { filename: "scripts/mac-compile/run.sh" }];
  assert.match(evaluate({ listed: many }).why, PROOF);
});

test("point 7: the early status is not enough; the build-and-test job of this head decides", () => {
  const red = evaluate({ macBuild: { job: build("failure") } });
  assert.equal(red.state, R.FAILURE, red.why);
  assert.match(red.why, /mac build and tests failure at this head/);
  for (const conclusion of ["timed_out", "cancelled"]) assert.equal(evaluate({ macBuild: { job: build(conclusion) } }).state, R.FAILURE, conclusion);
  const running = evaluate({ macBuild: { job: build(null, { status: "in_progress" }) } });
  assert.deepEqual([running.state, running.checksInProgress], [R.PENDING, true], running.why);
  // The counterexample: tests failed, then a later run that built nothing went green and posted nothing new.
  const hidden = evaluate({ runs: [ci, macRun(10, { conclusion: "failure" }), macRun(11)], macBuild: { job: build("failure") } });
  assert.equal(hidden.state, R.FAILURE, hidden.why);
  // A "mac pr" success status with no build-and-test job for this pull request and head proves nothing yet.
  const missing = evaluate({ macBuild: null });
  assert.equal(missing.state, R.PENDING, missing.why);
  assert.match(missing.why, /waiting for the mac build-and-test job/);
  assert.equal(evaluate({ macBuild: { unreadable: true } }).state, R.PENDING);
  // The owner compile Mac's status stands where no such job exists, and never clears a failed one.
  assert.equal(evaluate({ runs: [ci], statuses: [status(99)], macBuild: null }).state, R.SUCCESS);
  assert.equal(evaluate({ statuses: [status(99)], macBuild: { job: build("failure") } }).state, R.FAILURE);
});

test("point 7: the newest job that did something decides; a run that did nothing replaces nothing", async () => {
  const nothing = {
    plan: [{ name: "plan", status: "completed", conclusion: "success" }, { name: "mac", status: "completed", conclusion: "skipped" }],
    refused: [{ ...build("failure"), steps: [{ name: R.MAC_HEAD_CHECK_STEP, conclusion: "failure" }] }],
    withdrawn: [{ ...build("cancelled"), steps: [] }],
  };
  for (const [why, jobs] of Object.entries(nothing)) assert.equal(R.macBuildJob(jobs), null, why);
  assert.equal(R.macBuildJob([build("cancelled")]).conclusion, "cancelled", "a started build that was stopped is not green");
  assert.equal(R.macBuildJob([build("failure"), build("success", { run_attempt: 2 })]).conclusion, "success", "the latest attempt");
  const jobs = { 12: nothing.plan, 11: nothing.withdrawn, 10: [build("failure")], 9: [build()] };
  const runs = R.macPrRunsOf([macRun(9), macRun(10), macRun(12), macRun(11),
    macRun(20, { display_title: `mac pr #8 @ ${H}` }), macRun(21, { head_sha: OLD }), macRun(22, { head_repository: { full_name: "fork/x" } }),
    macRun(23, { conclusion: "skipped" }), ci], { number: 7, head: H, repo: REPO });
  assert.deepEqual(runs.map((r) => r.id), [12, 11, 10, 9], "this pull request's runs of this head only");
  const found = await R.newestMacBuild(runs, async (r) => jobs[r.id]);
  assert.deepEqual([found.run.id, found.job.conclusion], [10, "failure"]);
});

test("point 7: doneBy reuses a run only for the same pull request and head, and never past a newer failure", async () => {
  const done = (list, captures = false) => {
    const gh = { get: async () => ({ workflow_runs: list.map(([run]) => run) }), all: async (path) => list.find(([run]) => path.includes(`/runs/${run.id}/`))[1] };
    return doneBy(gh, REPO, 7, H, "99", captures, mainBase);
  };
  const green = [macRun(5), [build()]];
  assert.equal(await done([green]), 5);
  assert.equal(await done([[macRun(5), [build("success", { base: `parent:${OLD}` })]]]), null, "the same SHA on a different target");
  assert.equal(await done([[macRun(5, { display_title: `mac pr #8 @ ${H}` }), [build()]]]), null, "another pull request");
  assert.equal(await done([[macRun(5, { head_sha: OLD }), [build()]]]), null, "another head");
  await assert.rejects(done([green, [macRun(6, { conclusion: "failure" }), [build("failure")]]]), /run 6 .*nothing is built again/, "never past a newer failure");
  await assert.rejects(done([green, [macRun(6, { status: "in_progress", conclusion: null }), [build(null, { status: "in_progress" })]]]), /run 6 /, "a newer build still runs");
  assert.equal(await done([green, [macRun(6), [{ name: "plan", conclusion: "success" }]]]), 5, "a newer run that did nothing is passed over");
  const made = [macRun(4), [build("success", { steps: [{ name: CAPTURES_DONE_STEP, conclusion: "success" }] })]];
  assert.equal(await done([made, green], true), 4, "captures are reused from an older green build");
  await assert.rejects(done([made, [macRun(6, { conclusion: "failure" }), [build("failure")]]], true), /run 6 /);
  assert.equal(await done([[macRun(4), [build("failure")]], green], true), null, "an older failure under a green build is not reused");
});

// A draft created with the label "pictures" gives "opened" and "labeled": two runs of one head, in either order. The one
// that plans second (99) sees the other, whose id is higher or lower than its own.
test("point 7: one head, one Mac job, whichever of its two events came first", async () => {
  const second = (otherId, job, captures) => {
    const gh = { get: async () => ({ workflow_runs: [macRun(otherId), macRun(99)] }), all: async () => [job] };
    return doneBy(gh, REPO, 7, H, "99", captures, mainBase);
  };
  const tried = build("success", { steps: [{ name: CAPTURES_TRIED_STEP, conclusion: "success" }] });
  for (const otherId of [5, 500]) {
    for (const captures of [false, true]) {
      await assert.rejects(second(otherId, build(null, { status: "in_progress" }), captures), /nothing is built again/, "first still runs");
      await assert.rejects(second(otherId, build("failure"), captures), /nothing is built again/, "first failed: stays red");
      assert.equal(await second(otherId, tried, captures), otherId, "first passed, captures made or not");
    }
    assert.equal(await second(otherId, build(), true), null, "no build of this head was asked for captures");
  }
  const gh = { get: async () => ({ workflow_runs: [macRun(5)] }), all: async () => [build()] };
  const start = (event, attempt) => reused(gh, REPO, 7, H, "99", false, event, attempt, mainBase);
  assert.equal(await start("pull_request", "1"), 5);
  assert.equal(await start("pull_request", "2"), null, "a re-run of a run that built builds again");
  assert.equal(await start("workflow_dispatch", "1"), null, "a start by hand builds again");
  const workflow = readFileSync(new URL("../../.github/workflows/mac-compile-pr-job.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes(`- name: ${CAPTURES_TRIED_STEP}\n`), "the planner knows the step by this name");
});

const dispatch = "workflow_dispatch";
const time = second => `2026-12-30T02:19:${second}Z`;
const declaration = "Design-captures: a, b";
const tried = { name: CAPTURES_TRIED_STEP, conclusion: "success" };
const unchanged = { headRefOid: H, lastEditedAt: null };
const bodyHistory = pullRequest => async () => ({ repository: { pullRequest } });

test("#4220: ready_for_review retains the exact build for PR and merge group admission", async () => {
  const queueRuns = R.QUEUE_WORKFLOWS.map(path => ({ ...ci, path, workflow_id: path, event: "merge_group",
    head_branch: `gh-readonly-queue/main/pr-7-${OLD}`, pull_requests: [] }));
  for (const captures of [false, true]) {
    const job = build("success", { steps: captures ? [tried] : [] });
    const runs = [macRun(99), macRun(10)];
    const gh = {
      get: async () => ({ workflow_runs: runs }),
      all: async path => path.includes("/99/") ? [{ name: "mac / build", conclusion: "skipped" }] : [job],
    };
    const reusedBuild = await reused(gh, REPO, 7, H, "99", captures, "pull_request", "1", mainBase);
    assert.equal(reusedBuild, 10);
    const macBuild = await R.newestMacBuild(runs, run => gh.all(`/runs/${run.id}/jobs`));
    assert.equal(macBuild.run.id, 10);
    const result = evaluate({ runs: [ci, ...runs], macBuild, body: captures ? declaration : "" });
    assert.equal(result.state, R.SUCCESS, result.why);
    const group = R.evaluateGroup({ steps: [{ pr: 7, sha: H, prResult: result, mergeProof: { ok: true } }], queueRuns });
    assert.equal(group.state, R.SUCCESS, group.why);
  }
});

function overlap({ first = "pull_request", second = dispatch, asked = time("10"), attempt = "1",
  prior = {}, job = build(), captures = false, base = mainBase, extra = [], jobs = [], live = unchanged } = {}) {
  const previous = macRun(10, { event: first, created_at: time("05"), updated_at: time("50"), ...prior });
  const current = macRun(99, { event: second, created_at: asked, run_started_at: time("45"), status: "in_progress", conclusion: null });
  const gh = {
    graphql: bodyHistory(live),
    get: async () => ({ workflow_runs: [current, previous, ...extra] }),
    all: async path => path.includes("/10/") ? [{ completed_at: time("30"), ...job }, ...jobs] : [build()],
  };
  return reused(gh, REPO, 7, H, "99", captures, second, attempt, base);
}

test("#4219: a refused draft dispatch retried after ready reuses the build without reading a lane", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "mac-proof-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=t@example.invalid",
    "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const base = `main:${git("rev-parse", "HEAD")}`;
  mkdirSync(join(cwd, "desktop/native"), { recursive: true });
  cpSync("desktop/native/Package.swift", join(cwd, "desktop/native/Package.swift"));
  git("add", "desktop/native/Package.swift");
  git("commit", "-qm", "head");
  const sha = git("rev-parse", "HEAD");
  const pull = pr({ draft: true, head: { ...pr().head, sha } });
  const run = (id, options) => macRun(id, { head_sha: sha, display_title: `mac pr #7 @ ${sha}`, ...options });
  const manual = run(10, { event: dispatch, created_at: time("05"), status: "in_progress", conclusion: null });
  const ready = run(20, { created_at: time("20") });
  const jobs = { 10: [], 20: [] };
  const runs = [manual];
  const reads = [];
  let cli = "running";
  const server = createServer((req, res) => {
    const send = body => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    const path = req.url.replace(`/repos/${REPO}`, "");
    if (path === "/pulls/7") return send(pull);
    if (path === "/graphql") return send({ data: { repository: { pullRequest: { ...unchanged, headRefOid: sha } } } });
    if (path.startsWith("/actions/workflows/mac-compile-pr.yml/")) return send({ workflow_runs: runs });
    const history = /^\/actions\/runs\/(10|20)\/jobs\?filter=all/.exec(path);
    if (history) return send({ jobs: jobs[history[1]] });
    if (path.startsWith("/actions/concurrency_groups/")) {
      reads.push("lane");
      return send({ total_count: 0 });
    }
    if (path.startsWith("/actions/workflows/ci.yml/")) {
      reads.push("linux");
      if (cli === "unreadable") return res.writeHead(403).end();
      return send({ workflow_runs: [{ ...ci, head_sha: sha }] });
    }
    if (path.startsWith("/actions/runs/1/attempts/1/jobs")) return send({ jobs: [{
      name: "cli", id: 2, run_id: 1, run_attempt: 1, head_sha: sha,
      status: cli === "success" ? "completed" : "in_progress", conclusion: cli === "success" ? cli : null,
    }] });
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const output = join(cwd, "output");
  const plan = async current => {
    reads.length = 0;
    const env = { PATH: process.env.PATH, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
      GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "test", PR: "7", SHA: sha, RUN_SHA: sha, EVENT: current.event,
      RUN_ID: String(current.id), RUN_ATTEMPT: String(current.run_attempt), GITHUB_OUTPUT: output };
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../mac-compile/pr.mjs", import.meta.url))], { cwd, env });
    return readFileSync(output, "utf8");
  };
  await assert.rejects(plan(manual), error => error.code === 1 && /Linux cli .*in_progress/.test(error.stdout));
  assert.deepEqual(reads, ["linux"]);
  jobs[10] = [{ name: "plan", status: "completed", conclusion: "failure", run_id: 10, run_attempt: 1, head_sha: sha }];
  pull.draft = false;
  runs.unshift(ready);
  assert.match(await plan(ready), /^mac=true$/m);
  jobs[20] = [build("success", { base, head_sha: sha, run_id: 20, completed_at: time("40") })];
  manual.run_attempt = 2;
  cli = "unreadable";
  const retry = await plan(manual);
  assert.match(retry, /^mac=false$/m);
  assert.match(retry, /^lane=$/m);
  assert.deepEqual(reads, []);
  manual.status = "completed";
  manual.conclusion = "success";
  const macBuild = await R.newestMacBuild(runs, r => jobs[r.id]);
  assert.equal(macBuild.run.id, 20);
  const result = evaluate({ head: sha, runs: [{ ...ci, head_sha: sha }, ...runs], macBuild, macBase: base.slice(5), statuses: [status(20)] });
  assert.equal(result.state, R.SUCCESS, result.why);
  jobs[10] = [{ ...jobs[10][0], conclusion: "success" }, build("success", { base, head_sha: sha, run_id: 10 })];
  assert.match(await plan(manual), /^mac=true$/m, "a dispatch that built requests a rebuild");
  assert.ok(reads.includes("lane"));
  jobs[10] = [];
  pull.draft = true;
  cli = "success";
  assert.match(await plan(manual), /^mac=true$/m, "unclear history requests a new build with green cli");
  assert.ok(reads.includes("linux") && reads.includes("lane"));
});

test("#4219: a refused retry requires a successful automatic proof for the same head and comparison", async () => {
  const current = macRun(99, { event: dispatch, run_attempt: 2, status: "in_progress", conclusion: null });
  const ready = macRun(10, { created_at: time("20") });
  const plan = { name: "plan", status: "completed", conclusion: "failure", run_id: 99, run_attempt: 1, head_sha: H };
  const proof = build("success", { run_id: 10, head_sha: H });
  const retry = ({ run = ready, job = proof, history = [plan], complete = true, live = unchanged, captures = false } = {}) =>
    reused({
      get: async () => ({ workflow_runs: [run, current] }),
      pages: async () => ({ items: history, complete }),
      all: async () => [job],
      graphql: bodyHistory(live),
    }, REPO, 7, H, "99", captures, dispatch, "2", mainBase);
  assert.equal(await retry(), 10);
  for (const options of [
    { complete: false }, { history: [] }, { history: [{ ...plan, conclusion: "cancelled" }] },
    { history: [plan, { ...proof, run_id: 99 }] }, { run: { ...ready, event: dispatch } },
    { run: { ...ready, conclusion: "failure" } }, { job: { ...proof, conclusion: "failure" } },
    { job: { ...proof, head_sha: OLD } }, { job: build("success", { run_id: 10, head_sha: H, base: `parent:${OLD}` }) },
    { live: { ...unchanged, lastEditedAt: time("30") } }, { captures: true },
  ]) assert.equal(await retry(options), null);
});

test("#4220: a body edit after creation, even before the Mac reads it, requires a new dispatch", async () => {
  const request = { captures: true, job: build("success", { steps: [tried] }) };
  assert.equal(await overlap({ ...request, live: { ...unchanged, lastEditedAt: time("04") } }), 10);
  for (const lastEditedAt of [time("05"), time("07"), time("12"), undefined, "unknown"]) {
    assert.equal(await overlap({ ...request, live: { ...unchanged, lastEditedAt } }), null);
  }
  assert.equal(await overlap({ ...request, live: null }), null);
  assert.equal(await overlap({ ...request, live: { ...unchanged, headRefOid: OLD } }), null);
  assert.equal(await overlap({ ...request, second: "pull_request", live: null }), 10);
});

test("#4215: submission during the first run counts even when the plan starts much later", async () => {
  for (const [first, second] of [["pull_request", dispatch], [dispatch, "pull_request"], [dispatch, dispatch]]) {
    assert.equal(await overlap({ first, second }), 10);
    assert.equal(await overlap({ first, second, asked: time("05") }), second === dispatch ? null : 10, "simultaneous requests");
  }
  for (const asked of [time("04"), time("30"), time("31"), undefined, "unknown"]) {
    assert.equal(await overlap({ asked: asked ?? null }), null, "completion tie, retry or unknown timing");
  }
  assert.equal(await overlap({ asked: time("31"), jobs: [{ name: "mac pr result", status: "completed", run_attempt: 1, completed_at: time("40") }] }), 10);
  assert.equal(await overlap({ attempt: "2" }), null, "explicit dispatch rerun");
  assert.equal(await overlap({ job: build("success", { completed_at: null }) }), null);
  assert.equal(await overlap({ prior: { run_attempt: 2 } }), null);
});

test("#4215: a failed or cancelled duplicate stays red, a later dispatch recovers", async () => {
  for (const conclusion of ["failure", "cancelled"]) {
    const failed = { prior: { conclusion }, job: build(conclusion), extra: [macRun(5)] };
    await assert.rejects(overlap(failed), /run 10 .*has not succeeded/);
    assert.equal(await overlap({ ...failed, asked: time("40") }), null);
    assert.equal(await overlap({ ...failed, base: `parent:${OLD}` }), null);
  }
  assert.equal(await overlap({ job: { ...build("cancelled"), steps: [] }, extra: [macRun(5)] }), null);
  assert.equal(await overlap({ prior: { conclusion: "failure" } }), null, "a green build does not cover a failed workflow");
  for (const unavailable of ["get", "all", "graphql"]) {
    const gh = {
      get: async () => ({ workflow_runs: [macRun(10, { created_at: time("05") }), macRun(99, { event: dispatch, created_at: time("10") })] }),
      all: async () => [build("success", { completed_at: time("30") })],
      graphql: bodyHistory(unchanged),
      [unavailable]: async () => { throw new Error("unavailable"); },
    };
    assert.equal(await reused(gh, REPO, 7, H, "99", false, dispatch, "1", mainBase), null);
  }
});

test("#4215: dispatch follows doneBy for captures and requires the same PR, head and comparison", async () => {
  for (const name of [CAPTURES_DONE_STEP, CAPTURES_TRIED_STEP]) {
    const job = build("success", { steps: [{ name, conclusion: "success" }] });
    assert.equal(await overlap({ job, captures: true }), 10);
    assert.equal(await overlap({ job, captures: true, asked: time("40") }), null, "retry captures");
  }
  assert.equal(await overlap({ captures: true }), null, "new capture");
  for (const base of [`parent:${OLD}`, `main:${H}`]) assert.equal(await overlap({ base }), null);
  for (const prior of [{ display_title: `mac pr #8 @ ${H}` }, { head_sha: OLD }]) {
    assert.equal(await overlap({ prior }), null);
  }
});

test("#3393: the gate requires proof of the current comparison even if the status is green", () => {
  const unbound = { ...build(), steps: [verdictStep] };
  const failedRecord = build();
  failedRecord.steps[1].conclusion = "failure";
  for (const job of [unbound, failedRecord, build("success", { base: `main:${H}` }), build("success", { base: `parent:${OLD}` })]) {
    const result = evaluate({ macBuild: { job } });
    assert.equal(result.state, R.PENDING);
    assert.match(result.why, /current comparison base/);
  }
  const truncated = evaluate({ runs: [ci], statuses: [{ ...status(10), macPr: true }], macBuild: null });
  assert.equal(truncated.state, R.PENDING);
});

test("#3393: stack membership cannot admit a closed, foreign or superseded pull request", async () => {
  const at = { repo: REPO, number: 7, sha: H };
  const pr = { state: "open", base: { ref: "parent" }, head: { sha: H, repo: { full_name: REPO } } };
  await assert.rejects(comparisonBase({ ...pr, state: "closed" }, at), /not an open pull request/);
  await assert.rejects(comparisonBase({ ...pr, head: { sha: H, repo: { full_name: "other/repo" } } }, at), /not an open pull request/);
  await assert.rejects(comparisonBase(pr, { ...at, sha: OLD }), /superseded/);
});

test("B1: a head refused for its base is planned by a re-run after the retarget", async () => {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const head = git("rev-parse", "HEAD");
  const at = { repo: REPO, number: 7, sha: head };
  const repo = { full_name: REPO };
  const pull = (ref) => ({ number: 7, state: "open", draft: false, labels: [], body: "",
    base: { ref, sha: OLD, repo }, head: { ref: "upper", sha: head, repo } });
  const sentence = "base is not main: retarget it to main, then re-run this run";
  const pages = async (path) => ({ complete: true, items: path.startsWith("/stacks") ? [] : [pull("feature/below")] });
  await assert.rejects(comparisonBase(pull("feature/below"), { ...at, gh: { pages } }),
    /base is outside main/);
  const says = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  assert.ok(says("../../docs/mac-ci.md").includes(sentence));
  // In the gate's status "this run" would not be the mac pr run, so the stack check names it.
  assert.equal(says("../merge-gates/native-stacks.mjs").split('base is not main: retarget it to main, then re-run its "mac pr" run').length, 3);
  const gh = { get: async () => ({ workflow_runs: [macRun(10, { head_sha: head, display_title: `mac pr #7 @ ${head}`, conclusion: "failure" })] }), all: async () => [{ name: "plan", conclusion: "failure" }] };
  const base = await comparisonBase(pull("main"), { ...at, gh });
  assert.equal(base, git("merge-base", "origin/main", head));
  assert.equal(await reused(gh, REPO, 7, head, "10", false, "pull_request", "2", `main:${base}`), null, "nothing to take over");
  assert.equal(decide({ pr: pull("main"), paths: ["desktop/native/Package.swift"], registry: { surfaces: [] }, event: "pull_request" }).mac, true);
});

// The reviewer's sequence: A fails, B refuses, A is re-run and green, B is re-run and green; the gate reads B.
test("B2: the action a refused run names turns the gate green", async () => {
  const jobs = { 10: [build("failure")], 11: [{ name: "plan", conclusion: "failure" }] };
  const gh = { get: async () => ({ workflow_runs: [macRun(10), macRun(11)] }), all: async (path) => jobs[/runs\/(\d+)\//.exec(path)[1]] };
  const start = (id, attempt) => reused(gh, REPO, 7, H, String(id), false, "pull_request", attempt, mainBase);
  await assert.rejects(start(11, "1"), /re-run this run once run 10 has succeeded, or push/);
  assert.equal(await start(11, "2"), null, "while the head is still red, a re-run of B builds");
  assert.equal(await start(10, "2"), null, "A built, so its re-run builds again");
  jobs[10] = [build()];
  const gate = async (b) => {
    const runs = [macRun(10), macRun(11, { conclusion: b })];
    return evaluate({ runs: [ci, ...runs], macBuild: await R.newestMacBuild([...runs].reverse(), async (r) => jobs[r.id]) });
  };
  assert.equal((await gate("failure")).state, R.FAILURE);
  assert.equal(await start(11, "2"), 10, "B takes over the green build, no third Mac job");
  assert.equal((await gate("success")).state, R.SUCCESS);
});

// #4305: the planner and the gate, asked about one green build of `sha` recorded against `recorded`, made on main `merged`.
async function bothAccept(cwd, recorded, current, sha, { merged = recorded.split(":")[1], seconds, main = "origin/main" } = {}) {
  const covers = (was, now, job) => macBaseCovers(cwd, was, now, sha, job, main).ok;
  const job = build("success");
  job.steps = [job.steps[0], ...macSteps({ base: recorded, merged, sha, seconds }), ...job.steps.slice(2)];
  const run = macRun(10, { head_sha: sha, display_title: `mac pr #7 @ ${sha}` });
  const gh = { get: async () => ({ workflow_runs: [run] }), all: async () => [job] };
  const planner = await reused(gh, REPO, 7, sha, "99", false, "pull_request", "1", `main:${current}`, [], covers) === 10;
  const gate = evaluate({ head: sha, runs: [{ ...ci, head_sha: sha }, run], macBuild: { run, job }, macBase: current, macBaseCovers: covers });
  if (gate.state !== R.SUCCESS) assert.match(gate.why, /current comparison base/);
  assert.equal(gate.state === R.SUCCESS, planner, "the planner and the gate agree");
  return planner;
}

// A repository on disk: commit(files) adds a commit to the checked out one, at(commit) goes back to another.
function repository(t, first) {
  const cwd = mkdtempSync(join(tmpdir(), "mac-base-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=t@example.invalid",
    "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
  const commit = (files) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), text);
      git("add", name);
    }
    git("commit", "--allow-empty", "-qm", "step");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const base = commit(first);
  const why = (recorded, current, sha, over = {}) =>
    macBaseCovers(cwd, recorded, current, sha, { steps: macSteps({ base: `main:${recorded}`, merged: recorded, sha, ...over }) }).why;
  return { cwd, git, commit, base, why, at: (sha) => git("checkout", "-q", "--detach", sha), main: (sha) => git("update-ref", "refs/remotes/origin/main", sha) };
}
const suites = (name, count) => Object.fromEntries(Array.from({ length: count }, (_, i) =>
  [`${TESTS}/${name}${i}Tests.swift`, `final class ${name}${i}Tests: XCTestCase { func testIt() {} }\n`]));

// The build of run 52791742927 as GitHub recorded it. Its GUI step took 289 s, so it was at its time cap.
test("#4305: the build of #3891 still proves its head after #4266 landed", async () => {
  const cwd = fileURLToPath(new URL("../..", import.meta.url));
  const built = "765aee0eeedb6608d97023d4bcd854b10dd45d1c", landed = "4f0759ce23c0aec004f6a55cd09443a8b7084fe5";
  const head = "6e64375f271887002e0150b0812695ec2cf1b9b3";
  const at = { merged: "fc81ecc6fb3538f4dd162f37da7d98f771681cb8", seconds: 289, main: "c4a60ec157f18fc843205723c4ef9d7b70052742" };
  assert.equal(await bothAccept(cwd, `main:${built}`, landed, head, at), true);
  assert.equal(await bothAccept(cwd, `parent:${built}`, landed, head, at), false, "a parent record");
  assert.equal(await bothAccept(cwd, `main:${landed}`, built, head, at), false, "a base that is no ancestor");
});

test("#4305: a parent record, a base that is no ancestor and an unreadable comparison stay refused", async (t) => {
  const { cwd, git, commit, base, at, main, why } = repository(t, nativeFiles());
  const middle = commit({ "docs/b.md": "" });
  const landed = commit({ [TYPES]: types(2, 1) });
  const head = commit({ [TYPES]: types(2, 2) });
  main(landed);
  assert.equal(await bothAccept(cwd, `main:${base}`, landed, head), true);
  assert.equal(await bothAccept(cwd, `parent:${base}`, landed, head), false, "a parent record");
  at(base);
  const beside = commit({ "docs/a.md": "" });
  assert.equal(await bothAccept(cwd, `main:${beside}`, landed, head), false, "no ancestor");
  assert.match(why(beside, landed, head), /not an ancestor/);
  assert.equal(await bothAccept(cwd, `main:${OLD}`, landed, head), false, "a commit Git cannot read");
  assert.match(why(base, landed, head, { merged: beside }), /does not lie between/);
  const job = { steps: macSteps({ base: `main:${base}`, merged: base, sha: head }) };
  assert.equal(macBaseCovers(cwd, base, landed, head, { steps: [job.steps[0]] }).ok, false, "no record of the merged main");
  assert.equal(macBaseCovers(cwd, base, landed, head, { steps: job.steps.slice(0, 2) }).ok, false, "no record of the GUI classes");
  assert.equal(macBaseCovers(join(cwd, "missing"), base, landed, head, job).unreadable, true);
  // Git cannot say whether base is an ancestor when a commit between is missing. That is no negative answer.
  rmSync(join(cwd, ".git/objects", middle.slice(0, 2), middle.slice(2)));
  assert.throws(() => git("merge-base", "--is-ancestor", base, landed), /Could not read/);
  const broken = macBaseCovers(cwd, base, landed, head, job);
  assert.deepEqual([broken.ok, broken.unreadable], [false, true], broken.why);
});

test("#4305: a GUI class that only today's diff selects refuses the build", async (t) => {
  const { cwd, commit, base, at, main, why } = repository(t, nativeFiles());
  const landed = commit({ [TYPES]: types(2, 1) });
  main(landed);
  // The head takes the landed change of A back and changes B: both diffs name the file, only today's touches A.
  const undone = commit({ [TYPES]: types(1, 2) });
  assert.equal(await bothAccept(cwd, `main:${base}`, landed, undone), false);
  assert.match(why(base, landed, undone), /did not select the GUI class ATests/);
  at(landed);
  const kept = commit({ [TYPES]: types(2, 2) });
  assert.equal(await bothAccept(cwd, `main:${base}`, landed, kept), true, "A and B were selected, B is needed");
  assert.equal(await bothAccept(cwd, `main:${base}`, landed, kept, { seconds: 285 }), false, "B may not have fitted behind A");
  // Only today's diff has a file that the head put back whole.
  at(landed);
  const whole = commit({ [TYPES]: types(1, 1) });
  assert.match(why(base, landed, whole), /did not count .*Types\.swift as changed/);
  assert.equal(await bothAccept(cwd, `main:${base}`, landed, whole), false);
  // At the time cap the same classes in the same order are as good as a new build.
  at(base);
  const docs = commit({ "docs/a.md": "" });
  main(docs);
  const same = commit({ [TYPES]: types(1, 2) });
  assert.equal(await bothAccept(cwd, `main:${base}`, docs, same, { seconds: 285 }), true);
});

test("#4305: what main let a GUI class leave out then does not count as run now", async (t) => {
  const unstable = (names) => ({ "desktop/native/tools/ci/gui-unstable.json": JSON.stringify({ schemaVersion: 1, classes: Object.fromEntries(names.map((name) =>
    [name, { issue: 1, until: "2020-01-01", evidence: "https://github.com/o/r/actions/runs/1" }])) }) });
  const { cwd, commit, base, main, why, at } = repository(t, { ...nativeFiles(), ...unstable(["BTests"]) });
  const landed = commit({ "docs/a.md": "" });
  const head = commit({ [TYPES]: types(1, 2) });
  main(landed);
  assert.equal(await bothAccept(cwd, `main:${base}`, landed, head), false, "excused then, past its end date now");
  assert.match(why(base, landed, head), /did not select the GUI class BTests/);
  at(landed);
  main(commit(leftOut("BTests/testB")));
  assert.match(why(base, landed, head), /what main lets the GUI classes leave out has changed/);
});

test("#4305: a build that only built its nine touched classes is not credited with today's exclusions", async (t) => {
  // An opt-in class of gui-left-out.json: once listed, it no longer counts towards the limit of eight.
  const optIn = "SettingsWindowCaptureTests", only = "testCaptureSettingsWindowWhenRequested";
  const own = { ...suites("Own", 3), [`${TESTS}/${optIn}.swift`]: `final class ${optIn}: XCTestCase { func ${only}() {} }\n` };
  const { cwd, git, commit, base, at, main, why } = repository(t, nativeFiles([optIn, ...[0, 1, 2, 3, 4].flatMap((i) => [`Parent${i}Tests`, `Own${i}Tests`])]));
  const stack = (parents) => {
    at(base);
    const landed = commit(suites("Parent", parents)), head = commit(own);
    at(landed);
    main(commit(leftOut(`${optIn}/${only}`)));
    return [landed, head];
  };
  const nine = stack(5);
  assert.equal(await bothAccept(cwd, `main:${base}`, ...nine), false, "nine were built, none ran");
  assert.match(why(base, ...nine), /left out a test/);
  assert.equal(await bothAccept(cwd, `main:${base}`, ...stack(4)), true, "eight ran, today's three among them");
  // The exclusion lands between the plan and the start of the job: the nine were still only built.
  at(base);
  const listed = commit(leftOut(`${optIn}/${only}`));
  at(base);
  const landed = commit(suites("Parent", 5)), head = commit(own);
  at(listed);
  git("merge", "-q", "--no-edit", landed);
  main(git("rev-parse", "HEAD"));
  assert.equal(await bothAccept(cwd, `main:${base}`, landed, head, { merged: listed }), false);
  assert.match(why(base, landed, head, { merged: listed }), /left out a test/);
});

test("#4305: the job names the steps that the comparison reads, and its time cap is above the limit used there", () => {
  const says = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const workflow = says(".github/workflows/mac-compile-pr-job.yml");
  for (const name of [GUI_STEP, "Merge head ${{ inputs.sha }} into base ${{ steps.base.outputs.base }}"]) assert.ok(workflow.includes(`- name: ${name}\n`), name);
  assert.ok(!workflow.includes("GUI_SECONDS"));
  assert.ok(Number(/^limit=\$\{GUI_SECONDS:-(\d+)\}$/m.exec(says("desktop/native/tools/ci/pr-gui-classes.sh"))[1]) * 1000 > GUI_UNCAPPED_MS);
});

test("#4305: a plan covers another only when it builds and tests at least as much", () => {
  const row = (mode, filter = "", dir = "a", flags) => ({ dir, mode, filter, skip: "", ...(flags && { flags }) });
  const covers = (older, today) => rowsCover([older], [today]);
  assert.equal(covers(row("filter", "A|B"), row("filter", "B")), true);
  assert.equal(covers(row("filter", "A"), row("filter", "A|B")), false);
  assert.equal(covers(row("skip"), row("filter", "A")), true);
  assert.equal(covers(row("filter", "A"), row("skip")), false);
  assert.equal(covers(row("build-tests"), row("filter", "A")), false);
  assert.equal(covers(row("filter", "A"), row("build-tests")), true);
  assert.equal(covers({ ...row("skip"), skip: "X" }, row("skip")), false, "a case skipped then and not now");
  assert.equal(covers(row("skip"), { ...row("skip"), skip: "X" }), true);
  assert.equal(covers(row("skip"), row("build-tests", "", "b")), false, "another package");
  assert.equal(covers(row("skip"), row("build-tests", "", "a", "-DX")), false, "another configuration");
  const files = ["desktop/native/P/Package.swift", "desktop/native/P/Tests/T/A.swift"];
  assert.deepEqual(planRows({ changed: [files[1]], files, read: (f) => f.endsWith("A.swift") ? "class ATests: XCTestCase {}" : "", rocket: {}, skips: {} })
    .map((r) => [r.dir, r.mode, r.filter]), [["desktop/native/P", "filter", "ATests"]]);
});
