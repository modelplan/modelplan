// SPDX-License-Identifier: MIT
// D486 (owner 2026-11-28): hosted overflow for a mac-compile run stuck on the owner pool.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { OVERFLOW_MS, RUNS_SCAN, moveToHosted, overflowPlan, titleHead, watchStep } from "../mac-compile/overflow.mjs";
import { GATES_APP_BOT } from "../pr-review/sol.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

const H = "a".repeat(40), H2 = "b".repeat(40);
const NOW = Date.UTC(2026, 10, 28, 9, 0, 0);
const ago = (ms) => new Date(NOW - ms).toISOString();
const OWNER = ["self-hosted", "macOS", "ARM64", "modelplan-compile"];
const run = (o = {}) => ({ id: 1, status: "in_progress", display_title: `mac-compile ${H}`, ...o });
const compile = (o = {}) => ({ id: 11, name: "compile", runner_id: 0, runner_name: "", status: "queued", labels: OWNER, created_at: ago(OVERFLOW_MS + 1000), ...o });
const step = (r, jobs) => watchStep({ run: r, jobs, now: NOW }).action;

test("titleHead: both PR titles, nothing else", () => {
  assert.deepEqual(titleHead(`mac-compile ${H}`), { pr: null, sha: H });
  assert.deepEqual(titleHead(`mac-compile PR #1234 @ ${H}`), { pr: 1234, sha: H });
  for (const t of ["mac-compile PR #1234", "mac-compile", "", undefined, `mac-compile ${H.slice(1)}`, `mac-compile PR #1 @ ${H} x`]) assert.equal(titleHead(t), null, String(t));
});

test("watchStep: overflow only after more than 2 minutes of runnable queue age (#2430)", () => {
  assert.equal(OVERFLOW_MS, 2 * 60 * 1000);
  assert.equal(step(run(), [compile()]), "overflow");
  assert.equal(step(run({ display_title: `mac-compile PR #7 @ ${H}` }), [compile()]), "overflow");
  assert.equal(step(run(), [compile({ created_at: ago(OVERFLOW_MS - 1000) })]), "wait", "under 2 minutes");
  assert.equal(step(run(), [compile({ created_at: ago(OVERFLOW_MS) })]), "wait", "exactly 2 minutes is not over");
  assert.equal(step(run(), [compile({ status: "waiting" })]), "overflow");
  assert.equal(step(run(), []), "wait", "plan still running");
  assert.equal(step(run(), [compile({ created_at: undefined })]), "wait");
  // the clock starts when the plan job finished, not when GitHub created the waiting job
  const planDone = (ms) => ({ name: "plan", status: "completed", conclusion: "success", completed_at: ago(ms) });
  assert.equal(step(run(), [planDone(OVERFLOW_MS + 2000), compile()]), "overflow");
  assert.equal(step(run(), [planDone(OVERFLOW_MS - 1000), compile()]), "wait", "created early, but plan finished under 2 minutes ago");
  assert.equal(step(run(), [{ name: "plan", status: "in_progress" }, compile()]), "wait");
});

test("watchStep: stops for a picked-up, finished, hosted, seed or non-owner run", () => {
  assert.equal(step(run(), [compile({ status: "in_progress" })]), "stop");
  assert.equal(step(run(), [compile({ status: "completed", conclusion: "success" })]), "stop");
  assert.equal(step(run(), [compile({ status: "completed", conclusion: "skipped" })]), "stop", "hosted pool or nothing to compile");
  assert.equal(step(run({ status: "completed", conclusion: "cancelled" }), [compile()]), "stop");
  assert.equal(step(run({ display_title: "mac-compile" }), [compile()]), "stop", "a seed run");
  assert.equal(step(run({ display_title: "mac-compile PR #7" }), [compile()]), "stop", "dispatch without sha");
  assert.equal(step(run(), [compile({ labels: ["macos-15"] })]), "stop");
});

const pr = (o = {}) => ({ number: 7, state: "open", draft: false, user: { login: "guanbear", id: 11829005 }, head: { sha: H, repo: { full_name: "modelplan/modelplan" } }, base: { ref: "main", repo: { full_name: "modelplan/modelplan" } }, ...o });
const plan = (o = {}) => overflowPlan({ pr: pr(), sha: H, statuses: [], others: [], ...o }).dispatch;
const hostedJob = (o = {}) => ({ name: "compile-hosted", status: "queued", labels: ["macos-15"], ...o });

