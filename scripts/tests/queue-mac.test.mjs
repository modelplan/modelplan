// SPDX-License-Identifier: MIT
// D587 v3 WP1: the Linux-only merge queue behind QUEUE_MAC_MODE (scripts/merge-gates/queue-mac.mjs). Break-it canaries:
// a red macOS-only leg passes only in train mode; a red, cancelled, skipped-run, missing or unfinished Linux job never passes;
// a workflow-changing group gets no set-aside; renamed or relabelled jobs stay required; a train-built group fails the legacy
// gate; train mode keeps the scoped native smoke and starts no full macOS leg or waiter.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as R from "../merge-gates/rules.mjs";
import * as Q from "../merge-gates/queue-mac.mjs";
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { PUSH_SKIP } from "../merge-gates/hosted.mjs";
import { workflowProblems } from "../workflow-policy.mjs";

const root = new URL("../..", import.meta.url).pathname;
const wfText = (p) => readFileSync(join(root, p), "utf8");
const REPO = "modelplan/modelplan";
const G = "c".repeat(40), BASE = "b".repeat(40), M1 = "d".repeat(40);
const T0 = Date.parse("2026-12-06T12:00:00Z");
const CI = ".github/workflows/ci.yml", DESKTOP = ".github/workflows/desktop.yml", REPO_CHECKS = ".github/workflows/repo-checks.yml";
const U11N = ".github/workflows/u11-native.yml";

