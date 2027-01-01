// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cadence, MISSED_MS, WINDOW_MS } from "../train/cadence.mjs";
import { reserveCandidate } from "../train/requeue.mjs";
import { awaitTrain, LIMIT_MS, POLL_MS } from "../train/await-train.mjs";
import { MAX_STARTS, startPublisher } from "../train/start-publisher.mjs";
import { parseWorkflowYaml } from "../workflow-policy.mjs";
const A = "a".repeat(40), B = "b".repeat(40);
const C = "c".repeat(40), D = "d".repeat(40), E = "e".repeat(40), F = "f".repeat(40);
const dispatchOf = (sha) => ["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: sha } }];
// #3250: a reservation's own train takes the owner GUI Mac; cadence never asks for it.
const reservationOf = (sha) => ["/actions/workflows/train.yml/dispatches", { ref: "main", inputs: { expected_sha: sha, owner_gui: "true" } }];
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
    pages: async (path) => ({ complete: true, items: path.includes("head_sha=") ? runs.filter((r) => path.includes("head_sha=" + r.head_sha))
      : path.includes("status=") ? runs.filter((r) => path.includes("status=" + r.status)) : runs }),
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
  assert.deepEqual(posts, [reservationOf(B)]);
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
    assert.deepEqual(posts, [reservationOf(B)]);
  }
  const valid = { ...run(A), id: 1, display_title: "main train " + A, conclusion: "failure" };
  const wrong = { ...valid, id: 2, display_title: "main train nonsense" };
  const { gh, posts } = world({ runs: [wrong, valid] });
  assert.match((await reserveCandidate({ gh, sha: A })).why, /owner_gui=true/);
  assert.deepEqual(posts, []);
});


test("#3250: at main's head a reservation starts its own owner_gui train; an older candidate is refused", async () => {
  // A rerun of the head's cadence train would keep its inputs and measure hosted again.
  const cadenceTrain = { ...run(B), id: 1, display_title: "main train " + B };
  const head = world({ runs: [cadenceTrain] });
  assert.equal((await reserveCandidate({ gh: head.gh, sha: B })).dispatch, true);
  assert.deepEqual(head.posts, [reservationOf(B)]);
  for (const dryRun of [true, false]) {
    const older = world({ head: C, runs: [cadenceTrain] });
    const result = await reserveCandidate({ gh: older.gh, sha: B, dryRun });
    assert.equal(result.run, null);
    assert.equal(result.dispatch, undefined);
    assert.ok(result.why.includes("gh workflow run train.yml --ref main -f owner_gui=true -f expected_sha=" + B));
    assert.deepEqual(older.posts, []);
  }
  // Main moves before the dispatch: nothing starts.
  const moved = world({ runs: [cadenceTrain] });
  moving(moved.gh, [B, C]);
  assert.match((await reserveCandidate({ gh: moved.gh, sha: B })).why, /current main/);
  assert.deepEqual(moved.posts, []);
});

test("reservation rechecks the requested SHA immediately before dispatch", async () => {
  const valid = { ...run(A), id: 1, display_title: "main train " + A, conclusion: "failure" };
  const { gh, posts } = world({ head: A, runs: [valid] });
  const read = gh.pages;
  let reads = 0;
  gh.pages = async (path) => {
    if (path.includes("head_sha=") && ++reads === 2) {
      return { complete: true, items: [{ ...valid, run_attempt: 2 }] };
    }
    return read(path);
  };
  const result = await reserveCandidate({ gh, sha: A });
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
  // Inside the four hours of the finding, outside the three of the admission rule (#2804).
  const rerun = { ...run(A), run_attempt: 2, run_started_at: new Date(now - WINDOW_MS - 60_000).toISOString() };
  const { gh, posts } = world({ runs: [{ ...run(A), id: 2 }, rerun] });
  jobReads(gh, [1]);
  assert.deepEqual(await cadence({ gh, now, dispatch: true }), { sha: B, changed: true, missed: true, dispatched: true });
  assert.deepEqual(posts, [dispatchOf(B)]);
  assert.match(warn.mock.calls[0].arguments[0], /^::warning::cannot read train 1: .*HTTP 502/);
});

