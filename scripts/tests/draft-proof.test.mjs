// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findDraftProof, matchingJobs } from "../ci-ok/draft-proof.mjs";

const repo = "modelplan/modelplan";
const base = "a".repeat(40);
const head = "b".repeat(40);
const tree = "c".repeat(40);
const revision = "d".repeat(40);
const merge = "e".repeat(40);
const pr = 42;
const context = { repo, base, head, tree, revision, pr, runNumber: 3 };
const workflow = ".github/workflows/ci.yml";

function fixture() {
  const jobs = [
    ["queue-reuse", "skipped"], ["cli", "success"], ["codex", "success"], ["checks", "success"],
    ["mac-tail", "skipped"], ["claude-code-macos", "skipped"], ["ci result", "success"],
  ].map(([name, conclusion]) => ({ name, status: "completed", conclusion }));
  const run = {
    id: 99, run_number: 2, run_attempt: 1, status: "completed", conclusion: "success",
    event: "pull_request", path: workflow, head_sha: head, head_repository: { full_name: repo },
    pull_requests: [{ number: pr, head: { sha: head }, base: { ref: "main", sha: base } }],
    referenced_workflows: [{ ref: `refs/pull/${pr}/merge`, path: `${repo}/.github/workflows/mac-tail.yml@${merge}`, sha: merge }],
  };
  const commit = { sha: merge, parents: [{ sha: base }, { sha: head }], tree: { sha: tree } };
  const file = { type: "file", sha: revision };
  const endpoints = {
    [`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`]: { workflow_runs: [run] },
    [`git/commits/${merge}`]: commit,
    [`contents/${workflow}?ref=${merge}`]: file,
    "actions/runs/99/attempts/1/jobs?per_page=100": { total_count: jobs.length, jobs },
  };
  return { jobs, run, commit, file, prove: () => findDraftProof({ ...context, api: (path) => endpoints[path] }) };
}

test("a completed earlier run with the same tested tree, workflow and directly passed jobs is reusable", () => {
  assert.equal(fixture().prove(), 99);
});

for (const [name, mismatch, unreadable] of [
  ["tested tree", (f) => { f.commit.tree.sha = head; }, (f) => { delete f.commit.tree; }],
  ["workflow revision", (f) => { f.file.sha = head; }, (f) => { delete f.file.sha; }],
  ["applicable job set", (f) => { f.jobs[1].name = "other"; }, (f) => { f.jobs.pop(); }],
  ["tested base", (f) => { f.commit.parents[0].sha = tree; }, (f) => { delete f.commit.parents[0].sha; }],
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
  assert.equal(prior.prove(), null, "the proof must come from a draft run");
  prior.jobs[0].conclusion = "skipped";
  prior.jobs.at(-1).name = "result";
  assert.equal(prior.prove(), null, "the native required check must have passed");
  prior.jobs.at(-1).name = "ci result";
  prior.run.referenced_workflows = [];
  assert.equal(prior.prove(), null);
});

test("the job evidence covers the workflow and the ready-only scope remains outside the reusable jobs", () => {
  const yaml = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8").split("\njobs:\n")[1];
  const names = [...yaml.matchAll(/^  ([\w-]+):$/gm)].map((match) => match[1] === "result" ? "ci result" : match[1]);
  const { jobs } = fixture();
  assert.deepEqual(names.sort(), jobs.map((job) => job.name).sort());
  assert.match(yaml, /^  result:\n {4}name: .*'ci result'/m);
  assert.equal(matchingJobs({ total_count: jobs.length + 1, jobs }), false);
  const [scope] = yaml.split(/^  cli:$/m);
  assert.match(scope, /pr-macscope\n\s+if: .*pull_request.*!github\.event\.pull_request\.draft/);
  assert.match(scope, /draft-proof\n\s+if: .*ready_for_review/);
  for (const name of ["cli", "codex", "checks"]) {
    assert.match(yaml, new RegExp(`^  ${name}:\\n +needs: queue-reuse\\n +if: .*&& !\\(github.event_name == 'pull_request' && github.event.action == 'ready_for_review' && needs.queue-reuse.outputs.draft-reuse == 'true'\\)`, "m"));
  }
});
