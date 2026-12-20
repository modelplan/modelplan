// SPDX-License-Identifier: MIT
// WP3 shadow checks linux-ok / mac-ok (scripts/ci-ok): the class table against the workflows, the fail-closed verdicts
// (skipped tail leg blocks, out-of-scope reports green, cancelled blocks, missing blocks at the deadline), and the shadow
// comparison with modelplan-gates.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as R from "../merge-gates/rules.mjs";
import { CHECKS, FAILURE, FINAL_JOB, PENDING, REUSE_STEP, SUCCESS, SELF_WORKFLOW, TABLE, classOf, judgeCommit, judgeGroup, judgePr, judgeProducerRun, judgeReuse, parseVerdict, producers, requiredQueue, verdictLine } from "../ci-ok/judge.mjs";
import { finalVerdict } from "../ci-ok/final.mjs";
import { ENFORCE_AFTER_GROUPS, compareVerdicts, readiness } from "../ci-ok/compare.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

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
// WP3.1: the jobs of each Linux producer run: its scope job and its final result job, green unless overridden per workflow path.
const scopeJobOf = (path) => TABLE.producers[path]?.scope;
const producerJobs = (r, over = {}) => over[r.path] ?? [...(scopeJobOf(r.path) ? [job(scopeJobOf(r.path))] : []), job(FINAL_JOB)];
const jobsFor = (runs, over = {}) => Object.fromEntries(runs.filter((r) => TABLE.producers[r.path]).map((r) => [r.id, producerJobs(r, over)]));
const commit = (cls, runs, extra = {}) => judgeCommit({ cls, sha: G, queueRuns: runs, queueCheckRuns: runs.map((r) => check(r, "build")), jobsByRun: jobsFor(runs), repo: REPO, now: NOW, ...extra });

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
  // The gate's own machinery, plus the named report-only runs: the D709 Rocket run and the D815 opt-in TE fidelity report.
  const REPORT_ONLY = ".github/workflows/rocket-widget-report.yml", FIDELITY_REPORT = ".github/workflows/te-fidelity-report.yml";
  assert.deepEqual(Object.keys(TABLE.ignore).sort(), [SELF_WORKFLOW, ...R.SELF_WORKFLOWS, REPORT_ONLY, FIDELITY_REPORT].sort());
  assert.match(TABLE.ignore[REPORT_ONLY], /D709/);
  assert.match(TABLE.ignore[FIDELITY_REPORT], /D815/);
  for (const report of [REPORT_ONLY, FIDELITY_REPORT]) {
    assert.equal(classOf(report), null);
    assert.ok(!R.QUEUE_WORKFLOWS.includes(report));
  }
  assert.deepEqual(Object.values(CHECKS).sort(), ["linux", "mac"]);
});

test("ci-ok.yml always reports both checks on pull_request and merge_group, from the default branch's scripts", () => {
  const text = readFileSync(join(wfDir, "ci-ok.yml"), "utf8");
  const on = onBlock(text);
  assert.match(on, /^ {2}pull_request:/m);
  assert.match(on, /^ {2}merge_group:/m);
  assert.match(on, /^ {2}workflow_run:/m);
  assert.doesNotMatch(on, /paths/, "scope is decided inside the workflows, never by paths:");
  assert.doesNotMatch(text, /^\s+if:/m, "neither job may be skipped");
  assert.deepEqual([...text.matchAll(/^ {2}([a-z-]+):\n(?: {4}name: .*\n)? {4}runs-on:/gm)].map((m) => m[1]), ["linux-ok-judge", "mac-ok"]);
  // WP3.1: the only check run named linux-ok is the published one; the job computing it carries another name.
  assert.match(text, /^ {2}linux-ok-judge:\n {4}name: linux-ok judge\n/m);
  assert.doesNotMatch(text, /^ {4}name: linux-ok\s*$/m);
  assert.equal((text.match(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/g) ?? []).length, 2);
  assert.equal((text.match(/persist-credentials: false/g) ?? []).length, 2);
  assert.match(text, /run\.mjs --check linux-ok/);
  assert.match(text, /run\.mjs --check mac-ok/);
  assert.doesNotMatch(text, /secrets\./);
});

test("a job never holds a runner while waiting for other checks: single pass, capped at 3 minutes, no polling", () => {
  const text = readFileSync(join(wfDir, "ci-ok.yml"), "utf8");
  const caps = [...text.matchAll(/timeout-minutes: (\d+)/g)].map((m) => Number(m[1]));
  assert.equal(caps.length, 2);
  for (const c of caps) assert.ok(c <= 3, "timeout-minutes must be at most 3");
  assert.doesNotMatch(text, /\bsleep\b|\bwhile\b|\buntil\b/, "no shell wait loop in the workflow");
  for (const f of readdirSync(join(root, "scripts/ci-ok")).filter((n) => n.endsWith(".mjs"))) {
    const src = readFileSync(join(root, "scripts/ci-ok", f), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    assert.doesNotMatch(src, /setTimeout|setInterval|\bsleep\b|for \(;;\)|while \(true\)/, f + " must not wait or poll");
  }
});

test("ci-ok watches the shared completion triggers plus mac-compile for mac-ok", () => {
  const list = (file) => [...(/workflows:\n((?:\s+- .+\n)+)/.exec(readFileSync(join(wfDir, file), "utf8"))?.[1] ?? "").matchAll(/- (.+)/g)].map((m) => m[1]);
  const requiredGateOnly = ["merge-gates probe", "mac-compile runner smoke", "macOS updater compile"];
  assert.deepEqual(list("ci-ok.yml"), list("merge-gates.yml").filter((n) => !requiredGateOnly.includes(n)).concat("mac-compile"));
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
  const cockpit = ".github/workflows/u11-cockpit.yml";
  const runs = queue({ [cockpit]: { conclusion: "cancelled" } });
  const cancelled = { [cockpit]: [job("queue-scope"), job("webkit", "cancelled"), job(FINAL_JOB, "cancelled")] };
  const r = commit("linux", runs, { jobsByRun: jobsFor(runs, cancelled) });
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /cancelled/);
  assert.equal(commit("mac", runs, { desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id }).state, SUCCESS);
  // WP3.1: a cancelled Linux job fails linux-ok even when the final job (which may not need it) is green.
  const green = queue();
  const j = commit("linux", green, { jobsByRun: jobsFor(green, { [R.ANCHOR_WORKFLOW]: [job("queue-reuse"), job("checks", "cancelled"), job(FINAL_JOB)] }) });
  assert.equal(j.state, FAILURE);
  assert.match(j.why, /checks cancelled/);
  // Astra r1 finding 1: a cancelled macOS leg of ci.yml stays visible in linux-ok until mac-ok owns it (WP3.2).
  const macLeg = commit("linux", green, { jobsByRun: jobsFor(green, { [R.ANCHOR_WORKFLOW]: [job("queue-reuse"), job("claude-code-macos", "cancelled"), job("mac-tail / defer"), job(FINAL_JOB)] }) });
  assert.equal(macLeg.state, FAILURE, macLeg.why);
  assert.match(macLeg.why, /claude-code-macos cancelled/);
});

test("a missing required workflow is pending, and a failure past the queued cap", () => {
  const runs = queue().filter((x) => x.path !== ".github/workflows/u11-cockpit.yml");
  const r = commit("linux", runs);
  assert.equal(r.state, PENDING);
  assert.match(r.why, /u11-cockpit/);
  // Past the gate's queued cap it fails without waiting for the deadline.
  const late = judgeCommit({ cls: "linux", sha: G, queueRuns: runs, queueCheckRuns: [], repo: REPO, now: T0 + R.QUEUED_WAIT_MS + 60000 });
  assert.equal(late.state, FAILURE);
  assert.match(late.why, /timed out/);
});

test("a skipped repo-checks queue run leaves merge-gates pending and fails linux-ok", () => {
  const runs = queue({ ".github/workflows/repo-checks.yml": { conclusion: "skipped" } });
  const gate = R.ciState(runs, [], { required: R.QUEUE_WORKFLOWS, scope: R.queueRunScope(REPO) });
  assert.equal(gate.state, R.PENDING);
  assert.match(gate.why, /workflow skipped/);
  const r = commit("linux", runs);
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /run skipped \(no result job ran\)/);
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
  // WP3.1: every producer runs on every PR (scope inside the workflow): out of scope = scope job green, tests skipped, result green.
  const runs = producers().map((p) => prun(p));
  assert.equal(judgePr({ cls: "linux", pr, runs, files: docs, jobsByRun: jobsFor(runs) }).state, SUCCESS);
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
  const linuxRed = [...producers().map((p) => prun(p)), prun(R.DESKTOP_WORKFLOW, "cancelled")];
  assert.equal(judgePr({ cls: "linux", pr, runs: linuxRed, files: native, jobsByRun: jobsFor(linuxRed) }).state, SUCCESS, "desktop.yml is mac-ok's");
});

