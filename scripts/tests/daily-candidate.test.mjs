// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { alarm, monitor, watchdog } from "../train/candidate-alarm.mjs";
import { record, treeProblems, waitFor } from "../train/daily-candidate.mjs";
import { parseWorkflowYaml, workflowProblems } from "../workflow-policy.mjs";

const hour = 3600000;
const start = Date.UTC(2026, 0, 1);
const sha = "a".repeat(40);
const at = hours => start + hours * hour;
const run = (id, workflow, time) => ({
  display_title: workflow === "candidate-watchdog" ? "Candidate alarm watchdog enabled" : "Candidate alarm enabled",
  id, path: ".github/workflows/" + workflow + ".yml", event: "schedule", head_branch: "main",
  run_attempt: 1, head_sha: sha, status: "completed", created_at: new Date(time).toISOString(),
});

const workflow = name => parseWorkflowYaml(readFileSync(".github/workflows/" + name + ".yml", "utf8")).doc;

test("B1: only the enabled candidate schedules a walkthrough", () => {
  const walk = workflow("test-build-walkthrough");
  const daily = workflow("daily-candidate");
  assert.equal(walk.on.schedule, undefined);
  assert.equal(daily.on.schedule[0].cron, "17 10 * * *");
  for (const switchValue of [undefined, "enabled"]) {
    const vars = { MAIN_TRAIN: "on", DAILY_CANDIDATE: switchValue };
    const github = { repository: "modelplan/modelplan", ref: "refs/heads/main", ref_protected: true,
      event_name: "schedule", run_attempt: 1, event: { schedule: "41 4 * * *" } };
    const starts = job => new Function("github", "vars", "return " + job.if.slice(3, -2))(github, vars);
    const dispatched = [];
    github.event.schedule = "17 10 * * *";
    if (starts(walk.jobs.resolve)) dispatched.push("test-build-walkthrough");
    if (starts(daily.jobs.plan)) {
      const result = dispatchChecks(daily, {});
      assert.equal(result.status, 0, result.stderr);
      dispatched.push(...result.stderr.trim().split("\n"));
    }
    assert.deepEqual(dispatched, switchValue ? ["test-build-walkthrough"] : []);
    github.event_name = "workflow_dispatch";
    assert.ok(starts(walk.jobs.resolve), "manual walks still run");
  }
});

function dispatchChecks(daily, inputs) {
  const stub = `gh() {
    case "$2" in
      */test-build-walkthrough.yml/dispatches) echo test-build-walkthrough >&2; echo 77;;
      *) return 1;;
    esac
  }`;
  return spawnSync("bash", ["-c", stub + "\n" + daily.jobs.dispatch.steps[0].run], {
    encoding: "utf8", env: { SHA: sha, WALK: "", GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_OUTPUT: "/dev/null", ...inputs },
  });
}

test("B3: after failed delivery the second day dispatches only missing checks", () => {
  const daily = workflow("daily-candidate");
  for (const [inputs, expected] of [
    [{}, "test-build-walkthrough"],
    [{ WALK: "77" }, ""],
  ]) {
    const result = dispatchChecks(daily, inputs);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr.trim(), expected);
  }
});

test("B2: a daily dispatch behind an approval and a pending manual release preserves the manual run", () => {
  const path = ".github/workflows/macos-release.yml";
  const text = readFileSync(path, "utf8");
  const { concurrency } = workflow("macos-release");
  const group = new Function("inputs", "return " + concurrency.group.slice(3, -2));
  assert.equal(group({ daily_proof: "" }), "macos-release");
  assert.equal(group({ daily_proof: "1-1.2-1" }), "macos-release-daily");
  assert.equal(concurrency.queue, "max");
  assert.equal(concurrency["cancel-in-progress"], false);
  const queue = [];
  for (const run of ["awaiting approval", "manual", "daily"]) {
    if (concurrency.queue !== "max" && queue.length === 2) queue.pop();
    queue.push(run);
  }
  assert.deepEqual(queue, ["awaiting approval", "manual", "daily"]);
  assert.ok(workflowProblems(text.replace("  queue: max\n", ""), path).some(p => p.includes("pending manual")));
  assert.ok(workflowProblems(text.replace(" && inputs.daily_proof == ''", ""), path).some(p => p.includes("private draft")));
});

