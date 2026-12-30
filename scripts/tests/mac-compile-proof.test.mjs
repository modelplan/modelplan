// SPDX-License-Identifier: MIT
// #3032, the architecture review of #3086: who defines the mac-compile proof (point 1) and that red stays red (point 7).
// Counterexamples against the merge gate's evaluatePr and the planner's doneBy.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CAPTURES_DONE_STEP, CAPTURES_TRIED_STEP, comparisonBase, decide, doneBy, macRequest, reused } from "../mac-compile/pr.mjs";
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
const request = macRequest("packages", false);
const pictures = macRequest("packages", true, "Design-captures: a, b");
const recorded = name => ({ name, conclusion: "success" });
const captureSteps = [recorded(`Mac capture request ${pictures.split("-")[1]}`), recorded(CAPTURES_TRIED_STEP)];
const verdictStep = { name: "Publish the compile verdict", conclusion: "success" };
const build = (conclusion = "success", { base = mainBase, steps = [], proof = request, ...over } = {}) => ({
  name: "mac / build", status: "completed", conclusion, run_attempt: 1,
  steps: [{ name: R.MAC_HEAD_CHECK_STEP, conclusion: "success" }, { name: `Mac comparison base ${base}`, conclusion: "success" },
    ...(proof ? [recorded(`Mac request ${proof}`)] : []), { name: "Build", conclusion: "success" }, verdictStep, ...steps], ...over,
});
const evaluate = ({ files = ["desktop/native/Package.swift"], runs = [ci, macRun(10)], statuses = [status(10)], reviews = [], macBuild = { job: build() }, body = "", listed, macBase = OLD, base = pr().base } = {}) =>
  R.evaluatePr({ pr: pr({ body, base }), conf, runs, statuses, reviews, macBuild, macBase, verifiedEdge: () => false,
    admission: base.ref === "main" ? null : { state: R.SUCCESS, stack: { trunk: "main", members: [
      { number: 6, sha: OLD, base: "main" }, { number: 7, sha: H, base: base.ref, baseSha: base.sha },
    ] } },
    files: listed ?? files.map((filename) => ({ filename, patch: "@@ -1 +1 @@\n-a\n+b" })),
    items: R.feed([{ user: ME, body: `VERDICT: merge @ ${H} (macrev2)`, created_at: "2026-12-24T00:00:00Z" }], reviews) });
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
        assert.equal((await reused(gh, REPO, 7, H, "99", false, "pull_request", "1", comparison, paths, request))?.id, expected ? 10 : undefined);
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
    assert.equal(await reused(ownerOnly, REPO, 7, H, "99", false, "pull_request", "1", mainBase, [path], request), null);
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
    assert.equal(await doneBy(gh, REPO, 7, H, "99", false, mainBase, false, [source], request), null);
    assert.equal(evaluate({ files: [source], macBuild: { run, job: good } }).state, R.PENDING);
  }
  await check(next, good, true, undefined, [good, { ...good, run_attempt: 2, conclusion: "skipped" }]);
  const incompatible = hosted({ run_attempt: 2, base: `parent:${OLD}` });
  await check(next, incompatible, false, undefined, [good, incompatible]);
  for (const newer of [hosted({ run_attempt: 2, status: "in_progress", conclusion: null }),
    hosted({ run_attempt: 2, conclusion: "failure" })]) {
    const gh = { get: async () => ({ workflow_runs: [next] }), all: async () => [good, newer] };
    await assert.rejects(reused(gh, REPO, 7, H, "99", false, "pull_request", "1", mainBase, [source], request), /has not succeeded/);
    const macBuild = await R.newestMacBuild([next], gh.all);
    assert.equal(evaluate({ files: [source], macBuild }).state, newer.status === "completed" ? R.FAILURE : R.PENDING);
  }
  const legacy = hosted({ proof: null, steps: [{ name: "Tests of the touched packages, the test-only-SPI ones included", conclusion: "success" }] });
  const oldRun = { get: async () => ({ workflow_runs: [macRun(10)] }), all: async () => [legacy] };
  assert.equal((await reused(oldRun, REPO, 7, H, "99", false, "pull_request", "1", mainBase, ["desktop/native/Package.swift"], request)).id, 10);
  await check(macRun(10), hosted({ proof: null }), true);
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
    await assert.rejects(doneBy(gh, REPO, 7, H, "99", false, mainBase, false, [source], request, "pull_request"), /has not succeeded/);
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
    return doneBy(gh, REPO, 7, H, "99", captures, mainBase, false, [], captures ? pictures : request);
  };
  const green = [macRun(5), [build()]];
  assert.deepEqual(await done([green]), { id: 5 });
  assert.equal(await done([[macRun(5), [build("success", { base: `parent:${OLD}` })]]]), null, "the same SHA on a different target");
  assert.equal(await done([[macRun(5, { display_title: `mac pr #8 @ ${H}` }), [build()]]]), null, "another pull request");
  assert.equal(await done([[macRun(5, { head_sha: OLD }), [build()]]]), null, "another head");
  await assert.rejects(done([green, [macRun(6, { conclusion: "failure" }), [build("failure")]]]), /run 6 .*nothing is built again/, "never past a newer failure");
  await assert.rejects(done([green, [macRun(6, { status: "in_progress", conclusion: null }), [build(null, { status: "in_progress" })]]]), /run 6 /, "a newer build still runs");
  assert.deepEqual(await done([green, [macRun(6), [{ name: "plan", conclusion: "success" }]]]), { id: 5 }, "a newer run that did nothing is passed over");
  const made = [macRun(4), [build("success", { proof: pictures, steps: [...captureSteps, recorded(CAPTURES_DONE_STEP)] })]];
  assert.deepEqual(await done([made], true), { id: 4, made: true });
  assert.equal(await done([made, green], true), null, "a different request ends the search");
  await assert.rejects(done([made, [macRun(6, { conclusion: "failure" }), [build("failure", { proof: pictures })]]], true), /run 6 /);
  assert.equal(await done([[macRun(4), [build("failure")]], green], true), null, "an older failure under a green build is not reused");
});

