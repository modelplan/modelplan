// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import fixtures from "./fixtures/hosted-not-acquired.json" with { type: "json" };
import macPrJobs from "./fixtures/mac-pr-jobs-51661060813.json" with { type: "json" };
import { client } from "../merge-gates/github.mjs";
import { NOT_ACQUIRED, capacityNotes, readCapacityOnly, isCapacityMiss, readHostedRetry, hostedRetryStop, HOSTED_RETRY_WORKFLOWS } from "../merge-gates/hosted-retry.mjs";
import { ciState, queueCommitState, QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";
import { main } from "../rerun-once.mjs";
import { judgeTrain, POLICY } from "../train/train.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

for (const [workflow, job, entry] of [
  ["merge-gates", "gates", "evaluate"],
  ["desktop", "gui-defer", "gui-defer"],
]) {
  test(`${workflow}: ${entry} loads from the production sparse checkout`, (t) => {
    const root = new URL("../../", import.meta.url);
    const source = readFileSync(new URL(`.github/workflows/${workflow}.yml`, root), "utf8");
    const { doc, error } = parseWorkflowYaml(source);
    assert.ok(doc, error ?? "workflow YAML parser unavailable");
    const paths = doc.jobs[job].steps.find((step) => step.with?.["sparse-checkout"])
      .with["sparse-checkout"].trim().split(/\s+/);
    const dir = mkdtempSync(join(tmpdir(), "hosted-retry-sparse-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // Cone mode includes descendants of selected directories and files in their ancestors.
    const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
    for (const file of files) {
      const parent = dirname(file);
      if (parent !== "." && !paths.some((path) => file.startsWith(path + "/") || path.startsWith(parent + "/"))) continue;
      mkdirSync(join(dir, parent), { recursive: true });
      cpSync(new URL(file, root), join(dir, file));
    }
    assert.equal(existsSync(join(dir, "scripts/train")), false);

    // The evaluator's invalid-group path ends before any API calls.
    const event = join(dir, "event.json");
    writeFileSync(event, JSON.stringify({ inputs: { group_sha: "invalid" } }));
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval",
      `await import("./scripts/merge-gates/${entry}.mjs")`], {
      cwd: dir, env: { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_EVENT_PATH: event },
      encoding: "utf8", timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    if (entry === "evaluate") assert.match(result.stdout, /invalid group SHA/);
  });
}

test("#2844: post-merge loads from the production sparse checkout", (t) => {
  const root = new URL("../../", import.meta.url);
  const { doc } = parseWorkflowYaml(readFileSync(new URL(".github/workflows/post-merge-hosted.yml", root), "utf8"));
  assert.ok(doc, "workflow YAML parser unavailable");
  const paths = doc.jobs.report.steps.find((step) => step.with?.["sparse-checkout"]).with["sparse-checkout"].trim().split(/\s+/);
  const dir = mkdtempSync(join(tmpdir(), "post-merge-sparse-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of paths) cpSync(new URL(path, root), join(dir, path), { recursive: true });
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", 'await import("./scripts/merge-gates/post-merge.mjs")'], { cwd: dir, encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
});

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
  const now = Date.parse(run.updated_at) + 100 * 60_000;
  await readHostedRetry(gh, run, now);
  assert.deepEqual(ciState([run], [], { required: [], now }), {
    state: "pending", why: "waiting for a hosted Mac: desktop", info: null, checksInProgress: true,
  });
  const pr = { ...run, ...prHead };
  const threeHoursLater = Date.parse(pr.updated_at) + 3 * 60 * 60_000;
  assert.equal(ciState([pr], [], { required: [], now: threeHoursLater }).state, "pending");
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

test("#2248: five 25-minute misses leave the sixth attempt too late for the merge queue", async () => {
  const start = Date.parse(desktopRun().created_at);
  const minute = (n) => start + n * 60_000;
  const run = desktopRun({ event: "merge_group", head_branch: "gh-readonly-queue/main/pr-12-fixture",
    jobs: [fixtures.desktop.job] });
  // The first four backoffs total 30 minutes. The next 32 would put the retry at minute 187.
  for (const [index, finished] of [25, 52, 81, 114, 155].entries()) {
    run.run_attempt = index + 1;
    run.updated_at = new Date(minute(finished)).toISOString();
    if (finished < 155) assert.equal(hostedRetryStop(run, minute(finished)), null);
  }
  const { gh, io, posts, waits } = worker(run, { 5: run.jobs });
  await readHostedRetry(gh, run, minute(155));
  for (const elapsed of [155, 179]) {
    const verdict = ciState([run], [], { required: [], now: minute(elapsed) });
    assert.equal(verdict.state, "failure");
    assert.match(verdict.why, /hosted Mac infrastructure/);
  }
  await main(env, io);
  assert.deepEqual(waits, []);
  assert.deepEqual(posts, ["/issues"]);
  assert.equal(hostedRetryStop({ ...run, ...prHead }, minute(179)), null);
});

test("#2248: the acquisition window must fit after backoff or a late worker start", () => {
  const run = desktopRun({ event: "merge_group" });
  const start = Date.parse(run.created_at);
  const minute = (n) => start + n * 60_000;
  run.updated_at = new Date(minute(142)).toISOString();
  assert.equal(hostedRetryStop(run, minute(142)), null);
  assert.ok(hostedRetryStop(run, minute(145)));
  run.updated_at = new Date(minute(143)).toISOString();
  assert.ok(hostedRetryStop(run, minute(143)));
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

test("#2293: the retry worker finds a cancelled updater compile beneath a duplicate", async () => {
  const { job } = fixtures.smoke;
  const run = desktopRun({ ...prHead, id: job.run_id, path: ".github/workflows/macos-updater-compile.yml",
    head_sha: job.head_sha, conclusion: "cancelled" });
  const green = { ...run, id: run.id - 1, conclusion: "success" };
  const duplicate = { ...run, id: run.id + 1 };
  const live = [{ number: 12, draft: false, head: { sha: run.head_sha } }];
  const { io, posts } = worker(run, { 1: [job] }, live, [duplicate, green]);
  await main({ ...env, RUN_ID: String(run.id) }, io);
  assert.deepEqual(posts, [`/actions/runs/${run.id}/rerun-failed-jobs`]);
});

test("#2451: the retry worker allows only one attempt after a native smoke acquisition miss", async () => {
  for (const attempt of [1, 2]) {
    const run = desktopRun({ event: "merge_group", head_branch: "gh-readonly-queue/main/pr-12-fixture", run_attempt: attempt });
    const { io, posts } = worker(run, { [attempt]: [{ ...fixtures.desktop.job, name: "native-smoke" }] });
    await main(env, io);
    assert.deepEqual(posts, [attempt === 1 ? `/actions/runs/${run.id}/rerun-failed-jobs` : "/issues"]);
  }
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

for (const seconds of [30, 45]) {
  test(`#2248: a ${seconds}s throttle on both endpoints leaves one rerun and one incident`, async (t) => {
    const start = Date.parse(desktopRun().created_at);
    const run = desktopRun({ event: "merge_group", head_branch: "gh-readonly-queue/main/pr-12-fixture",
      updated_at: new Date(start + 142.5 * 60_000).toISOString() });
    const w = worker(run, { 1: [fixtures.desktop.job] });
    const rerun = `/actions/runs/${run.id}/rerun-failed-jobs`;
    const requests = [];
    const cutoff = start + 144.5 * 60_000;
    const recovery = cutoff + seconds * 1000;
    t.mock.method(Date, "now", w.io.now);
    t.mock.method(globalThis, "fetch", async (url, options) => {
      const path = new URL(url).pathname.slice(`/repos/${REPO}`.length);
      assert.equal(options.method, "POST");
      requests.push({ path, time: w.io.now() });
      if (w.io.now() < recovery)
        return new Response("throttled", { status: 429, headers: { "Retry-After": String(seconds) } });
      assert.equal(path, "/issues");
      w.issues.push({ ...JSON.parse(options.body), user: { id: 41898282 } });
      return new Response("{}", { status: 201 });
    });
    w.gh.post = client({ repo: REPO }).post;
    await main(env, w.io);
    await main(env, w.io);
    assert.deepEqual(requests.filter((r) => r.path === rerun), [{ path: rerun, time: cutoff }]);
    assert.equal(w.issues.length, 1);
    assert.ok(requests.at(-1).time >= recovery);
    assert.match(w.issues[0].body, /HTTP 429/);
    const evidence = { ...run, jobs: [fixtures.desktop.job] };
    await readHostedRetry(w.gh, evidence, w.io.now());
    const verdict = ciState([evidence], [], { required: [], now: w.io.now() });
    assert.equal(verdict.state, "failure");
    assert.match(verdict.why, /hosted Mac infrastructure/);
  });
}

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
  test(`${path} reports a recorded step failure without an acquisition retry`, async () => {
    const run = desktopRun({ ...prHead, path, jobs: [fixtures.ran.job] });
    const w = worker(run, { 1: run.jobs });
    await readHostedRetry(w.gh, run, w.io.now());
    assert.equal(ciState([run], [], { required: [], now: w.io.now() }).state, "failure");
    await main(env, w.io);
    assert.deepEqual(w.posts, []);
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
  assert.equal(ciState([evidence], [], { required: [], hosted: true, now: Date.parse(run.updated_at) }).state, "success");
  assert.deepEqual(await gh.confirmJobAttempts(), []);
  await gh.runJobs(run);
  current = { ...run, status: "in_progress", run_attempt: 3 };
  assert.deepEqual(await gh.confirmJobAttempts(), [{ run: run.id, attempt: 2, now: 3, status: "in_progress" }]);
});

test("hosted repo checks run the hosted retry test file", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/repo-checks.yml", import.meta.url), "utf8");
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /name: "source-policy: hosted retry tests"\n\s+if: \$\{\{ !cancelled\(\) && steps\.proof\.outputs\.reuse != 'true' \}\}\n\s+run: node --test scripts\/tests\/hosted-retry\.test\.mjs/);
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

// Train retries use physical job IDs and immutable attempt records. GitHub creates
// new job IDs on a rerun, while the job names identify the same workflow jobs.
function trainRetryFixture(jobs, { attempt = 1, newer = [], prior = [], head, comparison = "ahead", runFields = {} } = {}) {
  const run = { ...desktopRun(), path: POLICY.workflow, head_branch: "main", event: "push", run_attempt: attempt, ...runFields };
  const records = [...prior, ...jobs];
  const posts = [], logs = [];
  const gh = {
    async all(path) {
      assert.equal(path, "/actions/workflows/train.yml/runs?branch=main");
      return [run, ...newer];
    },
    async runJobs({ id, run_attempt }) { return records.filter((job) => job.run_id === id && job.run_attempt === run_attempt); },
    async get(path) {
      if (path === "/git/ref/heads/main") return { object: { sha: head ?? run.head_sha } };
      if (path === `/compare/${run.head_sha}...${head ?? run.head_sha}`) return { status: comparison };
      const attempts = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?per_page=1$/.exec(path);
      if (attempts) {
        const mine = records.filter((job) => job.run_id === Number(attempts[1]) && job.run_attempt === Number(attempts[2]));
        return { total_count: mine.length, jobs: mine.slice(0, 1) };
      }
      const job = records.find((j) => path === `/check-runs/${j.id}/annotations`);
      assert.ok(job, path);
      return job.annotations ?? fixtures.desktop.annotations;
    },
    async post(path, body, options) {
      assert.deepEqual(body, {});
      assert.deepEqual(options, { retry: false });
      posts.push(path);
    },
  };
  return { run, gh, posts, logs, say: (record) => logs.push(record) };
}

const trainMiss = (overrides = {}) => ({ ...fixtures.desktop.job, ...overrides });

for (const conclusion of ["cancelled", "failure"]) {
  test(`train retries one exact ${conclusion} acquisition miss and defers publication`, async () => {
    const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
    const w = trainRetryFixture([trainMiss({ conclusion })]);
    assert.equal((await retryTrainAcquisition(w)).pending, true);
    assert.deepEqual(w.posts, [`/actions/runs/${w.run.id}/rerun-failed-jobs`]);
    assert.ok(w.logs.some((log) => log.run === w.run.id && log.jobs.includes(fixtures.desktop.job.id)));
  });
}

test("idle train retries only the acquisition miss alongside real failures", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const miss = trainMiss();
  const real = trainMiss({ id: 8200, name: "real failure", conclusion: "failure", steps: fixtures.ran.job.steps });
  const unannotated = trainMiss({ id: 8201, name: "no exact annotation", annotations: [{ message: NOT_ACQUIRED + "." }] });
  const assigned = trainMiss({ id: 8202, name: "runner assigned", runner_id: 42 });
  const failures = [real, unannotated, assigned];
  const mixed = trainRetryFixture([miss, ...failures]);
  assert.equal((await retryTrainAcquisition(mixed)).pending, true);
  assert.deepEqual(mixed.posts, [`/actions/jobs/${miss.id}/rerun`]);
  const newer = { ...mixed.run, id: mixed.run.id + 1, status: "queued", conclusion: null };
  const waiting = trainRetryFixture([miss, ...failures], { newer: [newer] });
  assert.equal((await retryTrainAcquisition(waiting)).pending, false);
  assert.deepEqual(waiting.posts, []);
  const onlyReal = trainRetryFixture(failures);
  assert.equal((await retryTrainAcquisition(onlyReal)).pending, false);
  assert.deepEqual(onlyReal.posts, []);
});

test("a second train acquisition miss is final, and a successful retry is publishable", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const prior = [trainMiss()];
  for (const conclusion of ["cancelled", "success"]) {
    const retry = trainMiss({ id: 8102, run_attempt: 2, conclusion });
    const w = trainRetryFixture([retry], { attempt: 2, prior });
    const originalConclusion = w.run.conclusion;
    w.run.conclusion = "cancelled";
    assert.deepEqual(await retryTrainAcquisition(w), {
      pending: false,
    });
    w.run.conclusion = originalConclusion;
    assert.deepEqual(w.posts, []);
    const policy = { ...POLICY, hostedMain: false, sharedMain: false, legs: [{ key: "fixture", job: retry.name, runner: "any" }] };
    const plan = { name: policy.planJob, status: "completed", conclusion: "success", run_attempt: 1, head_sha: w.run.head_sha };
    const verdict = await judgeTrain(w.gh, { run: w.run, jobs: [retry], sha: w.run.head_sha, policy, carried: [plan, ...prior] });
    assert.equal(verdict.state, conclusion === "success" ? "pass" : "unverified");
  }
});

test("#2454: shared Mac receives a third acquisition attempt, then stops", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  for (const name of ["hosted-mac-checks", "hosted-mac-evidence", "hosted-mac-checks-v2", "hosted-mac-cockpit", "hosted-mac-dock", "hosted-mac-evidence-v2", "hosted-mac-evidence-v3"]) {
    const first = trainMiss({ name });
    const second = { ...first, id: 8102, run_attempt: 2, conclusion: "failure" };
    const w = trainRetryFixture([second], { attempt: 2, prior: [first] });
    assert.equal((await retryTrainAcquisition(w)).pending, true);
    assert.deepEqual(w.posts, [`/actions/runs/${w.run.id}/rerun-failed-jobs`]);
    const third = { ...second, id: 8103, run_attempt: 3 };
    const final = trainRetryFixture([third], { attempt: 3, prior: [first, second] });
    assert.equal((await retryTrainAcquisition(final)).pending, false);
    assert.deepEqual(final.posts, []);
  }
});

test("#2454: skipped, successful and unconfirmed jobs never spend acquisition retries", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  for (const prior of [
    trainMiss({ conclusion: "skipped" }),
    trainMiss({ conclusion: "success" }),
    trainMiss({ annotations: [{ message: NOT_ACQUIRED + "." }] }),
    trainMiss({ runner_id: 42 }),
  ]) {
    const miss = trainMiss({ id: 8102, run_attempt: 2, conclusion: "failure" });
    const w = trainRetryFixture([miss], { attempt: 2, prior: [prior] });
    assert.equal((await retryTrainAcquisition(w)).pending, true);
    assert.deepEqual(w.posts, [`/actions/runs/${w.run.id}/rerun-failed-jobs`]);
  }
});

test("#2562: train 50960827785 retries the missed hosted Mac while two newer trains wait", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const runFields = { id: 50960827785, head_sha: "ee1533e024cb5738194b5c4ab5b066eb791da6ee", conclusion: "cancelled" };
  const miss = trainMiss({ id: 157332200609, name: "hosted-mac-checks", run_id: runFields.id, head_sha: runFields.head_sha });
  const successes = [
    [157331987148, "plan"],
    [157333099359, "hosted-mac-evidence"],
    [157332201160, "train-native / native (macos-latest)"],
    [157332201419, "train-perf / perf (macos-latest)"],
  ].map(([id, name]) => ({ ...miss, id, name, conclusion: "success", runner_id: 42, steps: fixtures.ran.job.steps }));
  const w = trainRetryFixture([miss, ...successes], { runFields, head: "b".repeat(40) });
  const newer = [1, 2].map((n) => ({ ...w.run, id: w.run.id + n, status: "queued", conclusion: null, head_sha: "b".repeat(40) }));
  const read = w.gh.all;
  w.gh.all = async (path) => [...await read(path), ...newer];
  assert.equal((await retryTrainAcquisition(w)).pending, true);
  assert.deepEqual(w.posts, [`/actions/runs/${w.run.id}/rerun-failed-jobs`]);
  assert.deepEqual(w.logs.at(-1).jobs, [miss.id]);
});

test("newer first attempts may run, but newer completed trains and outstanding reruns block retry", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const old = trainRetryFixture([trainMiss()]);
  const newer = { ...old.run, id: old.run.id + 1, status: "in_progress", conclusion: null, head_sha: "b".repeat(40) };
  const active = trainRetryFixture([trainMiss()], { newer: [newer], head: newer.head_sha });
  assert.equal((await retryTrainAcquisition(active)).pending, true);
  assert.deepEqual(active.posts, [`/actions/runs/${active.run.id}/rerun-failed-jobs`]);
  for (const blocker of [
    { ...newer, status: "completed", conclusion: "success" },
    { ...newer, status: "completed", conclusion: "failure" },
    { ...newer, status: "queued", run_attempt: 2 },
    { ...newer, id: old.run.id - 1, status: "in_progress", run_attempt: 2 },
  ]) {
    const productFailure = trainMiss({ id: 8400, run_id: blocker.id, head_sha: blocker.head_sha, conclusion: "failure", steps: fixtures.ran.job.steps });
    const w = trainRetryFixture([trainMiss()], { newer: [blocker], prior: [productFailure] });
    assert.equal((await retryTrainAcquisition(w)).pending, false);
    assert.deepEqual(w.posts, []);
  }
});

test("a changed attempt, commit, finished train, competing rerun or unrelated main prevents a stale retry", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  for (const change of [
    (run) => [{ ...run, run_attempt: 2 }],
    (run) => [{ ...run, head_sha: "b".repeat(40) }],
    (run) => [run, { ...run, id: run.id + 1, conclusion: "success" }],
    (run) => [run, { ...run, id: run.id - 1, status: "queued", run_attempt: 2 }],
  ]) {
    const w = trainRetryFixture([trainMiss()]);
    const read = w.gh.all;
    let reads = 0;
    w.gh.all = async (path) => ++reads === 1 ? read(path) : change(w.run);
    assert.equal((await retryTrainAcquisition(w)).pending, false);
    assert.deepEqual(w.posts, []);
    assert.equal(reads, 2);
  }
  const w = trainRetryFixture([trainMiss()], { head: "b".repeat(40), comparison: "diverged" });
  assert.equal((await retryTrainAcquisition(w)).pending, false);
  assert.deepEqual(w.posts, []);
});

test("#2566: a newer train cancelled before any job never hides an older retry; any newer train that ran does", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const run = trainRetryFixture([trainMiss()]).run, newer = (over) => ({ ...run, id: run.id + 1, head_sha: "b".repeat(40), run_attempt: 1, ...over });
  const attempt = async (first, second = first) => {
    // The listing is newest first in GitHub's own order. The final read may differ from the selection.
    const w = trainRetryFixture([trainMiss(), ...first.jobs, ...second.jobs.filter((j) => !first.jobs.includes(j))]), read = w.gh.all;
    let reads = 0;
    w.gh.all = async (path) => [...await read(path), ...(++reads === 1 ? first : second).runs];
    const { pending } = await retryTrainAcquisition(w);
    return [pending, w.posts, reads];
  };
  const none = { runs: [], jobs: [] }, retried = [true, [`/actions/runs/${run.id}/rerun-failed-jobs`], 2];
  const empty = { runs: [newer({ conclusion: "cancelled" })], jobs: [] };
  assert.deepEqual(await attempt(empty), retried, "cancelled with zero jobs, in both reads");
  assert.deepEqual(await attempt(none, empty), retried, "and when it appears only at the final read");
  assert.deepEqual(await attempt(empty, none), retried);

  const ran = (conclusion, job) => ({ runs: [newer({ conclusion })], jobs: [trainMiss({ id: 8700, run_id: run.id + 1, head_sha: "b".repeat(40), runner_id: 7, runner_name: "GitHub Actions 7", steps: fixtures.ran.job.steps, conclusion: job })] });
  for (const [name, barrier] of [["success", ran("success", "success")], ["product failure", ran("failure", "failure")], ["cancelled after a job ran", ran("cancelled", "cancelled")]]) {
    assert.deepEqual((await attempt(barrier)).slice(0, 2), [false, []], name);
    assert.deepEqual(await attempt(none, barrier), [false, [], 2], name + " at the final read");
  }
});

test("two train acquisition misses are both retried once", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const prior = [trainMiss(), trainMiss({ id: 8300, name: "second hosted job" })];
  const first = trainRetryFixture(prior);
  assert.equal((await retryTrainAcquisition(first)).pending, true);
  assert.deepEqual(first.posts, [`/actions/runs/${first.run.id}/rerun-failed-jobs`]);
  assert.deepEqual(first.logs.at(-1).jobs, prior.map((j) => j.id));
  const w = trainRetryFixture(prior.map((j) => ({ ...j, id: j.id + 100, run_attempt: 2 })), { attempt: 2, prior });
  assert.equal((await retryTrainAcquisition(w)).pending, false);
  assert.deepEqual(w.posts, []);
});

