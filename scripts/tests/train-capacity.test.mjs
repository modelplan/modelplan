// SPDX-License-Identifier: MIT
// Hosted macOS capacity while main trains wait (owner-approved train rule, 2026-12-21): scripts/train/busy.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CANCEL_WAIT_MS, main, supersededBy, trainBusy } from "../train/busy.mjs";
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

test("(b) a starting push train cancels itself only when a newer queued or running train contains its commit", async () => {
  const own = train(10, A, "in_progress");
  for (const status of ["queued", "pending", "in_progress"]) {
    const gh = fake([own, train(11, B, status)]);
    assert.deepEqual(await main("supersede", env(10, A), { gh, say: quiet, pause: async () => {} }), { cancelled: true, by: 11 }, status);
    assert.deepEqual(gh.writes, ["/actions/runs/10/cancel"]);
  }
  for (const [name, runs] of [
    ["no newer train", [own]], ["an older train", [own, train(9, B, "queued")]], ["a finished train", [own, train(11, B, "completed")]],
    ["a newer train that does not contain it", [own, train(11, C, "queued")]], ["another branch", [own, train(11, B, "queued", { head_branch: "x" })]],
  ]) {
    const gh = fake(runs);
    assert.deepEqual(await main("supersede", env(10, A), { gh, say: quiet, pause: async () => {} }), { cancelled: false }, name);
    assert.deepEqual(gh.writes, [], name);
  }
});

test("(b) a dispatch, a rerun or a reserved release candidate is never skipped", async () => {
  const contains = async () => true, runs = [train(11, B, "queued")];
  assert.equal(await supersededBy({ own: train(10, A, "in_progress", { event: "workflow_dispatch" }), runs, contains }), null);
  assert.equal(await supersededBy({ own: train(10, A, "in_progress", { run_attempt: 2 }), runs, contains }), null, "a rerun and a candidate reservation are attempt 2 or later");
});

test("fail open: an unreadable status runs the job or the train", async () => {
  const lines = [];
  assert.equal((await main("busy", {}, { gh: fake([], { fail: "list" }), say: (l) => lines.push(l) })).busy, false);
  assert.match(lines[0], /^Running: train status unreadable/);
  for (const fail of ["list", "get"]) {
    const gh = fake([train(10, A, "in_progress"), train(11, B, "queued")], { fail });
    assert.deepEqual(await main("supersede", env(10, A), { gh, say: quiet, pause: async () => {} }), { cancelled: false }, fail);
    assert.deepEqual(gh.writes, []);
  }
  const moved = fake([train(10, C, "in_progress"), train(11, B, "queued")]);
  assert.deepEqual(await main("supersede", env(10, A), { gh: moved, say: quiet, pause: async () => {} }), { cancelled: false }, "the run read back is not this commit");
});

test("(b) a skipped train is no evidence: its commit gets no train-ok, and the newer train is judged as before", () => {
  const run = train(10, A, "completed", { conclusion: "cancelled", html_url: "x" });
  const jobs = [{ name: "plan", status: "completed", conclusion: "cancelled", runner_name: "GitHub Actions 1", steps: [], run_attempt: 1, head_sha: A },
    { name: "train-native", status: "completed", conclusion: "skipped", run_attempt: 1, head_sha: A }];
  const v = trainVerdict({ run, jobs, sha: A });
  assert.equal(v.state, "void");
  assert.match(v.reasons.join(" "), /cancelled before any leg started/);
});

test("(b) the plan job is held after the cancel request, so no leg can start first", async () => {
  const order = [], gh = fake([train(10, A, "in_progress"), train(11, B, "queued")]);
  const post = gh.post; gh.post = async (path) => { order.push("cancel"); return post(path); };
  await main("supersede", env(10, A), { gh, say: quiet, pause: async (ms) => { order.push(ms); } });
  assert.deepEqual(order, ["cancel", CANCEL_WAIT_MS]);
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
  const steps = jobs.plan.steps.filter((s) => s.with?.path === ".train-superseded" || /busy\.mjs supersede$/.test(s.run ?? ""));
  assert.equal(steps.length, 2);
  for (const step of steps) {
    assert.equal(step.if, "${{ github.event_name == 'push' && github.run_attempt == '1' }}");
    assert.equal(step["continue-on-error"], true, "fail open");
  }
  assert.ok(steps[1]["timeout-minutes"] * 60_000 > CANCEL_WAIT_MS);
  const guarded = structuredClone(jobs);
  guarded.superseded = { if: "push only" }; guarded.plan.needs = "superseded"; guarded.plan.if = "${{ !cancelled() }}";
  assert.ok(silentlySkipped(guarded).includes("hosted-ci"), "the review finding of 2026-12-22 is caught");
});

test("(a) wiring: only a scheduled run waits; a failed check runs the job; a release dispatch runs every job", (t) => {
  const perf = doc("reader-perf-macos.yml").jobs;
  assert.equal(perf["train-idle"].if, "${{ github.event_name == 'schedule' }}");
  assert.deepEqual(perf["train-idle"].permissions, { contents: "read", actions: "read" });
  assert.equal(perf["reader-perf-macos"].if, "${{ !cancelled() && (github.event_name != 'schedule' || needs.train-idle.outputs.busy != 'true') }}");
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
