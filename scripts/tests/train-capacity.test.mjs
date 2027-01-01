// SPDX-License-Identifier: MIT
// Hosted macOS capacity while main trains wait (owner-approved train rule, 2026-12-21): scripts/train/busy.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { main, trainBusy } from "../train/busy.mjs";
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
  assert.deepEqual(jobs["native-headless"].needs, ["plan", "release-inputs", "nongui-pool"]);
  assert.equal(jobs["native-headless"].if, "${{ !cancelled() && needs.plan.result == 'success' && needs.release-inputs.result == 'success' }}");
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