test("a PR GUI dispatch run at the head is not judged as the PR's desktop run (as in the gate)", () => {
  const gui = prun(R.DESKTOP_WORKFLOW, "failure", { event: "workflow_dispatch", display_title: "desktop PR GUI #7 @ " + H, pull_requests: [] });
  const runs = [prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW), gui];
  assert.equal(judgePr({ cls: "mac", pr, runs, files: docs }).state, SUCCESS);
});

test("D709-3: a queued, failed or cancelled Rocket report changes neither linux-ok nor mac-ok", () => {
  const report = ".github/workflows/rocket-widget-report.yml";
  const native = [{ filename: "desktop/native/App/A.swift" }];
  const green = [...producers().map((p) => prun(p)), prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW)];
  const statuses = [{ context: "mac-compile", state: "success" }];
  const verdicts = (runs) => ({
    linux: judgePr({ cls: "linux", pr, runs, files: native, jobsByRun: jobsFor(runs) }),
    mac: judgePr({ cls: "mac", pr, runs, files: native, statuses }),
  });
  const base = verdicts(green);
  assert.equal(base.linux.state, SUCCESS);
  assert.equal(base.mac.state, SUCCESS);
  for (const odd of [{ status: "queued", conclusion: null }, { conclusion: "failure" }, { conclusion: "cancelled" }, { conclusion: "timed_out" }, { conclusion: "skipped" }]) {
    const withReport = verdicts([...green, prun(report, odd.conclusion, odd.status ? { status: odd.status } : {})]);
    assert.deepEqual(withReport, base, JSON.stringify(odd));
  }
  // The same in a merge group: the report is never a required queue workflow and never read.
  const runs = queue();
  const baseQueue = [commit("linux", runs), commit("mac", runs, { desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id })];
  for (const conclusion of ["failure", "cancelled"]) {
    const extra = [...runs, qrun(report, { conclusion })];
    assert.deepEqual([commit("linux", extra), commit("mac", extra, { desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id })], baseQueue, conclusion);
  }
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

// macrevb-1476-4
const okV = { state: "success" }, badV = { state: "failure" };
const both = { "linux-ok": okV, "mac-ok": okV };

test("macrevb-1476-4: a constituent PR's CI failure in a group is CI (lax), a review reason stays review-only", () => {
  for (const d of ["#12: failed: ci cancelled upstream (timed out or stopped; re-run it)", "#12: running: desktop", "#12: waiting for mac-compile at this head", "#12: timed out (queued cap)"])
    assert.equal(compareVerdicts({ state: "failure", description: d }, both).direction, "lax", d);
  assert.equal(compareVerdicts({ state: "failure", description: "#12: VERDICT block (macrevb)" }, both).direction, "review-only");
  assert.equal(compareVerdicts({ state: "failure", description: "#12: tier 2: needs VERDICT (macrev2) merge" }, both).direction, "review-only");
});

test("macrevb-1476-4: one verdict alone is never agreement", () => {
  for (const v of [{ "linux-ok": badV, "mac-ok": null }, { "linux-ok": null, "mac-ok": badV }, { "linux-ok": okV }, { "linux-ok": badV, "mac-ok": { state: "pending" } }])
    assert.equal(compareVerdicts({ state: "failure", description: "group failed: x" }, v).direction, "undecided");
  assert.equal(compareVerdicts({ state: "failure", description: "group failed: x" }, { "linux-ok": badV, "mac-ok": okV }).direction, "same");
});

test("macrevb-1476-4: ready only after ten complete, consecutive agreements", () => {
  const same = () => compareVerdicts({ state: "success" }, both);
  const ten = Array.from({ length: 10 }, same);
  assert.deepEqual(readiness(ten), { consecutiveAgree: 10, enforceAfter: 10, ready: true });
  const ciFail = compareVerdicts({ state: "failure", description: "#3: failed: ci failure" }, both);
  const missing = compareVerdicts({ state: "success" }, { "linux-ok": okV, "mac-ok": null });
  const unobserved = compareVerdicts({ state: "success" }, { "linux-ok": null, "mac-ok": null }); // a queue commit ci-ok never judged
  const review = compareVerdicts({ state: "failure", description: "#3: VERDICT block (macrevb)" }, both);
  for (const odd of [ciFail, missing, unobserved, review]) {
    const seq = [...ten.slice(0, 5), odd, ...ten.slice(0, 5)];
    assert.equal(readiness(seq).ready, false, odd.direction);
    assert.equal(readiness(seq).consecutiveAgree, 5);
  }
});

// macrevb-1476-6: an API error's free text never reaches shared output.
test("macrevb-1476-6: API error bodies stay out of logs, the verdict annotation and the summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-"));
  const MARK = "SECRET-MARKER-7f3a";
  writeFileSync(join(dir, "mock.mjs"), "globalThis.fetch = async () => new Response(" + JSON.stringify(JSON.stringify({ message: MARK })) + ", { status: 403, headers: { 'content-type': 'application/json' } });\n");
  writeFileSync(join(dir, "event.json"), JSON.stringify({ pull_request: { number: 7, user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } } }));
  writeFileSync(join(dir, "summary.md"), "");
  const r = spawnSync(process.execPath, ["--import", join(dir, "mock.mjs"), join(root, "scripts/ci-ok/run.mjs"), "--check", "linux-ok"], {
    encoding: "utf8", timeout: 30000,
    env: { ...process.env, GITHUB_TOKEN: "x", GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: join(dir, "event.json"),
      GITHUB_STEP_SUMMARY: join(dir, "summary.md"), CI_OK_MODE: "", CI_OK_SHA: H } });
  const summary = readFileSync(join(dir, "summary.md"), "utf8");
  const out = r.stdout + r.stderr;
  assert.match(out, /::notice title=ci-ok verdict::linux-ok pending sha=a{40} mode=shadow: read error: GET \/actions\/runs: HTTP 403/);
  assert.doesNotMatch(out, new RegExp(MARK));
  assert.doesNotMatch(summary, new RegExp(MARK));
  assert.match(summary, /HTTP 403/);
});

