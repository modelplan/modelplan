// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { cadence, MISSED_MS } from "../train/cadence.mjs";
import { reserveCandidate } from "../train/requeue.mjs";
import { MAX_STARTS, startPublisher } from "../train/start-publisher.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
const A = "a".repeat(40), B = "b".repeat(40);
const C = "c".repeat(40), D = "d".repeat(40), E = "e".repeat(40), F = "f".repeat(40);
const dispatchOf = (sha) => ["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: sha } }];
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

// Successive reads of main answer with the next head; the last one stays.
function moving(gh, heads) {
  const get = gh.get;
  let reads = 0;
  gh.get = async (path) => path === "/git/ref/heads/main" ? { object: { sha: heads[Math.min(reads++, heads.length - 1)] } } : get(path);
}

test("#2722: main moving up to three times during the selection starts exactly one train, for the last head", async () => {
  for (const heads of [[B, C], [B, C, D], [B, C, D, E]]) {
    const { gh, posts } = world({ runs: [run(A)] });
    moving(gh, heads);
    const last = heads.at(-1);
    const result = await cadence({ gh, now, dispatch: true });
    assert.equal(result.sha, last);
    assert.equal(result.dispatched, true);
    assert.deepEqual(posts, [dispatchOf(last)]);
  }
});

test("#2722: a new head is selected from a fresh run listing before it is dispatched", async () => {
  const { gh, posts } = world({ runs: [] });
  const events = [];
  const { all, post } = gh;
  moving(gh, [B, C]);
  const get = gh.get;
  gh.get = async (path) => {
    const value = await get(path);
    if (path === "/git/ref/heads/main") events.push("main " + value.object.sha[0]);
    return value;
  };
  gh.all = async (path, ...rest) => {
    if (path === "/actions/workflows/train.yml/runs?branch=main") events.push("list");
    return all(path, ...rest);
  };
  gh.post = async (...args) => {
    events.push("dispatch");
    return post(...args);
  };
  await cadence({ gh, now, dispatch: true });
  assert.deepEqual(events, ["main b", "list", "main c", "list", "main c", "dispatch"]);
  assert.deepEqual(posts, [dispatchOf(C)]);
});

test("#2722: main moving on every selection starts no train and names the heads it saw", async () => {
  const { gh, posts } = world({ runs: [run(A)] });
  moving(gh, [B, C, D, E, F]);
  await assert.rejects(cadence({ gh, now, dispatch: true }), (error) => {
    assert.equal(error.message, `main changed during cadence selection 4 times, no train dispatched; heads seen: ${[B, C, D, E, F].join(", ")}`);
    return true;
  });
  assert.deepEqual(posts, []);
});

test("#2722: main moving after a selection that found nothing to do is selected again", async () => {
  const { gh, posts } = world({ runs: [run(B)] });
  moving(gh, [B, C]);
  assert.equal((await cadence({ gh, now, dispatch: true })).dispatched, true);
  assert.deepEqual(posts, [dispatchOf(C)]);
});

test("#2722: a head that got its own train while main moved gets no second one", async () => {
  const runs = [run(A)];
  const { gh, posts } = world({ runs });
  moving(gh, [B, C]);
  const get = gh.get;
  gh.get = async (path) => {
    const value = await get(path);
    if (value.object?.sha === C && runs.length === 1) runs.push({ ...run(C, "queued"), id: 2 });
    return value;
  };
  assert.deepEqual(await cadence({ gh, now, dispatch: true }), { sha: C, changed: false, missed: true, dispatched: false });
  assert.deepEqual(posts, []);
});

test("#2722: a train requested for this head during the selection is not doubled", async () => {
  // A candidate reservation dispatches the same head after the runs were listed. One cancelled before
  // any job is no request, so it does not hold the dispatch back.
  for (const [late, dispatched] of [[run(B, "queued"), false], [{ ...run(B), conclusion: "cancelled" }, true]]) {
    const runs = [run(A)];
    const { gh, posts } = world({ runs });
    const get = gh.get;
    gh.get = async (path) => {
      if (path.startsWith("/commits/") && runs.length === 1) runs.push({ ...late, id: 2 });
      return get(path);
    };
    const result = await cadence({ gh, now, dispatch: true });
    assert.equal(result.dispatched, dispatched);
    assert.equal(result.changed, dispatched);
    assert.deepEqual(posts, dispatched ? [dispatchOf(B)] : []);
  }
});

// Records every job read; the runs in `broken` answer it with a server error.
function jobReads(gh, broken = []) {
  const reads = [];
  for (const method of ["get", "all"]) {
    const read = gh[method];
    gh[method] = async (path, ...rest) => {
      const id = /^\/actions\/runs\/(\d+)\/attempts\//.exec(path)?.[1];
      if (id) reads.push(Number(id));
      if (broken.includes(Number(id))) throw new Error("GET " + path + ": HTTP 502");
      return read(path, ...rest);
    };
  }
  return reads;
}

test("#2619: a failed job-list read on an old run still dispatches", async () => {
  for (const conclusion of ["success", "cancelled"]) {
    const { gh, posts } = world({ runs: [{ ...run(A), id: 2 }, { ...run(A), conclusion }] });
    jobReads(gh, [1]);
    assert.equal((await cadence({ gh, now, dispatch: true })).dispatched, true);
    assert.deepEqual(posts, [dispatchOf(B)]);
  }
});

test("#2619: job lists are read only until the newest request and the newest started train are known", async () => {
  const runs = [{ ...run(B, "queued"), id: 4 }, { ...run(A, "queued"), id: 3 }, { ...run(A), id: 2 }, run(A)];
  const { gh } = world({ runs });
  const reads = jobReads(gh);
  await cadence({ gh, now, dispatch: true });
  assert.deepEqual(reads, [2]);
});

test("#2619: an older train rerun within four hours still satisfies the watchdog", async () => {
  const rerun = { ...run(A), run_attempt: 2, run_started_at: new Date(now - 60_000).toISOString() };
  const newest = { ...run(A), id: 2 };
  assert.equal((await cadence({ gh: world({ runs: [newest, rerun] }).gh, now })).missed, false);
  const off = world({ runs: [newest, rerun], jobsByRun: { 1: [{ name: "plan", conclusion: "skipped" }] } });
  assert.equal((await cadence({ gh: off.gh, now })).missed, true);
});

test("#2619: an unreadable older rerun keeps the finding and does not stop the dispatch", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const rerun = { ...run(A), run_attempt: 2, run_started_at: new Date(now - 60_000).toISOString() };
  const { gh, posts } = world({ runs: [{ ...run(A), id: 2 }, rerun] });
  jobReads(gh, [1]);
  assert.deepEqual(await cadence({ gh, now, dispatch: true }), { sha: B, changed: true, missed: true, dispatched: true });
  assert.deepEqual(posts, [dispatchOf(B)]);
  assert.match(warn.mock.calls[0].arguments[0], /^::warning::cannot read train 1: .*HTTP 502/);
});

