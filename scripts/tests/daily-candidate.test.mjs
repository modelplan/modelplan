// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { alarm, monitor } from "../train/candidate-alarm.mjs";
import { record } from "../train/daily-candidate.mjs";
import { workflowProblems } from "../workflow-policy.mjs";

const hour = 3600000;
const start = Date.UTC(2026, 0, 1);
const sha = "a".repeat(40);
const at = hours => start + hours * hour;
const run = (id, workflow, time) => ({
  id, path: ".github/workflows/" + workflow + ".yml", event: "schedule", head_branch: "main",
  run_attempt: 1, head_sha: sha, status: "completed", created_at: new Date(time).toISOString(),
});

test("the independent monitor sees a missed start, escalates once, recovers and reopens the same issue", async () => {
  const checks = [run(1, "candidate-alarm", start)];
  const daily = [];
  const artifacts = new Map();
  const issues = [], labels = [];
  const gh = {
    async get(path) {
      if (path.includes("candidate-alarm.yml")) return { workflow_runs: checks };
      if (path.includes("daily-candidate.yml")) return { workflow_runs: daily };
      return { artifacts: artifacts.get(Number(path.split("/")[3])) };
    },
    async all(path) { return path === "/labels" ? labels : issues; },
    async post(path, body) {
      if (path === "/labels") labels.push(body);
      else issues.push({ ...body, state: "open", number: 1, user: { login: "github-actions[bot]" } });
    },
    async patch(path, body) {
      assert.equal(path, "/issues/1");
      Object.assign(issues[0], body, { labels: body.labels.map(name => ({ name })) });
    },
  };
  const check = h => monitor(gh, at(h), "example/app");
  const publish = (id, h) => {
    const dailyRun = run(id, "daily-candidate", at(h));
    daily.unshift(dailyRun);
    artifacts.set(id, [{ name: "readiness-" + sha + "-" + at(h), created_at: dailyRun.created_at,
      workflow_run: dailyRun, size_in_bytes: 200, expired: false }]);
  };
  await check(29);
  assert.equal(issues.length, 0);
  await check(30);
  assert.equal(issues.length, 1);
  assert.match(issues[0].body, /No readiness record/);
  await check(72);
  assert.deepEqual(issues[0].labels, [{ name: "maintainer" }]);
  publish(2, 73);
  await check(74);
  assert.equal(issues[0].state, "closed");
  assert.deepEqual(issues[0].labels, []);
  publish(3, 100);
  artifacts.get(3)[0].workflow_run = { id: 2, head_sha: sha };
  await check(103);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].state, "open");
  assert.match(issues[0].body, /30 hours/);
});

test("fresh records cannot reset the age of an old or absent candidate", () => {
  const fresh = { sha, time: start, at: at(47) };
  assert.deepEqual(alarm([fresh], start, at(47)).reasons, []);
  assert.match(alarm([fresh], start, at(48)).reasons[0], /48 hours/);
  assert.equal(alarm([{ ...fresh, at: at(71) }], start, at(72)).escalate, true);
  assert.match(alarm([{ at: at(51) }], start, at(52)).reasons[0], /No complete candidate/);
  const result = record({ sha, ready: null, missing: ["CLI pin", "notes zh"], oldest: { sha, time: start } }, at(52));
  assert.equal(result.name, "readiness-none");
  assert.equal(result.data.oldestAge, "52h");
  assert.match(result.summary, /CLI pin, notes zh/);
});

test("the scheduled writers reject PR triggers, missing switches and changes to their authority", () => {
  for (const id of ["daily-candidate", "candidate-alarm"]) {
    const path = ".github/workflows/" + id + ".yml";
    const text = readFileSync(path, "utf8");
    assert.deepEqual(workflowProblems(text, path), []);
    for (const changed of [
      text.replace("  schedule:", "  pull_request: {}\n  schedule:"),
      text.replace("vars.DAILY_CANDIDATE == 'enabled'", "true"),
      text.replace("permissions: {}", "permissions: write-all"),
      text.replace("github.token", "secrets.KEY"),
      text.replace("actions: read", "actions: write"),
    ]) assert.ok(workflowProblems(changed, path).length);
    if (id === "daily-candidate") assert.ok(workflowProblems(text.replace("owner_test]=true", "owner_test]=false"), path).length);
  }
});
