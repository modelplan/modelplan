// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cachedApi, collectReplay, gitHistory } from "../train/replay-scope.mjs";
import { replay, report } from "../train/scope-report.mjs";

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
    run(3, head, at(17), { run_attempt: 3 }),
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
      job(34, head, "plan", at(17, "08"), { run_attempt: 3, started_at: at(17, "07"), conclusion: "success" }),
      job(35, head, "train-perf / perf (macos-latest)", at(17, "09"), { run_attempt: 3 }),
    ]],
    [4, [job(41, later, "unmapped / build | test", at(18, "02"))]],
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
  const result = collectReplay({
    api, asOf,
    ancestors: (sha) => new Map([[skipped, [baseline]], [head, [skipped, baseline]], [later, [head, skipped, baseline]]]).get(sha),
    plan(input) {
      inputs.push([input.green, input.sha, input.attempt]);
      return { green: input.green, scope: input.attempt === 1 ? "affected" : "full", families: ["ci:claude-code-macos"] };
    },
  });
  assert.deepEqual(inputs, [[baseline, skipped, 1], [baseline, head, 1], [baseline, head, 3], [head, later, 1]]);
  const rows = replay(result);
  assert.deepEqual(rows.map(({ run, attempt, misses }) => [run, attempt, misses]), [
    [2, 1, []], [3, 1, ["perf"]], [3, 2, []], [3, 3, []], [4, 1, []],
  ]);
  assert.equal(rows[2].plan.scope, "affected", "failed-jobs-only retry carries scope");
  assert.equal(rows[3].plan.scope, "full", "a new plan on a rerun uses that attempt");
  assert.deepEqual(rows[4].unknown, ["unmapped / build | test"]);
  assert.equal(calls.filter((path) => path.startsWith("commits/" + baseline)).length, 1);
  assert.match(report(rows), /build \\\| test/);
});

test("a missing verified base reaches the planner and snapshot excludes later failures", () => {
  const item = run(2, head, at(17), { status: "in_progress", conclusion: null });
  const older = run(1, baseline, at(14));
  const result = collectReplay({
    asOf, ancestors: () => [head, baseline],
    plan({ green }) {
      assert.equal(green, null);
      return { green, scope: "full", families: [] };
    },
    api(path, field) {
      if (field === "workflow_runs") return path.includes("..") ? [item] : [older];
      if (field === "jobs") return [job(21, head, "unrecognised", at(18, "13"), { started_at: at(18, "11") })];
      return [];
    },
  });
  assert.equal(result.records[0].jobs[0].conclusion, null);
  assert.equal(replay(result)[0].state, "in_progress");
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

test("the Git adapter walks first parents, including the target itself", (t) => {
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
  assert.deepEqual(gitHistory(dir)(tip), [tip, base]);
});