let jid = 1000;
const HOSTED_MAC = { labels: ["macos-latest"], runner_group_name: "GitHub Actions" };
const OWNER_MAC = { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"], runner_group_name: "modelplan-mac" };
const OWNER_GUI = { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac", "modelplan-mac-gui"], runner_group_name: "modelplan-mac" };
const LINUX = { labels: ["ubuntu-latest"], runner_group_name: "GitHub Actions" };
const SELF_LINUX = { labels: ["self-hosted", "Linux", "ARM64", "modelplan-ci"], runner_group_name: "Default" };
const at = (min) => new Date(T0 + min * 60000).toISOString();
const job = (name, conclusion = "success", where = LINUX, status = "completed", over = {}) => ({ id: jid++, name, status,
  conclusion: status === "completed" ? conclusion : null, started_at: at(-10), created_at: at(-10), steps: [], ...where, ...over });
const queued = (name, where, min = -10) => job(name, null, where, "queued", { created_at: at(min), started_at: at(min) });

let rid = 1;
function qrun(path, jobs, { sha = G, pr = 7 } = {}) {
  const done = jobs.every((j) => j.status === "completed");
  const bad = jobs.some((j) => j.status === "completed" && !["success", "skipped", "neutral"].includes(j.conclusion));
  const id = rid++;
  return { id, workflow_id: path, path, name: path.split("/").pop(), status: done ? "completed" : "in_progress",
    conclusion: done ? (bad ? "failure" : "success") : null, jobs, check_suite_id: 5000 + id, head_sha: sha, run_attempt: 1,
    head_repository: { full_name: REPO }, head_branch: `gh-readonly-queue/main/pr-${pr}-${BASE}`, event: "merge_group",
    pull_requests: [], created_at: at(-40), updated_at: at(-30) };
}
// A scope job's recorded decision steps (macrevb-1541-1): outs = { run: true, visual: false, ... }.
const decided = (outs) => Object.entries(outs).map(([o, v]) => ({ name: Q.SCOPE_DECISION(o, v), conclusion: "success" }));
const qscope = (steps = []) => job("queue-scope", "success", LINUX, "completed", { steps: [{ name: R.GUI_NOT_NEEDED_STEP, conclusion: "success" }, ...decided({ run: true, ...(steps.some((s) => s.name.startsWith("Queue scope decision: smoke_mac=")) ? {} : { smoke_mac: true }) }), ...steps] });
// The scope outputs a workflow's TRAIN_REQUIRED entries are gated by, all decided true by default.
const outsOf = (p) => Object.fromEntries(Q.TRAIN_REQUIRED.filter((e) => e.workflow === p && e.gate !== "always").map((e) => [e.gate.out, true]));

// One queue commit: ci.yml (Linux checks + macOS claude-code-macos + mac-tail waiter), desktop.yml (Linux native-partition/cockpit-pins + GUI and
// macOS legs + waiters), repo-checks (Linux + notices-macos), u11-native (macOS leg on the owner non-GUI Mac), every other
// queue workflow green Linux. Overrides replace a job by name.
function commit({ sha = G, pr = 7, over = {}, drop = [], desktopSteps = [] } = {}) {
  // over / drop keys: a job name (every workflow) or "<workflow file>:<job name>" (that workflow only).
  const pick = (list, wf) => list.filter((j) => !drop.includes(j.name) && !drop.includes(`${wf}:${j.name}`)).map((j) => {
    const f = over[`${wf}:${j.name}`] ?? over[j.name];
    return f ? { ...j, ...f(j) } : j;
  });
  const linuxOf = (p) => Q.TRAIN_REQUIRED.filter((e) => e.workflow === p).map((e) => job(e.label, "success", LINUX, "completed", e.gate === "always" ? { steps: decided(outsOf(p)) } : {}));
  const runs = [
    qrun(CI, pick([job("queue-reuse", "success", LINUX, "completed", { steps: decided(outsOf(CI)) }), job("checks"), job("cli"), job("codex"),
      job("recovery", "success", HOSTED_MAC), job("mac-tail / defer"), job("claude-code-macos", "success", HOSTED_MAC)], "ci.yml"), { sha, pr }),
    qrun(DESKTOP, pick([qscope(desktopSteps), job("native-partition"), job("cockpit-pins"), job("native-smoke", "success", HOSTED_MAC), job("gui-scope"), job("gui-defer"),
      job("gui-pool"), job("native (macos-latest) / native (macos-latest)", "success", OWNER_GUI),
      job("native-headless (macos-latest) / native-headless (macos-latest)", "success", HOSTED_MAC),
      job("cockpit-spi-tests", "success", { labels: ["macos-15"], runner_group_name: "GitHub Actions" }), job("app-smoke", "success", HOSTED_MAC)], "desktop.yml"), { sha, pr }),
    qrun(REPO_CHECKS, pick([job("checks"), job("mac-tail / defer"), job("notices-macos", "success", HOSTED_MAC)], "repo-checks.yml"), { sha, pr }),
    qrun(U11N, pick([job("queue-scope"), job("mac-tail / defer"), job("native / u11-native (macos-15)", "success", OWNER_MAC)], "u11-native.yml"), { sha, pr }),
    ...R.QUEUE_WORKFLOWS.filter((p) => ![CI, DESKTOP, REPO_CHECKS, U11N].includes(p)).map((p) => qrun(p, pick(linuxOf(p), p.split("/").pop()), { sha, pr })),
  ];
  for (const r of runs) {
    r.status = r.jobs.every((j) => j.status === "completed") ? "completed" : "in_progress";
    const bad = r.jobs.some((j) => j.status === "completed" && !["success", "skipped", "neutral"].includes(j.conclusion));
    r.conclusion = r.status === "completed" ? (bad ? "failure" : "success") : null;
  }
  const desktop = runs.find((r) => r.path === DESKTOP);
  const queueCheckRuns = runs.flatMap((r) => r.jobs.map((j) => ({ id: j.id, name: j.name, status: j.status, conclusion: j.conclusion,
    started_at: j.started_at, check_suite: { id: r.check_suite_id } })));
  return { sha, pr, queueRuns: runs, queueCheckRuns, desktopJobs: desktop.jobs, desktopRunId: desktop.id };
}
const okPr = { state: R.SUCCESS, why: "ok", hostedExempt: true };
function group(c, { mode = "train", prResult = okPr, members = [], now = T0, mac = null } = {}) {
  const steps = [...members.map((m) => ({ pr: m.pr, sha: m.sha, prResult: okPr, mergeProof: { ok: true } })), { pr: c.pr, sha: c.sha, prResult, mergeProof: { ok: true } }];
  return R.evaluateGroup({ steps, ...c, groupSha: c.sha, repo: REPO, now, queueMac: mode, members, mac });
}
const both = (c, opts = {}) => [group(c, { ...opts, mode: "legacy" }), group(c, { ...opts, mode: "train" })];
const red = (j) => ({ status: "completed", conclusion: "failure" });

test("mode: only train activates; GitHub's case-insensitive == is mirrored; anything else is legacy", () => {
  for (const v of [undefined, null, "", "legacy", "gate", "post-merge", " train", "train ", "trains", "tra in", 1]) assert.equal(Q.queueMacMode(v), Q.LEGACY, String(v));
  for (const v of ["train", "TRAIN", "Train"]) assert.equal(Q.queueMacMode(v), Q.TRAIN, v);
  assert.equal(group(commit()).state, R.SUCCESS, "all green: train passes");
  assert.equal(group(commit(), { mode: "legacy" }).state, R.SUCCESS, "all green: legacy passes");
  assert.equal(R.evaluateGroup({ steps: [{ pr: 7, prResult: okPr, mergeProof: { ok: true } }], ...commit(), repo: REPO, now: T0 }).state, R.SUCCESS, "no mode given = legacy");
});

test("a red macOS-only or GUI-only leg fails the group in legacy mode and passes in train mode", () => {
  for (const name of ["claude-code-macos", "app-smoke", "cockpit-spi-tests", "notices-macos", "native (macos-latest) / native (macos-latest)",
    "native-headless (macos-latest) / native-headless (macos-latest)", "native / u11-native (macos-15)"]) {
    const [legacy, train] = both(commit({ over: { [name]: red } }));
    assert.equal(legacy.state, R.FAILURE, `legacy: ${name}`);
    assert.equal(train.state, R.SUCCESS, `train: ${name} ${train.why}`);
  }
  // Waiters (D488 gui-defer, D547 mac-tail) that failed or timed out: legacy fails, train sets them aside too.
  for (const name of ["gui-defer", "mac-tail / defer", "gui-pool", "gui-scope"]) {
    const [legacy, train] = both(commit({ over: { [name]: red } }));
    assert.equal(legacy.state, R.FAILURE, `legacy: ${name}`);
    assert.equal(train.state, R.SUCCESS, `train: ${name} ${train.why}`);
  }
  // A macOS leg cancelled while waiting for a runner (no runner group yet) is set aside like a red one.
  const unassigned = { labels: ["macos-latest"], runner_group_id: 0, runner_group_name: "", runner_name: "" };
  assert.equal(group(commit({ over: { "claude-code-macos": () => ({ ...unassigned, status: "completed", conclusion: "cancelled" }) } })).state, R.SUCCESS);
});

test("a red, cancelled, timed-out or unfinished Linux job never passes, in either mode", () => {
  for (const [name, wf] of [["checks", "ci"], ["cli", "ci"], ["native-partition", "desktop"], ["cockpit-pins", "desktop"], ["queue-scope", "desktop"], ["queue-scope", "u11-native"]]) {
    for (const conclusion of ["failure", "cancelled", "timed_out", "action_required"]) {
      for (const r of both(commit({ over: { [name]: () => ({ status: "completed", conclusion }) } }))) assert.equal(r.state, R.FAILURE, `${wf} ${name} ${conclusion}: ${r.why}`);
    }
    for (const r of both(commit({ over: { [name]: () => ({ status: "in_progress", conclusion: null, started_at: at(-5) }) } }))) assert.equal(r.state, R.PENDING, `${name} running`);
  }
  // A red Linux job beside a red macOS leg in the same mixed workflow: the Linux failure is reported.
  const mixed = group(commit({ over: { checks: red, "claude-code-macos": red } }));
  assert.equal(mixed.state, R.FAILURE);
  assert.match(mixed.why, /checks failure/);
  assert.doesNotMatch(mixed.why, /claude-code-macos/);
});

test("native smoke gates each candidate, with skips tied to its own scope", () => {
  const skipped = () => ({ conclusion: "skipped", labels: [] });
  for (const [conclusion, state] of [["failure", R.FAILURE], ["cancelled", R.FAILURE], ["skipped", R.FAILURE], ["queued", R.PENDING], ["missing", R.PENDING], ["success", R.SUCCESS]]) {
    const opts = conclusion === "missing" ? { drop: ["native-smoke"] } : {
      over: { "native-smoke": () => conclusion === "queued" ? { status: "queued", conclusion: null } : { conclusion } },
    };
    const desktopSteps = decided({ smoke_mac: true });
    for (const mode of ["train", "legacy"]) {
      const verdict = group(commit({ ...opts, desktopSteps }), { mode });
      assert.equal(verdict.state, state, `${mode} ${conclusion}: ${verdict.why}`);
    }
  }
  const docs = commit({ desktopSteps: decided({ smoke_mac: false }), over: { "native-smoke": skipped } });
  for (const verdict of both(docs)) assert.equal(verdict.state, R.SUCCESS, verdict.why);
  const missing = commit({ over: { "native-smoke": skipped, "queue-scope": (j) => ({ steps: j.steps.filter((s) => !s.name.includes("smoke_mac=")) }) } });
  for (const verdict of both(missing)) assert.equal(verdict.state, R.PENDING, verdict.why);
});

test("a missing required workflow, a required run that ran nothing, or unreadable jobs never pass in train mode", () => {
  const c = commit();
  const noCi = { ...c, queueRuns: c.queueRuns.filter((r) => r.path !== CI) };
  for (const r of both(noCi)) assert.equal(r.state, R.PENDING, "ci.yml not started");
  assert.equal(group(noCi, { now: T0 + 200 * 60000 }).state, R.FAILURE, "never started: the queued cap still fires");
  // A required workflow whose whole run was skipped (no job ran): fails in train mode.
  const skipped = commit();
  const u7 = skipped.queueRuns.find((r) => r.path === ".github/workflows/u7-credential-agent.yml");
  u7.conclusion = "skipped"; u7.jobs = [];
  assert.equal(group(skipped).state, R.FAILURE);
  // A failed run whose job list could not be read: pending in train mode (never judged green, never guessed red).
  const unread = commit({ over: { "claude-code-macos": red } });
  delete unread.queueRuns.find((r) => r.path === CI).jobs;
  assert.equal(group(unread).state, R.PENDING);
  assert.match(group(unread).why, /jobs not read/);
  // A run GitHub refused at parse time fails whatever the mode.
  const broken = commit();
  Object.assign(broken.queueRuns.find((r) => r.path === CI), { conclusion: "startup_failure", jobs: [] });
  for (const r of both(broken)) assert.equal(r.state, R.FAILURE);
});

test("renamed or relabelled jobs stay required: placement comes from GitHub's job record", () => {
  // A Linux job named like a macOS leg: on ubuntu, so required.
  assert.equal(group(commit({ over: { "app-smoke": () => ({ ...LINUX, status: "completed", conclusion: "failure" }) } })).state, R.FAILURE, "macOS name on Linux");
  // A self-hosted Linux runner named like a waiter: required.
  assert.equal(group(commit({ over: { "gui-defer": () => ({ ...SELF_LINUX, status: "completed", conclusion: "failure" }) } })).state, R.FAILURE, "waiter on self-hosted");
  assert.equal(group(commit({ over: { "mac-tail / defer": () => ({ ...OWNER_MAC, status: "completed", conclusion: "failure" }) } })).state, R.FAILURE, "waiter on a Mac");
  // A job with no runner record at all that did not skip: required.
  assert.equal(group(commit({ over: { "app-smoke": () => ({ labels: [], runner_group_name: null, status: "completed", conclusion: "failure" }) } })).state, R.FAILURE, "no labels");
  // A table name in a workflow the table does not list for it: required.
  const c = commit();
  c.queueRuns.find((r) => r.path === ".github/workflows/u11-cockpit.yml").jobs.push(job("app-smoke", "failure", HOSTED_MAC));
  c.queueRuns.find((r) => r.path === ".github/workflows/u11-cockpit.yml").conclusion = "failure";
  assert.equal(group(c).state, R.FAILURE, "another workflow");
  // An unknown new macOS job (not in the table) stays required.
  const d = commit();
  const ciRun = d.queueRuns.find((r) => r.path === CI);
  ciRun.jobs.push(job("brand-new-macos-leg", "failure", HOSTED_MAC)); ciRun.conclusion = "failure";
  assert.equal(group(d).state, R.FAILURE, "unknown job");
  for (const [p, j] of [[DESKTOP, { name: "app-smoke", labels: ["macos-latest"], runner_group_name: "Default", status: "completed", conclusion: "failure" }]])
    assert.equal(Q.isTrainLeg(p, j), true, "a self-hosted macOS runner still places a macOS leg on a Mac");
  assert.equal(Q.isTrainLeg(CI, { name: "checks", ...HOSTED_MAC, status: "completed", conclusion: "failure" }), false);
});

test("a group with a workflow-changing PR gets no set-aside (hosted.mjs rule 3)", () => {
  const c = commit({ over: { "app-smoke": red } });
  assert.equal(group(c, { prResult: { ...okPr, hostedExempt: false } }).state, R.FAILURE, "head PR changes a workflow");
  assert.equal(group(c, { prResult: { state: R.SUCCESS, why: "ok" } }).state, R.FAILURE, "unknown = not exempt");
  // A member PR that changes a workflow withdraws the set-aside for the whole group.
  const m = { ...commit({ sha: M1, pr: 6 }), pr: 6, sha: M1 };
  const steps = [{ pr: 6, sha: M1, prResult: { ...okPr, hostedExempt: false }, mergeProof: { ok: true } }, { pr: 7, sha: G, prResult: okPr, mergeProof: { ok: true } }];
  assert.equal(R.evaluateGroup({ steps, ...c, groupSha: G, repo: REPO, now: T0, queueMac: "train", members: [m] }).state, R.FAILURE);
  // The full macOS legs are skipped in train mode. The required smoke and Linux jobs still have to pass.
  const offInTrain = ["claude-code-macos", "app-smoke", "cockpit-spi-tests", "notices-macos", "native (macos-latest) / native (macos-latest)",
    "native-headless (macos-latest) / native-headless (macos-latest)", "native / u11-native (macos-15)", "mac-tail / defer", "gui-scope", "gui-defer", "gui-pool"];
  const fresh = commit({ over: Object.fromEntries(offInTrain.map((n) => [n, () => ({ status: "completed", conclusion: "skipped", labels: [] })])) });
  assert.equal(group(fresh, { prResult: { ...okPr, hostedExempt: false } }).state, R.SUCCESS);
});

test("review and merge proof still decide: a withdrawn review or a failed PR verdict never passes", () => {
  for (const prResult of [{ state: R.PENDING, why: "review withdrawn at this head", hostedExempt: true }, { state: R.FAILURE, why: "blocked", hostedExempt: true }])
    assert.equal(group(commit({ over: { "app-smoke": red } }), { prResult }).state, R.FAILURE, prResult.why);
  const c = commit();
  const r = R.evaluateGroup({ steps: [{ pr: 7, prResult: okPr, mergeProof: { ok: false, why: "not GitHub-signed" } }], ...c, groupSha: G, repo: REPO, now: T0, queueMac: "train" });
  assert.equal(r.state, R.FAILURE);
});

test("replay #1376: Linux green, GUI defer failed, a macOS retry queued: legacy holds, train passes only with valid admission", () => {
  // desktop run still running: gui-defer failed after its 70-minute deadline, native-headless re-run (attempt 2) waiting for a Mac;
  // ci.yml claude-code-macos queued on the hosted pool. Every Linux job green.
  const replay = () => commit({ over: {
    "gui-defer": () => ({ status: "completed", conclusion: "failure" }),
    "native (macos-latest) / native (macos-latest)": () => ({ status: "completed", conclusion: "skipped", labels: [] }),
    "gui-pool": () => ({ status: "completed", conclusion: "skipped" }),
    "native-headless (macos-latest) / native-headless (macos-latest)": () => ({ status: "queued", conclusion: null, created_at: at(-200), started_at: at(-200) }),
    "claude-code-macos": () => ({ status: "queued", conclusion: null, created_at: at(-200), started_at: at(-200) }),
  } });
  const c = replay();
  for (const r of c.queueRuns.filter((r) => [DESKTOP, CI].includes(r.path))) r.run_attempt = 2;
  const legacy = group(c, { mode: "legacy" });
  assert.notEqual(legacy.state, R.SUCCESS, `legacy holds: ${legacy.why}`);
  const train = group(c);
  assert.equal(train.state, R.SUCCESS, train.why);
  // Queued for 200 minutes: the set-aside legs never time the group out in train mode (legacy's queued cap fires).
  assert.match(legacy.why, /queued cap|failed|GUI/);
  // Admission: the same evidence with a pending or failed PR verdict fails.
  assert.equal(group(replay(), { prResult: { state: R.PENDING, why: "no verdict at head", hostedExempt: true } }).state, R.FAILURE);
  // A Linux job still unfinished keeps it pending, and past the running cap it times out.
  const linuxRunning = commit({ over: { "claude-code-macos": () => ({ status: "queued", conclusion: null }), "native-partition": () => ({ status: "in_progress", conclusion: null, started_at: at(-20) }) } });
  assert.equal(group(linuxRunning).state, R.PENDING);
  const linuxStuck = commit({ over: { "claude-code-macos": () => ({ status: "queued", conclusion: null }), "native-partition": () => ({ status: "in_progress", conclusion: null, started_at: at(-200) }) } });
  assert.match(group(linuxStuck).why, /timed out \(running cap: native-partition/);
});

test("an unfinished run with no unfinished set-aside leg waits (a Linux job may not be listed yet); a stale attempt's red Linux job fails", () => {
  const c = commit({ over: { "claude-code-macos": red } });
  const ciRun = c.queueRuns.find((r) => r.path === CI);
  ciRun.status = "in_progress"; ciRun.conclusion = null;
  assert.equal(group(c).state, R.PENDING);
  // The jobs of the attempt the run names decide: attempt 2 re-ran only the macOS leg, its Linux job is still red.
  const d = commit({ over: { cli: red, "claude-code-macos": () => ({ status: "queued", conclusion: null }) } });
  d.queueRuns.find((r) => r.path === CI).run_attempt = 2;
  assert.equal(group(d).state, R.FAILURE);
});

test("macrevb-1541-1: a train verdict needs every expected Linux job listed, and a skip only as a consistent scope decision", () => {
  const macQueued = { "claude-code-macos": () => ({ status: "queued", conclusion: null }) };
  const skip = () => ({ status: "completed", conclusion: "skipped" });
  const cases = [
    ["cli missing beside a queued macOS leg", { drop: ["cli"], over: macQueued }, R.PENDING],
    ["cli skipped while checks and codex ran", { over: { ...macQueued, cli: skip } }, R.FAILURE],
    ["queue-reuse skipped", { over: { ...macQueued, "queue-reuse": skip, cli: skip, codex: skip, "ci.yml:checks": skip } }, R.FAILURE],
    ["queue-reuse missing", { drop: ["queue-reuse"], over: macQueued }, R.PENDING],
    ["cli, codex and checks all skipped by a queue-reuse that recorded run=false", { over: { ...macQueued, cli: skip, codex: skip, "ci.yml:checks": skip, "queue-reuse": () => ({ steps: decided({ run: false }) }) } }, R.FAILURE],
    ["cli, codex and checks all skipped together although queue-reuse recorded run=true", { over: { ...macQueued, cli: skip, codex: skip, "ci.yml:checks": skip } }, R.FAILURE],
    ["cli, codex and checks all skipped, queue-reuse recorded no decision (older candidate)", { over: { ...macQueued, cli: skip, codex: skip, "ci.yml:checks": skip, "queue-reuse": () => ({ steps: [] }) } }, R.PENDING],
    ["queue-reuse recorded both decisions", { over: { ...macQueued, cli: skip, codex: skip, "ci.yml:checks": skip, "queue-reuse": () => ({ steps: decided({ run: true }).concat(decided({ run: false })) }) } }, R.FAILURE],
    ["transport-fuzz linux (single consumer) skipped although queue-scope recorded run=true", { over: { "transport-fuzz.yml:linux": skip } }, R.FAILURE],
    ["ci checks skipped while cli and codex ran (completed run, red macOS leg)", { over: { "claude-code-macos": red, "ci.yml:checks": skip } }, R.FAILURE],
    ["u11-cockpit visual skipped under a recorded visual=false", { over: { "visual": skip, "u11-cockpit.yml:queue-scope": () => ({ steps: decided({ run: true, visual: false }) }) } }, R.SUCCESS],
    ["u11-cockpit visual skipped under a recorded visual=true", { over: { "visual": skip } }, R.FAILURE],
    ["desktop native-partition missing beside a queued GUI leg", { drop: ["native-partition"], over: { "native (macos-latest) / native (macos-latest)": () => ({ status: "queued", conclusion: null }) } }, R.PENDING],
    ["desktop cockpit-pins skipped while native-partition ran", { over: { "cockpit-pins": skip, "app-smoke": () => ({ status: "queued", conclusion: null }) } }, R.FAILURE],
    ["repo-checks checks missing beside notices-macos red", { drop: ["repo-checks.yml:checks"], over: { "notices-macos": red } }, R.PENDING],
  ];
  for (const [label, opts, want] of cases) {
    const head = group(commit(opts));
    assert.equal(head.state, want, `head: ${label}: ${head.why}`);

  }
});

test("macrevb-1541-2: a mixed-mode group (desktop legacy, another workflow train) fails the legacy gate after a rollback", () => {
  const trainTail = { "mac-tail / defer": () => ({ name: "mac-tail", status: "completed", conclusion: "skipped", labels: [] }),
    "notices-macos": () => ({ status: "completed", conclusion: "skipped", labels: [] }) };
  // repo-checks built in train mode (its mac-tail and notices-macos skipped); desktop and the rest legacy, no desktop marker.
  const mixed = (sha = G, pr = 7) => {
    const c = commit({ sha, pr });
    const rc = c.queueRuns.find((r) => r.path === REPO_CHECKS);
    rc.jobs = rc.jobs.map((j) => (trainTail[j.name] ? { ...j, ...trainTail[j.name](j) } : j));
    return c;
  };
  const head = group(mixed(), { mode: "legacy" });
  assert.equal(head.state, R.FAILURE, head.why);
  assert.match(head.why, /built without macOS legs in train mode \(repo-checks\.yml\)/);
  // Train mode accepts the same mixed group on its Linux evidence.
  assert.equal(group(mixed()).state, R.SUCCESS);
  // A fully evidenced legacy group still passes; a mac-tail skipped because an earlier job failed is that job's failure, not train.
  assert.equal(group(commit(), { mode: "legacy" }).state, R.SUCCESS);
  const upstream = commit();
  const u7 = upstream.queueRuns.find((r) => r.path === ".github/workflows/u7-credential-agent.yml");
  u7.jobs = [job("queue-scope", "failure"), { ...job("mac-tail"), status: "completed", conclusion: "skipped" }]; u7.conclusion = "failure";
  const up = group(upstream, { mode: "legacy" });
  assert.equal(up.state, R.FAILURE);
  assert.doesNotMatch(up.why, /train mode/);
});

test("train-built group under legacy (rollback): fails, so it is rebuilt with fresh macOS evidence", () => {
  const c = commit({ desktopSteps: [{ name: Q.TRAIN_MARKER_STEP, conclusion: "success" }] });
  const legacy = group(c, { mode: "legacy" });
  assert.equal(legacy.state, R.FAILURE);
  assert.match(legacy.why, /QUEUE_MAC_MODE is legacy now/);
  assert.equal(group(c).state, R.SUCCESS, "train accepts its own groups");
  assert.equal(Q.builtInTrainMode([{ name: "queue-scope", steps: [{ name: Q.TRAIN_MARKER_STEP, conclusion: "skipped" }] }]), false);
});

test("train mode reads no GUI or macOS cover and never judges a GUI leg", () => {
  // GUI leg skipped with no "not needed" step and no cover: legacy fails closed, train does not read it.
  const c = commit({ over: {
    "queue-scope": (j) => ({ steps: j.steps.filter((s) => s.name !== R.GUI_NOT_NEEDED_STEP) }),
    "native (macos-latest) / native (macos-latest)": () => ({ status: "completed", conclusion: "skipped" }),
  } });
  assert.equal(group(c, { mode: "legacy" }).state, R.FAILURE);
  assert.equal(group(c).state, R.SUCCESS);
  const ev = readFileSync(join(root, "scripts/merge-gates/evaluate.mjs"), "utf8");
  assert.match(ev, /queueMac !== TRAIN \? await readGuiCover/);
  assert.match(ev, /if \(queueMac !== TRAIN\) await readMacCovers/);
  assert.match(ev, /const queueMac = queueMacMode\(env\.QUEUE_MAC_MODE\)/);
  assert.match(wfText(".github/workflows/merge-gates.yml"), /^ {10}QUEUE_MAC_MODE: \$\{\{ vars\.QUEUE_MAC_MODE \}\}$/m);
});

// ---- The table and the producers against main's workflows ----
function jobBlocks(text) {
  const lines = text.split("\n"), start = lines.findIndex((l) => /^jobs:/.test(l));
  const jobs = new Map();
  let cur = null;
  for (const line of lines.slice(start + 1)) {
    if (/^[A-Za-z_"'-]+:/.test(line)) break;
    const m = /^  ([A-Za-z][\w-]*):\s*$/.exec(line);
    if (m) { cur = []; jobs.set(m[1], cur); continue; }
    if (cur) cur.push(line);
  }
  return jobs;
}
const needsOf = (lines) => {
  const l = lines.find((x) => /^    needs:/.test(x));
  if (!l) return [];
  const v = l.replace(/^    needs:\s*/, "").trim();
  return v.startsWith("[") ? v.slice(1, -1).split(",").map((s) => s.trim()) : [v];
};
const ifOf = (lines) => lines.find((l) => /^    if:/.test(l)) ?? "";

test("every table job exists in its workflow, and no required job depends on one (directly or through another)", () => {
  for (const wf of Q.TRAIN_WORKFLOWS) {
    const jobs = jobBlocks(wfText(wf));
    const train = new Set(Q.TRAIN_LEGS.filter((l) => l.workflow === wf).map((l) => l.key));
    for (const key of train) assert.ok(jobs.get(key), `${wf}: job ${key}`);
    for (const [name, lines] of jobs) {
      if (train.has(name)) continue;
      for (const n of needsOf(lines)) assert.ok(!train.has(n), `${wf}: required job ${name} needs train job ${n}`);
    }
  }
  for (const wf of R.QUEUE_WORKFLOWS) assert.ok(Q.TRAIN_WORKFLOWS.includes(wf) || !/runs-on: macos|trusted-mac\.yml/.test(wfText(wf)), `${wf}: a macOS job outside the table`);
});

test("TRAIN_REQUIRED covers every required merge-group job with its scope gate", () => {
  const groupOnly = /github\.event_name == 'merge_group'|github\.event_name != 'merge_group' \|\|/;
  for (const wf of R.QUEUE_WORKFLOWS) {
    const jobs = jobBlocks(wfText(wf));
    const train = new Set(Q.TRAIN_LEGS.filter((l) => l.workflow === wf).map((l) => l.key));
    const required = new Map(Q.TRAIN_REQUIRED.filter((e) => e.workflow === wf).map((e) => [e.key, e]));
    for (const [key, lines] of jobs) {
      if (key === "result" || key.endsWith("-result")) continue; // The producer suite covers the result jobs separately.
      // #2312: ci.yml's calls of the other queue workflows; each one's jobs are checked under its own file.
      if (wf === Q.TRAIN_REQUIRED[0].workflow && R.QUEUE_WORKFLOWS.includes(`.github/workflows/${key}.yml`)) continue;
      if (key === "queue-reuse") { assert.ok(!ifOf(lines).includes("merge_group"), "the draft proof never starts in a group"); continue; }
      if (key === Q.SHARED_SCOPE_JOB) { assert.equal(ifOf(lines), "    if: ${{ github.event_name == 'merge_group' }}"); continue; }
      // The exact push guard is true on every merge group, regardless of the train switch or caller.
      const guard = ifOf(lines);
      const repoPushGuard = wf === REPO_CHECKS && key === "checks" &&
        guard === "    if: ${{ " + PUSH_SKIP + " }}" && PUSH_SKIP.startsWith("(github.event_name != 'push' || ");
      const cond = repoPushGuard ? "" : guard;
      // WP3.1: a job gated only by its scope output runs on every event, so a merge group starts it too.
      const inGroup = !cond || cond === "    if: ${{ !inputs.queue_run }}" || groupOnly.test(cond) || /needs\.[a-z-]+\.outputs\.[a-z_]+ == 'true'/.test(cond) && !/github\.event_name == '(workflow_dispatch|pull_request|schedule)'/.test(cond) || /github\.event_name != 'pull_request'/.test(cond) && !/github\.event_name == '(workflow_dispatch|pull_request|schedule)'/.test(cond);
      if (train.has(key) || !inGroup) { assert.ok(!required.has(key), `${wf} ${key}: listed but not a required group job`); continue; }
      const e = required.get(key);
      // #2312: ci.yml's local scope job is gone. Its gate is the shared decision; older groups still have the local record.
      if (wf === ".github/workflows/ci.yml" && e?.gate.scope === "queue-reuse") {
        assert.ok(cond.includes(`needs.shared-queue-scope.outputs.ci-${e.gate.out} == 'true'`), `${wf} ${key}: gated by the shared scope`);
        continue;
      }
      assert.ok(e, `${wf}: group job ${key} is in neither TRAIN_LEGS nor TRAIN_REQUIRED`);
      if (e.gate === "always") {
        const groupScopeConditions = [
          "",
          "    if: ${{ github.event_name == 'merge_group' && !inputs.queue_run }}",
          "    if: ${{ ((github.event_name == 'pull_request' && !github.event.pull_request.draft) || github.event_name == 'merge_group') && !inputs.queue_run }}",
          "    if: ${{ (github.event_name != 'pull_request' || !github.event.pull_request.draft) && !inputs.queue_run }}",
          // #3198 (U10, U11): the same two without a draft condition; merge groups are unchanged.
          "    if: ${{ (github.event_name == 'pull_request' || github.event_name == 'merge_group') && !inputs.queue_run }}",
          "    if: ${{ !inputs.queue_run }}",
        ];
        assert.ok(groupScopeConditions.includes(cond), `${wf} ${key}: always-run scope job on merge groups`);
      } else assert.ok(cond.includes(`needs.${e.gate.scope}.outputs.${e.gate.out} == 'true' || inputs.queue_${e.gate.out} == 'true'`), `${wf} ${key}: gated by ${e.gate.scope}.${e.gate.out}`);
    }
    for (const key of required.keys()) assert.ok(jobs.has(key), `${wf}: TRAIN_REQUIRED job ${key} exists`);
  }
});

test("producers defer the full macOS legs and waiters in train mode", () => {
  const GUARD = " && vars.QUEUE_MAC_MODE != 'train' }}";
  for (const wf of Q.TRAIN_WORKFLOWS) {
    const jobs = jobBlocks(wfText(wf));
    for (const l of Q.TRAIN_LEGS.filter((x) => x.workflow === wf)) {
      const cond = ifOf(jobs.get(l.key));
      if (l.key === "mac-tail") { assert.ok(cond.endsWith(GUARD), `${wf} mac-tail: ${cond}`); assert.match(cond, /github\.event_name == 'merge_group'/); continue; }
      // Each other train job starts in a merge group only through mac-tail's output, desktop queue-scope's outputs (all false
      // in train mode), or a job that itself depends on them; dispatch- or schedule-only jobs never start in a group.
      const guarded = [/needs\.mac-tail\.outputs\.mac == 'true'/, /needs\.queue-scope\.outputs\.(hosted|headless|gui) == 'true'/,
        /needs\.gui-scope\.result == 'success'/, /needs\.gui-pool\.result == 'success'/, /github\.event_name == 'schedule'/,
        /github\.event_name == 'workflow_dispatch' }}/];
      const osLine = jobs.get(l.key).find((x) => /^        os:/.test(x)) ?? "";
      assert.ok(guarded.some((re) => re.test(cond) || re.test(osLine)) || !/merge_group/.test(wfText(wf)), `${wf} ${l.key}: ${cond}`);
    }
  }
  // The guard only ever narrows merge groups: no pull_request or push condition mentions the mode.
  for (const wf of Q.TRAIN_WORKFLOWS) {
    const text = wfText(wf);
    for (const line of text.split("\n").filter((x) => x.includes("QUEUE_MAC_MODE"))) assert.ok(/^\s*#|QUEUE_MAC_MODE: \$\{\{ vars\.QUEUE_MAC_MODE \}\}$|^ {10}mode="\$\{QUEUE_MAC_MODE:-\}"$|echo "QUEUE_MAC_MODE=train|^ {6}- name: macOS and GUI legs after merge/.test(line) || line.endsWith(GUARD), `${wf}: ${line}`);
    assert.deepEqual(workflowProblems(text, wf), [], wf);
  }
  const desktop = wfText(DESKTOP);
  assert.ok(desktop.includes(`- name: ${Q.TRAIN_MARKER_STEP}\n        if: \${{ steps.scope.outputs.train == 'true' }}`), "desktop records the marker step");
});

function scopeRun(commits, env = {}) {
  const text = wfText(DESKTOP);
  const step = text.slice(text.indexOf("\n  queue-scope:\n")).split("\n      - id: scope\n")[1];
  const lines = step.split("\n"), r = lines.findIndex((l) => /^        run: \|$/.test(l));
  const body = [];
  for (const l of lines.slice(r + 1)) { if (l.trim() && !l.startsWith("          ")) break; body.push(l.slice(10)); }
  const queuePaths = /QUEUE_PATHS: (.+)$/m.exec(step)[1];
  const macPaths = /MAC_PATHS: (.+)$/m.exec(text)[1];
  const repo = mkdtempSync(join(tmpdir(), "queue-mac-"));
  const sh = (...a) => { const x = spawnSync(a[0], a.slice(1), { cwd: repo, encoding: "utf8" }); assert.equal(x.status, 0, x.stderr); return x.stdout.trim(); };
  sh("git", "init", "-q"); sh("git", "config", "user.email", "t@example.com"); sh("git", "config", "user.name", "t");
  const commitFile = (f, content) => { mkdirSync(join(repo, f, ".."), { recursive: true }); writeFileSync(join(repo, f), content ?? String(Math.random())); sh("git", "add", "-A"); sh("git", "commit", "-qm", f); };
  commitFile("desktop/native/a.swift", "main version"); commitFile("README.txt");
  sh("git", "update-ref", "refs/remotes/origin/main", "HEAD");
  let base = null;
  commits.forEach(([f, c], i) => { if (i === commits.length - 1) base = sh("git", "rev-parse", "HEAD"); commitFile(f, c); });
  const out = join(repo, "out.txt"); writeFileSync(out, "");
  const x = spawnSync("bash", ["-e", "-c", body.join("\n")], { cwd: repo, encoding: "utf8", env: { ...process.env, BASE: base, EVENT: "merge_group", GITHUB_WORKSPACE: root, GITHUB_OUTPUT: out, RUNNER_TEMP: repo, QUEUE_PATHS: queuePaths, MAC_PATHS: macPaths, ...env } });
  assert.equal(x.status, 0, x.stderr + x.stdout);
  return Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("=")));
}

test("desktop.yml queue-scope defers the full macOS legs in train mode and keeps the Linux scope", () => {
  const change = [["desktop/native/a.swift", "entry 1"], ["desktop/native/b.swift", "tail"]];
  for (const mode of ["train", "TRAIN"]) {
    const t = scopeRun(change, { QUEUE_MAC_MODE: mode });
    assert.deepEqual([t.gui, t.hosted, t.headless, t.run, t.train], ["false", "false", "false", "true", "true"], mode);
  }
  for (const mode of [undefined, "", "legacy", " train", "post-merge"]) {
    const l = scopeRun(change, mode === undefined ? {} : { QUEUE_MAC_MODE: mode });
    assert.deepEqual([l.gui, l.hosted, l.headless, l.run, l.train], ["true", "true", "true", "true", undefined], String(mode));
  }
  const docs = scopeRun([["docs/a.txt"], ["docs/b.txt"]], { QUEUE_MAC_MODE: "train" });
  assert.deepEqual([docs.gui, docs.hosted, docs.headless, docs.run], ["false", "false", "false", "false"]);
});

test("desktop.yml runs the hosted native smoke only on merge groups whose candidate changes a Mac path", () => {
  const job = jobBlocks(wfText(DESKTOP)).get("native-smoke");
  assert.ok(job, "native-smoke job exists");
  assert.deepEqual(needsOf(job), ["queue-scope"]);
  assert.equal(ifOf(job), "    if: ${{ !cancelled() && !failure() && github.event_name == 'merge_group' && (github.event_name != 'pull_request' || !github.event.pull_request.draft) && (needs.queue-scope.outputs.smoke_mac == 'true' || inputs.queue_smoke_mac == 'true') }}");
  assert.ok(job.includes("    runs-on: macos-15"));
  const code = job.join("\n");
  assert.doesNotMatch(code, /self-hosted|continue-on-error|trusted-mac\.yml/);
  for (const check of ["PulseAppServicesTests/test.*Presence", "CockpitScreenSelectionTests", "desktop/native/ModelPlanSettings", "ObservationSelfTests.swift", "ModelPlanDockInstrumentChecks"]) assert.ok(code.includes(check), check);
  for (const mode of ["train", "legacy"]) {
    const scope = { QUEUE_MAC_MODE: mode };
    assert.equal(scopeRun([["desktop/native/路径.swift"]], scope).smoke_mac, "true");
    assert.equal(scopeRun([["clients/swift/Client.swift"]], scope).smoke_mac, "true");
    assert.equal(scopeRun([["desktop/native/README.md"]], scope).smoke_mac, "false");
    assert.equal(scopeRun([["desktop/native/a.swift", "earlier entry"], ["docs/notes.txt"]], scope).smoke_mac, "false");
  }
});

// Runs one workflow's real scope step (job `job`, step id `id`) in a scratch repo and returns its outputs and the decision steps the
// job then records (each "Queue scope decision" step's `if` evaluated against those outputs).
function realScope(path, job, id, commits, { base = "parent", dropOutputs = [] } = {}) {
  const text = wfText(path);
  const block = text.slice(text.indexOf(`\n  ${job}:\n`)).split(/\n  [a-z][\w-]*:\n/)[1];
  const step = block.split(`\n      - id: ${id}\n`)[1];
  const lines = step.split("\n"), r = lines.findIndex((l) => /^        run: \|$/.test(l));
  const body = [];
  for (const l of lines.slice(r + 1)) { if (l.trim() && !l.startsWith("          ")) break; body.push(l.slice(10)); }
  const queuePaths = /QUEUE_PATHS: (.+)$/m.exec(step)[1];
  const repo = mkdtempSync(join(tmpdir(), "queue-scope-real-"));
  const sh = (...a) => { const x = spawnSync(a[0], a.slice(1), { cwd: repo, encoding: "utf8" }); assert.equal(x.status, 0, x.stderr); return x.stdout.trim(); };
  sh("git", "init", "-q"); sh("git", "config", "user.email", "t@example.com"); sh("git", "config", "user.name", "t");
  const commitFile = (f, content) => { mkdirSync(join(repo, f, ".."), { recursive: true }); writeFileSync(join(repo, f), content ?? String(Math.random())); sh("git", "add", "-A"); sh("git", "commit", "-qm", f); };
  commitFile("README.txt", "main");
  sh("git", "update-ref", "refs/remotes/origin/main", "HEAD");
  // A moved base: main gains a commit after the PR branched; the group commit merges the PR onto the new main.
  const pr = sh("git", "rev-parse", "HEAD");
  commitFile("docs/main-moved.txt");
  const movedBase = sh("git", "rev-parse", "HEAD");
  sh("git", "checkout", "-q", "-b", "pr", pr);
  for (const [f, c] of commits) commitFile(f, c);
  sh("git", "checkout", "-q", movedBase);
  sh("git", "merge", "-q", "--no-ff", "-m", "group", "pr");
  const out = join(repo, "out.txt"); writeFileSync(out, "");
  const x = spawnSync("bash", ["-e", "-c", body.join("\n")], { cwd: repo, encoding: "utf8", env: { ...process.env, BASE: base === "parent" ? movedBase : base, GITHUB_WORKSPACE: root, GITHUB_OUTPUT: out, RUNNER_TEMP: repo, QUEUE_PATHS: queuePaths, EVENT: "merge_group" } });
  assert.equal(x.status, 0, x.stderr + x.stdout);
  const outputs = Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => l.split("=")).filter(([k]) => !dropOutputs.includes(k)));
  const steps = [];
  for (const m of block.matchAll(/- name: "(Queue scope decision: ([a-z]+)=(true|false))"\n {8}if: \$\{\{ steps\.([a-z]+)\.outputs\.([a-z]+) == '(true|false)' \}\}/g)) {
    assert.equal(m[4], id, `${path}: decision step reads its scope step`);
    assert.equal(m[2], m[5], `${path}: decision step names its output`);
    assert.equal(m[3], m[6], `${path}: the ${m[3]} record fires only on an explicit ${m[3]}`);
    // GitHub's == ignores case; an absent output is '' and matches neither record.
    if (String(outputs[m[5]] ?? "").toLowerCase() === m[6]) steps.push({ name: m[1], conclusion: "success" });
  }
  return { outputs, steps };
}