test("overflowPlan: once per head, for the PR's current head, never over a success", () => {
  assert.equal(plan(), true);
  assert.equal(plan({ statuses: [{ context: "mac-compile", state: "failure" }] }), false, "a recorded failure is already an attempt");
  assert.equal(plan({ statuses: [{ context: "mac-compile", state: "pending" }, { context: "mac-compile", state: "success" }] }), false);
  for (const j of [hostedJob(), hostedJob({ status: "in_progress" }), hostedJob({ status: "completed", conclusion: "failure" }), hostedJob({ status: "completed", conclusion: "success" })])
    assert.equal(plan({ others: [{ run: { status: "completed" }, jobs: [j] }] }), false, `${j.status}/${j.conclusion}`);
  assert.equal(plan({ others: [{ run: { status: "completed" }, jobs: [hostedJob({ status: "completed", conclusion: "skipped" }), compile()] }] }), true, "an owner run is not an overflow");
  assert.equal(plan({ pr: pr({ head: { sha: H2, repo: { full_name: "modelplan/modelplan" } } }) }), false, "the PR moved on");
  assert.equal(plan({ pr: null }), false);
  assert.equal(plan({ pr: pr({ state: "closed" }) }), false);
  assert.equal(plan({ pr: pr({ draft: true }) }), false);
  assert.equal(plan({ pr: pr({ base: { ref: "release", repo: { full_name: "modelplan/modelplan" } } }) }), false);
  assert.equal(plan({ pr: pr({ user: { login: "x", id: 1 } }) }), false);
  assert.equal(plan({ pr: pr({ head: { sha: H, repo: { full_name: "fork/modelplan" } } }) }), false);
});

test("once per head reads past the latest page of runs (macrev2-1234-3)", () => {
  assert.ok(RUNS_SCAN >= 300, "about two days of mac-compile runs");
  const src = readFileSync(new URL("../mac-compile/overflow.mjs", import.meta.url), "utf8");
  assert.match(src, /gh\.all\(`\$\{workflow\}\/runs`, "workflow_runs", RUNS_SCAN\)/);
});

const owner = run({ run_attempt: 1, repository: { full_name: "modelplan/modelplan" },
  path: ".github/workflows/mac-compile.yml", head_branch: "main", event: "workflow_dispatch",
  display_title: `mac-compile PR #7 @ ${H}` });
const watched = { run: owner, jobs: [compile()] };
const options = { now: () => NOW, pause: async () => {} };

function handoffFixture({ pull = pr(), ownerUpdate = {}, cancelUpdate = {}, statuses = [], nextPull, duplicate } = {}) {
  const calls = [];
  const live = new Set(duplicate ? ["owner", "duplicate"] : ["owner"]);
  let requested = false;
  let cancelReads = 0;
  const gh = {
    async get(path) {
      if (path === "/pulls/7") return requested && nextPull ? nextPull : pull;
      if (path === "/actions/runs/2") return live.has("duplicate") ? duplicate : { ...duplicate, status: "completed", conclusion: "cancelled" };
      if (path === "/actions/runs/3") return { ...owner, repository: { full_name: "modelplan/modelplan" }, event: "workflow_dispatch",
        path: ".github/workflows/mac-compile.yml", head_branch: "main", status: "completed", conclusion: "success" };
      assert.equal(path, "/actions/runs/1");
      if (!requested || ++cancelReads === 1) return owner;
      live.delete("owner");
      return { ...owner, status: "completed", conclusion: "cancelled" };
    },
    async all(path) {
      if (path === "/actions/runs/1/jobs") {
        return [compile(requested && cancelReads > 1 ?
          { status: "completed", conclusion: "cancelled", ...cancelUpdate } : ownerUpdate)];
      }
      if (path === "/actions/runs/2/jobs") return duplicate.jobs;
      if (path === `/commits/${H}/statuses`) return statuses;
      assert.equal(path, "/actions/workflows/mac-compile.yml/runs");
      return live.has("duplicate") ? [owner, duplicate] : [owner];
    },
    async runJobs(run) { return run.jobs; },
    async post(path, body, policy) {
      assert.deepEqual(policy, { retry: false });
      calls.push(path);
      if (path === "/actions/runs/2/cancel") {
        live.delete("duplicate");
        return;
      }
      if (path === "/actions/runs/1/cancel") {
        requested = true;
        return;
      }
      assert.equal(path, "/actions/workflows/mac-compile.yml/dispatches");
      assert.ok(cancelReads > 1, "wait for a confirmed cancellation");
      assert.deepEqual([...live], [], "no owner compile remains live");
      assert.deepEqual(body, { ref: "main", inputs: { pr: "7", sha: H, pool: "hosted", overflow: "true" } });
      live.add("hosted");
    },
  };
  return { gh, calls, live };
}

