// SPDX-License-Identifier: MIT
// D576: the merge-gates client keeps the job list of a COMPLETED run attempt for the rest of the evaluator process, keyed by
// repo, run id and attempt number, and only when every page was read. The current (not completed) attempt is always read
// fresh; errors, partial lists and filter=latest answers are never kept. The reference for every verdict is the same
// evaluation without the cache (the jobs read through ?filter=latest each time, as before D576).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import * as groupPass from "../merge-gates/group-pass.mjs";
const { passReads, prKey, queueKey, settleStack } = groupPass;
// Astra 02:24Z: a green verdict is posted only after every run whose completed attempt supplied job evidence still names that
// attempt (group-pass.mjs greenOnCurrentAttempts). Read leniently so the regression below fails on its assertions without it.
const greenOnCurrentAttempts = groupPass.greenOnCurrentAttempts ?? (async (_confirm, evaluate) => evaluate(false));
import { evaluateGroup, FAILURE, PENDING, SUCCESS } from "../merge-gates/rules.mjs";

const API = "http://gh.test";
const REPO = "o/r";

// A fake GitHub holding runs with attempts and PR reviews. Every request is logged by path; a page holds at most per_page items.
function fakeGitHub() {
  const state = { runs: new Map(), reviews: new Map(), fail: new Set(), gate: null, after: () => {} };
  const log = [];
  const run = (id) => state.runs.get(id);
  const view = (r) => { const a = r.attempts.at(-1); return { id: r.id, head_sha: r.sha, run_attempt: r.attempts.length, status: a.status, conclusion: a.status === "completed" ? (a.jobs.some((j) => j.conclusion === "failure") ? "failure" : "success") : null }; };
  const jobsOf = (r, n) => r.attempts[n - 1].jobs.map((j, k) => ({ id: r.id * 1000 + n * 100 + k, run_id: r.id, run_attempt: n, name: j.name, status: j.status ?? r.attempts[n - 1].status, conclusion: j.conclusion ?? null }));
  function page(items, url, key) {
    const per = Number(url.searchParams.get("per_page") ?? 30), at = Number(url.searchParams.get("page") ?? 1);
    const slice = items.slice((at - 1) * per, at * per);
    let link = "";
    if (at * per < items.length) { const next = new URL(url); next.searchParams.set("page", String(at + 1)); link = '<' + next + '>; rel="next"'; }
    return { body: key ? { total_count: items.length, [key]: slice } : slice, link };
  }
  async function fetch(href) {
    const url = new URL(href);
    const path = url.pathname.replace("/repos/" + REPO, "");
    log.push(path + url.search);
    if (state.gate) await state.gate; // a slow GitHub: answers wait until the test opens the gate
    if (state.fail.has(path)) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    let out, m;
    if (path === "/actions/runs") out = page([...state.runs.values()].filter((r) => r.sha === url.searchParams.get("head_sha")).map(view), url, "workflow_runs");
    else if ((m = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path))) { const r = run(Number(m[1])); assert.equal(url.searchParams.get("filter"), "latest"); out = page(jobsOf(r, r.attempts.length), url, "jobs"); }
    else if ((m = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(path))) out = page(jobsOf(run(Number(m[1])), Number(m[2])), url, "jobs");
    else if ((m = /^\/actions\/runs\/(\d+)$/.exec(path))) out = { body: view(run(Number(m[1]))), link: "" };
    else if ((m = /^\/pulls\/(\d+)\/reviews$/.exec(path))) out = page(state.reviews.get(Number(m[1])) ?? [], url, null);
    else throw new Error("fake GitHub: no route for " + path);
    const res = new Response(JSON.stringify(out.body), { status: 200, headers: out.link ? { link: out.link } : {} });
    state.after(path + url.search); // the world may change right after GitHub answered (a rerun queued)
    return res;
  }
  const addRun = (id, sha, attempts) => state.runs.set(id, { id, sha, attempts });
  const count = (re) => log.filter((p) => re.test(p)).length;
  return { state, log, fetch, addRun, count };
}

function withFake(t, gh) {
  t.mock.method(globalThis, "fetch", (url) => gh.fetch(url));
  return client({ token: "t", repo: REPO, api: API });
}