test("idle train retries an eligible shared Mac despite a carried product failure or exhausted miss", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const a = trainMiss();
  const b = trainMiss({ id: 8300, name: "hosted-mac-checks" });
  const real = trainMiss({ id: 8400, name: "real failure", conclusion: "failure", steps: fixtures.ran.job.steps });
  const aAgain = { ...a, id: 8500, run_attempt: 2 };
  const bAgain = { ...b, id: 8600, run_attempt: 2 };
  for (const prior of [[a, b], [b, real]]) {
    const jobs = prior.includes(real) ? [bAgain] : [aAgain, bAgain];
    const w = trainRetryFixture(jobs, { attempt: 2, prior });
    assert.equal((await retryTrainAcquisition(w)).pending, true);
    assert.deepEqual(w.posts, [`/actions/jobs/${bAgain.id}/rerun`]);
    const newer = { ...w.run, id: w.run.id + 1, status: "queued", conclusion: null, run_attempt: 1 };
    const waiting = trainRetryFixture(jobs, { attempt: 2, prior, newer: [newer] });
    assert.equal((await retryTrainAcquisition(waiting)).pending, false);
    assert.deepEqual(waiting.posts, []);
    const stale = trainRetryFixture(jobs, { attempt: 2, prior });
    const read = stale.gh.all;
    let reads = 0;
    stale.gh.all = async (path) => ++reads === 1 ? read(path) : [stale.run, newer];
    assert.equal((await retryTrainAcquisition(stale)).pending, false);
    assert.equal(reads, 2);
    assert.deepEqual(stale.posts, []);
  }
});