test("D486/D736, 49880621626: queued overflow leaves exactly one live run", async () => {
  const f = handoffFixture();
  assert.equal((await moveToHosted(f.gh, watched, options)).dispatch, true);
  assert.deepEqual(f.calls, ["/actions/runs/1/cancel", "/actions/workflows/mac-compile.yml/dispatches"]);
  assert.deepEqual([...f.live], ["hosted"]);
  const workflow = readFileSync(new URL("../../.github/workflows/mac-compile.yml", import.meta.url), "utf8");
  const group = /^  group: .*$/m.exec(workflow)[0];
  assert.match(group, /format\('pr-\{0\}', inputs\.pr\)/);
  assert.match(group, /format\('pr-\{0\}', github\.event\.workflow_run\.pull_requests\[0\]\.number\)/);
  // Only a trigger's run cancels (#3032): the dispatched hosted replacement waits.
  assert.match(workflow, /^  cancel-in-progress: \$\{\{ github\.event_name == 'workflow_run' \}\}$/m);
});

test("1947: a pending duplicate cannot prevent a confirmed hosted handoff", async () => {
  const duplicate = { ...owner, id: 2, status: "pending", jobs: [] };
  const f = handoffFixture({ duplicate });
  assert.equal((await moveToHosted(f.gh, watched, options)).dispatch, true);
  assert.deepEqual(f.calls, ["/actions/runs/2/cancel", "/actions/runs/1/cancel", "/actions/workflows/mac-compile.yml/dispatches"]);
  assert.deepEqual([...f.live], ["hosted"]);

  const started = handoffFixture({ duplicate: { ...duplicate, status: "in_progress", jobs: [compile({ runner_id: 9 })] } });
  assert.equal((await moveToHosted(started.gh, watched, options)).dispatch, false);
  assert.deepEqual(started.calls, []);
});

test("D486: a started owner compile is kept and is never overflowed", async () => {
  for (const ownerUpdate of [{ status: "in_progress", runner_id: 9 }, { status: "queued", runner_id: 9 }]) {
    const f = handoffFixture({ ownerUpdate });
    assert.equal((await moveToHosted(f.gh, watched, options)).dispatch, false);
    assert.deepEqual(f.calls, []);
    assert.deepEqual([...f.live], ["owner"]);
  }
  const raced = handoffFixture({ cancelUpdate: { runner_id: 9 } });
  assert.equal((await moveToHosted(raced.gh, watched, options)).dispatch, false);
  assert.deepEqual(raced.calls, ["/actions/runs/1/cancel"]);
});

test("D486: a closed, merged or draft PR is never overflowed", async () => {
  for (const pull of [pr({ state: "closed" }), pr({ state: "closed", merged: true }), pr({ draft: true })]) {
    const f = handoffFixture({ pull });
    assert.equal((await moveToHosted(f.gh, watched, options)).dispatch, false);
    assert.deepEqual(f.calls, []);
  }
  const closedDuringCancel = handoffFixture({ nextPull: pr({ state: "closed" }) });
  assert.equal((await moveToHosted(closedDuringCancel.gh, watched, options)).dispatch, false);
  assert.deepEqual(closedDuringCancel.calls, ["/actions/runs/1/cancel"]);
});

test("D486: a compile result in the full history prevents overflow", async () => {
  const statuses = [{ context: "mac-compile", state: "pending" }, {
    context: "mac-compile", state: "success", creator: GATES_APP_BOT,
    target_url: "https://github.com/modelplan/modelplan/actions/runs/3",
  }];
  const f = handoffFixture({ statuses });
  assert.equal((await moveToHosted(f.gh, watched, options)).dispatch, false);
  assert.deepEqual(f.calls, []);
});

test("overflow workflow: follows mac-compile requests, main's scripts only, owner token only in the watch step, hosted", () => {
  const p = ".github/workflows/mac-compile-overflow.yml";
  const text = readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(text, p), []);
  assert.match(text, /^on:\n  workflow_run:\n    workflows: \[mac-compile\]\n    types: \[requested\]\npermissions:/m);
  const code = text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  assert.doesNotMatch(code, /pull_request|self-hosted|macos/);
  assert.match(text, /^permissions:\n  contents: read\n  actions: read\n/m);
  assert.doesNotMatch(text, /:\s*write\b/);
  assert.match(text, /ref: main\n\s+sparse-checkout: scripts\n\s+persist-credentials: false/);
  assert.equal(text.match(/secrets\./g).length, 1);
  assert.match(text, /- run: node scripts\/mac-compile\/overflow\.mjs\n\s+env:\n\s+GH_TOKEN: \$\{\{ secrets\.PR_REVIEW_COMMENT_TOKEN \}\}/);
  assert.match(text, /if: github\.repository == 'modelplan\/modelplan' && github\.ref == 'refs\/heads\/main' && github\.event\.workflow_run\.head_branch == 'main' && github\.event\.workflow_run\.path == '\.github\/workflows\/mac-compile\.yml'/);
});
