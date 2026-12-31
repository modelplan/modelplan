// SPDX-License-Identifier: MIT
// Hosted macOS capacity while main trains wait (owner-approved train rule, 2026-12-21): scripts/train/busy.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ADMISSION_STEP, CLEAR_MS, deferredSince, FAILED_TITLE, holds, LATER, macWorkflows, main, MAX_ATTEMPTS, pullClass, PULL_ISSUES, READING_ISSUES, READY, readPressure, RECOVERY, render, REPORT_MS, sweep, trainBusy, waitsForMac, WIDTH, workflowFiles } from "../train/busy.mjs";
import { PR_MAC_EXCEPTIONS } from "../merge-gates/hosted.mjs";
import { NOT_ACQUIRED } from "../merge-gates/hosted-retry.mjs";
import { latestRuns, prRunScope } from "../merge-gates/rules.mjs";
import { trainVerdict } from "../train/train.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const train = (id, head_sha, status, over = {}) => ({ id, head_sha, status, path: ".github/workflows/train.yml", head_branch: "main", event: "push", run_attempt: 1, ...over });
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const doc = (p) => parseWorkflowYaml(read(".github/workflows/" + p)).doc;

test("(a) a queued or running main train makes the hosted Macs busy; nothing else does", () => {
  for (const status of ["queued", "pending", "waiting", "requested", "in_progress"]) assert.equal(trainBusy([train(1, A, status)]).busy, true, status);
  assert.equal(trainBusy([train(1, A, "completed")]).busy, false);
  assert.equal(trainBusy([train(1, A, "queued", { head_branch: "x" })]).busy, false, "another branch");
  assert.equal(trainBusy([train(1, A, "queued", { path: ".github/workflows/desktop.yml" })]).busy, false, "another workflow");
  assert.match(trainBusy([train(9, A, "in_progress"), train(4, B, "queued")]).reason, /2 main train run\(s\).*oldest 4/);
});

const fake = (runs, { fail = null } = {}) => {
  const writes = [];
  return { writes,
    all: async (path) => { if (fail === "list") throw new Error("HTTP 502"); const s = /status=(\w+)/.exec(path)[1]; return runs.filter((r) => r.status === s); },
    get: async (path) => {
      if (fail === "get") throw new Error("HTTP 403");
      const own = /^\/actions\/runs\/(\d+)$/.exec(path); if (own) return runs.find((r) => String(r.id) === own[1]);
      const [, base, head] = /^\/compare\/(\w+)\.\.\.(\w+)$/.exec(path);
      return { status: base === head ? "identical" : base === A && head === B ? "ahead" : "diverged" }; // B contains A; C does not
    },
    post: async (path) => { writes.push(path); },
  };
};
const env = (id, sha) => ({ GITHUB_RUN_ID: String(id), GITHUB_SHA: sha, GITHUB_RUN_ATTEMPT: "1" });
const quiet = () => {};

test("fail open: unreadable train status runs unrelated Mac work", async () => {
  assert.equal((await main("busy", {}, { gh: fake([], { fail: "list" }), say: quiet })).busy, false);
});

test("(b) a skipped train is no evidence: its commit gets no train-ok, and the newer train is judged as before", () => {
  const run = train(10, A, "completed", { conclusion: "cancelled", html_url: "x" });
  const jobs = [{ name: "plan", status: "completed", conclusion: "cancelled", runner_name: "GitHub Actions 1", steps: [], run_attempt: 1, head_sha: A },
    { name: "train-native", status: "completed", conclusion: "skipped", run_attempt: 1, head_sha: A }];
  const v = trainVerdict({ run, jobs, sha: A });
  assert.equal(v.state, "void");
  assert.match(v.reasons.join(" "), /cancelled before any leg started/);
});

// GitHub skips a job without a status function when any ancestor was skipped, even behind a job that ran through
// !cancelled(). Returns the jobs that would be lost that way.
function silentlySkipped(jobs) {
  const needs = (id) => [jobs[id].needs ?? []].flat(), status = (id) => /\b(?:always|cancelled|failure|success)\(\)/.test(String(jobs[id].if ?? ""));
  const ancestors = (id, seen = new Set()) => { for (const k of needs(id)) if (!seen.has(k)) { seen.add(k); ancestors(k, seen); } return [...seen]; };
  return Object.keys(jobs).filter((id) => !status(id) && ancestors(id).filter(status).some((m) => ancestors(m).some((k) => jobs[k].if !== undefined)));
}

test("(b) wiring: a dispatch, a rerun and a reserved candidate keep every leg", () => {
  const { jobs } = doc("train.yml");
  assert.equal(jobs.plan.needs, undefined, "no job in front of plan: a skipped one would skip every leg");
  assert.deepEqual(silentlySkipped(jobs), []);
  assert.deepEqual(jobs.plan.steps.map((s) => s.name), ["Record the train commit", "Ordinary train skips hosted performance"]);
  assert.equal(jobs["native-headless"].if, "${{ !cancelled() && needs.plan.result == 'success' }}");
  assert.equal(doc("train.yml").on.push, undefined);
  assert.equal(jobs["shadow-scope"], undefined);
  const guarded = structuredClone(jobs);
  guarded.superseded = { if: "push only" }; guarded.plan.needs = "superseded"; guarded.plan.if = "${{ !cancelled() }}";
  assert.ok(silentlySkipped(guarded).includes("hosted-ci"), "the review finding of 2026-12-22 is caught");
});

test("train names the requested SHA and its plan rejects a raced dispatch before any leg starts", () => {
  const workflow = doc("train.yml");
  assert.equal(workflow["run-name"], "main train ${{ inputs.expected_sha || github.sha }}");
  const step = workflow.jobs.plan.steps[0];
  assert.equal(step.env.EXPECTED_SHA, "${{ inputs.expected_sha }}");
  for (const [expected, status] of [[A, 0], [B, 1], ["", 0]]) {
    const result = spawnSync("bash", ["-e", "-c", step.run], {
      env: { ...process.env, GITHUB_REF: "refs/heads/main", GITHUB_SHA: A, EXPECTED_SHA: expected,
        GITHUB_STEP_SUMMARY: "/dev/null" },
    });
    assert.equal(result.status, status, result.stderr.toString());
  }
});

