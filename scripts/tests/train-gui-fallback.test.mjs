// SPDX-License-Identifier: MIT
// #2507: hosted fallback of the main train's GUI legs: selection, proof classification, the open obligation and recovery.
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { waitForIdle, WAIT_MS } from "../ci-pool/inventory.mjs";
import { decide, main as selectPool } from "../ci-pool/select.mjs";
import { candidateShas, covers, HOLD_MS, LABEL, MAX_JUDGED, REPORT_LABEL, runOwnerEvidence, tellReports } from "../train/owner-evidence.mjs";
import { admissionRefused, retryTrainAcquisition } from "../merge-gates/hosted-retry.mjs";
import { classifyOutcome, dailyRates } from "../train/outcomes.mjs";
import { plan as redPlan, runRed } from "../train/red.mjs";
import { sharedMacJobs, sharedMacMembers } from "../train/shared-mac.mjs";
import { candidate, planCandidate, proofFor, record, requestProof, trainEvidence } from "../train/daily-candidate.mjs";
import { WINDOW_MS } from "../train/cadence.mjs";
import { reservationPlan, reserveCandidate } from "../train/requeue.mjs";
import { buildCheck, deferredEvidence, describe, gitTools, GREEN_RULES, hostedLegs, owedText, POLICY, publish, runnerOk, statusFor, trainVerdict, verify } from "../train/train.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40), G = "0".repeat(40);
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
  const dir = fs.mkdtempSync(join(tmpdir(), "owner-gone-")), out = join(dir, "out"), partition = join(dir, "partition.json");
  fs.writeFileSync(partition, JSON.stringify({ packages: { a: { ownerGui: ["OwnerOnlyTests"] } } }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ workflow_runs: [], total_count: 0 }) }));
  const dispatch = async (inventory, over = {}) => {
    fs.writeFileSync(out, "");
    await selectPool({ LABEL: GUI, OWNER_VALUE: "owner-mac", OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted", GUI_CLASSES: "full", PARTITION_MANIFEST: partition, EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, RUNNER_INVENTORY: inventory && JSON.stringify(inventory), ...over });
    const text = fs.readFileSync(out, "utf8"), value = (key) => new RegExp(`^${key}=(.*)$`, "m").exec(text)?.[1];
    return [value("pool"), value("owner_gui"), value("owner_gone")];
  };
  assert.deepEqual(await dispatch(stock(0, 0, Date.now())), ["hosted", "true", "true"], "every owner GUI Mac is offline");
  assert.deepEqual(await dispatch({ at: Date.now(), error: "runner group 3: HTTP 401" }), ["hosted", "true", "true"], "the read failed: not known to be online");
  assert.deepEqual(await dispatch(stock(1, 0, Date.now())), ["hosted", "true", "false"], "online but busy: the leg waits for its turn");
  assert.deepEqual(await dispatch(stock(1, 1, Date.now())), ["owner-mac", "true", "false"]);
  assert.deepEqual(await dispatch(null), ["hosted", "true", "false"], "no inventory: the owner leg waits");
  assert.deepEqual(await dispatch(null, { EVENT_NAME: "merge_group", RUNNER_INVENTORY: "" }), ["hosted", "true", "false"], "the merge queue never reads one: as before");
  assert.deepEqual(await dispatch(stock(0, 0, Date.now()), { GUI_CLASSES: "none" }), ["hosted", "false", "false"], "nothing required");
  const { jobs } = parseWorkflowYaml(read(".github/workflows/desktop.yml")).doc;
  assert.equal(jobs["gui-pool"].outputs.owner_gone, "${{ steps.pick.outputs.owner_gone }}");
  assert.match(jobs["native-owner-gui"].if, /&& needs\.gui-pool\.outputs\.owner_gone != 'true' &&/);
  assert.match(jobs["gui-pool"].steps.at(-1).if, /&& \(steps\.pick\.outputs\.owner_gone == 'true' \|\| /);
});

test("#3382: the nightly runs only hosted GUI classes and a public release still requires the owner classes", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "nightly-gui-")), out = join(dir, "out");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("no owner discovery on a nightly"); });
  const { jobs } = parseWorkflowYaml(read(".github/workflows/desktop.yml")).doc;
  const event = { event_name: "schedule" };
  const needs = { "gui-scope": { result: "success", outputs: { run: "true", classes: "full" } } };
  const runs = (job) => new Function("github", "needs", "steps", "cancelled",
    "return " + job.if.slice(3, -2).replaceAll(/needs\.([a-z-]+)/g, 'needs["$1"]'))(event, needs, { pick: needs["gui-pool"] }, () => false);
  assert.equal(runs(jobs["gui-inventory"]), false);
  assert.equal(runs(jobs["gui-pool"]), true);
  assert.equal(jobs["gui-owner-unavailable"], undefined);
  for (const inventory of [null, stock(0, 0, Date.now()), stock(1, 1, Date.now())]) {
    fs.writeFileSync(out, "");
    await selectPool({ LABEL: GUI, OWNER_VALUE: "owner-mac", OWNER_GUI_ELIGIBLE: "true", OWNER_GUI_RUNNER_MODE: "self-hosted",
      GUI_CLASSES: "full", EVENT_NAME: "schedule", GITHUB_OUTPUT: out, RUNNER_INVENTORY: JSON.stringify(inventory) });
    const outputs = Object.fromEntries(fs.readFileSync(out, "utf8").trim().split("\n").map((line) => line.split("=")));
    needs["gui-pool"] = { result: "success", outputs };
    assert.deepEqual([outputs.pool, outputs.owner_gui, outputs.owner_gone, outputs.owner_admitted], ["hosted", "false", "false", "false"]);
    assert.equal(runs(jobs["native-hosted"]), true);
    assert.equal(runs(jobs.native), false);
    assert.equal(runs(jobs["native-owner-gui"]), false);
    assert.equal(runs(jobs["gui-pool"].steps.at(-1)), false);
  }
  const alert = jobs["gui-deferral-alert"];
  assert.equal(alert.needs, "native-hosted");
  assert.match(alert.if, /needs\.native-hosted\.result == 'failure'/);
  assert.equal(fetch.mock.callCount(), 0);
  const r = trainRun(A);
  const hosted = jobsOf(r, "hosted", { proven: true });
  const owner = jobsOf(r, "owner");
  const native = hosted.find((job) => job.name === POLICY.legs[0].hostedFallback.job);
  const mixed = owner.map((job) => job.name === POLICY.legs[0].job ? native : job);
  const release = await verify({ gh: github({ trains: [r], jobs: { [r.id]: mixed }, green: A }), git: line(A, G), sha: A });
  assert.equal(release.train.state, "pass");
  assert.deepEqual([release.ok, release.owed], [true, []], "#4336: a proven hosted GUI leg that left nothing out owes nothing");
  assert.ok(!describe(release.train).includes("owed"));
});

test("#4336: a commit owes the GUI classes that its own partition kept off the hosted leg, whatever main's policy says now", async () => {
  const r = trainRun(A);
  const native = jobsOf(r, "hosted", { proven: true }).find((job) => job.name === POLICY.legs[0].hostedFallback.job);
  const mixed = jobsOf(r, "owner").map((job) => job.name === POLICY.legs[0].job ? native : job);
  const at = (ownerGui, jobs = mixed) => verify({ gh: github({ trains: [r], jobs: { [r.id]: jobs }, green: A }), git: { ...line(A, G), ownerGui }, sha: A });
  const older = await at(() => ["DockAccessibilityFrameTests (signature)"]);
  assert.deepEqual([older.ok, older.owed], [false, ["native: DockAccessibilityFrameTests (signature)"]], "a train from before the move is no proof of the class");
  assert.match(describe(older.train), /owed before a public release: native$/);
  for (const unread of [() => null, undefined]) {
    const result = await at(unread);
    assert.equal(result.ok, false);
    assert.match(result.owed.join("\n"), /partition cannot be read/);
  }
  assert.equal((await at(() => ["DockAccessibilityFrameTests (signature)"], jobsOf(r, "owner"))).ok, true, "the owner's Mac runs the whole share");
});