test("macrevb-1541-1 replay: transport-fuzz's real scope step decides run=true on a watched path with a moved base; a skipped linux job fails the candidate", () => {
  const TF = ".github/workflows/transport-fuzz.yml";
  const watched = realScope(TF, "queue-scope", "scope", [["scripts/test-transport-fuzz.sh", "changed"]]);
  assert.equal(watched.outputs.run, "true");
  assert.deepEqual(watched.steps.map((x) => x.name), [Q.SCOPE_DECISION("run", true)]);
  const skip = () => ({ status: "completed", conclusion: "skipped" });
  const replay = (scope, sha = G, pr = 7) => commit({ sha, pr, over: { "transport-fuzz.yml:queue-scope": () => ({ steps: scope.steps }), "transport-fuzz.yml:linux": skip } });
  const failed = group(replay(watched));
  assert.equal(failed.state, R.FAILURE, failed.why);
  assert.match(failed.why, /linux skipped although queue-scope decided run=true/);
  // The older local scope step still records run=false on an unwatched change.
  const unwatched = realScope(TF, "queue-scope", "scope", [["docs/other.txt", "changed"]]);
  assert.equal(unwatched.outputs.run, "false");
  assert.deepEqual(unwatched.steps.map((x) => x.name), [Q.SCOPE_DECISION("run", false)]);
  assert.equal(group(replay(unwatched)).state, R.FAILURE);
});