test("(a) wiring: only a scheduled run waits; a failed check runs the job; a release dispatch runs every job", (t) => {
  const perf = doc("reader-perf-macos.yml").jobs;
  assert.equal(perf["train-idle"].if, "${{ github.event_name == 'schedule' }}");
  assert.deepEqual(perf["train-idle"].permissions, { contents: "read", actions: "read" });
  assert.equal(perf["reader-perf-macos"].if, "${{ !cancelled() && (github.event_name != 'schedule' || needs.train-idle.outputs.busy != 'true') }}");
  assert.equal(perf["packaged-app"].if, perf["reader-perf-macos"].if, "the packaged job yields the hosted Macs too");
  // #3163: one hosted Mac at a time, so a dispatch cannot take three of the five from the merge queue
  for (const job of ["reader-perf-macos", "packaged-app"]) {
    assert.deepEqual(perf[job].concurrency, { group: "reader-perf-hosted-mac", queue: "max", "cancel-in-progress": false });
    assert.equal(perf[job].needs, "train-idle", "a job run again repeats no other");
  }
  const walk = doc("test-build-walkthrough.yml").jobs;
  for (const jobs of [perf, walk]) assert.deepEqual(silentlySkipped(jobs), []);
  assert.equal(walk.resolve.needs, undefined);
  // Run the real resolve script with a fake gh: which scheduled or dispatched run is skipped?
  const { run } = walk.resolve.steps.find((s) => s.id === "find");
  const dir = fs.mkdtempSync(join(tmpdir(), "walk-busy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const resolve = (event, gh) => {
    fs.writeFileSync(join(dir, "gh"), "#!/bin/bash\n" + gh, { mode: 0o755 }); fs.writeFileSync(join(dir, "out"), "");
    spawnSync("bash", ["-c", run], { env: { PATH: dir + ":" + process.env.PATH, GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: join(dir, "out"), GITHUB_STEP_SUMMARY: join(dir, "sum"), SUBJECT_REF: A, SUBJECT_RUN: "" } });
    return /^busy=(.*)$/m.exec(fs.readFileSync(join(dir, "out"), "utf8"))?.[1] ?? "";
  };
  const counts = (status) => `case "$*" in *status=${status}*) echo 1;; *status=*) echo 0;; *) exit 1;; esac`;
  for (const status of ["queued", "pending", "waiting", "requested", "in_progress"]) assert.equal(resolve("schedule", counts(status)), "true", status);
  assert.equal(resolve("schedule", counts("none")), "false");
  assert.equal(resolve("schedule", "exit 1"), "false", "fail open");
  assert.equal(resolve("workflow_dispatch", counts("queued")), "", "release evidence always runs");
  for (const id of ["walkthrough", "notch-geometry"]) assert.match(walk[id].if, /^\$\{\{ needs\.resolve\.outputs\.busy != 'true'/, id);
});

// ---- #4333: the order in which hosted Macs are asked for ----

const MIN = 60_000, REPO = "o/r", MAC_PR = ".github/workflows/mac-compile-pr.yml", UPDATER = ".github/workflows/macos-updater-compile.yml";
const sha = (n) => n.toString(16).padStart(40, "0");
const label = (...names) => names.map((name) => ({ name }));

// A small GitHub: runs with their jobs, pull requests, issues and a clock that only sleep moves.
function world({ pulls = [], runs = [], issues = {}, milestones = [], broken = () => false, step = async () => {} } = {}) {
  const w = { now: Date.parse("2027-01-04T10:00:00Z"), pulls, runs, reruns: [], dispatches: [], reports: [], calls: [], asleep: 0 };
  w.pull = (number, over = {}) => {
    const p = { number, state: "open", draft: false, labels: [], body: "", milestone: null, head: { sha: sha(number), ref: "b" + number, repo: { full_name: REPO } }, ...over };
    w.pulls.push(p);
    return p;
  };
  w.run = (over = {}) => {
    const r = { id: w.runs.length + 1, path: MAC_PR, event: "pull_request", head_branch: "main", head_sha: sha(0), head_repository: { full_name: REPO }, display_title: "", status: "in_progress", conclusion: null, run_attempt: 1, jobs: [], ...over };
    w.runs.push(r);
    return r;
  };
  w.runOf = (pr, over = {}) => w.run({ head_branch: pr.head.ref, head_sha: pr.head.sha, display_title: `mac pr #${pr.number} @ ${pr.head.sha}`, ...over });
  w.job = (over = {}) => ({ name: "mac / build", status: "queued", conclusion: null, labels: ["macos-15"], runner_id: 0, runner_name: "", runner_group_name: "", run_attempt: 1, steps: [], created_at: new Date(w.now).toISOString(), ...over });
  w.refusal = (over = {}) => w.job({ name: "plan", labels: ["ubuntu-latest"], runner_id: 5, runner_name: "x", runner_group_name: "GitHub Actions", status: "completed", conclusion: "failure",
    steps: [{ name: ADMISSION_STEP, status: "completed", conclusion: "failure" }], ...over });
  w.deferred = (pr, over = {}) => w.runOf(pr, { status: "completed", conclusion: "failure", jobs: [w.refusal()], ...over });
  w.pressure = (over = {}) => w.run({ path: ".github/workflows/ci.yml", event: "merge_group", head_branch: "gh-readonly-queue/main/pr-9-x", jobs: [w.job({ name: "desktop / app-smoke" })], ...over });
  const answer = (path) => {
    w.calls.push(path);
    if (broken(path)) throw new Error("HTTP 502 for " + path);
    const url = new URL("http://x" + path), at = url.pathname, q = url.searchParams;
    let m;
    if (at === "/actions/runs") return w.runs.filter((r) => r.status === q.get("status"));
    if ((m = /^\/actions\/workflows\/([\w.-]+)\/runs$/.exec(at))) return w.runs.filter((r) => r.path.endsWith("/" + m[1])
      && (!q.has("status") || r.conclusion === q.get("status")) && (!q.has("head_sha") || r.head_sha === q.get("head_sha")));
    if ((m = /^\/actions\/runs\/(\d+)\/jobs$/.exec(at))) {
      const r = w.runs.find((x) => x.id === Number(m[1]));
      return q.get("filter") === "latest" ? r.jobs.filter((j) => j.run_attempt === Math.max(...r.jobs.map((x) => x.run_attempt))) : r.jobs;
    }
    if ((m = /^\/actions\/runs\/(\d+)$/.exec(at))) return { ...w.runs.find((x) => x.id === Number(m[1])) };
    if (at === "/pulls") return w.pulls.filter((p) => p.state === "open" && (!q.has("head") || q.get("head") === "o:" + p.head.ref));
    if ((m = /^\/pulls\/(\d+)$/.exec(at))) return w.pulls.find((p) => p.number === Number(m[1]));
    if ((m = /^\/check-runs\/(\d+)\/annotations$/.exec(at))) return w.runs.flatMap((r) => r.jobs).find((j) => j.id === Number(m[1])).notes ?? [];
    if (at === "/milestones") return milestones;
    if (at === "/issues") return w.reports.filter((i) => i.state === "open");
    if ((m = /^\/issues\/(\d+)$/.exec(at))) return issues[m[1]];
    if ((m = /^\/git\/matching-refs\/heads\/(.+)$/.exec(at))) return w.pulls.filter((p) => p.head.ref.startsWith(m[1])).map((p) => ({ ref: "refs/heads/" + p.head.ref, object: { sha: p.head.sha } }));
    throw new Error("HTTP 404 " + path);
  };
  w.gh = {
    get: async (path) => answer(path), all: async (path) => answer(path), pages: async (path) => ({ items: answer(path), complete: true }),
    post: async (path, body) => {
      const m = /^\/actions\/runs\/(\d+)\/rerun$/.exec(path);
      if (m) {
        const r = w.runs.find((x) => x.id === Number(m[1]));
        if (r.status !== "completed" || broken("POST " + path)) throw new Error("HTTP 403");
        Object.assign(r, { status: "queued", conclusion: null, run_attempt: r.run_attempt + 1 });
        w.reruns.push(r.id);
      } else if (path === "/issues") w.reports.push({ number: w.reports.length + 1, state: "open", user: { id: 41898282 }, ...body });
      else if (path.endsWith("/dispatches")) w.dispatches.push(body);
    },
    patch: async (path, body) => Object.assign(w.reports.find((i) => i.number === Number(path.split("/").pop())), body),
  };
  w.sleep = async (ms) => { w.asleep += ms; for (const end = w.now + ms; w.now < end;) { w.now += MIN; await step(w); } };
  const files = workflowFiles();
  w.pressureNow = (below = LATER) => readPressure({ gh: w.gh, repo: REPO, below, files });
  w.sweep = (over = {}) => sweep({ gh: w.gh, repo: REPO, files, now: () => w.now, sleep: w.sleep, ...over });
  // The mode itself, as a workflow step runs it.
  w.admit = async (run, env = {}, payload) => {
    const pr = w.pulls.find((p) => p.head.sha === run.head_sha), said = [];
    const file = join(dir, "event.json");
    fs.writeFileSync(file, JSON.stringify(payload ?? (run.event === "pull_request" ? { pull_request: pr } : { inputs: {} })));
    const result = await main("admit", { GITHUB_REPOSITORY: REPO, GITHUB_EVENT_PATH: file, GITHUB_REF_NAME: run.head_branch, GITHUB_SHA: run.head_sha, GITHUB_RUN_ID: String(run.id), GITHUB_RUN_ATTEMPT: String(run.run_attempt),
      GITHUB_TRIGGERING_ACTOR: "someone", GITHUB_WORKFLOW_REF: `${REPO}/${run.path}@refs/heads/x`, ...env }, { gh: w.gh, say: (s) => said.push(s), sleep: w.sleep, files });
    return { ...result, said };
  };
  return w;
}
const dir = fs.mkdtempSync(join(tmpdir(), "admission-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("#4333: three classes; P0 and a repair of the queue are recovery even as a draft", () => {
  const pr = (draft, ...names) => ({ draft, labels: label(...names) });
  assert.equal(pullClass(pr(true, "priority:P0", "later")), RECOVERY);
  assert.equal(pullClass(pr(false, "queue-unblock")), RECOVERY);
  assert.equal(pullClass(pr(false, "priority:P1")), READY);
  assert.equal(pullClass(pr(true, "pictures")), LATER);
  for (const name of ["later", "parked", "v1.1"]) assert.equal(pullClass(pr(false, name)), LATER);
});

test("#4333: a pull request is work for a later version when all its issues are in later milestones", async () => {
  const milestones = [{ title: "beta.6", open_issues: 0 }, { title: "beta.7", open_issues: 2 }, { title: "beta.8", open_issues: 9 }, { title: "Later", open_issues: 3 }];
  const issues = Object.fromEntries(["beta.7", "beta.8", "Later", "Something"].map((title, i) => [i + 1, { milestone: { title } }]));
  for (const [body, over, cls] of [["Closes #1", {}, READY], ["Closes #2", {}, LATER], ["Part of #3, left: x", {}, LATER], ["Closes #1\nCloses #2", {}, READY], ["Closes #4", {}, READY],
    ["", { milestone: { title: "beta.8" } }, LATER], ["", {}, READY], ["Closes #2", { labels: label("priority:P0") }, RECOVERY]]) {
    const w = world({ milestones, issues });
    const pr = w.pull(70, { body, ...over });
    w.runOf(pr, { jobs: [w.job()] });
    w.pull(71, { draft: true });
    const { waiting } = await w.pressureNow(LATER + 1);
    assert.deepEqual(waiting.map((x) => x.class), [cls], body);
  }
  // An issue that cannot be read makes no work later.
  const w = world({ milestones, issues, broken: (path) => path.startsWith("/issues/") });
  w.runOf(w.pull(70, { body: "Closes #2" }), { jobs: [w.job()] });
  assert.deepEqual((await w.pressureNow()).waiting.map((x) => x.class), [READY]);
});

test("#4333: only queued hosted Mac jobs without a runner, of the current attempt, count", async () => {
  const w = world(), job = w.job();
  assert.equal(waitsForMac(job), true);
  for (const [why, over] of Object.entries({ running: { status: "in_progress" }, "behind an approval": { status: "waiting" }, "behind a lane": { status: "pending" }, done: { status: "completed" },
    "an owner's runner": { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"] }, Linux: { labels: ["ubuntu-latest"] }, assigned: { runner_id: 7 }, "a named runner": { runner_name: "GitHub Actions 7" } }))
    assert.equal(waitsForMac({ ...job, ...over }), false, why);

  w.pressure({ run_attempt: 2, jobs: [w.job(), w.job({ run_attempt: 2, status: "in_progress" })] });
  assert.deepEqual(await w.pressureNow(), { complete: true, waiting: [] }, "a job of an attempt that was replaced");
  w.runs[0].jobs.pop();
  assert.deepEqual((await w.pressureNow()).waiting, [], "the list shows only the earlier attempt");
  w.pressure({ event: "schedule", head_branch: "main" });
  w.pressure({ event: "pull_request", head_branch: "gone", path: UPDATER });
  assert.deepEqual((await w.pressureNow()).waiting, [], "neither a scheduled measurement nor a replaced head");
  // A deferral has no Mac job, so it holds nobody.
  w.deferred(w.pull(5));
  assert.deepEqual((await w.pressureNow()).waiting, []);
  w.pressure({ event: "workflow_dispatch", head_branch: "main", path: ".github/workflows/train.yml" });
  w.pressure({ status: "queued" });
  assert.deepEqual((await w.pressureNow()).waiting.map((x) => [x.class, x.run]), [[RECOVERY, 5], [RECOVERY, 6]].map(([c, r]) => [c, r]).sort((a, b) => b[1] - a[1]), "main's train and a merge group");
});

test("#4333: the workflows that can start a Mac are found through their calls, so a new one needs no list", () => {
  const found = macWorkflows(new Map([["a.yml", "    runs-on: macos-15"], ["b.yml", "    uses: ./.github/workflows/a.yml"], ["c.yml", "    uses: ./.github/workflows/b.yml"],
    ["d.yml", "# macos-15\n    runs-on: ubuntu-latest"], ["e.yml", "    uses: modelplan/modelplan/.github/workflows/trusted-mac.yml@" + A]]));
  assert.deepEqual([...found].sort(), ["a.yml", "b.yml", "c.yml", "e.yml"]);
  const own = macWorkflows(workflowFiles());
  for (const name of ["ci.yml", "train.yml", "desktop.yml", "mac-compile-pr.yml", ...PR_MAC_EXCEPTIONS.map((e) => e.workflow.split("/").pop())]) assert.ok(own.has(name), name);
  assert.ok(!own.has("train-cadence.yml"));
});

test("#4333: a class waits only for a higher one; the reading asks for no jobs it does not need", async () => {
  const w = world();
  const ready = w.runOf(w.pull(1)), other = w.runOf(w.pull(2), { jobs: [w.job()] }), draft = w.runOf(w.pull(3, { draft: true })), p0 = w.runOf(w.pull(4, { labels: label("priority:P0"), draft: true }));
  assert.equal((await w.admit(ready)).go, true, "the same class does not hold it");
  assert.ok(!w.calls.includes(`/actions/runs/${other.id}/jobs?filter=latest`));
  const held = await w.admit(draft);
  assert.equal(held.go, false);
  assert.match(held.why, /1 hosted Mac job\(s\) of a higher class wait \(first: mac \/ build, run 2, ready pull request\)/);
  assert.match(held.said.at(-1), /^::error title=Deferred, no Mac asked for .*This is no result\. The Mac sweep starts this run again/);
  w.pressure();
  assert.equal((await w.admit(ready)).go, false);
  assert.equal((await w.admit(p0)).go, true);
  // Later versions neither hold nor go before a ready pull request.
  p0.jobs = [w.job()];
  other.jobs = []; w.runs.pop();
  assert.equal((await w.admit(ready)).go, false, "a P0 Mac job that waits holds a ready pull request");
});

test("#4333: a missing reading holds the lower classes, never recovery work", async () => {
  for (const part of ["/actions/runs?status=queued", "/actions/runs?status=in_progress", "/pulls?state=open", "/jobs?filter=latest"]) {
    const w = world({ broken: (path) => path.includes(part) });
    w.pressure();
    const [ready, draft, p0] = [w.pull(1), w.pull(2, { draft: true }), w.pull(3, { labels: label("priority:P0") })].map((p) => w.runOf(p));
    for (const run of [ready, draft]) assert.match((await w.admit(run)).why, /could not be read \(.*HTTP 502/, part);
    assert.equal((await w.admit(p0)).go, true, part);
    assert.equal((await w.admit(w.run({ event: "workflow_dispatch", path: UPDATER }))).go, true, "a hand start on main");
  }
  // A cut list is a missing reading, and so is one that takes too long.
  const w = world();
  assert.equal((await readPressure({ gh: { pages: async () => ({ items: [], complete: false }) }, repo: REPO, files: new Map() })).complete, false);
  assert.match(holds(READY, await readPressure({ gh: { pages: () => new Promise(() => {}) }, repo: REPO, files: new Map(), timeout: 5 })), /no answer within/);
  // The pull request itself cannot be read: the labels of the event decide, and without any it may be a main repair.
  const blind = world({ broken: (path) => /^\/pulls\/\d/.test(path) });
  blind.pressure();
  const run = blind.runOf(blind.pull(1));
  assert.equal((await blind.admit(run)).go, false);
  assert.equal((await blind.admit(run, {}, { pull_request: { number: 1, draft: true, labels: label("priority:P0") } })).go, true);
  assert.equal((await blind.admit({ ...run, event: "workflow_dispatch" }, {}, { inputs: { pr: "1" } })).go, true);
  assert.equal(w.reruns.length, 0);
});

test("#4333: the switch lets every request go without a question, and the sweep then starts everything that waited", async () => {
  const w = world({ broken: (path) => path.startsWith("/actions/runs?") });
  w.pressure();
  const run = w.deferred(w.pull(1)), draft = w.deferred(w.pull(2, { draft: true }), { event: "workflow_dispatch" });
  assert.equal((await w.admit(run, { MAC_ADMISSION: "off" })).go, true);
  assert.deepEqual(w.calls, []);
  assert.deepEqual(await w.sweep({ off: true }), { started: [run.id, draft.id] });
  assert.equal(w.asleep, 0);
});

test("#4333: a dispatch is asked like an event, by the pull request of its branch", async () => {
  const w = world();
  w.pressure();
  const pr = w.pull(1), run = w.runOf(pr, { event: "workflow_dispatch", path: UPDATER });
  assert.equal((await w.admit(run)).go, false);
  assert.equal((await w.admit(run, {}, { inputs: { pr: "1" } })).go, false, "mac pr names it");
  pr.labels = label("priority:P0");
  assert.equal((await w.admit(run)).go, true);
  assert.equal((await w.admit(w.run({ event: "workflow_dispatch", head_branch: "claude/none", path: UPDATER }))).go, false, "a branch without a pull request is the lowest class");
});

test("#4333: two requests at the same moment both go; what arrives while they wait for a lane holds them at the second question", async () => {
  const w = world();
  const runs = [w.runOf(w.pull(1)), w.runOf(w.pull(2))];
  assert.deepEqual((await Promise.all(runs.map((r) => w.admit(r)))).map((r) => r.go), [true, true]);
  w.pressure();
  const second = await Promise.all(runs.map((r) => w.admit(r, { AFTER_LANE: "1" })));
  assert.deepEqual(second.map((r) => r.go), [false, false]);
  assert.equal(w.asleep, 0, "a held lane never waits");
});

test("#4333: a start by hand of a deferred head needs two clear readings; one by the sweep has had them", async () => {
  const held = (over) => { const w = world(); const pr = w.pull(1); return { w, pr, run: w.deferred(pr, over) }; };
  const again = (w, run, over) => { Object.assign(run, { status: "in_progress", conclusion: null, run_attempt: 2 }); return w.admit(run, over); };
  let { w, pr, run } = held();
  assert.equal((await again(w, run)).why, "two clear readings five minutes apart");
  assert.equal(w.asleep, CLEAR_MS);
  ({ w, pr, run } = held());
  assert.equal((await again(w, run, { GITHUB_TRIGGERING_ACTOR: "github-actions[bot]" })).go, true);
  assert.equal(w.asleep, 0);
  // A new run of the deferred head is no way around it, a new head starts afresh.
  ({ w, pr, run } = held());
  assert.equal((await w.admit(w.runOf(pr, { event: "workflow_dispatch" }))).go, true);
  assert.equal(w.asleep, CLEAR_MS);
  pr.head = { ...pr.head, sha: sha(77) };
  assert.equal((await w.admit(w.runOf(pr))).go, true);
  assert.equal(w.asleep, CLEAR_MS);
  // Pressure that comes back between the readings.
  w = world({ step: async (at) => { if (at.runs.length === 1) at.pressure(); } });
  run = w.deferred(w.pull(1));
  assert.equal((await again(w, run)).go, false);
  // An ordinary retry after a red build was never deferred.
  w = world();
  run = w.runOf(w.pull(1), { run_attempt: 2, jobs: [w.job({ status: "completed", conclusion: "failure" })] });
  assert.equal((await w.admit(run)).go, true);
  assert.equal(w.asleep, 0);
  // "Re-run failed jobs" repeats the second question alone.
  assert.match((await w.admit(run, { AFTER_LANE: "1" })).why, /did not ask in this attempt/);
});

test("#4333: a run is deferred while its last attempts asked and got no Mac, from the first of them on", () => {
  const w = world();
  const at = (n, minute, over) => w.refusal({ run_attempt: n, created_at: new Date(minute * MIN).toISOString(), ...over });
  const built = (n, minute) => w.job({ run_attempt: n, status: "completed", conclusion: "failure", created_at: new Date(minute * MIN).toISOString() });
  assert.equal(deferredSince([at(1, 5)]), 5 * MIN);
  assert.equal(deferredSince([at(1, 5), at(2, 20)]), 5 * MIN);
  assert.equal(deferredSince([built(1, 5), at(2, 20)]), 20 * MIN);
  assert.equal(deferredSince([at(1, 5), built(2, 20)]), null, "a build failed: a result, no deferral");
  assert.equal(deferredSince([]), null);
  // The job after the lane counts too, and a question that crashed or was cut off asked for no Mac either.
  assert.equal(deferredSince([at(1, 5, { name: "mac / admission", steps: [] })]), 5 * MIN);
  assert.equal(deferredSince([at(1, 5, { steps: [{ name: ADMISSION_STEP, status: "completed", conclusion: "cancelled" }] })]), 5 * MIN);
  assert.equal(deferredSince([at(1, 5, { steps: [{ name: ADMISSION_STEP, status: "completed", conclusion: "skipped" }] })]), null, "a plan that failed before the question");
});

test("#4333: the sweep starts what waited after two clear readings, a higher class first, each head once and the oldest first", async () => {
  const w = world();
  const at = (minutes) => new Date(w.now - minutes * MIN).toISOString();
  const wait = (pr, minutes, over) => w.deferred(pr, { jobs: [w.refusal({ created_at: at(minutes) })], ...over });
  const draft = wait(w.pull(1, { draft: true, labels: label("pictures") }), 20), young = wait(w.pull(2), 5), old = wait(w.pull(3), 15);
  const twice = w.pull(4);
  wait(twice, 12);
  const newest = wait(twice, 10, { event: "workflow_dispatch" });
  const p0 = wait(w.pull(5, { labels: label("priority:P0") }), 1), updater = wait(w.pull(6), 8, { path: UPDATER });
  // None of these waits: a replaced head, a closed pull request, a draft again, a red build, a head that a newer run builds.
  const moved = w.pull(7); wait(moved, 9); moved.head = { ...moved.head, sha: sha(700) };
  wait(w.pull(8, { state: "closed" }), 9);
  wait(w.pull(9, { draft: true }), 9);
  w.runOf(w.pull(10), { status: "completed", conclusion: "failure", jobs: [w.job({ status: "completed", conclusion: "failure" })] });
  const built = w.pull(11); wait(built, 9); w.runOf(built);
  const { started } = await w.sweep();
  assert.deepEqual(started, [p0, old, newest, updater, young, draft].map((r) => r.id));
  assert.equal(w.asleep, CLEAR_MS);
  assert.deepEqual(w.reruns, started, "each once");
  assert.deepEqual(w.reports, []);
});

test("#4333: changing pressure: a reading that is not clear, or missing, starts the count again", async () => {
  for (const missing of [false, true]) {
    let broken = false;
    // Minute 1: pressure or no reading; gone at minute 6.
    const w = world({ broken: (path) => broken && path.startsWith("/actions/runs?"), step: async (at) => {
      const minute = at.asleep && (at.now - start) / MIN;
      if (missing) broken = minute >= 1 && minute < 6;
      else if (minute === 1) at.pressure(); else if (minute === 6) at.runs.pop();
    } });
    const start = w.now;
    const run = w.deferred(w.pull(1));
    let when;
    const { post } = w.gh;
    w.gh.post = async (path, body) => { if (path.endsWith("/rerun")) when = (w.now - start) / MIN; return post(path, body); };
    assert.deepEqual((await w.sweep()).started, [run.id]);
    assert.equal(when, 15, "clear at 0, held at 5, clear at 10 and 15");
  }
});

test("#4333: a long wait is reported before its 30 minutes are over, stays red, and the sweep hands over instead of ending", async () => {
  const w = world(), began = w.now;
  w.pressure();
  const run = w.deferred(w.pull(12));
  let told;
  const { post } = w.gh;
  w.gh.post = async (path, body, ...rest) => { if (path === "/issues") told = w.now - began; return post(path, body, ...rest); };
  await w.sweep();
  assert.deepEqual(w.dispatches, [{ ref: "main", inputs: { admission_only: "true" } }]);
  await w.sweep();
  assert.ok(told <= REPORT_MS, `told after ${told / MIN} minutes`);
  assert.equal(w.reports.length, 1);
  assert.match(w.reports[0].body, /- #12, mac-compile-pr\.yml \[run 2\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/2\) at 0{12}: ready pull request, waits since 2027-01-04T10:00:00\.000Z\n/);
  assert.match(w.reports[0].body, /## Done when\n\S/);
  assert.deepEqual([run.status, run.conclusion, w.reruns], ["completed", "failure", []], "a deferral stays red until it is started");
  w.runs.shift();
  await w.sweep();
  assert.deepEqual(w.reruns, [run.id]);
  assert.equal(w.reports[0].state, "closed");
});

test("#4333: a head that a hand or a second sweep started meanwhile is not started twice, a moved one not at all", async () => {
  for (const change of [(run) => Object.assign(run, { status: "in_progress", conclusion: null, run_attempt: 2 }), (run, pr) => { pr.head = { ...pr.head, sha: sha(99) }; }]) {
    const w = world(), pr = w.pull(1), run = w.deferred(pr);
    const { get } = w.gh;
    w.gh.get = async (path) => { if (path === "/pulls/1") change(run, pr); return get(path); };
    assert.deepEqual((await w.sweep()).started, []);
    assert.deepEqual(w.reruns, []);
  }
  // Two sweeps at once.
  const w = world();
  w.deferred(w.pull(1));
  await Promise.all([w.sweep(), w.sweep()]);
  assert.equal(w.reruns.length, 1);
});

test("#4333: a run that the sweep cannot start, or started too often, is reported at once and stops no other", async () => {
  const w = world({ broken: (path) => path === "POST /actions/runs/1/rerun" });
  w.deferred(w.pull(1)); w.deferred(w.pull(2));
  w.deferred(w.pull(3), { run_attempt: MAX_ATTEMPTS, jobs: [w.refusal({ run_attempt: MAX_ATTEMPTS })] });
  assert.deepEqual((await w.sweep()).started, [2]);
  assert.match(w.reports[0].body, /#1, .*could not start it \(HTTP 403\), start it by hand/);
  assert.match(w.reports[0].body, /#3, .*stopped after 10 attempts, start it by hand/);
  assert.deepEqual(w.dispatches, [], "nothing it could still start");
});

test("#4333: what a pull request's text names sets neither how much nor how fast GitHub is asked, and other heads go on", async () => {
  const milestones = [{ title: "beta.7", open_issues: 2 }, { title: "beta.8", open_issues: 9 }];
  const issues = Object.fromEntries(Array.from({ length: 2400 }, (_, i) => [i + 1, { milestone: { title: "beta.8" } }]));
  const closes = (from, count) => Array.from({ length: count }, (_, i) => "Closes #" + (from + i)).join("\n");
  for (const [bodies, most] of [[[closes(1, 2000)], 0], [Array.from({ length: 40 }, (_, i) => closes(1 + i * PULL_ISSUES, PULL_ISSUES)), READING_ISSUES]]) {
    let spent = 0, open = 0, widest = 0;
    // GitHub's limit: from 150 issue reads in one reading on, it answers nothing.
    const w = world({ milestones, issues, broken: () => spent > 150 });
    const { get } = w.gh;
    w.gh.get = async (path) => {
      if (!path.startsWith("/issues/")) return get(path);
      spent++; widest = Math.max(widest, ++open);
      await new Promise(setImmediate);
      open--;
      return get(path);
    };
    const count = async (act, own = 0) => { spent = 0; const result = await act(); assert.ok(spent <= most + own, `${spent} issues read`); return result; };
    bodies.forEach((body, i) => w.runOf(w.pull(100 + i, { body }), { jobs: [w.job()] }));
    const head = w.runOf(w.pull(1)), waits = w.deferred(w.pull(2));
    assert.equal((await count(() => w.admit(head))).go, true);
    await count(() => w.admit(w.runs[0]), PULL_ISSUES); // the pull request itself
    assert.equal((await count(() => w.pressureNow(LATER + 1))).complete, true);
    // The sweep reads twice a pass, and each reading has its own bound.
    spent = 0;
    w.gh.pages = ((pages) => async (path, ...rest) => { if (path === "/pulls?state=open") spent = 0; return pages(path, ...rest); })(w.gh.pages);
    assert.deepEqual((await w.sweep()).started, [waits.id]);
    assert.ok(widest <= WIDTH, `${widest} at the same moment`);
  }
});

test("#4333: a deferred head whose newer run was cancelled is started and reported, as the run that the merge gate reads", async () => {
  const w = world(), began = w.now;
  const pr = w.pull(20, { base: { repo: { full_name: REPO } } }), gate = () => latestRuns(w.runs.filter((r) => r.path === MAC_PR), prRunScope(pr))[0].id;
  const run = w.deferred(pr);
  // Two newer ones: cancelled in the plan, and while its Mac job had no runner.
  w.runOf(pr, { status: "completed", conclusion: "cancelled", jobs: [] });
  w.runOf(pr, { status: "completed", conclusion: "cancelled", jobs: [w.job({ id: 77, status: "completed", conclusion: "cancelled" })] });
  assert.equal(gate(), run.id);
  const block = w.pressure();
  await w.sweep(); await w.sweep();
  assert.ok(w.now - began >= REPORT_MS);
  assert.deepEqual(w.reruns, []);
  assert.match(w.reports[0].body, /- #20, mac-compile-pr\.yml \[run 1\]/);
  w.runs.splice(w.runs.indexOf(block), 1);
  await w.sweep();
  assert.deepEqual(w.reruns, [run.id]);
  assert.equal(w.reports[0].state, "closed");
  // Deferred again: it still counts from the first time.
  Object.assign(run, { status: "completed", conclusion: "failure" });
  run.jobs.push(w.refusal({ run_attempt: 2 }));
  assert.equal(gate(), run.id);
  w.pressure();
  await w.sweep();
  assert.equal(w.reports.filter((i) => i.state === "open").length, 1);
});

test("#4333: a newer run cancelled for want of a Mac keeps deciding, and so does a cancelled start by hand, which is reported", async () => {
  const w = world(), pr = w.pull(21);
  w.deferred(pr);
  w.runOf(pr, { status: "completed", conclusion: "cancelled", jobs: [w.job({ id: 78, status: "completed", conclusion: "cancelled", notes: [{ message: NOT_ACQUIRED }] })] });
  assert.deepEqual((await w.sweep()).started, []);
  assert.deepEqual(w.reports, [], "rerun-once.mjs repeats it");
  const v = world(), other = v.pull(22);
  v.deferred(other);
  v.runOf(other, { event: "workflow_dispatch", status: "completed", conclusion: "cancelled" });
  assert.deepEqual((await v.sweep()).started, []);
  assert.match(v.reports[0].body, /#22, .*\*\*run 2 of this head was cancelled and is the one the merge gate reads: re-run all its jobs by hand\*\*/);
});

test("#4333: a job or step name alone starts nothing: not in a run from a fork, and not beside a Mac job", async () => {
  const names = (w) => [w.refusal(), w.refusal({ name: "admission", steps: [] })];
  const fork = { full_name: "stranger/r" };
  for (const built of [true, false]) {
    const w = world();
    const from = w.pull(30, { head: { sha: sha(30), ref: "main", repo: fork } }), own = w.pull(31);
    for (const name of names(w)) for (const path of [UPDATER, ".github/workflows/mac-compile-runner-smoke.yml"]) {
      const jobs = [name, ...(built ? [w.job({ name: "compile", status: "completed", conclusion: "success", runner_id: 3, runner_name: "m", runner_group_name: "GitHub Actions" })] : [])];
      w.runOf(from, { path, head_repository: fork, status: "completed", conclusion: "failure", jobs });
    }
    const genuine = PR_MAC_EXCEPTIONS.map(({ workflow }) => w.deferred(own, { path: workflow }));
    assert.deepEqual((await w.sweep()).started, genuine.map((r) => r.id));
    assert.deepEqual(w.reruns, genuine.map((r) => r.id));
    // Without a Mac job it may be a real deferral: a person looks. It keeps no sweep running.
    assert.deepEqual(w.dispatches, []);
    if (built) assert.deepEqual(w.reports, []);
    else assert.match(w.reports[0].body, /#30, .*\*\*from a fork, so the sweep does not start it/);
  }
  // The same in this repository: a Mac job of that attempt was asked for, so nothing was deferred.
  const w = world();
  w.runOf(w.pull(32), { status: "completed", conclusion: "failure", jobs: [...names(w), w.job({ status: "completed", conclusion: "success" })] });
  assert.deepEqual((await w.sweep()).started, []);
  assert.equal(deferredSince([w.refusal(), w.job({ status: "completed", conclusion: "skipped" })]) !== null, true, "a skipped Mac job asked for none");
  // Its own error does not promise a start.
  const v = world();
  v.pressure();
  const pr = v.pull(33, { head: { sha: sha(33), ref: "x", repo: fork } });
  assert.match((await v.admit(v.runOf(pr, { path: UPDATER, head_repository: fork }))).said.at(-1), /starts none from a fork: a maintainer re-runs all its jobs/);
  // Runs from forks do not push the heads of this repository out of the report.
  const item = { run: 1, path: UPDATER, sha: sha(1), class: READY, since: 0, attempt: 1 };
  const text = render([...Array.from({ length: 500 }, (_, i) => ({ ...item, number: 1000 + i, hand: "from a fork" })), { ...item, number: 7 }], REPO);
  assert.match(text, /^- #7, /m);
  assert.match(text, /^- and 401 more$/m);
  assert.ok(text.length < 65_536);
});

test("#4333: a sweep that cannot read fails, and a good one closes the issue about it", async () => {
  const bad = world({ broken: (path) => path.startsWith("/pulls") });
  bad.deferred(bad.pull(1));
  await assert.rejects(bad.sweep(), /HTTP 502/);
  const w = world();
  w.reports.push({ number: 1, state: "open", title: FAILED_TITLE, user: { id: 41898282 }, body: "" });
  await w.sweep();
  assert.equal(w.reports[0].state, "closed");
});

// GitHub's own rules for the conditions of a job: without a status function a job needs every needed job to have passed.
const jobRuns = (condition, { needs = {}, vars = {}, attempt = 1, event = {}, name = "pull_request" }) => {
  const js = String(condition ?? "true").replace(/^\$\{\{|\}\}$/g, "").replaceAll("not-asked", "not_asked").replace(/(\w) == /g, "$1 == ");
  const ok = Object.values(needs).every((n) => n.result === "success");
  const own = new Function("github", "vars", "needs", "always", "cancelled", `return (${js});`)({ event_name: name, event, run_attempt: attempt }, vars, needs, () => true, () => false);
  return Boolean(own) && (/\b(always|cancelled|failure)\(\)/.test(js) || ok);
};
const admissionStep = (job) => job.steps.find((s) => s.name === ADMISSION_STEP);

test("#4333 wiring: the three workflows of PR_MAC_EXCEPTIONS ask on Linux with main's script before a Mac job can start", () => {
  const jobs = { mac: doc("mac-compile-pr.yml").jobs, inner: doc("mac-compile-pr-job.yml").jobs, smoke: doc("mac-compile-runner-smoke.yml").jobs, compile: doc("macos-updater-compile.yml").jobs };
  const askers = [jobs.mac.plan, jobs.inner.admission, jobs.smoke.admission, jobs.compile.admission];
  for (const job of askers) {
    assert.match(job["runs-on"], /^ubuntu-/);
    assert.deepEqual(job.permissions, { contents: "read", "pull-requests": "read", actions: "read" });
    assert.equal(job.steps[0].with.ref, "main");
    const step = admissionStep(job);
    assert.equal(step["continue-on-error"], undefined);
    assert.match(step.if, /^\$\{\{ vars\.MAC_ADMISSION != 'off'/);
    assert.match(step.run, /^node scripts\/train\/busy\.mjs admit$/m);
    assert.ok(!/secrets\./.test(JSON.stringify(job)));
  }
  assert.equal(admissionStep(jobs.mac.plan).if, "${{ vars.MAC_ADMISSION != 'off' && steps.plan.outputs.mac == 'true' }}", "a head that needs no Mac is not held");
  assert.equal(jobs.mac.plan.steps.at(-1), admissionStep(jobs.mac.plan));
  assert.equal(jobs.mac.mac.with.asked, "${{ needs.plan.outputs.attempt }}");
  assert.equal(admissionStep(jobs.inner.admission).env.AFTER_LANE, "${{ inputs.asked }}");
  assert.equal(jobs.inner.admission.concurrency, undefined, "the lane belongs to the caller, which a red admission ends");
  assert.deepEqual(PR_MAC_EXCEPTIONS.map((e) => e.key), ["mac", "smoke", "compile"]);
});

test("#4333 wiring: a deferral, and a retry of the failed jobs alone, start no Mac job and are never green", () => {
  const smoke = doc("mac-compile-runner-smoke.yml").jobs, compile = doc("macos-updater-compile.yml").jobs, inner = doc("mac-compile-pr-job.yml").jobs;
  const passed = (attempt) => ({ admission: { result: "success", outputs: { attempt: String(attempt) } } });
  const refused = { admission: { result: "failure", outputs: {} } };
  for (const [key, jobs] of Object.entries({ smoke, compile, build: inner })) {
    const starts = (more) => jobRuns(jobs[key].if, { event: { pull_request: { draft: false } }, ...more });
    assert.equal(starts({ needs: passed(1) }), true, key);
    assert.equal(starts({ needs: refused }), false, key + ": deferred");
    assert.equal(starts({ needs: passed(1), attempt: 2 }), false, key + ": Re-run failed jobs");
    assert.equal(starts({ needs: passed(1), attempt: 2, vars: { MAC_ADMISSION: "off" } }), true, key + ": switched off");
    assert.equal(starts({ needs: passed(2), attempt: 2 }), true, key + ": Re-run all jobs");
    if (key === "build") continue;
    const red = (result, first = passed(1)) => jobRuns(jobs["not-asked"].if, { needs: { ...first, [key]: { result } } });
    assert.deepEqual(["skipped", "success", "failure", "cancelled"].map((r) => red(r)), [true, false, false, false], key);
    assert.match(jobs["not-asked"].steps[0].run, /exit 1$/);
    assert.equal(starts({ needs: passed(1), event: { pull_request: { draft: true } } }), false, key + ": a draft asks for nothing");
  }
  // mac pr: a red plan or a red Mac call makes "mac pr result" red; a skipped build gives no GUI line.
  const result = doc("mac-compile-pr.yml").jobs.result;
  const gui = result.steps.at(-1);
  for (const [MAC, status] of [["success", 1], ["skipped", 0]])
    assert.equal(spawnSync("bash", ["-c", gui.run], { env: { PATH: process.env.PATH, MAC, GUI: "", GITHUB_STEP_SUMMARY: "/dev/null" } }).status, status, MAC);
  assert.match(result.steps[1].env.EXPECT, /"plan": "success"/);
});

test("#4333 wiring: every red run of the three workflows wakes the sweep, which holds the only writing token and tells of its own failure", () => {
  const sweeper = doc("mac-compile-sweep.yml");
  assert.deepEqual(sweeper.on.workflow_run, { workflows: PR_MAC_EXCEPTIONS.map((e) => parseWorkflowYaml(read(e.workflow)).doc.name), types: ["completed"] });
  const { admission, "admission-failed": failed } = sweeper.jobs;
  // A cancelled run too: the merge gate then reads the deferred one before it again.
  assert.match(admission.if, /contains\(fromJSON\('\["failure", "cancelled"\]'\), github\.event\.workflow_run\.conclusion\)/);
  assert.deepEqual(admission.permissions, { contents: "read", "pull-requests": "read", actions: "write", checks: "read", issues: "write" });
  assert.deepEqual(admission.concurrency, { group: "mac-admission-sweep", queue: "max", "cancel-in-progress": false }, "a waiting sweep is not cancelled, which would read as a failure");
  assert.ok(admission["timeout-minutes"] * MIN > 25 * MIN + 10 * MIN);
  assert.equal(admission.steps.at(-1).run, "node scripts/train/busy.mjs sweep");
  assert.equal(admission.steps[0].with.ref, "main");
  for (const [result, tells] of [["failure", true], ["cancelled", true], ["success", false], ["skipped", false]])
    assert.equal(jobRuns(failed.if, { needs: { admission: { result } } }), tells, result);
  assert.ok(!failed.steps.some((s) => s.uses), "it needs no file of the repository");
  // The step itself, with a fake gh.
  const tell = (open) => {
    const work = fs.mkdtempSync(join(dir, "tell-"));
    fs.writeFileSync(join(work, "gh"), `#!/bin/bash\ncase "$2" in *issues\\?*) echo ${open};; */issues) cat body.md > told; printf '%s\\n' "$*" >> told;; *) exit 1;; esac\n`, { mode: 0o755 });
    const r = spawnSync("bash", ["-c", failed.steps[0].run], { cwd: work, encoding: "utf8", env: { PATH: work + ":" + process.env.PATH, TITLE: failed.steps[0].env.TITLE, GITHUB_REPOSITORY: REPO, GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "5" } });
    assert.equal(r.status, 0, r.stderr);
    return fs.existsSync(join(work, "told")) ? fs.readFileSync(join(work, "told"), "utf8") : null;
  };
  assert.equal(failed.steps[0].env.TITLE, FAILED_TITLE);
  assert.match(tell(0), /\[this sweep\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/5\)[\s\S]*`MAC_ADMISSION` to `off`[\s\S]*## Done when\n/);
  assert.equal(tell(1), null, "one issue");
});

// The real jobs of four busy hours, asked for again on the same number of Macs: once as GitHub does it, once with admission.
async function replay(admission) {
  const { macs, jobs } = JSON.parse(read("scripts/tests/fixtures/mac-admission-busy-hours.json"));
  const began = Date.parse("2027-01-04T10:00:00Z");
  const waits = { [RECOVERY]: [], [READY]: [] };
  const queue = [], running = [];
  let next = 0, deferrals = 0, sweeping = false, overdue = 0;
  const w = world();
  const request = async (run, minute) => {
    // A merge group and a train ask GitHub directly.
    const go = !admission || run.cls === RECOVERY || (await w.admit(run, run.run_attempt > 1 ? { GITHUB_TRIGGERING_ACTOR: "github-actions[bot]" } : {})).go;
    if (go) { run.jobs.push(w.job({ run_attempt: run.run_attempt })); queue.push(run); return; }
    deferrals++;
    Object.assign(run, { status: "completed", conclusion: "failure" });
    run.jobs.push(w.refusal({ run_attempt: run.run_attempt, created_at: new Date(began + minute * MIN).toISOString() }));
  };
  const tick = async () => {
    const minute = Math.round((w.now - began) / MIN);
    for (const run of running.filter((r) => r.ends <= minute)) {
      running.splice(running.indexOf(run), 1);
      Object.assign(run, { status: "completed", conclusion: "success" });
    }
    for (const id of w.reruns.splice(0)) { const run = w.runs.find((r) => r.id === id); run.status = "in_progress"; await request(run, minute); }
    for (; next < jobs.length && jobs[next][1] <= minute; next++) {
      const [cls, asked, minutes] = jobs[next], more = { asked, minutes, cls, status: "in_progress" };
      await request(cls === RECOVERY ? w.pressure({ ...more, jobs: [] }) : w.runOf(w.pull(1000 + next), more), minute);
    }
    // GitHub's own order: first asked, first served.
    while (running.length < macs && queue.length) {
      const run = queue.shift();
      Object.assign(run.jobs.at(-1), { status: "in_progress", runner_id: 1 });
      waits[run.cls].push(minute - run.asked);
      run.ends = minute + run.minutes;
      running.push(run);
    }
    const reported = w.reports.filter((i) => i.state === "open").map((i) => i.body).join("\n");
    for (const run of w.runs) if (run.conclusion === "failure" && w.now - deferredSince(run.jobs) > REPORT_MS && !reported.includes(`[run ${run.id}]`)) overdue++;
  };
  w.sleep = async (ms) => { for (const end = w.now + ms; w.now < end;) { w.now += MIN; await tick(); } };
  for (; next < jobs.length || queue.length || running.length || w.runs.some((r) => r.conclusion === "failure") || w.reruns.length;) {
    assert.ok(w.now - began < 48 * 60 * MIN, "the replay ends");
    // A red run wakes the sweep.
    if (w.runs.some((r) => r.conclusion === "failure") && !sweeping) { sweeping = true; await w.sweep({ sleep: w.sleep }); sweeping = false; } else await w.sleep(MIN);
  }
  return { waits, deferrals, overdue, count: jobs.length };
}
test("#4333: a replay of busy hours: merge groups wait less, every deferred head is started in the end, and none waits long unreported", async (t) => {
  const plain = await replay(false), ordered = await replay(true);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  t.diagnostic(JSON.stringify([plain, ordered].map(({ waits, deferrals }) => ({ deferrals, groups: { sum: sum(waits[1]), max: Math.max(...waits[1]) }, pulls: { sum: sum(waits[2]), max: Math.max(...waits[2]) } }))));
  for (const r of [plain, ordered]) assert.equal(r.waits[RECOVERY].length + r.waits[READY].length, r.count, "every job ran once");
  assert.equal(plain.deferrals, 0);
  assert.ok(ordered.deferrals > 0);
  assert.ok(sum(ordered.waits[RECOVERY]) < sum(plain.waits[RECOVERY]));
  // Admission takes back no job that GitHub already has, so the longest single wait can move by a few minutes either way.
  assert.ok(Math.max(...ordered.waits[RECOVERY]) <= Math.max(...plain.waits[RECOVERY]) + 5);
  assert.equal(ordered.overdue, 0, "no head held over 30 minutes without a report");
});
