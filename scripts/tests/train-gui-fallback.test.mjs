// SPDX-License-Identifier: MIT
// #2507: hosted fallback of the main train's GUI legs: selection, proof classification, the open obligation and recovery.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { selectGuiPool, WAIT_MS } from "../train/gui-pool.mjs";
import { candidateShas, covers, HOLD_MS, LABEL, MAX_JUDGED, runOwnerEvidence } from "../train/owner-evidence.mjs";
import { classifyOutcome } from "../train/outcomes.mjs";
import { reservationPlan } from "../train/requeue.mjs";
import { deferredEvidence, describe, gitTools, hostedLegs, POLICY, publish, runnerOk, statusFor, trainVerdict } from "../train/train.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), G = "0".repeat(40);
const snapshot = (ms, state = 1) => Math.floor(ms / 1000) + ":" + state;
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// --- selection ---------------------------------------------------------------------------------------------------------
// events: [{at: ms after the start, job}] replaces the holder's record once the clock reaches `at`.
function pool(options = {}) {
  const { health, holders, done, extra, admitted } = { health: snapshot(NOW), holders: [], done: {}, extra: [], admitted: true, ...options };
  let clock = NOW;
  const calls = { active: 0, job: 0 };
  const record = (j) => (done[j.id] && clock - NOW >= done[j.id].at ? { ...j, status: "completed", conclusion: "success", runner_name: "gui", completed_at: new Date(NOW + done[j.id].at).toISOString(), ...done[j.id].over } : j);
  return selectGuiPool({ admitted, health, ownRunId: "9", now: () => clock, pause: async (ms) => { clock += ms; },
    readActive: async () => { calls.active++; return [...holders.map(record).filter((j) => j.status !== "completed"), ...extra]; },
    readJob: async (id) => { calls.job++; return record(holders.find((j) => j.id === id)); },
  }).then((r) => ({ ...r, waited: clock - NOW, calls }));
}
const holder = (over = {}) => ({ id: 1, run_id: 5, status: "in_progress", labels: ["self-hosted", "modelplan-mac-gui"], created_at: new Date(NOW - 60_000).toISOString(), ...over });
const hostedGui = (id) => ({ id, run_id: id, status: "in_progress", name: "native-hosted-gui (macos-15)", labels: ["macos-15"], created_at: new Date(NOW).toISOString() });

test("#2507: an unavailable GUI pool goes hosted at once, without waiting or reading jobs", async () => {
  for (const health of [undefined, "", "bad", snapshot(NOW, 0), snapshot(NOW - 91_000), snapshot(NOW + 5000)]) {
    const r = await pool({ health });
    assert.deepEqual([r.pool, r.waited, r.calls.active], ["hosted", 0, 0], String(health));
  }
  assert.equal((await pool({ admitted: false })).pool, "hosted");
});

test("#2507: a healthy idle pool is used; this run's own jobs do not occupy it", async () => {
  assert.deepEqual([(await pool()).pool, (await pool()).waited], ["owner", 0]);
  assert.equal((await pool({ holders: [holder({ run_id: 9 })] })).pool, "owner");
});

test("#2507: a healthy occupied pool goes hosted after exactly five minutes", async () => {
  assert.equal(WAIT_MS, 5 * 60_000);
  const r = await pool({ holders: [holder()] });
  assert.deepEqual([r.pool, r.waited], ["hosted", WAIT_MS]);
  assert.equal(r.calls.active, 1, "the wait polls only the job that holds the Mac");
});

test("#2507: a Mac that frees up is used only on evidence from the last 90 seconds", async () => {
  const r = await pool({ holders: [holder()], done: { 1: { at: 200_000 } } });
  assert.equal(r.pool, "owner", "the snapshot has expired, and the GUI job just succeeded on that Mac");
  assert.ok(r.waited >= 200_000 && r.waited < 230_000);
  for (const over of [{ conclusion: "failure" }, { conclusion: "cancelled" }, { runner_name: "" }]) {
    assert.equal((await pool({ holders: [holder()], done: { 1: { at: 200_000, over } } })).pool, "hosted", JSON.stringify(over) + " may mean that the Mac went away");
  }
  assert.equal((await pool({ holders: [holder()], done: { 1: { at: 30_000, over: { conclusion: "cancelled" } } } })).pool, "owner", "the snapshot itself is still fresh");
  const taken = await pool({ holders: [holder()], done: { 1: { at: 30_000 } }, extra: [holder({ id: 1, run_id: 6 })] });
  assert.equal(taken.pool, "hosted", "another job took the Mac first");
});