const green = (names = ["build", "test"]) => ({ status: "completed", jobs: names.map((name) => ({ name, conclusion: "success" })) });

// --- the client --------------------------------------------------------------------------------------------------------

test("a completed attempt's job list is read once per process, by attempt number, and each caller gets its own copy", async (t) => {
  const f = fakeGitHub();
  f.addRun(7, "a", [green()]);
  const gh = withFake(t, f);
  const run = (await gh.get("/actions/runs/7"));
  const one = await gh.runJobs(run);
  const two = await gh.runJobs({ ...run });
  assert.deepEqual(two, one);
  assert.notEqual(two, one, "a copy: a caller that changes its list never changes another caller's");
  two[0].name = "changed";
  assert.equal((await gh.runJobs(run))[0].name, "build");
  assert.equal(f.count(/\/attempts\/1\/jobs/), 1);
  assert.equal(f.count(/filter=latest/), 0);
  assert.equal(gh.stats.jobsCached, 2);
});

test("a run that is not completed (the current attempt) is read fresh through filter=latest every time and never kept", async (t) => {
  const f = fakeGitHub();
  f.addRun(7, "a", [{ status: "in_progress", jobs: [{ name: "build", status: "in_progress" }] }]);
  const gh = withFake(t, f);
  const run = await gh.get("/actions/runs/7");
  await gh.runJobs(run);
  await gh.runJobs(run);
  assert.equal(f.count(/\/actions\/runs\/7\/jobs\?filter=latest/), 2);
  // It completes: the newly completed attempt is read once more (by number), then kept.
  f.state.runs.get(7).attempts[0] = green(["build"]);
  const done = await gh.get("/actions/runs/7");
  assert.equal((await gh.runJobs(done))[0].conclusion, "success");
  await gh.runJobs(done);
  assert.equal(f.count(/\/attempts\/1\/jobs/), 1);
  // gh.get of a filter=latest path is never memoized either.
  await gh.get("/actions/runs/7/jobs?filter=latest");
  await gh.get("/actions/runs/7/jobs?filter=latest");
  assert.equal(f.count(/\/actions\/runs\/7\/jobs\?filter=latest$/), 2);
});

test("failed-jobs-only rerun: the new attempt is read fresh, never served from the kept first attempt", async (t) => {
  const f = fakeGitHub();
  f.addRun(7, "a", [{ status: "completed", jobs: [{ name: "build", conclusion: "success" }, { name: "mac", conclusion: "failure" }] }]);
  const gh = withFake(t, f);
  const first = await gh.get("/actions/runs/7");
  assert.equal((await gh.runJobs(first)).find((j) => j.name === "mac").conclusion, "failure");
  // Re-run failed jobs: attempt 2 starts with the green job carried over and the failed one queued.
  f.state.runs.get(7).attempts.push({ status: "in_progress", jobs: [{ name: "build", status: "completed", conclusion: "success" }, { name: "mac", status: "queued" }] });
  const second = await gh.get("/actions/runs/7");
  assert.equal(second.run_attempt, 2);
  const live = await gh.runJobs(second);
  assert.equal(live.find((j) => j.name === "mac").status, "queued");
  assert.ok(live.every((j) => j.run_attempt === 2));
  // Attempt 2 completes green: read by its own number once, then kept; attempt 1 keeps its own answer.
  f.state.runs.get(7).attempts[1] = green(["build", "mac"]);
  const done = await gh.get("/actions/runs/7");
  assert.equal((await gh.runJobs(done)).find((j) => j.name === "mac").conclusion, "success");
  await gh.runJobs(done);
  assert.equal((await gh.runJobs(first)).find((j) => j.name === "mac").conclusion, "failure", "a stale run object still gets the jobs of the attempt it names");
  assert.equal(f.count(/\/attempts\/1\/jobs/), 1);
  assert.equal(f.count(/\/attempts\/2\/jobs/), 1);
  assert.equal(f.count(/\/runs\/7\/jobs\?filter=latest/), 1);
});