test("daily delivery requests the updater on a beta release and stops before publication", () => {
  const daily = workflow("daily-candidate");
  const script = daily.jobs.delivery.steps[0].run;
  const stub = 'gh() { echo "$@" >&2; echo 79; }';
  const result = spawnSync("bash", ["-c", stub + "\n" + script], {
    encoding: "utf8", env: { SHA: sha, WALK: "77", PROOF: "1-1.77-1", VERSION: daily.env.VERSION,
      GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_OUTPUT: "/dev/null" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /owner_test/);
  for (const input of ["updater]=true", "channel]=beta", "version]=1.0.0-beta.8", "daily_proof]=1-1.77-1"]) {
    assert.ok(result.stderr.includes(input));
  }
  const release = workflow("macos-release");
  assert.equal(release.on.workflow_dispatch.inputs.owner_test.default, false);
  assert.match(release.jobs.feed.if, /inputs.daily_proof == ''/);
});

test("every job that judges a train may read the notes of a job that never got a runner", () => {
  const daily = workflow("daily-candidate");
  for (const job of ["plan", "request", "verify", "record"]) assert.equal(daily.jobs[job].permissions.checks, "read", job);
});

test("the independent monitor sees a missed start, escalates once, recovers and reopens the same issue", async () => {
  const checks = [run(1, "candidate-alarm", start),
    { ...run(0, "candidate-alarm", at(-100)), display_title: "Candidate alarm disabled" }];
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

test("B4: the independent Actions notification fires on a missed alarm and refused issue writes", async () => {
  const watch = workflow("candidate-watchdog");
  assert.deepEqual(watch.jobs.watchdog.permissions, { actions: "read", contents: "read" });
  assert.notDeepEqual(watch.on.schedule, workflow("candidate-alarm").on.schedule);
  assert.equal(watch.jobs.watchdog.steps.at(-1).run, "node scripts/train/candidate-alarm.mjs watchdog");
  const checks = [run(2, "candidate-watchdog", start),
    { ...run(1, "candidate-watchdog", at(-100)), display_title: "Candidate alarm watchdog disabled" }];
  const alarms = [];
  const gh = {
    async get(path) {
      if (path.includes("candidate-watchdog.yml")) return { workflow_runs: checks };
      if (path.includes("candidate-alarm.yml")) return { workflow_runs: alarms };
      return { workflow_runs: [] };
    },
    async all() { return []; },
    async post() { throw Error("HTTP 403"); },
  };
  await watchdog(gh, at(5));
  await assert.rejects(watchdog(gh, at(6)), /No successful candidate alarm/);
  alarms.push({ ...run(3, "candidate-alarm", at(7)), conclusion: "success" });
  await watchdog(gh, at(8));
  await assert.rejects(monitor(gh, at(40), "example/app"), /HTTP 403/);
  alarms.unshift({ ...run(4, "candidate-alarm", at(40)), conclusion: "failure" });
  await assert.rejects(watchdog(gh, at(41)), /issue writes/);
  alarms.unshift({ ...run(5, "candidate-alarm", at(42)), conclusion: "success" });
  await watchdog(gh, at(43));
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
  for (const id of ["daily-candidate", "candidate-alarm", "candidate-watchdog"]) {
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
    if (id === "daily-candidate") assert.ok(workflowProblems(text.replace("updater]=true", "owner_test]=true"), path).length);
  }
});

test("the daily planner skips the pinned engine comparison and lists all other missing inputs", () => {
  const source = readFileSync("scripts/train/daily-candidate.mjs", "utf8");
  assert.doesNotMatch(source, /check_cli_pin_consistency|--release-candidate/);
  const missing = treeProblems(sha, "1.0.0-beta.7");
  assert.deepEqual(missing, ["version 1.0.0-beta.8", "required routes", "notes en", "notes zh", "Sparkle public key"]);
});

test("a red job is reported while the run is still in progress", async () => {
  const reports = [];
  const gh = {
    get: async () => ({ status: "in_progress" }),
    runJobs: async () => [{ id: 8, name: "synthetic", status: "completed", conclusion: "failure" }],
  };
  const pause = async () => {
    assert.deepEqual(reports, ["::error::Run 77 job 8 synthetic failure"]);
    gh.get = async () => ({ status: "completed", conclusion: "failure" });
  };
  assert.equal(await waitFor(gh, "77", 1000, message => reports.push(message), pause), false);
  assert.equal(reports.length, 1);
});
