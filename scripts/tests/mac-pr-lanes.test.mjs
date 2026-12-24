// SPDX-License-Identifier: MIT
// #3032 part 1: the hosted Mac jobs of pull requests share three lanes. The workflows' own group expressions are evaluated
// here as GitHub evaluates them.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { jobLines, read } from "../mac-ci-routing.mjs";

const LANES = ["0-3", "0-3", "0-3", "0-3", "4-6", "4-6", "4-6", "7-9", "7-9", "7-9"].map((r) => "mac-pr-lane-" + r);
const JOBS = [["mac-compile.yml", "compile-hosted"], ["design-captures.yml", "design-captures"], ["desktop.yml", "native-headless"]];

function evaluate(source, context) {
  const js = source.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "")
    .replace(/\.(?=[a-z_])/g, "?.").replace(/\[0\]/g, "?.[0]").replace(/\?\.nongui-pool/g, "?.['nongui-pool']");
  const format = (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, i) => values[i] ?? "");
  const endsWith = (text, end) => String(text ?? "").endsWith(end);
  const { github, inputs = {}, needs = {}, vars = {} } = context;
  return new Function("github", "inputs", "needs", "vars", "format", "endsWith", `return (${js});`)(github, inputs, needs, vars, format, endsWith);
}

function laneBlock(workflow, job) {
  const text = jobLines(workflow, job).join("\n");
  const m = /^    concurrency:\n      group: (\$\{\{ .+ \}\})\n      queue: max\n      cancel-in-progress: false$/m.exec(text);
  assert.ok(m, `${workflow} ${job}: a queue: max group without cancellation`);
  return m[1];
}

function topGroup(workflow) {
  const m = /^concurrency:\n  group: (.+)\n  cancel-in-progress: (.+)$/m.exec(read(".github/workflows/" + workflow));
  assert.ok(m, workflow + ": workflow-level concurrency");
  const fill = (text, context) => text.replace(/\$\{\{.+?\}\}/g, (e) => evaluate(e, context));
  return (context) => ({ group: fill(m[1], context), cancel: fill(m[2], context) === "true" });
}

const pr = (number, more = {}) => ({ github: { event_name: "pull_request", run_id: 90, run_attempt: "1", event: { pull_request: { number } } }, ...more });
const dispatch = (inputs, more = {}) => ({ github: { event_name: "workflow_dispatch", run_id: 90, run_attempt: "1", event: {} }, inputs, ...more });
const event = (event_name, run_id = 90) => ({ github: { event_name, run_id, run_attempt: "1", event: {} }, inputs: {} });
const planned = (number, run_id = 90) => ({ github: { event_name: "workflow_run", run_id, event: {} }, needs: { plan: { outputs: { pr: String(number) } } } });

test("#3032: each last digit of a pull request number has its lane in all three hosted Mac jobs", () => {
  const [compile, captures, headless] = JOBS.map(([w, j]) => laneBlock(w, j));
  for (let digit = 0; digit <= 9; digit++) {
    for (const number of [digit || 10, 3030 + digit]) {
      const lane = LANES[number % 10];
      assert.equal(evaluate(compile, planned(number)), lane, `compile-hosted #${number}`);
      assert.equal(evaluate(captures, pr(number)), lane, `design-captures #${number}`);
      assert.equal(evaluate(captures, dispatch({ pr: String(number) })), lane, `design-captures dispatch #${number}`);
      assert.equal(evaluate(headless, pr(number)), lane, `native-headless #${number}`);
      assert.equal(evaluate(headless, dispatch({ pr: String(number) })), lane, `native-headless dispatch pr=${number}`);
    }
  }
});

test("#3032: merge groups, pushes, schedules, the train, main dispatches and the owner pool stay outside the lanes", () => {
  const headless = laneBlock("desktop.yml", "native-headless");
  const own = (context) => {
    const group = evaluate(headless, context);
    assert.equal(group, "mac-outside-lanes-headless-" + context.github.run_id);
    return group;
  };
  // ci.yml calls desktop.yml for a merge group, and train.yml calls it on a push or a dispatch of main, both without pr.
  for (const name of ["merge_group", "push", "schedule"]) own(event(name));
  own(dispatch({ pr: "" }));
  assert.notEqual(own(event("merge_group", 91)), own(event("merge_group", 92)), "a merge group never waits for another");
  const picked = (attempt) => ({ "nongui-pool": { outputs: { pool: "owner", attempt } } });
  own(pr(3032, { needs: picked("1") }));
  // A selection from an earlier attempt runs hosted (trusted-mac.yml), so it takes the lane.
  assert.equal(evaluate(headless, pr(3032, { needs: picked("0") })), LANES[2]);
  assert.equal(evaluate(headless, pr(3032, { needs: { "nongui-pool": { outputs: { pool: "hosted", attempt: "1" } } } })), LANES[2]);
  assert.equal(evaluate(laneBlock("mac-compile.yml", "compile-hosted"), planned("")), "mac-outside-lanes-compile-90");
  assert.equal(evaluate(laneBlock("design-captures.yml", "design-captures"), event("push")), "mac-outside-lanes-captures-90");
});

test("#3032: only those three jobs use a lane", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const users = readdirSync(dir).filter((f) => read(".github/workflows/" + f).includes("mac-pr-lane-")).sort();
  assert.deepEqual(users, JOBS.map(([w]) => w).sort());
  for (const [workflow, job] of JOBS) {
    const inJob = jobLines(workflow, job).join("\n").split("mac-pr-lane-").length;
    assert.equal(read(".github/workflows/" + workflow).split("mac-pr-lane-").length, inJob, `${workflow}: only ${job}`);
  }
});

test("#3032: an outdated head is cancelled per pull request, not by a lane", () => {
  const desktop = topGroup("desktop.yml"), captures = topGroup("design-captures.yml");
  const context = pr(3032);
  context.github.ref_type = "branch";
  context.github.ref = "refs/pull/3032/merge";
  assert.deepEqual(desktop(context), { group: "public-desktop-pr-3032", cancel: true });
  assert.deepEqual(captures(context), { group: "design-captures-pr-3032", cancel: true });

  const compile = topGroup("mac-compile.yml");
  const sha = "a".repeat(40);
  const triggered = (conclusion, number, head = sha) => ({ github: { event_name: "workflow_run", run_id: 90,
    event: { workflow_run: { conclusion, head_sha: head, pull_requests: number ? [{ number }] : [] } } } });
  assert.deepEqual(compile(triggered("success", 3032)), { group: "mac-compile-pr-3032", cancel: true });
  assert.equal(compile(triggered("success", 3032, "b".repeat(40))).group, "mac-compile-pr-3032", "the next head, same group");
  // A skipped or cancelled trigger (a body edit, a draft push) must not cancel a compile (#1393).
  for (const conclusion of ["skipped", "cancelled", "failure"]) assert.equal(compile(triggered(conclusion, 3032)).group, "mac-compile-90");
  assert.equal(compile(triggered("success", null)).group, "mac-compile-90");
  // A dispatch may carry a stale sha, so it waits instead of cancelling.
  assert.deepEqual(compile(dispatch({ pr: "3032", sha })), { group: "mac-compile-pr-3032", cancel: false });
  assert.deepEqual(compile(dispatch({ seed: true })), { group: "mac-compile-seed", cancel: false });
  assert.deepEqual(compile(event("schedule")), { group: "mac-compile-seed", cancel: false });
});