// #2756: a train started with the workflow token raises no workflow_run, so the sweep starts the publisher.
const minutes = (n) => new Date(now + n * 60_000).toISOString();
const finished = (over = {}) => ({ ...run(A), id: 10, actor: { login: "github-actions[bot]" }, updated_at: minutes(0), ...over });
const publisherRun = (over = {}) => ({ id: 90, path: ".github/workflows/train-ok.yml", head_branch: "main", event: "workflow_run",
  display_title: "train-ok", status: "completed", conclusion: "success", created_at: minutes(1), run_started_at: minutes(1), ...over });
// Sweeps every ten minutes. GitHub lists each dispatched publisher run, which ends with `conclusion`.
async function sweeps({ trains, publishers = [], count = 4, conclusion = "success" }) {
  const listed = [...publishers], posts = [];
  for (let n = 1; n <= count; n++) {
    await startPublisher({ gh: {
      all: async (path) => {
        if (path === "/actions/workflows/train.yml/runs?branch=main") return trains;
        if (path === "/actions/workflows/train-ok.yml/runs?branch=main") return [...listed];
        throw new Error("unexpected " + path);
      },
      post: async (path, body, options) => {
        posts.push([path, body, options]);
        listed.unshift(publisherRun({ id: 100 + n, event: "workflow_dispatch", conclusion, created_at: minutes(10 * n), run_started_at: minutes(10 * n) }));
      },
    } });
  }
  return posts;
}
const START = ["/actions/workflows/train-ok.yml/dispatches", { ref: "main" }, { retry: false }];
for (const [what, conclusion] of [["finished green", "success"], ["finished red", "failure"], ["was cancelled by a missed Mac job", "cancelled"]]) {
  test(`#2756: a bot-started train that ${what} starts the publisher exactly once`, async () => {
    const before = publisherRun({ created_at: minutes(-30), run_started_at: minutes(-30) });
    assert.deepEqual(await sweeps({ trains: [finished({ conclusion })], publishers: [before] }), [START]);
  });
}
test("#2756: an evaluated train starts no publisher, whoever started either run", async () => {
  for (const event of ["workflow_run", "workflow_dispatch"]) for (const over of [{}, { status: "queued", conclusion: null }, { status: "in_progress", conclusion: null }])
    assert.deepEqual(await sweeps({ trains: [finished()], publishers: [publisherRun({ event, ...over })] }), [], event + " " + JSON.stringify(over));
});
test("#2756: a running train starts none, and a candidate reservation is no evaluation", async () => {
  assert.deepEqual(await sweeps({ trains: [] }), []);
  assert.deepEqual(await sweeps({ trains: [finished({ status: "in_progress", conclusion: null })] }), []);
  assert.deepEqual(await sweeps({ trains: [finished()], publishers: [publisherRun({ event: "workflow_dispatch", display_title: "train-ok candidate " + A })] }), [START]);
});
test("#2756: a rerun that finishes after a newer train is a finished attempt of its own", async () => {
  const newer = finished({ id: 11, head_sha: B, updated_at: minutes(0) });
  const rerun = finished({ run_attempt: 2, updated_at: minutes(5) });
  assert.deepEqual(await sweeps({ trains: [newer, rerun], publishers: [publisherRun()] }), [START]);
});
test("#2756: a publisher that keeps failing is not started on every sweep", async () => {
  assert.equal((await sweeps({ trains: [finished()], conclusion: "failure", count: 6 })).length, MAX_STARTS);
});
test("#2756: only the scheduled owner-evidence job starts the publisher, and its evidence step still runs after a failed start", () => {
  const workflow = parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/mac-compile-sweep.yml", import.meta.url), "utf8")).doc;
  const command = "node scripts/train/start-publisher.mjs";
  const jobs = Object.entries(workflow.jobs).filter(([, job]) => (job.steps ?? []).some((step) => step.run === command));
  assert.deepEqual(jobs.map(([name]) => name), ["owner-evidence"]);
  const { steps, permissions } = jobs[0][1];
  assert.equal(permissions.actions, "write");
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(steps.find((step) => step.run === command).env, { GITHUB_TOKEN: "${{ github.token }}" });
  assert.equal(steps.at(-1).run, "node scripts/train/owner-evidence.mjs");
  assert.equal(steps.at(-1).if, "${{ !cancelled() }}");
});
