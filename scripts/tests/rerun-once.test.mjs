// SPDX-License-Identifier: MIT
// WP7 (process review 2026-12-03): one automatic rerun of a failed required workflow, infrastructure errors classified.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INFRA, classifyJob, countLine, expireWake, main, planRerun } from "../rerun-once.mjs";
import { RERUN_GRACE_MS, ciState, rerunPending } from "../merge-gates/rules.mjs";
import { createServer } from "node:http";
import { client } from "../merge-gates/github.mjs";
import { HOSTED_RETRY_WORKFLOWS } from "../merge-gates/hosted-retry.mjs";
import { QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

const ran = { id: 7, runner_id: 3, runner_name: "GitHub Actions 3", conclusion: "failure", steps: [{ status: "completed", conclusion: "failure" }] };
const cls = (o) => classifyJob({ job: ran, ...o });

test("classifyJob: GitHub API 403 and 502 are infrastructure", () => {
  assert.equal(cls({ log: "fatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 502" }), "infra:http-502");
  assert.equal(cls({ log: "HttpError: Resource not accessible 403 https://api.github.com/repos/a/b" }), "infra:http-403");
  assert.equal(cls({ log: "GET https://api.github.com/repos/a/b/pulls: 502 Bad Gateway" }), "infra:http-502");
  assert.equal(cls({ log: "Error: API rate limit exceeded for installation, see https://docs.github.com/rest" }), "infra:http-403");
  // macrevc-1480-3: a non-GitHub service's HTTP error is a test failure, not GitHub infrastructure
  assert.equal(cls({ log: "urllib.error.HTTPError: HTTP Error 403: Forbidden (fixture-service.local)" }), "test");
  assert.equal(cls({ log: "RequestError [HttpError]: Server Error 502" }), "test");
  assert.equal(cls({ log: "502 Bad Gateway" }), "test");
});

test("classifyJob: a lost or never-assigned runner is infrastructure", () => {
  assert.equal(cls({ annotations: [{ message: "The self-hosted runner: mac-3 lost communication with the server. Verify the machine is running." }] }), "infra:runner-lost");
  assert.equal(cls({ annotations: [{ message: "The runner has received a shutdown signal." }] }), "infra:runner-lost");
  assert.equal(cls({ annotations: [{ message: "The job was not acquired by Runner of type hosted even after multiple attempts" }] }), "infra:runner-not-assigned");
  assert.equal(classifyJob({ job: { id: 1, runner_id: 0, runner_name: "", conclusion: "failure", steps: [] } }), "infra:runner-not-assigned", "no runner, no started step");
  assert.equal(classifyJob({ job: { id: 1, runner_id: 0, runner_name: null, conclusion: "timed_out", steps: [] } }), "infra:runner-not-assigned");
});

test("classifyJob: a test failure is never mistaken for infrastructure", () => {
  assert.equal(cls({ log: "not ok 3 - expected 403 but got 200\nAssertionError: expected 502 rows" }), "test");
  assert.equal(cls({ log: "Process completed with exit code 1." }), "test");
  assert.equal(cls({}), "test");
  // a job that started its steps on a runner and failed is a test failure even with an empty log
  assert.equal(classifyJob({ job: { ...ran, runner_id: 0, runner_name: "", steps: [{ status: "completed", conclusion: "success" }] } }), "test");
});

test("INFRA patterns are ordered and unique by kind", () => {
  assert.deepEqual(INFRA.map((i) => i.kind), ["runner-not-assigned", "runner-lost", "http-403", "http-502"]);
});

const run = (o = {}) => ({ id: 9, path: ".github/workflows/ci.yml", status: "completed", conclusion: "failure", run_attempt: 1, head_sha: "a".repeat(40), ...o });
const failed = (log = "") => ({ job: ran, annotations: [], log });

test("planRerun: a required workflow that failed on attempt 1 is rerun once", () => {
  const d = planRerun({ run: run(), jobs: [failed(), failed("HTTP 502 from https://api.github.com/x")] });
  assert.equal(d.rerun, true);
  assert.deepEqual(d.classes, { test: 1, "infra:http-502": 1 });
  for (const p of QUEUE_WORKFLOWS) assert.equal(planRerun({ run: run({ path: p }), jobs: [failed()] }).rerun, true, p);
});

test("planRerun: no third attempt, no rerun for success, cancellation, optional workflows or empty failure", () => {
  assert.equal(planRerun({ run: run({ run_attempt: 2 }), jobs: [failed()] }).rerun, false, "attempt 2");
  assert.equal(planRerun({ run: run({ run_attempt: 3 }), jobs: [failed()] }).rerun, false);
  for (const conclusion of ["success", "cancelled", "skipped", "action_required", null]) assert.equal(planRerun({ run: run({ conclusion }), jobs: [failed()] }).rerun, false, String(conclusion));
  assert.equal(planRerun({ run: run({ status: "in_progress" }), jobs: [failed()] }).rerun, false);
  assert.equal(planRerun({ run: run({ path: ".github/workflows/pr-review.yml" }), jobs: [failed()] }).rerun, false, "not required");
  assert.equal(planRerun({ run: run(), jobs: [] }).rerun, false, "nothing failed to rerun");
});

test("countLine: one greppable line per run with the class counts", () => {
  assert.equal(countLine(run(), { test: 1, "infra:runner-lost": 2 }), "rerun-once: .github/workflows/ci.yml run 9 @ aaaaaaaa: test=1 infra:runner-lost=2");
});

test("workflow: workflow names match retry producers and the worker uses main only", () => {
  const p = ".github/workflows/rerun-once.yml";
  const text = readFileSync(new URL("../../" + p, import.meta.url), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(p, text), []);
  const listed = /workflows: \[(.*)\]/.exec(text)[1].split(", ").map((s) => s.replace(/^"|"$/g, ""));
  const names = [...QUEUE_WORKFLOWS, ...HOSTED_RETRY_WORKFLOWS].map((q) => /^name:\s*(.+)$/m.exec(readFileSync(new URL("../../" + q, import.meta.url), "utf8"))[1].trim());
  assert.deepEqual(listed, names);
  assert.match(text, /types: \[completed\]/);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.match(text, /conclusion == 'cancelled'/);
  assert.match(text, /issues: write/);
  assert.match(text, /ref: main/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /actions: write/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /pull_request/);
});

test("2311: a burst of 20 batch completions occupies at most two gate slots and replaced gates never rerun", async () => {
  const gate = readFileSync(new URL("../../.github/workflows/merge-gates.yml", import.meta.url), "utf8");
  const retry = readFileSync(new URL("../../.github/workflows/rerun-once.yml", import.meta.url), "utf8");
  assert.match(gate, /^    concurrency:\n      group: merge-gates-.*\|\| github\.ref \}\}\n      cancel-in-progress: false$/m);
  assert.match(retry, /workflow_run.name != 'merge-gates'/);
  assert.doesNotMatch(/workflows: \[([^\]]+)\]/.exec(retry)[1], /merge-gates/);
  // GitHub job concurrency retains the running job and only the newest pending job.
  const cancelled = [];
  let active, pending;
  for (let id = 1; id <= 20; id++) {
    if (!active) active = id;
    else {
      if (pending) cancelled.push(pending);
      pending = id;
    }
  }
  assert.deepEqual([active, pending], [1, 20]);
  assert.equal(cancelled.length, 18);
  const gh = {
    get: async () => assert.fail("gate events must be ignored before an API read"),
    post: async () => assert.fail("gate events must never be rerun"),
  };
  for (const id of [...cancelled, active]) {
    const event = { id, path: ".github/workflows/merge-gates.yml", conclusion: id === active ? "failure" : "cancelled" };
    await main({ RUN_ID: String(id), GITHUB_REPOSITORY: "modelplan/modelplan" }, { gh, event });
  }
});

