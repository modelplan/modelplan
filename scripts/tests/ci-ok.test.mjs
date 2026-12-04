// SPDX-License-Identifier: MIT
// WP3 shadow checks linux-ok / mac-ok (scripts/ci-ok): the class table against the workflows, the fail-closed verdicts
// (skipped tail leg blocks, out-of-scope reports green, cancelled blocks, missing blocks at the deadline), and the shadow
// comparison with modelplan-gates.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as R from "../merge-gates/rules.mjs";
import { CHECKS, FAILURE, PENDING, SUCCESS, SELF_WORKFLOW, TABLE, classOf, judgeCommit, judgeGroup, judgePr, parseVerdict, requiredQueue, settle, verdictLine } from "../ci-ok/judge.mjs";
import { ENFORCE_AFTER_GROUPS, compareVerdicts } from "../ci-ok/compare.mjs";

const root = new URL("../..", import.meta.url).pathname;
const wfDir = join(root, ".github/workflows");
const REPO = "modelplan/modelplan";
const G = "1".repeat(40), M = "2".repeat(40), H = "a".repeat(40);
const T0 = Date.parse("2026-12-03T10:00:00Z");
const NOW = T0 + 10 * 60 * 1000;

let nextId = 100;
// A merge_group run of one workflow on commit sha, with its check suite.
const qrun = (path, { conclusion = "success", status = "completed", sha = G } = {}) => {
  const id = nextId++;
  return { id, workflow_id: path, path, name: path.split("/").pop(), status, conclusion, head_sha: sha, check_suite_id: id * 10,
    head_repository: { full_name: REPO }, head_branch: "gh-readonly-queue/main/pr-7-" + M, event: "merge_group", pull_requests: [], created_at: new Date(T0).toISOString() };
};
const check = (run, name, { conclusion = "success", status = "completed" } = {}) => ({ id: nextId++, name, status, conclusion, check_suite: { id: run.check_suite_id }, started_at: new Date(T0).toISOString() });
const queue = (over = {}) => R.QUEUE_WORKFLOWS.map((p) => qrun(p, over[p] ?? {}));
const job = (name, conclusion = "success", steps = []) => ({ id: nextId++, name, status: "completed", conclusion, steps: steps.map((s) => ({ name: s, conclusion: "success" })), started_at: new Date(T0).toISOString() });
const desktopRun = (runs) => runs.find((r) => r.path === R.DESKTOP_WORKFLOW);
const commit = (cls, runs, extra = {}) => judgeCommit({ cls, sha: G, queueRuns: runs, queueCheckRuns: runs.map((r) => check(r, "build")), repo: REPO, now: NOW, ...extra });