test("every scope job behind a TRAIN_REQUIRED gate records each output it decides, from its own scope step", () => {
  for (const e of Q.TRAIN_REQUIRED.filter((x) => x.gate !== "always" && x.gate.scope !== "queue-reuse")) {
    const text = wfText(e.workflow);
    const block = text.slice(text.indexOf(`\n  ${e.gate.scope}:\n`)).split(/\n  [a-z][\w-]*:\n/)[1];
    const id = new RegExp(`\\n {6}${e.gate.out}: \\$\\{\\{ steps\\.([a-z]+)\\.outputs\\.${e.gate.out} \\}\\}`).exec(block)?.[1];
    assert.ok(id, `${e.workflow} ${e.gate.scope}: job output ${e.gate.out}`);
    for (const v of [true, false])
      assert.ok(block.includes(`- name: "${Q.SCOPE_DECISION(e.gate.out, v)}"\n        if: \${{ steps.${id}.outputs.${e.gate.out} == '${v}' }}`), `${e.workflow} ${e.gate.scope}: ${e.gate.out}=${v} step only on an explicit ${v}`);
    assert.ok(!/Queue scope decision[^\n]*\n {8}if: [^\n]*!=/.test(block), `${e.workflow} ${e.gate.scope}: no record from a negated condition`);
  }
});

