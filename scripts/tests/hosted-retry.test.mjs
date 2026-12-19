// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import fixtures from "./fixtures/hosted-not-acquired.json" with { type: "json" };
import { client } from "../merge-gates/github.mjs";
import { capacityNotes, readCapacityOnly, isCapacityMiss, readHostedRetry, HOSTED_RETRY_WORKFLOWS } from "../merge-gates/hosted-retry.mjs";
import { ciState, queueCommitState, QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";
import { main } from "../rerun-once.mjs";
import { judgeTrain, POLICY } from "../train/train.mjs";

const REPO = "modelplan/modelplan";
const prHead = { event: "pull_request", head_branch: "fixture/branch", pull_requests: [],
  head_repository: { owner: { login: "modelplan" }, full_name: REPO } };
const env = { GITHUB_REPOSITORY: REPO, RUN_ID: String(fixtures.desktop.job.run_id) };
const desktopRun = (overrides = {}) => ({
  id: fixtures.desktop.job.run_id, workflow_id: 1, check_suite_id: 2, name: "desktop",
  path: ".github/workflows/desktop.yml", status: "completed", conclusion: "failure", run_attempt: 1,
  created_at: "2026-12-16T22:32:37Z", updated_at: "2026-12-16T23:00:23Z",
  head_sha: fixtures.desktop.job.head_sha, head_repository: { full_name: REPO },
  html_url: `https://github.com/${REPO}/actions/runs/${fixtures.desktop.job.run_id}`, ...overrides,
});

function worker(run, attempts, prs = [], replacements = []) {
  let current = run;
  let clock = Date.parse(run.updated_at);
  const posts = [], issues = [], waits = [];
  const gh = {
    async get(path) {
      if (path === `/actions/runs/${run.id}`) return current;
      const id = Number(path.split("/")[2]);
      return Object.values(fixtures).find((x) => x.job.id === id)?.annotations ?? [];
    },
    async runJobs({ id, run_attempt }) { return id === run.id ? attempts[run_attempt] : []; },
    async all(path) {
      if (path.startsWith("/pulls?")) return prs;
      if (path.startsWith(`/actions/workflows/${run.workflow_id}/runs?`)) return replacements;
      assert.match(path, /^\/issues\?/);
      return issues;
    },
    async post(path, body) {
      posts.push(path);
      if (path === "/issues") issues.push({ ...body, user: { id: 41898282 } });
    },
  };
  const io = { gh, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; }, readLog: async () => "" };
  return { gh, io, posts, issues, waits, move: (r) => { current = r; } };
}

test("hosted acquisition miss keeps the PR and merge group pending beyond the ordinary retry grace", async () => {
  const { job } = fixtures.desktop;
  const run = desktopRun({ jobs: [job], event: "merge_group", head_branch: "gh-readonly-queue/main/pr-1896-aaa" });
  const { gh } = worker(run);
  const now = Date.parse(run.updated_at) + 3 * 60 * 60_000;
  await readHostedRetry(gh, run, now);
  assert.deepEqual(ciState([run], [], { required: [], now }), {
    state: "pending", why: "waiting for a hosted Mac: desktop", info: null, checksInProgress: true,
  });
  const check = { id: job.id, check_suite: { id: run.check_suite_id }, status: job.status, conclusion: job.conclusion };
  const green = QUEUE_WORKFLOWS.filter((path) => path !== run.path).map((path, i) => ({
    ...run, id: i + 10, workflow_id: i + 10, check_suite_id: i + 10, path, conclusion: "success",
    hostedCapacityOnly: false, jobs: [],
  }));
  const group = queueCommitState({ queueRuns: [run, ...green], queueCheckRuns: [check], now });
  assert.equal(group.state, "pending");
  assert.match(group.why, /waiting for a hosted Mac/);
  const expired = queueCommitState({ queueRuns: [run, ...green], queueCheckRuns: [check], now: now + 60 * 60_000 });
  assert.equal(expired.state, "failure");
  assert.match(expired.why, /hosted Mac infrastructure.*time limit reached/);
});

test("hosted acquisition classification requires zero steps, no runner and the exact annotation", async () => {
  const { job } = fixtures.desktop;
  const { gh } = worker(desktopRun());
  const notes = await capacityNotes(gh, [job, fixtures.smoke.job]);
  assert.equal(isCapacityMiss(fixtures.smoke.job, notes), true);
  assert.equal(isCapacityMiss({ ...job, runner_id: fixtures.ran.job.runner_id }, notes), false);
  assert.equal(isCapacityMiss({ ...job, steps: fixtures.ran.job.steps.slice(0, 1) }, notes), false);
  assert.equal(isCapacityMiss(job, new Set()), false);
  assert.equal(await readCapacityOnly(gh, [job, fixtures.ran.job]), false);
});