// macrevc-1480-2: the worker re-reads the run right before the write.
const fakeGh = (runs, jobs) => { const posts = []; let reads = 0; return { posts, async runJobs(r) { return (await this.get(`/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs`)).jobs; }, get reads() { return reads; }, async get(p) {
  if (/\/actions\/runs\/9$/.test(p)) return runs[Math.min(reads++, runs.length - 1)];
  if (p.includes("/jobs")) return { jobs };
  return []; }, async all() { return []; }, async post(p) { posts.push(p); return null; } }; };
const wrun = (o = {}) => ({ id: 9, path: ".github/workflows/ci.yml", status: "completed", conclusion: "failure", run_attempt: 1, head_sha: "a".repeat(40), ...o });
const fj = [{ id: 5, conclusion: "failure", runner_id: 3, runner_name: "r", steps: [{ status: "completed", conclusion: "failure" }] }];
const env = { GITHUB_REPOSITORY: "modelplan/modelplan", RUN_ID: "9", GH_TOKEN: "x" };

test("main: an unambiguous attempt-1 failure sends exactly one rerun request", async () => {
  const gh = fakeGh([wrun()], fj);
  await main(env, { gh, readLog: async () => "" });
  assert.deepEqual(gh.posts, ["/actions/runs/9/rerun-failed-jobs"]);
});