// ---- workflow_run re-evaluation (macrevc-1488-1..3): the real runner against a synthetic Git graph and mocked REST ----
// Astra r1 finding 3: the job's concurrency key (the commit whose linux-ok it may write), evaluated from ci-ok.yml's own CI_OK_SHA expression.
const CI_OK_TEXT = readFileSync(join(wfDir, "ci-ok.yml"), "utf8");
const KEY_EXPR = /^ +CI_OK_SHA: \$\{\{ (.+) \}\}$/m.exec(CI_OK_TEXT)?.[1] ?? "";
const keyFor = (event) => KEY_EXPR.split("||").map((s) => s.trim().replace(/^github\.event\./, "").split(".").reduce((o, k) => o?.[k], event)).find(Boolean) ?? "";
// store: a JSON file of check runs shared by several runs (POST creates, PATCH updates, GET /commits/{sha}/check-runs reads it).
function runCiOk(check, eventName, event, routes, { repoDir, store } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-wr-"));
  const posts = join(dir, "posts.jsonl");
  writeFileSync(posts, "");
  writeFileSync(join(dir, "routes.json"), JSON.stringify(routes));
  const key = keyFor(event);
  writeFileSync(join(dir, "mock.mjs"), `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const routes = JSON.parse(readFileSync(${JSON.stringify(join(dir, "routes.json"))}, "utf8"));
const store = ${JSON.stringify(store ?? null)};
const load = () => JSON.parse(readFileSync(store, "utf8"));
globalThis.fetch = async (url, opts = {}) => {
  const request = new URL(url);
  const key = request.pathname.replace("/repos/${REPO}", "");
  if (opts.method === "POST" || opts.method === "PATCH") {
    const body = JSON.parse(opts.body);
    appendFileSync(${JSON.stringify(posts)}, JSON.stringify({ method: opts.method, path: key, body, key: process.env.CI_OK_SHA }) + "\\n");
    if (store && key === "/check-runs" && opts.method === "POST") { const s = load(); s.push({ id: 1000 + s.length, app: { slug: "github-actions" }, ...body }); writeFileSync(store, JSON.stringify(s)); }
    const m = /^\\/check-runs\\/(\\d+)$/.exec(key);
    if (store && m && opts.method === "PATCH") { const s = load(); const c = s.find((x) => x.id === Number(m[1])); Object.assign(c, body, { patched_by: process.env.CI_OK_SHA }); writeFileSync(store, JSON.stringify(s)); }
    return new Response("{}", { status: 201 });
  }
  const own = /^\\/commits\\/([0-9a-f]{40})\\/check-runs$/.exec(key);
  if (store && own) return new Response(JSON.stringify({ check_runs: load().filter((c) => c.head_sha === own[1]) }), { status: 200, headers: { "content-type": "application/json" } });
  const eventKey = key + "?event=" + request.searchParams.get("event");
  const r = routes[eventKey] ?? routes[key] ?? { status: 200, body: { workflow_runs: [], check_runs: [], statuses: [], jobs: [] } };
  return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
};
`);
  writeFileSync(join(dir, "event.json"), JSON.stringify(event));
  writeFileSync(join(dir, "summary.md"), "");
  const r = spawnSync(process.execPath, ["--import", join(dir, "mock.mjs"), join(root, "scripts/ci-ok/run.mjs"), "--check", check, ...(repoDir ? ["--repo-dir", repoDir] : [])], {
    encoding: "utf8", timeout: 60000, cwd: repoDir ?? root,
    env: { ...process.env, GITHUB_TOKEN: "x", GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: join(dir, "event.json"), GITHUB_STEP_SUMMARY: join(dir, "summary.md"), CI_OK_MODE: "", CI_OK_SHA: key } });
  const writes = readFileSync(posts, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const published = writes.filter((p) => !p.path.endsWith("/dispatches"));
  const dispatched = writes.filter((p) => p.path.endsWith("/dispatches")).map((p) => p.body);
  return { out: r.stdout + r.stderr, published, dispatched, heads: published.map((p) => p.body.head_sha) };
}
const git = (cwd, ...args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(args.join(" ") + ": " + r.stderr); return r.stdout.trim(); };

test("macrevc-1488-1: a lower queue entry finishing last refreshes the groups above it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-q-"));
  const origin = join(dir, "origin.git"), work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com"); git(work, "config", "user.name", "t");
  const tree = git(work, "hash-object", "-t", "tree", "-w", "--stdin" ) ;
  const commit = (msg, ...parents) => git(work, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", msg);
  const m0 = commit("main"), p1 = commit("pr1", m0), p2 = commit("pr2", m0);
  const q1 = commit("queue 1", m0, p1), q2 = commit("queue 2", q1, p2);
  git(work, "push", "-q", "origin", m0 + ":refs/heads/main");
  const run = (head) => ({ id: 9, name: "ci", path: ".github/workflows/ci.yml", event: "merge_group", head_sha: head, head_branch: "gh-readonly-queue/main/pr-1-" + head, status: "completed", conclusion: "success" });
  const routes = { "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: q2 } }, { object: { sha: q1 } }] } };
  const lower = runCiOk("linux-ok", "workflow_run", { workflow_run: { ...run(q1), event: "merge_group" } }, routes, { repoDir: work });
  // Astra r1 finding 3: it writes only its own commit's linux-ok and hands the group above off, to be judged under that group's key
  assert.deepEqual([...new Set(lower.heads)], [q1], lower.out);
  assert.deepEqual(lower.dispatched, [{ ref: "main", inputs: { group_sha: q2, sha: q2 } }], lower.out);
  // The group on top has nothing below to refresh.
  const upper = runCiOk("linux-ok", "workflow_run", { workflow_run: { ...run(q2), event: "merge_group" } }, routes, { repoDir: work });
  assert.deepEqual(upper.heads, [q2], upper.out);
  assert.deepEqual(upper.dispatched, [], upper.out);
});

// AUD-03: the retry-expiry wake (rerun-once.mjs) dispatches ci-ok with one queue commit or one PR; the verdict is published like a workflow_run's.
test("AUD-03: a workflow_dispatch with group_sha judges and publishes that group and the groups above it; pr judges that PR; no input judges nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-d-"));
  const origin = join(dir, "origin.git"), work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com"); git(work, "config", "user.name", "t");
  const tree = git(work, "hash-object", "-t", "tree", "-w", "--stdin");
  const commit = (msg, ...parents) => git(work, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", msg);
  const m0 = commit("main"), p1 = commit("pr1", m0), p2 = commit("pr2", m0);
  const q1 = commit("queue 1", m0, p1), q2 = commit("queue 2", q1, p2);
  git(work, "push", "-q", "origin", m0 + ":refs/heads/main");
  const routes = { "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: q2 } }, { object: { sha: q1 } }] } };
  const d = runCiOk("linux-ok", "workflow_dispatch", { inputs: { group_sha: q1, pr: "" } }, routes, { repoDir: work });
  assert.deepEqual([...new Set(d.heads)], [q1], d.out);
  assert.deepEqual(d.dispatched.map((x) => x.inputs), [{ group_sha: q2, sha: q2 }], d.out);
  const none = runCiOk("linux-ok", "workflow_dispatch", { inputs: { group_sha: "", pr: "" } }, routes, { repoDir: work });
  assert.deepEqual(none.published, []);
  assert.match(none.out, /judges nothing/);
  // a malformed input is never used as a path or a sha
  const bad = runCiOk("linux-ok", "workflow_dispatch", { inputs: { group_sha: "../x", pr: "7/../8" } }, routes, { repoDir: work });
  assert.deepEqual(bad.published, []);
});

test("macrevc-1488-2: a mac-compile completion refreshes the exact current PR head; a superseded head is skipped", () => {
  const OLD = "b".repeat(40);
  const pr = (sha, state = "open") => ({ number: 7, state, user: ME, head: { sha, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } });
  const wr = (title) => ({ workflow_run: { name: "mac-compile", event: "workflow_run", display_title: title, head_sha: M, head_branch: "main", pull_requests: [] } });
  const files = { "/pulls/7/files": { body: [] } };
  const bySha = runCiOk("mac-ok", "workflow_run", wr("mac-compile " + H), { ...files, ["/commits/" + H + "/pulls"]: { body: [pr(H)] } });
  assert.deepEqual(bySha.heads, [H], bySha.out);
  const byPr = runCiOk("mac-ok", "workflow_run", wr("mac-compile PR #7 @ " + H), { ...files, "/pulls/7": { body: pr(H) } });
  assert.deepEqual(byPr.heads, [H], byPr.out);
  const stale = runCiOk("mac-ok", "workflow_run", wr("mac-compile PR #7 @ " + OLD), { ...files, "/pulls/7": { body: pr(H) } });
  assert.deepEqual(stale.heads, [], stale.out);
  const none = runCiOk("mac-ok", "workflow_run", wr("mac-compile " + OLD), { ["/commits/" + OLD + "/pulls"]: { body: [pr(H)] } });
  assert.deepEqual(none.heads, [], none.out);
});

test("macrevc-1488-3: a read error on a later completion never publishes a pending verdict over the recorded one", () => {
  const prBody = { number: 7, state: "open", user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } };
  const event = { workflow_run: { name: "ci", event: "pull_request", head_sha: H, head_branch: "feature/x", pull_requests: [{ number: 7 }] } };
  const routes = { "/pulls/7": { body: prBody }, "/actions/runs": { status: 503, body: {} }, "/pulls/7/files": { body: [] } };
  const failed = runCiOk("linux-ok", "workflow_run", event, routes);
  assert.deepEqual(failed.published, [], failed.out);
  assert.match(failed.out, /::warning title=ci-ok not published::a{40} read error: GET \/actions\/runs: HTTP 503/);
  // Control: a read that succeeds but is undecided is a real evaluation and is published.
  const undecided = runCiOk("linux-ok", "workflow_run", event, { "/pulls/7": { body: prBody }, "/pulls/7/files": { body: [] } });
  assert.equal(undecided.published.length, 1, undecided.out);
});