test("hosted acquisition misses back off for two and four minutes on consecutive desktop attempts", async () => {
  for (const [n, fixture] of [[1, fixtures.desktop], [2, fixtures.desktopAgain]]) {
    const run = desktopRun({ run_attempt: n, updated_at: fixture.job.completed_at });
    const { io, posts, waits } = worker(run, { [n]: [fixture.job] });
    await main(env, io);
    assert.deepEqual(waits, [n * 120_000]);
    assert.deepEqual(posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);
  }
});

test("the existing worker retries the PR-only compile smoke when its hosted Mac was never assigned", async () => {
  const { job } = fixtures.smoke;
  const run = desktopRun({ ...prHead, id: job.run_id, path: ".github/workflows/mac-compile-runner-smoke.yml", head_sha: job.head_sha });
  const { io, posts } = worker(run, { 1: [job] }, [{ number: 12, draft: false, head: { sha: job.head_sha } }]);
  await main({ ...env, RUN_ID: String(job.run_id) }, io);
  assert.deepEqual(posts, [`/actions/runs/${job.run_id}/rerun-failed-jobs`]);
});

test("#2247: the retry worker retries a cancelled updater compile despite an older green run", async () => {
  const { job } = fixtures.smoke;
  const run = desktopRun({ ...prHead, id: job.run_id, path: ".github/workflows/macos-updater-compile.yml",
    head_sha: job.head_sha, conclusion: "cancelled" });
  const green = { ...run, id: run.id - 1, conclusion: "success" };
  const live = [{ number: 12, draft: false, head: { sha: run.head_sha } }];
  const { io, posts } = worker(run, { 1: [job] }, live, [green]);
  await main({ ...env, RUN_ID: String(run.id) }, io);
  assert.deepEqual(posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);
});

test("hosted misses leave one real-failure retry available after two capacity attempts", async () => {
  const run = desktopRun({ run_attempt: 3 });
  const attempts = { 1: [fixtures.desktop.job], 2: [fixtures.desktopAgain.job], 3: [fixtures.ran.job], 4: [fixtures.ran.job] };
  const w = worker(run, attempts);
  await main(env, w.io);
  assert.deepEqual(w.posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);
  assert.deepEqual(w.waits, []);
  w.move({ ...run, run_attempt: 4 });
  await main(env, w.io);
  assert.equal(w.posts.length, 1);
});

test("six misses terminate the gate and emit one coordinator incident across replays", async () => {
  const run = desktopRun({ run_attempt: 6 });
  const { gh, io, issues, posts, waits } = worker(run, { 6: [fixtures.desktop.job] });
  await main(env, io);
  issues[0].state = "closed";
  await main(env, io);
  assert.equal(issues.length, 1);
  assert.deepEqual(posts, ["/issues"]);
  assert.deepEqual(waits, []);
  const evidence = { ...run, jobs: [fixtures.desktop.job] };
  await readHostedRetry(gh, evidence, io.now());
  assert.match(ciState([evidence], [], { required: [], now: io.now() }).why, /hosted Mac infrastructure.*attempt limit reached/);
});

test("the gate enforces expiry and rejects impossible retries independently of the worker", async () => {
  const older = desktopRun({ jobs: [fixtures.desktop.job] });
  const expired = Date.parse(older.created_at) + 4 * 60 * 60_000;
  await readHostedRetry(worker(older).gh, older, expired);
  assert.match(ciState([older], [], { required: [], now: expired }).why, /hosted Mac infrastructure.*time limit reached/);
  const invalid = { ...older, updated_at: null };
  assert.match(ciState([invalid], [], { required: [], now: expired - 1 }).why, /hosted Mac infrastructure.*retry unavailable/);

  const run = desktopRun({ run_attempt: 2, updated_at: "2026-12-17T02:31:37Z" });
  const { gh, io, posts, waits } = worker(run, { 2: [fixtures.desktopAgain.job] });
  await main(env, io);
  assert.deepEqual(waits, []);
  assert.deepEqual(posts, ["/issues"]);
  const evidence = { ...run, jobs: [fixtures.desktopAgain.job] };
  await readHostedRetry(gh, evidence, io.now());
  assert.match(ciState([evidence], [], { required: [], now: io.now() }).why, /hosted Mac infrastructure.*next retry falls outside/);
});