test("main: the run advancing to a completed attempt 2 between the read and the write sends nothing", async () => {
  const gh = fakeGh([wrun(), wrun({ run_attempt: 2 })], fj);
  await main(env, { gh, readLog: async () => "" });
  assert.deepEqual(gh.posts, []);
  const gh2 = fakeGh([wrun(), wrun({ status: "in_progress", conclusion: null })], fj);
  await main(env, { gh: gh2, readLog: async () => "" });
  assert.deepEqual(gh2.posts, []);
});

// macrevc-1480-1: the gate must not publish the terminal failure while the one retry is pending.
const NOWMS = Date.parse("2026-12-03T12:00:00Z");
const crun = (o = {}) => ({ id: 1, name: "ci", path: ".github/workflows/ci.yml", status: "completed", conclusion: "failure", run_attempt: 1, head_sha: "a".repeat(40), head_branch: "gh-readonly-queue/main/pr-1-x", event: "merge_group", created_at: "2026-12-03T11:50:00Z", updated_at: "2026-12-03T11:58:00Z", ...o });
test("ciState: a required first-attempt failure stays pending for the retry window, then fails; attempt 2 failure and cancellation fail at once", () => {
  assert.equal(ciState([crun()], [], { required: [".github/workflows/ci.yml"], now: NOWMS }).state, "pending");
  assert.match(ciState([crun()], [], { required: [".github/workflows/ci.yml"], now: NOWMS }).why, /retry pending/);
  assert.equal(ciState([crun({ updated_at: "2026-12-03T11:40:00Z" })], [], { required: [".github/workflows/ci.yml"], now: NOWMS }).state, "failure", "no retry came within the grace");
  assert.equal(ciState([crun({ run_attempt: 2 })], [], { required: [".github/workflows/ci.yml"], now: NOWMS }).state, "failure");
  assert.equal(ciState([crun({ conclusion: "cancelled" })], [], { required: [".github/workflows/ci.yml"], now: NOWMS }).state, "failure");
  assert.equal(ciState([crun({ path: ".github/workflows/pr-review.yml", name: "pr review" })], [], { required: [], now: NOWMS }).state, "failure", "not a required workflow");
  assert.equal(ciState([crun({ conclusion: "success", run_attempt: 2 })], [], { required: [".github/workflows/ci.yml"], now: NOWMS }).state, "success", "attempt 2 passed");
  assert.equal(rerunPending(crun({ updated_at: new Date(NOWMS + 5000).toISOString() }), NOWMS), false, "a future timestamp is not trusted");
  assert.ok(RERUN_GRACE_MS > 0);
});

