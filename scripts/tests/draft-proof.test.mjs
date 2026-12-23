// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { findDraftProof, matchingJobs, queueOnlyJobs } from "../ci-ok/draft-proof.mjs";

const repo = "modelplan/modelplan";
const base = "a".repeat(40);
const head = "b".repeat(40);
const tree = "c".repeat(40);
const revision = "d".repeat(40);
const merge = "e".repeat(40);
const routeBase = "f".repeat(40);
const pr = 42;
const context = { repo, base, routeBase, head, tree, revision, pr, runNumber: 3 };
const workflow = ".github/workflows/ci.yml";

function fixture() {
  const jobs = [
    ["draft-proof", "skipped"], ["cli", "success", ["Reader route contracts", "CLI tests"]],
    ["codex", "success", ["Codex plugin on Node 22", "Codex plugin on Node 24"]],
    ["checks", "success", ["skill: evals"]], ["mac-tail", "skipped"], ["claude-code-macos", "skipped"],
    ...queueOnlyJobs.map((name) => [name, "skipped"]),
    ["ci result", "success", ["Every expected job ended as expected", "Draft CI evidence"]],
  ].map(([name, conclusion, steps = []]) => ({
    name, status: "completed", conclusion,
    steps: steps.map((name) => ({ name, status: "completed", conclusion: "success" })),
  }));
  jobs.find((job) => job.name === "checks").steps.unshift({
    name: "mac-scope: does a ready PR need the claude-code macOS leg",
    status: "completed", conclusion: "skipped",
  });
  const run = {
    id: 99, run_number: 2, run_attempt: 1, status: "completed", conclusion: "success",
    event: "pull_request", path: workflow, head_sha: head, head_repository: { full_name: repo },
    pull_requests: [{ number: pr, head: { sha: head }, base: { ref: "main", sha: routeBase } }],
    referenced_workflows: [{ ref: `refs/pull/${pr}/merge`, path: `${repo}/.github/workflows/mac-tail.yml@${merge}`, sha: merge }],
  };
  const commit = { sha: merge, parents: [{ sha: base }, { sha: head }], tree: { sha: tree } };
  const file = { type: "file", sha: revision };
  const main = { object: { sha: base } };
  const endpoints = {
    "git/ref/heads/main": main,
    [`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`]: { workflow_runs: [run] },
    [`git/commits/${merge}`]: commit,
    [`contents/${workflow}?ref=${merge}`]: file,
    "actions/runs/99/attempts/1/jobs?per_page=100": { total_count: jobs.length, jobs },
  };
  return { jobs, run, commit, file, main, prove: () => findDraftProof({ ...context, api: (path) => endpoints[path] }) };
}

test("a completed draft with the same proof is reusable when the route base differs from the merge parent", () => {
  assert.equal(fixture().prove(), 99);
});

for (const [name, mismatch, unreadable] of [
  ["tested tree", (f) => { f.commit.tree.sha = head; }, (f) => { delete f.commit.tree; }],
  ["workflow revision", (f) => { f.file.sha = head; }, (f) => { delete f.file.sha; }],
  ["applicable job set", (f) => { f.jobs[1].name = "other"; }, (f) => { f.jobs.pop(); }],
  ["tested base", (f) => { f.commit.parents[0].sha = tree; }, (f) => { delete f.commit.parents[0].sha; }],
  ["reported PR base", (f) => { f.run.pull_requests[0].base.sha = tree; }, (f) => { delete f.run.pull_requests[0].base.sha; }],
  ["live main tip", (f) => { f.main.object.sha = tree; }, (f) => { delete f.main.object; }],
]) {
  test(`rerun when the ${name} differs or is unreadable`, () => {
    for (const alter of [mismatch, unreadable]) {
      const prior = fixture();
      alter(prior);
      assert.equal(prior.prove(), null);
    }
  });
}

test("a green result cannot substitute for directly executed jobs or missing merge provenance", () => {
  const prior = fixture();
  prior.jobs[1].conclusion = "skipped";
  assert.equal(prior.prove(), null);
  prior.jobs[1].conclusion = "success";
  prior.jobs[0].conclusion = "success";
  assert.equal(prior.prove(), null, "a run that already used the lookup is ineligible");
  prior.jobs[0].conclusion = "skipped";
  prior.jobs.at(-1).name = "result";
  assert.equal(prior.prove(), null, "the native required check must have passed");
  prior.jobs.at(-1).name = "ci result";
  prior.run.referenced_workflows = [];
  assert.equal(prior.prove(), null);
});

test("a successful ready push and a success without executed test work are ineligible", () => {
  const ready = fixture();
  ready.jobs.at(-1).steps.at(-1).conclusion = "skipped";
  assert.equal(ready.prove(), null, "ordinary ready pushes also skip the draft proof");
  for (const name of ["cli", "codex", "checks"]) {
    const prior = fixture();
    const job = prior.jobs.find((job) => job.name === name);
    job.steps.find((step) => step.conclusion === "success").conclusion = "skipped";
    assert.equal(prior.prove(), null, name);
  }
});

test("the job evidence covers the workflow and the ready-only scope remains outside the reusable jobs", () => {
  const yaml = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8").split("\njobs:\n")[1];
  // As GitHub lists them on a draft pull request: a skipped job with an expression name keeps the expression's text.
  const names = [...yaml.matchAll(/^  ([\w-]+):$\n(?:    name: (.*)$)?/gm)].map(([, id, name]) => id === "result" ? "ci result" : name?.replace(/^\$\{\{ (.*) \}\}$/, "$1") ?? id);
  const { jobs } = fixture();
  assert.deepEqual(names.sort(), jobs.map((job) => job.name).sort());
  assert.match(yaml, /^  result:\n {4}name: .*'ci result'/m);
  assert.equal(matchingJobs({ total_count: jobs.length + 1, jobs }), false);
  const [scope] = yaml.split(/^  cli:$/m);
  assert.match(scope, /^  queue-reuse:\n +name: draft-proof\n +if: \$\{\{ \(github\.event_name == 'pull_request'.*ready_for_review.*!github\.event\.pull_request\.draft/m);
  assert.match(scope, /id: macscope\n\s+#[^\n]*\n\s+if: \$\{\{ steps\.draft-proof\.outputs\.reuse == 'true' \}\}/);
  assert.match(yaml, /name: Draft CI evidence\n\s+if: .*pull_request.*&& github\.event\.pull_request\.draft/);
  assert.match(yaml, /name: "mac-scope: does a ready PR need the claude-code macOS leg"\n\s+id: scope\n\s+if: .*pull_request.*!github\.event\.pull_request\.draft/);
  for (const name of ["cli", "codex", "checks"]) {
    assert.match(yaml, new RegExp(`^  ${name}:\\n +needs: \\[shared-queue-scope, queue-reuse\\]\\n +if: .*&& !\\(github.event_name == 'pull_request' && github.event.action == 'ready_for_review' && needs.queue-reuse.outputs.draft-reuse == 'true'\\)`, "m"));
  }
});

test("#2312: the merge-group jobs must each be listed once and skipped in a reusable draft run", () => {
  assert.equal(queueOnlyJobs.length, 1 + 20 + Object.keys(resultNames).length - 1);
  assert.equal(new Set(queueOnlyJobs).size, queueOnlyJobs.length);
  for (const name of queueOnlyJobs) {
    for (const alter of [(job) => { job.conclusion = "success"; }, (job) => { job.conclusion = "failure"; }, (job) => { job.name = "cli"; }]) {
      const prior = fixture();
      alter(prior.jobs.find((job) => job.name === name));
      assert.equal(prior.prove(), null, name);
    }
  }
});
