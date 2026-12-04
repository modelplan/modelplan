// SPDX-License-Identifier: MIT
// WP7 (process review 2026-12-03): one automatic rerun of a failed required workflow, infrastructure errors classified.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { INFRA, classifyJob, countLine, planRerun } from "../rerun-once.mjs";
import { QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

const ran = { id: 7, runner_id: 3, runner_name: "GitHub Actions 3", conclusion: "failure", steps: [{ status: "completed", conclusion: "failure" }] };
const cls = (o) => classifyJob({ job: ran, ...o });

test("classifyJob: GitHub API 403 and 502 are infrastructure", () => {
  assert.equal(cls({ log: "fatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 502" }), "infra:http-502");
  assert.equal(cls({ log: "RequestError [HttpError]: Server Error 502" }), "infra:http-502");
  assert.equal(cls({ log: "HttpError: Resource not accessible 403 https://api.github.com/repos/a/b" }), "infra:http-403");
  assert.equal(cls({ log: "Error: API rate limit exceeded for installation" }), "infra:http-403");
  assert.equal(cls({ log: "502 Bad Gateway" }), "infra:http-502");
});

test("classifyJob: a lost or never-assigned runner is infrastructure", () => {
  assert.equal(cls({ annotations: [{ message: "The self-hosted runner: mac-3 lost communication with the server. Verify the machine is running." }] }), "infra:runner-lost");
  assert.equal(cls({ annotations: [{ message: "The runner has received a shutdown signal." }] }), "infra:runner-lost");
  assert.equal(cls({ annotations: [{ message: "The job was not acquired by Runner of type hosted even after multiple attempts" }] }), "infra:runner-not-assigned");
  assert.equal(classifyJob({ job: { id: 1, runner_id: 0, runner_name: "", conclusion: "failure", steps: [] } }), "infra:runner-not-assigned", "no runner, no started step");
  assert.equal(classifyJob({ job: { id: 1, runner_id: 0, runner_name: null, conclusion: "timed_out", steps: [] } }), "infra:runner-not-assigned");
});

test("classifyJob: a test failure is never mistaken for infrastructure", () => {
  assert.equal(cls({ log: "not ok 3 - expected 403 but got 200\nAssertionError: expected 502 rows" }), "test");
  assert.equal(cls({ log: "Process completed with exit code 1." }), "test");
  assert.equal(cls({}), "test");
  // a job that started its steps on a runner and failed is a test failure even with an empty log
  assert.equal(classifyJob({ job: { ...ran, runner_id: 0, runner_name: "", steps: [{ status: "completed", conclusion: "success" }] } }), "test");
});

test("INFRA patterns are ordered and unique by kind", () => {
  assert.deepEqual(INFRA.map((i) => i.kind), ["runner-not-assigned", "runner-lost", "http-403", "http-502"]);
});

const run = (o = {}) => ({ id: 9, path: ".github/workflows/ci.yml", status: "completed", conclusion: "failure", run_attempt: 1, head_sha: "a".repeat(40), ...o });
const failed = (log = "") => ({ job: ran, annotations: [], log });

test("planRerun: a required workflow that failed on attempt 1 is rerun once", () => {
  const d = planRerun({ run: run(), jobs: [failed(), failed("HTTP 502 from https://api.github.com/x")] });
  assert.equal(d.rerun, true);
  assert.deepEqual(d.classes, { test: 1, "infra:http-502": 1 });
  for (const p of QUEUE_WORKFLOWS) assert.equal(planRerun({ run: run({ path: p }), jobs: [failed()] }).rerun, true, p);
});

test("planRerun: no third attempt, no rerun for success, cancellation, optional workflows or empty failure", () => {
  assert.equal(planRerun({ run: run({ run_attempt: 2 }), jobs: [failed()] }).rerun, false, "attempt 2");
  assert.equal(planRerun({ run: run({ run_attempt: 3 }), jobs: [failed()] }).rerun, false);
  for (const conclusion of ["success", "cancelled", "skipped", "action_required", null]) assert.equal(planRerun({ run: run({ conclusion }), jobs: [failed()] }).rerun, false, String(conclusion));
  assert.equal(planRerun({ run: run({ status: "in_progress" }), jobs: [failed()] }).rerun, false);
  assert.equal(planRerun({ run: run({ path: ".github/workflows/pr-review.yml" }), jobs: [failed()] }).rerun, false, "not required");
  assert.equal(planRerun({ run: run(), jobs: [] }).rerun, false, "nothing failed to rerun");
});

test("countLine: one greppable line per run with the class counts", () => {
  assert.equal(countLine(run(), { test: 1, "infra:runner-lost": 2 }), "rerun-once: .github/workflows/ci.yml run 9 @ aaaaaaaa: test=1 infra:runner-lost=2");
});

test("workflow: required names match the queue set; main only, one attempt, minimal permissions, no PR code", () => {
  const p = ".github/workflows/rerun-once.yml";
  const text = readFileSync(new URL("../../" + p, import.meta.url), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(p, text), []);
  const listed = /workflows: \[(.*)\]/.exec(text)[1].split(", ").map((s) => s.replace(/^"|"$/g, ""));
  const names = QUEUE_WORKFLOWS.map((q) => /^name:\s*(.+)$/m.exec(readFileSync(new URL("../../" + q, import.meta.url), "utf8"))[1].trim());
  assert.deepEqual(listed, names);
  assert.match(text, /types: \[completed\]/);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.match(text, /run_attempt == 1/);
  assert.match(text, /ref: main/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /actions: write/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /pull_request/);
});
