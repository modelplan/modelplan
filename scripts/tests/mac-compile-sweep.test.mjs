// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileResult, effectiveCompileStatuses } from "../mac-compile/result.mjs";
import { client } from "../merge-gates/github.mjs";
import { GATES_APP_BOT } from "../pr-review/sol.mjs";
import { SETTLE_MS, sweepPlan } from "../mac-compile/sweep.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

const H = "a".repeat(40);
const NOW = Date.UTC(2026, 10, 21, 15, 0, 0);
const old = new Date(NOW - 3 * SETTLE_MS).toISOString();
const pr = (o = {}) => ({ number: 1129, state: "open", draft: false, user: { login: "guanbear", id: 11829005 }, head: { sha: H, repo: { full_name: "modelplan/modelplan" } }, base: { ref: "main", repo: { full_name: "modelplan/modelplan" } }, updated_at: old, ...o });
const native = [{ filename: "desktop/native/A/B.swift" }];
const plan = (o = {}) => sweepPlan({ pr: pr(), files: native, statuses: [], runs: [], trigger: [], now: NOW, ...o }).action;

test("1951: runner faults and explicit retries reach the compile planner", async (t) => {
  const repo = "modelplan/modelplan";
  const dir = mkdtempSync(join(tmpdir(), "mac-compile-result-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let state, description, jobs, annotations, latestAttempt;
  const run = { id: 20, repository: { full_name: repo }, path: ".github/workflows/mac-compile.yml",
    head_branch: "main", event: "workflow_run", display_title: `mac-compile ${H}`,
    status: "completed", run_attempt: 1 };
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname.replace(`/repos/${repo}`, "");
    res.setHeader("content-type", "application/json");
    if (path === `/commits/${H}/statuses`) return res.end(JSON.stringify([{
      context: "mac-compile", state, description, creator: GATES_APP_BOT, created_at: "2026-12-16T20:30:00Z",
      target_url: `https://github.com/${repo}/actions/runs/20`,
    }]));
    if (path === "/actions/runs/20") return res.end(JSON.stringify(latestAttempt ?? { ...run, conclusion: state }));
    if (path === "/actions/runs/20/attempts/1") return res.end(JSON.stringify({ ...run, conclusion: state }));
    if (path === "/actions/runs/20/attempts/1/jobs") return res.end(JSON.stringify({ jobs }));
    if (path === "/check-runs/30/annotations") return res.end(JSON.stringify(annotations));
    res.writeHead(404).end("{}");
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  const planResult = async (event, attempt = 1) => {
    const output = join(dir, "output"), summary = join(dir, "summary");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    const script = new URL("../mac-compile/result.mjs", import.meta.url).pathname;
    const child = spawn(process.execPath, [script], { env: { PATH: process.env.PATH,
      GH_TOKEN: "", GITHUB_API_URL: "http://127.0.0.1:" + server.address().port, GITHUB_REPOSITORY: repo,
      SHA: H, PR: "1129", GITHUB_EVENT_NAME: event, GITHUB_RUN_ATTEMPT: String(attempt),
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
    }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    assert.equal(await new Promise((ok) => child.on("close", ok)), 0, stderr);
    return { output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8") };
  };

  state = "failure";
  const failedJob = { id: 30, name: "compile-hosted", status: "completed", conclusion: "failure", run_attempt: 1,
    runner_id: 45, steps: [{ name: "Compile and test the touched packages", conclusion: "failure" }] };
  description = "COMPILE fail @ aaaaaaaa (abandoned, hosted)";
  jobs = [{ ...failedJob, runner_id: 0, steps: [], conclusion: "cancelled" }];
  annotations = [{ message: "The job was not acquired by Runner of type hosted even after multiple attempts" }];
  assert.equal((await planResult("workflow_run")).output, "", "the recorded abandoned result must be retried");

  description = "COMPILE fail @ aaaaaaaa (failure, hosted)";
  assert.equal((await planResult("workflow_run")).output, "", "a job with no runner or started step can be retried");
  jobs = [failedJob];
  assert.equal((await planResult("workflow_run")).output, "", "the not-acquired annotation also invalidates a generic report");

  annotations = [{ message: "The runner has lost communication with the server." }];
  assert.equal((await planResult("workflow_run")).output, "", "a lost runner can be retried");
  const gh = client({ repo, api: "http://127.0.0.1:" + server.address().port });
  assert.deepEqual(await effectiveCompileStatuses(gh, repo, H, 1129, [{ context: "mac-compile", state }]), [],
    "a lost runner leaves the gate and sweep without a finished compile");
  latestAttempt = { ...run, run_attempt: 2, run_started_at: "2026-12-16T20:45:00Z", conclusion: "cancelled" };
  assert.equal((await planResult("workflow_run")).output, "", "a rerun of the old run cannot turn the old runner fault into a result");
  latestAttempt = undefined;

  annotations = [];
  assert.equal((await planResult("workflow_dispatch")).output, "", "a fresh manual run retries a real compile failure");
  assert.equal((await planResult("workflow_run", 2)).output, "", "an Actions rerun retries a real compile failure");
  const skipped = await planResult("workflow_run");
  assert.equal(skipped.output, "already_done=true\n", "an ordinary first attempt still reuses a finished failure");
  assert.match(skipped.summary, /nothing was compiled/i);

  state = "success";
  description = "COMPILE ok @ aaaaaaaa (hosted)";
  const passed = await planResult("workflow_dispatch");
  assert.equal(passed.output, "already_done=true\n", "a manual dispatch still reuses a proven success");
  assert.match(passed.summary, /nothing was compiled/i);
});

test("sweep: a ready native PR with no mac-compile status or run gets one dispatched", () => {
  assert.equal(plan(), "compile");
  assert.equal(plan({ trigger: [{ status: "completed", created_at: old }] }), "compile", "an old trigger run does not hide a missing compile");
});

test("1932: the sweep covers a shared Swift package without a native trigger", () => {
  const files = [{ filename: "clients/swift/ModelPlanWire/Sources/ModelPlanWire/Generated.swift" }];
  assert.equal(plan({ files }), "compile");
  assert.equal(plan({ files, runs: [{ display_title: `mac-compile PR #1129 @ ${H}`, status: "queued" }] }), "none");
});

test("sweep: leaves alone what is not missing or not its business", () => {
  assert.equal(plan({ pr: pr({ draft: true }) }), "none");
  assert.equal(plan({ pr: pr({ base: { ref: "other", repo: { full_name: "modelplan/modelplan" } } }) }), "none");
  assert.equal(plan({ pr: pr({ user: { login: "stranger", id: 1 } }) }), "none");
  assert.equal(plan({ files: [{ filename: "cli/main.go" }] }), "none", "no desktop/native change");
  assert.equal(plan({ files: [{ filename: "cli/x.swift", previous_filename: "desktop/native/x.swift" }] }), "compile", "a rename out of desktop/native still needs it");
  assert.equal(plan({ statuses: [{ context: "mac-compile", state: "failure" }] }), "none", "a failed compile is a result, not a missing one");
  assert.equal(plan({ statuses: [{ context: "mac-compile", state: "success" }] }), "none");
  assert.equal(plan({ runs: [{ display_title: `mac-compile PR #1129 @ ${H}`, status: "in_progress" }] }), "none", "a run is already queued");
  assert.equal(plan({ runs: [{ display_title: `mac-compile ${H}`, status: "queued" }] }), "none");
  assert.equal(plan({ runs: [{ display_title: `mac-compile ${H}`, status: "completed" }] }), "compile", "a finished run without a status (cancelled) is retried");
  assert.equal(plan({ trigger: [{ status: "completed", created_at: new Date(NOW - 60000).toISOString() }] }), "none", "the trigger just ran");
  assert.equal(plan({ pr: pr({ updated_at: new Date(NOW - 60000).toISOString() }) }), "none", "the PR just changed");
});

test("sweep: a passed compile that the gate has not seen re-runs the gate", () => {
  const ok = { context: "mac-compile", state: "success" };
  const waiting = { context: "modelplan-gates", state: "pending", description: "waiting for mac-compile at this head; info: x" };
  assert.equal(plan({ statuses: [ok, waiting] }), "gate");
  assert.equal(plan({ statuses: [ok, { ...waiting, description: "running: ci" }] }), "none");
  assert.equal(plan({ statuses: [ok, { ...waiting, state: "success" }] }), "none");
});

test("sweep workflow: schedule, main's scripts only, owner token only in the sweep step, no persisted credentials", () => {
  const p = ".github/workflows/mac-compile-sweep.yml";
  const text = readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(text, p), []);
  assert.match(text, /cron: "\*\/10 \* \* \* \*"/);
  assert.doesNotMatch(text, /pull_request/);
  assert.match(text, /^permissions:\n  contents: read$/m);
  assert.match(text, /ref: main\n\s+sparse-checkout: scripts\n\s+persist-credentials: false/);
  assert.equal(text.match(/secrets\./g).length, 1);
  assert.match(text, /- run: node scripts\/mac-compile\/sweep\.mjs\n\s+env:\n\s+GH_TOKEN: \$\{\{ secrets\.PR_REVIEW_COMMENT_TOKEN \}\}/);
  assert.doesNotMatch(text, /self-hosted/);
});

test("events whose trigger job is skipped never share a concurrency group with a real run (#1393 @169c8955)", () => {
  const text = readFileSync(new URL("../../.github/workflows/mac-compile-trigger.yml", import.meta.url), "utf8");
  const group = /^  group: (.*)$/m.exec(text)?.[1] ?? "";
  assert.match(text, /^  cancel-in-progress: true$/m);
  // The group must vary with exactly the conditions of the job's if:, so a skipped event lands elsewhere.
  assert.match(group, /github\.event\.pull_request\.draft/);
  assert.match(group, /github\.event\.action == 'edited' && !github\.event\.changes\.base/);
  assert.match(group, /'skipped' \|\| 'run'/);
  // Evaluate both sides: a body edit and a real push to the same PR resolve to different groups.
  const resolve = (ev) => group.replace(/^mac-compile-trigger-\$\{\{ github\.event\.pull_request\.number \}\}-/, "").slice(3, -2).replace(/github\.event\.pull_request\.draft/g, String(ev.draft)).replace(/github\.event\.action == 'edited'/g, String(ev.action === "edited")).replace(/!github\.event\.changes\.base/g, String(!ev.base));
  const run = (ev) => new Function(`return (${resolve(ev)})`)();
  assert.equal(run({ action: "synchronize", draft: false }), "run");
  assert.equal(run({ action: "edited", draft: false, base: false }), "skipped");
  assert.equal(run({ action: "edited", draft: false, base: true }), "run");
  assert.equal(run({ action: "synchronize", draft: true }), "skipped");
});

test("the mac-compile trigger also runs when a PR is retargeted to main (the missed #1129 trigger)", () => {
  const text = readFileSync(new URL("../../.github/workflows/mac-compile-trigger.yml", import.meta.url), "utf8");
  assert.match(text, /types: \[opened, synchronize, reopened, ready_for_review, edited\]/);
  assert.match(text, /if: \$\{\{ !github\.event\.pull_request\.draft && \(github\.event\.action != 'edited' \|\| github\.event\.changes\.base\) \}\}/);
});

test("macrev2-1947-5: the gate, Sol, sweep and planner agree after a duplicate compile", async () => {
  const repo = "modelplan/modelplan";
  const pr = 1129;
  const run = { repository: { full_name: repo }, path: ".github/workflows/mac-compile.yml",
    head_branch: "main", event: "workflow_dispatch", display_title: `mac-compile PR #${pr} @ ${H}`, status: "completed" };
  const status = (id, state) => ({ context: "mac-compile", creator: GATES_APP_BOT,
    state, target_url: `https://github.com/${repo}/actions/runs/${id}` });
  const success = status(10, "success");
  const gate = { context: "modelplan-gates", state: "failure", description: "failed: mac-compile failure" };
  const runs = { 10: { ...run, conclusion: "success" }, 11: { ...run, conclusion: "failure" } };
  let history;
  const gh = {
    all: async () => history,
    get: async (path) => runs[path.split("/").at(-1)],
  };
  for (const state of ["pending", "failure"]) {
    history = [status(11, state), success];
    assert.equal(await compileResult(gh, repo, H, pr), success, "Sol uses the proven success");
    assert.equal(await compileResult(gh, repo, H, pr, { retryFailure: true, ignoreActive: true }), success,
      "the rerun planner can skip compilation");
    const statuses = await effectiveCompileStatuses(gh, repo, H, pr, [history[0], gate]);
    assert.deepEqual(statuses, [gate, success], "gate input uses the effective compile status");
    assert.equal(plan({ statuses }), "gate", "the sweep wakes a gate holding the obsolete failure");
  }
  runs[11] = { ...run, status: "in_progress", conclusion: null };
  history = [status(11, "pending"), success];
  assert.equal((await compileResult(gh, repo, H, pr)).state, "pending");
  const statuses = await effectiveCompileStatuses(gh, repo, H, pr, [history[0], gate]);
  assert.equal(statuses.at(-1).state, "pending");
  assert.equal(plan({ statuses }), "none");
  history = [success];
  assert.equal((await compileResult(gh, repo, H, pr, { activeRuns: () => [runs[11]] })).state, "pending",
    "a duplicate can be active before it writes a status");
});
