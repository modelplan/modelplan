// SPDX-License-Identifier: MIT
// Hosted macOS capacity while main trains wait (owner-approved train rule, 2026-12-21): scripts/train/busy.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { main, supersededBy, trainBusy } from "../train/busy.mjs";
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
    assert.deepEqual(await main("supersede", env(10, A), { gh, say: quiet }), { cancelled: true, by: 11 }, status);
    assert.deepEqual(gh.writes, ["/actions/runs/10/cancel"]);
  }
  for (const [name, runs] of [
    ["no newer train", [own]], ["an older train", [own, train(9, B, "queued")]], ["a finished train", [own, train(11, B, "completed")]],
    ["a newer train that does not contain it", [own, train(11, C, "queued")]], ["another branch", [own, train(11, B, "queued", { head_branch: "x" })]],
  ]) {
    const gh = fake(runs);
    assert.deepEqual(await main("supersede", env(10, A), { gh, say: quiet }), { cancelled: false }, name);
    assert.deepEqual(gh.writes, [], name);
  }
});

test("(b) a dispatch, a rerun or a reserved release candidate is never skipped", async () => {
  const contains = async () => true, runs = [train(11, B, "queued")];
  assert.equal(await supersededBy({ own: train(10, A, "in_progress", { event: "workflow_dispatch" }), runs, contains }), null);
  assert.equal(await supersededBy({ own: train(10, A, "in_progress", { run_attempt: 2 }), runs, contains }), null, "a rerun and a candidate reservation are attempt 2 or later");
  const { superseded } = doc("train.yml").jobs;
  assert.match(superseded.if, /github\.event_name == 'push' && github\.run_attempt == '1' \}\}$/);
});

test("fail open: an unreadable status runs the job or the train", async () => {
  const lines = [];
  assert.equal((await main("busy", {}, { gh: fake([], { fail: "list" }), say: (l) => lines.push(l) })).busy, false);
  assert.match(lines[0], /^Running: train status unreadable/);
  for (const fail of ["list", "get"]) {
    const gh = fake([train(10, A, "in_progress"), train(11, B, "queued")], { fail });
    assert.deepEqual(await main("supersede", env(10, A), { gh, say: quiet }), { cancelled: false }, fail);
    assert.deepEqual(gh.writes, []);
  }
  const moved = fake([train(10, C, "in_progress"), train(11, B, "queued")]);
  assert.deepEqual(await main("supersede", env(10, A), { gh: moved, say: quiet }), { cancelled: false }, "the run read back is not this commit");
});

test("(b) a skipped train is no evidence: its commit gets no train-ok, and the newer train is judged as before", () => {
  const run = train(10, A, "completed", { conclusion: "cancelled", html_url: "x" });
  const jobs = [{ name: "superseded", status: "completed", conclusion: "cancelled", runner_name: "GitHub Actions 1", run_attempt: 1, head_sha: A },
    { name: "plan", status: "completed", conclusion: "skipped", run_attempt: 1, head_sha: A }];
  const v = trainVerdict({ run, jobs, sha: A });
  assert.equal(v.state, "void");
  assert.match(v.reasons.join(" "), /cancelled before any leg started/);
});

test("(b) wiring: the first job decides before plan, which still runs when the check fails", () => {
  const { jobs } = doc("train.yml");
  assert.equal(Object.keys(jobs)[0], "superseded");
  assert.deepEqual(jobs.superseded.permissions, { contents: "read", actions: "write" });
  assert.equal(jobs.superseded.steps.at(-1).run, "node scripts/train/busy.mjs supersede");
  assert.equal(jobs.plan.needs, "superseded");
  assert.match(jobs.plan.if, /^\$\{\{ !cancelled\(\) && /);
});

test("(a) wiring: only scheduled runs wait; a failed check runs the job; release dispatches always run", () => {
  const idle = doc("train-idle.yml");
  assert.deepEqual(idle.permissions, { contents: "read", actions: "read" });
  assert.equal(idle.jobs.check.steps.at(-1).run, "node scripts/train/busy.mjs busy");
  for (const [file, job] of [["reader-perf-macos.yml", "reader-perf-macos"], ["test-build-walkthrough.yml", "resolve"]]) {
    const { jobs } = doc(file);
    assert.equal(jobs["train-idle"].uses, "./.github/workflows/train-idle.yml", file);
    assert.equal(jobs["train-idle"].if, "${{ github.event_name == 'schedule' }}", file);
    assert.deepEqual(jobs["train-idle"].permissions, { contents: "read", actions: "read" }, file + ": the caller grants what the nested job asks for");
    assert.equal(jobs[job].needs, "train-idle", file);
    assert.match(jobs[job].if, /^\$\{\{ !cancelled\(\) && /, file);
    assert.match(jobs[job].if, /needs\.train-idle\.outputs\.busy != 'true'/, file);
    assert.doesNotMatch(jobs[job].if, /workflow_dispatch' && needs\.train-idle/, file + ": a dispatch never waits");
  }
  const walk = doc("test-build-walkthrough.yml").jobs;
  assert.equal(walk.walkthrough.needs, "resolve");
  assert.equal(walk["notch-geometry"].needs, "resolve", "both macOS jobs follow the skipped resolve");
});