test("an error, a partial list or a list that is not all of that completed attempt is never kept", async (t) => {
  const f = fakeGitHub();
  f.addRun(7, "a", [green()]);
  const gh = withFake(t, f);
  const run = await gh.get("/actions/runs/7");
  f.state.fail.add("/actions/runs/7/attempts/1/jobs");
  await assert.rejects(gh.runJobs(run), /HTTP 404/);
  f.state.fail.clear();
  await gh.runJobs(run);
  assert.equal(f.count(/\/attempts\/1\/jobs/), 2, "the failed read was not kept");

  // 150 jobs read with max 100: the second page is never fetched, so the list is partial and read again next time.
  f.addRun(8, "b", [green(Array.from({ length: 150 }, (_, i) => "j" + i))]);
  const big = await gh.get("/actions/runs/8");
  await assert.rejects(gh.runJobs(big, 100), /incomplete jobs list/);
  await assert.rejects(gh.runJobs(big, 100), /incomplete jobs list/);
  assert.equal(f.count(/\/runs\/8\/attempts\/1\/jobs/), 2);
  // The whole list (two pages) is kept.
  assert.equal((await gh.runJobs(big)).length, 150);
  await gh.runJobs(big);
  assert.equal(f.count(/\/runs\/8\/attempts\/1\/jobs/), 4);

  // A completed run whose attempt still lists an unfinished job is not kept.
  f.addRun(9, "c", [{ status: "completed", jobs: [{ name: "build", conclusion: "success" }, { name: "late", status: "queued" }] }]);
  const odd = await gh.get("/actions/runs/9");
  await gh.runJobs(odd); await gh.runJobs(odd);
  assert.equal(f.count(/\/runs\/9\/attempts\/1\/jobs/), 2);
});

// macrev2-1535-1: overlapping readers of one completed attempt (evaluate.mjs reads the members of a group in parallel) share one
// traversal of its pages; a failed or partial shared read is not kept, so a later read fetches again.
test("macrev2-1535-1: concurrent reads of one completed attempt make one request per page and each caller gets its own copy", async (t) => {
  const f = fakeGitHub();
  f.addRun(7, "a", [green(Array.from({ length: 150 }, (_, i) => "j" + i))]);
  const gh = withFake(t, f);
  const run = await gh.get("/actions/runs/7");
  let open; f.state.gate = new Promise((ok) => { open = ok; });
  const reads = [gh.runJobs(run), gh.runJobs({ ...run }), gh.runJobs(run)];
  await new Promise((ok) => setTimeout(ok, 20));
  open(); f.state.gate = null;
  const [a, b, c] = await Promise.all(reads);
  assert.equal(a.length, 150);
  assert.deepEqual(b, a); assert.deepEqual(c, a);
  assert.notEqual(a, b); assert.notEqual(b, c);
  a[0].name = "changed";
  assert.equal(b[0].name, "j0");
  assert.equal(f.count(/\/runs\/7\/attempts\/1\/jobs/), 2, "two pages, each fetched once");
  await gh.runJobs(run);
  assert.equal(f.count(/\/runs\/7\/attempts\/1\/jobs/), 2, "then kept");
  assert.equal(gh.stats.jobsCached, 3);
});

test("macrev2-1535-1: a failed or partial shared read is shared by the overlapping callers only, and read again later", async (t) => {
  const f = fakeGitHub();
  f.addRun(7, "a", [green()]);
  f.addRun(8, "b", [green(Array.from({ length: 150 }, (_, i) => "j" + i))]);
  const gh = withFake(t, f);
  const run = await gh.get("/actions/runs/7");
  f.state.fail.add("/actions/runs/7/attempts/1/jobs");
  let open; f.state.gate = new Promise((ok) => { open = ok; });
  const failing = [gh.runJobs(run), gh.runJobs(run)];
  await new Promise((ok) => setTimeout(ok, 20));
  open(); f.state.gate = null;
  for (const p of failing) await assert.rejects(p, /HTTP 404/);
  assert.equal(f.count(/\/runs\/7\/attempts\/1\/jobs/), 1);
  f.state.fail.clear();
  assert.equal((await gh.runJobs(run)).length, 2);
  assert.equal(f.count(/\/runs\/7\/attempts\/1\/jobs/), 2, "the failure was not kept");
  // A cut list (max 100) rejects without affecting the concurrent complete read.
  const big = await gh.get("/actions/runs/8");
  const [, whole] = await Promise.all([assert.rejects(gh.runJobs(big, 100), /incomplete jobs list/), gh.runJobs(big)]);
  assert.equal(whole.length, 150);
  await gh.runJobs(big, 100);
  assert.equal(f.count(/\/runs\/8\/attempts\/1\/jobs/), 3, "cut read 1 page, whole read 2 pages, then the kept whole list serves the cut caller too");
});