test("#2507: full hosted capacity never sends a train to the owner pool", async () => {
  const full = [hostedGui(21), hostedGui(22)];
  assert.equal((await pool({ health: snapshot(NOW, 0), extra: full })).pool, "hosted");
  assert.equal((await pool({ holders: [holder()], extra: full })).pool, "hosted", "busy owner pool: still hosted after the wait");
  assert.equal((await pool({ holders: [holder({ status: "queued", created_at: new Date(NOW - 16 * 60_000).toISOString() })] })).waited, 0, "a stalled owner queue is not waited for");
});

// --- proof -------------------------------------------------------------------------------------------------------------
const OWNER = { labels: ["self-hosted", "modelplan-mac-gui"], runner_name: "owner", runner_group_name: "macs" };
const NONGUI = { labels: ["self-hosted", "modelplan-mac-nongui"], runner_name: "owner", runner_group_name: "macs" };
const HOSTED = { labels: ["macos-15"], runner_name: "GitHub Actions 1", runner_group_name: "GitHub Actions" };
let id = 100;
const trainRun = (sha, over = {}) => ({ id: id++, path: ".github/workflows/train.yml", head_sha: sha, head_branch: "main", event: "push", status: "completed", conclusion: "success", run_attempt: 1, html_url: "https://x", updated_at: new Date(NOW - 60_000).toISOString(), ...over });
// mode: owner | hosted. over: leg key -> job fields.
function jobsOf(r, mode, over = {}) {
  const base = { run_id: r.id, head_sha: r.head_sha, run_attempt: r.run_attempt, status: "completed", conclusion: "success" };
  const out = [{ ...base, id: id++, name: "plan", labels: ["ubuntu-latest"], runner_name: "x" }];
  for (const leg of POLICY.legs) {
    const swap = leg.hostedFallback && mode === "hosted";
    out.push({ ...base, id: id++, name: swap ? leg.hostedFallback.job : leg.job, ...(swap ? HOSTED : leg.runner === "owner-gui" ? OWNER : leg.runner === "any" ? HOSTED : NONGUI), ...over[leg.key] });
  }
  out.push({ ...base, id: id++, name: mode === "hosted" ? "train-perf" : "train-perf-hosted", conclusion: "skipped", labels: [], runner_name: "" });
  for (const l of hostedLegs()) out.push({ ...base, id: id++, name: l.caller + " / " + l.name.source.replace(/^\^|\$/g, "").replace(/\\(.)/g, "$1"), ...HOSTED });
  return out;
}
const judge = (r, jobs, carried = []) => trainVerdict({ run: r, jobs, sha: r.head_sha, carried });

test("#2507: a hosted fallback is scoped evidence with named deferrals, never a full pass", () => {
  const r = trainRun(A);
  const full = judge(r, jobsOf(r, "owner"));
  assert.deepEqual([full.state, full.deferred], ["pass", []], "owner hardware: unchanged");
  const v = judge(r, jobsOf(r, "hosted"));
  assert.deepEqual([v.state, v.scope, v.deferred, v.failed], ["scoped-pass", "hosted-fallback", ["native", "perf"], []]);
  assert.equal(statusFor(v.state, "x").state, "neutral");
  assert.equal(describe({ state: v.state, train: v }), "hosted-fallback train passed; owner evidence deferred: native, perf; green unchanged");
  const mixed = jobsOf(r, "owner").map((j) => (j.name === POLICY.legs[0].job ? { ...j, name: POLICY.legs[0].hostedFallback.job, ...HOSTED } : j));
  assert.deepEqual([judge(r, mixed).state, judge(r, mixed).deferred], ["scoped-pass", ["native"]], "one deferred leg is enough");
});