// macrevb-1541-1 round 4: the production reader. queue-mac.mjs readQueueJobs is what evaluate.mjs readQueueCommit calls for the
// head and every member; here it reads through a fake gh.runJobs from runs as the runs API lists them (no jobs attached).
async function readerGroup({ scopeSteps, linuxConclusion = "skipped", mode = "train" }) {
  const TF = ".github/workflows/transport-fuzz.yml";
  const build = (sha, pr) => {
    const c = commit({ sha, pr, over: { "transport-fuzz.yml:queue-scope": () => ({ steps: scopeSteps }), "transport-fuzz.yml:linux": () => ({ status: "completed", conclusion: linuxConclusion }) } });
    const tf = c.queueRuns.find((r) => r.path === TF);
    assert.equal(tf.conclusion, "success", "a skipped Linux job leaves the run green");
    // As the runs API returns them: no job lists; the reader fetches them (desktop's is read separately by evaluate.mjs).
    const lists = new Map(c.queueRuns.map((r) => [r.id, r.jobs]));
    for (const r of c.queueRuns) if (r.path !== DESKTOP) delete r.jobs;
    return { c, lists };
  };
  const read = async ({ c, lists }) => {
    const fetched = [];
    await Q.readQueueJobs(c.queueRuns.filter((r) => r.path !== DESKTOP), { queueMac: mode, runJobs: async (r) => { fetched.push(r.path); return lists.get(r.id); } });
    return fetched;
  };
  const head = build(G, 7);
  const headFetched = await read(head);
  return { result: group(head.c, { mode }), fetched: headFetched };
}

test("macrevb-1541-1 round 4 (production reader): a completed green transport-fuzz run with linux skipped under run=true fails the candidate", async () => {
  const TF = ".github/workflows/transport-fuzz.yml";
  const watched = realScope(TF, "queue-scope", "scope", [["scripts/test-transport-fuzz.sh", "changed"]]);
  assert.deepEqual(watched.steps.map((x) => x.name), [Q.SCOPE_DECISION("run", true)]);
  {
    const { result, fetched } = await readerGroup({ scopeSteps: watched.steps });
    assert.ok(fetched.includes(TF), "train mode reads the green transport-fuzz run's jobs");
    assert.equal(fetched.length, R.QUEUE_WORKFLOWS.length - 1, "train mode reads every queue run but desktop's");
    assert.equal(result.state, R.FAILURE, result.why);
    assert.match(result.why, /linux skipped although queue-scope decided run=true/);
  }
  const unwatched = realScope(TF, "queue-scope", "scope", [["docs/other.txt", "changed"]]);
  assert.equal((await readerGroup({ scopeSteps: unwatched.steps })).result.state, R.FAILURE);
  // Both modes need the family scope jobs during the compatibility rollout.
  const legacy = await readerGroup({ scopeSteps: watched.steps, mode: "legacy" });
  assert.equal(legacy.fetched.length, R.QUEUE_WORKFLOWS.length - 1);
  assert.ok(legacy.fetched.includes(TF));
  assert.equal(legacy.result.state, R.FAILURE);
});