// A draft created with the label "pictures" gives "opened" and "labeled": two runs of one head, in either order. The one
// that plans second (99) sees the other, whose id is higher or lower than its own.
test("point 7: one head, one Mac job, whichever of its two events came first", async () => {
  const second = (otherId, job, captures) => {
    const gh = { get: async () => ({ workflow_runs: [macRun(otherId), macRun(99)] }), all: async () => [job] };
    return doneBy(gh, REPO, 7, H, "99", captures, mainBase, false, [], captures ? pictures : request);
  };
  for (const otherId of [5, 500]) {
    for (const captures of [false, true]) {
      const proof = captures ? pictures : request;
      await assert.rejects(second(otherId, build(null, { proof, status: "in_progress" }), captures), /nothing is built again/, "first still runs");
      await assert.rejects(second(otherId, build("failure", { proof }), captures), /nothing is built again/, "first failed: stays red");
      const tried = build("success", { proof, steps: captures ? captureSteps : [] });
      assert.deepEqual(await second(otherId, tried, captures), captures ? { id: otherId, made: false } : { id: otherId });
    }
    assert.equal(await second(otherId, build(), true), null, "no build of this head was asked for captures");
  }
  const gh = { get: async () => ({ workflow_runs: [macRun(5)] }), all: async () => [build()] };
  const start = (event, attempt) => reused(gh, REPO, 7, H, "99", false, event, attempt, mainBase, [], request);
  assert.deepEqual(await start("pull_request", "1"), { id: 5 });
  assert.equal(await start("pull_request", "2"), null, "a re-run of a run that built builds again");
  assert.equal(await start("workflow_dispatch", "1"), null, "unknown arrival time builds again");
  const workflow = readFileSync(new URL("../../.github/workflows/mac-compile-pr-job.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes(`- name: ${CAPTURES_TRIED_STEP}\n`), "the planner knows the step by this name");
});

const dispatch = "workflow_dispatch";
const time = second => `2026-12-30T02:19:${second}Z`;
const declaration = "Design-captures: a, b";
const readDeclaration = { ...recorded("Read the Design-captures declaration"), started_at: time("08") };
const unchanged = { headRefOid: H, body: declaration, lastEditedAt: null };
const bodyHistory = pullRequest => async () => ({ repository: { pullRequest } });

test("#4220: ready_for_review retains the exact build for PR and merge group admission", async () => {
  const queueRuns = R.QUEUE_WORKFLOWS.map(path => ({ ...ci, path, workflow_id: path, event: "merge_group",
    head_branch: `gh-readonly-queue/main/pr-7-${OLD}`, pull_requests: [] }));
  for (const legacy of [true, false]) {
    for (const captures of [false, true]) {
      const proof = captures ? pictures : request;
      const steps = captures ? [readDeclaration, ...(legacy ? [recorded(CAPTURES_TRIED_STEP)] : captureSteps),
        recorded(CAPTURES_DONE_STEP)] : [];
      const job = build("success", { proof: legacy ? null : proof, steps });
      const runs = [macRun(99), macRun(10)];
      const gh = {
        get: async () => ({ workflow_runs: runs }),
        all: async path => path.includes("/99/") ? [{ name: "mac / build", conclusion: "skipped" }] : [job],
        graphql: bodyHistory(unchanged),
      };
      const reusedBuild = await reused(gh, REPO, 7, H, "99", captures, "pull_request", "1", mainBase, [], proof);
      assert.equal(reusedBuild?.id, 10);
      if (captures) assert.equal(reusedBuild.made, true);
      const macBuild = await R.newestMacBuild(runs, run => gh.all(`/runs/${run.id}/jobs`));
      assert.equal(macBuild.run.id, 10);
      const result = evaluate({ runs: [ci, ...runs], macBuild, body: captures ? declaration : "" });
      assert.equal(result.state, R.SUCCESS, result.why);
      const group = R.evaluateGroup({ steps: [{ pr: 7, sha: H, prResult: result, mergeProof: { ok: true } }], queueRuns });
      assert.equal(group.state, R.SUCCESS, group.why);
    }
  }
});

function overlap({ first = "pull_request", second = dispatch, asked = time("10"), attempt = "1",
  prior = {}, job = build(), proof = request, base = mainBase, extra = [], jobs = [], live = unchanged } = {}) {
  const previous = macRun(10, { event: first, created_at: time("05"), updated_at: time("50"), ...prior });
  const current = macRun(99, { event: second, created_at: asked, run_started_at: time("45"), status: "in_progress", conclusion: null });
  const gh = {
    graphql: bodyHistory(live),
    get: async () => ({ workflow_runs: [current, previous, ...extra] }),
    all: async path => path.includes("/10/") ? [{ completed_at: time("30"), ...job }, ...jobs] : [build()],
  };
  return reused(gh, REPO, 7, H, "99", proof !== request, second, attempt, base, [], proof);
}

test("#4220: legacy proof is for PR events only, with no reuse past a failure or a corrected declaration", async () => {
  const old = build("success", { proof: null });
  const partial = build("success", { proof: null, steps: [readDeclaration, recorded(CAPTURES_TRIED_STEP)] });
  for (const job of [old, partial]) {
    const proof = job === old ? request : pictures;
    assert.equal(await overlap({ first: dispatch, job, proof }), null, "two manual requests");
    assert.equal(await overlap({ job, proof }), null, "a manual request after a PR event");
    for (const conclusion of ["failure", "cancelled"]) {
      await assert.rejects(overlap({ second: "pull_request", proof, job: { ...job, conclusion },
        prior: { conclusion }, extra: [macRun(5)] }), /run 10 .*has not succeeded/);
    }
  }
  const ready = { second: "pull_request", job: partial, proof: pictures };
  assert.deepEqual(await overlap(ready), { id: 10, made: false });
  const report = { id: 101, name: "design captures (report only)", run_attempt: 1, conclusion: "failure" };
  assert.deepEqual(await overlap({ ...ready, jobs: [report] }), { id: 10, made: false, reportId: 101 });
  assert.equal(await overlap({ ...ready, jobs: [{ ...report, conclusion: "success" }] }), null);
  assert.deepEqual(await overlap({ ...ready, live: { ...unchanged, lastEditedAt: time("07") } }), { id: 10, made: false });
  assert.equal(await overlap({ ...ready, live: { ...unchanged, lastEditedAt: time("12") } }), null);
  assert.equal(await overlap({ ...ready, live: { ...unchanged, lastEditedAt: time("08") } }), null);
  assert.equal(await overlap({ ...ready, live: null }), null);
  assert.equal(await overlap({ ...ready, live: { ...unchanged, headRefOid: OLD } }), null);
  assert.equal(await overlap({ ...ready, job: build("success", { proof: null, steps: [recorded(CAPTURES_TRIED_STEP)] }) }), null);
  assert.equal(await overlap({ ...ready, live: { ...unchanged, body: "Design-captures: c" } }), null);
  assert.equal(await overlap({ ...ready, job: old }), null, "new captures");
  assert.equal(await overlap({ ...ready, base: `parent:${OLD}` }), null);
  assert.equal(await overlap({ ...ready, job: build("success", { proof: null, steps: [recorded("Mac request ")] }) }), null);
  assert.equal(await overlap({ ...ready, job: build("success", { proof: null, steps: captureSteps }) }), null);
});

test("#4215: submission during the first run counts even when the plan starts much later", async () => {
  for (const [first, second] of [["pull_request", dispatch], [dispatch, "pull_request"], [dispatch, dispatch]]) {
    assert.deepEqual(await overlap({ first, second }), { id: 10 });
    assert.deepEqual(await overlap({ first, second, asked: time("05") }), { id: 10 }, "simultaneous requests");
  }
  for (const asked of [time("30"), time("31"), undefined, "unknown"]) {
    assert.equal(await overlap({ asked: asked ?? null }), null, "completion tie, retry or unknown timing");
  }
  assert.deepEqual(await overlap({ asked: time("31"), jobs: [{ name: "mac pr result", status: "completed", completed_at: time("40") }] }), { id: 10 });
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
  assert.equal(await overlap({ job: build("cancelled", { steps: [], proof: "unknown" }), extra: [macRun(5)] }), null);
  for (const unavailable of ["get", "all"]) {
    const gh = {
      get: async () => ({ workflow_runs: [macRun(10), macRun(99, { event: dispatch })] }),
      all: async () => [build()],
      [unavailable]: async () => { throw new Error("unavailable"); },
    };
    assert.equal(await reused(gh, REPO, 7, H, "99", false, dispatch, "1", mainBase, [], request), null);
  }
});

test("#4215: the exact package plan, comparison and live capture declaration must match", async () => {
  const job = build("success", { proof: pictures, steps: captureSteps });
  assert.deepEqual(await overlap({ job, proof: pictures }), { id: 10, made: false });
  assert.equal(await overlap({ job, proof: pictures, asked: time("40") }), null, "retry partial pictures");
  for (const body of ["Design-captures: a, c", "Design-captures: a, b, c", "Design-captures: a", ""]) {
    assert.equal(await overlap({ job, proof: macRequest("packages", true, body) }), null);
  }
  assert.equal(await overlap({ job }), null, "build only");
  assert.equal(await overlap({ proof: pictures }), null, "new capture");
  assert.equal(await overlap({ job, proof: macRequest("other packages", true, "Design-captures: a, b") }), null);
  for (const base of [`parent:${OLD}`, `main:${H}`]) assert.equal(await overlap({ job, proof: pictures, base }), null);
  for (const steps of [[recorded(CAPTURES_TRIED_STEP)], [...captureSteps, recorded("Mac capture request other")]]) {
    assert.equal(await overlap({ job: build("success", { proof: pictures, steps }), proof: pictures }), null);
  }
  assert.equal(await overlap({ job: build("success", { proof: "unknown" }) }), null);
  assert.equal(await overlap({ job: { ...build(), steps: build().steps.filter(s => s.name !== "Build") } }), null);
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
  assert.equal(await reused(gh, REPO, 7, head, "10", false, "pull_request", "2", `main:${base}`, [], request), null, "nothing to take over");
  assert.equal(decide({ pr: pull("main"), paths: ["desktop/native/Package.swift"], registry: { surfaces: [] }, event: "pull_request" }).mac, true);
});

// The reviewer's sequence: A fails, B refuses, A is re-run and green, B is re-run and green; the gate reads B.
test("B2: the action a refused run names turns the gate green", async () => {
  const jobs = { 10: [build("failure")], 11: [{ name: "plan", conclusion: "failure" }] };
  const gh = { get: async () => ({ workflow_runs: [macRun(10), macRun(11)] }), all: async (path) => jobs[/runs\/(\d+)\//.exec(path)[1]] };
  const start = (id, attempt) => reused(gh, REPO, 7, H, String(id), false, "pull_request", attempt, mainBase, [], request);
  await assert.rejects(start(11, "1"), /re-run this run once run 10 has succeeded, or push/);
  assert.equal(await start(11, "2"), null, "while the head is still red, a re-run of B builds");
  assert.equal(await start(10, "2"), null, "A built, so its re-run builds again");
  jobs[10] = [build()];
  const gate = async (b) => {
    const runs = [macRun(10), macRun(11, { conclusion: b })];
    return evaluate({ runs: [ci, ...runs], macBuild: await R.newestMacBuild([...runs].reverse(), async (r) => jobs[r.id]) });
  };
  assert.equal((await gate("failure")).state, R.FAILURE);
  assert.deepEqual(await start(11, "2"), { id: 10 }, "B takes over the green build, no third Mac job");
  assert.equal((await gate("success")).state, R.SUCCESS);
});