test("#4336: the partition of a commit is read from that commit", () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "owner-gui-"));
  try {
    const git = (...a) => { const s = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, encoding: "utf8" }); assert.equal(s.status, 0, s.stderr); return s.stdout.trim(); };
    const file = join(dir, "desktop/native/tools/ci/native-test-partition.json");
    fs.mkdirSync(join(file, ".."), { recursive: true });
    git("init", "-q");
    const commit = (text) => { fs.writeFileSync(file, text); git("add", "."); git("commit", "-qm", "x"); return git("rev-parse", "HEAD"); };
    const manifest = (pkg, more = {}) => JSON.stringify({ ...more, packages: { "app-integration": pkg } });
    const old = commit(manifest({ ownerGui: ["KeyTests"], ownerGuiReasons: { KeyTests: "second display" } }));
    const unlisted = commit(manifest({})), broken = commit("{"), off = commit(manifest({ ownerGui: [] }, { hostedGuiLeg: "disabled" })), now = commit(manifest({ ownerGui: [] }));
    const read = gitTools(dir).ownerGui;
    assert.deepEqual([read(old), read(now)], [["KeyTests (second display)"], []]);
    assert.deepEqual([unlisted, broken, off, "f".repeat(40)].map(read), [null, null, null, null], "never read as an empty list");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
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
  const out = [{ ...base, id: id++, name: "plan", labels: ["ubuntu-latest"], runner_name: "x", ...over.plan }];
  for (const leg of POLICY.legs) {
    const swap = leg.hostedFallback && mode === "hosted";
    out.push({ ...base, id: id++, name: swap ? leg.hostedFallback.job : leg.job, ...(swap && over.proven && leg.hostedFallback.proof ? { steps: [PROOF] } : {}), ...(swap ? HOSTED : leg.runner === "owner-gui" ? OWNER : leg.runner === "any" ? HOSTED : NONGUI), ...over[leg.key] });
  }
  out.push({ ...base, id: id++, name: mode === "hosted" ? "train-perf" : "train-perf-hosted", conclusion: "skipped", labels: [], runner_name: "" });
  for (const l of hostedLegs()) out.push({ ...base, id: id++, name: l.caller + " / " + l.name.source.replace(/^\^|\$/g, "").replace(/\\(.)/g, "$1"), ...HOSTED });
  return out;
}
// A proven hosted train whose measurement gave no result: only the measurement is owed.
const UNMEASURED = { proven: true, perf: { conclusion: "cancelled" } };
process.env.INVENTORY_SWITCH = "on"; // what judgeTrain reads; the switch-off cases say so
const judge = (r, jobs, carried = []) => trainVerdict({ run: r, jobs, sha: r.head_sha, carried, switchOn: true });

