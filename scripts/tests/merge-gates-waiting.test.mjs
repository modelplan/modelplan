// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseWorkflowYaml } from "../workflow-policy.mjs";

test("#3666: group completions share a slot per SHA and leave the waiting PR wake in place", () => {
  const yaml = readFileSync(new URL("../../.github/workflows/merge-gates.yml", import.meta.url), "utf8");
  const { concurrency } = parseWorkflowYaml(yaml).doc;
  const expression = concurrency.group.trim().slice(3, -2);
  const key = new Function("github", "format", "contains", "startsWith", "fromJSON", "inputs", `return (${expression});`);
  const running = new Set(), waiting = new Map();
  function complete(run_id, event, head_sha, path = ".github/workflows/ci.yml") {
    const github = { run_id, event_name: "workflow_run", event: { action: "completed", workflow_run: { event, head_sha, path } } };
    const group = key(github, (pattern, value) => pattern.replace("{0}", value), (list, value) => list.includes(value),
      (value, prefix) => value.startsWith(prefix), JSON.parse, {});
    if (running.has(group)) waiting.set(group, run_id);
    else running.add(group);
  }

  const sha = "a".repeat(40), other = "b".repeat(40);
  complete(1, "pull_request", other);
  complete(2, "pull_request", sha);
  complete(3, "merge_group", sha);
  complete(4, "merge_group", sha, ".github/workflows/desktop.yml");
  complete(5, "merge_group", other);
  assert.deepEqual([...running], ["merge-gates-drain", `merge-gates-group-${sha}`, `merge-gates-group-${other}`]);
  assert.deepEqual([...waiting], [["merge-gates-drain", 2], [`merge-gates-group-${sha}`, 4]]);
});
