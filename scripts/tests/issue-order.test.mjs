// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { action, needsOrder } from "../issue-order.mjs";
import { hasDoneWhen } from "../approved-target.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

const labels = (...names) => names.map(name => ({ name }));
const complete = {
  state: "open",
  milestone: { state: "open", title: "beta.8" },
  labels: labels("priority:P1", "cloud:codex"),
  body: "## Done when\n- [ ] The check passes"
};

test("a missing Design line leaves the caller's JSON on stdout", () => {
  const module = new URL("../issue-order.mjs", import.meta.url);
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { needsOrder } from "${module}";
    console.log(JSON.stringify(needsOrder(${JSON.stringify({ ...complete, number: 5 })}, "report")));
  `, "caller"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout), false);
  assert.match(result.stderr, /Design report: would refuse.*expected one Design:/);
});

test("one engine and a populated section, or a reason on its own line", () => {
  assert.equal(needsOrder(complete), false);
  assert.equal(needsOrder({ ...complete, labels: labels("priority:P0", "cloud:auto") }), false);
  const unordered = { ...complete, labels: labels("priority:P2") };
  assert.equal(needsOrder(unordered), true);
  assert.equal(needsOrder({ ...unordered, body: "No order: awaiting a decision" }), false);
  for (const body of ["No order:   ", "See No order: later", "No order:\nLater"]) {
    assert.equal(needsOrder({ ...unordered, body }), true);
  }
  const both = { ...complete, labels: labels("priority:P1", "cloud:auto", "cloud:codex") };
  assert.equal(needsOrder(both), true);
  assert.equal(needsOrder({ ...both, body: "No order: deferred" }), false);
});

test("an empty section or a removed heading needs an order", () => {
  for (const body of [null, "## Done when\n- [ ]\n## Root\nText", "## Done when\n  ", "- [ ] The check passes"]) {
    assert.equal(action({ ...complete, body }), "add");
  }
});

test("#4496: the label and the gate agree on visible acceptance text", () => {
  for (const [section, filled] of [
    ["<!-- explain the result -->", false],
    ["```text\n- [ ] Example only\n```", false],
    ["<!-- hint -->\n- [ ] The check passes", true]
  ]) {
    const body = `## Done when\n${section}\n## Root\nOther text`;
    assert.equal(hasDoneWhen(body), filled);
    assert.equal(needsOrder({ ...complete, body }), !filled);
  }
});

test("outside the scope a stale label is removed", () => {
  const stale = { ...complete, body: "", labels: labels("priority:P1", "needs-order") };
  for (const changes of [
    { milestone: null }, { milestone: { state: "open", title: "Later" } },
    { milestone: { state: "closed", title: "beta.8" } }, { state: "closed" },
    { labels: labels("priority:P3", "needs-order") }, { labels: labels("needs-order") }
  ]) {
    assert.equal(action({ ...stale, ...changes }), "remove");
  }
});

test("blocked issues follow the same rule and hand edits converge", () => {
  const blocked = { ...complete, blocked_by: [{ state: "open" }],
    labels: [...complete.labels, ...labels("hold", "parked", "later")] };
  const marked = { ...blocked, labels: [...blocked.labels, ...labels("needs-order")] };
  assert.equal(action(marked), "remove");
  assert.equal(action(blocked), "keep");
  assert.equal(action({ ...blocked, body: "" }), "add");
  assert.equal(action({ ...marked, body: "" }), "keep");
});

test("manual and event runs share one issue key and a job with only issues write", t => {
  const yaml = readFileSync(new URL("../../.github/workflows/issue-order.yml", import.meta.url), "utf8");
  const { doc, error, unavailable } = parseWorkflowYaml(yaml);
  if (unavailable) return t.skip("needs PyYAML");
  assert.ifError(error);
  assert.deepEqual(doc.on.issues.types, ["opened", "reopened", "edited", "labeled", "unlabeled", "milestoned", "demilestoned"]);
  assert.equal(doc.on.workflow_dispatch.inputs.issue.type, "number");
  assert.equal(doc.concurrency["cancel-in-progress"], true);
  assert.deepEqual(doc.permissions, {});
  assert.deepEqual(Object.keys(doc.jobs), ["order"]);
  const job = doc.jobs.order;
  assert.deepEqual(job.permissions, { issues: "write" });
  assert.equal(job.steps.length, 1);
  const [step] = job.steps;
  assert.equal(step.uses, undefined);
  assert.equal(step.env.ISSUE_NUMBER, "${{ github.event.issue.number || inputs.issue }}");
  assert.equal(doc.concurrency.group, "issue-order-" + step.env.ISSUE_NUMBER);
  assert.equal(step.env.WORKFLOW_SHA, "${{ github.workflow_sha }}");
  assert.match(step.run, /\$WORKFLOW_SHA\/scripts\/issue-order\.mjs/);
  assert.match(step.run, /\$WORKFLOW_SHA\/scripts\/approved-target\.mjs/);
  assert.doesNotMatch(step.run, /\$\{\{/);
});

test("#4554: the label uses the same source rule as the start of work", () => {
  const check = line => needsOrder({ ...complete, number: 5, body: complete.body + "\n" + line }, "on");
  assert.equal(check("Design: approved"), true);
  assert.equal(check("Design: none, internal"), false);
  assert.equal(check("Design: target only"), false);
  assert.equal(check("Design: desktop/tests/shared/states/widget.json#tile-prepaid"), false);
  assert.equal(check("Design: desktop/tests/shared/states/widget.json#missing"), true);
});