test("#2619: a listed train rerun during the selection is not doubled", async () => {
  // A rerun of a train cancelled before any job keeps the run id and raises the attempt. A rerun that was
  // cancelled before any job again is still no request.
  const cancelled = { ...run(B), id: 2, conclusion: "cancelled" };
  for (const [rerun, dispatched] of [[run(B, "queued"), false], [cancelled, true]]) {
    const runs = [cancelled, run(A)];
    const { gh, posts } = world({ runs });
    const get = gh.get;
    gh.get = async (path) => {
      if (path.startsWith("/commits/")) runs[0] = { ...rerun, id: 2, run_attempt: 2 };
      return get(path);
    };
    assert.equal((await cadence({ gh, now, dispatch: true })).dispatched, dispatched);
    assert.deepEqual(posts, dispatched ? [dispatchOf(B)] : []);
  }
});

// #2756: a train started with the workflow token raises no workflow_run. Its last job starts the publisher, which waits for
// the attempt to complete; the sweep starts it when that failed.
const workflow = (name) => parseWorkflowYaml(fs.readFileSync(new URL("../../.github/workflows/" + name, import.meta.url), "utf8")).doc;
const expression = (text, scope) => Function(...Object.keys(scope), "return " + text.replace(/^\$\{\{|\}\}$/g, ""))(...Object.values(scope));
const minutes = (n) => new Date(now + n * 60_000).toISOString();
const finished = (over = {}) => ({ ...run(A), id: 10, actor: { login: "github-actions[bot]" }, updated_at: minutes(0), ...over });
const titled = (train) => "train-ok train " + train.id + " attempt " + train.run_attempt;
const publisherRun = (over = {}) => ({ id: 90, path: ".github/workflows/train-ok.yml", head_branch: "main", event: "workflow_run", run_attempt: 1,
  display_title: "train-ok", status: "completed", conclusion: "success", created_at: minutes(1), run_started_at: minutes(1), publish: "success", ...over });
const startOf = (train) => ["/actions/workflows/train-ok.yml/dispatches", { ref: "main", inputs: { train_run_id: String(train.id), train_attempt: String(train.run_attempt) } }, { retry: false }];