test("#2507: a failure on a hosted Mac stays a failure; the wrong runner or a missing leg is no evidence", () => {
  const r = trainRun(A);
  const failed = (over, map = (j) => j) => { const v = judge(r, jobsOf(r, "hosted", over).filter(Boolean).map(map)); return [v.state, v.failed.map((f) => [f.key, f.cls])]; };
  assert.deepEqual(failed({ native: { conclusion: "failure" } }), ["fail", [["native", "product"]]]);
  assert.deepEqual(failed({ perf: { conclusion: "failure" } }), ["fail", [["perf", "product"]]]);
  assert.deepEqual(failed({ native: { conclusion: "timed_out" } }), ["fail", [["native", "infrastructure"]]]);
  assert.deepEqual(failed({ perf: OWNER }), ["fail", [["perf", "infrastructure"]]]);
  assert.deepEqual(failed({ perf: { conclusion: "skipped" } }), ["fail", [["perf", "missing"]]]);
  assert.deepEqual(failed({ transport: { conclusion: "failure" } }), ["fail", [["transport", "product"]]], "any other failed leg");
  assert.deepEqual(judge(r, [...jobsOf(r, "hosted"), ...jobsOf(r, "owner").filter((j) => j.name === POLICY.legs[0].job)]).failed.map((f) => f.key), ["native"], "both jobs ran: ambiguous");
  assert.ok(!runnerOk({ ...HOSTED, runner_name: "" }, "hosted-gui") && !runnerOk({ ...HOSTED, labels: ["macos-latest"] }, "hosted-gui") && !runnerOk(OWNER, "hosted-gui"));
  const job = { ...HOSTED, conclusion: "cancelled" };
  const jobs = jobsOf(r, "hosted", { native: job }), run = { ...r, created_at: "2026-12-21T10:00:00Z", conclusion: "failure" };
  assert.notEqual(classifyOutcome({ run, verdict: judge(r, jobs), jobs, notes: new Map() }).outcome, "runner admission failure", "a hosted Mac is the admitted runner of a fallback leg");
});

test("#2507: a hosted rerun does not replace a test that failed on owner hardware, but replaces a lost runner", () => {
  const r2 = trainRun(A, { run_attempt: 2 });
  for (const key of ["native", "perf"]) {
    const verdict = (steps) => {
      const first = jobsOf({ ...r2, run_attempt: 1 }, "owner", { [key]: { conclusion: "failure", steps } });
      return judge(r2, jobsOf(r2, "hosted"), first);
    };
    const v = verdict([{ name: "Test", conclusion: "failure" }]);
    assert.deepEqual([v.state, v.failed.map((f) => [f.key, f.cls])], ["fail", [[key, "product"]]]);
    assert.equal(v.legs.find((l) => l.key === key).attempt, 1, "the verdict points at the owner job");
    assert.equal(verdict(undefined).state, "fail", "no step record: keep the failure");
    assert.equal(verdict([{ name: "Test", conclusion: "cancelled" }]).state, "scoped-pass", "the Mac went away before any step failed");
  }
});

test("#2507: a partial rerun keeps the leg that already passed, on either pool", () => {
  const r2 = trainRun(A, { run_attempt: 2 });
  for (const [mode, state] of [["owner", "pass"], ["hosted", "scoped-pass"]]) {
    const first = jobsOf({ ...r2, run_attempt: 1 }, mode);
    assert.equal(judge(r2, [first[0]].map((j) => ({ ...j, run_attempt: 2 })), first).state, state, mode);
  }
});