test("job and review readers reject incomplete or malformed list responses", async (t) => {
  const f = fakeGitHub();
  f.addRun(8, "b", [{ ...green(Array.from({ length: 101 }, (_, i) => "j" + i)), status: "in_progress" }]);
  const gh = withFake(t, f);
  const run = await gh.get("/actions/runs/8");
  await assert.rejects(gh.runJobs(run, 100), /incomplete jobs list/);
  assert.equal((await gh.runJobs(run)).length, 101);

  f.state.reviews.set(7, "");
  await assert.rejects(gh.all("/pulls/7/reviews"), /invalid list response/);
  f.state.reviews.set(7, []);
  assert.deepEqual(await gh.all("/pulls/7/reviews"), []);
});

// --- stacked evaluations (settleStack), cached against uncached ----------------------------------------------------------

// A queue stack: commit q<i> merges PR prs[i] onto q<i-1>. A commit's verdict reads every member PR's reviews (never cached)
// and the runs and jobs of every member commit, as evaluate.mjs groupResult does. The uncached evaluator reads the jobs
// through ?filter=latest (the code before D576); the cached one through gh.runJobs.
function stackEvaluator(gh, prs, cached) {
  const shas = prs.map((_, i) => "q" + i);
  const confirm = () => (gh.confirmJobAttempts ? gh.confirmJobAttempts() : []);
  const jobs = (r) => cached ? gh.runJobs(r) : gh.all("/actions/runs/" + r.id + "/jobs?filter=latest", "jobs", 500);
  const evaluate = (sha, reads) => cached ? greenOnCurrentAttempts(confirm, (fresh) => judge(sha, fresh ? passReads() : reads)) : judge(sha, reads);
  async function judge(sha, reads) {
    const at = shas.indexOf(sha);
    for (let i = 0; i <= at; i++) {
      const reviews = await reads.once(prKey(prs[i], "h" + prs[i]), () => gh.all("/pulls/" + prs[i] + "/reviews"));
      if (reviews.at(-1)?.state !== "APPROVED") return { state: FAILURE, why: "#" + prs[i] + " not approved" };
    }
    let pending = false;
    for (let i = 0; i <= at; i++) {
      const ev = await reads.once(queueKey(shas[i]), async () => {
        const runs = await gh.all("/actions/runs?head_sha=" + shas[i], "workflow_runs", 500);
        return Promise.all(runs.map(async (r) => ({ ...r, jobs: await jobs(r) })));
      });
      if (ev.some((r) => r.jobs.some((j) => j.conclusion === "failure"))) return { state: FAILURE, why: shas[i] + " failed" };
      if (ev.some((r) => r.status !== "completed" || r.jobs.some((j) => j.status !== "completed"))) pending = true;
    }
    return pending ? { state: PENDING, why: "running" } : { state: SUCCESS, why: "green" };
  }
  return { shas, evaluate };
}

// Runs the same scenario on two identical worlds, without and with the cache; script(world, event) changes a world between
// evaluations the same way in both. Returns both write logs and request counts.
async function replay(t, build, prs, script = () => {}) {
  const out = {};
  for (const cached of [false, true]) {
    const f = fakeGitHub();
    build(f);
    t.mock.restoreAll();
    const gh = withFake(t, f);
    const { shas, evaluate } = stackEvaluator(gh, prs, cached);
    const writes = [];
    let evals = 0;
    await settleStack(shas, async (sha, reads) => { const r = await evaluate(sha, reads); script(f, { kind: "evaluated", sha, n: ++evals, state: r?.state }); return r; },
      (sha, r) => { writes.push([sha, r.state, r.why]); script(f, { kind: "written", sha, n: writes.length, state: r.state }); });
    out[cached ? "cached" : "plain"] = { writes, requests: gh.stats.requests, jobReads: f.count(/\/jobs/), confirmReads: gh.stats.jobConfirmRequests ?? 0, f };
  }
  return out;
}