// Runs the last job as GitHub would, with a fake gh, once every job it needs ended with `result`.
function lastJob(t, train, result) {
  const job = workflow("train.yml").jobs["start-train-ok"];
  const github = { repository: "modelplan/modelplan", ref: "refs/heads/main", ref_protected: true };
  const needs = Object.fromEntries(job.needs.map((id) => [id, { result }]));
  const runs = (over = {}, vars = { MAIN_TRAIN: "on" }) => expression(job.if, { always: () => true, needs, vars, github: { ...github, ...over } });
  assert.deepEqual([runs({ ref: "refs/heads/x" }), runs({ ref_protected: false }), runs({ repository: "fork/modelplan" }), runs({}, {})], [false, false, false, false]);
  if (!runs()) return [];
  const dir = fs.mkdtempSync(join(tmpdir(), "start-train-ok-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(join(dir, "gh"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$CALLS"\n', { mode: 0o755 });
  const calls = join(dir, "calls");
  for (const step of job.steps) {
    const out = spawnSync("bash", ["-e", "-c", step.run], { env: { PATH: dir + ":" + process.env.PATH, CALLS: calls, GITHUB_REF: "refs/heads/main",
      GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_RUN_ID: String(train.id), GITHUB_RUN_ATTEMPT: String(train.run_attempt) } });
    assert.equal(out.status, 0, out.stderr.toString());
  }
  return fs.readFileSync(calls, "utf8").trim().split("\n");
}
const startCall = (train) => `api --method POST repos/modelplan/modelplan/actions/workflows/train-ok.yml/dispatches -f ref=main -f inputs[train_run_id]=${train.id} -f inputs[train_attempt]=${train.run_attempt}`;

// Sweeps every ten minutes. GitHub lists each dispatched publisher run; `ends` is how it ends.
async function sweeps({ trains, publishers = [], count = 4, ends = {}, before = () => {} }) {
  const listed = [...publishers], posts = [];
  for (let n = 1; n <= count; n++) {
    before(n);
    await startPublisher({ gh: {
      runJobs: async () => [],
      all: async (path) => {
        if (path === "/actions/workflows/train.yml/runs?branch=main") return trains;
        if (path === "/actions/workflows/train-ok.yml/runs?branch=main") return [...listed];
        const id = /^\/actions\/runs\/(\d+)\/attempts\/1\/jobs$/.exec(path)?.[1];
        if (id) return [{ name: "requeue", conclusion: "success" }, { name: "publish", conclusion: listed.find((r) => r.id === Number(id)).publish }];
        throw new Error("unexpected " + path);
      },
      post: async (path, body, options) => {
        posts.push([path, body, options]);
        listed.unshift(publisherRun({ id: 100 + n, event: "workflow_dispatch", created_at: minutes(10 * n), run_started_at: minutes(10 * n),
          display_title: `train-ok train ${body.inputs.train_run_id} attempt ${body.inputs.train_attempt}`, ...ends }));
      },
    } });
  }
  return posts;
}
for (const [what, result, conclusion] of [["green", "success", "success"], ["red", "failure", "failure"], ["cancelled", "cancelled", "cancelled"]]) {
  test(`#2756: a ${what} train starts the publisher once through its last job, and the sweep adds none`, async (t) => {
    const train = finished({ conclusion });
    assert.deepEqual(lastJob(t, train, result), [startCall(train)]);
    // That publisher began before the train was completed.
    const early = publisherRun({ event: "workflow_dispatch", display_title: titled(train), created_at: minutes(-1), run_started_at: minutes(-1) });
    assert.deepEqual(await sweeps({ trains: [train], publishers: [early] }), []);
  });
  test(`#2756: a ${what} train whose last job failed to start the publisher gets exactly one start from the sweep`, async () => {
    const train = finished({ conclusion });
    const older = publisherRun({ created_at: minutes(-30), run_started_at: minutes(-30) });
    assert.deepEqual(await sweeps({ trains: [train], publishers: [older] }), [startOf(train)]);
  });
}
test("#4149: the sweep releases only a still queued first-attempt headless owner job after ten minutes", async () => {
  const active = run(A, "in_progress");
  const job = { id: 91, name: "train-native-headless / native-headless (macos-latest)", run_id: active.id,
    run_attempt: 1, head_sha: A, labels: ["self-hosted", "modelplan-mac-nongui"], status: "queued" };
  const shared = { ...job, id: 92, name: "hosted-mac-cockpit", labels: ["macos-15"], runner_name: "GitHub Actions 1" };
  const finished = [
    { ...shared, status: "completed", conclusion: "success" },
    { ...shared, id: 98, name: "hosted-mac-dock", status: "completed", conclusion: "success" },
    { ...shared, id: 95, name: "hosted-mac-evidence-v3", status: "completed", conclusion: "success" },
    { ...shared, id: 96, name: "train-native / native-hosted-gui (macos-15)", status: "completed", conclusion: "success" },
    { ...shared, id: 93, name: "fallback", status: "completed", conclusion: "skipped" },
    { ...shared, id: 94, name: "report", status: "completed", conclusion: "neutral" },
  ];
  const sweep = async (minutes, over = {}, { fresh = active, extra = finished, started = false, next = 1 } = {}) => {
    const posts = [];
    let reads = 0;
    const waiting = { ...job, created_at: new Date(now - minutes * 60_000).toISOString(), ...over };
    const gh = {
      all: async () => [active],
      runJobs: async () => [++reads > 1 && started ? { ...waiting, status: "in_progress" } : waiting, ...extra],
      get: async () => posts.length ? { ...active, run_attempt: next, status: "completed", conclusion: "cancelled" } : fresh,
      post: async (path) => posts.push(path),
    };
    await startPublisher({ gh, now: () => now });
    return posts;
  };
  assert.deepEqual(await sweep(9), []);
  assert.deepEqual(await sweep(10), ["/actions/runs/1/cancel", "/actions/runs/1/rerun-failed-jobs"]);
  assert.deepEqual(await sweep(11), ["/actions/runs/1/cancel", "/actions/runs/1/rerun-failed-jobs"]);
  const instead = (over) => [{ ...finished[0], ...over }, ...finished.slice(1)];
  assert.deepEqual(await sweep(30, {}, { extra: instead({ status: "in_progress", conclusion: null, started_at: new Date(now - 30 * 60_000).toISOString() }) }), []);
  assert.deepEqual(await sweep(11, {}, { extra: instead({ status: "queued", conclusion: null }) }), []);
  assert.deepEqual(await sweep(11, {}, { extra: instead({ conclusion: "failure", steps: [{ name: "Tests", conclusion: "failure" }] }) }), []);
  for (const name of [shared.name, "hosted-mac-dock", "hosted-mac-evidence-v3", "train-native / native-hosted-gui (macos-15)"]) {
    assert.deepEqual(await sweep(11, {}, { extra: finished.filter((j) => j.name !== name) }), [], name + " is not listed yet");
    assert.deepEqual(await sweep(11, {}, { extra: finished.map((j) => j.name === name ? { ...j, conclusion: "skipped" } : j) }), [], name + " was skipped");
  }
  assert.deepEqual(await sweep(11, { status: "in_progress", runner_name: "owner" }), []);
  assert.deepEqual(await sweep(11, { labels: ["macos-latest"] }), []);
  assert.deepEqual(await sweep(11, {}, { fresh: { ...active, run_attempt: 2 } }), []);
  assert.deepEqual(await sweep(11, {}, { fresh: { ...active, path: ".github/workflows/desktop.yml" } }), []);
  assert.deepEqual(await sweep(11, {}, { started: true }), []);
  assert.deepEqual(await sweep(11, {}, { next: 2 }), ["/actions/runs/1/cancel"]);
  assert.deepEqual(await sweep(11, {}, { extra: [...finished, { ...job, id: 97, status: "in_progress", runner_name: "owner" }] }), []);
});

test("#2756: a rerun of failed jobs starts the publisher again, for the new attempt", (t) => {
  const { jobs } = workflow("train.yml");
  const behind = (id, seen = new Set()) => { for (const k of [jobs[id].needs ?? []].flat()) if (!seen.has(k)) { seen.add(k); behind(k, seen); } return seen; };
  // GitHub reruns the failed jobs and every job that depends on them.
  assert.deepEqual([...behind("start-train-ok")].sort(), Object.keys(jobs).filter((id) => id !== "start-train-ok").sort());
  const second = finished({ run_attempt: 2 });
  assert.deepEqual(lastJob(t, second, "success"), [startCall(second)]);
});

test("#2756: a publisher that begins early waits for its attempt, and a timeout fails", async () => {
  const wait = async (states, { run: id = "10", attempt = "1" } = {}) => {
    let clock = now, reads = 0;
    const gh = { get: async (path) => { assert.equal(path, "/actions/runs/10"); return finished(states[Math.min(reads++, states.length - 1)]); } };
    const result = await awaitTrain({ gh, run: id, attempt, now: () => clock, sleep: async (ms) => { clock += ms; } });
    return { result, reads, waited: clock - now };
  };
  const running = { status: "in_progress", conclusion: null };
  const early = await wait([running, running, {}]);
  assert.deepEqual([early.reads, early.waited, early.result.status], [3, 2 * POLL_MS, "completed"]);
  assert.equal((await wait([{}])).waited, 0);
  assert.equal((await wait([{}, { ...running, run_attempt: 2 }, { run_attempt: 2 }], { attempt: "2" })).reads, 3, "attempt 1 is not attempt 2");
  assert.equal((await wait([{ ...running, run_attempt: 2 }])).reads, 1, "a newer attempt runs only after this one was completed");
  await assert.rejects(wait([running]), /attempt 1 is not completed after 5 minutes/);
  assert.equal(LIMIT_MS, 5 * 60_000);
  await assert.rejects(wait([{ path: ".github/workflows/other.yml" }]), /not a main train/);
  for (const bad of [{ attempt: "" }, { run: "" }, { run: "10/x" }, { attempt: "0" }]) await assert.rejects(wait([{}], bad), /must be a positive number/);
});
test("#2795: a read that ends at or after the deadline is not accepted", async () => {
  const read = async (took, over = {}) => {
    let clock = now;
    return awaitTrain({ gh: { get: async () => { clock += took; return finished(over); } }, run: "10", attempt: "1", now: () => clock, sleep: async (ms) => { clock += ms; } });
  };
  assert.equal((await read(LIMIT_MS - 1)).status, "completed");
  for (const took of [LIMIT_MS, LIMIT_MS + 1]) for (const over of [{}, { run_attempt: 2 }])
    await assert.rejects(read(took, over), /attempt 1 is not completed after 5 minutes/, took + " " + JSON.stringify(over));
});
test("#2795: a slow read is given only the time that is left", async (t) => {
  // The second read starts 30 ms before the deadline and takes three seconds.
  let clock = now, reads = 0, slow;
  t.after(() => clearTimeout(slow));
  const gh = { get: () => (++reads === 1 ? Promise.resolve(finished({ status: "in_progress", conclusion: null })) : new Promise((ok) => { slow = setTimeout(ok, 3_000, finished()); })) };
  const started = Date.now();
  await assert.rejects(awaitTrain({ gh, run: "10", attempt: "1", now: () => clock, sleep: async () => { clock = now + LIMIT_MS - 30; } }), /attempt 1 is not completed after 5 minutes/);
  assert.equal(reads, 2);
  assert.ok(Date.now() - started < 3_000);
});

test("#2756: nothing in train-ok.yml runs before the wait ended, and without the inputs nothing waits", () => {
  const { jobs, on } = workflow("train-ok.yml");
  assert.deepEqual(Object.entries(on.workflow_dispatch.inputs).map(([name, input]) => [name, input.required]), [["candidate_sha", false], ["train_run_id", false], ["train_attempt", false]]);
  assert.deepEqual(jobs.wait.permissions, { contents: "read", actions: "read" });
  assert.equal(jobs.wait.steps.at(-1).run, "node scripts/train/await-train.mjs");
  assert.ok(jobs.wait["timeout-minutes"] * 60_000 > LIMIT_MS, "the script reports the timeout, not the runner");
  const github = { repository: "modelplan/modelplan", ref: "refs/heads/main", event_name: "workflow_dispatch", event: {} };
  const vars = { MAIN_TRAIN: "on" };
  const waits = (inputs) => expression(jobs.wait.if, { github, vars, inputs: { train_run_id: "", train_attempt: "", ...inputs } });
  assert.deepEqual([waits({}), waits({ train_run_id: "10", train_attempt: "1" }), waits({ train_run_id: "10" }), waits({ train_attempt: "1" })], [false, true, true, true]);
  const inputs = { candidate_sha: "", train_run_id: "10", train_attempt: "1" };
  for (const [result, allowed] of [["success", true], ["skipped", true], ["failure", false], ["cancelled", false]]) for (const name of ["requeue", "publish"]) {
    assert.ok([jobs[name].needs].flat().includes("wait"));
    const needs = { wait: { result }, requeue: { result: result === "failure" ? "skipped" : "success", outputs: { pending: "" } } };
    assert.equal(expression(jobs[name].if, { github, vars, inputs, needs, cancelled: () => false }), allowed, name + " after " + result);
  }
});

test("#2756: the sweep starts none for an evaluated or running train", async () => {
  for (const event of ["workflow_run", "workflow_dispatch"]) for (const over of [{}, { status: "queued", conclusion: null }, { status: "in_progress", conclusion: null }])
    assert.deepEqual(await sweeps({ trains: [finished()], publishers: [publisherRun({ event, ...over })] }), [], event + " " + JSON.stringify(over));
  assert.deepEqual(await sweeps({ trains: [] }), []);
  assert.deepEqual(await sweeps({ trains: [finished({ status: "in_progress", conclusion: null })] }), []);
});
test("#2756: a candidate reservation, a requeue and another attempt's publisher are no evaluation", async () => {
  const train = finished({ run_attempt: 2 });
  for (const publisher of [
    publisherRun({ event: "workflow_dispatch", display_title: "train-ok candidate " + A }),
    publisherRun({ publish: "skipped" }),
    publisherRun({ display_title: titled({ ...train, run_attempt: 1 }), publish: "skipped", created_at: minutes(-20), run_started_at: minutes(-20) }),
    publisherRun({ display_title: titled({ ...train, run_attempt: 1 }), created_at: minutes(-20), run_started_at: minutes(-20) }),
  ]) assert.deepEqual(await sweeps({ trains: [train], publishers: [publisher] }), [startOf(train)], publisher.display_title);
});
test("#2756: a later updated_at of an evaluated attempt starts nothing, and never resets the start limit", async () => {
  const moving = () => { const train = finished(); return { trains: [train], count: 6, before: (n) => { train.updated_at = minutes(10 * n + 5); } }; };
  assert.deepEqual(await sweeps({ ...moving(), publishers: [publisherRun({ display_title: titled(finished()) })] }), []);
  assert.equal((await sweeps({ ...moving(), ends: { conclusion: "failure", publish: "failure" } })).length, MAX_STARTS);
  assert.deepEqual(await sweeps({ ...moving(), publishers: [publisherRun()] }), [startOf(finished())], "a run that names no attempt: one extra, harmless start");
});
test("#2756: a rerun that finishes after a newer train is a finished attempt of its own", async () => {
  const newer = finished({ id: 11, head_sha: B }), rerun = finished({ run_attempt: 2, updated_at: minutes(5) });
  assert.deepEqual(await sweeps({ trains: [newer, rerun], publishers: [publisherRun({ display_title: titled(newer) })] }), [startOf(rerun)]);
});
test("#2756: a publisher that keeps failing or only requeues is not started on every sweep", async () => {
  for (const ends of [{ conclusion: "failure", publish: "skipped" }, { publish: "skipped" }])
    assert.equal((await sweeps({ trains: [finished()], ends, count: 6 })).length, MAX_STARTS);
});
test("#2756: only the scheduled owner-evidence job runs the backstop, and its evidence step still runs after a failed start", () => {
  const sweep = workflow("mac-compile-sweep.yml");
  const command = "node scripts/train/start-publisher.mjs";
  const jobs = Object.entries(sweep.jobs).filter(([, job]) => (job.steps ?? []).some((step) => step.run === command));
  assert.deepEqual(jobs.map(([name]) => name), ["owner-evidence"]);
  const { steps, permissions } = jobs[0][1];
  assert.equal(permissions.actions, "write");
  assert.deepEqual(sweep.permissions, { contents: "read" });
  assert.deepEqual(steps.find((step) => step.run === command).env, { GITHUB_TOKEN: "${{ github.token }}" });
  assert.equal(steps.at(-1).run, "node scripts/train/owner-evidence.mjs");
  assert.equal(steps.at(-1).if, "${{ !cancelled() }}");
});

// #2804: merges start the cadence too, and one admission rule allows at most one train in three hours.
const HOUR = 60 * 60_000;
const iso = (at) => new Date(at).toISOString();
const request = (at, over = {}) => ({ ...run(A), id: 7, created_at: iso(at), run_started_at: iso(at), ...over });

// Main moves with every merge and each dispatch is listed as a queued train.
function mainLine(runs = [request(now - 10 * HOUR)]) {
  const state = { at: now, head: B };
  // The merged commits are new, so no missed tick is found.
  const { gh, posts } = world({ runs, changedAt: now });
  const { get, post } = gh;
  gh.get = async (path) => path === "/git/ref/heads/main" ? { object: { sha: state.head } } : get(path);
  gh.post = async (path, body, ...rest) => {
    runs.unshift(request(state.at, { id: 100 + runs.length, head_sha: body.inputs?.expected_sha ?? state.head, status: "queued", conclusion: null }));
    return post(path, body, ...rest);
  };
  const merge = (head, after) => {
    Object.assign(state, { head, at: now + after });
    return cadence({ gh, dispatch: true, now: state.at });
  };
  return { gh, posts, merge, runs };
}

const mergeEvent = (over = {}) => ({ conclusion: "success", event: "push", head_branch: "main", head_repository: { full_name: "modelplan/modelplan" }, ...over });
function starts({ event_name = "workflow_run", schedule, workflow_run = mergeEvent(), ...context } = {}, vars = { MAIN_TRAIN: "on" }) {
  const github = { repository: "modelplan/modelplan", ref: "refs/heads/main", ref_protected: true, event_name,
    event: event_name === "workflow_run" ? { workflow_run } : { schedule }, ...context };
  return expression(workflow("train-cadence.yml").jobs.dispatch.if, { github, vars });
}

test("#2955: a ci run of a push to main, the hourly schedule and a manual start run the one job", () => {
  const { on, jobs, permissions, concurrency } = workflow("train-cadence.yml");
  assert.deepEqual(Object.keys(on), ["schedule", "workflow_run", "workflow_dispatch"]);
  assert.deepEqual(on.schedule, [{ cron: "17 * * * *" }]);
  assert.deepEqual(on.workflow_run, { workflows: ["ci"], types: ["completed"], branches: ["main"] });
  assert.equal(workflow("ci.yml").name, "ci");
  assert.deepEqual(Object.keys(jobs), ["dispatch"]);
  assert.deepEqual(permissions, { contents: "read" });
  assert.deepEqual(jobs.dispatch.permissions, { contents: "read", actions: "write" });
  // A workflow-level group would let a run with a skipped job replace a waiting start.
  assert.equal(concurrency, undefined);
  assert.deepEqual(jobs.dispatch.concurrency, { group: "train-cadence", "cancel-in-progress": false });
  assert.equal(jobs.dispatch.steps[0].with.ref, "${{ github.sha }}");
  assert.equal(starts(), true);
  // #3336: the push run repeats no job of the merge group, so it ends as skipped.
  assert.equal(starts({ workflow_run: mergeEvent({ conclusion: "skipped" }) }), true);
  assert.equal(starts({ event_name: "schedule", schedule: "17 * * * *" }), true);
  assert.equal(starts({ event_name: "schedule", schedule: "17 */3 * * *" }), false);
  assert.equal(starts({ event_name: "workflow_dispatch" }), true);
});

test("#2804: another repository, branch or event is refused", () => {
  assert.equal(starts(), true, "control: this repository's green push run on main");
  assert.equal(starts({ workflow_run: mergeEvent({ conclusion: "skipped", event: "pull_request" }) }), false);
  for (const workflow_run of [mergeEvent({ head_repository: { full_name: "fork/modelplan" } }), mergeEvent({ head_branch: "topic" }),
    mergeEvent({ event: "pull_request" }), mergeEvent({ event: "merge_group" }), mergeEvent({ event: "workflow_dispatch" }),
    mergeEvent({ conclusion: "failure" }), mergeEvent({ conclusion: "cancelled" })]) assert.equal(starts({ workflow_run }), false, JSON.stringify(workflow_run));
  for (const context of [{ repository: "fork/modelplan" }, { ref: "refs/heads/topic" }, { ref_protected: false }, { event_name: "push" }, { event_name: "schedule", schedule: "47 * * * *" }])
    assert.equal(starts(context), false, JSON.stringify(context));
  assert.equal(starts({}, {}), false, "MAIN_TRAIN off");
});

test("#2804: two merges within three hours start one train", async () => {
  assert.equal(starts(), true);
  const { posts, merge, runs } = mainLine();
  assert.equal((await merge(B, 0)).dispatched, true);
  const train = runs[0].id;
  for (const after of [1, HOUR, WINDOW_MS - 1])
    assert.deepEqual(await merge(C, after), { sha: C, changed: true, missed: false, dispatched: false, held: train });
  assert.deepEqual(posts, [dispatchOf(B)]);
});

test("#2804: a merge after three hours without a schedule tick starts one", async () => {
  assert.equal(starts(), true);
  const { posts, merge } = mainLine();
  await merge(B, 0);
  assert.equal((await merge(C, WINDOW_MS)).dispatched, true);
  assert.deepEqual(posts, [dispatchOf(B), dispatchOf(C)]);
});

test("#2804: a queued, running or finished train counts, and a rerun counts from its own start", async () => {
  const recent = now - HOUR;
  const held = [...["queued", "pending", "waiting", "requested", "in_progress"].map((status) => request(recent, { status, conclusion: null })),
    request(recent), request(recent, { conclusion: "failure" }), request(now - 10 * HOUR, { run_attempt: 2, run_started_at: iso(recent) })];
  for (const train of held) {
    const { posts, merge } = mainLine([train]);
    assert.equal((await merge(B, 0)).held, train.id, train.status + " attempt " + train.run_attempt);
    assert.deepEqual(posts, []);
  }
});

test("#2804: a train cancelled without jobs, a skipped plan and a dispatch that main had left do not count", async () => {
  const cancelled = request(now - HOUR, { conclusion: "cancelled" });
  for (const [train, jobsByRun, dispatched] of [
    [cancelled, {}, true],
    [cancelled, { 7: [{ name: "plan", conclusion: "success" }] }, false],
    [request(now - HOUR), { 7: [{ name: "plan", conclusion: "skipped" }] }, true],
    [request(now - HOUR, { display_title: "main train " + B, conclusion: "failure" }), {}, true],
  ]) {
    const { gh, posts } = world({ runs: [train, request(now - 10 * HOUR, { id: 1 })], jobsByRun });
    assert.equal((await cadence({ gh, now, dispatch: true })).dispatched, dispatched);
    assert.equal(posts.length, dispatched ? 1 : 0);
  }
});

test("#2804: a train requested for another head during the selection holds the dispatch", async () => {
  const runs = [request(now - 10 * HOUR)];
  const { gh, posts } = world({ runs });
  const get = gh.get;
  gh.get = async (path) => {
    if (path.startsWith("/commits/") && runs.length === 1) runs.unshift(request(now, { id: 8, head_sha: C, status: "queued", conclusion: null }));
    return get(path);
  };
  assert.equal((await cadence({ gh, now, dispatch: true })).held, 8);
  assert.deepEqual(posts, []);
});

test("#2804: trains that cannot be read start none", async () => {
  const old = request(now - 10 * HOUR);
  const broken = [
    [(gh) => { gh.pages = async () => { throw new Error("HTTP 502"); }; }, /HTTP 502/],
    [(gh) => { jobReads(gh, [8]); }, /HTTP 502/],
    [(gh, runs) => { delete runs[0].created_at; delete runs[0].run_started_at; }, /cannot establish when train 8/],
  ];
  for (const [breaks, message] of broken) {
    // Attempt 2 of an older train, started an hour ago: only the admission rule reads its jobs.
    const runs = [request(now - 10 * HOUR, { id: 9 }), request(now - 10 * HOUR, { id: 8, run_attempt: 2, run_started_at: iso(now - HOUR) })];
    const { gh, posts } = world({ runs });
    runs.reverse();
    breaks(gh, runs);
    await assert.rejects(cadence({ gh, now, dispatch: true }), message);
    assert.deepEqual(posts, []);
  }
  const { gh, posts } = world({ runs: [old] });
  assert.equal((await cadence({ gh, now, dispatch: true })).dispatched, true, "control: the same read without a fault");
  assert.equal(posts.length, 1);
});

test("#2804: a candidate reservation uses the same rule with or without a previous train", async () => {
  const candidate = request(now - 10 * HOUR, { id: 6, head_sha: C, conclusion: "failure" });
  for (const sha of [B, C]) {
    for (const [age, allowed] of [[WINDOW_MS - 1, false], [WINDOW_MS, true]]) {
      const { gh, posts } = world({ head: sha, runs: [request(now - age, { status: "in_progress", conclusion: null }), candidate] });
      const result = await reserveCandidate({ gh, sha, now });
      assert.deepEqual(posts, allowed ? [reservationOf(sha)] : [], sha + " " + age);
      if (!allowed) assert.match(result.why, /train 7 was requested within the last three hours/);
    }
    const { gh, posts } = world({ head: sha, runs: [candidate] });
    const pages = gh.pages;
    gh.pages = async (path, ...rest) => { if (path.endsWith("?branch=main")) throw new Error("HTTP 502"); return pages(path, ...rest); };
    await assert.rejects(reserveCandidate({ gh, sha, now }), /HTTP 502/);
    assert.deepEqual(posts, []);
  }
});

// The two scripts import each other: each has to run as the entry point too.
test("#2804: cadence.mjs and requeue.mjs both dispatch when run as scripts", () => {
  const stub = `globalThis.fetch = async (url, { method }) => {
    const reply = (body) => new Response(body === null ? null : JSON.stringify(body), { status: body === null ? 204 : 200 });
    if (method === "POST") { console.log("POSTED " + new URL(url).pathname); return reply(null); }
    if (url.includes("/git/ref/heads/main")) return reply({ object: { sha: "${B}" } });
    if (url.includes("/commits/")) return reply({ commit: { committer: { date: new Date().toISOString() } }, parents: [] });
    return reply({ workflow_runs: [] });
  };`;
  const repo = "modelplan/modelplan";
  const env = { PATH: process.env.PATH, GITHUB_TOKEN: "x", GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main" };
  for (const [script, args, more] of [
    ["cadence.mjs", ["dispatch"], { GITHUB_WORKFLOW_REF: repo + "/.github/workflows/train-cadence.yml@refs/heads/main" }],
    ["requeue.mjs", [], { GITHUB_EVENT_NAME: "workflow_dispatch", TRAIN_CANDIDATE_SHA: B, GITHUB_ACTOR_ID: "11829005", GITHUB_ACTOR: "guanbear", GITHUB_TRIGGERING_ACTOR: "guanbear" }],
  ]) {
    const out = spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(stub),
      new URL("../train/" + script, import.meta.url).pathname, ...args], { env: { ...env, ...more }, encoding: "utf8" });
    assert.equal(out.status, 0, script + ": " + out.stderr);
    assert.match(out.stdout, /POSTED \/repos\/modelplan\/modelplan\/actions\/workflows\/train\.yml\/dispatches/, script);
  }
});
