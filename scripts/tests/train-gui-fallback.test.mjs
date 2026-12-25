// SPDX-License-Identifier: MIT
// #2507: hosted fallback of the main train's GUI legs: selection, proof classification, the open obligation and recovery.
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { waitForIdle, WAIT_MS } from "../ci-pool/inventory.mjs";
import { decide, main as selectPool } from "../ci-pool/select.mjs";
import { candidateShas, covers, HOLD_MS, LABEL, MAX_JUDGED, runOwnerEvidence } from "../train/owner-evidence.mjs";
import { admissionRefused, retryTrainAcquisition } from "../merge-gates/hosted-retry.mjs";
import { classifyOutcome, dailyRates } from "../train/outcomes.mjs";
import { runRed } from "../train/red.mjs";
import { SHARED_MAC_LEGS, sharedMacJobs } from "../train/shared-mac.mjs";
import { NOTHING_TO_ADD, reservationPlan } from "../train/requeue.mjs";
import { buildCheck, deferredEvidence, describe, gitTools, hostedLegs, owedEvidence, POLICY, inputHint, publish, runnerOk, statusFor, trainVerdict, verify } from "../train/train.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), G = "0".repeat(40);
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// --- selection ---------------------------------------------------------------------------------------------------------
const GUI = "modelplan-mac-gui";
const stock = (online, idle, at = NOW) => ({ at, pools: { [GUI]: { online, idle } } });
// states: [ms after the start, inventory]; the last one reached is what a read returns.
async function waited(states) {
  let clock = NOW, reads = 0;
  const result = await waitForIdle(GUI, { now: () => clock, pause: async (ms) => { clock += ms; },
    read: async () => { reads++; const value = states.findLast(([at]) => clock - NOW >= at)[1]; return value.pools ? { ...value, at: clock } : value; } });
  return { result, ms: clock - NOW, reads };
}
const pick = (inventory, jobs = [], over = {}) => decide({ label: GUI, inventory, jobs, now: inventory?.at ?? NOW, ownRunId: "9", ...over });

test("#2507: an unavailable GUI pool goes hosted at once, without a wait", async () => {
  for (const value of [stock(0, 0), { at: NOW, error: "runner group 3: HTTP 401" }]) {
    const r = await waited([[0, value]]);
    assert.deepEqual([r.ms, r.reads, pick(r.result).pool], [0, 1, "hosted"]);
  }
  assert.equal(pick(null).pool, "hosted", "no inventory: the switch is off or the read failed");
  assert.equal(pick(stock(1, 1), [], { now: NOW + 91_000 }).pool, "hosted", "older than 90 seconds");
});

test("#2507: a healthy idle pool is used at once; an occupied one goes hosted after exactly five minutes", async () => {
  const idle = await waited([[0, stock(2, 1)]]);
  assert.deepEqual([idle.ms, pick(idle.result).pool], [0, "owner"]);
  assert.equal(WAIT_MS, 5 * 60_000);
  const busy = await waited([[0, stock(1, 0)]]);
  assert.deepEqual([busy.ms, pick(busy.result).pool], [WAIT_MS, "hosted"]);
  assert.equal(busy.result.at, NOW + WAIT_MS, "the decision rests on the last read, not the first");
});

test("#2507: the wait ends early when a Mac frees up or the pool goes away", async () => {
  const freed = await waited([[0, stock(1, 0)], [100_000, stock(1, 1)]]);
  assert.equal(pick(freed.result).pool, "owner");
  assert.ok(freed.ms >= 100_000 && freed.ms <= 130_000);
  for (const lost of [stock(0, 0), { at: NOW, error: "runner inventory request failed" }]) {
    const r = await waited([[0, stock(1, 0)], [100_000, lost]]);
    assert.equal(pick(r.result).pool, "hosted");
    assert.ok(r.ms <= 130_000);
  }
  assert.equal(pick(freed.result, [{ status: "queued", labels: [GUI], run_id: 5, created_at: new Date(freed.result.at).toISOString() }]).pool, "hosted", "another queued job has the Mac");
});

test("#2507: full hosted capacity never sends a train to the owner pool", () => {
  const full = [21, 22].map((run_id) => ({ run_id, status: "in_progress", name: "native-hosted-gui (macos-15)", labels: ["macos-15"], created_at: new Date(NOW).toISOString() }));
  for (const value of [stock(1, 0), stock(0, 0)]) assert.equal(pick(value, full).pool, "hosted");
});

test("#2507: a required owner GUI leg never queues on Macs that the inventory shows to be gone", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "owner-gone-")), out = join(dir, "out");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ workflow_runs: [], total_count: 0 }) }));
  const nightly = async (inventory, over = {}) => {
    fs.writeFileSync(out, "");
    await selectPool({ LABEL: GUI, OWNER_VALUE: "owner-mac", OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted", GUI_CLASSES: "full", EVENT_NAME: "schedule", INVENTORY_SWITCH: "on", GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, RUNNER_INVENTORY: inventory && JSON.stringify(inventory), ...over });
    const text = fs.readFileSync(out, "utf8"), value = (key) => new RegExp(`^${key}=(.*)$`, "m").exec(text)?.[1];
    return [value("pool"), value("owner_gui"), value("owner_gone")];
  };
  assert.deepEqual(await nightly(stock(0, 0, Date.now())), ["hosted", "true", "true"], "every owner GUI Mac is offline");
  assert.deepEqual(await nightly({ at: Date.now(), error: "runner group 3: HTTP 401" }), ["hosted", "true", "true"], "the read failed: not known to be online");
  assert.deepEqual(await nightly(stock(1, 0, Date.now())), ["hosted", "true", "false"], "online but busy: the leg waits for its turn");
  assert.deepEqual(await nightly(stock(1, 1, Date.now())), ["owner-mac", "true", "false"]);
  for (const nothing of [null, undefined]) assert.deepEqual(await nightly(nothing), ["hosted", "true", "true"], "switch on, but the read gave nothing");
  for (const INVENTORY_SWITCH of ["", "off", undefined]) assert.deepEqual(await nightly(null, { INVENTORY_SWITCH }), ["hosted", "true", "false"], "switch off: the owner leg is queued as today");
  assert.deepEqual(await nightly(null, { EVENT_NAME: "merge_group", RUNNER_INVENTORY: "" }), ["hosted", "true", "false"], "the merge queue never reads one: as before");
  assert.deepEqual(await nightly(stock(0, 0, Date.now()), { GUI_CLASSES: "none" }), ["hosted", "false", "false"], "nothing required");
  const { jobs } = parseWorkflowYaml(read(".github/workflows/desktop.yml")).doc;
  assert.equal(jobs["gui-pool"].steps.at(-1).env.INVENTORY_SWITCH, "${{ vars.MAC_POOL_INVENTORY }}");
  assert.equal(jobs["gui-pool"].outputs.owner_gone, "${{ steps.pick.outputs.owner_gone }}");
  assert.match(jobs["native-owner-gui"].if, /&& needs\.gui-pool\.outputs\.owner_gone != 'true' &&/);
  assert.match(jobs["gui-owner-unavailable"].if, /&& \(needs\.gui-pool\.outputs\.owner_gone == 'true' \|\| /);
  assert.match(jobs["gui-deferral-alert"].if, /needs\.gui-owner-unavailable\.result == 'failure'/, "the nightly alert names the outage");
});

// --- proof -------------------------------------------------------------------------------------------------------------
const OWNER = { labels: ["self-hosted", "modelplan-mac-gui"], runner_name: "owner", runner_group_name: "macs" };
const NONGUI = { labels: ["self-hosted", "modelplan-mac-nongui"], runner_name: "owner", runner_group_name: "macs" };
const HOSTED = { labels: ["macos-15"], runner_name: "GitHub Actions 1", runner_group_name: "GitHub Actions" };
let id = 100;
const trainRun = (sha, over = {}) => ({ id: id++, path: ".github/workflows/train.yml", head_sha: sha, head_branch: "main", event: "push", status: "completed", conclusion: "success", run_attempt: 1, html_url: "https://x", updated_at: new Date(NOW - 60_000).toISOString(), ...over });
const PROOF = { name: POLICY.legs[0].hostedFallback.proof, status: "completed", conclusion: "success" };
// mode: owner | hosted. over: leg key -> job fields; proven: the hosted GUI leg ran and passed every mapped class (#3053).
function jobsOf(r, mode, over = {}) {
  const base = { run_id: r.id, head_sha: r.head_sha, run_attempt: r.run_attempt, status: "completed", conclusion: "success" };
  const out = [{ ...base, id: id++, name: "plan", labels: ["ubuntu-latest"], runner_name: "x" }];
  for (const leg of POLICY.legs) {
    const swap = leg.hostedFallback && mode === "hosted";
    out.push({ ...base, id: id++, name: swap ? leg.hostedFallback.job : leg.job, ...(swap && over.proven && leg.hostedFallback.proof ? { steps: [PROOF] } : {}), ...(swap ? HOSTED : leg.runner === "owner-gui" ? OWNER : leg.runner === "any" ? HOSTED : NONGUI), ...over[leg.key] });
  }
  out.push({ ...base, id: id++, name: mode === "hosted" ? "train-perf" : "train-perf-hosted", conclusion: "skipped", labels: [], runner_name: "" });
  for (const l of hostedLegs()) out.push({ ...base, id: id++, name: l.caller + " / " + l.name.source.replace(/^\^|\$/g, "").replace(/\\(.)/g, "$1"), ...HOSTED });
  return out;
}
process.env.INVENTORY_SWITCH = "on"; // what judgeTrain reads; the switch-off cases say so
const judge = (r, jobs, carried = []) => trainVerdict({ run: r, jobs, sha: r.head_sha, carried, switchOn: true });

test("#2507: a hosted fallback is a deferred result with named deferrals, never a full pass", () => {
  const r = trainRun(A);
  const full = judge(r, jobsOf(r, "owner"));
  assert.deepEqual([full.state, full.deferred], ["pass", []], "owner hardware: unchanged");
  const v = judge(r, jobsOf(r, "hosted"));
  assert.deepEqual([v.state, v.deferred, v.failed], ["deferred", ["native", "perf"], []]);
  assert.equal(statusFor(v.state, "x").state, "neutral");
  assert.equal(describe({ state: v.state, train: v }), "hosted GUI fallback passed; owner evidence deferred: native, perf; green unchanged");
  const mixed = jobsOf(r, "owner").map((j) => (j.name === POLICY.legs[0].job ? { ...j, name: POLICY.legs[0].hostedFallback.job, ...HOSTED } : j));
  assert.deepEqual([judge(r, mixed).state, judge(r, mixed).deferred], ["deferred", ["native"]], "one deferred leg is enough");
});

test("#2507: a failure on a hosted Mac stays a failure; the wrong runner or a missing leg is no evidence", () => {
  const r = trainRun(A);
  const failed = (over, map = (j) => j) => { const v = judge(r, jobsOf(r, "hosted", over).filter(Boolean).map(map)); return [v.state, v.failed.map((f) => [f.key, f.cls])]; };
  assert.deepEqual(failed({ native: { conclusion: "failure" } }), ["fail", [["native", "product"]]]);
  assert.deepEqual(failed({ native: { conclusion: "timed_out" } }), ["fail", [["native", "infrastructure"]]]);
  assert.deepEqual(failed({ native: OWNER }), ["fail", [["native", "infrastructure"]]]);
  assert.deepEqual(failed({ perf: { conclusion: "skipped" } }), ["fail", [["perf", "missing"]]]);
  assert.deepEqual(failed({ transport: { conclusion: "failure" } }), ["fail", [["transport", "product"]]], "any other failed leg");
  assert.deepEqual(judge(r, [...jobsOf(r, "hosted"), ...jobsOf(r, "owner").filter((j) => j.name === POLICY.legs[0].job)]).failed.map((f) => f.key), ["native"], "both jobs ran: ambiguous");
  assert.ok(!runnerOk({ ...HOSTED, runner_name: "" }, "hosted-gui") && !runnerOk({ ...HOSTED, labels: ["macos-latest"] }, "hosted-gui") && !runnerOk(OWNER, "hosted-gui"));
  const job = { ...HOSTED, conclusion: "cancelled" };
  const jobs = jobsOf(r, "hosted", { native: job }), run = { ...r, created_at: "2026-12-21T10:00:00Z", conclusion: "failure" };
  assert.notEqual(classifyOutcome({ run, verdict: judge(r, jobs), jobs, notes: new Map() }).outcome, "runner admission failure", "a hosted Mac is the admitted runner of a fallback leg");
  const passed = { ...r, created_at: "2026-12-21T10:00:00Z" };
  const records = ["owner", "hosted"].map((mode) => classifyOutcome({ run: passed, verdict: judge(r, jobsOf(r, mode)), jobs: jobsOf(r, mode), notes: new Map() }));
  assert.deepEqual(records.map((x) => [x.outcome, x.deferred]), [["success", false], ["success", true]]);
  assert.equal(dailyRates(records)[0].deferredSuccesses, 1, "the daily report keeps deferred successes apart");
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
    assert.equal(verdict([{ name: "Test", conclusion: "cancelled" }]).state, "deferred", "the Mac went away before any step failed");
  }
});