// macrevb-1500-2: the group dispatch (and every mac-ok pass) must read the newer Jobs record before the timeout rule can fail a stale queued Checks record.
function macJobsReplay(jobOver) {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-j-"));
  const origin = join(dir, "origin.git"), work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com"); git(work, "config", "user.name", "t");
  const tree = git(work, "hash-object", "-t", "tree", "-w", "--stdin");
  const commit = (msg, ...parents) => git(work, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", msg);
  const m0 = commit("main"), p1 = commit("pr1", m0), q1 = commit("queue 1", m0, p1);
  git(work, "push", "-q", "origin", m0 + ":refs/heads/main");
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  const desktop = { id: 9, name: "desktop", path: ".github/workflows/desktop.yml", event: "merge_group", head_sha: q1, head_branch: "gh-readonly-queue/main/pr-1-" + q1, head_repository: { full_name: REPO }, status: "in_progress", conclusion: null, run_attempt: 1, check_suite_id: 5, created_at: ago(2), updated_at: ago(1) };
  const routes = {
    "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: q1 } }] },
    "/actions/runs": { body: { workflow_runs: [desktop] } },
    ["/commits/" + q1 + "/check-runs"]: { body: { check_runs: [{ id: 55, name: "native", status: "queued", conclusion: null, started_at: ago(172), check_suite: { id: 5 } }] } },
    "/actions/runs/9/jobs": { body: { jobs: [{ id: 55, run_id: 9, name: "native", status: "in_progress", started_at: ago(1), created_at: ago(172), ...jobOver(ago) }] } },
  };
  return runCiOk("mac-ok", "workflow_dispatch", { inputs: { group_sha: q1, pr: "" } }, routes, { repoDir: work });
}
test("macrevb-1500-2: mac-ok reads the desktop Jobs before judging, so a stale queued Checks record is pending, not a timeout failure", () => {
  const r = macJobsReplay(() => ({}));
  assert.ok(r.published.length >= 1, r.out);
  assert.match(r.out, /mac-ok pending/, r.out);
  assert.doesNotMatch(r.out, /timed out|queued cap/, r.out);
});
// The newer Jobs record still decides: a job it shows running past the running cap keeps the failure.
test("macrevb-1500-2: when the newer Jobs record still shows the job past its running cap, mac-ok stays failed", () => {
  const r = macJobsReplay((ago) => ({ started_at: ago(100) }));
  assert.match(r.out, /mac-ok failure/, r.out);
  assert.match(r.out, /running cap: native running 100 min/, r.out);
  // and a job the Jobs record still shows queued past the queued cap fails too
  const q = macJobsReplay((ago) => ({ status: "queued", started_at: ago(172), created_at: ago(172) }));
  assert.match(q.out, /mac-ok failure[\s\S]*queued cap: native queued 172 min/, q.out);
});

// ---- WP3.1 (merge-pipeline-v2): Linux result. Each producing workflow ends in an always-run final job; linux-ok believes only
// that job, re-verifies merge-group reuse, and is one check run per tested commit. The canaries below are the PR's evidence. ----
const producerFiles = producers().map((p) => p.split("/").pop());
const wfText = (f) => readFileSync(join(wfDir, f), "utf8");
// A job block of a workflow: from "  <id>:" to the next job.
const jobBlock = (text, id) => new RegExp("^  " + id.replace(/[-]/g, "\\-") + ":\\n((?: {4}.*\\n|\\s*\\n|#.*\\n| {2}#.*\\n)+?)(?=^  [a-z][\\w-]*:|(?![\\s\\S]))", "m").exec(text)?.[1] ?? null;
const jobIds = (text) => [...text.slice(text.indexOf("\njobs:\n")).matchAll(/^ {2}([a-z][\w-]*):\s*$/gm)].map((m) => m[1]);
const needsOf = (block) => (/^ {4}needs: \[([^\]]*)\]/m.exec(block)?.[1] ?? /^ {4}needs: (\S+)/m.exec(block)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const expectOf = (block) => { const m = /EXPECT: >-\n((?: {12}.*\n)+)/.exec(block); return m ? m[1].split("\n").map((l) => l.trim()).join(" ").trim() : null; };
// The GitHub expression subset the EXPECT values use,
// evaluated with the language's value semantics (&& and || return an operand).
function ghExpr(src, ctx) {
  const js = src.replace(/'((?:[^']|'')*)'|(needs\.[\w-]+\.outputs\.[\w-]+|github\.event_name|github\.event\.action|github\.event\.pull_request\.draft)|(==|!=)/g, (m, s, id, op) =>
    s !== undefined ? JSON.stringify(s.replace(/''/g, "'")) : id ? "ctx(" + JSON.stringify(id) + ")" : op + "=");
  return new Function("ctx", "return (" + js + ");")((k) => ctx[k] ?? "");
}
// The EXPECT JSON of a workflow's result job, for an event and the scope job's outputs.
function expectFor(text, event, outputs = {}) {
  const raw = expectOf(jobBlock(text, "result"));
  const ctx = { "github.event_name": event, "github.event.pull_request.draft": false };
  for (const [k, v] of Object.entries(outputs)) ctx[k] = v;
  return JSON.parse(raw.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => String(ghExpr(e, ctx))));
}

test("WP3.1: every Linux queue workflow is a producer with a result job that runs on admission events over all its Linux jobs", () => {
  assert.deepEqual(producers().sort(), requiredQueue("linux").sort());
  for (const f of producerFiles) {
    const text = wfText(f), spec = TABLE.producers[".github/workflows/" + f];
    const block = jobBlock(text, "result");
    assert.ok(block, f + ": result job");
    assert.match(block, /^ {4}if: \$\{\{ always\(\) && .*merge_group.*\}\}$/m, f + ": the result job runs after failed and cancelled dependencies");
    assert.doesNotMatch(block, /^ {8}if:/m, f + ": the verdict step must run after checkout");
    assert.match(block, /NEEDS: \$\{\{ toJSON\(needs\) \}\}/);
    assert.match(block, /run: node scripts\/ci-ok\/final\.mjs/);
    const others = jobIds(text).filter((j) => j !== "result" && !spec.mac.includes(j));
    assert.deepEqual(needsOf(block).sort(), others.sort(), f + ": the result job needs every Linux job (none omitted)");
    const exp = expectFor(text, "pull_request", {});
    assert.deepEqual(Object.keys(exp).sort(), others.sort(), f + ": every needed job has an expectation");
    for (const m of spec.mac) assert.ok(jobIds(text).includes(m), f + ": mac job " + m + " exists");
    if (spec.scope) assert.ok(jobIds(text).includes(spec.scope), f + ": scope job " + spec.scope);
    const on = onBlock(text);
    assert.match(on, /^ {2}pull_request:/m, f);
    assert.match(on, /^ {2}merge_group:/m, f);
    const pr = /^ {2}pull_request:\n((?: {4}.*\n)*)/m.exec(on)?.[1] ?? "";
    assert.doesNotMatch(pr, /paths/, f + ": scope is decided inside the workflow, never by paths:");
    if (spec.scope === "queue-scope") assert.doesNotMatch(jobBlock(text, "queue-scope"), /^ {4}if:/m, f + ": the scope job runs on every event");
  }
});

