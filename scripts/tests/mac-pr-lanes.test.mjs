// SPDX-License-Identifier: MIT
// #3032: the hosted Mac jobs of pull requests share four lanes. The workflows' own group expressions are evaluated
// here as GitHub evaluates them.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { jobLines, read } from "../mac-ci-routing.mjs";

// Lane 0-1 keeps the key of the former lane 0-3, so old and new workflow files share that place (docs/mac-ci.md).
const LANES = ["0-3", "0-3", "2-3", "2-3", "4-6", "4-6", "4-6", "7-9", "7-9", "7-9"].map((r) => "mac-pr-lane-" + r);
const JOBS = [["mac-compile-pr.yml", "mac"], ["desktop.yml", "native-headless"]];

function evaluate(source, context) {
  const js = source.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "")
    .replace(/\.(?=[a-z_])/g, "?.").replace(/\[0\]/g, "?.[0]").replace(/\?\.nongui-pool/g, "?.['nongui-pool']")
    .replace(/\?\.labels\.\*\?\.name/g, "?.labels?.map((label) => label.name)");
  const format = (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, i) => values[i] ?? "");
  const endsWith = (text, end) => String(text ?? "").endsWith(end);
  const { github, inputs = {}, needs = {}, vars = {} } = context;
  const contains = (list, item) => (list ?? []).includes(item);
  return new Function("github", "inputs", "needs", "vars", "format", "endsWith", "contains", `return (${js});`)(github, inputs, needs, vars, format, endsWith, contains);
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
const planned = (number, run_id = 90) => ({ github: { event_name: "pull_request", run_id, event: {} }, needs: { plan: { outputs: { pr: String(number) } } } });

test("#3032: each last digit of a pull request number has its lane in both hosted Mac jobs", () => {
  const [mac, headless] = JOBS.map(([w, j]) => laneBlock(w, j));
  const keys = new Set();
  for (let digit = 0; digit <= 9; digit++) {
    for (const number of [digit || 10, 3030 + digit]) {
      const lane = LANES[number % 10];
      assert.equal(evaluate(mac, planned(number)), lane, `mac pr #${number}`);
      assert.equal(evaluate(headless, pr(number)), lane, `native-headless #${number}`);
      assert.equal(evaluate(headless, dispatch({ pr: String(number) })), lane, `native-headless dispatch pr=${number}`);
      keys.add(evaluate(mac, planned(number))).add(evaluate(headless, pr(number)));
    }
  }
  assert.deepEqual([...keys].sort(), ["mac-pr-lane-0-3", "mac-pr-lane-2-3", "mac-pr-lane-4-6", "mac-pr-lane-7-9"]);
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
  assert.equal(evaluate(laneBlock("mac-compile-pr.yml", "mac"), planned("")), "mac-outside-lanes-pr-90");
});

test("#3032: a priority:P0 pull request takes a free Mac and waits in no lane", () => {
  const mac = laneBlock("mac-compile-pr.yml", "mac");
  for (const number of [3030, 3035, 3039]) {
    const urgent = { github: { event_name: "pull_request", run_id: 90, event: {} }, needs: { plan: { outputs: { pr: String(number), p0: "true" } } } };
    assert.equal(evaluate(mac, urgent), "mac-outside-lanes-pr-90", `#${number}`);
    urgent.needs.plan.outputs.p0 = "false";
    assert.equal(evaluate(mac, urgent), LANES[number % 10], `#${number}`);
  }
});

test("#3032: only those two jobs use a lane", () => {
  const dir = new URL("../../.github/workflows/", import.meta.url);
  const users = readdirSync(dir).filter((f) => read(".github/workflows/" + f).includes("mac-pr-lane-")).sort();
  assert.deepEqual(users, JOBS.map(([w]) => w).sort());
  for (const [workflow, job] of JOBS) {
    const inJob = jobLines(workflow, job).join("\n").split("mac-pr-lane-").length;
    assert.equal(read(".github/workflows/" + workflow).split("mac-pr-lane-").length, inJob, `${workflow}: only ${job}`);
  }
});

test("#3032: a lane cancels nothing; the workflow groups decide which waiting run a newer one replaces", () => {
  const desktop = topGroup("desktop.yml"), mac = topGroup("mac-compile-pr.yml");
  const context = pr(3032);
  context.github.ref_type = "branch";
  context.github.ref = "refs/pull/3032/merge";
  assert.deepEqual(desktop(context), { group: "public-desktop-pr-3032", cancel: true });

  // mac pr never cancels a running job; only the waiting run of the same pull request is replaced.
  const at = (action, more = {}, label) => ({ github: { event_name: "pull_request", run_id: 90, event: { action, label: label && { name: label }, pull_request: { number: 3032, draft: false, labels: [], ...more } } }, inputs: {} });
  const own = { group: "mac-pr-pr-3032", cancel: false }, none = { group: "mac-pr-none-90", cancel: false };
  const pictures = { draft: true, labels: [{ name: "pictures" }] };
  for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) assert.deepEqual(mac(at(action)), own, action);
  assert.deepEqual(mac(dispatch({ pr: "3032" })), own, "a hand start joins the pull request's group");
  assert.deepEqual(mac(at("synchronize", pictures)), own, "a draft with pictures");
  assert.deepEqual(mac(at("labeled", pictures, "pictures")), own);
  // A run that will start no job must not replace the waiting real one.
  assert.deepEqual(mac(at("labeled", {}, "hold")), none);
  assert.deepEqual(mac(at("synchronize", { draft: true })), none);
  assert.deepEqual(mac(at("labeled", pictures, "hold")), none);

  // A hand compile on the compile Macs groups by head and never cancels.
  const sha = "a".repeat(40);
  assert.deepEqual(topGroup("mac-compile.yml")(dispatch({ pr: "3032", sha })), { group: "mac-compile-head-" + sha, cancel: false });
});
