// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import fixtures from "./fixtures/hosted-not-acquired.json" with { type: "json" };
import { capacityNotes, readCapacityOnly, isCapacityMiss } from "../merge-gates/hosted-retry.mjs";
import { ciState, queueCommitState, QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";
import { main } from "../rerun-once.mjs";
import { judgeTrain, POLICY } from "../train/train.mjs";

const REPO = "modelplan/modelplan";
const env = { GITHUB_REPOSITORY: REPO, RUN_ID: String(fixtures.desktop.job.run_id) };
const desktopRun = (overrides = {}) => ({
  id: fixtures.desktop.job.run_id, workflow_id: 1, check_suite_id: 2, name: "desktop",
  path: ".github/workflows/desktop.yml", status: "completed", conclusion: "failure", run_attempt: 1,
  created_at: "2026-12-16T22:32:37Z", updated_at: "2026-12-16T23:00:23Z",
  head_sha: fixtures.desktop.job.head_sha, head_repository: { full_name: REPO },
  html_url: `https://github.com/${REPO}/actions/runs/${fixtures.desktop.job.run_id}`, ...overrides,
});

function worker(run, attempts, prs = []) {
  let current = run;
  let clock = Date.parse(run.updated_at);
  const posts = [], issues = [], waits = [];
  const gh = {
    async get(path) {
      if (path === `/actions/runs/${run.id}`) return current;
      const id = Number(path.split("/")[2]);
      return Object.values(fixtures).find((x) => x.job.id === id)?.annotations ?? [];
    },
    async runJobs({ run_attempt }) { return attempts[run_attempt]; },
    async all(path) { if (path.startsWith("/pulls?")) return prs; assert.match(path, /^\/issues\?/); return issues; },
    async post(path, body) {
      posts.push(path);
      if (path === "/issues") issues.push(body);
    },
  };
  const io = { gh, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; }, readLog: async () => "" };
  return { gh, io, posts, issues, waits, move: (r) => { current = r; } };
}

test("hosted acquisition miss keeps the PR and merge group pending beyond the ordinary retry grace", async () => {
  const { job } = fixtures.desktop;
  const run = desktopRun({ jobs: [job], event: "merge_group", head_branch: "gh-readonly-queue/main/pr-1896-aaa" });
  const { gh } = worker(run);
  run.hostedCapacityOnly = await readCapacityOnly(gh, run.jobs);
  const now = Date.parse(run.updated_at) + 3 * 60 * 60_000;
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
  const run = desktopRun({ id: job.run_id, path: ".github/workflows/mac-compile-runner-smoke.yml",
    event: "pull_request", head_sha: job.head_sha, head_branch: "codex/gate-1946-1951",
    head_repository: { owner: { login: "modelplan" } } });
  const { io, posts } = worker(run, { 1: [job] }, [{ draft: false, head: { sha: job.head_sha } }]);
  await main({ ...env, RUN_ID: String(job.run_id) }, io);
  assert.deepEqual(posts, [`/actions/runs/${job.run_id}/rerun-failed-jobs`]);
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

test("hosted retry emits one coordinator incident after six attempts even when the event is replayed", async () => {
  const run = desktopRun({ run_attempt: 6 });
  const { io, issues, posts, waits } = worker(run, { 6: [fixtures.desktop.job] });
  await main(env, io);
  await main(env, io);
  assert.equal(issues.length, 1);
  assert.deepEqual(posts, ["/issues"]);
  assert.deepEqual(waits, []);
});

test("hosted retry stops at four hours when the next backoff would exceed the time budget", async () => {
  const run = desktopRun({ run_attempt: 2, updated_at: "2026-12-17T02:31:37Z" });
  const { io, posts, waits } = worker(run, { 2: [fixtures.desktopAgain.job] });
  await main(env, io);
  assert.deepEqual(waits, [60_000]);
  assert.deepEqual(posts, ["/issues"]);
});

test("hosted retry rechecks the attempt after the pause and leaves a manually advanced run alone", async () => {
  const run = desktopRun();
  const w = worker(run, { 1: [fixtures.desktop.job] });
  await main(env, { ...w.io, sleep: async () => w.move({ ...run, run_attempt: 2, status: "in_progress" }) });
  assert.deepEqual(w.posts, []);
});

test("hosted retry leaves a superseded PR head alone after the backoff", async () => {
  const run = desktopRun({ event: "pull_request", head_branch: "claude/te-models-prototype",
    head_repository: { owner: { login: "modelplan" } } });
  const { io, posts, waits } = worker(run, { 1: [fixtures.desktop.job] });
  await main(env, io);
  assert.deepEqual(waits, [120_000]);
  assert.deepEqual(posts, []);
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
