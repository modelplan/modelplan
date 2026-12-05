// SPDX-License-Identifier: MIT
// A rate-limited merge-gates evaluation is retried after the budget reset (2026-12-05: queue head #1446 stayed pending for an hour).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWakeNote, wakeNote, wakeTargets } from "../merge-gates/budget.mjs";
import { WAKE_DEFAULT_MS, WAKE_MAX_MS, WAKE_SLACK_MS, main, wakeDelay } from "../merge-gates-wake.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

const SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const root = new URL("../../", import.meta.url);

test("wakeTargets: the group or PR each event evaluates; probes and unrelated events none", () => {
  const run = (o) => ({ workflow_run: { event: "merge_group", head_branch: "gh-readonly-queue/main/pr-1-x", head_sha: SHA, ...o } });
  assert.deepEqual(wakeTargets("workflow_run", run({})), [{ group_sha: SHA }]);
  assert.deepEqual(wakeTargets("workflow_run", run({ head_branch: "main" })), []);
  assert.deepEqual(wakeTargets("workflow_run", run({ event: "pull_request", pull_requests: [{ number: 7 }, { number: 7 }, { number: 9 }] })), [{ pr: "7" }, { pr: "9" }]);
  assert.deepEqual(wakeTargets("workflow_run", run({ event: "workflow_dispatch", display_title: "desktop PR GUI #12 @ " + SHA })), [{ pr: "12" }]);
  assert.deepEqual(wakeTargets("issue_comment", { issue: { number: 5, pull_request: {} } }), [{ pr: "5" }]);
  assert.deepEqual(wakeTargets("issue_comment", { issue: { number: 5 } }), []);
  assert.deepEqual(wakeTargets("workflow_dispatch", { inputs: { group_sha: SHA } }), [{ group_sha: SHA }]);
  assert.deepEqual(wakeTargets("workflow_dispatch", { inputs: { pr: "8" } }), [{ pr: "8" }]);
  assert.deepEqual(wakeTargets("workflow_dispatch", { inputs: { runner_probe: "true", group_sha: SHA } }), []);
  assert.deepEqual(wakeTargets("schedule", {}), []);
});

test("wake note round trip; malformed notes are ignored", () => {
  const at = "2026-12-05T01:54:22.000Z";
  const text = "merge-gates: rate limit. [" + wakeNote(at, [{ group_sha: SHA }, { pr: "1446" }]) + "]";
  assert.deepEqual(parseWakeNote(text), { after: Date.parse(at), targets: [{ group_sha: SHA }, { pr: "1446" }] });
  assert.equal(parseWakeNote(wakeNote(undefined, [{ pr: "3" }])).after, null);
  assert.equal(parseWakeNote("wake-after=x wake=group_sha:abc,pr:0,pr:1x"), null);
  assert.equal(parseWakeNote("no note"), null);
});

test("wakeDelay: until the reset plus slack, a default when unknown, never past the hourly window", () => {
  assert.equal(wakeDelay(1_000_000 + 600_000, 1_000_000), 600_000 + WAKE_SLACK_MS);
  assert.equal(wakeDelay(1_000_000 - 5, 1_000_000), WAKE_SLACK_MS);
  assert.equal(wakeDelay(null, 1), WAKE_DEFAULT_MS);
  assert.equal(wakeDelay(1_000_000 + 10 * 3_600_000, 1_000_000), WAKE_MAX_MS);
});

const fakeGh = (annotations) => { const posts = []; return { posts, async get(p) { if (p.includes("/jobs")) return { jobs: [{ id: 4, conclusion: "success" }, { id: 5, conclusion: "failure" }] }; return p.includes("/check-runs/5/") ? annotations : []; }, async post(p, body) { posts.push([p, body]); return null; } }; };
const env = { GITHUB_REPOSITORY: "modelplan/modelplan", RUN_ID: "9", GH_TOKEN: "x" };

test("main: waits for the reset, then dispatches each target once", async () => {
  const gh = fakeGh([{ message: "unrelated" }, { message: "limit [" + wakeNote("2026-12-05T01:54:22.000Z", [{ group_sha: SHA }, { pr: "1446" }]) + "]" }]);
  const slept = [];
  const done = await main(env, { gh, now: () => Date.parse("2026-12-05T01:37:07Z"), sleep: async (ms) => { slept.push(ms); assert.equal(gh.posts.length, 0, "no dispatch before the wait ends"); } });
  assert.deepEqual(slept, [Date.parse("2026-12-05T01:54:22Z") + WAKE_SLACK_MS - Date.parse("2026-12-05T01:37:07Z")]);
  assert.deepEqual(gh.posts, [
    ["/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { group_sha: SHA } }],
    ["/actions/workflows/merge-gates.yml/dispatches", { ref: "main", inputs: { pr: "1446" } }],
  ]);
  assert.equal(done.length, 2);
});

test("main: a failure that is not a rate limit dispatches nothing", async () => {
  const gh = fakeGh([{ message: "Process completed with exit code 1." }]);
  assert.deepEqual(await main(env, { gh, sleep: async () => assert.fail("no wait") }), []);
  assert.deepEqual(gh.posts, []);
});

test("evaluate.mjs: a group evaluation that hits the rate limit names the group and the reset in its annotation (fails before: no note)", async () => {
  const reset = Math.floor(Date.now() / 1000) + 3000;
  const server = createServer((req, res) => {
    res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000", "x-ratelimit-reset": String(reset) });
    res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "wake-"));
  try {
    const ev = join(dir, "event.json");
    writeFileSync(ev, JSON.stringify({ workflow_run: { event: "merge_group", head_branch: "gh-readonly-queue/main/pr-1-x", head_sha: SHA, id: 1 } }));
    const r = await new Promise((ok) => {
      const p = spawn(process.execPath, [new URL("../merge-gates/evaluate.mjs", import.meta.url).pathname], { env: { PATH: process.env.PATH, GITHUB_EVENT_NAME: "workflow_run", GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_TOKEN: "x", GITHUB_API_URL: "http://127.0.0.1:" + server.address().port }, timeout: 60_000 });
      let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
      p.on("close", (status) => ok({ status, out }));
    });
    const out = r.out;
    assert.notEqual(r.status, 0);
    const note = parseWakeNote(out);
    assert.ok(note, out);
    assert.deepEqual(note.targets, [{ group_sha: SHA }]);
    assert.equal(note.after, reset * 1000);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("workflow: main only, failed merge-gates runs only, hosted runner, minimal permissions, no PR code", () => {
  const p = ".github/workflows/merge-gates-wake.yml";
  const text = readFileSync(new URL(p, root), "utf8");
  assert.ok(isWorkflowFile(p));
  assert.deepEqual(workflowProblems(p, text), []);
  assert.match(text, /workflows: \[merge-gates\]/);
  assert.match(text, /conclusion == 'failure'/);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.match(text, /runs-on: ubuntu-24\.04/);
  assert.match(text, /ref: main/);
  assert.match(text, /persist-credentials: false/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /pull_request/);
});