test("macrevb-1541-1 round 4: a missing scope output records nothing and keeps the candidate pending; an unreadable job list too", async () => {
  const TF = ".github/workflows/transport-fuzz.yml";
  const absent = realScope(TF, "queue-scope", "scope", [["scripts/test-transport-fuzz.sh", "changed"]], { dropOutputs: ["run"] });
  assert.deepEqual(absent.steps, [], "no output: neither record fires");
  const missing = (await readerGroup({ scopeSteps: absent.steps })).result;
  assert.equal(missing.state, R.PENDING, missing.why);
  assert.match(missing.why, /linux skipped and queue-scope recorded no run decision/);
  // A green run whose job list the reader could not load: pending in train mode, never green.
  const c = commit();
  const runs = c.queueRuns.filter((r) => r.path !== DESKTOP);
  for (const r of runs) delete r.jobs;
  await Q.readQueueJobs(runs, { queueMac: "train", runJobs: async () => { throw new Error("HTTP 502"); } });
  const r = group(c);
  assert.equal(r.state, R.PENDING);
  assert.match(r.why, /jobs not read/);
  const src = readFileSync(join(root, "scripts/merge-gates/evaluate.mjs"), "utf8");
  assert.match(src, /await readQueueJobs\(evidenceRuns,[\s\S]*?if \(nativeSmokeOnly\) return/, "the fast path reads queue jobs before returning");
});

// #2296 PR 1: both formats describe actual job records, bound to each queue commit.
function sharedCommit(sha = G, pr = 7, decisions = {}) {
  const c = commit({ sha, pr });
  const steps = [{ name: Q.SHARED_SCOPE_SHA(sha), conclusion: "success" }];
  for (const [path, outputs] of Object.entries(Q.SHARED_SCOPE_OUTPUTS)) {
    for (const out of outputs) {
      const value = decisions[`${path}:${out}`] ?? !["gui", "train"].includes(out);
      steps.push({ name: Q.SHARED_SCOPE_DECISION(path, out, value), conclusion: "success" });
    }
  }
  for (const run of c.queueRuns) {
    run.jobs = run.jobs.filter((j) => !["queue-scope", "queue-reuse"].includes(j.name));
    // Match the actual names returned by the jobs API for matrix and reusable calls.
    run.jobs = run.jobs.flatMap((j) => j.name === "webkit-shard" ? Q.WEBKIT_SHARDS.map((n) => job(`webkit-shard / ${n}`))
      : j.name === "transport (ubuntu-latest)" ? [job(`${j.name} / transport`), job(`${j.name} / sequences`, "skipped")]
      : j.name === "sequences (ubuntu-latest)" ? [job(`${j.name} / sequences`), job(`${j.name} / transport`, "skipped")] : [j]);
    if (run.jobs.length === 0) run.jobs.push(job("mac-tail / defer"));
    if (run.path === ".github/workflows/macos-distribution.yml") run.jobs.push(job("neutral-build", "success", HOSTED_MAC));
  }
  const ci = c.queueRuns.find((r) => r.path === CI);
  ci.jobs.push(job(Q.SHARED_SCOPE_JOB, "success", LINUX, "completed", { steps, run_id: ci.id, run_attempt: ci.run_attempt, head_sha: sha }));
  c.desktopJobs = c.queueRuns.find((r) => r.path === DESKTOP).jobs;
  c.queueCheckRuns = [];
  return c;
}
const sharedJob = (c) => c.queueRuns.find((r) => r.path === CI).jobs.find((j) => j.name === Q.SHARED_SCOPE_JOB);
const mutateFamily = (c, path, fn) => { const run = c.queueRuns.find((r) => r.path === path); fn(run); };
const TF = ".github/workflows/transport-fuzz.yml";

test("#3658 switching to train cannot waive a legacy group's skipped distribution build", () => {
  const c = sharedCommit();
  mutateFamily(c, ".github/workflows/macos-distribution.yml", (r) => {
    r.jobs.find((j) => j.name === "neutral-build").conclusion = "skipped";
  });
  for (const hostedExempt of [false, true]) {
    const verdict = group(c, { mode: "train", prResult: { ...okPr, hostedExempt } });
    assert.equal(verdict.state, R.FAILURE);
    assert.match(verdict.why, /neutral-build must succeed/);
  }
});

for (const status of ["queued", "in_progress"]) {
  test(`#3658 switching to train keeps a legacy group's ${status} distribution build pending`, () => {
    const c = bindJobs(reusableGroup());
    const [run] = c.queueRuns;
    const build = run.jobs.find((j) => j.name === "macos-distribution / neutral-build");
    Object.assign(run, { status: "in_progress", conclusion: null });
    Object.assign(build, { status, conclusion: null });
    const verdict = group(c, { mode: "train", mac: smokeVerdict(c) });
    assert.equal(verdict.state, R.PENDING, verdict.why);
    assert.match(verdict.why, /neutral-build/);

    run.jobs.push({ ...build, id: jid++ });
    assert.equal(smokeVerdict(c).state, R.FAILURE, "duplicate builds");
    run.jobs.pop();
    Object.assign(build, LINUX);
    assert.equal(smokeVerdict(c).state, R.FAILURE, "wrong runner");
    Object.assign(build, HOSTED_MAC, { status: "completed", conclusion: "failure" });
    Object.assign(run, { status: "completed", conclusion: "failure" });
    assert.equal(smokeVerdict(c).state, R.FAILURE, "failed build");
    build.conclusion = run.conclusion = "success";
    assert.equal(smokeVerdict(c).state, R.SUCCESS, "successful build");
  });
}

test("#2331 legacy shared distribution scope requires a real build or verified covering evidence", () => {
  const path = ".github/workflows/macos-distribution.yml";
  const c = sharedCommit();
  mutateFamily(c, path, (r) => { r.jobs = r.jobs.filter((j) => j.name !== "neutral-build"); });
  assert.equal(group(c, { mode: "legacy" }).state, R.FAILURE);
  assert.equal(group(c, { mode: "train" }).state, R.FAILURE);
  const train = sharedCommit(G, 7, { [`${DESKTOP}:train`]: true });
  mutateFamily(train, path, (r) => { r.jobs = r.jobs.filter((j) => j.name !== "neutral-build"); });
  assert.equal(group(train, { mode: "train" }).state, R.SUCCESS);
  mutateFamily(c, path, (r) => { r.jobs[0].steps = [{ name: R.MAC_COVERED_STEP, conclusion: "success" }]; });
  assert.equal(group(c, { mode: "legacy" }).state, R.FAILURE, "a defer marker alone cannot cover");
  assert.equal(group(c, { mode: "train" }).state, R.FAILURE, "train also requires proof of the cover");
  mutateFamily(c, path, (r) => {
    const jobs = [job("mac-tail / defer", "success", LINUX, "completed", { steps: [{ name: R.MAC_RAN_STEP, conclusion: "success" }] }), job("neutral-build", "success", HOSTED_MAC)];
    r.macCover = { run: qrun(path, jobs, { sha: M1, pr: 8 }), jobs, contains: true };
  });
  assert.equal(group(c, { mode: "legacy" }).state, R.SUCCESS, "verified later build covers the group");
  assert.equal(group(c, { mode: "train" }).state, R.SUCCESS, "the verified cover survives a mode switch");
  mutateFamily(c, path, (r) => { r.macCover.contains = false; });
  assert.equal(group(c, { mode: "train" }).state, R.FAILURE, "an unrelated group cannot cover");
  assert.equal(smokeVerdict(bindJobs(c)).state, R.FAILURE, "the fast path also checks containment");
});

// The job list GitHub recorded for merge group 7291445f (#2844, ci.yml run 51335768374): the first group in the shared layout,
// built in train mode and changing workflows. Every job was green, neutral-build skipped, and the gate failed it.
const TRAIN_GROUP = readFileSync(join(root, "scripts/tests/fixtures/queue-shared-train-group.json"), "utf8");
const WEB_SHARD = (n) => `u11-cockpit / webkit-shard / ${n}`;
function trainGroup({ mode = "train", exempt = false, damage = () => {} } = {}) {
  const { run, jobs, paths } = JSON.parse(TRAIN_GROUP);
  const named = (name) => jobs.find((j) => j.name === name) ?? assert.fail(`${name} is not in the recorded group`);
  // Recorded with four web shards (#2930): the later ones are copies of a recorded one, so the record fits today's layout.
  const shard = named(WEB_SHARD(4));
  // The recorded group changed ci.yml before #2973 added the recovery job and its decision.
  named(Q.SHARED_SCOPE_JOB).steps.push({ name: Q.SHARED_SCOPE_DECISION(CI, "quota_lock", true), conclusion: "success" });
  jobs.push({ ...named("desktop / native-smoke"), id: shard.id * 100 + 99, name: "recovery" });
  jobs.push(...Q.WEBKIT_SHARDS.filter((n) => !jobs.some((j) => j.name === WEB_SHARD(n)))
    .map((n) => ({ ...shard, id: shard.id * 100 + n, name: WEB_SHARD(n) })));
  damage({ jobs, named });
  const red = jobs.some((j) => !["success", "skipped"].includes(j.conclusion));
  const ci = { ...run, jobs, conclusion: red ? "failure" : run.conclusion };
  const now = Date.parse(run.updated_at) + 60_000, sha = run.head_sha;
  const queueCheckRuns = jobs.map((j) => ({ id: j.id, name: j.name, status: j.status, conclusion: j.conclusion, started_at: j.started_at, check_suite: { id: run.check_suite_id } }));
  // As evaluate.mjs does: this group changes the scope producer, so its result jobs are checked as well.
  const producer = Q.producerJobsState([ci], sha, { allowSmokeRetry: mode === "train" && exempt, candidatePaths: paths });
  const mac = mode === "train" && exempt ? R.queueNativeSmoke({ queueRuns: [ci], groupSha: sha, repo: REPO, now }) : null;
  return R.evaluateGroup({ steps: [{ pr: 2844, sha, prResult: { ...okPr, hostedExempt: exempt }, mergeProof: { ok: true } }],
    queueRuns: [ci], queueCheckRuns, groupSha: sha, repo: REPO, now, queueMac: mode, producer, mac });
}

test("#2312 a shared train-mode group that changes a workflow passes without neutral-build (recorded group 7291445f)", () => {
  for (const exempt of [false, true]) {
    const r = trainGroup({ exempt });
    assert.equal(r.state, R.SUCCESS, `exempt=${exempt}: ${r.why}`);
  }
});

test("#2312 the recorded train-mode group still fails when a due job is missing or any job ran red", () => {
  const SMOKE = "desktop / native-smoke", BUILD = "macos-distribution / neutral-build";
  const drop = (name) => ({ jobs, named }) => { jobs.splice(jobs.indexOf(named(name)), 1); };
  const end = (name, conclusion) => ({ named }) => { named(name).conclusion = conclusion; };
  for (const [label, damage, why] of [
    ["native smoke failed", end(SMOKE, "failure"), /desktop/],
    ["native smoke skipped", end(SMOKE, "skipped"), /native-smoke/],
    ["native smoke missing", drop(SMOKE), /native-smoke/],
    ["neutral-build ran and failed", end(BUILD, "failure"), /macos-distribution/],
    ["neutral-build was cancelled", end(BUILD, "cancelled"), /macos-distribution/],
    ["the cli job was skipped", end("cli", "skipped"), /cli must succeed/],
    ["the last web shard is missing", drop(WEB_SHARD(Q.WEBKIT_SHARDS.at(-1))), /webkit-shard \/ 8 must succeed/],
  ]) {
    const r = trainGroup({ damage });
    assert.notEqual(r.state, R.SUCCESS, label);
    assert.match(r.why, why, label);
  }
  const legacy = trainGroup({ mode: "legacy" });
  assert.equal(legacy.state, R.FAILURE);
  assert.match(legacy.why, /neutral-build must succeed/);
});

test("#2296 accepts complete local and shared scope evidence, including old and new commits in one group", () => {
  assert.deepEqual(Object.keys(Q.SHARED_SCOPE_OUTPUTS).sort(), [...R.QUEUE_WORKFLOWS].sort());
  for (const mode of ["legacy", "train"]) {
    assert.equal(group(commit(), { mode }).state, R.SUCCESS);
    const c = sharedCommit();
    assert.equal(group(c, { mode }).state, R.SUCCESS, group(c, { mode }).why);
    assert.equal(group(c, { mode, members: [commit({ sha: M1, pr: 6 })] }).state, R.SUCCESS);
    assert.equal(group(commit(), { mode, members: [sharedCommit(M1, 6)] }).state, R.SUCCESS);
  }
});

test("#3884 every result family must record run=true in the shared layout", () => {
  for (const path of Object.keys(resultNames)) {
    const c = sharedCommit(G, 7, { [`${path}:run`]: false });
    const verdict = Q.sharedQueueScope(c.queueRuns, G);
    assert.equal(verdict.state, R.FAILURE, path);
    assert.match(verdict.why, /run=false/, path);
  }
});

test("#2296 missing, malformed and mixed scope evidence never turns the candidate green", () => {
  const cases = [
    ["missing shared producer", (c) => mutateFamily(c, CI, (r) => { r.jobs = r.jobs.filter((j) => j.name !== Q.SHARED_SCOPE_JOB); })],
    ["missing family decision", (c) => { sharedJob(c).steps = sharedJob(c).steps.filter((s) => s.name !== Q.SHARED_SCOPE_DECISION(TF, "run", true)); }],
    ["missing SHA marker", (c) => { sharedJob(c).steps.shift(); }],
    ["wrong SHA marker", (c) => { sharedJob(c).steps[0].name = Q.SHARED_SCOPE_SHA(BASE); }],
    ["wrong scope run SHA", (c) => mutateFamily(c, CI, (r) => { r.head_sha = BASE; })],
    ["wrong consumer SHA", (c) => mutateFamily(c, TF, (r) => { r.head_sha = BASE; })],
    ["stale attempt", (c) => { sharedJob(c).run_attempt++; }],
    ["failed scope job", (c) => { sharedJob(c).conclusion = "failure"; }],
    ["neutral scope job", (c) => { sharedJob(c).conclusion = "neutral"; }],
    ["scope job on self-hosted runner", (c) => Object.assign(sharedJob(c), SELF_LINUX)],
    ["duplicate producer", (c) => mutateFamily(c, CI, (r) => r.jobs.push({ ...sharedJob(c) }))],
    ["duplicate decision", (c) => sharedJob(c).steps.push({ ...sharedJob(c).steps[1] })],
    ["conflicting decision", (c) => sharedJob(c).steps.push({ name: Q.SHARED_SCOPE_DECISION(TF, "run", false), conclusion: "success" })],
    ["malformed decision", (c) => sharedJob(c).steps.push({ name: "Shared queue scope: transport-fuzz.run=maybe", conclusion: "success" })],
    ["neutral always-required job", (c) => mutateFamily(c, REPO_CHECKS, (r) => { r.jobs.find((j) => j.name === "checks").conclusion = "neutral"; })],
    ["missing expected job", (c) => mutateFamily(c, CI, (r) => { r.jobs = r.jobs.filter((j) => j.name !== "cli"); })],
    ["required job unexpectedly skipped", (c) => mutateFamily(c, CI, (r) => { r.jobs.find((j) => j.name === "cli").conclusion = "skipped"; })],
    ["missing matrix shard", (c) => mutateFamily(c, ".github/workflows/u11-cockpit.yml", (r) => { r.jobs = r.jobs.filter((j) => j.name !== `webkit-shard / ${Q.WEBKIT_SHARDS.at(-1)}`); })],
    ["mixed old and new", (c) => mutateFamily(c, TF, (r) => r.jobs.push(job("queue-scope", "success", LINUX, "completed", { steps: decided({ run: true }) })))],
    ["missing job list", (c) => mutateFamily(c, TF, (r) => { delete r.jobs; })],
  ];
  for (const mode of ["legacy", "train"]) {
    for (const [label, damage] of cases) {
      const candidate = sharedCommit(); damage(candidate);
      assert.notEqual(group(candidate, { mode }).state, R.SUCCESS, `${mode}: ${label}`);
    }
    const noLists = commit();
    for (const run of noLists.queueRuns) delete run.jobs;
    assert.notEqual(group(noLists, { mode }).state, R.SUCCESS, `${mode}: no scope or job lists`);
    const absent = commit({ drop: ["queue-scope"] });
    assert.notEqual(group(absent, { mode }).state, R.SUCCESS, `${mode}: absent local scopes`);
    const malformed = commit({ over: { "transport-fuzz.yml:queue-scope": () => ({ steps: decided({ run: true }).concat(decided({ run: false })) }) } });
    assert.notEqual(group(malformed, { mode }).state, R.SUCCESS, `${mode}: malformed local scope`);
    const invalidValue = commit({ over: { "transport-fuzz.yml:queue-scope": () => ({ steps: decided({ run: true }).concat({ name: "Queue scope decision: run=maybe", conclusion: "success" }) }) } });
    assert.notEqual(group(invalidValue, { mode }).state, R.SUCCESS, `${mode}: invalid local decision value`);
  }
});


test("#2296 production job reader loads shared evidence and every family on the exact commit", async () => {
  for (const mode of ["legacy", "train"]) {
    const c = sharedCommit();
    const lists = new Map(c.queueRuns.map((r) => [r.id, r.jobs]));
    const runs = c.queueRuns.filter((r) => r.path !== DESKTOP);
    for (const r of runs) delete r.jobs;
    await Q.readQueueJobs(runs, { queueMac: mode, runJobs: async (r) => lists.get(r.id) });
    assert.equal(group(c, { mode }).state, R.SUCCESS, group(c, { mode }).why);
    delete c.queueRuns.find((r) => r.path === CI).jobs;
    await Q.readQueueJobs(runs, { queueMac: mode, runJobs: async () => { throw new Error("jobs unreadable"); } });
    assert.notEqual(group(c, { mode }).state, R.SUCCESS);
  }
});


// The shared producer can fan out through reusable workflow calls without creating
// separate workflow runs for each family. These are the real names from the root jobs API.
function reusableGroup(c = sharedCommit()) {
  const root = c.queueRuns.find((r) => r.path === CI);
  root.jobs.push(...Object.values(resultNames).map((name) => job(name)));
  const families = c.queueRuns.filter((r) => r !== root);
  for (const r of families) {
    const prefix = r.path.slice(".github/workflows/".length, -4);
    root.jobs.push(...r.jobs.map((j) => ({ ...j, name: `${prefix} / ${j.name}` })));
  }
  return { ...c, queueRuns: [root], desktopJobs: null, desktopRunId: null };
}

test("#2296 one merge-group CI run can supply all reusable family jobs without separate scope runners", () => {
  for (const mode of ["legacy", "train"]) {
    const c = reusableGroup();
    assert.equal(group(c, { mode }).state, R.SUCCESS, group(c, { mode }).why);
    assert.equal(group(c, { mode, members: [commit({ sha: M1, pr: 6 })] }).state, R.SUCCESS);
    const member = reusableGroup(sharedCommit(M1, 6));
    assert.equal(group(commit(), { mode, members: [member] }).state, R.SUCCESS);
    const root = c.queueRuns[0];
    root.jobs = root.jobs.filter((j) => !j.name.startsWith("transport-fuzz / "));
    assert.notEqual(group(c, { mode }).state, R.SUCCESS, "the family must be listed even in a shared workflow");
    const mixed = reusableGroup();
    mixed.queueRuns.push(commit().queueRuns.find((r) => r.path === TF));
    assert.equal(group(mixed, { mode }).state, R.FAILURE, "separate and reusable family runs cannot mix");
    const bad = reusableGroup();
    bad.queueRuns[0].jobs.find((j) => j.name === "transport-fuzz / linux").conclusion = "failure";
    assert.notEqual(group(bad, { mode }).state, R.SUCCESS);
    const stale = reusableGroup();
    const ci = stale.queueRuns[0];
    ci.run_attempt = 2;
    sharedJob(stale).run_attempt = 2;
    const required = ci.jobs.find((j) => j.name === "transport-fuzz / linux");
    stale.queueCheckRuns = [{ id: required.id, name: required.name, status: "completed", conclusion: "failure", check_suite: { id: ci.check_suite_id } }];
    assert.equal(group(stale, { mode }).state, R.FAILURE, "current-attempt check IDs from every family count");
  }
});

const U11_WEB = ".github/workflows/u11-cockpit.yml";

function localCompatibilityGroup(opts) {
  const c = commit(opts);
  mutateFamily(c, U11_WEB, (run) => {
    run.jobs = run.jobs.flatMap((j) => j.name === "webkit-shard" ? Q.WEBKIT_SHARDS.map((n) => job(`webkit-shard / ${n}`)) : [j]);
  });
  for (const [key, task] of [["transport-linux", "transport"], ["sequences-linux", "sequences"]]) {
    const entry = Q.TRAIN_REQUIRED.find((e) => e.key === key);
    mutateFamily(c, entry.workflow, (run) => {
      run.jobs.find((j) => j.name === entry.label).name += ` / ${task}`;
    });
  }
  return c;
}

// Simulate the Jobs API binding each record to its owning run and current attempt.
function bindJobs(c) {
  for (const run of c.queueRuns) {
    for (const j of run.jobs) Object.assign(j, { run_id: run.id, run_attempt: run.run_attempt, head_sha: run.head_sha });
  }
  return c;
}

const smokeVerdict = (c, queueStatuses = []) => R.queueNativeSmoke({ queueRuns: c.queueRuns, queueStatuses, groupSha: G, now: T0 });
const producerVerdict = (c, candidatePaths = []) => Q.producerJobsState(R.latestRuns(c.queueRuns, R.queueRunScope(REPO), { keepCancelled: true }), G, { candidatePaths });
const scopeLayouts = [localCompatibilityGroup, sharedCommit, reusableGroup];

test("#2265 a candidate with neither a native-smoke job nor a smoke_mac decision stays pending", () => {
  const trigger = {
    drop: ["native-smoke"],
    over: { "desktop.yml:queue-scope": (j) => ({ steps: j.steps.filter((s) => !s.name.includes("smoke_mac=")) }) },
  };
  for (const mode of ["train", "legacy"]) {
    for (const hostedExempt of [false, true]) {
      // As evaluate.mjs does: an exempt train group gets its Mac leg from the native smoke fast path.
      const verdict = (opts) => {
        const c = bindJobs(localCompatibilityGroup(opts));
        return group(c, { mode, prResult: { ...okPr, hostedExempt }, ...(mode === "train" && hostedExempt && { mac: smokeVerdict(c) }) });
      };
      const label = `${mode}, exempt=${hostedExempt}`;
      assert.equal(verdict().state, R.SUCCESS, `${label}: the complete candidate passes`);
      const absent = verdict(trigger);
      assert.equal(absent.state, R.PENDING, `${label}: ${absent.why}`);
      assert.match(absent.why, /native-smoke not listed/, label);
    }
  }
});

function familyJob(c, path, name) {
  const run = c.queueRuns.find((r) => r.path === path);
  if (run) return run.jobs.find((j) => j.name === name);
  const prefix = path.split("/").pop().slice(0, -4);
  return c.queueRuns[0].jobs.find((j) => j.name === `${prefix} / ${name}`);
}

test("#2312 the native smoke fast path and independent producer check accept local and shared layouts", () => {
  for (const make of scopeLayouts) {
    const c = bindJobs(make());
    for (const verdict of [smokeVerdict(c), producerVerdict(c)]) assert.equal(verdict.state, R.SUCCESS, verdict.why);
    assert.equal(smokeVerdict(c, [{ context: "mac-compile", state: "failure" }]).state, R.FAILURE);
    const smoke = familyJob(c, DESKTOP, "native-smoke");
    smoke.conclusion = "skipped";
    assert.equal(smokeVerdict(c).state, R.FAILURE, "required smoke skipped");
    if (make === localCompatibilityGroup) {
      const scope = familyJob(c, DESKTOP, "queue-scope");
      scope.steps = scope.steps.filter((s) => s.name !== Q.SCOPE_DECISION("smoke_mac", true)).concat(decided({ smoke_mac: false }));
    } else {
      const step = sharedJob(c).steps.find((s) => s.name === Q.SHARED_SCOPE_DECISION(DESKTOP, "smoke_mac", true));
      step.name = Q.SHARED_SCOPE_DECISION(DESKTOP, "smoke_mac", false);
    }
    assert.equal(smokeVerdict(c).state, R.SUCCESS, "explicitly out of scope");
    const actualName = smoke.name;
    smoke.name += " / unrelated";
    assert.notEqual(smokeVerdict(c).state, R.SUCCESS, "a lookalike job cannot stand in for the skipped smoke");
    smoke.name = actualName;
    smoke.conclusion = "cancelled";
    assert.equal(smokeVerdict(c).state, R.FAILURE);
  }
});

test("#2312 only exact-attempt jobs and complete in-scope shards count in either layout", () => {
  for (const make of scopeLayouts) {
    const c = bindJobs(make());
    const shard = familyJob(c, U11_WEB, `webkit-shard / ${Q.WEBKIT_SHARDS.at(-1)}`);
    const run = c.queueRuns.find((r) => r.id === shard.run_id);
    const first = structuredClone(run);
    run.run_attempt = 2;
    c.queueRuns.unshift(first);
    for (const judge of [smokeVerdict, producerVerdict]) assert.notEqual(judge(c).state, R.SUCCESS, "prior attempt's jobs");
    bindJobs(c);
    for (const judge of [smokeVerdict, producerVerdict]) assert.equal(judge(c).state, R.SUCCESS, judge(c).why);
    run.jobs = run.jobs.filter((j) => j !== shard);
    for (const judge of [smokeVerdict, producerVerdict]) assert.equal(judge(c).state, R.FAILURE, "missing shard on current attempt");
    run.jobs.push(shard);
    shard.head_sha = BASE;
    for (const judge of [smokeVerdict, producerVerdict]) assert.notEqual(judge(c).state, R.SUCCESS, "job from a different SHA");
    shard.head_sha = G;
    run.conclusion = "cancelled";
    for (const judge of [smokeVerdict, producerVerdict]) assert.notEqual(judge(c).state, R.SUCCESS, "cancelled current attempt");
  }
});

test("#2312 the train fast path rejects a failed u14-macos scope on the current group", () => {
  const c = bindJobs(localCompatibilityGroup());
  const verdict = () => R.queueNativeSmoke({ ...c, groupSha: c.sha, now: T0 });
  assert.equal(verdict().state, R.SUCCESS, "the group has complete scope evidence and a green desktop smoke");

  mutateFamily(c, ".github/workflows/u14-macos.yml", (run) => {
    run.jobs.find((j) => j.name === "queue-scope").conclusion = "failure";
    run.conclusion = "failure";
  });
  const failed = verdict();
  assert.equal(failed.state, R.FAILURE);
  assert.match(failed.why, /u14-macos: queue-scope/);
});

test("#2312 missing, conflicting, mixed and unreadable scope evidence blocks admission", () => {
  for (const make of scopeLayouts) {
    const c = bindJobs(make());
    const producer = make === localCompatibilityGroup ? familyJob(c, DESKTOP, "queue-scope") : sharedJob(c);
    const steps = producer.steps;
    const run = c.queueRuns.find((r) => r.id === producer.run_id);
    const jobs = run.jobs;
    const blocked = (reason) => {
      for (const judge of [smokeVerdict, producerVerdict]) assert.notEqual(judge(c).state, R.SUCCESS, reason);
    };
    producer.steps = null;
    blocked("unreadable decision steps");
    producer.steps = [...steps, { name: make === localCompatibilityGroup ? Q.SCOPE_DECISION("smoke_mac", false)
      : Q.SHARED_SCOPE_DECISION(DESKTOP, "smoke_mac", false), conclusion: "success" }];
    blocked("conflicting smoke scope");
    producer.steps = steps;
    delete run.jobs;
    blocked("unreadable producer jobs");
    run.jobs = jobs.filter((j) => j !== producer);
    blocked("missing producer");
    run.jobs = jobs;
    if (make !== localCompatibilityGroup) {
      const mixed = make === reusableGroup ? bindJobs(localCompatibilityGroup()).queueRuns.find((r) => r.path === DESKTOP) : null;
      if (mixed) c.queueRuns.push(mixed);
      else mutateFamily(c, DESKTOP, (r) => r.jobs.push(qscope()));
      bindJobs(c);
      blocked("mixed scope layouts");
    }
  }
});

test("#2844 a changed producer cannot scope the native smoke out of a native change", () => {
  for (const make of scopeLayouts) {
    const c = bindJobs(make());
    familyJob(c, DESKTOP, "native-smoke").conclusion = "skipped";
    if (make === localCompatibilityGroup) {
      const scope = familyJob(c, DESKTOP, "queue-scope");
      scope.steps = scope.steps.filter((s) => s.name !== Q.SCOPE_DECISION("smoke_mac", true)).concat(decided({ smoke_mac: false }));
    } else sharedJob(c).steps.find((s) => s.name === Q.SHARED_SCOPE_DECISION(DESKTOP, "smoke_mac", true)).name = Q.SHARED_SCOPE_DECISION(DESKTOP, "smoke_mac", false);
    const wrong = producerVerdict(c, [".github/workflows/ci.yml", "desktop/native/A.swift"]);
    assert.equal(wrong.state, R.FAILURE, "the trusted path policy asks for the smoke");
    assert.match(wrong.why, /native-smoke must succeed/);
    for (const paths of [["scripts/ci-ok/final.mjs"], ["scripts/ci-ok/final.mjs", "desktop/native/README.md"]])
      assert.equal(producerVerdict(c, paths).state, R.SUCCESS, "no native change: the smoke may stay out");
    assert.equal(producerVerdict(c, null).state, R.PENDING, "an unread candidate diff never admits");
  }
});

test("#3884 a recorded false cannot exempt Linux even when the producer is unchanged", () => {
  for (const make of scopeLayouts) {
    const c = bindJobs(make());
    const linux = familyJob(c, TF, "linux");
    linux.conclusion = "skipped";
    const decision = make === localCompatibilityGroup
      ? familyJob(c, TF, "queue-scope").steps.find((s) => s.name === Q.SCOPE_DECISION("run", true))
      : sharedJob(c).steps.find((s) => s.name === Q.SHARED_SCOPE_DECISION(TF, "run", true));
    decision.name = make === localCompatibilityGroup ? Q.SCOPE_DECISION("run", false) : Q.SHARED_SCOPE_DECISION(TF, "run", false);
    for (const judge of [smokeVerdict, producerVerdict]) {
      assert.equal(judge(c).state, R.FAILURE, make.name);
      assert.match(judge(c).why, /transport-fuzz.*run=false/);
    }
    linux.conclusion = "success";
    assert.equal(smokeVerdict(c).state, R.FAILURE, "a green job cannot override run=false");
    decision.name = make === localCompatibilityGroup ? Q.SCOPE_DECISION("run", true) : Q.SHARED_SCOPE_DECISION(TF, "run", true);
    linux.conclusion = "skipped";
    for (const judge of [smokeVerdict, producerVerdict]) assert.equal(judge(c).state, R.FAILURE, "skipped required job");
  }
});