test("#2732: the newest owner result of a leg decides whether a hosted pass may defer it", () => {
  const failure = { conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] };
  const lost = { conclusion: "failure", steps: [{ name: "Test", conclusion: "cancelled" }] };
  const run = trainRun(A);
  // owner: the fields of the owner job in attempts 1, 2, ...; the last attempt runs the leg hosted.
  const verdict = (key, owner, hosted = {}) => {
    const last = { ...run, run_attempt: owner.length + 1 };
    const carried = owner.flatMap((over, i) => jobsOf({ ...run, run_attempt: i + 1 }, "owner", { [key]: over }));
    const v = judge(last, jobsOf(last, "hosted", { [key]: hosted }), carried);
    return [v.state, v.failed.map((f) => [f.key, f.cls]), v.legs.find((l) => l.key === key).attempt];
  };
  for (const key of ["native", "perf"]) {
    assert.deepEqual(verdict(key, [failure, {}]), ["deferred", [], 3], "the owner Mac passed after the failure");
    assert.deepEqual(verdict(key, [failure, {}, lost]), ["deferred", [], 4], "a lost runner is no result: the pass stands");
    const red = (attempt) => ["fail", [[key, "product"]], attempt];
    assert.deepEqual(verdict(key, [failure, {}, failure]), red(3), "a real failure in the newest owner attempt");
    assert.deepEqual(verdict(key, [{}, failure]), red(2), "an older pass hides nothing");
    assert.deepEqual(verdict(key, [failure, failure]), red(2), "the newest failure is named");
    assert.deepEqual(verdict(key, [failure, lost]), red(1), "a lost runner does not clear the failure");
    assert.deepEqual(verdict(key, [failure, HOSTED]), red(1), "a pass off owner hardware does not clear it");
    assert.deepEqual(verdict(key, [failure, { head_sha: B }]), red(1), "a pass of another commit does not clear it");
    assert.deepEqual(verdict(key, [failure, {}], failure), key === "perf" ? ["deferred", [], 3] : red(3), "a failed hosted run still fails; the hosted measurement is a report");
  }
});

