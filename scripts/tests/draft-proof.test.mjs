// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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
const context = { repo, head, revision, pr, runNumber: 3 };
const workflow = ".github/workflows/ci.yml";

function fixture() {
  const jobs = [
    ["draft-proof", "skipped"], ["cli", "success", ["Reader route contracts", "CLI tests"]],
    ["codex", "success", ["Codex plugin on Node 22", "Codex plugin on Node 24"]],
    ["checks", "success", ["skill: evals"]], ["mac-tail", "skipped"], ["claude-code-macos", "skipped"],
    ["quota-lock-scope", "skipped"], ["recovery", "skipped"],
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
  ["workflow revision", (f) => { f.file.sha = head; }, (f) => { delete f.file.sha; }],
  ["applicable job set", (f) => { f.jobs[1].name = "other"; }, (f) => { f.jobs.pop(); }],
]) {
  test(`rerun when the ${name} differs or is unreadable`, () => {
    for (const alter of [mismatch, unreadable]) {
      const prior = fixture();
      alter(prior);
      assert.equal(prior.prove(), null);
    }
  });
}

// #3198: these four were refusals. Each only says where main stood, which no longer decides.
for (const [name, mismatch, unreadable] of [
  ["tested tree", (f) => { f.commit.tree.sha = head; }, (f) => { delete f.commit.tree; }],
  ["tested base", (f) => { f.commit.parents[0].sha = tree; }, (f) => { delete f.commit.parents[0].sha; }],
  ["reported PR base", (f) => { f.run.pull_requests[0].base.sha = tree; }, (f) => { delete f.run.pull_requests[0].base.sha; }],
  ["live main tip", (f) => { f.main.object.sha = tree; }, (f) => { delete f.main.object; }],
]) {
  test(`reuse when the ${name} differs or is unreadable`, () => {
    for (const alter of [mismatch, unreadable]) {
      const prior = fixture();
      alter(prior);
      assert.equal(prior.prove(), 99);
    }
  });
}

// The script as ci.yml runs it: a real ready merge commit on a main that moved after the draft run.
test("#3198: a moved base reuses the draft, another head does not", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "draft-proof-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const identity = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: join(dir, "no-config"), GIT_CONFIG_NOSYSTEM: "1" };
  const checkout = join(dir, "checkout");
  mkdirSync(join(checkout, ".github/workflows"), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: checkout, env: { ...process.env, ...identity }, encoding: "utf8" }).trim();
  const commit = (path) => {
    writeFileSync(join(checkout, path), `${path}\n`);
    git("add", path);
    git("commit", "-qm", path);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const oldMain = commit(workflow);
  git("switch", "-qc", "topic");
  const topic = commit("topic");
  const mergeOn = (main) => git("commit-tree", git("merge-tree", "--write-tree", main, topic), "-p", main, "-p", topic, "-m", "merge");
  const tested = mergeOn(oldMain);
  git("switch", "-q", "main");
  const newMain = commit("moved");
  const ready = mergeOn(newMain);
  git("switch", "-q", "--detach", ready);

  const jobs = fixture().jobs;
  const run = { ...fixture().run, head_sha: topic,
    pull_requests: [{ number: pr, head: { sha: topic }, base: { ref: "main", sha: oldMain } }],
    referenced_workflows: [{ ref: `refs/pull/${pr}/merge`, path: `${repo}/.github/workflows/mac-tail.yml@${tested}`, sha: tested }] };
  const responses = {
    "git/ref/heads/main": { object: { sha: newMain } },
    [`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${topic}&per_page=100`]: { workflow_runs: [run] },
    [`git/commits/${tested}`]: { sha: tested, parents: [{ sha: oldMain }, { sha: topic }], tree: { sha: git("rev-parse", `${tested}^{tree}`) } },
    [`contents/${workflow}?ref=${tested}`]: { type: "file", sha: git("rev-parse", `${tested}:${workflow}`) },
    "actions/runs/99/attempts/1/jobs?per_page=100": { total_count: jobs.length, jobs },
  };
  writeFileSync(join(dir, "responses.json"), JSON.stringify(responses));
  writeFileSync(join(dir, "gh"), `#!${process.execPath}
const answers = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(join(dir, "responses.json"))}, "utf8"));
const answer = answers[process.argv[3].slice(${JSON.stringify(`repos/${repo}/`)}.length)];
if (!answer) process.exit(1);
console.log(JSON.stringify(answer));
`);
  chmodSync(join(dir, "gh"), 0o755);

  const lookup = (eventHead) => {
    writeFileSync(join(dir, "event.json"), JSON.stringify({ action: "ready_for_review", pull_request: {
      number: pr, draft: false, head: { sha: eventHead, repo: { full_name: repo } }, base: { ref: "main", sha: newMain } } }));
    writeFileSync(join(dir, "output"), "");
    execFileSync(process.execPath, [fileURLToPath(new URL("../ci-ok/draft-proof.mjs", import.meta.url))], {
      cwd: checkout, stdio: "ignore", env: { ...process.env, ...identity, PATH: `${dir}${delimiter}${process.env.PATH}`,
        GITHUB_EVENT_PATH: join(dir, "event.json"), GITHUB_OUTPUT: join(dir, "output"), GITHUB_REPOSITORY: repo,
        GITHUB_SHA: ready, WORKFLOW_SHA: ready, GITHUB_RUN_NUMBER: "3" },
    });
    return readFileSync(join(dir, "output"), "utf8");
  };
  assert.equal(lookup(topic), "reuse=true\n");
  assert.equal(lookup(oldMain), "reuse=false\n");
});

test("#3198: a failed, cancelled or skipped draft never reuses", () => {
  for (const conclusion of ["failure", "cancelled", "skipped"]) {
    for (const name of ["cli", "codex", "checks", "ci result"]) {
      const prior = fixture();
      prior.jobs.find((job) => job.name === name).conclusion = conclusion;
      assert.equal(prior.prove(), null, `${name} ${conclusion}`);
    }
    const prior = fixture();
    prior.run.conclusion = conclusion;
    assert.equal(prior.prove(), null, `run ${conclusion}`);
  }
});

test("#3198: a draft of another head never reuses", () => {
  for (const [name, alter] of [
    ["run head", (f) => { f.run.head_sha = tree; }],
    ["reported PR head", (f) => { f.run.pull_requests[0].head.sha = tree; }],
    ["tested merge head", (f) => { f.commit.parents[1].sha = tree; }],
  ]) {
    const prior = fixture();
    alter(prior);
    assert.equal(prior.prove(), null, name);
  }
});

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

test("#2973: a reusable draft must list both quota lock jobs as skipped", () => {
  for (const name of ["quota-lock-scope", "recovery"]) {
    const prior = fixture();
    prior.jobs.find((job) => job.name === name).conclusion = "success";
    assert.equal(prior.prove(), null, name);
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
