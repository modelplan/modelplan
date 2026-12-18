// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cachedApi, gitHistory, markdown, replay } from "../train/replay-scope.mjs";

const at = (day, hour = "00") => "2026-12-" + day + "T" + hour + ":00:00Z";
const asOf = at(18, "12");
const sha = (letter) => letter.repeat(40);
const baseline = sha("a"), skipped = sha("b"), head = sha("c"), later = sha("d");
const run = (id, head_sha, created_at, rest = {}) => ({
  id, head_sha, created_at, run_attempt: 1, head_branch: "main", event: "push",
  path: ".github/workflows/train.yml", status: "completed", conclusion: "success", ...rest,
});
const check = (id, head_sha, completed_at, train, rest = {}) => ({
  id, head_sha, completed_at, external_id: "train-ok:100:1:" + train + ":1", name: "train-ok",
  app: { id: 15368 }, status: "completed", conclusion: "success", ...rest,
});
const job = (id, head_sha, name, completed_at, rest = {}) => ({
  id, head_sha, name, completed_at, run_attempt: 1, conclusion: "failure", runner_name: "synthetic-runner", ...rest,
});

test("replay uses the verified base at execution time and keeps failures from superseded runs and attempts", async () => {
  const runs = [
    run(1, baseline, at(15, "01")),
    run(2, skipped, at(16), { conclusion: "cancelled" }),
    run(3, head, at(17), { run_attempt: 2 }),
    run(4, later, at(18), { conclusion: "failure" }),
    run(5, head, at(18, "16")),
  ];
  const jobs = new Map([
    [2, []],
    [3, [
      job(30, head, "plan", at(17, "05"), { started_at: at(17, "04"), conclusion: "success" }),
      job(31, head, "train-perf / perf (macos-latest)", at(17, "06")),
      job(32, head, "train-perf / perf (macos-latest)", at(17, "07"), { run_attempt: 2, conclusion: "success" }),
      job(33, head, "hosted-ci / cancelled", at(17, "07"), { run_attempt: 2, conclusion: "cancelled" }),
    ]],
    [4, [job(41, later, "hosted-ci / build | test", at(18, "02"))]],
  ]);
  const checks = new Map([
    [baseline, [check(10, baseline, at(15, "08"), 1)]],
    [skipped, []],
    [head, [
      check(12, head, at(17, "08"), 3),
      check(13, head, at(17, "09"), 3, { conclusion: "failure", app: { id: 123 } }),
      check(14, head, at(18, "04"), 3, { conclusion: "failure" }),
    ]],
  ]);
  const calls = [];
  const api = (path, field) => {
    calls.push(path);
    if (field === "workflow_runs") return path.includes("..") ? runs.slice(1) : runs.slice(0, 1);
    if (field === "jobs") return jobs.get(Number(path.split("/")[2]));
    return checks.get(path.split("/")[1]);
  };
  const inputs = [];
  const result = await replay({
    api, asOf,
    git: {
      ancestors: (sha) => new Map([[skipped, [baseline]], [head, [skipped, baseline]], [later, [head, skipped, baseline]]]).get(sha),
      changedFiles: (base) => base === baseline ? ["superseded.mjs", "current.md"] : ["later.mjs"],
    },
    plan(input) {
      inputs.push(input);
      return { outcome: "affected", families: ["hosted-ci"] };
    },
  });
  assert.deepEqual(inputs, [
    { base: baseline, head: skipped, changedFiles: ["superseded.mjs", "current.md"] },
    { base: baseline, head, changedFiles: ["superseded.mjs", "current.md"] },
    { base: head, head: later, changedFiles: ["later.mjs"] },
  ]);
  assert.deepEqual(result.trains.map((row) => [row.run, row.assessment]), [[2, "no job evidence"], [3, "MISS"], [4, "no miss"]]);
  assert.deepEqual(result.trains[1].misses.map(({ family, attempt }) => [family, attempt]), [["train-perf", 1]]);
  assert.equal(calls.filter((path) => path.startsWith("commits/" + baseline)).length, 1);
  assert.match(markdown(result), /build &#124; test/);
});

test("unmapped failures, missing green proof and unfinished runs cannot certify zero misses", async () => {
  const item = run(2, head, at(17), { conclusion: "failure" });
  const older = run(1, baseline, at(14));
  const plan = () => ({ outcome: "inert", families: [] });
  const git = { ancestors: () => [baseline], changedFiles: () => ["README.md"] };
  const collect = (proof, options = {}) => replay({
    asOf, git, plan, ...options,
    api(path, field) {
      if (field === "workflow_runs") return path.includes("..") ? [item] : [older];
      if (field === "jobs") return [job(21, head, "unrecognised", at(17, "03"))];
      return proof;
    },
  });
  const proof = [check(10, baseline, at(15), 1)];
  assert.equal((await collect([])).trains[0].assessment, "no verified base");
  assert.equal((await collect(proof)).trains[0].assessment, "unmapped failure");
  assert.equal((await collect(proof, { plan: () => ({ outcome: "full", families: [] }) })).trains[0].assessment, "no miss");
  item.status = "in_progress";
  assert.equal((await collect(proof)).trains[0].assessment, "unfinished");
  assert.equal((await collect([], { plan: undefined, git: undefined })).trains[0].assessment, "data-only");
});

test("the Actions snapshot reuses cached pages and rejects an incomplete paginated response", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "train-scope-api-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  let calls = 0;
  const gh = (_binary, args) => {
    calls++;
    assert.deepEqual(args.slice(0, 3), ["api", "--paginate", "--slurp"]);
    const firstPage = { total_count: 2, jobs: [{ id: 1 }] };
    return JSON.stringify(args.at(-1).endsWith("short") ? [firstPage] : [firstPage, { jobs: [{ id: 2 }] }]);
  };
  const api = cachedApi("test/repo", dir, asOf, gh);
  assert.deepEqual(api("jobs", "jobs"), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(api("jobs", "jobs"), [{ id: 1 }, { id: 2 }]);
  assert.equal(calls, 1);
  assert.deepEqual(cachedApi("test/repo", dir, at(19), gh)("jobs", "jobs"), [{ id: 1 }, { id: 2 }]);
  assert.equal(calls, 2);
  assert.throws(() => api("short", "jobs"), /Incomplete jobs/);
});

test("the Git adapter walks first parents and includes both sides of a rename", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "train-scope-git-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "replay@example.invalid");
  git("config", "user.name", "Replay tests");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "old.md"), "content\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "--quiet", "-b", "side");
  git("mv", "old.md", "new file.mjs");
  git("commit", "--quiet", "-m", "rename");
  git("checkout", "--quiet", "main");
  git("merge", "--no-ff", "--quiet", "side", "-m", "merge");
  const tip = git("rev-parse", "HEAD");
  assert.deepEqual(gitHistory(dir).ancestors(tip), [base]);
  assert.deepEqual(gitHistory(dir).changedFiles(base, tip), ["new file.mjs", "old.md"]);
});