test("#2507: a hosted GUI leg without proof is a deferred result with named deferrals, never a full pass", () => {
  const r = trainRun(A);
  const full = judge(r, jobsOf(r, "owner"));
  assert.deepEqual([full.state, full.deferred], ["pass", []], "owner hardware: unchanged");
  const v = judge(r, jobsOf(r, "hosted"));
  assert.deepEqual([v.state, v.deferred, v.failed], ["deferred", ["native"], []], "a hosted measurement that passed is paid");
  assert.equal(statusFor(v.state, "x").state, "neutral");
  assert.equal(describe({ state: v.state, train: v }), "hosted GUI fallback passed; owner evidence deferred: native; green unchanged");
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
  // #3250: the measurement is a report on every pool; its failure stays on the record and owed until a later attempt passes on either.
  for (const mode of ["owner", "hosted"]) {
    const measured = (over) => {
      const v = judge(r2, jobsOf(r2, "hosted", { perf: over }), jobsOf({ ...r2, run_attempt: 1 }, mode, { perf: { conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] } }));
      return [v.state, v.failed.filter((f) => f.key === "perf"), v.deferred.includes("perf"), v.legs.find((l) => l.key === "perf").failedAttempt, v.reports.map((r) => [r.key, r.attempt])];
    };
    assert.deepEqual(measured({ conclusion: "cancelled" }), ["deferred", [], true, 1, [["perf", 1]]], mode);
    assert.deepEqual(measured({}), ["deferred", [], false, undefined, []], mode);
  }
  for (const key of ["native"]) {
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
  // #3250: no owner result of the measurement fails a train.
  for (const owner of [[failure, {}, failure], [{}, failure], [failure, lost], [failure, HOSTED]]) assert.deepEqual(verdict("perf", owner).slice(0, 2), ["deferred", []]);
  for (const key of ["native"]) {
    assert.deepEqual(verdict(key, [failure, {}]), ["deferred", [], 3], "the owner Mac passed after the failure");
    assert.deepEqual(verdict(key, [failure, {}, lost]), ["deferred", [], 4], "a lost runner is no result: the pass stands");
    const red = (attempt) => ["fail", [[key, "product"]], attempt];
    assert.deepEqual(verdict(key, [failure, {}, failure]), red(3), "a real failure in the newest owner attempt");
    assert.deepEqual(verdict(key, [{}, failure]), red(2), "an older pass hides nothing");
    assert.deepEqual(verdict(key, [failure, failure]), red(2), "the newest failure is named");
    assert.deepEqual(verdict(key, [failure, lost]), red(1), "a lost runner does not clear the failure");
    assert.deepEqual(verdict(key, [failure, HOSTED]), red(1), "a pass off owner hardware does not clear it");
    assert.deepEqual(verdict(key, [failure, { head_sha: B }]), red(1), "a pass of another commit does not clear it");
    assert.deepEqual(verdict(key, [failure, {}], failure), red(3), "a failed hosted run still fails");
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
    pages: async (path) => {
      const match = /^\/actions\/runs\/(\d+)\/jobs/.exec(path);
      return { complete: true, items: match ? jobs[match[1]] : trains };
    },
    all: async (path) => {
      if (path.startsWith("/actions/workflows/train.yml/runs")) { if (!at(path)) { lists++; return onList(lists) ?? trains; } return trains.filter((r) => r.head_sha === at(path)); }
      if (path.startsWith("/actions/workflows/train-ok.yml/runs")) return candidates;
      if (path.startsWith("/issues?")) {
        if (path.includes("labels=" + REPORT_LABEL)) return [];
        assert.ok(path.includes("labels=" + LABEL)); return issues;
      }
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
const line = (...shas) => ({ firstParent: () => shas, isAncestor: () => true, tree: () => "t", guiClasses: () => ["SomeGuiTests"], ownerGui: () => [] });

test("#2507: the publisher posts a separate train-deferred result, neutral train-ok, and leaves green alone", async () => {
  const r = trainRun(A);
  const gh = github({ trains: [r], jobs: { [r.id]: jobsOf(r, "hosted", { ...UNMEASURED, proven: false }) } });
  const out = await publish({ gh, app: null, git: line(A, G), now: NOW });
  assert.equal(out.next, null);
  assert.deepEqual(gh.writes.map(([path, c]) => [path, c.name, c.conclusion]), [["/check-runs", "train-deferred", "success"], ["/check-runs", "train-ok", "neutral"]]);
  for (const [, check] of gh.writes) for (const text of ["holds no record that they ran", "performance budgets", "SomeGuiTests"]) assert.ok(check.output.summary.includes(text), text);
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
  const r = trainRun(A), v = judge(r, jobsOf(r, "hosted", UNMEASURED));
  assert.deepEqual([v.state, v.deferred, v.unproven, v.failed], ["pass", ["native", "perf"], [], []]);
  assert.ok(describe({ state: v.state, train: v }).endsWith("; owed before a public release: native, perf"), "a partition that nobody read is not an empty one");
  v.ownerGui = [];
  assert.ok(describe({ state: v.state, train: v }).endsWith("; owed before a public release: perf"));
  assert.ok(describe({ state: v.state, train: v }).length <= 139);
  const text = deferredEvidence({ sha: A, train: v }, line(A));
  for (const name of ["NOT RUN", "performance budgets"]) assert.ok(text.includes(name), name);
  for (const name of ["SomeGuiTests", "every other", "- native: "]) assert.ok(!text.includes(name), name);
});

test("#3053, #3250: the measurement never passes or fails a train, on either pool", () => {
  const r = trainRun(A);
  for (const over of [{ conclusion: "failure" }, { conclusion: "timed_out" }, { conclusion: "cancelled", runner_name: "" }]) {
    const v = judge(r, jobsOf(r, "hosted", { proven: true, perf: over }));
    assert.deepEqual([v.state, v.failed, v.deferred], ["pass", [], ["native", "perf"]], JSON.stringify(over));
    assert.equal(judge(r, jobsOf(r, "hosted", { perf: over })).state, "deferred", "it adds no proof to the GUI leg either");
  }
  assert.equal(judge(r, jobsOf(r, "hosted", { proven: true, perf: { conclusion: "skipped" } })).state, "fail", "no measurement job at all");
  assert.equal(judge(r, jobsOf(r, "hosted", { proven: true, perf: OWNER })).state, "fail", "a pass on a runner the job name does not stand for");
  const waiting = jobsOf(r, "hosted", { proven: true, perf: { conclusion: "cancelled", runner_name: "", runner_group_name: "", steps: [] } });
  const unstarted = trainVerdict({ run: r, jobs: waiting, sha: A, switchOn: true, capacity: { notes: new Set(waiting.map((j) => j.id)), tasks: new Set() } });
  assert.deepEqual([unstarted.state, unstarted.failed, unstarted.deferred], ["pass", [], ["native", "perf"]], "GitHub never gave it a Mac: owed, and green is not held back");
  const owner = judge(r, jobsOf(r, "owner", { perf: { conclusion: "failure" } }));
  assert.deepEqual([owner.state, owner.failed, owner.deferred], ["pass", [], ["perf"]], "a failure fails no train and stays owed");
  assert.equal(parseWorkflowYaml(read(".github/workflows/train.yml")).doc.jobs["perf-hosted"], undefined);
  const jobs = jobsOf(r, "hosted", { proven: true, perf: { conclusion: "failure" } });
  const outcome = classifyOutcome({ run: { ...r, created_at: "2026-12-21T10:00:00Z" }, verdict: judge(r, jobs), jobs, notes: new Map() });
  assert.deepEqual([outcome.outcome, outcome.deferred, outcome.failures], ["success", true, []]);
});

test("#3059: verify hands the judged run and attempt to the release workflow, only for a proof it accepts", (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "verify-output-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "out"), fixture = join(dir, "fixture.json"), preload = join(dir, "api.mjs");
  // The command itself, as macos-release.yml runs it, with GitHub's answers read from the fixture.
  fs.writeFileSync(preload, `import fs from "node:fs";
const f = JSON.parse(fs.readFileSync(process.env.FIXTURE, "utf8"));
globalThis.fetch = async (url) => {
  const p = new URL(url).pathname.replace(/^\\/repos\\/[^/]+\\/[^/]+/, "");
  const body = p.endsWith("/runs") ? { workflow_runs: [f.run] } : p.endsWith("/jobs") ? { jobs: f.jobs } : p.startsWith("/git/ref/") ? { object: { sha: f.run.head_sha } } : null;
  return new Response(JSON.stringify(body ?? { message: "Not Found" }), { status: body ? 200 : 404 });
};
`);
  const verified = (over) => {
    const r = { ...trainRun(A), run_attempt: 1 };
    fs.writeFileSync(fixture, JSON.stringify({ run: r, jobs: jobsOf(r, "owner", over) }));
    fs.writeFileSync(out, "");
    const p = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, fileURLToPath(new URL("../train/train.mjs", import.meta.url)), "verify", "--sha", A],
      { encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, FIXTURE: fixture, INVENTORY_SWITCH: "on" } });
    return [p.status, fs.readFileSync(out, "utf8"), r.id];
  };
  const [status, output, id] = verified({});
  assert.deepEqual([status, output], [0, `train=${id}/1\n`]);
  assert.deepEqual(verified({ native: { conclusion: "failure" } }).slice(0, 2), [1, ""]);
});

test("#3053, #3440: owed owner evidence stops a public app release, not a private owner build and not a CLI release", async () => {
  const r = trainRun(A);
  const check = async (over, allowOwed) => {
    const result = await verify({ gh: github({ trains: [r], jobs: { [r.id]: jobsOf(r, over.mode ?? "hosted", over) }, green: A }), git: line(A, G), sha: A, allowOwed });
    return [result.ok, result.owed.length];
  };
  assert.deepEqual(await check({ proven: true }), [true, 0]);
  assert.deepEqual(await check(UNMEASURED), [false, 1]);
  assert.deepEqual(await check(UNMEASURED, true), [true, 1], "it names the budgets");
  assert.deepEqual(await check({ ...UNMEASURED, proven: false }, true), [false, 2], "a hosted leg without proof permits nothing");
  assert.deepEqual(await check({ mode: "owner" }), [true, 0]);
  const flag = (file) => read(".github/workflows/" + file).split("\n").filter((l) => /train\.mjs verify/.test(l)).map((l) => l.includes("--allow-owed"));
  assert.deepEqual([flag("release.yml"), flag("desktop.yml")], [[true], [true]], "macos-release.yml: workflow-policy.test.mjs");
});

test("#3394: reservation accepts a proven historical candidate despite a failed pool selector", async () => {
  const r = trainRun(A, { event: "workflow_dispatch", conclusion: "failure" });
  const jobs = jobsOf(r, "owner", { "native-headless": { ...HOSTED, labels: ["macos-latest"] } });
  jobs.push({ ...jobs[0], id: id++, name: "nongui-pool / pick", conclusion: "failure" });
  const gh = github({ trains: [r], jobs: { [r.id]: jobs }, head: B, green: B });
  const release = await verify({ gh, git: line(B, A, G), sha: A });
  assert.deepEqual([release.ok, release.owed], [true, []]);
  assert.deepEqual(await reserveCandidate({ gh, sha: A }), { run: null, why: "candidate already has full proof" });
  assert.deepEqual(gh.writes, []);
});

test("#4336: a candidate proven by the hosted GUI leg and a passing measurement is not reserved again, at main's head or behind it", async () => {
  const r = trainRun(A, { event: "workflow_dispatch", ...ago(2 * WINDOW_MS) });
  // The release train: the GUI leg and the measurement on hosted Macs.
  const release = ({ perf = {}, proven = true } = {}) => jobsOf(r, "hosted", { perf, proven });
  const reserve = async (head, jobs, ownerGui) => {
    const gh = github({ trains: [r], jobs: { [r.id]: jobs }, head, green: head }), git = { ...line(head, A, G), ownerGui };
    const plan = await reserveCandidate({ gh, git, sha: A, now: NOW });
    assert.equal(plan.why === "candidate already has full proof", (await verify({ gh, git, sha: A })).ok, "the reservation and verify agree");
    return [plan, gh.writes];
  };
  const dispatch = [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: A, owner_gui: "true" } }]];
  for (const head of [A, B]) {
    const asked = [];
    assert.deepEqual(await reserve(head, release(), (sha) => { asked.push(sha); return []; }), [{ run: null, why: "candidate already has full proof" }, []]);
    assert.deepEqual(new Set(asked), new Set([A]), "the candidate's own partition decides, not main's");
    assert.deepEqual(await reserve(head, jobsOf(r, "owner"), undefined), [{ run: null, why: "candidate already has full proof" }, []], "an owner run needs no partition");
    const unproven = {
      "no measurement": [release().filter((j) => j.name !== POLICY.legs.find((l) => l.key === "perf").hostedFallback.job), () => []],
      "a failed measurement": [release({ perf: { conclusion: "failure" } }), () => []],
      "a skipped measurement": [release({ perf: { conclusion: "skipped" } }), () => []],
      "a GUI leg without proof": [release({ proven: false }), () => []],
      "a class left to the owner": [release(), () => ["KeyTests (second display)"]],
      "an unreadable partition": [release(), () => null],
      "no partition reader": [release(), undefined],
    };
    for (const [name, [jobs, ownerGui]] of Object.entries(unproven)) {
      const [plan, writes] = await reserve(head, jobs, ownerGui);
      if (head === A) assert.deepEqual([plan.dispatch, writes], [true, dispatch], name);
      else { assert.match(plan.why, /requires the current main head/, name); assert.deepEqual(writes, [], name); }
    }
  }
  // An older candidate's partition is readable only in a checkout with history.
  const { steps } = parseWorkflowYaml(read(".github/workflows/train-ok.yml")).doc.jobs.requeue;
  assert.equal(steps.find((s) => s.uses?.startsWith("actions/checkout@")).with["fetch-depth"], 0);
});