test("github client: an empty success body (201 with no content) is accepted, a JSON body still parses", async () => {
  const srv = createServer((q, r) => { if (q.url.endsWith("/empty")) { r.statusCode = 201; r.end(); } else if (q.url.endsWith("/obj")) { r.setHeader("content-type", "application/json"); r.end("{}"); } else { r.setHeader("content-type", "application/json"); r.end('{"a":1}'); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const gh = client({ token: "x", repo: "o/r", api: `http://127.0.0.1:${srv.address().port}` });
    assert.equal(await gh.post("/empty", {}), null);
    assert.deepEqual(await gh.post("/obj", {}), {});
    assert.deepEqual(await gh.get("/x"), { a: 1 });
  } finally { srv.close(); }
});

// macrev2-1480-5: no indefinite pending when no retry starts.
const failRun = (o = {}) => wrun({
  event: "merge_group", head_sha: "b".repeat(40), head_branch: "gh-readonly-queue/main/pr-1-x",
  head_repository: { full_name: "modelplan/modelplan" }, workflow_id: 1, updated_at: "2026-12-03T12:00:00Z", ...o,
});
const nowAt = (iso) => () => Date.parse(iso);
test("main: the planner declines (no failed job records): waits out the window, then dispatches one merge-gates re-evaluation of the group", async () => {
  const gh = fakeGh([failRun()], []);
  const slept = [];
  await main(env, { gh, readLog: async () => "", sleep: async (ms) => { slept.push(ms); }, now: nowAt("2026-12-03T12:01:00Z") });
  assert.deepEqual(gh.posts.filter((p) => p.includes("rerun-failed-jobs")), []);
  assert.equal(slept.length, 1); assert.equal(slept[0], RERUN_GRACE_MS + 5000 - 60000, "waits until the grace deadline");
  assert.deepEqual(gh.posts, ["/actions/workflows/merge-gates.yml/dispatches", "/actions/workflows/ci-ok.yml/dispatches"]);
});
test("expireWake: the dispatch names the group sha (merge_group) or the PR; nothing to name = no dispatch", async () => {
  const bodies = []; const gh = { async post(p, b) { bodies.push([p, b]); return null; } };
  const io = { sleep: async () => {}, now: nowAt("2026-12-03T13:00:00Z") };
  assert.equal(await expireWake(gh, failRun(), io), true);
  assert.deepEqual(bodies[0], ["/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { group_sha: "b".repeat(40) } }]);
  // AUD-03: ci-ok holds the same window (judge.mjs shares ciState), so it gets the same wake
  assert.deepEqual(bodies[1], ["/actions/workflows/ci-ok.yml/dispatches", { ref: "main", inputs: { group_sha: "b".repeat(40) } }]);
  assert.equal(await expireWake(gh, failRun({ event: "pull_request", pull_requests: [{ number: 12 }] }), io), true);
  assert.deepEqual(bodies[2][1], { ref: "main", inputs: { pr: "12" } });
  assert.deepEqual(bodies[3], ["/actions/workflows/ci-ok.yml/dispatches", { ref: "main", inputs: { pr: "12" } }]);
  assert.equal(await expireWake(gh, failRun({ event: "pull_request", pull_requests: [] }), io), false);
  assert.equal(bodies.length, 4);
});
test("main: a failed rerun request also schedules the re-evaluation (and still fails the job); a started retry dispatches nothing", async () => {
  const gh = fakeGh([failRun(), failRun()], fj); const real = gh.post;
  gh.post = async (p) => { gh.posts.push(p); if (p.includes("rerun-failed-jobs")) throw new Error("HTTP 502"); return null; };
  await assert.rejects(main(env, { gh, readLog: async () => "", sleep: async () => {}, now: nowAt("2026-12-03T12:11:00Z") }), /502/);
  assert.deepEqual(gh.posts, ["/actions/runs/9/rerun-failed-jobs", "/actions/workflows/merge-gates.yml/dispatches", "/actions/workflows/ci-ok.yml/dispatches"]);
  const ok = fakeGh([failRun(), failRun()], fj);
  await main(env, { gh: ok, readLog: async () => "", sleep: async () => { throw new Error("must not wait"); } });
  assert.deepEqual(ok.posts, ["/actions/runs/9/rerun-failed-jobs"]);
});

test("main: a rejected jobs lookup (HTTP 403) or log read still schedules the expiry re-evaluation, then fails the job", async () => {
  const gh = fakeGh([failRun()], fj); const get = gh.get;
  gh.get = async (p) => { if (p.includes("/jobs")) throw new Error("GET /jobs: HTTP 403 rate limit"); return get(p); };
  const slept = [];
  await assert.rejects(main(env, { gh, sleep: async (ms) => { slept.push(ms); }, now: nowAt("2026-12-03T12:01:00Z") }), /403/);
  assert.equal(slept.length, 1);
  assert.deepEqual(gh.posts, ["/actions/workflows/merge-gates.yml/dispatches", "/actions/workflows/ci-ok.yml/dispatches"]);
  const gh2 = fakeGh([failRun()], fj);
  await assert.rejects(main(env, { gh: gh2, readLog: async () => { throw new Error("log 403"); }, sleep: async () => {}, now: nowAt("2026-12-03T12:01:00Z") }), /log 403/);
  assert.deepEqual(gh2.posts, ["/actions/workflows/merge-gates.yml/dispatches", "/actions/workflows/ci-ok.yml/dispatches"]);
});

test("AUD-03: a ci-ok that is disabled or rejects the wake never blocks the merge-gates wake", async () => {
  const posts = [];
  const gh = { async post(p) { posts.push(p); if (p.includes("ci-ok")) throw new Error("HTTP 422 Workflow is disabled"); return null; } };
  assert.equal(await expireWake(gh, failRun(), { sleep: async () => {}, now: nowAt("2026-12-03T12:00:00Z") }), true);
  assert.deepEqual(posts, ["/actions/workflows/merge-gates.yml/dispatches", "/actions/workflows/ci-ok.yml/dispatches"]);
});

test("AUD-03: ci-ok accepts the rerun wake's dispatch inputs", () => {
  const okYml = readFileSync(new URL("../../.github/workflows/ci-ok.yml", import.meta.url), "utf8");
  assert.match(okYml, /\n  workflow_dispatch:\n    inputs:\n      group_sha:[\s\S]*?\n      pr:/);
});

// AUD-08: the very first run lookup is also an API call that can exhaust its retries.
test("AUD-08: a failed first run lookup still schedules the expiry wake from the trusted completion event, then fails the job", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rerun-ev-"));
  const evPath = join(dir, "event.json");
  const wr = failRun({ id: 9, name: "ci" });
  writeFileSync(evPath, JSON.stringify({ workflow_run: wr }));
  const gh = fakeGh([failRun()], fj); gh.get = async () => { throw new Error("GET /actions/runs: HTTP 403 rate limit"); };
  const slept = [];
  await assert.rejects(main({ ...env, GITHUB_EVENT_PATH: evPath }, { gh, sleep: async (ms) => { slept.push(ms); }, now: nowAt("2026-12-03T12:01:00Z") }), /403/);
  assert.equal(slept.length, 1);
  assert.deepEqual(gh.posts, ["/actions/workflows/merge-gates.yml/dispatches", "/actions/workflows/ci-ok.yml/dispatches"]);
  // an event for another run, an unreadable event, or a run that is not a first-attempt required failure schedules nothing
  for (const payload of [{ workflow_run: { ...wr, id: 10 } }, { workflow_run: { ...wr, run_attempt: 2 } }, { workflow_run: { ...wr, path: ".github/workflows/other.yml" } }, "not json"]) {
    writeFileSync(evPath, typeof payload === "string" ? payload : JSON.stringify(payload));
    const g = fakeGh([failRun()], fj); g.get = async () => { throw new Error("HTTP 403"); };
    await assert.rejects(main({ ...env, GITHUB_EVENT_PATH: evPath }, { gh: g, sleep: async () => {}, now: nowAt("2026-12-03T12:01:00Z") }), /403/);
    assert.deepEqual(g.posts, [], JSON.stringify(payload).slice(0, 60));
  }
  rmSync(dir, { recursive: true, force: true });
});