// ---- the class table ----
const workflowFiles = readdirSync(wfDir).filter((f) => f.endsWith(".yml"));
const onBlock = (text) => /^on:\n((?:[ #].*\n|\n)+)/m.exec(text)?.[1] ?? "";
const prOrQueue = workflowFiles.filter((f) => /^ {2}(pull_request|merge_group):/m.test(onBlock(readFileSync(join(wfDir, f), "utf8"))));

test("every pull_request or merge_group workflow is classed once; unknown runs fall to linux-ok", () => {
  const listed = [...Object.keys(TABLE.workflows), ...Object.keys(TABLE.ignore)];
  assert.equal(new Set(listed).size, listed.length, "a workflow is listed twice");
  for (const f of prOrQueue) assert.ok(listed.includes(".github/workflows/" + f), f + " is not in scripts/ci-ok/checks.json");
  for (const p of listed) assert.ok(workflowFiles.includes(p.split("/").pop()), p + " does not exist");
  for (const c of Object.values(TABLE.workflows)) assert.ok(["linux", "mac"].includes(c));
  for (const why of Object.values(TABLE.ignore)) assert.ok(why.length > 10);
  assert.equal(classOf(".github/workflows/brand-new.yml"), "linux");
  assert.equal(classOf(SELF_WORKFLOW), null);
  assert.equal(classOf(".github/workflows/desktop.yml"), "mac");
  assert.equal(classOf(R.ANCHOR_WORKFLOW), "linux");
});

test("every queue workflow is required by exactly one check, and only gate machinery is ignored", () => {
  const both = [...requiredQueue("linux"), ...requiredQueue("mac")].sort();
  assert.deepEqual(both, [...R.QUEUE_WORKFLOWS].sort());
  assert.deepEqual(Object.keys(TABLE.ignore).sort(), [SELF_WORKFLOW, ...R.SELF_WORKFLOWS].sort());
  assert.deepEqual(Object.values(CHECKS).sort(), ["linux", "mac"]);
});

test("ci-ok.yml always reports both checks on pull_request and merge_group, from the default branch's scripts", () => {
  const text = readFileSync(join(wfDir, "ci-ok.yml"), "utf8");
  const on = onBlock(text);
  assert.match(on, /^ {2}pull_request:/m);
  assert.match(on, /^ {2}merge_group:/m);
  assert.doesNotMatch(on, /paths/, "scope is decided inside the workflows, never by paths:");
  assert.doesNotMatch(text, /^\s+if:/m, "neither job may be skipped");
  assert.deepEqual([...text.matchAll(/^ {2}([a-z-]+):\n {4}runs-on:/gm)].map((m) => m[1]), ["linux-ok", "mac-ok"]);
  assert.equal((text.match(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/g) ?? []).length, 2);
  assert.equal((text.match(/persist-credentials: false/g) ?? []).length, 2);
  assert.match(text, /run\.mjs --check linux-ok/);
  assert.match(text, /run\.mjs --check mac-ok/);
  assert.doesNotMatch(text, /secrets\./);
});

test("the old gate never waits for or reads a ci-ok run", () => {
  const pending = { ...qrun(SELF_WORKFLOW, { status: "in_progress", conclusion: null }) };
  const runs = [...queue(), pending];
  assert.equal(R.ciState(runs, [], { required: R.QUEUE_WORKFLOWS, scope: R.queueRunScope(REPO) }).state, R.SUCCESS);
  const red = check(pending, "linux-ok", { conclusion: "failure" });
  assert.equal(R.queueCheckState(runs, [red], REPO).state, R.SUCCESS);
});

// ---- merge-queue commit ----
const notNeeded = () => [job("queue-scope", "success", ["GUI share not needed"]), job("native (macos-latest) / native (macos-latest)", "skipped")];

test("all green: both checks pass; out-of-scope group (GUI share not needed) is reported green", () => {
  const runs = queue();
  assert.equal(commit("linux", runs).state, SUCCESS);
  const r = commit("mac", runs, { desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id });
  assert.deepEqual([r.state, r.why], [SUCCESS, "GUI share not needed"]);
});

test("a skipped tail GUI leg blocks mac-ok", () => {
  const runs = queue();
  const jobs = [job("queue-scope"), job("gui-scope"), job("gui-defer"), job("gui-pool"),
    // A reusable-workflow job skipped before it expanded keeps its matrix expression in its name (real merge-group runs).
    job("native (${{ matrix.os }})", "skipped"), job("native-hosted (${{ matrix.os }})", "skipped")];
  const r = commit("mac", runs, { desktopJobs: jobs, desktopRunId: desktopRun(runs).id });
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /GUI leg skipped or missing/);
  // linux-ok does not judge desktop.yml
  assert.equal(commit("linux", runs).state, SUCCESS);
});

test("a GUI leg that ran green passes; a deferred one without a verified cover fails", () => {
  const runs = queue();
  const ran = [job("queue-scope"), job("gui-scope"), job("gui-defer"), job("native (macos-latest) / native (macos-latest)")];
  assert.equal(commit("mac", runs, { desktopJobs: ran, desktopRunId: desktopRun(runs).id }).state, SUCCESS);
  const deferred = [job("queue-scope"), job("gui-scope"), job("gui-defer", "success", ["GUI covered by a later group"]), job("native (${{ matrix.os }})", "skipped")];
  const r = commit("mac", runs, { desktopJobs: deferred, guiCover: null, desktopRunId: desktopRun(runs).id });
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /deferred/);
});

test("desktop jobs not read is pending, never green", () => {
  const runs = queue();
  assert.deepEqual(commit("mac", runs).state, PENDING);
});

test("a cancelled run or a cancelled job blocks its check only", () => {
  const runs = queue({ ".github/workflows/u11-cockpit.yml": { conclusion: "cancelled" } });
  const r = commit("linux", runs);
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /cancelled/);
  assert.equal(commit("mac", runs, { desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id }).state, SUCCESS);
  const green = queue();
  const ci = green.find((x) => x.path === R.ANCHOR_WORKFLOW);
  const checks = [...green.map((x) => check(x, "build")), check(ci, "checks", { conclusion: "cancelled" })];
  const j = judgeCommit({ cls: "linux", sha: G, queueRuns: green, queueCheckRuns: checks, repo: REPO, now: NOW });
  assert.equal(j.state, FAILURE);
  assert.match(j.why, /checks cancelled/);
});