const approved = (f, ...prs) => { for (const n of prs) f.state.reviews.set(n, [{ state: "APPROVED" }]); };

test("green control group: a 3-deep green stack gets the same verdicts with and without the cache, with fewer job reads", async (t) => {
  const prs = [11, 12, 13];
  const r = await replay(t, (f) => {
    approved(f, ...prs);
    prs.forEach((_, i) => { f.addRun(100 + i, "q" + i, [green()]); f.addRun(200 + i, "q" + i, [green(["mac"])]); });
  }, prs);
  assert.deepEqual(r.cached.writes, r.plain.writes);
  assert.deepEqual(r.cached.writes.map((w) => w[1]), [SUCCESS, SUCCESS, SUCCESS]);
  assert.ok(r.cached.jobReads < r.plain.jobReads, r.cached.jobReads + " < " + r.plain.jobReads);
  assert.equal(r.cached.jobReads, 6, "each of the six completed attempts read once");
  assert.equal(r.plain.confirmReads, 0);
  assert.ok(r.cached.confirmReads > 0, "each green verdict first confirms the attempts its job evidence came from");
  assert.equal(r.plain.requests - r.cached.requests, r.plain.jobReads - r.cached.jobReads - r.cached.confirmReads, "only job reads are saved, less the confirmations");
  assert.ok(r.plain.requests > r.cached.requests);
});

test("failed-jobs-only rerun inside one evaluator process: the new attempt is read fresh and the stack follows it, as uncached", async (t) => {
  const prs = [11, 12];
  const r = await replay(t, (f) => {
    approved(f, ...prs);
    f.addRun(100, "q0", [green()]);
    f.addRun(101, "q1", [{ status: "completed", jobs: [{ name: "build", conclusion: "success" }, { name: "mac", conclusion: "failure" }] }]);
  }, prs, (f, e) => {
    const run = f.state.runs.get(101);
    // rerun-once re-runs the failed job right after the upper commit's failure is written; it finishes after the pending write.
    if (e.kind === "written" && e.sha === "q1" && e.state === FAILURE && run.attempts.length === 1)
      run.attempts.push({ status: "in_progress", jobs: [{ name: "build", status: "completed", conclusion: "success" }, { name: "mac", status: "in_progress" }] });
    else if (e.kind === "evaluated" && e.sha === "q1" && e.state === PENDING) run.attempts[1] = green(["build", "mac"]);
  });
  assert.deepEqual(r.cached.writes, r.plain.writes);
  assert.deepEqual(r.cached.writes.filter((w) => w[0] === "q1").map((w) => w[1]), [FAILURE, PENDING, SUCCESS]);
  assert.equal(r.cached.f.count(/\/runs\/101\/attempts\/2\/jobs/), 1, "attempt 2 read by number once it completed");
  assert.ok(r.cached.f.count(/\/runs\/101\/jobs\?filter=latest/) >= 1, "attempt 2 read fresh while it ran");
});

test("an approval withdrawn between descendant evaluations blocks the upper group, with and without the cache", async (t) => {
  const prs = [11, 12, 13];
  const build = (f) => { approved(f, ...prs); prs.forEach((_, i) => f.addRun(100 + i, "q" + i, [green()])); };
  // (a) withdrawn right after the lowest commit is written in the first pass.
  const a = await replay(t, build, prs, (f, e) => { if (e.kind === "written" && e.n === 1) f.state.reviews.set(11, [{ state: "APPROVED" }, { state: "CHANGES_REQUESTED" }]); });
  assert.deepEqual(a.cached.writes, a.plain.writes);
  assert.ok(!a.cached.writes.some((w) => w[0] !== "q0" && w[1] === SUCCESS), "no upper success on the withdrawn approval");
  assert.equal(a.cached.writes.filter((w) => w[0] === "q2").at(-1)[1], FAILURE);
  // (b) withdrawn between the lower and the upper commit's settling evaluations, after all three were written green.
  // The lowest commit is evaluated twice: its first pass and its settling evaluation; the approval goes right after the second.
  const b = await replay(t, build, prs, (f, e) => {
    if (e.kind === "evaluated" && e.sha === "q0" && (f.q0Evals = (f.q0Evals ?? 0) + 1) === 2) f.state.reviews.set(11, [{ state: "APPROVED" }, { state: "CHANGES_REQUESTED" }]);
  });
  assert.deepEqual(b.cached.writes.filter((w) => w[0] === "q2").map((w) => w[1]), [SUCCESS, FAILURE], "written green first, then corrected");
  assert.deepEqual(b.cached.writes, b.plain.writes);
  assert.equal(b.cached.writes.filter((w) => w[0] === "q2").at(-1)[1], FAILURE, "the upper group is blocked");
  assert.equal(b.cached.writes.filter((w) => w[0] === "q1").at(-1)[1], FAILURE);
});

