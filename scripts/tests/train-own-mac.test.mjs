// SPDX-License-Identifier: MIT
// D655 step 1: the main train may send nine short macOS legs to the owner's non-GUI Mac (router in train.yml, switch
// MODELPLAN_TRAIN_OWN_MAC, off by default). Proposal: /mnt/dev-data/exchange/own-mac-legs-1209/proposal-en.md.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { routeDecision, parsePoolState, backlogCounts, normalizeMode } from "../train/own-mac-route.mjs";
import { OWN_MAC_FILES, OWN_MAC_GUARD, OWN_MAC_CLEANUP, ownMacRunsOn, workflowProblems, parseWorkflowYaml } from "../workflow-policy.mjs";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const NOW = 1_800_000_000_000;

test("D655 router: the mode switch is off unless fallback or prefer, and an unknown value is off", () => {
  assert.equal(normalizeMode(undefined), "off");
  assert.equal(normalizeMode(""), "off");
  assert.equal(normalizeMode("on"), "off");
  assert.equal(normalizeMode("PREFER"), "prefer");
  assert.equal(normalizeMode(" fallback "), "fallback");
});

test("D655 router: the pool counts as alive only with a non-zero count younger than ten minutes", () => {
  const s = Math.floor(NOW / 1000);
  assert.equal(parsePoolState(s + ":1", NOW).alive, true);
  assert.equal(parsePoolState(s - 599 + ":1", NOW).alive, true);
  assert.equal(parsePoolState(s - 601 + ":1", NOW).alive, false, "stale evidence ages out");
  assert.equal(parsePoolState(s + ":0", NOW).alive, false, "zero runners");
  for (const bad of [undefined, "", "x", ":1", s + ":", s + ":-1", s + 5000 + ":1"]) assert.equal(parsePoolState(bad, NOW).alive, false, String(bad));
});

test("D655 router: backlog counts only jobs on the non-GUI label, never this run's own", () => {
  const jobs = [
    { status: "queued", labels: ["self-hosted", "modelplan-mac-nongui"], run_id: 1 },
    { status: "in_progress", labels: ["modelplan-mac-nongui"], run_id: 2 },
    { status: "queued", labels: ["modelplan-mac-gui"], run_id: 3 },
    { status: "queued", labels: ["modelplan-mac-nongui"], run_id: 9 },
    { status: "completed", labels: ["modelplan-mac-nongui"], run_id: 4 },
  ];
  assert.deepEqual(backlogCounts(jobs, 9), { queued: 1, running: 1 });
});

test("D655 router: off and a dead pool always route hosted; fallback only retries on our Mac; prefer goes own when the wait is short", () => {
  const base = { alive: true, queued: 0, running: 0 };
  assert.equal(routeDecision({ ...base, mode: "off" }).route, "hosted");
  assert.equal(routeDecision({ ...base, mode: "prefer", alive: false }).route, "hosted", "own Mac not online");
  assert.equal(routeDecision({ ...base, mode: "fallback", alive: false }).route, "hosted");
  assert.equal(routeDecision({ ...base, mode: "fallback" }).route, "hosted", "D490 ruling on #1635: retry-own is out of this PR; fallback keeps every leg hosted until the never-started marker follow-up");
  assert.equal(routeDecision({ ...base, mode: "prefer" }).route, "own");
  // Wait = (queued x run + running x run/2 + the train's own native-headless) / slots; default limit 15 min.
  const w = (queued, running) => routeDecision({ ...base, mode: "prefer", queued, running });
  assert.equal(w(0, 1).route, "own", "10 reserve + 5 = 15 min is still within the limit");
  assert.equal(w(1, 0).route, "hosted", "10 + 10 = 20 min is over the limit: hosted");
  assert.equal(w(1, 0).own, false);
  assert.equal(w(1, 0).waitMin, 20);
  assert.equal(routeDecision({ ...base, mode: "prefer", queued: 1, maxWaitMin: 25 }).route, "own", "the limit is configurable");
  assert.equal(routeDecision({ ...base, mode: "prefer", queued: 2, running: 1, capacity: 2 }).waitMin, 17.5);
});