test("a missing required workflow is pending, and a failure at the deadline", () => {
  const runs = queue().filter((x) => x.path !== ".github/workflows/u11-cockpit.yml");
  const r = commit("linux", runs);
  assert.equal(r.state, PENDING);
  assert.match(r.why, /u11-cockpit/);
  assert.equal(settle(r, { now: NOW, deadline: NOW + 1 }).state, PENDING);
  assert.equal(settle(r, { now: NOW, deadline: NOW }).state, FAILURE);
  // Past the gate's queued cap it fails without waiting for the deadline.
  const late = judgeCommit({ cls: "linux", sha: G, queueRuns: runs, queueCheckRuns: [], repo: REPO, now: T0 + R.QUEUED_WAIT_MS + 60000 });
  assert.equal(late.state, FAILURE);
  assert.match(late.why, /timed out/);
});

test("stricter than the gate: a required queue run that ran nothing (skipped) fails", () => {
  const runs = queue({ ".github/workflows/repo-checks.yml": { conclusion: "skipped" } });
  assert.equal(R.ciState(runs, [], { required: R.QUEUE_WORKFLOWS, scope: R.queueRunScope(REPO) }).state, R.SUCCESS, "the gate reads it as green");
  const r = commit("linux", runs);
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /required run skipped/);
});

test("statuses are split by context: mac-compile goes to mac-ok", () => {
  const runs = queue();
  const statuses = [{ context: "mac-compile", state: "failure" }, { context: "modelplan-gates", state: "failure" }];
  assert.equal(commit("linux", runs, { queueStatuses: statuses }).state, SUCCESS);
  assert.equal(commit("mac", runs, { queueStatuses: statuses, desktopJobs: notNeeded() }).state, FAILURE);
});

test("the group head is green only when every earlier entry is", () => {
  const ok = { state: SUCCESS, why: "x" };
  assert.equal(judgeGroup(ok, [{ sha: M, ...ok }]).state, SUCCESS);
  const r = judgeGroup(ok, [{ sha: M, state: PENDING, why: "running" }, { sha: H, state: FAILURE, why: "failed: a" }]);
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /^group member aaaaaaaa failed/);
  assert.equal(judgeGroup(ok, [{ sha: M, state: PENDING, why: "running" }]).state, PENDING);
  assert.equal(judgeGroup({ state: FAILURE, why: "f" }).state, FAILURE);
});

// ---- pull request head ----
const ME = { login: "guanbear", id: 11829005 };
const pr = { number: 7, user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } };
const prun = (path, conclusion = "success", over = {}) => ({ id: nextId++, workflow_id: path, path, name: path.split("/").pop(), status: "completed", conclusion, head_sha: H,
  head_repository: { full_name: REPO }, head_branch: "feature/x", event: "pull_request", pull_requests: [{ number: 7 }], ...over });
const docs = [{ filename: "docs/x.md" }];

test("an out-of-scope PR (docs only, no desktop run) gets both checks green", () => {
  const runs = [prun(R.ANCHOR_WORKFLOW), prun(".github/workflows/repo-checks.yml")];
  assert.equal(judgePr({ cls: "linux", pr, runs, files: docs }).state, SUCCESS);
  const mac = judgePr({ cls: "mac", pr, runs, files: docs });
  assert.equal(mac.state, SUCCESS);
});