test("#2507: a partial rerun keeps the leg that already passed, on either pool", () => {
  const r2 = trainRun(A, { run_attempt: 2 });
  for (const [mode, state] of [["owner", "pass"], ["hosted", "deferred"]]) {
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

test("#2507: the publisher posts a separate train-deferred result, neutral train-ok, and leaves green alone", async () => {
  const r = trainRun(A);
  const gh = github({ trains: [r], jobs: { [r.id]: jobsOf(r, "hosted") } });
  const out = await publish({ gh, app: null, git: line(A, G), now: NOW });
  assert.equal(out.next, null);
  assert.deepEqual(gh.writes.map(([path, c]) => [path, c.name, c.conclusion]), [["/check-runs", "train-deferred", "success"], ["/check-runs", "train-ok", "neutral"]]);
  for (const [, check] of gh.writes) for (const text of ["D41KeychainJourneyTests", "DockAccessibilityFrameTests", "holds no record that they ran", "performance budgets", "SomeGuiTests"]) assert.ok(check.output.summary.includes(text), text);
  assert.equal(deferredEvidence({ sha: A, train: judge(r, jobsOf(r, "owner")) }, line(A)), "");
});

test("#2507: a deferred result permits no build or release until a full owner train passes at that commit", async () => {
  const r = trainRun(A);
  const check = async (mode) => {
    // green already names the commit, so only the verdict at this exact commit can refuse.
    const gh = github({ trains: [r], jobs: { [r.id]: jobsOf(r, mode) }, green: A }), get = gh.get;
    gh.get = async (path) => (path === "/actions/runs/77" ? { path: ".github/workflows/walkthrough.yml", head_sha: A, status: "completed", conclusion: "success" } : get(path));
    const result = await verify({ gh, git: line(A, G), sha: A });
    const build = await buildCheck({ gh, git: line(A, G), sha: A, walkthroughRun: "77" });
    return [result.ok, result.train.state, build.ok, build.problems.some((p) => p.includes("deferred"))];
  };
  assert.deepEqual((await check("owner")).slice(0, 2), [true, "pass"]);
  assert.deepEqual(await check("hosted"), [false, "deferred", false, true]);
});

// --- #3053: a hosted GUI leg that really ran ----------------------------------------------------------------------------
test("#3053: a full hosted pass moves green; a missing or failed class, an exit without a run and an unreadable result do not", async () => {
  const step = (over) => ({ native: { steps: [{ ...PROOF, ...over }] } });
  const cases = [
    ["every mapped class ran and passed", { proven: true }, "pass"],
    // A missing or failed class fails the share check, the step and the job (workflow-policy.test.mjs replays the step).
    ["one missing or failed class", { native: { conclusion: "failure", steps: [{ name: "App integration tests, GUI leg", conclusion: "failure" }, { ...PROOF, conclusion: "skipped" }] } }, "fail"],
    ["an exit without a run", step({ conclusion: "failure" }), "deferred"],
    ["an exit without a run in a failed job", { native: { conclusion: "failure", steps: [{ ...PROOF, conclusion: "failure" }] } }, "fail"],
    ["a partial selection", step({ conclusion: "skipped" }), "deferred"],
    ["a workflow without the proof step", { native: { steps: [{ name: "Test", conclusion: "success" }] } }, "deferred"],
    ["no step record", { native: { steps: undefined } }, "deferred"],
    ["an unreadable step record", { native: { steps: [null] } }, "deferred"],
    ["an unfinished step", step({ conclusion: null }), "deferred"],
    ["two proof steps", { native: { steps: [PROOF, PROOF] } }, "deferred"],
  ];
  for (const [name, over, state] of cases) {
    const r = trainRun(A), gh = github({ trains: [r], jobs: { [r.id]: jobsOf(r, "hosted", over) } });
    const out = await publish({ gh, app: null, git: line(A, G), now: NOW });
    assert.equal(out.records[0].state, state, name);
    // Without the App token nothing is written; the reason shows that this commit, and only a passing one, was next.
    assert.equal(!!out.held, state === "pass", name + ": green");
    const conclusions = Object.fromEntries(gh.writes.map(([, c]) => [c.name, c.conclusion]));
    assert.deepEqual(conclusions, state === "pass" ? { "train-ok": "success" } : state === "fail" ? { "train-ok": "failure" } : { "train-deferred": "success", "train-ok": "neutral" }, name);
  }
});

test("#3053: the pass names what was not run, and only that", async () => {
  const r = trainRun(A), v = judge(r, jobsOf(r, "hosted", { proven: true }));
  assert.deepEqual([v.state, v.deferred, v.unproven, v.failed], ["pass", ["native", "perf"], [], []]);
  assert.ok(describe({ state: v.state, train: v }).endsWith("; owed before a public release: native, perf"));
  assert.ok(describe({ state: v.state, train: v }).length <= 139);
  const text = deferredEvidence({ sha: A, train: v }, line(A));
  for (const name of ["NOT RUN", "D41KeychainJourneyTests", "DockAccessibilityFrameTests", "performance budgets"]) assert.ok(text.includes(name), name);
  for (const name of ["SomeGuiTests", "every other"]) assert.ok(!text.includes(name), name);
});

test("#3053: the hosted measurement never passes or fails a train, and a failure on the known GPU still does", () => {
  const r = trainRun(A);
  for (const over of [{ conclusion: "failure" }, { conclusion: "timed_out" }, { conclusion: "cancelled", runner_name: "" }, OWNER]) {
    const v = judge(r, jobsOf(r, "hosted", { proven: true, perf: over }));
    assert.deepEqual([v.state, v.failed, v.deferred], ["pass", [], ["native", "perf"]], JSON.stringify(over));
    assert.equal(judge(r, jobsOf(r, "hosted", { perf: over })).state, "deferred", "it adds no proof to the GUI leg either");
  }
  assert.equal(judge(r, jobsOf(r, "hosted", { proven: true, perf: { conclusion: "skipped" } })).state, "fail", "no measurement job at all");
  assert.equal(judge(r, jobsOf(r, "owner", { perf: { conclusion: "failure" } })).state, "fail");
  assert.equal(parseWorkflowYaml(read(".github/workflows/train.yml")).doc.jobs["perf-hosted"]["continue-on-error"], true);
  const jobs = jobsOf(r, "hosted", { proven: true, perf: { conclusion: "failure" } });
  const outcome = classifyOutcome({ run: { ...r, created_at: "2026-12-21T10:00:00Z" }, verdict: judge(r, jobs), jobs, notes: new Map() });
  assert.deepEqual([outcome.outcome, outcome.deferred, outcome.failures], ["success", true, []]);
});

test("#3053: owed owner evidence stops a public release, not a private owner build", async () => {
  const r = trainRun(A);
  const check = async (over, allowOwed) => {
    const result = await verify({ gh: github({ trains: [r], jobs: { [r.id]: jobsOf(r, over.mode ?? "hosted", over) }, green: A }), git: line(A, G), sha: A, allowOwed });
    return [result.ok, result.owed.length];
  };
  assert.deepEqual(await check({ proven: true }), [false, 3]);
  assert.deepEqual(await check({ proven: true }, true), [true, 3], "it names the two owner classes and the budgets");
  assert.deepEqual(await check({}, true), [false, 4], "a hosted leg without proof permits nothing");
  assert.deepEqual(await check({ mode: "owner" }), [true, 0]);
  const flag = (file) => read(".github/workflows/" + file).split("\n").filter((l) => /train\.mjs verify/.test(l)).map((l) => l.includes("--allow-owed"));
  assert.deepEqual([flag("release.yml"), flag("desktop.yml")], [[false], [true]], "macos-release.yml: workflow-policy.test.mjs");
});

test("#3053: owner evidence is owed per release candidate, never per train", async () => {
  const r = trainRun(A, ago(3 * HOLD_MS)), entry = [r, "hosted", { proven: true }];
  assert.deepEqual((await sweep([entry], { inventory: stock(1, 1) })).writes, [], "no incident and no recovery train");
  const issues = [issueBy("<!-- train-owner-deferred since=1 -->")];
  assert.deepEqual((await sweep([entry, [trainRun(B, ago(4 * HOLD_MS)), "hosted"]], { issues })).writes, ["/issues/7/comments", "/issues/7"], "it covers an older deferred train");
  const candidate = { event: "workflow_dispatch", head_branch: "main", conclusion: "success", created_at: new Date(NOW - 3600_000).toISOString(), display_title: "train-ok candidate " + A };
  const out = await sweep([entry], { candidates: [candidate] });
  assert.deepEqual(out.writes, ["/labels", "/issues"]);
  assert.match(out.bodies[1].body, /release candidate without owner evidence/);
  const verdict = judge(r, jobsOf(r, "hosted", { proven: true }));
  assert.equal(reservationPlan({ runs: [r], sha: A, verdict }).run, r.id, "the candidate can be reserved again for that evidence");
});

test("#3053: the owed list matches the partition: owner classes named with their reasons, headless classes absent", () => {
  const pkg = JSON.parse(read("desktop/native/tools/ci/native-test-partition.json"));
  const { ownerGui, ownerGuiReasons, headless } = pkg.packages["app-integration"];
  assert.deepEqual(POLICY.legs[0].hostedFallback.deferred, ownerGui.map((name) => name + " (" + ownerGuiReasons[name] + ")"));
  const { steps } = parseWorkflowYaml(read(".github/workflows/trusted-mac.yml")).doc.jobs.native;
  assert.equal(steps.filter((s) => s.name === PROOF.name).length, 1, "the proof step the policy names exists");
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

// --- one confirmed miss -----------------------------------------------------------------------------------------------
const NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts";
const U11 = "hosted-u11-native / native / u11-native (macos-15)", OWNER_U11 = "train-fallback (u11-native) / u11-native (macos-latest)";
const missed = (j) => ({ ...j, conclusion: "cancelled", runner_name: "", runner_group_name: "", steps: [] });
// Attempt 1: u11-native and one more hosted job never got a Mac; the owner pool ran u11-native. Attempt 2 retried the other job.
function twoAttempts(owner = {}) {
  const first = trainRun(A, { conclusion: "failure" }), other = "hosted-desktop / app-smoke";
  const one = jobsOf(first, "owner").map((j) => ([U11, other].includes(j.name) ? missed(j) : j));
  one.push({ ...one.find((j) => j.name === U11), ...NONGUI, id: id++, name: OWNER_U11, conclusion: "success", steps: [], ...owner });
  const second = { ...first, run_attempt: 2 };
  return { first, one, second, two: [{ ...one.find((j) => j.name === other), ...HOSTED, id: id++, conclusion: "success", run_attempt: 2 }], other };
}

test("#2507: a retry of another leg keeps the owner result of the missed one, pass or fail", () => {
  const state = (owner) => { const t = twoAttempts(owner); const v = judge(t.second, t.two, t.one); return [v.state, v.failed.map((f) => [f.key, f.cls])]; };
  assert.deepEqual(state(), ["pass", []]);
  assert.deepEqual(state({ conclusion: "failure" }), ["fail", [["u11-native:native", "product"]]]);
  assert.deepEqual(state({ conclusion: "skipped" }), ["fail", [["u11-native:native", "missing"]]]);
  assert.deepEqual(state(HOSTED), ["fail", [["u11-native:native", "infrastructure"]]], "only an owner Mac can replace it");
  assert.deepEqual(state({ head_sha: B }), ["fail", [["u11-native:native", "missing"]]]);
});

test("#2507: the retry reruns only misses that no owner Mac has covered", async () => {
  const retried = async (owner) => {
    const { first, one, other } = twoAttempts(owner), posts = [];
    const gh = { runJobs: async () => one, all: async () => [first], post: async (path) => { posts.push(path); },
      get: async (path) => (path === "/git/ref/heads/main" ? { object: { sha: A } } : [{ message: NOT_ACQUIRED }]) };
    await retryTrainAcquisition({ gh });
    return posts.map((path) => (path.endsWith("/rerun-failed-jobs") ? "all" : one.find((j) => path === `/actions/jobs/${j.id}/rerun`)?.name)).concat(other).slice(0, 1);
  };
  assert.deepEqual(await retried(), ["hosted-desktop / app-smoke"], "u11-native has its owner result");
  assert.deepEqual(await retried({ conclusion: "skipped" }), ["all"], "no owner run: both misses are retried");
});

test("#2507: a shared Mac waits for its last hosted attempt without holding back other legs", async () => {
  const { fallbackPlan } = await import("../train/fallback.mjs");
  for (const [attempt, want] of [[1, ["u11-native"]], [2, ["u11-native"]]]) {
    const r = trainRun(A, { run_attempt: attempt });
    const jobs = [U11, "hosted-mac-checks-v2"].map((name) => missed({ ...HOSTED, id: id++, name, head_sha: A, run_attempt: attempt, status: "completed" }));
    assert.deepEqual(fallbackPlan({ run: r, jobs, history: [], notes: new Set(jobs.map((j) => j.id)) }), want);
  }
  const r = trainRun(A, { run_attempt: 3 });
  const job = missed({ ...HOSTED, id: id++, name: "hosted-mac-checks-v2", head_sha: A, run_attempt: 3, status: "completed" });
  assert.ok(fallbackPlan({ run: r, jobs: [job], history: [], notes: new Set([job.id]) }).includes("dock-contracts") && fallbackPlan({ run: r, jobs: [job], history: [], notes: new Set([job.id]) }).includes("geometry"));
});

const NEUTRAL = "hosted-macos-distribution / neutral-build";
// A miss recovered inside its attempt. capacity: what readCapacity confirms.
function sameAttempt({ owner = {} } = {}) {
  const r = trainRun(A, { conclusion: "failure" });
  const jobs = jobsOf(r, "owner").map((j) => (j.name === U11 ? missed(j) : j));
  const first = (name) => jobs.find((j) => j.name === name);
  jobs.push({ ...first(U11), ...NONGUI, id: id++, name: OWNER_U11, conclusion: "success", ...owner });
  return { r, jobs };
}

test("#2507: with other trains waiting, a miss is recovered inside the first attempt and green moves", async () => {
  const { r, jobs } = sameAttempt(), waiting = trainRun(B, { status: "pending", conclusion: null });
  const gh = github({ trains: [waiting, r], jobs: { [r.id]: jobs, [waiting.id]: [] } }), get = gh.get;
  gh.runJobs = async () => jobs;
  gh.get = async (path) => (/annotations$/.test(path) ? [{ message: NOT_ACQUIRED }] : get(path));
  gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [r] : jobs, complete: true });
  const { retryTrainAcquisition: retry } = await import("../merge-gates/hosted-retry.mjs");
  assert.equal((await retry({ gh })).pending, false, "the miss has a replacement: the train retry has nothing to start");
  assert.deepEqual(gh.writes, []);
  const out = await publish({ gh, app: null, git: line(B, A, G), now: NOW });
  const mine = out.records.find((e) => e.sha === A);
  assert.deepEqual([mine.state, mine.train.failed, mine.train.attempt], ["pass", [], 1]);
  assert.deepEqual(gh.writes.filter(([, c]) => c.head_sha === A).map(([, c]) => [c.name, c.conclusion]), [["train-ok", "success"]]);
});

test("#2568: two acquisition misses with a newer train waiting: the shared job is retried by the batch rule", async () => {
  // The jobs GitHub would leave unstarted: the shared evidence job and every other train job that would build neutral-build.
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const names = ["hosted-mac-evidence-v3", ...Object.entries(jobs).filter(([, j]) => j.uses === "./.github/workflows/macos-distribution.yml").map(([key]) => key + " / neutral-build")];
  const r = trainRun(A, { conclusion: "failure" }), waiting = trainRun(A, { status: "pending", conclusion: null });
  const misses = names.map((name) => missed({ ...HOSTED, id: id++, name, head_sha: A, run_id: r.id, run_attempt: 1, status: "completed" }));
  const posts = [];
  const gh = { all: async () => [r, waiting], runJobs: async () => misses, post: async (path) => { posts.push(path); },
    get: async (path) => (path === "/git/ref/heads/main" ? { object: { sha: A } } : [{ message: NOT_ACQUIRED }]) };
  assert.equal((await retryTrainAcquisition({ gh })).pending, true);
  assert.deepEqual(posts, [`/actions/runs/${r.id}/rerun-failed-jobs`]);
});

test("#2568: hosted-mac-evidence-v3 misses twice with a newer train waiting and is still retried by the batch rule", async () => {
  // Attempt 1 also leaves unstarted every other train job that would build neutral-build; attempt 2 reruns the failed jobs.
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const others = Object.entries(jobs).filter(([, j]) => j.uses === "./.github/workflows/macos-distribution.yml").map(([key]) => key + " / neutral-build");
  const r = trainRun(A, { conclusion: "failure", run_attempt: 2 }), waiting = trainRun(A, { status: "pending", conclusion: null });
  const miss = (name, run_attempt) => missed({ ...HOSTED, id: id++, name, head_sha: A, run_id: r.id, run_attempt, status: "completed" });
  const attempts = { 1: ["hosted-mac-evidence-v3", ...others].map((name) => miss(name, 1)), 2: [miss("hosted-mac-evidence-v3", 2)] };
  const posts = [];
  const gh = { all: async () => [r, waiting], runJobs: async (run) => attempts[run.run_attempt], post: async (path) => { posts.push(path); },
    get: async (path) => (path === "/git/ref/heads/main" ? { object: { sha: A } } : [{ message: NOT_ACQUIRED }]) };
  assert.equal((await retryTrainAcquisition({ gh })).pending, true);
  assert.deepEqual(posts, [`/actions/runs/${r.id}/rerun-failed-jobs`]);
});

// Attempt 1: u11-native missed and its replacement ran; app-smoke missed too. Attempt 2 reran app-smoke.
function laterAttempt({ smoke }) {
  const { r, jobs } = sameAttempt(), other = "hosted-desktop / app-smoke";
  const one = jobs.map((j) => (j.name === other ? missed(j) : j));
  const run = { ...r, run_attempt: 2 };
  return { run, one, two: [{ ...one.find((j) => j.name === other), id: id++, run_attempt: 2, ...smoke }] };
}

test("#2507: a leg that its replacement completed never runs again in a later attempt", async () => {
  for (const smoke of [{ ...HOSTED, conclusion: "failure", steps: [{ name: "Smoke", conclusion: "failure" }] }, {}]) {
    const { run, one, two } = laterAttempt({ smoke }), posts = [];
    const gh = { all: async () => [run], runJobs: async (r) => (r.run_attempt === 1 ? one : two), post: async (path) => { posts.push(path); },
      get: async (path) => (path === "/git/ref/heads/main" ? { object: { sha: A } } : [{ message: NOT_ACQUIRED }]) };
    await retryTrainAcquisition({ gh });
    assert.deepEqual(posts, [], "attempt 2 holds no replacement record, attempt 1 does");
  }
});

test("#2507: a replacement record counts in every later attempt, also when the hosted leg was started again", () => {
  const smoke = { ...HOSTED, conclusion: "success" };
  const verdict = (names) => { const t = laterAttempt({ smoke });
    t.two.push(...names.map((name) => ({ ...t.one.find((j) => j.name === name), id: id++, run_attempt: 2 })));
    const v = trainVerdict({ run: t.run, jobs: t.two, carried: t.one, sha: A, switchOn: true, capacity: { notes: new Set(t.two.filter((j) => !j.runner_name).map((j) => j.id)), tasks: new Set() } });
    return [v.state, v.failed.map((f) => [f.key, f.cls])]; };
  assert.deepEqual(verdict([]), ["pass", []]);
  assert.deepEqual(verdict([U11]), ["pass", []], "u11-native missed again: the owner result of attempt 1 stands");
});

// One leg over several attempts; every other leg passed in attempt 1. steps: per attempt "pass", "fail", "miss", "owner" (a miss
// that its owner fallback ran and passed), "owner-fail" or "absent". Judged through judgeTrain, like the publisher and the red path.
async function legHistory(name, steps, switchOn) {
  const { judgeTrain } = await import("../train/train.mjs");
  const first = trainRun(A, { conclusion: "failure" }), base = jobsOf(first, "owner"), leg = base.find((j) => j.name === name);
  const attempts = steps.map((step, i) => {
    const own = { ...leg, ...HOSTED, id: id++, run_attempt: i + 1 }, rest = i ? [] : base.filter((j) => j !== leg);
    if (step === "absent") return rest;
    if (step === "pass") return [...rest, own];
    if (step === "fail") return [...rest, { ...own, conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] }];
    return [...rest, missed(own), ...(step.startsWith("owner") ? [{ ...own, ...NONGUI, id: id++, name: OWNER_U11, steps: [], conclusion: step === "owner" ? "success" : "failure" }] : [])];
  });
  const run = { ...first, run_attempt: steps.length }, now = attempts.at(-1);
  const gh = { get: async () => [{ message: NOT_ACQUIRED }], pages: async (path) => ({ items: path.includes("/workflows/") ? [run] : attempts.flat(), complete: true }) };
  const v = await judgeTrain(gh, { run, jobs: now, sha: A, policy: POLICY, carried: attempts.slice(0, -1).flat(), ...(switchOn === undefined ? {} : { switchOn }) });
  return [v.state, v.failed.map((f) => f.cls)];
}

test("#2507: a real failure between a pass and later misses never turns green, with the switch off or on", async () => {
  for (const name of [U11, NEUTRAL]) for (const switchOn of [false, true]) for (const steps of [["pass", "fail", "miss"], ["pass", "fail", "miss", "miss"]]) {
    assert.deepEqual(await legHistory(name, steps, switchOn), ["unverified", ["not-acquired"]], name + " " + steps + " " + switchOn);
  }
  for (const steps of [["owner", "fail", "miss"], ["owner", "fail", "miss", "absent"], ["owner", "pass", "fail", "miss"], ["owner", "owner-fail"], ["owner", "owner-fail", "miss"]]) for (const switchOn of [false, true]) {
    assert.notEqual((await legHistory(U11, steps, switchOn))[0], "pass", steps + " " + switchOn);
  }
  assert.deepEqual(await legHistory(U11, ["owner", "miss"], true), ["pass", []], "nothing ran after the owner fallback");
});

test("#2507: with the switch off an owner fallback of an earlier attempt counts as little as on main", async () => {
  // The expected values are the verdicts of main's train.mjs at cc8dcfb926 for these records.
  for (const [steps, want] of [[["owner", "miss"], ["unverified", ["not-acquired"]]], [["owner", "absent"], ["fail", ["missing"]]]]) {
    assert.deepEqual(await legHistory(U11, steps, false), want, steps + "");
    assert.deepEqual(await legHistory(U11, steps, true), ["pass", []], steps + " with the switch on");
    process.env.INVENTORY_SWITCH = "";
    try { assert.deepEqual(await legHistory(U11, steps), want, "the switch comes from the workflow"); } finally { process.env.INVENTORY_SWITCH = "on"; }
  }
  // Same attempt: main accepts the owner fallback only after two misses.
  assert.deepEqual([await legHistory(U11, ["owner"], false), await legHistory(U11, ["miss", "owner"], false)], [["unverified", ["not-acquired"]], ["pass", []]]);
});

test("#2507: a train passes only when the replacement of its missed leg passed", () => {
  const state = ({ owner, extra = [] } = {}) => {
    const { r, jobs } = sameAttempt({ owner }), items = [...jobs, ...extra];
    return trainVerdict({ run: r, jobs: items, sha: A, capacity: { notes: new Set(items.filter((j) => !j.runner_name).map((j) => j.id)), tasks: new Set(["u11-native"]) } }).state;
  };
  assert.equal(state(), "pass");
  assert.equal(state({ owner: { conclusion: "failure" } }), "fail", "the replacement failed");
  assert.equal(state({ extra: [{ id: id++, name: "hosted-ci / cli", head_sha: A, run_attempt: 1, status: "completed", conclusion: "failure", runner_name: "x", labels: ["ubuntu-latest"] }] }), "fail", "any other failed job");
});

test("#2507: the red rerun starts one failed leg, never a miss that its replacement covered", async () => {
  const rerun = async (withMiss) => {
    const { r, jobs } = sameAttempt(), failing = jobs.find((j) => j.name === POLICY.legs[0].job);
    const items = (withMiss ? jobs : jobs.filter((j) => j.name !== OWNER_U11).map((j) => (j.name === U11 ? { ...j, ...HOSTED, conclusion: "success" } : j)))
      .map((j) => (j === failing ? { ...j, conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] } : j));
    const gh = github({ trains: [r], jobs: { [r.id]: items } }), all = gh.all;
    gh.all = async (path, ...rest) => (path.startsWith("/issues?") ? [] : all(path, ...rest));
    const get = gh.get; gh.get = async (path) => (/annotations$/.test(path) ? [{ message: NOT_ACQUIRED }] : get(path));
    gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [r] : items, complete: true });
    await runRed({ gh, tools: line(A, G), incidentOn: true, revertOn: false });
    return [gh.writes.map(([path]) => path), failing.id, r.id];
  };
  const [covered, job] = await rerun(true);
  assert.deepEqual(covered, [`/actions/jobs/${job}/rerun`]);
  const [plain, , run] = await rerun(false);
  assert.deepEqual(plain, [`/actions/runs/${run}/rerun-failed-jobs`], "without a covered miss: as before");
});