function github({ trains, jobs, green = G, issues = [], candidates = [], head = trains[0].head_sha, onList = () => {} }) {
  const writes = [];
  let lists = 0;
  const at = (path) => /head_sha=([0-9a-f]{40})/.exec(path)?.[1];
  return { writes,
    all: async (path) => {
      if (path.startsWith("/actions/workflows/train.yml/runs")) { if (!at(path)) { lists++; return onList(lists) ?? trains; } return trains.filter((r) => r.head_sha === at(path)); }
      if (path.startsWith("/actions/workflows/train-ok.yml/runs")) return candidates;
      if (path.startsWith("/issues?")) { assert.ok(path.includes("labels=" + LABEL)); return issues; }
      const m = /^\/actions\/runs\/(\d+)\//.exec(path);
      if (m) return jobs[m[1]];
      throw new Error("unexpected " + path);
    },
    get: async (path) => {
      if (path === "/git/ref/heads/green") return { object: { sha: green } };
      if (path === "/git/ref/heads/main") return { object: { sha: head } };
      if (/check-runs/.test(path)) return { check_runs: [] };
      throw new Error("unexpected " + path);
    },
    post: async (path, body) => { writes.push([path, body]); return { number: 1 }; },
    patch: async (path, body) => { writes.push([path, body]); },
  };
}
const line = (...shas) => ({ firstParent: () => shas, isAncestor: () => true, tree: () => "t", guiClasses: () => ["SomeGuiTests"] });

test("#2507: the publisher posts train-scoped success with the deferred list, neutral train-ok, and leaves green alone", async () => {
  const r = trainRun(A);
  const gh = github({ trains: [r], jobs: { [r.id]: jobsOf(r, "hosted") } });
  const out = await publish({ gh, app: null, git: line(A, G), now: NOW });
  assert.equal(out.next, null);
  assert.deepEqual(gh.writes.map(([path, c]) => [path, c.name, c.conclusion]), [["/check-runs", "train-scoped", "success"], ["/check-runs", "train-ok", "neutral"]]);
  for (const [, check] of gh.writes) for (const text of ["D41KeychainJourneyTests", "DockAccessibilityFrameTests", "without running a test", "performance budgets", "SomeGuiTests"]) assert.ok(check.output.summary.includes(text), text);
  assert.equal(deferredEvidence({ sha: A, train: judge(r, jobsOf(r, "owner")) }, line(A)), "");
});

test("#2507: the deferred list matches the partition: owner classes named, headless classes absent", () => {
  const pkg = JSON.parse(read("desktop/native/tools/ci/native-test-partition.json"));
  assert.equal(pkg.hostedGuiLeg, "disabled", "once the hosted GUI step runs tests again, narrow policy.json's deferred list");
  const { ownerGui, headless } = pkg.packages["app-integration"];
  for (const name of ownerGui) assert.ok(POLICY.legs[0].hostedFallback.deferred.includes(name), name);
  const classes = gitTools().guiClasses("HEAD");
  if (classes) { // null in a checkout without history
    for (const name of ownerGui) assert.ok(classes.includes(name), name);
    assert.deepEqual(classes.filter((name) => headless.includes(name)), []);
  }
});

test("#2507: a candidate with deferred evidence can be reserved again, for full proof at its exact commit", () => {
  const r = trainRun(A);
  assert.equal(reservationPlan({ runs: [r], sha: A, verdict: judge(r, jobsOf(r, "hosted")) }).run, r.id);
  assert.equal(reservationPlan({ runs: [r], sha: A, verdict: judge(r, jobsOf(r, "owner")) }).run, null);
});

// --- obligation and recovery -------------------------------------------------------------------------------------------
const ago = (ms) => ({ updated_at: new Date(NOW - ms).toISOString() });
const issueBy = (body = "", user = 41898282) => ({ number: 7, body, user: { id: user } });
async function sweep(list, { health = undefined, ...rest } = {}) {
  const jobs = Object.fromEntries(list.map(([r, mode, over]) => [r.id, jobsOf(r, mode, over)]));
  const gh = github({ trains: list.map(([r]) => r), jobs, ...rest });
  const out = await runOwnerEvidence({ gh, git: line(...new Set(list.map(([r]) => r.head_sha)), G), health, repo: "o/r", now: () => NOW });
  return { ...out, writes: gh.writes.map(([path]) => path), bodies: gh.writes.map(([, body]) => body) };
}