test("mixed train retries a second untouched miss on the next completed attempt", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const a = trainMiss();
  const b = trainMiss({ id: 8300, name: "second hosted job" });
  const real = trainMiss({ id: 8400, name: "real failure", conclusion: "failure", steps: fixtures.ran.job.steps });
  const first = trainRetryFixture([a, b, real]);
  assert.equal((await retryTrainAcquisition(first)).pending, true);
  assert.deepEqual(first.posts, [`/actions/jobs/${a.id}/rerun`]);
  const aAgain = { ...a, id: 8500, run_attempt: 2 };
  const second = trainRetryFixture([aAgain], { attempt: 2, prior: [a, b, real] });
  assert.equal((await retryTrainAcquisition(second)).pending, true);
  assert.deepEqual(second.posts, [`/actions/jobs/${b.id}/rerun`]);
  const final = trainRetryFixture([{ ...b, id: 8600, run_attempt: 3 }], { attempt: 3, prior: [a, b, real, aAgain] });
  final.run.conclusion = "cancelled";
  assert.deepEqual(await retryTrainAcquisition(final), { pending: false });
  assert.deepEqual(final.posts, []);
});

test("a shared Mac acquisition retry preserves carried GUI successes", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  const miss = trainMiss({ name: "hosted-mac-checks" });
  const gui = ["train-native / native (macos-latest)", "train-perf / perf (macos-latest)"]
    .map((name, index) => ({ ...miss, name, id: 8300 + index, conclusion: "success", runner_id: 42, steps: fixtures.ran.job.steps }));
  const second = { ...miss, id: 8500, run_attempt: 2 };
  const w = trainRetryFixture([second], { attempt: 2, prior: [miss, ...gui] });
  assert.equal((await retryTrainAcquisition(w)).pending, true);
  assert.deepEqual(w.posts, [`/actions/runs/${w.run.id}/rerun-failed-jobs`]);
  assert.deepEqual(w.logs.at(-1).jobs, [second.id]);
});