test("#2555: a red without a rerunnable leg gets one rerun of the failed job, or one incident, never silence", async () => {
  const CHECKS = "hosted-mac-checks-v2";
  // u11-native missed and its replacement passed. Every named check of the shared Mac passed, then the job failed in cleanup.
  const world = (over = {}) => {
    const { r, jobs } = sameAttempt(), members = Object.values(SHARED_MAC_LEGS).filter((l) => l.job === CHECKS);
    const shared = { ...HOSTED, id: id++, run_id: r.id, name: CHECKS, head_sha: A, run_attempt: 1, status: "completed", conclusion: "failure",
      steps: [...members.map(({ step }) => ({ name: step, status: "completed", conclusion: "success" })), { name: "Complete job", status: "completed", conclusion: "failure" }], ...over };
    const items = [...jobs.filter((j) => !members.some((l) => l.original === j.name)), shared];
    return { r, items, shared };
  };
  const pass = async ({ r, items }, issues = []) => {
    const gh = github({ trains: [r], jobs: { [r.id]: items }, issues }), { all, get } = gh;
    gh.all = async (path, ...rest) => (path.startsWith("/issues?") ? issues : all(path, ...rest));
    gh.get = async (path) => (/annotations$/.test(path) ? [{ message: NOT_ACQUIRED }] : /\/pulls$/.test(path) ? [] : get(path));
    gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [r] : items, complete: true });
    await runRed({ gh, tools: line(A, G), incidentOn: true, revertOn: false, readRange: () => [{ sha: A, files: ["a"] }] });
    return gh.writes;
  };
  const cleanup = world();
  assert.deepEqual((await pass(cleanup)).map(([path]) => path), [`/actions/jobs/${cleanup.shared.id}/rerun`], "the shared job runs again, the covered legs do not");

  // The failed job cannot be named: its record says nothing of a runner. The first pass opens the incident, the next one keeps it.
  const unknown = world();
  const hidden = { ...unknown, items: unknown.items.map((j) => (j === unknown.shared ? { ...j, conclusion: "action_required" } : j)) };
  const writes = await pass(hidden);
  assert.deepEqual(writes.map(([path]) => path), ["/labels", "/issues"]);
  assert.match(writes[1][1].title, /^Main train red at a{12}: hosted-mac-checks-v2/);
  const again = await pass(hidden, [{ number: 5, body: writes[1][1].body, user: { id: 41898282 } }]);
  assert.deepEqual(again, [], "one incident: a later pass neither repeats nor closes it");
});

test("#2555: the evidence group missed and its retry passed while the checks group failed in cleanup: one incident", async () => {
  const CHECKS = "hosted-mac-checks-v2", EVIDENCE = "hosted-mac-evidence-v3", members = (job) => Object.values(SHARED_MAC_LEGS).filter((l) => l.job === job);
  const r = trainRun(A, { conclusion: "failure", run_attempt: 2 });
  const group = (name, over) => ({ ...HOSTED, id: id++, run_id: r.id, name, head_sha: A, run_attempt: 1, status: "completed", conclusion: "success", steps: members(name).map(({ step }) => ({ name: step, status: "completed", conclusion: "success" })), ...over });
  const checks = group(CHECKS); checks.conclusion = "failure"; checks.steps.push({ name: "Complete job", status: "completed", conclusion: "failure" });
  const rest = jobsOf({ ...r, run_attempt: 1 }, "owner").filter((j) => ![CHECKS, EVIDENCE].flatMap(members).some((l) => l.original === j.name));
  const attempts = { 1: [...rest, checks, missed(group(EVIDENCE))], 2: [group(EVIDENCE, { run_attempt: 2 })] };
  const gh = github({ trains: [r], jobs: {} }), { all, get } = gh; let issues = [];
  gh.all = async (path, ...args) => { const n = /\/attempts\/(\d)\/jobs/.exec(path)?.[1]; return n ? attempts[n] : path.startsWith("/issues?") ? issues : all(path, ...args); };
  gh.get = async (path) => (/annotations$/.test(path) ? [{ message: NOT_ACQUIRED }] : /\/pulls$/.test(path) ? [] : get(path));
  gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [r] : Object.values(attempts).flat(), complete: true });
  const pass = async () => { gh.writes.length = 0; await runRed({ gh, tools: line(A, G), incidentOn: true, revertOn: false, readRange: () => [{ sha: A, files: ["a"] }] }); return gh.writes.map(([path]) => path); };
  const first = await pass(), body = gh.writes.find(([path]) => path === "/issues")?.[1].body;
  assert.ok(first.includes("/issues") || first.some((path) => /rerun/.test(path)), "never silent: " + JSON.stringify(first));
  assert.equal(first.filter((path) => path === "/issues" || /rerun/.test(path)).length, 1, "exactly one of the two");
  if (body) { issues = [{ number: 5, body, user: { id: 41898282 } }]; assert.deepEqual(await pass(), [], "and not again on the next pass"); }
});