test("WP3.1 canary: final.mjs is red on a failed, cancelled, unexpectedly skipped or omitted job, green when all ended as expected", () => {
  const ok = (r) => ({ result: r });
  assert.equal(finalVerdict({ s: ok("success"), t: ok("success") }, { s: "success", t: "success" }).ok, true);
  assert.equal(finalVerdict({ s: ok("success"), t: ok("skipped") }, { s: "success", t: "skipped" }).ok, true, "out of scope: skipped as expected");
  const cases = [
    [{ s: ok("success"), t: ok("failure") }, { s: "success", t: "success" }, /t: failure/],
    [{ s: ok("success"), t: ok("cancelled") }, { s: "success", t: "success" }, /t: cancelled/],
    [{ s: ok("success"), t: ok("skipped") }, { s: "success", t: "success" }, /unexpected skip/],
    [{ s: ok("success"), t: ok("cancelled") }, { s: "success", t: "skipped" }, /t: cancelled/],
    [{ s: ok("success"), t: ok("success") }, { s: "success", t: "skipped" }, /ran although/],
    [{ s: ok("success") }, { s: "success", t: "success" }, /expected but not needed/],
    [{ s: ok("success"), t: ok("success") }, { s: "success" }, /needed but has no expectation/],
    [{ s: ok("success"), t: ok("skipped") }, { s: "success", t: "unreadable" }, /expectation unreadable/],
    [{}, {}, /judges nothing/],
    [null, { s: "success" }, /NEEDS/],
  ];
  for (const [needs, expect, why] of cases) {
    const v = finalVerdict(needs, expect);
    assert.equal(v.ok, false, JSON.stringify([needs, expect]));
    assert.match(v.problems.join("; "), why);
  }
  // The script itself: exit code and annotation, no input echoed but job names.
  const run = (env) => spawnSync(process.execPath, [join(root, "scripts/ci-ok/final.mjs")], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  assert.equal(run({ NEEDS: JSON.stringify({ a: ok("success") }), EXPECT: '{"a": "success"}' }).status, 0);
  const red = run({ NEEDS: JSON.stringify({ a: ok("skipped") }), EXPECT: '{"a": "success"}' });
  assert.equal(red.status, 1);
  assert.match(red.stdout, /::error title=workflow result::a: skipped although it had to run/);
  assert.equal(run({ NEEDS: "not json", EXPECT: "{}" }).status, 1);
});

test("WP3.1 canary: the real EXPECT of every producer, per event and scope output", () => {
  const scopeOut = (f, run, extra = {}) => {
    const s = TABLE.producers[".github/workflows/" + f].scope;
    if (!s) return {};
    const o = { ["needs." + s + ".outputs.run"]: run };
    if (f === "u11-cockpit.yml") o["needs." + s + ".outputs.visual"] = extra.visual ?? run;
    return o;
  };
  for (const f of producerFiles) {
    const text = wfText(f), spec = TABLE.producers[".github/workflows/" + f];
    const tests = Object.keys(expectFor(text, "pull_request", scopeOut(f, "true"))).filter((j) => j !== spec.scope);
    // in scope: every test job must succeed
    for (const ev of ["pull_request", "merge_group", "push"]) {
      const e = expectFor(text, ev, scopeOut(f, "true"));
      for (const j of tests) assert.equal(e[j], "success", f + " " + ev + " " + j);
    }
    if (!spec.scope) continue;
    assert.equal(expectFor(text, "merge_group", scopeOut(f, "true"))[spec.scope], "success", f + ": the scope job must succeed in a group");
    // ci.yml always runs its Linux jobs in a merge group. Other producers can be out of scope.
    const out = expectFor(text, "merge_group", scopeOut(f, "false", { visual: "false" }));
    for (const j of tests) assert.equal(out[j], f === "ci.yml" ? "unreadable" : "skipped", f + " " + j);
    // a missing scope output (the scope job failed or printed nothing) is unreadable, never "skipped"
    const none = expectFor(text, "merge_group", {});
    for (const j of tests) assert.equal(none[j], "unreadable", f + " " + j + " with no scope output");
    if (f === "ci.yml") {
      const draft = expectFor(text, "pull_request", { "github.event.pull_request.draft": true });
      const proof = { "needs.queue-reuse.outputs.draft-reuse": "true" };
      const transition = { "github.event.action": "ready_for_review" };
      const ready = expectFor(text, "pull_request", transition);
      const reuse = expectFor(text, "pull_request", { ...transition, ...proof });
      const sync = expectFor(text, "pull_request", { "github.event.action": "synchronize", ...proof });
      const group = expectFor(text, "merge_group", { ...scopeOut(f, "true"), ...proof });
      assert.equal(draft["queue-reuse"], "skipped");
      assert.equal(ready["queue-reuse"], "success");
      assert.equal(reuse["queue-reuse"], "success");
      for (const j of tests) {
        assert.equal(draft[j], "success");
        assert.equal(ready[j], "success");
        assert.equal(reuse[j], "skipped");
        assert.equal(sync[j], "success");
        assert.equal(group[j], "success");
      }
      const needs = Object.fromEntries(Object.entries(reuse).map(([job, result]) => [job, { result }]));
      assert.equal(finalVerdict(needs, reuse).ok, true);
      needs["queue-reuse"].result = "cancelled";
      assert.equal(finalVerdict(needs, reuse).ok, false, "the ready-only scope failure blocks reuse");
    } else {
      const prOut = expectFor(text, "pull_request", scopeOut(f, "false", { visual: "false" }));
      for (const j of tests) assert.equal(prOut[j], "skipped", f + ": an out-of-scope PR skips " + j);
      assert.equal(prOut[spec.scope], "success");
    }
    // end to end through final.mjs: in scope, one test job skipped (an omitted or mis-conditioned job) is red
    const e = expectFor(text, "merge_group", scopeOut(f, "true"));
    const needs = Object.fromEntries(Object.keys(e).map((j) => [j, { result: "success" }]));
    assert.equal(finalVerdict(needs, e).ok, true, f);
    needs[tests[0]] = { result: "skipped" };
    assert.equal(finalVerdict(needs, e).ok, false, f + ": skipped in scope");
    needs[tests[0]] = { result: "cancelled" };
    assert.equal(finalVerdict(needs, e).ok, false, f + ": cancelled");
  }
});

// A producer run and its jobs for judgeProducerRun.
const prodRun = (path, over = {}) => ({ id: nextId++, workflow_id: path, path, name: path.split("/").pop(), status: "completed", conclusion: "success", run_attempt: 2,
  head_sha: G, head_repository: { full_name: REPO }, head_branch: "gh-readonly-queue/main/pr-7-" + M, event: "merge_group", created_at: new Date(T0).toISOString(), updated_at: new Date(T0).toISOString(), ...over });
const running = (name) => ({ id: nextId++, name, status: "in_progress", conclusion: null, steps: [] });

test("WP3.1 canary: linux-ok believes only the result job; a cancelled or omitted job cannot turn it green; running work stays pending", () => {
  const cockpit = ".github/workflows/u11-cockpit.yml", spec = TABLE.producers[cockpit];
  const v = (jobs, over = {}) => judgeProducerRun(prodRun(cockpit, over), jobs, spec, { now: NOW });
  assert.equal(v([job("queue-scope"), job("webkit"), job("visual"), job(FINAL_JOB)]).state, SUCCESS);
  // running work: the result job has not finished, or has not started, or a job outside its needs still runs
  assert.equal(v([job("queue-scope"), running("webkit"), running(FINAL_JOB)], { status: "in_progress", conclusion: null }).state, PENDING);
  assert.equal(v([job("queue-scope"), running("webkit")], { status: "in_progress", conclusion: null }).state, PENDING);
  assert.equal(v([job("queue-scope"), running("webkit"), job(FINAL_JOB)], { status: "in_progress", conclusion: null }).state, PENDING);
  assert.equal(v(null).state, PENDING, "jobs not read is pending, never green");
  // cancelled: the job, the result job, or both
  assert.equal(v([job("queue-scope"), job("webkit", "cancelled"), job(FINAL_JOB, "failure")], { conclusion: "cancelled" }).state, FAILURE);
  assert.equal(v([job("queue-scope"), job("webkit", "cancelled"), job(FINAL_JOB)], { conclusion: "cancelled" }).state, FAILURE, "a cancelled job left out of the result's needs");
  assert.equal(v([job("queue-scope"), job("webkit"), job(FINAL_JOB, "cancelled")], { conclusion: "cancelled" }).state, FAILURE);
  // omitted: the run ended without a result job, the result job was skipped, or the run ran nothing
  assert.equal(v([job("queue-scope"), job("webkit")]).state, FAILURE);
  assert.equal(v([job("queue-scope"), job("webkit"), job(FINAL_JOB, "skipped")]).state, FAILURE);
  assert.equal(v([], { conclusion: "skipped" }).state, FAILURE);
  assert.equal(v([job("queue-scope"), job(FINAL_JOB), job(FINAL_JOB)]).state, FAILURE, "two result jobs are ambiguous");
  // a first-attempt failure is pending while rerun-once may still retry it; a later attempt's failure is final
  const first = { run_attempt: 1, conclusion: "failure", updated_at: new Date(NOW - 60000).toISOString() };
  assert.equal(v([job("queue-scope"), job("webkit", "failure"), job(FINAL_JOB, "failure")], first).state, PENDING);
  assert.equal(v([job("queue-scope"), job("webkit", "failure"), job(FINAL_JOB, "failure")], { conclusion: "failure" }).state, FAILURE);
  // Astra r1 finding 1: until WP3.2 gives the macOS legs of ci.yml to mac-ok, a failed claude-code-macos fails linux-ok (it did before WP3.1)
  const ciSpec = TABLE.producers[R.ANCHOR_WORKFLOW];
  assert.equal(judgeProducerRun(prodRun(R.ANCHOR_WORKFLOW, { conclusion: "failure" }), [job("queue-reuse"), job("cli"), job("codex"), job("checks"), job("mac-tail / defer"), job("claude-code-macos", "failure"), job(FINAL_JOB)], ciSpec, { now: NOW }).state, FAILURE);
});

test("WP3.1 canary: a group cannot turn green with a cancelled or missing producer run, and fails on a consumer's red result", () => {
  const runs = queue();
  assert.equal(commit("linux", runs).state, SUCCESS, "control: all results green");
  // missing: one producer never started (no run at all) is pending, then fails at the queued cap; never green
  const missing = runs.filter((r) => r.path !== ".github/workflows/transport-fuzz.yml");
  assert.equal(commit("linux", missing).state, PENDING);
  assert.equal(commit("linux", missing, { now: T0 + R.QUEUED_WAIT_MS + 60000 }).state, FAILURE);
  // jobs of one producer not read: pending
  const unread = jobsFor(runs); delete unread[runs.find((r) => r.path === ".github/workflows/u14-harness.yml").id];
  assert.equal(commit("linux", runs, { jobsByRun: unread }).state, PENDING);
  // PyYAML canary on the combined SHA: a scripts-only change to scripts/workflow-policy.mjs breaks the folded-if text fallback;
  // transport-fuzz (it runs check-source-policy.mjs, which imports workflow-policy.mjs, without PyYAML) is now in scope, runs
  // its job and fails; its result job fails, and so does linux-ok on the group commit.
  const fuzz = ".github/workflows/transport-fuzz.yml";
  const red = commit("linux", runs, { jobsByRun: jobsFor(runs, { [fuzz]: [job("queue-scope"), job("linux", "failure"), job(FINAL_JOB, "failure")] }) });
  assert.equal(red.state, FAILURE);
  assert.match(red.why, /transport-fuzz\.yml: linux failure/);
});

test("WP3.1 canary: a merge-group reuse of the PR head's result is verified, never trusted", () => {
  const cockpit = ".github/workflows/u11-cockpit.yml", spec = TABLE.producers[cockpit];
  const reuseJobs = [job("queue-scope", "success", [REUSE_STEP]), job("webkit", "skipped"), job("visual", "skipped"), job(FINAL_JOB)];
  const prRun = prodRun(cockpit, { event: "pull_request", head_sha: H });
  const green = [job("queue-scope"), job("webkit"), job("visual"), job(FINAL_JOB)];
  const ok = { headSha: H, treeEqual: true, baseContained: true, prRun, prJobs: green };
  assert.equal(judgeReuse("u11-cockpit.yml", ok, spec, { now: NOW }).state, SUCCESS);
  assert.equal(judgeReuse("u11-cockpit.yml", null, spec, { now: NOW }).state, PENDING, "not verified yet");
  assert.equal(judgeReuse("u11-cockpit.yml", { ...ok, treeEqual: false }, spec, { now: NOW }).state, FAILURE, "a tree that is not the head's");
  assert.equal(judgeReuse("u11-cockpit.yml", { ...ok, baseContained: false }, spec, { now: NOW }).state, FAILURE, "a head without the base");
  assert.equal(judgeReuse("u11-cockpit.yml", { ...ok, prRun: null }, spec, { now: NOW }).state, FAILURE, "the head's run is missing (Astra r1 finding 4: the scope job claims reuse only with that run)");
  assert.equal(judgeReuse("u11-cockpit.yml", { ...ok, prJobs: [job("queue-scope"), job("webkit", "failure"), job("visual"), job(FINAL_JOB, "failure")] }, spec, { now: NOW }).state, FAILURE, "the head's result is red");
  assert.equal(judgeReuse("u11-cockpit.yml", { ...ok, prJobs: [job("queue-scope"), running("webkit"), running(FINAL_JOB)] }, spec, { now: NOW }).state, PENDING, "the head's run still runs");
  // through the group judge: the claim alone (no verification read) is pending, a refuted one fails
  const runs = queue();
  const id = runs.find((r) => r.path === cockpit).id;
  const jobsByRun = { ...jobsFor(runs), [id]: reuseJobs };
  assert.equal(commit("linux", runs, { jobsByRun }).state, PENDING);
  assert.equal(commit("linux", runs, { jobsByRun, reused: { [cockpit]: { ...ok, treeEqual: false } } }).state, FAILURE);
  assert.equal(commit("linux", runs, { jobsByRun, reused: { [cockpit]: ok } }).state, SUCCESS);
});

test("WP3.1 canary: a genuinely out-of-scope change still reports green (PR and group)", () => {
  const runs = queue();
  const outOfScope = Object.fromEntries(producers().filter((p) => TABLE.producers[p].scope === "queue-scope").map((p) => {
    const text = wfText(p.split("/").pop());
    const tests = jobIds(text).filter((j) => !["queue-scope", "result"].includes(j));
    return [p, [job("queue-scope"), ...tests.map((t) => job(t, "skipped")), job(FINAL_JOB)]];
  }));
  assert.equal(commit("linux", runs, { jobsByRun: jobsFor(runs, outOfScope) }).state, SUCCESS);
  const prRuns = producers().map((p) => prun(p));
  assert.equal(judgePr({ cls: "linux", pr, runs: prRuns, jobsByRun: jobsFor(prRuns, outOfScope) }).state, SUCCESS);
  // and a PR missing one producer run (it never started) is pending, never green
  assert.equal(judgePr({ cls: "linux", pr, runs: prRuns.slice(1), jobsByRun: jobsFor(prRuns.slice(1)) }).state, PENDING);
});

// The scripts a workflow runs and everything they import (relative ESM imports, Python sibling modules): its scope must cover them,
// or a scripts-only change to a shared policy script skips the workflow that would have caught it (the PyYAML canary).
function scriptClosure(text) {
  const starts = new Set();
  for (const m of text.matchAll(/\b(?:node(?: --test)?|python3(?: -I)?|bash)\s+((?:scripts|tools|desktop)\/[\w./-]+\.(?:mjs|js|py|sh))/g)) starts.add(m[1]);
  for (const m of text.matchAll(/node --test ((?:scripts\/[\w./-]+\.mjs\s*)+)/g)) for (const p of m[1].trim().split(/\s+/)) starts.add(p);
  for (const m of text.matchAll(/unittest discover -s ([\w./-]+) -p ([\w.-]+\.py)/g)) starts.add(m[1] + "/" + m[2]);
  const seen = new Set(), todo = [...starts].filter((p) => { try { readFileSync(join(root, p)); return true; } catch { return false; } });
  while (todo.length) {
    const p = todo.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    const src = readFileSync(join(root, p), "utf8"), dir = p.split("/").slice(0, -1).join("/");
    const rel = p.endsWith(".py")
      ? [...src.matchAll(/^(?:from|import) ([\w]+)/gm)].map((m) => dir + "/" + m[1] + ".py")
      : [...src.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map((m) => new URL(m[1], "file:///" + p).pathname.slice(1));
    for (const r of rel) { try { readFileSync(join(root, r)); todo.push(r); } catch { /* stdlib or package */ } }
  }
  return [...seen].sort();
}
test("WP3.1: shared policy scripts are in their consumers' scope (every script a scoped workflow runs, and its imports)", () => {
  for (const f of producerFiles) {
    const text = wfText(f), qp = /^\s+QUEUE_PATHS: (.+)$/m.exec(text)?.[1];
    if (!qp) continue;
    // The result job always runs, whatever the scope, so its own script is not a scoped input.
    const re = new RegExp(qp), closure = scriptClosure(text.replace(jobBlock(text, "result"), ""));
    assert.ok(closure.length, f + ": found the scripts it runs");
    for (const p of closure) assert.match(p, re, f + ": " + p + " is run or imported but outside QUEUE_PATHS");
  }
  // control: check-source-policy.mjs imports workflow-policy.mjs, which transport-fuzz.yml now watches
  assert.ok(scriptClosure(wfText("transport-fuzz.yml")).includes("scripts/workflow-policy.mjs"));
  assert.doesNotMatch("scripts/workflow-policy.mjs", new RegExp(/^\s+QUEUE_PATHS: (.+)$/m.exec(wfText("u11a-aggregate.yml"))[1]), "control: an unrelated workflow does not watch it");
});

test("WP3.1: linux-ok is one check run per commit: created once, then updated in place", () => {
  const prBody = { number: 7, state: "open", user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } };
  const event = { workflow_run: { name: "ci", event: "pull_request", head_sha: H, head_branch: "feature/x", pull_requests: [{ number: 7 }] } };
  const first = runCiOk("linux-ok", "workflow_run", event, { "/pulls/7": { body: prBody } });
  assert.deepEqual(first.published.map((p) => [p.method, p.path, p.body.name, p.body.output.title]), [["POST", "/check-runs", "linux-ok", "linux-ok pending"]], first.out);
  const existing = { ["/commits/" + H + "/check-runs"]: { body: { check_runs: [{ id: 41, name: "linux-ok", app: { slug: "github-actions" } }, { id: 40, name: "linux-ok", app: { slug: "someone-else" } }] } } };
  const again = runCiOk("linux-ok", "workflow_run", event, { "/pulls/7": { body: prBody }, ...existing });
  assert.deepEqual(again.published.map((p) => [p.method, p.path]), [["PATCH", "/check-runs/41"]], again.out);
  assert.match(again.published[0].body.output.summary, /^linux-ok pending sha=a{40} mode=shadow: /);
  // pull_request and merge_group evaluations publish too (the job is "linux-ok judge", never a second "linux-ok")
  const onPr = runCiOk("linux-ok", "pull_request", { pull_request: prBody }, { "/pulls/7": { body: prBody } });
  assert.equal(onPr.published.length, 1, onPr.out);
  // mac-ok is unchanged here (WP3.2)
  const mac = runCiOk("mac-ok", "pull_request", { pull_request: prBody }, { "/pulls/7/files": { body: [] } });
  assert.deepEqual(mac.published, [], mac.out);
});


// ---- Astra r1 on #1516 (bec5d035): four blockers, one test block each ----

// Finding 1: ci.yml and repo-checks.yml are Linux-class workflows with macOS legs. mac-ok does not read them (WP3.2 moves those legs
// to it with the shared cover reader, AUD-03), so until then linux-ok keeps them, as it did before WP3.1. Both cases go through
// both judges (linux-ok and mac-ok) at both entry points (merge-queue commit and PR head): the pair is never green.
test("Astra r1 finding 1: a failed claude-code-macos (ci.yml) or notices-macos (repo-checks.yml) never leaves both checks green", () => {
  const cases = [
    [R.ANCHOR_WORKFLOW, "claude-code-macos", [job("queue-reuse"), job("cli"), job("codex"), job("checks"), job("mac-tail / defer")]],
    [".github/workflows/repo-checks.yml", "notices-macos", [job("checks"), job("mac-tail / defer")]],
  ];
  for (const [path, leg, rest] of cases) {
    for (const bad of ["failure", "cancelled", "timed_out"]) {
      const jobs = [...rest, job(leg, bad), job(FINAL_JOB)];
      // merge-queue commit
      const runs = queue({ [path]: { conclusion: bad === "timed_out" ? "failure" : bad } });
      const jobsByRun = jobsFor(runs, { [path]: jobs });
      const linux = commit("linux", runs, { jobsByRun });
      const mac = commit("mac", runs, { jobsByRun, desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id });
      assert.equal(linux.state, FAILURE, path + " " + leg + " " + bad + ": " + linux.why);
      assert.match(linux.why, new RegExp(leg + " " + bad));
      assert.ok(!(linux.state === SUCCESS && mac.state === SUCCESS), "group: both green with a red " + leg);
      // PR head
      const prRuns = producers().map((p) => prun(p, p === path ? (bad === "timed_out" ? "failure" : bad) : "success", { run_attempt: 2 }));
      const prJobs = jobsFor(prRuns, { [path]: jobs });
      const pl = judgePr({ cls: "linux", pr, runs: prRuns, files: docs, jobsByRun: prJobs });
      const pm = judgePr({ cls: "mac", pr, runs: prRuns, files: docs, jobsByRun: prJobs });
      assert.equal(pl.state, FAILURE, "PR " + leg + " " + bad + ": " + pl.why);
      assert.ok(!(pl.state === SUCCESS && pm.state === SUCCESS), "PR: both green with a red " + leg);
    }
    // a running macOS leg keeps linux-ok pending (never green before it ends); a skipped one (out of the mac scope) is fine
    const runs = queue({ [path]: { status: "in_progress", conclusion: null } });
    assert.equal(commit("linux", runs, { jobsByRun: jobsFor(runs, { [path]: [...rest, running(leg), job(FINAL_JOB)] }) }).state, PENDING);
    const done = queue();
    assert.equal(commit("linux", done, { jobsByRun: jobsFor(done, { [path]: [...rest, job(leg, "skipped"), job(FINAL_JOB)] }) }).state, SUCCESS);
    // a first-attempt failure of the leg stays pending while rerun-once may retry it, as for any Linux job
    const first = queue({ [path]: { conclusion: "failure" } });
    first.find((r) => r.path === path).run_attempt = 1;
    first.find((r) => r.path === path).updated_at = new Date(NOW - 60000).toISOString();
    assert.equal(commit("linux", first, { jobsByRun: jobsFor(first, { [path]: [...rest, job(leg, "failure"), job(FINAL_JOB)] }) }).state, PENDING);
  }
});

// Finding 2: the timeout rule must read the Jobs record linux-ok already fetched (fresher than the Checks record), keyed to its run.
test("Astra r1 finding 2: a stale queued Checks record of a picked-up Linux job stays pending; a genuinely overdue queued job still fails", () => {
  const ago = (m) => new Date(NOW - m * 60000).toISOString();
  const fuzzPath = ".github/workflows/transport-fuzz.yml";
  const runs = queue({ [fuzzPath]: { status: "in_progress", conclusion: null } });
  const fuzz = runs.find((r) => r.path === fuzzPath);
  const jobId = nextId++;
  // The Checks API snapshot: the job is queued since 171 min (past the 170-min queued cap).
  const checks = [{ id: jobId, name: "linux", status: "queued", conclusion: null, started_at: ago(171), check_suite: { id: fuzz.check_suite_id } }];
  const judge = (linuxJob) => judgeCommit({ cls: "linux", sha: G, queueRuns: runs, queueCheckRuns: checks, repo: REPO, now: NOW,
    jobsByRun: jobsFor(runs, { [fuzzPath]: [job("queue-scope"), { id: jobId, name: "linux", steps: [], created_at: ago(171), ...linuxJob }] }) });
  // The Jobs API record (read after Checks) shows it picked up one minute ago: pending, not "queued cap".
  const picked = judge({ status: "in_progress", conclusion: null, started_at: ago(1) });
  assert.equal(picked.state, PENDING, picked.why);
  assert.doesNotMatch(picked.why, /timed out|queued cap/);
  // Still queued in the Jobs record too: past the cap it fails.
  const overdue = judge({ status: "queued", conclusion: null, started_at: null });
  assert.equal(overdue.state, FAILURE, overdue.why);
  assert.match(overdue.why, /queued cap: linux queued 171 min/);
  // and a picked-up job running past the running cap fails as well
  const long = judge({ status: "in_progress", conclusion: null, started_at: ago(R.GROUP_WAIT_MS / 60000 + 5) });
  assert.equal(long.state, FAILURE, long.why);
  assert.match(long.why, /running cap: linux running/);
});

// Finding 3: evaluations of an ancestor and of its descendant had different concurrency keys but both wrote the descendant's
// linux-ok (two check runs, or an older green over a newer failure). Every write now happens under the written commit's key.
test("Astra r1 finding 3: ci-ok.yml serialises linux-ok by the SHA it writes; the key expression is the one run.mjs is given", () => {
  assert.ok(KEY_EXPR, "CI_OK_SHA is set from an expression");
  assert.equal(KEY_EXPR, "github.event.merge_group.head_sha || github.event.workflow_run.head_sha || github.event.pull_request.head.sha || github.event.inputs.sha || github.event.inputs.group_sha");
  assert.ok(CI_OK_TEXT.includes("      group: ci-ok-linux-$" + "{{ " + KEY_EXPR + " || github.run_id }}\n      cancel-in-progress: false"), "the job's concurrency group is the same expression");
  assert.match(CI_OK_TEXT, /^ {6}sha:\n {8}description: .+\n {8}type: string\n {8}default: ""$/m, "workflow_dispatch takes the hand-off input sha");
  const judgeJob = jobBlock(CI_OK_TEXT, "linux-ok-judge");
  assert.match(judgeJob, /^ {6}actions: write$/m, "the judge job may dispatch the hand-off");
  assert.doesNotMatch(jobBlock(CI_OK_TEXT, "mac-ok"), /actions: write/);
});

test("Astra r1 finding 3: overlapping ancestor and descendant events leave exactly one linux-ok on the descendant, with the current verdict", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-race-"));
  const origin = join(dir, "origin.git"), work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com"); git(work, "config", "user.name", "t");
  const tree = git(work, "hash-object", "-t", "tree", "-w", "--stdin");
  const commit = (msg, ...parents) => git(work, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", msg);
  const m0 = commit("main"), p1 = commit("pr1", m0), p2 = commit("pr2", m0);
  const q1 = commit("queue 1", m0, p1), q2 = commit("queue 2", q1, p2);
  git(work, "push", "-q", "origin", m0 + ":refs/heads/main");
  const store = join(dir, "checks.json");
  writeFileSync(store, "[]");
  const refs = { "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: q2 } }, { object: { sha: q1 } }] } };
  const wr = (head) => ({ workflow_run: { id: 9, name: "ci", path: ".github/workflows/ci.yml", event: "merge_group", head_sha: head, head_branch: "gh-readonly-queue/main/pr-1-" + head, status: "completed", conclusion: "success" } });
  // Later state: ci.yml ran nothing at the lower entry (a skipped required run), so both groups are now red.
  const red = { ...refs, "/actions/runs": { body: { workflow_runs: [{ id: 77, name: "ci", path: R.ANCHOR_WORKFLOW, event: "merge_group", head_sha: q1, head_branch: "gh-readonly-queue/main/pr-1-" + q1, head_repository: { full_name: REPO }, status: "completed", conclusion: "skipped", run_attempt: 2, created_at: new Date().toISOString() }] } } };
  // 1. The descendant's own event (key q2), while nothing has finished yet: pending, created once.
  const a = runCiOk("linux-ok", "workflow_run", wr(q2), refs, { repoDir: work, store });
  assert.deepEqual(a.published.map((p) => [p.method, p.key]), [["POST", q2]], a.out);
  // 2. The ancestor's completion (key q1) overlaps it. It writes only q1 and hands q2 off; it never writes q2 under key q1.
  const b = runCiOk("linux-ok", "workflow_run", wr(q1), red, { repoDir: work, store });
  assert.deepEqual(b.heads, [q1], b.out);
  assert.deepEqual(b.dispatched, [{ ref: "main", inputs: { group_sha: q2, sha: q2 } }], b.out);
  // 3. The hand-off runs under key q2 (serialised with q2's own evaluations) and judges q2 alone, from fresh reads.
  const c = runCiOk("linux-ok", "workflow_dispatch", { inputs: b.dispatched[0].inputs }, red, { repoDir: work, store });
  assert.deepEqual(c.published.map((p) => [p.method, p.key]), [["PATCH", q2]], c.out);
  assert.deepEqual(c.dispatched, [], "a hand-off never fans out again");
  // Every write of every run was made under the key of the commit it wrote.
  for (const r of [a, b, c]) for (const p of r.published) {
    const target = p.body.head_sha ?? JSON.parse(readFileSync(store, "utf8")).find((x) => "/check-runs/" + x.id === p.path)?.head_sha;
    assert.equal(target, p.key, "a write under another commit's key: " + JSON.stringify(p));
  }
  const onQ2 = JSON.parse(readFileSync(store, "utf8")).filter((x) => x.head_sha === q2 && x.name === "linux-ok");
  assert.equal(onQ2.length, 1, "exactly one linux-ok on the descendant");
  assert.match(onQ2[0].output.summary, new RegExp("^linux-ok failure sha=" + q2 + " mode=shadow: group .*ci: run skipped"), onQ2[0].output.summary);
  assert.equal(onQ2[0].patched_by, q2);
  // A hand-off for a PR whose head has moved since judges nothing; mac-ok never acts on a linux-ok hand-off.
  const prBody = { number: 7, state: "open", user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } };
  const moved = runCiOk("linux-ok", "workflow_dispatch", { inputs: { pr: "7", sha: "b".repeat(40), group_sha: "" } }, { "/pulls/7": { body: prBody } });
  assert.deepEqual([moved.published, moved.dispatched], [[], []], moved.out);
  const same = runCiOk("linux-ok", "workflow_dispatch", { inputs: { pr: "7", sha: H, group_sha: "" } }, { "/pulls/7": { body: prBody } });
  assert.deepEqual(same.heads, [H], same.out);
  const macHand = runCiOk("mac-ok", "workflow_dispatch", { inputs: { group_sha: q2, sha: q2 } }, red, { repoDir: work });
  assert.deepEqual([macHand.published, macHand.dispatched], [[], []], macHand.out);
  // The retry wake's PR dispatch (pr only: no key) hands the PR head off to its own key instead of writing it.
  const wake = runCiOk("linux-ok", "workflow_dispatch", { inputs: { pr: "7", group_sha: "" } }, { "/pulls/7": { body: prBody } });
  assert.deepEqual([wake.published, wake.dispatched], [[], [{ ref: "main", inputs: { pr: "7", sha: H } }]], wake.out);
  // A mac-compile completion does not change linux-ok, so linux-ok neither writes nor hands off for it.
  const mc = runCiOk("linux-ok", "workflow_run", { workflow_run: { name: "mac-compile", event: "workflow_run", display_title: "mac-compile " + H, head_sha: M, head_branch: "main", pull_requests: [] } }, { ["/commits/" + H + "/pulls"]: { body: [prBody] } });
  assert.deepEqual([mc.published, mc.dispatched], [[], []], mc.out);
});

// Finding 4 (judge side): a reuse claim whose PR head has no pull_request run of the workflow is refuted, not pending forever.
test("Astra r1 finding 4: a reuse claim without a PR-head run is a failure, never a wait for evidence that cannot arrive", () => {
  const cockpit = ".github/workflows/u11-cockpit.yml", spec = TABLE.producers[cockpit];
  const v = judgeReuse("u11-cockpit.yml", { headSha: H, treeEqual: true, baseContained: true, prRun: null, prJobs: null }, spec, { now: NOW });
  assert.equal(v.state, FAILURE, v.why);
  assert.match(v.why, /no pull_request run/);
});

// A superseded run (cancel-in-progress) must not leave a failed "result" behind.
test("a superseded cancellation never blocks; a newest failure or cancellation without a sibling still does", () => {
  const P = R.ANCHOR_WORKFLOW;
  const prRun = (id, conclusion) => ({ ...qrun(P, { conclusion }), id, workflow_id: P });
  const scope = () => true;
  const state = (runs) => R.ciState(runs, [], { required: [P], scope });
  assert.equal(state([prRun(1, "cancelled"), prRun(2, "cancelled"), prRun(3, "success")]).state, R.SUCCESS);
  assert.equal(state([prRun(3, "success"), prRun(1, "cancelled")]).state, R.SUCCESS, "order of the list does not matter");
  assert.equal(state([prRun(1, "success"), prRun(2, "failure")]).state, R.FAILURE);
  const otherEvent = { ...prRun(1, "success"), event: "workflow_dispatch" };
  assert.equal(state([otherEvent, prRun(2, "cancelled")]).state, R.FAILURE, "a success from a different event cannot cover a cancellation");
  const run = (id, conclusion) => ({ ...prRun(id, conclusion), run_attempt: 2 });
  assert.equal(judgeProducerRun(run(9, "cancelled"), [job("checks", "cancelled"), job(FINAL_JOB, "skipped")], TABLE.producers[P]).state, FAILURE, "a newest cancelled run with a skipped result is red in linux-ok");
});

test("CI duplicate cancellation #1965: ci-ok reads reuse and GUI evidence from the selected runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-duplicates-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "Test");
    git(dir, "remote", "add", "origin", ".");
    const tree = git(dir, "mktree");
    const commitTree = (msg, ...parents) => git(dir, "commit-tree", tree, "-m", msg, ...parents.flatMap((p) => ["-p", p]));
    const base = commitTree("main"), head = commitTree("PR head", base), group = commitTree("group", base, head);
    git(dir, "update-ref", "refs/heads/main", base);
    git(dir, "update-ref", "refs/remotes/origin/main", base);
    const runs = R.QUEUE_WORKFLOWS.map((path) => ({ ...qrun(path, { sha: group }), head_branch: `gh-readonly-queue/main/pr-7-${base}` }));
    const cockpit = ".github/workflows/u11-cockpit.yml";
    const desktop = desktopRun(runs);
    const cancelledDesktop = { ...desktop, id: 901, conclusion: "cancelled" };
    const headRun = { ...qrun(cockpit, { sha: head }), event: "pull_request", pull_requests: [{ base: { ref: "main" } }] };
    const cancelledHead = { ...headRun, id: 902, conclusion: "cancelled" };
    const reuse = [job("queue-scope", "success", [REUSE_STEP]), job("webkit", "skipped"), job("visual", "skipped"), job(FINAL_JOB)];
    const routes = {
      "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: group } }] },
      "/actions/runs": { body: { workflow_runs: [...runs, cancelledDesktop] } },
      "/actions/runs?event=pull_request": { body: { workflow_runs: [headRun, cancelledHead] } },
      [`/actions/runs/${headRun.id}/jobs`]: { body: { jobs: [job("queue-scope"), job("webkit"), job("visual"), job(FINAL_JOB)] } },
      ...Object.fromEntries(runs.map((r) => [`/actions/runs/${r.id}/jobs`, {
        body: { jobs: r === desktop ? notNeeded() : producerJobs(r, { [cockpit]: reuse }) },
      }])),
    };
    for (const name of ["linux-ok", "mac-ok"]) {
      const result = runCiOk(name, "workflow_dispatch", { inputs: { group_sha: group } }, routes, { repoDir: dir });
      assert.match(result.published[0]?.body.output.summary ?? "", new RegExp(`^${name} success`), result.out);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