test("train publisher entry point selects acquisition retries or owner candidate reservations", async () => {
  const { runTrainRequeue } = await import("../train/requeue.mjs");
  const env = { GITHUB_REPOSITORY: REPO, GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/train-ok.yml@refs/heads/main`, GITHUB_EVENT_NAME: "workflow_run" };
  const automatic = trainRetryFixture([trainMiss()]);
  assert.equal((await runTrainRequeue({ ...automatic, env })).pending, true);
  assert.deepEqual(automatic.posts, [`/actions/runs/${automatic.run.id}/rerun-failed-jobs`]);
  const dry = trainRetryFixture([trainMiss()]);
  assert.equal((await runTrainRequeue({ ...dry, env, dryRun: true })).pending, false);
  assert.deepEqual(dry.posts, []);

  const candidate = { ...automatic.run, conclusion: "cancelled" };
  const reservationEnv = { ...env, GITHUB_EVENT_NAME: "workflow_dispatch", TRAIN_CANDIDATE_SHA: candidate.head_sha,
    GITHUB_ACTOR_ID: "11829005", GITHUB_ACTOR: "guanbear", GITHUB_TRIGGERING_ACTOR: "guanbear" };
  const posts = [];
  const gh = {
    async pages(path) { return { complete: true, items: path.includes(`head_sha=${candidate.head_sha}`) ? [candidate] : [] }; },
    async get() { return { object: { sha: "b".repeat(40) } }; },
    async post(path) { posts.push(path); },
  };
  await assert.rejects(runTrainRequeue({ gh, env: { ...reservationEnv, GITHUB_TRIGGERING_ACTOR: "other" } }), /owner-only/);
  assert.deepEqual(posts, []);
  await assert.rejects(runTrainRequeue({ gh, env: reservationEnv }), /owner_gui=true/);
  assert.deepEqual(posts, []);
});

test("#2613 item 2: a raced dispatch does not hide the valid acquisition retry", async () => {
  const { retryTrainAcquisition } = await import("../merge-gates/hosted-retry.mjs");
  for (const firstRead of [true, false]) {
    const w = trainRetryFixture([trainMiss()]);
    const raced = { ...w.run, id: w.run.id + 1, event: "workflow_dispatch",
      display_title: "main train " + "b".repeat(40), conclusion: "failure" };
    const read = w.gh.all;
    let reads = 0;
    w.gh.all = async (path) => [...await read(path), ...(++reads > 1 || firstRead ? [raced] : [])];
    assert.equal((await retryTrainAcquisition(w)).pending, true);
    assert.deepEqual(w.posts, [`/actions/runs/${w.run.id}/rerun-failed-jobs`]);
    assert.equal(reads, 2);
  }
});

// The jobs of run 51661060813 as the API returns them: workflow_name is the run's title. Only "mac / build" is made a miss.
test("#3032 F3: a mac pr run that got no hosted Mac is retried although its reporting jobs failed with it", async () => {
  const jobs = macPrJobs.map((job) => job.name === "mac / build"
    ? { ...job, conclusion: "cancelled", runner_id: 0, runner_name: "", runner_group_name: "", steps: [] } : job);
  const retried = async (path, list) => {
    const run = desktopRun({ ...prHead, id: list[0].run_id, path, head_sha: list[0].head_sha });
    const { gh, io, posts } = worker(run, { 1: list }, [{ number: 3107, draft: false, head: { sha: run.head_sha } }]);
    const get = gh.get.bind(gh);
    gh.get = async (url) => (url.startsWith("/check-runs/") ? [{ message: NOT_ACQUIRED }] : get(url));
    await main({ ...env, RUN_ID: String(run.id) }, io);
    return posts.includes(`/actions/runs/${run.id}/rerun-failed-jobs`);
  };
  assert.match(jobs[0].workflow_name, /^mac pr #3107 @ [0-9a-f]{40}$/);
  assert.equal(await retried(".github/workflows/mac-compile-pr.yml", jobs), true);
  const missing = jobs.map((job) => job.name === "design captures (report only)"
    ? { ...job, name: "design captures (report only) - no Design-captures line" } : job);
  assert.equal(await retried(".github/workflows/mac-compile-pr.yml", missing), true, "the missing declaration report is also advisory");
  const failedPlan = jobs.map((job) => (job.name === "plan" ? { ...job, conclusion: "failure" } : job));
  assert.equal(await retried(".github/workflows/mac-compile-pr.yml", failedPlan), false, "a failed plan is a failure of its own");
  assert.equal(await retried(".github/workflows/macos-updater-compile.yml", jobs), false, "the same names in another workflow");
  assert.equal(await retried(".github/workflows/mac-compile-pr.yml", macPrJobs), false, "nothing was missed: the build failed");
});