test("#2507: with the switch off a train recovers from hosted misses exactly as before", async () => {
  const { fallbackPlan } = await import("../train/fallback.mjs");
  const plan = (names, over, attempt = 1) => {
    const r = trainRun(A, { run_attempt: attempt });
    const jobs = names.map((name) => missed({ ...HOSTED, id: id++, name, head_sha: A, run_attempt: attempt, status: "completed" }));
    const history = names.map((name) => missed({ ...HOSTED, id: id++, name, head_sha: A, run_attempt: 1, status: "completed" }));
    return fallbackPlan({ run: r, jobs, history: over.first ? [] : history, notes: new Set([...jobs, ...history].map((j) => j.id)), twoMisses: over.off });
  };
  assert.deepEqual([plan([U11], { off: true, first: true }), plan([U11], { off: true }, 2)], [[], ["u11-native"]], "two misses");
  assert.deepEqual([plan([U11, "hosted-mac-checks-v2"], { off: true }, 2), plan([U11, "hosted-mac-checks-v2"], { off: false }, 2)], [[], ["u11-native"]], "a missed shared Mac holds every fallback back until its last attempt");

  // The red rerun and the train retry do not look for a replacement either.
  const { r, jobs } = sameAttempt(), failing = jobs.find((j) => j.name === POLICY.legs[0].job);
  const items = jobs.map((j) => (j === failing ? { ...j, conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] } : j));
  const gh = github({ trains: [r], jobs: { [r.id]: items } }), { all, get } = gh;
  gh.all = async (path, ...rest) => (path.startsWith("/issues?") ? [] : all(path, ...rest));
  gh.get = async (path) => (/annotations$/.test(path) ? [{ message: NOT_ACQUIRED }] : get(path));
  gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [r] : items, complete: true });
  await runRed({ gh, tools: line(A, G), incidentOn: true, revertOn: false, switchOn: false });
  assert.deepEqual(gh.writes.map(([path]) => path), [`/actions/runs/${r.id}/rerun-failed-jobs`]);
  const retried = async (switchOn) => {
    const { first, one } = twoAttempts(), posts = [];
    const covered = one.filter((j) => j.name !== "hosted-desktop / app-smoke");
    await retryTrainAcquisition({ switchOn, gh: { runJobs: async () => covered, all: async () => [first], post: async (path) => { posts.push(path); },
      get: async (path) => (path === "/git/ref/heads/main" ? { object: { sha: A } } : [{ message: NOT_ACQUIRED }]) } });
    return posts.length;
  };
  assert.deepEqual([await retried(false), await retried(true)], [1, 0]);
  const ok = parseWorkflowYaml(read(".github/workflows/train-ok.yml")).doc.jobs;
  for (const script of ["requeue.mjs", "red.mjs", "train.mjs publish"]) {
    const step = Object.values(ok).flatMap((j) => j.steps ?? []).find((s) => s.run === "node scripts/train/" + script);
    assert.equal(step.env.INVENTORY_SWITCH, "${{ vars.MAC_POOL_INVENTORY }}", script);
  }
});

test("#2507: the owner pool is read after the miss, on the selector's condition, only with the switch on", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc, pick = jobs["select-fallback"];
  assert.equal(jobs["fallback-inventory"].uses, "./.github/workflows/runner-inventory.yml");
  assert.equal(jobs["fallback-inventory"].if.replace("vars.MAC_POOL_INVENTORY == 'on' && ", ""), pick.if);
  assert.notEqual(jobs["fallback-inventory"].if, pick.if);
  assert.deepEqual(pick.needs.filter((n) => n !== "fallback-inventory"), jobs["fallback-inventory"].needs);
  assert.equal(pick.steps.at(-1).env.RUNNER_INVENTORY, "${{ needs.fallback-inventory.outputs.inventory }}");
  assert.equal(pick.steps.at(-1).env.INVENTORY_SWITCH, "${{ vars.MAC_POOL_INVENTORY }}");
});

// --- obligation and recovery -------------------------------------------------------------------------------------------
const ago = (ms) => ({ updated_at: new Date(NOW - ms).toISOString() });
const issueBy = (body = "", user = 41898282) => ({ number: 7, body, user: { id: user } });
async function sweep(list, { inventory = null, ...rest } = {}) {
  const jobs = Object.fromEntries(list.map(([r, mode, over]) => [r.id, jobsOf(r, mode, over)]));
  const gh = github({ trains: list.map(([r]) => r), jobs, ...rest });
  const out = await runOwnerEvidence({ gh, git: line(...new Set(list.map(([r]) => r.head_sha)), G), inventory, repo: "o/r", now: () => NOW });
  return { ...out, writes: gh.writes.map(([path]) => path), bodies: gh.writes.map(([, body]) => body) };
}

test("#2507: one incident after two hours, none before, updated in place across commits", async () => {
  assert.deepEqual((await sweep([[trainRun(A, ago(HOLD_MS - 1000)), "hosted"]])).writes, []);
  const opened = await sweep([[trainRun(B, ago(1000)), "hosted"], [trainRun(A, ago(HOLD_MS)), "hosted"]]);
  assert.deepEqual(opened.writes, ["/labels", "/issues"]);
  assert.match(opened.bodies[1].title, /^TRAIN-OWNER-DEFERRED/);
  assert.match(opened.bodies[1].body, /Route: Mac maintenance/);
  assert.match(opened.bodies[1].body, /The `train-deferred` check on each commit/);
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
  assert.match(read(".github/workflows/train-ok.yml"), /^run-name: \$\{\{ inputs\.candidate_sha && format\('train-ok candidate \{0\}', inputs\.candidate_sha\) \|\| inputs\.train_run_id && format\('train-ok train \{0\} attempt \{1\}', inputs\.train_run_id, inputs\.train_attempt\) \|\| 'train-ok' \}\}$/m);
});

test("#2507: only a full train with passing GUI legs on owner hardware resolves the incident", async () => {
  const old = [trainRun(A, ago(HOLD_MS)), "hosted"], issues = [issueBy("<!-- train-owner-deferred since=1 -->")];
  const closed = await sweep([[trainRun(B), "owner"], old], { issues });
  assert.deepEqual(closed.writes, ["/issues/7/comments", "/issues/7"]);
  assert.equal(closed.bodies[1].state, "closed");
  assert.deepEqual((await sweep([old], { issues, green: A })).writes, ["/issues/7/comments", "/issues/7"], "green reached it");
  assert.deepEqual((await sweep([[trainRun(B), "owner", { native: { conclusion: "failure" } }], old], { issues })).writes, ["/issues/7"], "a failed owner leg covers nothing");
  const r = trainRun(B), full = judge(r, jobsOf(r, "owner"));
  assert.equal(covers({ train: full }), true);
  assert.equal(covers({ train: { ...full, legs: [] } }), false, "a train without the owner legs verifies nothing");
  // The bound ends the walk before green: nothing is proved, so the issue stays.
  const many = Array.from({ length: MAX_JUDGED + 1 }, (_, i) => [trainRun(String(i).padStart(40, "e"), { conclusion: "cancelled" }), "owner", { transport: { conclusion: "failure" }, native: { conclusion: "cancelled" } }]);
  assert.deepEqual((await sweep(many, { issues })).writes, []);
});

test("#2507: recovery repeats the deferred train at main's head, only with an idle GUI Mac and an idle train", async () => {
  const D = "/actions/workflows/train.yml/dispatches", inventory = stock(1, 1), incident = ["/labels", "/issues"];
  const r = trainRun(A, { event: "workflow_dispatch", ...ago(HOLD_MS) });
  const ok = await sweep([[r, "hosted"]], { inventory });
  assert.deepEqual([ok.writes, ok.bodies.at(-1)], [[...incident, D], { ref: "main" }]);
  for (const bad of [null, stock(0, 0), stock(1, 0), stock(1, 1, NOW - 91_000), { at: NOW, error: "HTTP 401" }]) assert.deepEqual((await sweep([[r, "hosted"]], { inventory: bad })).writes, incident, JSON.stringify(bad));
  assert.deepEqual((await sweep([[r, "owner"]], { inventory })).writes, [], "nothing outstanding");
  assert.deepEqual((await sweep([[r, "hosted"]], { inventory, head: B })).writes, incident, "main moved");
  const active = trainRun(B, { status: "queued", conclusion: null });
  assert.deepEqual((await sweep([[active, "hosted"], [r, "hosted"]], { inventory })).writes, incident, "a train is waiting");
  assert.deepEqual((await sweep([[r, "hosted"]], { inventory, onList: (n) => (n === 2 ? [active, r] : undefined) })).writes, incident, "a train appeared before the write");
  assert.deepEqual((await sweep([[trainRun(A, { event: "workflow_dispatch", ...ago(HOLD_MS - 1000) }), "hosted"]], { inventory })).writes, [], "under two hours");
});