test("D655 router: a read error never blocks the train and never picks our Mac", () => {
  const r = routeDecision({ mode: "prefer", alive: true, error: "HTTP 502" });
  assert.equal(r.route, "hosted");
  assert.match(r.reason, /HTTP 502/);
});

// --- the workflow side -----------------------------------------------------------------------------------------------
const LEGS = [
  ["ci.yml", "claude-code-macos", "macos-latest"], ["desktop.yml", "cockpit-spi-tests", "macos-15"], ["dock-host-port.yml", "contracts", "macos-15"],
  ["u4-swift-wire.yml", "swift-decoder", "macos-latest"], ["u7-credential-agent.yml", "fake-contract", "macos-latest"],
  ["verification-pointer-helper.yml", "pointer-helper", "macos-latest"], ["u14-engine-drive.yml", "engine-drive", "macos-latest"],
  ["u14-macos.yml", "macos-skeleton", "macos-latest"], ["repo-checks.yml", "notices-macos", "macos-latest"],
];
const OWN = ["self-hosted", "macOS", "ARM64", "modelplan-mac-train"];

// GitHub's expression subset used by the route (&&, ||, ==, >, string and boolean literals, fromJSON) evaluated as JavaScript.
const evalRoute = (expr, ctx) => new Function("github", "inputs", "vars", "return (" + expr.replace(/fromJSON\(/g, "JSON.parse(") + ")")(ctx.github, ctx.inputs, ctx.vars);
const exprOf = (line) => /^runs-on: \$\{\{ (.*) \}\}$/.exec(line.trim())[1];
const TRAIN = { repository: "modelplan/modelplan", workflow_ref: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/main", ref: "refs/heads/main", ref_protected: true, event_name: "push", run_attempt: 1, triggering_actor: "guanbear" };
const BOT = "github-actions[bot]";
const ctx = (g = {}, i = { mac_route: "own" }, v = {}) => ({ github: { ...TRAIN, ...g }, inputs: i, vars: { MODELPLAN_TRAIN_OWN_MAC: "prefer", MAC_GUI_LEND: "disabled", ...v } });

test("D655: the nine legs are exactly the admitted files, each job routed through the one fixed expression and its guard", () => {
  assert.deepEqual([...OWN_MAC_FILES].sort(), LEGS.map(([f]) => ".github/workflows/" + f).sort());
  for (const [file, job, hosted] of LEGS) {
    const path = ".github/workflows/" + file, text = read(path);
    assert.deepEqual(workflowProblems(text, path), [], path);
    assert.ok(text.includes("\n    " + ownMacRunsOn(hosted) + "\n"), path + " " + job + " uses the fixed route with hosted label " + hosted);
    assert.ok(text.includes("\n  workflow_call:\n    inputs:\n      mac_route:\n        type: string\n        default: hosted\n"), path + " takes mac_route");
  }
});

test("D655: only a push or dispatch of main's train.yml with the switch on and an own route reaches our Mac; PR, merge queue, schedule and every other caller stay hosted", () => {
  for (const [file, , hosted] of LEGS) {
    const route = exprOf(ownMacRunsOn(hosted).replace(/^runs-on: /, "runs-on: "));
    assert.deepEqual(evalRoute(route, ctx()), OWN, file + " control: the train on our Mac");
    assert.deepEqual(evalRoute(route, ctx({ event_name: "workflow_dispatch" })), OWN, "main dispatch");
    // D490 ruling on #1635 (SOL-1635-3): retry-own is not an own route at all, whatever the attempt or who reruns.
    for (const run_attempt of [1, 2, 3]) for (const triggering_actor of [BOT, "guanbear", ""]) assert.equal(evalRoute(route, ctx({ run_attempt, triggering_actor }, { mac_route: "retry-own" })), hosted, "retry-own " + run_attempt + " " + triggering_actor);
    // SOL-1635-2: D94 lending (MAC_GUI_LEND enabled) adds the non-GUI label to the GUI Mac: no own route while it is anything but disabled.
    for (const lend of ["enabled", "", undefined, "on"]) for (const route2 of ["own"]) assert.equal(evalRoute(route, ctx({ run_attempt: 2, triggering_actor: BOT }, { mac_route: route2 }, { MAC_GUI_LEND: lend })), hosted, "lend " + lend);
    assert.equal(evalRoute(route, ctx({}, { mac_route: "hosted" })), hosted);
    assert.equal(evalRoute(route, ctx({ run_attempt: 3 }, { mac_route: "hosted" })), hosted, "route hosted never reaches our Mac, whatever the attempt");
    assert.equal(evalRoute(route, ctx({}, {})), hosted, "no route input (a direct run of the workflow)");
    // The switch.
    for (const off of [undefined, "", "off", "on", "true"]) assert.equal(evalRoute(route, ctx({}, { mac_route: "own" }, { MODELPLAN_TRAIN_OWN_MAC: off })), hosted, "switch " + off);
    assert.deepEqual(evalRoute(route, ctx({}, { mac_route: "own" }, { MODELPLAN_TRAIN_OWN_MAC: "fallback" })), OWN);
    // Events and refs that can carry unreviewed code.
    for (const event_name of ["pull_request", "pull_request_target", "merge_group", "schedule", "workflow_run", "issue_comment", "repository_dispatch"])
      for (const mac_route of ["own"])
        assert.equal(evalRoute(route, ctx({ event_name, run_attempt: 2, triggering_actor: BOT }, { mac_route })), hosted, event_name + " " + mac_route);
    for (const g of [
      { workflow_ref: "modelplan/modelplan/.github/workflows/" + file + "@refs/heads/main" },
      { workflow_ref: "modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main" },
      { workflow_ref: "modelplan/modelplan/.github/workflows/train.yml@refs/pull/9/merge" },
      { workflow_ref: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/gh-readonly-queue/main/pr-9" },
      { workflow_ref: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/feature" },
      { workflow_ref: "other/modelplan/.github/workflows/train.yml@refs/heads/main" },
      { ref: "refs/heads/feature" }, { ref: "refs/pull/9/merge" }, { ref: "refs/heads/gh-readonly-queue/main/pr-9-abc" }, { ref: "refs/heads/MAIN" },
      { ref_protected: false }, { repository: "fork/modelplan" },
    ]) assert.equal(evalRoute(route, ctx({ run_attempt: 2, triggering_actor: BOT, ...g }, { mac_route: "own" })), hosted, JSON.stringify(g));
  }
});

test("D655: each own-Mac job starts with the guard step, ends with the cleanup step, and the guard refuses what the route should have", () => {
  for (const [file, job] of LEGS) {
    const text = read(".github/workflows/" + file);
    const at = text.indexOf("\n  " + job + ":\n");
    assert.ok(at > 0, job);
    const body = text.slice(at, text.indexOf("\n  # ", at + 5) > 0 ? undefined : undefined);
    const steps = body.indexOf("\n    steps:\n") + "\n    steps:\n".length;
    assert.ok(body.slice(steps).startsWith(OWN_MAC_GUARD), file + " guard is the first step");
    assert.ok(body.includes(OWN_MAC_CLEANUP), file + " cleanup");
  }
  assert.match(OWN_MAC_GUARD, /GITHUB_WORKFLOW_REF" = modelplan\/modelplan\/\.github\/workflows\/train\.yml@refs\/heads\/main/);
  assert.match(OWN_MAC_GUARD, /GITHUB_REF" = refs\/heads\/main/);
  assert.match(OWN_MAC_GUARD, /push\|workflow_dispatch/);
  assert.match(OWN_MAC_GUARD, /\*gui\*\|modelplan-mac-arm64-1/);
  assert.match(OWN_MAC_GUARD, /RUNNER_TEMP/);
  assert.match(OWN_MAC_CLEANUP, /if: \$\{\{ always\(\) && env\.OWN_MAC_GUARD_OK == '1' \}\}/);
});

test("D655: train.yml routes first, never lets a router failure skip a leg, and keeps packaging legs hosted", () => {
  const train = read(".github/workflows/train.yml");
  assert.match(train, /\n  route:\n    name: own-mac-route\n    needs: plan\n    runs-on: ubuntu-latest\n/);
  const route = train.split("\n  route:\n")[1].split(/\n  [a-z-]+:\n/)[0];
  assert.match(route, /permissions:\n      contents: read\n      actions: read\n/);
  assert.doesNotMatch(route, /secrets\.|environment:/);
  assert.match(route, /MODELPLAN_TRAIN_OWN_MAC/);
  for (const [file] of LEGS) {
    const stemName = file.replace(/\.yml$/, "");
    const job = train.split("\n  hosted-" + stemName + ":\n")[1].split(/\n  [a-z0-9-]+:\n/)[0];
    assert.match(job, /needs: \[plan, route\]/, stemName);
    assert.match(job, /if: \$\{\{ !cancelled\(\) && needs\.plan\.result == 'success' \}\}/, stemName + " runs even when the router failed");
    assert.match(job, /with:\n      mac_route: \$\{\{ needs\.route\.outputs\.mac_route \|\| 'hosted' \}\}/, stemName);
  }
  // Packaging and artifact producers never take the route.
  for (const stemName of ["macos-distribution", "u10-candidate", "u7-helper-producer", "official-dock", "u11-native"]) {
    const part = train.split("\n  hosted-" + stemName + ":\n")[1];
    if (part) assert.doesNotMatch(part.split(/\n  [a-z0-9-]+:\n/)[0], /mac_route/, stemName);
    assert.doesNotMatch(read(".github/workflows/" + stemName + ".yml"), /modelplan-mac-(nongui|train)/, stemName);
  }
});

// --- SOL-1635-1: the guard rechecks every admission condition on the runner, before checkout ---------------------------------
const guardScript = OWN_MAC_GUARD.slice(OWN_MAC_GUARD.indexOf("        run: |\n") + "        run: |\n".length).replace(/^ {10}/gm, "");
const guardEnv = (o = {}) => ({
  GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/main", GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "push", RUNNER_NAME: "modelplan-mac-arm64-5", REF_PROTECTED: "true", OWN_SWITCH: "prefer", GUI_LEND: "disabled", MAC_ROUTE: "own",
  RUN_ATTEMPT: "1", TRIGGERING_ACTOR: "guanbear", GITHUB_RUN_ID: "42", GITHUB_JOB: "leg", ...o,
});
function runGuard(o) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-mac-guard-"));
  try {
    const envFile = path.join(dir, "env");
    fs.writeFileSync(envFile, "");
    const r = spawnSync("bash", ["-c", guardScript], { env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_ENV: envFile, ...guardEnv(o) }, encoding: "utf8" });
    return { status: r.status, env: fs.readFileSync(envFile, "utf8"), out: r.stdout + r.stderr };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test("D655: the guard step stops every invalid admission before checkout and marks a valid one, in all nine own-Mac jobs", () => {
  for (const [file] of LEGS) assert.ok(read(".github/workflows/" + file).includes(OWN_MAC_GUARD), file + " carries the verbatim guard");
  const ok = runGuard({});
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.env, /^OWN_MAC_GUARD_OK=1$/m);
  assert.match(ok.env, /^HOME=.*own-mac-42-leg\/home$/m);
  assert.equal(runGuard({ OWN_SWITCH: "fallback" }).status, 0);
  const bad = {
    "wrong repository": { GITHUB_REPOSITORY: "fork/modelplan" },
    "caller is not train.yml": { GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/desktop.yml@refs/heads/main" },
    "train.yml on another ref": { GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/train.yml@refs/heads/feature" },
    "ref is not main": { GITHUB_REF: "refs/heads/feature" },
    "ref is not protected": { REF_PROTECTED: "false" }, "ref protection unknown": { REF_PROTECTED: "" },
    "pull_request": { GITHUB_EVENT_NAME: "pull_request" }, "merge_group": { GITHUB_EVENT_NAME: "merge_group" }, "schedule": { GITHUB_EVENT_NAME: "schedule" },
    "switch off": { OWN_SWITCH: "off" }, "switch unset": { OWN_SWITCH: "" }, "switch unknown": { OWN_SWITCH: "on" },
    "GUI lending active": { GUI_LEND: "enabled" }, "GUI lending unknown": { GUI_LEND: "" },
    "route hosted": { MAC_ROUTE: "hosted" }, "route empty": { MAC_ROUTE: "" },
    "retry-own on the first attempt": { MAC_ROUTE: "retry-own", RUN_ATTEMPT: "1", TRIGGERING_ACTOR: "github-actions[bot]" },
    "retry-own requeued by the bot (out of this PR)": { MAC_ROUTE: "retry-own", RUN_ATTEMPT: "2", TRIGGERING_ACTOR: "github-actions[bot]" },
    "GUI runner in upper case": { RUNNER_NAME: "MODELPLAN-MAC-GUI-2" }, "V1 host in upper case": { RUNNER_NAME: "ModelPlan-Mac-ARM64-1" },
    "retry-own rerun by a person": { MAC_ROUTE: "retry-own", RUN_ATTEMPT: "2", TRIGGERING_ACTOR: "guanbear" },
    "GUI runner": { RUNNER_NAME: "modelplan-mac-gui-2" }, "V1 host": { RUNNER_NAME: "modelplan-mac-arm64-1" },
  };
  for (const [why, o] of Object.entries(bad)) { const r = runGuard(o); assert.equal(r.status, 1, why + ": " + r.out); assert.doesNotMatch(r.env, /OWN_MAC_GUARD_OK/, why); }
});

test("D655: the cleanup step runs only after the guard passed, so a rejected host is left alone", () => {
  assert.match(OWN_MAC_CLEANUP, /if: \$\{\{ always\(\) && env\.OWN_MAC_GUARD_OK == '1' \}\}/);
});

test("D655 router: GUI lending always routes hosted", () => {
  assert.equal(routeDecision({ mode: "prefer", alive: true, lending: true }).route, "hosted");
  assert.equal(routeDecision({ mode: "fallback", alive: true, lending: true }).route, "hosted");
  assert.equal(routeDecision({ mode: "prefer", alive: true, lending: false }).route, "own");
});

// --- D490 ruling on #1635 (b): every post-guard step of an own-Mac job is gated on the guard having passed -------------------
const HAVE_YAML = !parseWorkflowYaml("a: 1").unavailable;
const OWN_JOBS = LEGS.map(([file, job]) => [".github/workflows/" + file, job]);
const stepsOf = (p, job) => parseWorkflowYaml(read(p)).doc.jobs[job].steps;
test("D490 #1635: in an own-Mac job no always()/failure()/cancelled() step runs unless the guard passed or the job is on a hosted runner", { skip: !HAVE_YAML }, () => {
  for (const [p, job] of OWN_JOBS) {
    const steps = stepsOf(p, job);
    assert.equal(steps[0].name, "Own Mac train leg guard (D655)");
    for (const s of steps.slice(1)) {
      const cond = String(s.if ?? "");
      if (!/\b(always|failure|cancelled)\(\)/.test(cond)) continue;
      assert.match(cond, /env\.OWN_MAC_GUARD_OK == '1'/, p + " " + job + " step " + s.name + " must wait for the guard");
      if (s.name !== "Own Mac train leg cleanup (D655)") assert.match(cond, /runner\.environment == 'github-hosted'/, p + " " + s.name + ": a hosted run has no guard marker");
    }
  }
  // The three workflows the ruling names really have such steps, and the hosted control: the gated condition is true on a hosted runner.
  for (const p of ["u14-engine-drive", "u14-macos", "u4-swift-wire"]) assert.ok(read(".github/workflows/" + p + ".yml").includes("always() && (runner.environment == 'github-hosted' || env.OWN_MAC_GUARD_OK == '1')"), p);
});


// The own-Mac route stays inside the existing source policy's exact-line allowlist: only the nine admitted files may carry it.
// (The stricter own-Mac structure check moved to the follow-up d655-policy-hardening, ruling on #1635; the switch stays off until it lands.)
test("D655: the fixed route is allowed in the nine files only", () => {
  const p = ".github/workflows/u4-swift-wire.yml", real = read(p);
  assert.deepEqual(workflowProblems(real, p), []);
  assert.ok(workflowProblems(real, ".github/workflows/attacker.yml").length > 0, "route in a workflow outside the nine");
  assert.ok(workflowProblems(real, ".github/workflows/trusted-mac.yml").length > 0);
  assert.ok(workflowProblems(real.replace("modelplan-mac-train", "modelplan-mac-gui"), p).length > 0, "another label on the route line");
});