test("Astra 02:24Z: attempt 2 queued after attempt 1's list was kept: no green from the kept list, the verdict follows the new attempt as uncached", async (t) => {
  const prs = [11, 12];
  const build = (f) => {
    approved(f, ...prs);
    f.addRun(100, "q0", [green()]);
    f.addRun(101, "q1", [green(["build", "mac"])]);
    // A rerun of run 101 is queued right after GitHub answers the second listing of q1's runs (which still names attempt 1).
    let lists = 0;
    f.state.after = (p) => {
      if (p.startsWith("/actions/runs?head_sha=q1") && ++lists === 2)
        f.state.runs.get(101).attempts.push({ status: "queued", jobs: [{ name: "build", status: "queued" }, { name: "mac", status: "queued" }] });
    };
  };
  const r = await replay(t, build, prs);
  assert.deepEqual(r.plain.writes.filter((w) => w[0] === "q1").map((w) => w[1]), [PENDING], "uncached: the queued attempt keeps it pending");
  assert.deepEqual(r.cached.writes, r.plain.writes, "cached: same verdicts, never the kept attempt-1 success");
  assert.ok(r.cached.confirmReads >= 1, "the runs were re-read before a green could be written");
  assert.ok(r.cached.f.count(/\/runs\/101\/jobs\?filter=latest/) >= 1, "then its new attempt was read fresh");
});

test("#2248: a retry started between the job read and the cutoff must never publish failure", async (t) => {
  const f = fakeGitHub();
  const attempts = [{ status: "completed", jobs: [{ name: "compile", conclusion: "failure" }] }];
  f.addRun(7, "q", attempts);
  const gh = client({ token: "t", repo: REPO, api: API, etags: new Map() });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!new URL(url).pathname.endsWith("/actions/runs")) return f.fetch(url);
    if (options.headers["if-none-match"]) return new Response(null, { status: 304 });
    const listing = await f.fetch(url);
    listing.headers.set("etag", '"attempt-1"');
    return listing;
  });
  // A conditional listing still returns attempt 1 even after the by-ID endpoint shows attempt 2.
  await gh.all("/actions/runs?head_sha=q", "workflow_runs", 1000);
  const start = Date.parse("2026-12-16T22:00:00Z");
  let now = start + 145 * 60_000 - 2000;
  const writes = [];
  const evaluate = () => greenOnCurrentAttempts(gh.confirmJobAttempts, async () => {
    const run = await gh.get("/actions/runs/7");
    if (run.status === "completed") {
      run.jobs = await gh.runJobs(run);
      run.hostedCapacityOnly = true;
    }
    return evaluateGroup({
      steps: [{ pr: 1, mergeProof: { ok: true }, prResult: { state: SUCCESS } }],
      queueRuns: [{ ...run, name: "desktop", path: ".github/workflows/desktop.yml", event: "merge_group",
        head_branch: "gh-readonly-queue/main/pr-1", head_repository: { full_name: REPO },
        created_at: new Date(start).toISOString(), updated_at: new Date(start + 140 * 60_000).toISOString() }],
      repo: REPO, now,
    });
  });
  f.state.after = (path) => {
    if (!path.startsWith("/actions/runs/7/attempts/1/jobs")) return;
    now += 1000;
    attempts.push({ status: "queued", jobs: [] });
    now += 1000;
  };
  await settleStack(["q"], evaluate, (_, result) => writes.push(result.state));
  assert.equal(attempts.length, 2);
  assert.deepEqual(writes, [PENDING]);
  assert.equal((await gh.get("/actions/runs/7")).run_attempt, 2);
  assert.equal((await gh.all("/actions/runs?head_sha=q", "workflow_runs", 1000))[0].run_attempt, 1);
});