test("#2732: the publisher and the sweep judge the same train alike, with the switch on or off", async () => {
  const { evaluateSha } = await import("../train/train.mjs");
  const stepEnv = (workflow, run) => Object.values(parseWorkflowYaml(read(".github/workflows/" + workflow)).doc.jobs).flatMap((j) => j.steps ?? []).find((s) => s.run === run).env;
  const publisher = stepEnv("train-ok.yml", "node scripts/train/train.mjs publish"), sweeper = stepEnv("mac-compile-sweep.yml", "node scripts/train/owner-evidence.mjs");
  // Attempt 1: GUI legs hosted, u11-native recovered by its owner fallback, app-smoke missed. Attempt 2 reran app-smoke.
  const run = trainRun(A, { event: "workflow_dispatch", run_attempt: 2, ...ago(HOLD_MS) }), other = "hosted-desktop / app-smoke";
  const one = jobsOf({ ...run, run_attempt: 1 }, "hosted").map((j) => ([U11, other].includes(j.name) ? missed(j) : j));
  one.push({ ...one.find((j) => j.name === U11), ...NONGUI, id: id++, name: OWNER_U11, conclusion: "success" });
  const attempts = { 1: one, 2: [{ ...one.find((j) => j.name === other), ...HOSTED, id: id++, conclusion: "success", run_attempt: 2 }] };
  const world = () => {
    const gh = github({ trains: [run], jobs: {} }), { all, get } = gh;
    gh.all = async (path, ...rest) => attempts[/\/attempts\/(\d)\/jobs/.exec(path)?.[1]] ?? all(path, ...rest);
    gh.get = async (path) => (/annotations$/.test(path) ? [{ message: NOT_ACQUIRED }] : get(path));
    gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [run] : Object.values(attempts).flat(), complete: true });
    return gh;
  };
  // Runs fn with the switch that the workflow step hands its script when the repository variable has this value.
  const as = async (env, variable, fn) => {
    const before = process.env.INVENTORY_SWITCH;
    delete process.env.INVENTORY_SWITCH;
    if (env.INVENTORY_SWITCH !== undefined) process.env.INVENTORY_SWITCH = env.INVENTORY_SWITCH.replace("${{ vars.MAC_POOL_INVENTORY }}", variable);
    try { return await fn(world()); } finally { process.env.INVENTORY_SWITCH = before; }
  };
  const state = async (gh) => { const { train } = await evaluateSha({ gh, git: line(A, G), sha: A, run }); return [train.state, train.failed]; };
  for (const [variable, want] of [["on", "deferred"], ["", "fail"], ["off", "fail"]]) {
    const published = await as(publisher, variable, state);
    assert.equal(published[0], want, "publisher, variable " + JSON.stringify(variable));
    assert.deepEqual(await as(sweeper, variable, state), published, "sweep, variable " + JSON.stringify(variable));
    const swept = await as(sweeper, variable, (gh) => runOwnerEvidence({ gh, git: line(A, G), inventory: stock(1, 1), repo: "o/r", now: () => NOW }));
    assert.equal(swept.dispatched, want === "deferred", "recovery starts for the deferred train only");
  }
});

test("#2751: every release verification judges a train by the publisher's rules", async () => {
  const steps = fs.readdirSync(new URL("../../.github/workflows/", import.meta.url)).filter((f) => /\.ya?ml$/.test(f)).flatMap((f) => {
    const text = read(".github/workflows/" + f);
    return !text.includes("train.mjs") ? [] : Object.values(parseWorkflowYaml(text).doc.jobs).flatMap((j) => j.steps ?? []).filter((s) => /scripts\/train\/train\.mjs /.test(s.run ?? "")).map((s) => [f, s]);
  });
  assert.deepEqual(steps.map(([f]) => f).sort(), ["desktop.yml", "macos-release.yml", "release.yml", "train-ok.yml"]);
  // The owner GUI legs passed. Attempt 1: the owner fallback recovered u11-native, app-smoke missed. Attempt 2 reran app-smoke.
  const { first, one, second, two } = twoAttempts(), run = { ...second, conclusion: "success" }, attempts = { 1: one, 2: two };
  const world = () => {
    const gh = github({ trains: [run], jobs: {}, green: A }), { all, get } = gh;
    gh.all = async (path, ...rest) => attempts[/\/attempts\/(\d)\/jobs/.exec(path)?.[1]] ?? all(path, ...rest);
    gh.get = async (path) => (/annotations$/.test(path) ? [{ message: NOT_ACQUIRED }] : get(path));
    gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [run] : [...one, ...two], complete: true });
    return gh;
  };
  assert.equal(first.id, run.id);
  for (const [variable, want] of [["on", true], ["", false], ["off", false]]) for (const [file, { env }] of steps) {
    assert.equal(env.INVENTORY_SWITCH, "${{ vars.MAC_POOL_INVENTORY }}", file);
    process.env.INVENTORY_SWITCH = env.INVENTORY_SWITCH.replace("${{ vars.MAC_POOL_INVENTORY }}", variable);
    try { assert.equal((await verify({ gh: world(), git: line(A, G), sha: A })).ok, want, file + ", variable " + JSON.stringify(variable)); } finally { process.env.INVENTORY_SWITCH = "on"; }
  }
});

test("#2751: the maintenance notice tells a busy pool from an offline one", async () => {
  const body = async (inventory) => (await sweep([[trainRun(A, ago(HOLD_MS)), "hosted"]], { inventory })).bodies[1].body;
  const busy = await body(stock(1, 0)), offline = await body(stock(0, 0)), unknown = await body({ at: NOW, error: "HTTP 401" });
  assert.match(busy, /this is no outage/);
  assert.doesNotMatch(busy, /back online|unavailable/);
  assert.match(offline, /No GUI Mac is online\. Bring one back online\./);
  assert.match(unknown, /does not show whether a GUI Mac is online/);
});

// --- refused at admission (#2751) --------------------------------------------------------------------------------------
// The step records of the refused perf and native legs of main trains 51080525110 and 51192030854: the job-started hook failed,
// the checkout was skipped, and a later step with always() failed as well.
const steps = (list) => list.map(([name, conclusion], i) => ({ name, conclusion, number: i + 1, status: "completed" }));
const REFUSED = { conclusion: "failure", steps: steps([["Set up job", "success"], ["Set up runner", "failure"], ["Train legs run on the owner Macs only, for main's train.yml only (D587)", "skipped"],
  ["Run actions/checkout@v4", "skipped"], ["Build the neutral app and all native checks", "skipped"], ["Dock native resource and instrument checks (neutral inputs)", "failure"], ["Complete job", "success"]]) };
const TESTED = { conclusion: "failure", steps: steps([["Set up job", "success"], ["Set up runner", "success"], ["Run actions/checkout@v4", "success"], ["Build the neutral app and all native checks", "failure"], ["Complete job", "success"]]) };

test("#2751: only an owner job that was refused before its checkout counts as an admission refusal", () => {
  const job = { ...OWNER, status: "completed", ...REFUSED }, but = (name, conclusion) => ({ ...job, steps: job.steps.map((s) => (s.name === name ? { ...s, conclusion } : s)) });
  assert.equal(admissionRefused(job), true);
  assert.equal(admissionRefused({ ...job, ...TESTED }), false, "a test that failed on the owner Mac");
  assert.equal(admissionRefused(but("Run actions/checkout@v4", "success")), false, "the commit was checked out");
  assert.equal(admissionRefused(but("Run actions/checkout@v4", "failure")), false, "the checkout started");
  assert.equal(admissionRefused(but("Set up runner", "success")), false, "admitted");
  assert.equal(admissionRefused(but("Set up job", "failure")), false, "another first failure");
  assert.equal(admissionRefused({ ...job, steps: job.steps.filter((s) => !/checkout/.test(s.name)) }), false, "no checkout on record");
  for (const over of [{ steps: undefined }, { steps: [] }, { conclusion: "cancelled" }, { status: "in_progress" }, { runner_name: "" }, HOSTED]) assert.equal(admissionRefused({ ...job, ...over }), false, JSON.stringify(over));
});

// What the train retry starts after the given attempts: "all" (the failed jobs), a job name, or nothing.
async function retryAfter(attempts, { switchOn = true, waiting = false } = {}) {
  const run = { ...attempts.run, run_attempt: attempts.jobs.length }, posts = [], all = attempts.jobs.flat();
  const gh = { all: async () => [...(waiting ? [trainRun(B, { id: run.id + 100_000, status: "pending", conclusion: null })] : []), run], runJobs: async (r) => attempts.jobs[r.run_attempt - 1], post: async (path) => { posts.push(path); },
    get: async (path) => (path === "/git/ref/heads/main" ? { object: { sha: A } } : [{ message: NOT_ACQUIRED }]) };
  await retryTrainAcquisition({ gh, switchOn });
  return posts.map((path) => (path.endsWith("/rerun-failed-jobs") ? "all" : all.find((j) => path === `/actions/jobs/${j.id}/rerun`).name));
}
const [NATIVE, PERF] = ["native", "perf"].map((key) => POLICY.legs.find((l) => l.key === key));
const firstAttempt = (over) => { const run = trainRun(A, { conclusion: "failure" }); return { run, jobs: [jobsOf(run, "owner", over)] }; };
// The hosted run of a refused leg, as GitHub records it: the owner perf job is skipped under its caller's name.
const hostedRun = (t, leg, over = {}, n = t.jobs.length + 1) => ({ ...t.jobs[0].find((j) => j.name === leg.job), ...HOSTED, id: id++, run_attempt: n, name: leg.hostedFallback.job, conclusion: "success", steps: [], ...over });

test("#2751: a refused leg gets exactly one hosted retry, and a hosted pass defers its owner evidence", async () => {
  const t = firstAttempt({ native: REFUSED, perf: REFUSED });
  const before = judge(t.run, t.jobs[0]);
  assert.deepEqual([before.state, before.failed.map((f) => [f.key, f.cls])], ["fail", [["native", "infrastructure"], ["perf", "infrastructure"]]]);
  assert.deepEqual(await retryAfter(t), ["all"]);
  assert.deepEqual(await retryAfter(t, { waiting: true }), ["all"], "also while a newer train waits");
  assert.deepEqual(await retryAfter(t, { switchOn: false }), [], "switch off: the leg would go back to the owner Mac");
  const second = { ...t.run, run_attempt: 2 };
  const passed = [hostedRun(t, NATIVE), hostedRun(t, PERF), { ...hostedRun(t, PERF), id: id++, name: "train-perf", conclusion: "skipped", runner_name: "" }];
  const after = judge(second, passed, t.jobs[0]);
  assert.deepEqual([after.state, after.deferred, after.failed], ["deferred", ["native", "perf"], []], "never full proof");
  const failed = [hostedRun(t, NATIVE, TESTED), hostedRun(t, PERF)];
  assert.deepEqual(judge(second, failed, t.jobs[0]).failed.map((f) => [f.key, f.cls]), [["native", "product"]], "a hosted failure is a failure");
  assert.deepEqual(await retryAfter({ run: t.run, jobs: [t.jobs[0], failed] }), [], "one retry, not two");
  assert.deepEqual(await retryAfter({ run: t.run, jobs: [t.jobs[0], [hostedRun(t, NATIVE), { ...hostedRun(t, PERF), name: "train-perf", conclusion: "skipped", runner_name: "" }]] }), [], "a retry that did not start the leg is used up too");
  const again = jobsOf({ ...t.run, run_attempt: 2 }, "owner", { native: REFUSED });
  assert.deepEqual(await retryAfter({ run: t.run, jobs: [t.jobs[0], again] }), [], "refused again after a full rerun");
});

test("#2751: a refused headless leg is retried as well", async () => {
  const t = firstAttempt({ "native-headless": REFUSED });
  assert.deepEqual(await retryAfter(t), ["all"]);
  const leg = POLICY.legs.find((l) => l.key === "native-headless"), hosted = { ...t.jobs[0].find((j) => j.name === leg.job), ...HOSTED, labels: ["macos-latest"], id: id++, run_attempt: 2, conclusion: "success" };
  assert.equal(judge({ ...t.run, run_attempt: 2 }, [hosted], t.jobs[0]).state, "pass", "this leg accepts a hosted Mac as full proof, as without a refusal");
});

