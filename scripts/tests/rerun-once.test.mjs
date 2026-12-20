// SPDX-License-Identifier: MIT
// Hosted Mac acquisition worker and wake isolation.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { client } from "../merge-gates/github.mjs";
import { HOSTED_RETRY_WORKFLOWS } from "../merge-gates/hosted-retry.mjs";
import { QUEUE_WORKFLOWS } from "../merge-gates/rules.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

import { main } from "../rerun-once.mjs";

test("workflow: workflow names match retry producers and the worker uses main only", () => {
  const p = ".github/workflows/rerun-once.yml";
  const text = readFileSync(new URL("../../" + p, import.meta.url), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(p, text), []);
  const listed = /workflows: \[(.*)\]/.exec(text)[1].split(", ").map((s) => s.replace(/^"|"$/g, ""));
  const names = [...QUEUE_WORKFLOWS, ...HOSTED_RETRY_WORKFLOWS].map((q) => /^name:\s*(.+)$/m.exec(readFileSync(new URL("../../" + q, import.meta.url), "utf8"))[1].trim());
  assert.deepEqual(listed, names);
  assert.match(text, /types: \[completed\]/);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.match(text, /conclusion == 'cancelled'/);
  assert.match(text, /issues: write/);
  assert.match(text, /ref: main/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /actions: write/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /pull_request/);
});

test("2311: a burst of 20 batch completions occupies at most two gate slots and replaced gates never rerun", async () => {
  const gate = readFileSync(new URL("../../.github/workflows/merge-gates.yml", import.meta.url), "utf8");
  const retry = readFileSync(new URL("../../.github/workflows/rerun-once.yml", import.meta.url), "utf8");
  assert.match(gate, /^    concurrency:\n      group: merge-gates-.*\|\| github\.ref \}\}\n      cancel-in-progress: false$/m);
  assert.match(retry, /workflow_run.name != 'merge-gates'/);
  assert.doesNotMatch(/workflows: \[([^\]]+)\]/.exec(retry)[1], /merge-gates/);
  // GitHub job concurrency retains the running job and only the newest pending job.
  const cancelled = [];
  let active, pending;
  for (let id = 1; id <= 20; id++) {
    if (!active) active = id;
    else {
      if (pending) cancelled.push(pending);
      pending = id;
    }
  }
  assert.deepEqual([active, pending], [1, 20]);
  assert.equal(cancelled.length, 18);
  const gh = {
    get: async () => assert.fail("gate events must be ignored before an API read"),
    post: async () => assert.fail("gate events must never be rerun"),
  };
  for (const id of [...cancelled, active]) {
    const event = { id, path: ".github/workflows/merge-gates.yml", conclusion: id === active ? "failure" : "cancelled" };
    await main({ RUN_ID: String(id), GITHUB_REPOSITORY: "modelplan/modelplan" }, { gh, event });
  }
});

// macrevc-1480-2: the worker re-reads the run right before the write.
test("github client: an empty success body (201 with no content) is accepted, a JSON body still parses", async () => {
  const srv = createServer((q, r) => { if (q.url.endsWith("/empty")) { r.statusCode = 201; r.end(); } else if (q.url.endsWith("/obj")) { r.setHeader("content-type", "application/json"); r.end("{}"); } else { r.setHeader("content-type", "application/json"); r.end('{"a":1}'); } });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const gh = client({ token: "x", repo: "o/r", api: `http://127.0.0.1:${srv.address().port}` });
    assert.equal(await gh.post("/empty", {}), null);
    assert.deepEqual(await gh.post("/obj", {}), {});
    assert.deepEqual(await gh.get("/x"), { a: 1 });
  } finally { srv.close(); }
});