test("a PR without its ci.yml run is pending for linux-ok; files not read is pending", () => {
  assert.equal(judgePr({ cls: "linux", pr, runs: [prun(".github/workflows/repo-checks.yml")], files: docs }).state, PENDING);
  assert.equal(judgePr({ cls: "linux", pr, runs: [prun(R.ANCHOR_WORKFLOW)], files: null }).state, PENDING);
});

test("a native PR needs a green mac-compile for mac-ok; a failed one or a failed desktop run blocks", () => {
  const native = [{ filename: "desktop/native/App/A.swift" }];
  const runs = [prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW)];
  assert.equal(judgePr({ cls: "mac", pr, runs, files: native }).state, PENDING);
  assert.equal(judgePr({ cls: "mac", pr, runs, files: native, statuses: [{ context: "mac-compile", state: "success" }] }).state, SUCCESS);
  assert.equal(judgePr({ cls: "mac", pr, runs, files: native, statuses: [{ context: "mac-compile", state: "failure" }] }).state, FAILURE);
  const red = [prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW, "cancelled")];
  assert.equal(judgePr({ cls: "mac", pr, runs: red, files: native, statuses: [{ context: "mac-compile", state: "success" }] }).state, FAILURE);
  assert.equal(judgePr({ cls: "linux", pr, runs: red, files: native }).state, SUCCESS, "desktop.yml is mac-ok's");
});

test("a PR GUI dispatch run at the head is not judged as the PR's desktop run (as in the gate)", () => {
  const gui = prun(R.DESKTOP_WORKFLOW, "failure", { event: "workflow_dispatch", display_title: "desktop PR GUI #7 @ " + H, pull_requests: [] });
  const runs = [prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW), gui];
  assert.equal(judgePr({ cls: "mac", pr, runs, files: docs }).state, SUCCESS);
});

// ---- verdict records and the shadow comparison ----
test("verdict lines round-trip", () => {
  const line = verdictLine({ check: "mac-ok", state: "failure", sha: G, mode: "shadow", why: "group failed:\nnative" });
  assert.deepEqual(parseVerdict(line), { check: "mac-ok", state: "failure", sha: G, mode: "shadow", why: "group failed: native" });
  assert.equal(parseVerdict("mac-ok success sha=short mode=shadow: x"), null);
});

test("D558: enforcement follows 10 agreeing queue groups", () => {
  assert.equal(ENFORCE_AFTER_GROUPS, 10);
});

test("compareVerdicts separates review-only gate failures from lax and strict disagreements", () => {
  const ok = { state: "success" }, bad = { state: "failure" };
  assert.equal(compareVerdicts({ state: "success" }, { "linux-ok": ok, "mac-ok": ok }).direction, "same");
  assert.equal(compareVerdicts({ state: "failure", description: "group failed: ci" }, { "linux-ok": ok, "mac-ok": bad }).direction, "same");
  assert.equal(compareVerdicts({ state: "failure", description: "#12: VERDICT block (macrevb)" }, { "linux-ok": ok, "mac-ok": ok }).direction, "review-only");
  const lax = compareVerdicts({ state: "failure", description: "group member #3 failed: desktop" }, { "linux-ok": ok, "mac-ok": ok });
  assert.deepEqual([lax.direction, lax.agree], ["lax", false]);
  assert.equal(compareVerdicts({ state: "failure", description: "Reference: none in a reader PR needs the reference-none-ok label" }, { "linux-ok": ok, "mac-ok": ok }).direction, "review-only");
  assert.equal(compareVerdicts({ state: "failure", description: "failed: ci cancelled upstream" }, { "linux-ok": ok, "mac-ok": ok }).direction, "lax");
  assert.equal(compareVerdicts({ state: "success" }, { "linux-ok": bad, "mac-ok": ok }).direction, "strict");
  assert.equal(compareVerdicts({ state: "pending" }, { "linux-ok": ok, "mac-ok": ok }).direction, "undecided");
  assert.equal(compareVerdicts({ state: "success" }, { "linux-ok": ok, "mac-ok": null }).direction, "undecided");
});