test("#2751: a test that failed on the owner Mac is never moved, alone or beside a refusal", async () => {
  assert.deepEqual(await retryAfter(firstAttempt({ native: TESTED })), []);
  const t = firstAttempt({ native: TESTED, perf: REFUSED });
  assert.deepEqual(await retryAfter(t), [PERF.job], "only the refused leg, never all failed jobs");
  assert.deepEqual(await retryAfter(t, { waiting: true }), []);
  // Whoever started native on a hosted Mac: its pass does not replace the owner failure, also with a refusal in between.
  const second = { ...t.run, run_attempt: 2 }, third = { ...t.run, run_attempt: 3 };
  const red = (v) => [v.state, v.failed.map((f) => [f.key, f.cls]), v.legs.find((l) => l.key === "native").attempt];
  assert.deepEqual(red(judge(second, [hostedRun(t, NATIVE), hostedRun(t, PERF)], t.jobs[0])), ["fail", [["native", "product"]], 1]);
  const refusedLater = jobsOf(second, "owner", { native: REFUSED });
  assert.deepEqual(red(judge(third, [hostedRun(t, NATIVE, {}, 3)], [...t.jobs[0], ...refusedLater])), ["fail", [["native", "product"]], 1]);
});

test("#2751: an owner fallback that was refused leaves the hosted miss to its retry", async () => {
  const { r, jobs } = sameAttempt({ owner: REFUSED });
  assert.deepEqual(await retryAfter({ run: r, jobs: [jobs] }), ["all"]);
  assert.deepEqual(await retryAfter({ run: r, jobs: [sameAttempt({ owner: TESTED }).jobs.map((j) => ({ ...j, run_id: r.id }))] }), [], "a fallback that ran and failed stands");
});

test("#2751: a refusal never leads to a revert", async () => {
  const t = firstAttempt({ native: REFUSED }), run = { ...t.run, run_attempt: 2 }, jobs = [t.jobs[0], [hostedRun(t, NATIVE, TESTED)]];
  const gh = github({ trains: [run], jobs: {} }), { all, get } = gh;
  gh.all = async (path, ...rest) => { const n = /\/attempts\/(\d)\/jobs/.exec(path)?.[1]; return n ? jobs[n - 1] : path.startsWith("/issues?") ? [] : all(path, ...rest); };
  gh.get = async (path) => (/\/pulls$/.test(path) ? [{ number: 9, merge_commit_sha: A, merged_at: "x", base: { ref: "main" }, head: { ref: "x" } }] : get(path));
  gh.post = async (path, body) => { gh.writes.push([path, body]); return { number: 1 }; };
  const plan = await runRed({ gh, tools: line(A, G), incidentOn: true, revertOn: true, readRange: () => [{ sha: A, files: ["desktop/a"] }] });
  assert.equal(plan, null);
  assert.deepEqual(gh.writes.map(([path]) => path), ["/labels", "/issues"], "the hosted failure opens the incident");
  assert.match(gh.writes[1][1].body, /No automatic revert \(ambiguous\)/);
});

test("#2507: a failed train is never repeated by recovery, also when some of its GUI evidence is deferred", async () => {
  const D = "/actions/workflows/train.yml/dispatches", inventory = stock(1, 1), old = { event: "workflow_dispatch", ...ago(2 * HOLD_MS) };
  const failure = { conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] };
  for (const over of [{ transport: failure }, { native: failure }]) {
    const r = trainRun(A, { ...old, conclusion: "failure" }), verdict = judge(r, jobsOf(r, "hosted", over));
    assert.equal(verdict.state, "fail");
    assert.ok(verdict.deferred.length, "it carries deferred evidence as well");
    const out = await sweep([[r, "hosted", over]], { inventory });
    assert.equal(out.dispatched, false);
    assert.ok(!out.writes.includes(D), JSON.stringify(over));
  }
});

test("#2507: a pool that never takes the legs gets a bounded number of recovery trains", async () => {
  const { MAX_RECOVERIES } = await import("../train/owner-evidence.mjs"), inventory = stock(1, 1);
  // Every train falls back again. One sweep per hold for two days, main does not move.
  const list = [[trainRun(A, { event: "workflow_dispatch", ...ago(HOLD_MS) }), "hosted"]];
  let started = 0;
  for (let n = 0; n < 24; n++) {
    if (!(await sweep(list, { inventory, issues: [issueBy("<!-- train-owner-deferred since=1 -->")] })).dispatched) continue;
    started++;
    list.unshift([trainRun(A, { event: "workflow_dispatch", ...ago(HOLD_MS) }), "hosted"]);
  }
  assert.equal(MAX_RECOVERIES, 2);
  assert.equal(started, MAX_RECOVERIES);
  // A new commit has no train yet. The cadence starts it once; a sweep never does.
  const jobs = Object.fromEntries(list.map(([r, mode]) => [r.id, jobsOf(r, mode)]));
  const gh = github({ trains: list.map(([r]) => r), jobs, head: B });
  assert.equal((await runOwnerEvidence({ gh, git: line(B, A, G), inventory, repo: "o/r", now: () => NOW })).dispatched, false);
});

// --- workflow wiring ---------------------------------------------------------------------------------------------------
test("#2507: train.yml decides before runs-on, and exactly one job serves each GUI leg", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const own = "needs.gui-pool.result == 'success' && needs.gui-pool.outputs.pool == 'owner' && needs.gui-pool.outputs.attempt == github.run_attempt";
  const owner = "(vars.MAC_POOL_INVENTORY != 'on' || (" + own + "))";
  assert.equal(jobs["gui-pool"]["runs-on"], "ubuntu-latest");
  assert.equal(jobs["gui-inventory"].uses, "./.github/workflows/runner-inventory.yml");
  assert.equal(jobs["gui-inventory"].with.wait_label, GUI);
  assert.ok(parseWorkflowYaml(read(".github/workflows/runner-inventory.yml")).doc.jobs.read["timeout-minutes"] * 60_000 > WAIT_MS + 60_000);
  assert.deepEqual(jobs["gui-pool"].permissions, { contents: "read", actions: "read" });
  const { env, run } = jobs["gui-pool"].steps.at(-1);
  assert.deepEqual([env.RUNNER_INVENTORY, run], ["${{ needs.gui-inventory.outputs.inventory }}", "node scripts/ci-pool/select.mjs"], "the #2430 selector, no second one");
  assert.equal(jobs.native.with.task, "${{ " + owner + " && 'native' || 'native-hosted-gui' }}");
  assert.equal(jobs.native.with.os, "${{ " + owner + " && 'macos-latest' || 'macos-15' }}");
  assert.ok(jobs.perf.if.includes("&& inputs.owner_perf && ") && jobs.perf.if.includes("&& " + owner + " }}"), "#3250");
  assert.ok(jobs["perf-hosted"].if.includes("&& (!inputs.owner_perf || (vars.MAC_POOL_INVENTORY == 'on' && !(" + own + "))) }}"));
  assert.ok(jobs["perf-hosted"].needs.includes("perf"), "a failed-jobs rerun evaluates the hosted job again");
  for (const name of ["native", "perf", "perf-hosted"]) assert.ok(jobs[name].if.startsWith("${{ !cancelled() && needs.plan.result == 'success'"), name + ": a failed selector still runs it");
  assert.equal(jobs["perf-hosted"].name, POLICY.legs.find((l) => l.key === "perf").hostedFallback.job);
  assert.equal(jobs["perf-hosted"]["runs-on"], "macos-15");
});

// Evaluates a workflow expression for one state of the switch, the selector and the plan.
function evaluate(expression, { MAC_POOL_INVENTORY, pool, result = "success", attempt = "1", owner_perf = false }) {
  const needs = { plan: { result: "success", outputs: {} }, "gui-pool": { result, outputs: { pool, attempt } }, "gui-inventory": { result: "success", outputs: {} } };
  const js = String(expression).replace(/^\$\{\{|\}\}$/g, "").replace(/needs\.([a-z-]+)/g, 'needs["$1"]');
  return new Function("needs", "vars", "github", "cancelled", "inputs", "return " + js)(needs, { MAC_POOL_INVENTORY }, { run_attempt: "1" }, () => false, { owner_perf });
}

test("#2507: with the switch off, both GUI legs go to the owner GUI Mac as before, and the train can earn green", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const route = (state) => ({ task: evaluate(jobs.native.with.task, state), os: evaluate(jobs.native.with.os, state), native: !!evaluate(jobs.native.if, state),
    perf: !!evaluate(jobs.perf.if, state), hostedPerf: !!evaluate(jobs["perf-hosted"].if, state), reads: !!evaluate(jobs["gui-inventory"].if, state), selects: !!evaluate(jobs["gui-pool"].if, state) });
  const today = { task: "native", os: "macos-latest", native: true, perf: true, hostedPerf: false, reads: false, selects: false };
  const fallback = { task: "native-hosted-gui", os: "macos-15", native: true, perf: false, hostedPerf: true, reads: true, selects: true };
  for (const MAC_POOL_INVENTORY of [undefined, "", "off"]) for (const pool of ["", "hosted", "owner"]) for (const result of ["skipped", "success", "failure"])
    assert.deepEqual(route({ MAC_POOL_INVENTORY, pool, result, owner_perf: true }), today, JSON.stringify([MAC_POOL_INVENTORY, pool, result]));
  const on = { MAC_POOL_INVENTORY: "on", owner_perf: true };
  assert.deepEqual(route({ ...on, pool: "owner" }), { ...today, reads: true, selects: true });
  assert.deepEqual(route({ ...on, pool: "hosted" }), fallback);
  assert.deepEqual(route({ ...on, pool: "", result: "failure" }), fallback);
  assert.deepEqual(route({ ...on, pool: "owner", attempt: "0" }), fallback, "a choice of another attempt");
  const r = trainRun(A);
  assert.equal(judge(r, jobsOf(r, "owner")).state, "pass", "the owner jobs of that route are full proof");
});

test("#2507: the hosted measurement is desktop.yml's harness with report-only budgets", () => {
  const steps = (file, job) => parseWorkflowYaml(read(".github/workflows/" + file)).doc.jobs[job].steps.filter((s) => s.run && !/^Free disk at (?:start|end)$/.test(s.name)).map((s) => [s.name, s.run.replace(" --report-only", "")]);
  assert.deepEqual(steps("train.yml", "perf-hosted"), steps("desktop.yml", "perf"));
  assert.match(read(".github/workflows/train.yml"), /perf_report\.py --report-only --dir/);
});

test("#2507: the sweep runs the obligation check with the workflow token only", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/mac-compile-sweep.yml")).doc;
  const job = jobs["owner-evidence"];
  assert.deepEqual(job.permissions, { contents: "read", checks: "read", actions: "write", issues: "write" });
  assert.equal(job.environment, undefined);
  assert.deepEqual(job.steps.at(-1).env, { RUNNER_INVENTORY: "${{ needs.gui-inventory.outputs.inventory }}", INVENTORY_SWITCH: "${{ vars.MAC_POOL_INVENTORY }}", GITHUB_TOKEN: "${{ github.token }}" });
  assert.match(job.if, /^\$\{\{ !cancelled\(\) && .*github\.ref == 'refs\/heads\/main' && vars\.MAIN_TRAIN == 'on' \}\}$/);
});