test("#3053: owner evidence is owed per release candidate, never per train", async () => {
  const r = trainRun(A, ago(3 * HOLD_MS)), entry = [r, "hosted", UNMEASURED];
  assert.deepEqual((await sweep([entry], { inventory: stock(1, 1) })).writes, [], "no incident and no recovery train");
  const issues = [issueBy("<!-- train-owner-deferred since=1 -->")];
  assert.deepEqual((await sweep([entry, [trainRun(B, ago(4 * HOLD_MS)), "hosted"]], { issues })).writes, ["/issues/7/comments", "/issues/7"], "it covers an older deferred train");
  const candidate = { event: "workflow_dispatch", head_branch: "main", conclusion: "success", created_at: new Date(NOW - 3600_000).toISOString(), display_title: "train-ok candidate " + A };
  // The reservation joined a running hosted train. Its completion opens the incident inside the admission window.
  const recent = { ...r, run_started_at: ago(HOLD_MS).run_started_at, updated_at: ago(0).updated_at };
  const gh = github({ trains: [recent], jobs: { [r.id]: jobsOf(recent, "hosted", UNMEASURED) } });
  assert.match((await reserveCandidate({ gh, sha: A, now: NOW })).why, /within the last three hours/);
  assert.deepEqual(gh.writes, []);
  const out = await sweep([[recent, "hosted", UNMEASURED]], { candidates: [candidate] });
  assert.deepEqual(out.writes, ["/labels", "/issues"]);
  const body = out.bodies[1].body;
  assert.match(body, /release candidate without owner evidence/);
  assert.match(body, /starts a new train with the performance measurement/);
  assert.deepEqual((await sweep([[recent, "hosted", { proven: true }]], { candidates: [candidate] })).writes, [], "a hosted measurement that passed leaves nothing owed");
  assert.ok(body.includes("gh workflow run train-ok.yml --ref main -f candidate_sha=" + A));
  assert.doesNotMatch(body, /gh workflow run train\.yml/);
  const verdict = judge(r, jobsOf(r, "hosted", UNMEASURED));
  assert.equal(reservationPlan({ runs: [r], sha: A, verdict, head: A }).dispatch, true);
  assert.match(reservationPlan({ runs: [r], sha: A, verdict, head: B }).why, /owner_gui=true/);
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
  assert.equal(reservationPlan({ runs: [r], sha: A, head: A, verdict: judge(r, jobsOf(r, "hosted")) }).dispatch, true);
  assert.equal(reservationPlan({ runs: [r], sha: A, head: A, verdict: judge(r, jobsOf(r, "owner")) }).why, "candidate already has full proof");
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
    const { r, jobs } = sameAttempt(), members = sharedMacMembers(CHECKS).map(([, leg]) => leg);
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
  const CHECKS = "hosted-mac-checks-v2", EVIDENCE = "hosted-mac-evidence-v3", members = (job) => sharedMacMembers(job).map(([, leg]) => leg);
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
const ago = (ms) => {
  const time = new Date(NOW - ms).toISOString();
  return { run_started_at: time, updated_at: time };
};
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
  const r = trainRun(A, { event: "workflow_dispatch", ...ago(WINDOW_MS) });
  const ok = await sweep([[r, "hosted"]], { inventory });
  assert.deepEqual([ok.writes, ok.bodies.at(-1)], [[...incident, D], { ref: "main", inputs: { expected_sha: A, owner_gui: "true" } }]);
  for (const age of [HOLD_MS, WINDOW_MS - 1]) {
    const recent = { ...r, run_started_at: ago(age).run_started_at };
    assert.deepEqual((await sweep([[recent, "hosted"]], { inventory })).writes, incident);
  }
  const rerun = { ...r, run_attempt: 2 };
  assert.deepEqual((await sweep([[r, "hosted"]], { inventory, onList: (n) => n === 2 ? [rerun] : undefined })).writes, incident);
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
  const run = trainRun(A, { event: "workflow_dispatch", run_attempt: 2, ...ago(WINDOW_MS) }), other = "hosted-desktop / app-smoke";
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
  assert.deepEqual([before.state, before.failed.map((f) => [f.key, f.cls])], ["fail", [["native", "infrastructure"]]], "#3250: the measurement is a report");
  assert.deepEqual(await retryAfter(t), ["all"]);
  assert.deepEqual(await retryAfter(t, { waiting: true }), ["all"], "also while a newer train waits");
  assert.deepEqual(await retryAfter(t, { switchOn: false }), [], "switch off: the leg would go back to the owner Mac");
  const second = { ...t.run, run_attempt: 2 };
  const passed = [hostedRun(t, NATIVE), hostedRun(t, PERF), { ...hostedRun(t, PERF), id: id++, name: "train-perf", conclusion: "skipped", runner_name: "" }];
  const after = judge(second, passed, t.jobs[0]);
  assert.deepEqual([after.state, after.deferred, after.failed], ["deferred", ["native"], []], "never full proof without the GUI leg's own");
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

test("#4149: a lost headless runner gets one hosted retry before publication", async () => {
  const key = "native-headless";
  const input = parseWorkflowYaml(read(".github/workflows/train.yml")).doc.jobs[key].with.fallback_attempt;
  const selection = new Function("github", "needs", "return " + input.slice(3, -2).replaceAll("needs.nongui-pool", 'needs["nongui-pool"]'));
  const route = (run_attempt) => selection({ run_attempt }, {
    "nongui-pool": { result: "success", outputs: { pool: "owner", attempt: String(run_attempt) } },
  });
  assert.equal(route(1), "1");
  assert.equal(route(2), "", "even a refreshed selection cannot send the retry to the owner");
  const lost = firstAttempt({ [key]: { conclusion: "cancelled", steps: steps([["Set up runner", "success"], ["Run actions/checkout@v4", "skipped"]]) } });
  const plan = (train) => redPlan({ green: G, records: [{ sha: A, train }], open: [] });
  const first = judge(lost.run, lost.jobs[0]);
  for (const conclusion of ["failure", "cancelled"]) {
    const interrupted = firstAttempt({ [key]: { conclusion, steps: steps([["Tests", "cancelled"]]) } });
    assert.equal(judge(interrupted.run, interrupted.jobs[0]).failed[0].cls, "infrastructure");
    const gh = github({ trains: [interrupted.run], jobs: { [interrupted.run.id]: interrupted.jobs[0] } });
    await publish({ gh, app: null, git: line(A, G), now: NOW });
    assert.equal(gh.writes.find(([, body]) => body.name === "train-ok")[1].conclusion, "neutral");
    assert.deepEqual(await retryAfter(interrupted), ["all"], conclusion);
    assert.deepEqual(await retryAfter({ run: interrupted.run, jobs: [interrupted.jobs[0], jobsOf({ ...interrupted.run, run_attempt: 2 }, "owner", {
      [key]: { ...HOSTED, labels: ["macos-latest"], conclusion: "failure", steps: [] },
    })] }), [], "acquisition recovery ends here, leaving the ordinary retry to runRed");
  }
  assert.equal(plan(first).rerun, lost.run.id);
  const second = { ...lost.run, run_attempt: 2, conclusion: "success" };
  const hosted = { ...HOSTED, labels: ["macos-latest"] };
  const retried = jobsOf(second, "owner", { [key]: hosted }).filter((j) => j.name === POLICY.legs.find((l) => l.key === key).job);
  const verdict = judge(second, retried, lost.jobs[0]);
  assert.equal(verdict.state, "pass");
  assert.equal(plan(verdict).rerun, null);
  const failed = judge({ ...second, conclusion: "failure" }, [{ ...retried[0], ...TESTED }], lost.jobs[0]);
  assert.equal(failed.state, "fail");
  assert.equal(failed.failed[0].cls, "product");
  const tested = firstAttempt({ [key]: TESTED });
  assert.equal(judge(tested.run, tested.jobs[0]).failed[0].cls, "product");
  assert.deepEqual(await retryAfter(tested), []);
  const cancelled = firstAttempt({ [key]: { ...TESTED, conclusion: "cancelled" } });
  assert.equal(judge(cancelled.run, cancelled.jobs[0]).failed[0].cls, "product");
  assert.deepEqual(await retryAfter(cancelled), []);
});

test("#3646: a failed owner step survives interruption and a proven hosted retry until an owner pass", () => {
  for (const conclusion of ["timed_out", "cancelled"]) {
    const t = firstAttempt({ native: { ...TESTED, conclusion } });
    const second = { ...t.run, run_attempt: 2 };
    const hosted = [hostedRun(t, NATIVE, { steps: [PROOF] }), hostedRun(t, PERF)];
    const verdict = judge(second, hosted, t.jobs[0]);
    assert.deepEqual(verdict.failed.map((f) => [f.key, f.cls]), [["native", "product"]], conclusion);
    const interrupted = jobsOf(t.run, "owner", { native: { conclusion, steps: [] } });
    assert.deepEqual(judge(second, hosted, interrupted).failed, [], "no failed step");
    const third = { ...t.run, run_attempt: 3 };
    assert.equal(judge(third, jobsOf(third, "owner"), [...t.jobs[0], ...hosted]).state, "pass");
  }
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
  // Every train falls back again. One sweep per window for two days, main does not move.
  const list = [[trainRun(A, { event: "workflow_dispatch", ...ago(WINDOW_MS) }), "hosted"]];
  let started = 0;
  for (let n = 0; n < 24; n++) {
    if (!(await sweep(list, { inventory, issues: [issueBy("<!-- train-owner-deferred since=1 -->")] })).dispatched) continue;
    started++;
    list.unshift([trainRun(A, { event: "workflow_dispatch", ...ago(WINDOW_MS) }), "hosted"]);
  }
  assert.equal(MAX_RECOVERIES, 2);
  assert.equal(started, MAX_RECOVERIES);
  // A new commit has no train yet. The cadence starts it once; a sweep never does.
  const jobs = Object.fromEntries(list.map(([r, mode]) => [r.id, jobsOf(r, mode)]));
  const gh = github({ trains: list.map(([r]) => r), jobs, head: B });
  assert.equal((await runOwnerEvidence({ gh, git: line(B, A, G), inventory, repo: "o/r", now: () => NOW })).dispatched, false);
});

// --- #3250 -------------------------------------------------------------------------------------------------------------
const FAILED_TEST = { conclusion: "failure", steps: [{ name: "Test", conclusion: "failure" }] };
test("#3250: an owner perf failure with everything else passed keeps train-ok and green, and a public release refuses it", async () => {
  const r = trainRun(A, { conclusion: "failure" }), jobs = jobsOf(r, "owner", { perf: FAILED_TEST });
  const gh = github({ trains: [r], jobs: { [r.id]: jobs } });
  // The gates App may move green: the ref's rules are in force.
  const get = gh.get, refs = [];
  gh.get = async (path) => (path === "/rules/branches/green" ? GREEN_RULES.map((type) => ({ type, ruleset_id: 1 })) : path === "/rulesets/1" ? { enforcement: "active" } : get(path));
  const app = { patch: async (path, body) => { refs.push([path, body.sha]); } };
  let summary = "";
  const out = await publish({ gh, app, git: line(A, G), now: NOW, summary: (text) => { summary = text; } });
  assert.deepEqual([out.next, refs], [A, [["/git/refs/heads/green", A]]], "green moves");
  const check = gh.writes.find(([path, body]) => path === "/check-runs" && body.name === "train-ok")[1];
  assert.equal(check.conclusion, "success");
  assert.match(check.output.title, /perf failed \(report\)/);
  for (const text of [check.output.summary, summary]) assert.match(text, /Failed measurement \(a report: it fails no train\):\n- perf: failure on /);
  assert.match(check.output.summary, /measurement FAILED in attempt 1/);
  const release = await verify({ gh, git: line(A, G), sha: A });
  assert.deepEqual([release.ok, release.train.state], [false, "pass"]);
  const text = owedText(release, { sha: A });
  assert.match(text, /- perf: .*measurement FAILED/);
  assert.ok(!text.includes("NOT RUN"), "it ran");
  assert.ok(text.includes("gh workflow run train.yml --ref main -f owner_gui=true -f expected_sha=" + A), text);
  const outcome = classifyOutcome({ run: { ...r, created_at: "2026-12-21T10:00:00Z" }, verdict: judge(r, jobs), jobs, notes: new Map() });
  assert.deepEqual([outcome.outcome, outcome.failures], ["success", []]);
});

test("#3250: the refusal of a public release names owner_gui; a passing measurement at the commit, hosted or on the owner Mac, lifts it", async () => {
  const r = trainRun(A), check = async (mode, over = { proven: true }) => verify({ gh: github({ trains: [r], jobs: { [r.id]: jobsOf(r, mode, over) } }), git: line(A, G), sha: A });
  const hosted = await check("hosted", UNMEASURED);
  assert.equal(hosted.ok, false);
  assert.match(owedText(hosted, { sha: A }), /- NOT RUN perf: [\s\S]*-f owner_gui=true/);
  assert.ok(!owedText(hosted, { sha: A, allowOwed: true }).includes("owner_gui"));
  for (const mode of ["hosted", "owner"]) assert.equal((await check(mode)).ok, true, mode);
});

test("#3646: a newer passing train at the same commit leaves the earlier failed measurement reportable", async () => {
  const failed = trainRun(A, { conclusion: "failure" });
  const passed = trainRun(A);
  const out = await sweep([[passed, "owner"], [failed, "owner", { perf: FAILED_TEST }]]);
  assert.deepEqual(out.writes, ["/labels", "/issues"]);
  assert.match(out.bodies[1].body, new RegExp("train-report-failed run=" + failed.id + " attempt=1"));
});

test("#3250: a failed measurement opens one issue, updates it for a newer failure and leaves a closed one closed", async () => {
  const tell = async (issues, { run = trainRun(A), perf = FAILED_TEST } = {}) => {
    const writes = [];
    const gh = { all: async () => issues, post: async (path, body) => { writes.push(["post", path, body]); }, patch: async (path, body) => { writes.push(["patch", path, body]); } };
    await tellReports({ gh, order: [A], trains: [run], judge: async () => ({ train: judge(run, jobsOf(run, "owner", { perf })) }), repo: "o/r" });
    return writes;
  };
  const run = trainRun(A), created = await tell([], { run });
  assert.deepEqual(created.map(([method, path]) => [method, path]), [["post", "/labels"], ["post", "/issues"]]);
  const issue = issueBy(created[1][2].body);
  assert.match(issue.body, /- perf: failure on /);
  assert.deepEqual(await tell([issue], { run }), [], "told once");
  assert.deepEqual(await tell([{ ...issue, state: "closed" }], { run }), [], "closed stays closed");
  const newer = trainRun(A, { id: run.id + 1 });
  assert.deepEqual((await tell([{ ...issue, state: "open" }], { run: newer })).map(([method, path]) => [method, path]), [["patch", "/issues/" + issue.number]]);
  assert.deepEqual(await tell([], { perf: {} }), [], "a pass tells nothing");
});

test("#3250: a GUI test that failed on the owner Mac in a train from before #4336 gets the usual rerun", async () => {
  const r = trainRun(A, { conclusion: "failure" }), jobs = jobsOf(r, "owner", { native: FAILED_TEST });
  const gh = github({ trains: [r], jobs: { [r.id]: jobs } }), { all } = gh;
  gh.all = async (path, ...rest) => (path.startsWith("/issues?") ? [] : all(path, ...rest));
  gh.pages = async (path, key) => ({ items: key === "workflow_runs" ? [r] : jobs, complete: true });
  await runRed({ gh, tools: line(A, G), incidentOn: true, revertOn: false });
  assert.deepEqual(gh.writes.map(([path]) => path), [`/actions/runs/${r.id}/rerun-failed-jobs`]);
});

// --- workflow wiring ---------------------------------------------------------------------------------------------------
// Evaluates a workflow expression for one set of inputs and every former answer of the pool choice.
function evaluate(expression, { MAC_POOL_INVENTORY, pool, result, attempt, owner_gui, u11 }) {
  const needs = { plan: { result: "success", outputs: {} }, "release-inputs": { result: "success" },
    "gui-pool": { result, outputs: { pool, attempt } }, "hosted-u11-native": { result: u11 } };
  const js = String(expression).replace(/^\$\{\{|\}\}$/g, "").replace(/needs\.([a-z-]+)/g, 'needs["$1"]');
  return new Function("needs", "vars", "github", "inputs", "cancelled", "return " + js)(needs, { MAC_POOL_INVENTORY }, { run_attempt: "2" }, { owner_gui }, () => false);
}

test("#3250, #4336: every train runs the hosted GUI leg; owner_gui adds only the measurement, on a hosted Mac too", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  assert.equal(jobs["gui-inventory"], undefined);
  assert.equal(jobs["gui-pool"], undefined);
  assert.deepEqual(jobs.native.needs, ["plan", "release-inputs", "hosted-u11-native"]);
  assert.equal(jobs["native-owner"], undefined);
  assert.deepEqual(Object.keys(jobs).filter((name) => JSON.stringify([jobs[name].if, jobs[name].with, jobs[name].steps]).includes("inputs.owner_gui")), ["plan", "perf"]);
  assert.deepEqual(Object.keys(jobs).filter((name) => ["native", "native-owner-gui"].includes(jobs[name].with?.task)), [], "no GUI test leg asks for the owner GUI Mac");
  assert.deepEqual(jobs.perf.with, { task: "perf", os: "macos-15" });
  assert.deepEqual(jobs.perf.needs, ["plan", "release-inputs"]);
  for (const name of ["native", "perf"]) {
    assert.ok(jobs["start-train-ok"].needs.includes(name));
    assert.ok(jobs[name].if.startsWith("${{ !cancelled() && needs.plan.result == 'success' && needs.release-inputs.result == 'success'"), name);
    assert.doesNotMatch(JSON.stringify([jobs[name].if, jobs[name].with]), /gui-pool|gui-inventory|MAC_POOL_INVENTORY/, name);
  }
  const marker = jobs.plan.steps.find((s) => s.name === POLICY.legs.find((l) => l.key === "perf").ordinaryPlanStep);
  const route = (state) => {
    const { native } = jobs;
    assert.equal(evaluate(native.if, state), true);
    assert.equal(native.name, "train-native");
    assert.equal(native.uses, jobs.perf.uses);
    assert.equal(native.with.gui_classes, "full");
    return { task: native.with.task, os: native.with.os, perf: !!evaluate(jobs.perf.if, state), ordinary: !!evaluate(marker.if, state) };
  };
  const hosted = { task: "native-hosted-gui", os: "macos-15", perf: false, ordinary: true };
  const release = { ...hosted, perf: true, ordinary: false };
  // Every former answer: owner, hosted, empty and failed, with the switch off and on, in a first attempt and a rerun.
  for (const MAC_POOL_INVENTORY of [undefined, "", "off", "on"]) for (const [pool, result] of [["owner", "success"], ["hosted", "success"], ["", "success"], ["", "failure"], ["", "skipped"]])
    for (const attempt of ["1", "2"]) {
      for (const u11 of ["success", "failure", "cancelled", "skipped"]) {
        const state = { MAC_POOL_INVENTORY, pool, result, attempt, u11 };
        assert.deepEqual(route({ ...state, owner_gui: false }), hosted, JSON.stringify(state));
        assert.deepEqual(route({ ...state, owner_gui: true }), release, JSON.stringify(state));
      }
    }
  const r = trainRun(A);
  assert.equal(judge(r, jobsOf(r, "owner")).state, "pass", "a train from before #4336 that ran both legs on the owner Mac is still full proof");
  assert.equal(judge(r, jobsOf(r, "hosted", { proven: true })).state, "pass", "a proven hosted train passes");
});

test("#4336: a release train needs the proven hosted GUI leg and a passing measurement, both on hosted Macs", async () => {
  const [native, perf] = ["native", "perf"].map((key) => POLICY.legs.find((l) => l.key === key));
  const plan = { steps: [{ name: perf.ordinaryPlanStep, conclusion: "skipped" }] };
  const check = async (change = (jobs) => jobs, over = {}) => {
    const r = trainRun(A, { event: "workflow_dispatch" });
    const jobs = change(jobsOf(r, "hosted", { proven: true, plan, ...over }));
    return verify({ gh: github({ trains: [r], jobs: { [r.id]: jobs }, green: A }), git: line(A, G), sha: A });
  };
  const without = (name) => (jobs) => jobs.filter((j) => j.name !== name);
  const passed = await check();
  assert.deepEqual([passed.ok, passed.owed, passed.train.state], [true, [], "pass"]);
  assert.deepEqual(passed.train.train.legs.filter((l) => ["native", "perf"].includes(l.key)).map((l) => [l.key, l.conclusion, l.runner.split(" [")[0]]),
    [["native", "success", HOSTED.runner_name], ["perf", "success", HOSTED.runner_name]]);
  const missing = (key) => [["fail"], [[key, "missing"]]], refusals = {
    "measurement missing": [await check(without(perf.hostedFallback.job)), ...missing("perf")],
    "measurement skipped": [await check(undefined, { perf: { conclusion: "skipped", runner_name: "" } }), ...missing("perf")],
    "measurement of another commit": [await check(undefined, { perf: { head_sha: B } }), ["fail"], [["perf", "infrastructure"]]],
    "measurement on an owner Mac under the hosted name": [await check(undefined, { perf: OWNER }), ["fail"], [["perf", "infrastructure"]]],
    "measurement on another hosted image": [await check(undefined, { perf: { labels: ["macos-latest"] } }), ["fail"], [["perf", "infrastructure"]]],
    "measurement on a hosted Mac under the owner Mac's name": [await check(undefined, { perf: { name: perf.job } }), ["fail"], [["perf", "infrastructure"]]],
    "GUI leg missing": [await check(without(native.hostedFallback.job)), ...missing("native")],
    "GUI leg skipped": [await check(undefined, { native: { conclusion: "skipped", runner_name: "" } }), ...missing("native")],
    "GUI leg failed": [await check(undefined, { native: FAILED_TEST }), ["fail"], [["native", "product"]]],
    "GUI leg cancelled": [await check(undefined, { native: { conclusion: "cancelled" } }), ["fail"], [["native", "infrastructure"]]],
    "GUI leg without its proof step": [await check(undefined, { proven: false }), ["deferred"], []],
  };
  for (const [name, [result, [state], failed]] of Object.entries(refusals)) {
    assert.equal(result.ok, false, name);
    assert.deepEqual([result.train.state, result.train.train.failed.map((f) => [f.key, f.cls])], [state, failed], name);
  }
  // The measurement is a report: a failure keeps the train green, but the release stays refused.
  for (const over of [FAILED_TEST, { conclusion: "timed_out" }, { conclusion: "cancelled" }]) {
    const result = await check(undefined, { perf: over });
    assert.deepEqual([result.ok, result.train.state], [false, "pass"], over.conclusion);
    assert.match(result.owed.join("\n"), /^perf: the WP-17 performance budgets[^\n]*$/, over.conclusion);
  }
});

test("daily prepares the private draft before requesting performance and still requires full publication proof", async () => {
  const daily = parseWorkflowYaml(read(".github/workflows/daily-candidate.yml")).doc;
  const release = parseWorkflowYaml(read(".github/workflows/macos-release.yml")).doc;
  const train = parseWorkflowYaml(read(".github/workflows/train.yml")).doc;
  const git = line(A, G);
  const ordinary = trainRun(A, { event: "workflow_dispatch", created_at: new Date(NOW - 2 * WINDOW_MS).toISOString() });
  const marker = { name: POLICY.legs.find(l => l.key === "perf").ordinaryPlanStep, conclusion: "success" };
  const jobs = { [ordinary.id]: jobsOf(ordinary, "hosted", { proven: true, plan: { steps: [marker] } })
    .filter(job => !job.name.startsWith("train-perf")) };
  const trains = [ordinary];
  const gh = github({ trains, jobs, green: A });
  const walk = { ...trainRun(A), id: 77, path: ".github/workflows/test-build-walkthrough.yml",
    event: "workflow_dispatch", display_title: "Test build walkthrough " + A };
  const get = gh.get;
  gh.get = async path => path === "/actions/runs/77" ? walk :
    path.startsWith("/actions/workflows/test-build-walkthrough.yml/runs?") ? { workflow_runs: [] } : get(path);
  const day = async (packaged = null) => {
    const evidence = await trainEvidence(gh, A, {}, git);
    const state = { ...evidence, sha: A, history: [A, G], ready: null, packaged, base: G, deliveries: [] };
    const plan = await planCandidate(gh, state, { git, changed: base => base === A ? [] : [A] });
    return { plan, state };
  };
  const first = await day();
  assert.deepEqual(first.plan, { sha: A, walk: "" });
  jobs[walk.id] = ["walkthrough (synthetic)", "notch-geometry"].map(name => ({ ...walk, name, run_id: walk.id, runner_name: "hosted" }));
  assert.equal(await proofFor(gh, A, "77", git), null);
  assert.equal(await proofFor(gh, A, "77", git, true), ordinary.id + "-1.77-1");
  assert.equal(await proofFor(gh, A, "", git, true), null);
  assert.equal((await verify({ gh, git, sha: A })).ok, false);
  const afterDelivery = await day({ sha: A });
  assert.deepEqual(afterDelivery.plan, { request: A, ordinary: ordinary.id + "-1" });
  assert.equal(daily.jobs.request.if, "${{ needs.plan.outputs.request != '' }}");
  assert.equal(daily.jobs.dispatch.if, "${{ needs.plan.outputs.sha != '' }}");
  assert.ok(daily.jobs.record.needs.includes("request"));
  const request = () => requestProof(gh, afterDelivery.plan.request, afterDelivery.plan.ordinary, git);
  assert.equal((await request()).dispatch, true);
  assert.deepEqual(gh.writes, [["/actions/workflows/train.yml/dispatches",
    { ref: "main", inputs: { expected_sha: A, owner_gui: "true" } }]]);
  assert.match(train.jobs.perf.if, /inputs.owner_gui/);
  const full = trainRun(A, { event: "workflow_dispatch", status: "in_progress", conclusion: null });
  trains.unshift(full);
  jobs[full.id] = jobsOf(full, "hosted", { proven: true });
  assert.deepEqual((await day()).plan, {});
  assert.equal((await request()).dispatch, undefined);
  assert.equal(gh.writes.length, 1);
  Object.assign(full, { status: "completed", conclusion: "failure" });
  const perf = jobs[full.id].find(job => job.name.startsWith("train-perf /"));
  perf.conclusion = "failure";
  const red = await day();
  assert.deepEqual(red.plan, { sha: A, walk: "" });
  assert.equal(await proofFor(gh, A, "77", git), null);
  assert.equal(await proofFor(gh, A, "77", git, true), full.id + "-1.77-1");
  assert.equal((await verify({ gh, git, sha: A })).ok, false);
  const other = jobs[full.id].find(job => job.name === U11);
  const original = { ...other };
  Object.assign(other, FAILED_TEST);
  assert.equal(await proofFor(gh, A, "77", git, true), null);
  assert.deepEqual((await day()).plan, {});
  Object.assign(other, original);
  const report = record(red.state, NOW);
  assert.equal(report.name, "readiness-none");
  assert.equal(report.data.candidate, null);
  assert.match(report.summary, /measurement FAILED/);
  assert.equal(gh.writes.length, 1);
  full.conclusion = perf.conclusion = "success";
  const next = await day();
  assert.deepEqual(next.plan, { sha: A, walk: "" });
  const proof = await proofFor(gh, next.plan.sha, "77", git);
  assert.equal(proof, full.id + "-1.77-1");
  const delivery = spawnSync("bash", ["-c", 'gh() { echo "$@" >&2; echo 79; }\n' + daily.jobs.delivery.steps[0].run], {
    encoding: "utf8", env: { SHA: A, WALK: "77", PROOF: proof, VERSION: daily.env.VERSION,
      GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_OUTPUT: "/dev/null" },
  });
  assert.equal(delivery.status, 0, delivery.stderr);
  assert.ok(delivery.stderr.includes("inputs[expected_sha]=" + A));
  assert.ok(delivery.stderr.includes("inputs[daily_proof]=" + proof));
  assert.equal(release.jobs.sign.environment, "macos-release");
  assert.deepEqual(release.jobs.sign.needs, ["candidate", "build"]);
  assert.equal(gh.writes.length, 1);
});

// First-parent history D, C, B, A, G with app changes up to A only. An ordinary train moves green and the head of main.
function dailyWorld() {
  const history = [D, C, B, A, G], git = line(...history);
  const trains = [], jobs = {}, deliveries = [], runs = new Map();
  const version = "1.0.0-beta.8";
  const marker = { name: POLICY.legs.find(l => l.key === "perf").ordinaryPlanStep, conclusion: "success" };
  let green;
  const train = (sha, over = {}, legs = { proven: true }) => {
    const run = trainRun(sha, { event: "workflow_dispatch", created_at: new Date(NOW - 2 * WINDOW_MS).toISOString(), ...over });
    trains.unshift(run);
    jobs[run.id] = jobsOf(run, "hosted", legs);
    return run;
  };
  const ordinary = sha => {
    const run = train(sha, {}, { proven: true, plan: { steps: [marker] } });
    jobs[run.id] = jobs[run.id].filter(job => !job.name.startsWith("train-perf"));
    green = sha;
    return run;
  };
  ordinary(A);
  const gh = github({ trains, jobs });
  const get = gh.get;
  gh.get = path => {
    if (path.startsWith("/git/ref/heads/")) return { object: { sha: green } };
    if (path.startsWith("/actions/workflows/test-build-walkthrough.yml/")) return { workflow_runs: [] };
    return runs.get(path) ?? get(path);
  };
  gh.runJobs = async run => jobs[run.id];
  const deliver = async ({ sha }, privateDraft) => {
    const walk = trainRun(sha, { path: ".github/workflows/test-build-walkthrough.yml",
      event: "workflow_dispatch", display_title: "Test build walkthrough " + sha });
    runs.set("/actions/runs/" + walk.id, walk);
    jobs[walk.id] = ["walkthrough (synthetic)", "notch-geometry"].map(name => ({ ...walk, ...HOSTED, name, run_id: walk.id }));
    const proof = await proofFor(gh, sha, String(walk.id), git, privateDraft);
    assert.ok(proof);
    const run = trainRun(sha, { path: ".github/workflows/macos-release.yml", event: "workflow_dispatch",
      display_title: "Daily candidate " + sha + " " + version + " " + proof });
    runs.set("/actions/runs/" + run.id, run);
    jobs[run.id] = [{ ...run, ...HOSTED, run_id: run.id, name: "sign", steps: [
      { name: "Deliver the signed release candidate to a private draft (owner only)", status: "completed", conclusion: "success" },
    ] }];
    deliveries.unshift({ run, sha, version, proof });
  };
  const day = async (env = {}) => {
    const options = { git, checkTree: () => [] };
    const ready = await candidate(gh, deliveries, options);
    const packaged = await candidate(gh, deliveries, { ...options, privateDraft: true });
    const state = { ...await trainEvidence(gh, green, env, git), sha: green, history, ready, packaged, base: G, deliveries };
    const plan = await planCandidate(gh, state, { git, changed: base => base === G ? [A] : [] });
    return { plan, ready, packaged };
  };
  const privateDraft = async () => {
    const first = await day();
    assert.deepEqual(first.plan, { sha: A, walk: "" });
    await deliver(first.plan, true);
  };
  const request = plan => requestProof(gh, plan.request, plan.ordinary, git);
  return { gh, git, train, ordinary, deliver, day, privateDraft, request };
}
const requested = sha => ["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: sha, owner_gui: "true" } }];

test("#4378: a process-only merge after private delivery reaches full readiness and then stays idle", async () => {
  const world = dailyWorld(), { gh, day } = world;
  await world.privateDraft();
  const next = world.ordinary(B);
  const recovery = await day();
  assert.equal(recovery.packaged.sha, A);
  assert.equal(recovery.ready, null);
  assert.deepEqual(recovery.plan, { request: B, ordinary: next.id + "-1" });
  assert.equal((await world.request(recovery.plan)).dispatch, true);
  assert.deepEqual(gh.writes, [requested(B)]);
  const full = world.train(B, { status: "in_progress", conclusion: null });
  assert.deepEqual((await day()).plan, {});
  Object.assign(full, { status: "completed", conclusion: "success" });
  const proven = await day();
  assert.deepEqual(proven.plan, { sha: B, walk: "" });
  await world.deliver(proven.plan, false);
  assert.equal((await day()).ready.sha, B);
  assert.deepEqual((await day()).plan, {});
  world.ordinary(C);
  assert.deepEqual((await day()).plan, {});
});

test("#4378: a complete train is prepared at its own commit after green moved on by process-only merges", async () => {
  for (const later of [[C], [C, D]]) {
    const world = dailyWorld(), { gh, day } = world;
    await world.privateDraft();
    world.ordinary(B);
    await world.request((await day()).plan);
    world.train(B);
    later.forEach(world.ordinary);
    assert.deepEqual((await day({ RELEASE_STOP: "on" })).plan, {}, "open release work still holds the candidate");
    const proven = await day();
    assert.deepEqual(proven.plan, { sha: B, walk: "" }, later.length + " later commits");
    await world.deliver(proven.plan, false);
    const done = await day();
    assert.deepEqual([done.ready.sha, done.packaged.sha, done.plan], [B, B, {}]);
    assert.deepEqual((await day()).plan, {});
    assert.deepEqual(gh.writes, [requested(B)]);
  }
});

test("#4378: the newest complete train from the private draft to green is the one prepared", async () => {
  const world = dailyWorld();
  await world.privateDraft();
  world.ordinary(B);
  world.train(B);
  world.ordinary(C);
  world.train(C);
  world.ordinary(D);
  assert.deepEqual((await world.day()).plan, { sha: C, walk: "" });
});

test("#4378: a complete train at the packaged commit itself is prepared after green moved on", async () => {
  const world = dailyWorld(), { gh, day } = world;
  await world.privateDraft();
  const after = await day();
  assert.equal(after.plan.request, A);
  await world.request(after.plan);
  const full = world.train(A, { status: "in_progress", conclusion: null });
  assert.deepEqual((await day()).plan, {});
  Object.assign(full, { status: "completed", conclusion: "success" });
  world.ordinary(C);
  const proven = await day();
  assert.equal(proven.packaged.sha, A, "the newer train does not undo the delivery");
  assert.deepEqual(proven.plan, { sha: A, walk: "" });
  await world.deliver(proven.plan, false);
  const done = await day();
  assert.deepEqual([done.ready.sha, done.plan], [A, {}]);
  assert.deepEqual(gh.writes, [requested(A)]);
});

test("#4378: a running train before green holds the request, also when the train status cannot be read", async () => {
  const world = dailyWorld(), { gh, day } = world;
  await world.privateDraft();
  world.ordinary(B);
  world.train(B, { status: "in_progress", conclusion: null });
  world.ordinary(C);
  assert.deepEqual((await day()).plan, {});
  const all = gh.all;
  gh.all = async (path, ...rest) => {
    if (path.includes("&status=")) throw new Error("HTTP 500");
    return all(path, ...rest);
  };
  assert.deepEqual((await day()).plan, {});
  assert.deepEqual(gh.writes, []);
});

test("#4378: a failed full train allows one new request", async () => {
  const failures = { leg: job => job.name === U11, measurement: job => job.name.startsWith("train-perf /") };
  for (const [name, fail] of Object.entries(failures)) {
    for (const head of [B, C]) {
      const world = dailyWorld(), { gh, day } = world;
      await world.privateDraft();
      world.ordinary(B);
      const failed = world.train(B, { conclusion: "failure" });
      Object.assign((await gh.runJobs(failed)).find(fail), FAILED_TEST);
      const latest = head === B ? failed : world.ordinary(C);
      const retry = await day();
      assert.deepEqual(retry.plan, { request: head, ordinary: latest.id + "-1" }, name + " at " + head[0]);
      assert.equal((await world.request(retry.plan)).dispatch, true);
      world.train(head, { status: "in_progress", conclusion: null });
      assert.deepEqual((await day()).plan, {});
      assert.deepEqual(gh.writes, [requested(head)]);
    }
  }
});

test("#3757: only the ordinary plan excuses the absent report and the release still needs the measurement", async () => {
  const r = trainRun(A, { event: "workflow_dispatch" });
  const marker = { name: "Ordinary train skips hosted performance", conclusion: "success" };
  const records = (mode, step) => jobsOf(r, mode, { proven: true, plan: { steps: [step] } })
    .filter((j) => !j.name.startsWith("train-perf") || j.conclusion === "skipped");
  const ordinary = records("hosted", marker);
  for (const steps of [[], [marker, marker], null]) {
    const invalid = ordinary.map((j) => j.name === "plan" ? { ...j, steps } : j);
    assert.equal(judge(r, invalid).state, "fail");
  }
  const verdict = judge(r, ordinary);
  assert.deepEqual([verdict.state, verdict.deferred, verdict.reports], ["pass", ["native", "perf"], []]);
  const gh = github({ trains: [r], jobs: { [r.id]: ordinary } });
  const release = await verify({ gh, git: line(A, G), sha: A });
  assert.equal(release.ok, false);
  assert.match(owedText(release, { sha: A }), /- NOT RUN perf: .*performance budgets/);
  const retry = { ...r, run_attempt: 2 };
  const u11 = ordinary.find((j) => j.name === U11);
  assert.equal(judge(retry, [{ ...u11, run_attempt: 2 }], ordinary).state, "pass");
  for (const step of [{ ...marker, conclusion: "skipped" }, { name: "Record the train commit", conclusion: "success" }]) {
    for (const mode of ["hosted", "owner"]) {
      assert.deepEqual(judge(r, records(mode, step)).failed.map((f) => [f.key, f.cls]), [["perf", "missing"]]);
    }
  }
  assert.equal(judge(r, records("owner", marker)).state, "fail", "owner native cannot excuse missing perf");
  const owner = jobsOf(r, "owner", { plan: { steps: [{ ...marker, conclusion: "skipped" }] } });
  assert.deepEqual([judge(r, owner).state, judge(r, owner).deferred], ["pass", []]);
  const skipped = owner.map((j) => j.name === "train-perf / perf (macos-latest)" ? { ...j, conclusion: "skipped" } : j);
  assert.equal(judge(r, skipped).state, "fail");
  const replaceU11 = (job) => ordinary.map((j) => j === u11 ? job : j);
  const failed = judge({ ...r, conclusion: "failure" }, replaceU11({ ...u11, ...FAILED_TEST }));
  assert.deepEqual([failed.state, failed.failed.map((f) => f.cls)], ["fail", ["product"]]);
  const miss = trainVerdict({ run: { ...r, conclusion: "failure" }, jobs: replaceU11(missed(u11)), sha: A,
    capacity: { notes: new Set([u11.id]), tasks: new Set() } });
  assert.deepEqual([miss.state, miss.failed.map((f) => f.cls)], ["unverified", ["not-acquired"]]);
});

test("#3757: the manual desktop measurement remains available alongside train proof", () => {
  const desktop = parseWorkflowYaml(read(".github/workflows/desktop.yml")).doc;
  assert.equal(desktop.on.workflow_dispatch.inputs.perf.type, "boolean");
  assert.equal(desktop.jobs.perf.if, "${{ github.event_name == 'workflow_dispatch' && inputs.perf }}");
  assert.equal(desktop.jobs.perf["runs-on"], "macos-15");
  const harness = desktop.jobs.perf.steps.map((s) => s.run).join("\n");
  assert.match(harness, /testWP17CockpitMeasurement.*passed/);
  assert.match(harness, /perf_report\.py --dir/);
  assert.doesNotMatch(read(".github/workflows/daily-candidate.yml"), /desktop.yml\/dispatches/);
});

test("#2507: the sweep runs the obligation check with the workflow token only", () => {
  const { jobs } = parseWorkflowYaml(read(".github/workflows/mac-compile-sweep.yml")).doc;
  const job = jobs["owner-evidence"];
  assert.deepEqual(job.permissions, { contents: "read", checks: "read", actions: "write", issues: "write" });
  assert.equal(job.environment, undefined);
  assert.deepEqual(job.steps.at(-1).env, { RUNNER_INVENTORY: "${{ needs.gui-inventory.outputs.inventory }}", INVENTORY_SWITCH: "${{ vars.MAC_POOL_INVENTORY }}", GITHUB_TOKEN: "${{ github.token }}" });
  assert.match(job.if, /^\$\{\{ !cancelled\(\) && .*github\.ref == 'refs\/heads\/main' && vars\.MAIN_TRAIN == 'on' \}\}$/);
});