test("hosted retry rechecks the attempt after the pause and leaves a manually advanced run alone", async () => {
  const run = desktopRun();
  const w = worker(run, { 1: [fixtures.desktop.job] });
  await main(env, { ...w.io, sleep: async () => w.move({ ...run, run_attempt: 2, status: "in_progress" }) });
  assert.deepEqual(w.posts, []);
});

test("hosted retry leaves a superseded PR head alone after the backoff", async () => {
  const run = desktopRun(prHead);
  const { io, posts, waits } = worker(run, { 1: [fixtures.desktop.job] });
  await main(env, io);
  assert.deepEqual(waits, [120_000]);
  assert.deepEqual(posts, []);
});

test("a newer eligible run on the same PR head prevents an older rerun after backoff", async () => {
  const run = desktopRun({ ...prHead, path: ".github/workflows/repo-checks.yml" });
  const live = [{ number: 12, draft: false, head: { sha: run.head_sha } }];
  const replacement = { ...run, id: run.id + 1, status: "queued", conclusion: null };
  const newer = [];
  const w = worker(run, { 1: [fixtures.desktop.job] }, live, newer);
  await main(env, { ...w.io, sleep: async () => { newer.push(replacement); } });
  assert.deepEqual(w.posts, []);

  const outOfScope = [
    { ...replacement, workflow_id: 2 },
    { ...replacement, pull_requests: [{ number: 13 }] },
    { ...replacement, status: "completed", conclusion: "action_required" },
  ];
  const control = worker(run, { 1: [fixtures.desktop.job] }, live, outOfScope);
  await main(env, control.io);
  assert.deepEqual(control.posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);

  const cancelled = worker(run, { 1: [fixtures.desktop.job] }, live, [{ ...replacement, status: "completed", conclusion: "cancelled" }]);
  await main(env, cancelled.io);
  assert.deepEqual(cancelled.posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);

  const confirmed = worker({ ...run, conclusion: "cancelled" }, { 1: [fixtures.desktop.job] }, live, [
    { ...run, id: run.id - 1, conclusion: "success" },
  ]);
  await main(env, confirmed.io);
  assert.deepEqual(confirmed.posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);

  const group = desktopRun({ event: "merge_group", head_branch: "gh-readonly-queue/main/pr-12-fixture" });
  const groupDuplicate = { ...group, id: group.id + 1, conclusion: "cancelled" };
  const groupWorker = worker(group, { 1: [fixtures.desktop.job] }, [], [groupDuplicate]);
  await main(env, groupWorker.io);
  assert.deepEqual(groupWorker.posts, [`/actions/runs/${group.id}/rerun-failed-jobs`]);
});

test("a newer desktop dispatch supersedes only the same branch dispatch scope", async () => {
  const run = desktopRun({ event: "workflow_dispatch", head_branch: "fixture/branch" });
  const newer = { ...run, id: run.id + 1, status: "in_progress", conclusion: null };
  const w = worker(run, { 1: [fixtures.desktop.job] }, [], [newer]);
  await main(env, w.io);
  assert.deepEqual(w.posts, []);
  const control = worker(run, { 1: [fixtures.desktop.job] }, [], [{ ...newer, head_branch: "fixture/other" }]);
  await main(env, control.io);
  assert.deepEqual(control.posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);
});

for (const code of [403, 502]) {
  test(`HTTP ${code} on a capacity rerun records one incident and ends the gate wait`, async (t) => {
    const run = desktopRun({ jobs: [fixtures.desktop.job] });
    const w = worker(run, { 1: run.jobs });
    const rerun = `/actions/runs/${run.id}/rerun-failed-jobs`;
    let requests = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(new URL(url).pathname, `/repos/${REPO}${rerun}`);
      assert.equal(options.method, "POST");
      requests++;
      return new Response("fixture rejection", { status: code });
    });
    const api = client({ repo: REPO });
    const post = w.gh.post;
    w.gh.post = (path, body, options) => path === rerun ? api.post(path, body, options) : post(path, body);
    await main(env, w.io);
    await main(env, w.io);
    assert.equal(requests, code === 502 ? 3 : 1);
    assert.deepEqual(w.posts, ["/issues"]);
    assert.match(w.issues[0].body, new RegExp(`HTTP ${code}`));
    const evidence = { ...run };
    await readHostedRetry(w.gh, evidence, w.io.now());
    const result = ciState([evidence], [], { required: [], now: w.io.now() });
    assert.equal(result.state, "failure");
    assert.match(result.why, /hosted Mac infrastructure.*automatic retry stopped/);
    w.issues[0].user.id = 1;
    await readHostedRetry(w.gh, evidence, w.io.now());
    assert.equal(ciState([evidence], [], { required: [], now: w.io.now() }).state, "pending");
  });
}