// --- #3250: no train job waits without a limit for an owner Mac ----------------------------------------------------------
const NATIVE_LEG = POLICY.legs.find((l) => l.key === "native").hostedFallback;
const PERF_LEG = POLICY.legs.find((l) => l.key === "perf");
const budgets = PERF_LEG.hostedFallback.deferred[0];

// The jobs of a train whose GUI Mac took its legs, with the measurement jobs that train.yml's own conditions start.
function trainWith(r, owner_perf) {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const state = { MAC_POOL_INVENTORY: "on", pool: "owner", owner_perf };
  const base = { run_id: r.id, head_sha: r.head_sha, run_attempt: r.run_attempt, status: "completed", conclusion: "success" };
  return [...jobsOf(r, "owner").filter((j) => j.name !== PERF_LEG.job),
    evaluate(jobs.perf.if, state) ? { ...base, id: id++, name: PERF_LEG.job, ...OWNER } : { ...base, id: id++, name: jobs.perf.name, conclusion: "skipped", labels: [], runner_name: "" },
    ...(evaluate(jobs["perf-hosted"].if, state) ? [{ ...base, id: id++, name: jobs["perf-hosted"].name, ...HOSTED }] : [])];
}
const cadenceTrain = (r) => trainWith(r, false);

test("#3250: only a train with owner_perf asks the owner's Mac for the measurement", () => {
  const { on, jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const input = on.workflow_dispatch.inputs[PERF_LEG.hostedFallback.input];
  assert.deepEqual([input.type, String(input.default), String(input.required)], ["boolean", "false", "false"], "cadence and candidate dispatches send no input");
  assert.deepEqual(Object.entries(jobs).filter(([, j]) => j.with?.task === "perf").map(([name]) => name), ["perf"]);
  for (const MAC_POOL_INVENTORY of [undefined, "off", "on"]) for (const pool of ["", "hosted", "owner"]) {
    assert.ok(!evaluate(jobs.perf.if, { MAC_POOL_INVENTORY, pool }), "no owner-pool job without the input");
    assert.ok(evaluate(jobs["perf-hosted"].if, { MAC_POOL_INVENTORY, pool }), "the hosted report runs instead");
  }
  const r = trainRun(A);
  const guiPerf = (list) => list.filter((j) => /perf/.test(j.name) && j.labels.includes(GUI)).map((j) => j.name);
  assert.deepEqual([guiPerf(trainWith(r, false)), guiPerf(trainWith(r, true))], [[], [PERF_LEG.job]]);
});

test("#3250: a release verify refuses a train without owner_perf, names the input, and accepts one with it", async () => {
  const check = async (owner_perf, allowOwed) => {
    const r = trainRun(A, { event: "workflow_dispatch" });
    const gh = github({ trains: [r], jobs: { [r.id]: trainWith(r, owner_perf) }, green: A });
    return verify({ gh, git: line(A, G), sha: A, allowOwed });
  };
  const without = await check(false, false), withInput = await check(true, false);
  assert.deepEqual([without.ok, without.train.state, without.owed], [false, "pass", ["perf: " + budgets]]);
  assert.deepEqual([withInput.ok, withInput.owed], [true, []]);
  assert.equal((await check(false, true)).ok, true, "the owner test build");
  const hint = inputHint(without.train.train, A);
  assert.ok(hint.includes("-f owner_perf=true -f expected_sha=" + A), hint);
  assert.equal(inputHint(withInput.train.train, A), "");
  assert.match(read("scripts/train/train.mjs"), /const hint = allowOwed \? "" : inputHint\(/, "verify prints it when it refuses");
});

test("#3250: a cadence train's owed budgets start no rerun and no notice", async () => {
  const r = trainRun(A, { event: "workflow_dispatch", ...ago(HOLD_MS) }), list = cadenceTrain(r), v = judge(r, list);
  assert.deepEqual([v.state, v.deferred, v.unproven, v.failed], ["pass", ["perf"], [], []]);
  assert.deepEqual(owedEvidence(v), ["perf: " + budgets]);
  assert.equal(judge(r, list.filter((j) => j.name !== "train-perf-hosted")).state, "fail", "no measurement job at all");
  assert.equal(reservationPlan({ runs: [r], sha: A, verdict: v }).why, NOTHING_TO_ADD);
  const sweeper = github({ trains: [r], jobs: { [r.id]: list }, green: A, candidates: [{ event: "workflow_dispatch", head_branch: "main", conclusion: "success", created_at: new Date(NOW - 3600_000).toISOString(), display_title: "train-ok candidate " + A }] });
  await runOwnerEvidence({ gh: sweeper, git: line(A, G), inventory: stock(1, 1), repo: "o/r", now: () => NOW });
  assert.deepEqual(sweeper.writes, [], "no maintenance incident and no recovery train for it");
});

// The owner job never got a runner, the withdrawal cancelled it, and the late job ran the hosted share.
function withdrawnTrain(r, { own = {}, late = {}, withdraw = {} } = {}) {
  const base = { run_id: r.id, head_sha: r.head_sha, run_attempt: r.run_attempt, status: "completed", conclusion: "success" };
  return [...cadenceTrain(r).map((j) => (j.name === POLICY.legs[0].job ? { ...j, conclusion: "cancelled", runner_name: "", runner_group_name: "", steps: [], ...own } : j)),
    { ...base, id: id++, name: "train-native-wait", labels: ["ubuntu-latest"], runner_name: "x" },
    { ...base, id: id++, name: NATIVE_LEG.withdrawnBy, labels: ["ubuntu-latest"], runner_name: "x", ...withdraw },
    ...(late === null ? [] : [{ ...base, id: id++, name: NATIVE_LEG.lateJob, ...HOSTED, steps: [PROOF], ...late }])];
}

test("#3250: a withdrawn owner job is judged by the late hosted job, and only with its proof", () => {
  const r = trainRun(A, { conclusion: "cancelled" });
  const of = (over, run = r) => { const v = judge(run, withdrawnTrain(run, over)); return [v.state, v.failed.map((f) => [f.key, f.cls]), v.unproven]; };
  const ok = judge(r, withdrawnTrain(r));
  assert.deepEqual([ok.state, ok.failed, ok.deferred, ok.reasons], ["pass", [], ["native", "perf"], []]);
  assert.deepEqual(of({ late: { steps: [] } }), ["deferred", [], ["native"]], "no proof step: not passed");
  assert.deepEqual(of({ late: { conclusion: "failure" } }).slice(0, 2), ["fail", [["native", "product"]]]);
  assert.deepEqual(of({ late: { labels: ["self-hosted"] } })[1], [["native", "infrastructure"]]);
  assert.deepEqual(of({ late: null }), ["fail", [["native", "infrastructure"]], []], "nothing replaced the job");
  assert.deepEqual(of({ late: { conclusion: "skipped" } })[1], [["native", "infrastructure"]]);
  assert.deepEqual(of({ withdraw: { conclusion: "skipped" } })[1], [["native", "missing"]], "a cancel that the train did not make is not replaced");
  assert.deepEqual(of({ own: { conclusion: "failure", ...OWNER, steps: [{ name: "Test", conclusion: "failure" }] } })[1], [["native", "product"]], "a failure on the owner Mac stays");
  assert.deepEqual(of({ own: { runner_name: "owner", steps: [{ name: "Test", conclusion: "failure" }] } })[0], "fail");
  const jobs = withdrawnTrain(r);
  const outcome = classifyOutcome({ run: { ...r, created_at: "2026-12-21T10:00:00Z" }, verdict: judge(r, jobs), jobs, notes: new Map() });
  assert.deepEqual([outcome.outcome, outcome.failures], ["success", []]);
  assert.equal(judge(r, [...jobs, { ...jobs[0], id: id++, name: "hosted-ci / other", conclusion: "cancelled" }]).state, "fail", "another cancelled job is not excused");
});

test("#3250: in a rerun the copied late job never hides the newer run of the leg's own job, nor the other way round", () => {
  const r = trainRun(A, { run_attempt: 2 });
  const rerun = (own, late = {}) => { const v = judge(r, withdrawnTrain(r, { own: { name: NATIVE_LEG.job, ...HOSTED, conclusion: "success", steps: [PROOF], ...own }, late })); return [v.state, v.failed.map((f) => [f.key, f.cls])]; };
  assert.deepEqual(rerun({}), ["pass", []]);
  assert.deepEqual(rerun({ conclusion: "failure" }), ["fail", [["native", "product"]]]);
  assert.deepEqual(rerun({}, { conclusion: "failure" }), ["fail", [["native", "product"]]]);
  assert.deepEqual(rerun({ steps: [] }), ["deferred", []], "the judged job's own proof counts");
});

test("#3250: train.yml takes an unstarted owner job back to a hosted Mac, without a new permission", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const wait = jobs["native-wait"], withdraw = jobs["native-withdraw"], late = jobs["native-late"];
  assert.deepEqual(wait.permissions, { contents: "read", actions: "read" });
  assert.equal(withdraw.permissions, undefined);
  const { env, run } = wait.steps.at(-1);
  assert.equal(run, "node scripts/ci-pool/select.mjs");
  assert.equal(env.WAIT_JOB, POLICY.legs[0].job);
  assert.ok(env.WAIT_AFTER in jobs, "the job that chose the pool");
  assert.equal(withdraw.name, NATIVE_LEG.withdrawnBy);
  assert.equal(withdraw.concurrency.group, jobs.native.concurrency.group);
  assert.equal(withdraw.concurrency["cancel-in-progress"], true);
  assert.ok(!jobs.native.concurrency["cancel-in-progress"]);
  assert.equal(late.name + " / " + late.with.task + " (" + late.with.os + ")", NATIVE_LEG.lateJob);
  assert.equal(late.uses, jobs.native.uses, "the same pin");
  const go = (job, { MAC_POOL_INVENTORY = "on", pool = "owner", attempt = "1", lateOut = "true", withdrawResult = "success", owner_perf = false } = {}) => {
    const needs = { plan: { result: "success" }, "gui-pool": { result: "success", outputs: { pool, attempt } }, "native-wait": { outputs: { late: lateOut, attempt } }, "native-withdraw": { result: withdrawResult } };
    const js = String(job.if).replace(/^\$\{\{|\}\}$/g, "").replace(/needs\.([a-z-]+)/g, 'needs["$1"]');
    return !!new Function("needs", "vars", "github", "cancelled", "inputs", "return " + js)(needs, { MAC_POOL_INVENTORY }, { run_attempt: "1" }, () => false, { owner_perf });
  };
  assert.ok(!go(wait, { owner_perf: true }), "the measurement holds the same Mac: no withdrawal");
  assert.deepEqual([go(wait), go(wait, { MAC_POOL_INVENTORY: "off" }), go(wait, { pool: "hosted" }), go(wait, { attempt: "0" })], [true, false, false, false]);
  assert.deepEqual([go(withdraw), go(withdraw, { lateOut: "false" }), go(withdraw, { lateOut: "" }), go(withdraw, { attempt: "0" })], [true, false, false, false]);
  assert.deepEqual([go(late), go(late, { withdrawResult: "skipped" }), go(late, { attempt: "0" })], [true, false, true], "a rerun of the late job alone runs it");
  assert.ok(jobs["start-train-ok"].needs.includes("native-late"));
});
