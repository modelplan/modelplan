// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { cadence, MISSED_MS } from "../train/cadence.mjs";
import { reserveCandidate } from "../train/requeue.mjs";
const A = "a".repeat(40), B = "b".repeat(40);
const now = Date.parse("2026-12-22T08:00:00Z");
const run = (sha, status = "completed") => ({
  id: 1, head_sha: sha, path: ".github/workflows/train.yml", head_branch: "main",
  event: "workflow_dispatch", status, conclusion: status === "completed" ? "success" : null,
  run_started_at: new Date(now - MISSED_MS).toISOString(), run_attempt: 1,
});
function world({ head = B, runs = [], changedAt = now - MISSED_MS, jobsByRun = {} }) {
  const posts = [];
  const gh = {
    get: async (path) => {
      if (path === "/git/ref/heads/main") return { object: { sha: head } };
      const match = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?per_page=1$/.exec(path);
      if (match) {
        const jobs = jobsByRun[match[1]] ?? [];
        return { total_count: jobs.length, jobs: jobs.slice(0, 1) };
      }
      return { commit: { committer: { date: new Date(changedAt).toISOString() } }, parents: [{ sha: A }] };
    },
    all: async (path) => {
      const match = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(path);
      return match ? jobsByRun[match[1]] ?? [{ name: "plan", conclusion: "success" }] : runs;
    },
    pages: async (path) => ({ complete: true, items: path.includes("head_sha=") ? runs.filter((r) => path.includes("head_sha=" + r.head_sha)) : runs.filter((r) => path.includes("status=" + r.status)) }),
    post: async (path, body) => posts.push([path, body]),
  };
  return { gh, posts };
}
test("unchanged main skips the scheduled dispatch", async () => {
  const { gh, posts } = world({ runs: [run(B)] });
  assert.deepEqual(await cadence({ gh, now, dispatch: true }), { sha: B, changed: false, missed: false, dispatched: false });
  assert.deepEqual(posts, []);
  const cancelled = world({ runs: [{ ...run(B), conclusion: "cancelled" }], jobsByRun: { 1: [{ name: "plan" }] } });
  assert.equal((await cadence({ gh: cancelled.gh, now, dispatch: true })).dispatched, false);
});
test("missed tick is a finding at four hours even if a train is waiting", async () => {
  for (const changedAt of [now - MISSED_MS, now - MISSED_MS + 1]) {
    const { gh, posts } = world({ runs: [run(B, "queued"), run(A)], changedAt });
    const result = await cadence({ gh, now });
    assert.equal(result.missed, changedAt === now - MISSED_MS);
    assert.deepEqual(posts, []);
  }
});
test("changed main dispatches even while previous train is running", async () => {
  const { gh, posts } = world({ runs: [run(A, "in_progress")] });
  assert.equal((await cadence({ gh, now, dispatch: true })).dispatched, true);
  assert.deepEqual(posts, [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: B } }]]);
});
test("on-demand reservation dispatches current main while another train runs", async () => {
  const { gh, posts } = world({ runs: [run(A, "in_progress")] });
  assert.equal((await reserveCandidate({ gh, sha: B })).dispatch, true);
  assert.deepEqual(posts, [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: B } }]]);
  assert.equal((await reserveCandidate({ gh, sha: A })).run, null);
});

test("a demand dispatch that raced main does not suppress the cadence", async () => {
  const wrong = { ...run(B), display_title: "main train " + A, conclusion: "failure" };
  const { gh, posts } = world({ runs: [wrong, run(A)] });
  assert.equal((await cadence({ gh, now, dispatch: true })).dispatched, true);
  assert.equal(posts.length, 1);
});

test("demand cannot dispatch a historical SHA without an original run", async () => {
  const { gh, posts } = world({ runs: [] });
  for (const dryRun of [true, false]) {
    const result = await reserveCandidate({ gh, sha: A, dryRun });
    assert.equal(result.dispatch, undefined);
    assert.match(result.why, /current main/);
  }
  assert.deepEqual(posts, []);
});


test("cancelled run with GitHub start timestamp but zero jobs is replaced and does not satisfy watchdog", async () => {
  const cancelled = { ...run(B), id: 50902697817, conclusion: "cancelled",
    run_started_at: new Date(now - 60_000).toISOString() };
  const previous = { ...run(A), id: 1 };
  for (const dispatch of [false, true]) {
    const { gh, posts } = world({ runs: [cancelled, previous] });
    assert.deepEqual(await cadence({ gh, now, dispatch }), { sha: B, changed: true, missed: true, dispatched: dispatch });
    assert.equal(posts.length, dispatch ? 1 : 0);
  }
  const early = world({ runs: [cancelled, previous], changedAt: now - MISSED_MS + 1 });
  assert.equal((await cadence({ gh: early.gh, now })).missed, false);
});

test("reservation excludes mismatched expected SHA, including active raced runs", async () => {
  for (const status of ["completed", "in_progress", "queued"]) {
    const wrong = { ...run(B, status), id: 2, display_title: "main train " + A, conclusion: status === "completed" ? "failure" : null };
    const { gh, posts } = world({ runs: [wrong] });
    assert.equal((await reserveCandidate({ gh, sha: B })).dispatch, true);
    assert.deepEqual(posts, [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: B } }]]);
  }
  const valid = { ...run(B), id: 1, display_title: "main train " + B, conclusion: "failure" };
  const wrong = { ...valid, id: 2, display_title: "main train nonsense" };
  const { gh, posts } = world({ runs: [wrong, valid] });
  assert.equal((await reserveCandidate({ gh, sha: B })).run, valid.id);
  assert.deepEqual(posts, [["/actions/runs/1/rerun", {}]]);
});


test("reservation rechecks the requested SHA immediately before a rerun", async () => {
  const valid = { ...run(B), id: 1, display_title: "main train " + B, conclusion: "failure" };
  const { gh, posts } = world({ runs: [valid] });
  const read = gh.pages;
  let reads = 0;
  gh.pages = async (path) => {
    if (path.includes("head_sha=") && ++reads === 2) {
      return { complete: true, items: [{ ...valid, display_title: "main train " + A }] };
    }
    return read(path);
  };
  const result = await reserveCandidate({ gh, sha: B });
  assert.equal(result.run, null);
  assert.match(result.why, /window changed/);
  assert.deepEqual(posts, []);
});

test("#2613 item 3: a skipped plan neither retains the request nor satisfies the watchdog", async () => {
  const disabled = { ...run(B), id: 2, run_started_at: new Date(now - 60_000).toISOString() };
  const { gh, posts } = world({ runs: [disabled, run(A)], jobsByRun: { 2: [{ name: "plan", conclusion: "skipped" }] } });
  assert.deepEqual(await cadence({ gh, now, dispatch: true }), { sha: B, changed: true, missed: true, dispatched: true });
  assert.deepEqual(posts, [["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: B } }]]);
});