for (const path of HOSTED_RETRY_WORKFLOWS) {
  test(`${path} gives a recorded step failure one ordinary retry with or without prior capacity misses`, async () => {
    for (const n of [1, 2]) {
      const run = desktopRun({ ...prHead, path, run_attempt: n });
      const failed = [fixtures.ran.job];
      const attempts = { 1: [fixtures.smoke.job], [n]: failed, [n + 1]: failed };
      const w = worker(run, attempts, [{ number: 12, draft: false, head: { sha: run.head_sha } }]);
      const evidence = { ...run, jobs: failed };
      const gate = (r, now = w.io.now()) => ciState([r], [], { required: [], now });
      await readHostedRetry(w.gh, evidence, w.io.now());
      assert.match(gate(evidence).why, /one automatic retry pending/);
      assert.equal(gate(evidence, w.io.now() + 10 * 60_000).state, "failure");
      await main(env, w.io);
      assert.deepEqual(w.posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);
      const retry = { ...run, run_attempt: n + 1 };
      assert.equal(gate({ ...retry, conclusion: "success" }).state, "success");
      w.move(retry);
      await main(env, w.io);
      assert.equal(w.posts.length, 1);
      const retryEvidence = { ...retry, jobs: failed };
      await readHostedRetry(w.gh, retryEvidence, w.io.now());
      assert.equal(gate(retryEvidence).state, "failure");
    }
  });
}

test("historical attempts do not prevent an exempt hosted leg from passing current-attempt confirmation", async (t) => {
  const run = desktopRun({ run_attempt: 2 });
  const hosted = { ...fixtures.ran.job, name: "app-smoke", runner_group_name: "GitHub Actions" };
  const linux = { ...hosted, id: 8110, name: "linux", conclusion: "success", labels: ["ubuntu-latest"] };
  let current = run;
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/attempts/1/jobs")) return Response.json({ jobs: [fixtures.desktop.job] });
    if (path.endsWith("/attempts/2/jobs")) return Response.json({ jobs: [hosted, linux] });
    if (path.endsWith("/annotations")) return Response.json(fixtures.desktop.annotations);
    if (path.endsWith("/actions/runs")) return Response.json({ workflow_runs: [current] });
    assert.fail(`unexpected read ${path}`);
  });
  const gh = client({ repo: REPO });
  const evidence = { ...run, jobs: await gh.runJobs(run) };
  await readHostedRetry(gh, evidence, Date.parse(run.updated_at));
  assert.equal(evidence.firstRealAttempt, true);
  assert.equal(ciState([evidence], [], { required: [], hosted: true, now: Date.parse(run.updated_at) }).state, "success");
  assert.deepEqual(await gh.confirmJobAttempts(), []);
  await gh.runJobs(run);
  current = { ...run, status: "in_progress", run_attempt: 3 };
  assert.deepEqual(await gh.confirmJobAttempts(), [{ run: run.id, attempt: 2, now: 3, status: "in_progress" }]);
});

test("hosted repo checks run the hosted retry test file", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/repo-checks.yml", import.meta.url), "utf8");
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /name: "source-policy: hosted retry tests"\n\s+if: \$\{\{ !cancelled\(\) \}\}\n\s+run: node --test scripts\/tests\/hosted-retry\.test\.mjs/);
});

test("main train recognizes a real hosted acquisition miss even when no Mac leg started", async () => {
  const { job } = fixtures.train;
  const run = { ...desktopRun({ id: job.run_id, run_attempt: job.run_attempt }), path: POLICY.workflow,
    head_sha: job.head_sha, head_branch: "main", event: "push", conclusion: "cancelled" };
  const { gh } = worker(run);
  const plan = { name: POLICY.planJob, status: "completed", conclusion: "success" };
  const v = await judgeTrain(gh, { run, jobs: [plan, job], sha: job.head_sha, policy: POLICY });
  assert.equal(v.failed.find((f) => f.key === "u7-credential-agent:fake-contract")?.cls, "not-acquired");
});