test("confirmJobAttempts: re-reads the runs served by attempt number (one listing per head commit, by id when unlisted), drops the kept list of a run that moved on", async (t) => {
  const f = fakeGitHub();
  f.addRun(7, "a", [green()]);
  f.addRun(8, "b", [green()]);
  const gh = withFake(t, f);
  const [r7, r8] = [await gh.get("/actions/runs/7"), await gh.get("/actions/runs/8")];
  await gh.runJobs(r7); await gh.runJobs(r7); await gh.runJobs(r8);
  f.state.runs.get(8).attempts.push({ status: "queued", jobs: [{ name: "build", status: "queued" }] });
  assert.deepEqual(await gh.confirmJobAttempts(), [{ run: 8, attempt: 1, now: 2, status: "queued" }]);
  assert.equal(gh.stats.jobConfirmRequests, 2, "one fresh listing per head commit (a, b)");
  assert.equal(f.count(/^\/actions\/runs\?head_sha=/), 2);
  assert.deepEqual(await gh.confirmJobAttempts(), [], "nothing used since: nothing to re-read");
  assert.equal(gh.stats.jobConfirmRequests, 2);
  await gh.runJobs(r8);
  assert.equal(f.count(/\/runs\/8\/attempts\/1\/jobs/), 2, "the moved run's kept list was dropped");
  await gh.runJobs(r7);
  assert.equal(f.count(/\/runs\/7\/attempts\/1\/jobs/), 1, "the confirmed one is still kept");
  // A failed confirmation keeps the uses, so the next green confirms them again.
  f.state.fail.add("/actions/runs");
  await assert.rejects(gh.confirmJobAttempts(), /HTTP 404/);
  f.state.fail.clear();
  assert.deepEqual(await gh.confirmJobAttempts(), [{ run: 8, attempt: 1, now: 2, status: "queued" }]);
  // A run object without head_sha (or missing from its commit's listing) is read by id.
  await gh.runJobs({ ...r7, head_sha: undefined });
  const byId = f.count(/^\/actions\/runs\/7$/);
  assert.deepEqual(await gh.confirmJobAttempts(), []);
  assert.equal(f.count(/^\/actions\/runs\/7$/), byId + 1);
});

test("evaluate.mjs confirms the job attempts before every green verdict, for PRs and stacked groups", () => {
  const src = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  assert.equal((src.match(/greenOnCurrentAttempts\(gh\.confirmJobAttempts/g) ?? []).length, 2);
});

test("evaluate.mjs reads every job list through gh.runJobs (no direct /jobs read is left)", () => {
  const src = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\/jobs[?\x60"]/);
  assert.ok((src.match(/gh\.runJobs\(/g) ?? []).length >= 6);
});

test("#2312 job evidence from an unfinished run is bound to its attempt and confirmed before green", async (t) => {
  const f = fakeGitHub();
  const active = { status: "in_progress", jobs: [{ name: "native-smoke", status: "completed", conclusion: "success" }] };
  f.addRun(7, "a", [active]);
  const gh = withFake(t, f);
  const run = await gh.get("/actions/runs/7");
  const read = () => gh.runJobs(run, 500, { confirmAttempt: true });
  assert.equal((await read())[0].conclusion, "success");
  assert.deepEqual(await gh.confirmJobAttempts(), [], "the same running attempt may supply finished jobs");
  await read();
  f.state.runs.get(7).attempts.push(green(["native-smoke"]));
  assert.deepEqual(await gh.confirmJobAttempts(), [{ run: 7, attempt: 1, now: 2, status: "completed" }]);
  assert.equal(f.count(/\/runs\/7\/attempts\/1\/jobs/), 2, "a running attempt's list is not cached");
});