test("#2507: one incident after two hours, none before, updated in place across commits", async () => {
  assert.deepEqual((await sweep([[trainRun(A, ago(HOLD_MS - 1000)), "hosted"]])).writes, []);
  const opened = await sweep([[trainRun(B, ago(1000)), "hosted"], [trainRun(A, ago(HOLD_MS)), "hosted"]]);
  assert.deepEqual(opened.writes, ["/labels", "/issues"]);
  assert.match(opened.bodies[1].title, /^TRAIN-OWNER-DEFERRED/);
  assert.match(opened.bodies[1].body, /Route: Mac maintenance/);
  const list = [[trainRun(C, ago(500)), "hosted"], [trainRun(A, ago(HOLD_MS)), "hosted"]];
  const updated = await sweep(list, { issues: [issueBy(opened.bodies[1].body)] });
  assert.deepEqual(updated.writes, ["/issues/7"], "a later commit edits the open issue");
  assert.deepEqual((await sweep(list, { issues: [issueBy(updated.bodies[0].body)] })).writes, [], "nothing new: no write");
  assert.deepEqual((await sweep(list, { issues: [issueBy("", 1)] })).writes, ["/labels", "/issues"], "another account's issue is not the incident");
});

test("#2507: a reserved release candidate opens the incident at once", async () => {
  const dispatch = { event: "workflow_dispatch", head_branch: "main", conclusion: "success", created_at: new Date(NOW - 3600_000).toISOString(), display_title: "train-ok candidate " + A };
  const r = trainRun(A, ago(1000));
  const out = await sweep([[r, "hosted"]], { candidates: [dispatch] });
  assert.deepEqual(out.writes, ["/labels", "/issues"]);
  assert.match(out.bodies[1].body, /release candidate without owner evidence/);
  assert.deepEqual((await sweep([[r, "owner"]], { candidates: [dispatch] })).writes, [], "exact owner proof");
  for (const over of [{ display_title: "train-ok" }, { conclusion: "failure" }, { head_branch: "x" }, { created_at: new Date(NOW - 25 * 3600_000).toISOString() }]) assert.deepEqual(candidateShas([{ ...dispatch, ...over }], NOW), []);
  assert.match(read(".github/workflows/train-ok.yml"), /^run-name: \$\{\{ inputs\.candidate_sha && format\('train-ok candidate \{0\}', inputs\.candidate_sha\) \|\| 'train-ok' \}\}$/m);
});

test("#2507: only a full train with passing GUI legs on owner hardware resolves the incident", async () => {
  const old = [trainRun(A, ago(HOLD_MS)), "hosted"], issues = [issueBy("<!-- train-owner-deferred since=1 -->")];
  const closed = await sweep([[trainRun(B), "owner"], old], { issues });
  assert.deepEqual(closed.writes, ["/issues/7/comments", "/issues/7"]);
  assert.equal(closed.bodies[1].state, "closed");
  assert.deepEqual((await sweep([old], { issues, green: A })).writes, ["/issues/7/comments", "/issues/7"], "green reached it");
  assert.deepEqual((await sweep([[trainRun(B), "owner", { native: { conclusion: "failure" } }], old], { issues })).writes, ["/issues/7"], "a failed owner leg covers nothing");
  const r = trainRun(B), scoped = judge(r, jobsOf(r, "owner"));
  assert.equal(covers({ train: scoped }), true);
  assert.equal(covers({ train: { ...scoped, scope: "affected" } }), false, "scoped coverage is not a full verification");
  // The bound ends the walk before green: nothing is proved, so the issue stays.
  const many = Array.from({ length: MAX_JUDGED + 1 }, (_, i) => [trainRun(String(i).padStart(40, "e"), { conclusion: "cancelled" }), "owner", { transport: { conclusion: "failure" }, native: { conclusion: "cancelled" } }]);
  assert.deepEqual((await sweep(many, { issues })).writes, []);
});

test("#2507: recovery starts one full train on main's head, only with a fresh online pool and an idle train", async () => {
  const D = "/actions/workflows/train.yml/dispatches", health = snapshot(NOW);
  const r = trainRun(A, ago(1000));
  const ok = await sweep([[r, "hosted"]], { health });
  assert.deepEqual([ok.writes, ok.bodies], [[D], [{ ref: "main" }]]);
  for (const bad of [undefined, snapshot(NOW, 0), snapshot(NOW - 91_000)]) assert.deepEqual((await sweep([[r, "hosted"]], { health: bad })).writes, [], String(bad));
  assert.deepEqual((await sweep([[r, "owner"]], { health })).writes, [], "nothing outstanding");
  assert.deepEqual((await sweep([[r, "hosted"]], { health, head: B })).writes, [], "main moved");
  const active = trainRun(B, { status: "queued", conclusion: null });
  assert.deepEqual((await sweep([[active, "hosted"], [r, "hosted"]], { health })).writes, [], "a train is waiting");
  assert.deepEqual((await sweep([[r, "hosted"]], { health, onList: (n) => (n === 2 ? [active, r] : undefined) })).writes, [], "a train appeared before the write");
  assert.deepEqual((await sweep([[trainRun(B), "owner", { native: { conclusion: "failure" } }], [r, "hosted"]], { health })).writes, [], "a red train belongs to the red path");
  assert.deepEqual((await sweep([[trainRun(A, { event: "workflow_dispatch", ...ago(1000) }), "hosted"]], { health })).writes, [], "no loop when the recovery train falls back too");
  assert.ok((await sweep([[trainRun(A, { event: "workflow_dispatch", ...ago(HOLD_MS) }), "hosted"]], { health })).writes.includes(D), "one more try after the hold");
});

// --- workflow wiring ---------------------------------------------------------------------------------------------------
test("#2507: train.yml decides before runs-on, and exactly one job serves each GUI leg", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const own = "needs.gui-pool.result == 'success' && needs.gui-pool.outputs.pool == 'owner' && needs.gui-pool.outputs.attempt == github.run_attempt";
  assert.equal(jobs["gui-pool"]["runs-on"], "ubuntu-latest");
  assert.ok(jobs["gui-pool"]["timeout-minutes"] * 60_000 > WAIT_MS + 60_000);
  assert.deepEqual(jobs["gui-pool"].permissions, { contents: "read", actions: "read" });
  assert.equal(jobs["gui-pool"].steps.at(-1).env.POOL_STATE, "${{ vars.MAC_GUI_POOL_STATE }}");
  assert.equal(jobs.native.with.task, "${{ " + own + " && 'native' || 'native-hosted-gui' }}");
  assert.equal(jobs.native.with.os, "${{ " + own + " && 'macos-latest' || 'macos-15' }}");
  assert.ok(jobs.perf.if.includes("&& " + own + " &&"));
  assert.ok(jobs["perf-hosted"].if.includes("&& !(" + own + ") &&"));
  assert.ok(jobs["perf-hosted"].needs.includes("perf"), "a failed-jobs rerun evaluates the hosted job again");
  for (const name of ["native", "perf", "perf-hosted"]) assert.ok(jobs[name].if.startsWith("${{ !cancelled() && needs.plan.result == 'success' &&"), name + ": a failed selector still runs it");
  assert.equal(jobs["perf-hosted"].name, POLICY.legs.find((l) => l.key === "perf").hostedFallback.job);
  assert.equal(jobs["perf-hosted"]["runs-on"], "macos-15");
});

test("#2507: the hosted measurement is desktop.yml's harness with report-only budgets", () => {
  const steps = (file, job) => parseWorkflowYaml(read(".github/workflows/" + file)).doc.jobs[job].steps.filter((s) => s.run).map((s) => [s.name, s.run.replace(" --report-only", "")]);
  assert.deepEqual(steps("train.yml", "perf-hosted"), steps("desktop.yml", "perf"));
  assert.match(read(".github/workflows/train.yml"), /perf_report\.py --report-only --dir/);
});

test("#2507: the sweep runs the obligation check with the workflow token only", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/mac-compile-sweep.yml")).doc;
  const job = jobs["owner-evidence"];
  assert.deepEqual(job.permissions, { contents: "read", checks: "read", actions: "write", issues: "write" });
  assert.equal(job.environment, undefined);
  assert.deepEqual(job.steps.at(-1).env, { POOL_STATE: "${{ vars.MAC_GUI_POOL_STATE }}", GITHUB_TOKEN: "${{ github.token }}" });
  assert.match(job.if, /github\.ref == 'refs\/heads\/main' && vars\.MAIN_TRAIN == 'on'/);
});
