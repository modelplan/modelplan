// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as B from "../merge-gates/budget.mjs";
import { client } from "../merge-gates/github.mjs";

const H = (o) => ({ get: (k) => o[k.toLowerCase()] ?? null });

test("rate-limit answers are told apart from other 403s", () => {
  assert.equal(B.isRateLimit(429, H({})), true);
  assert.equal(B.isRateLimit(403, H({ "x-ratelimit-remaining": "0" })), true);
  assert.equal(B.isRateLimit(403, H({ "retry-after": "30" })), true);
  assert.equal(B.isRateLimit(403, H({}), "API rate limit exceeded for installation"), true);
  assert.equal(B.isRateLimit(403, H({}), "Resource not accessible by integration"), false);
  assert.equal(B.isRateLimit(404, H({ "x-ratelimit-remaining": "0" })), false);
});

test("reset seconds come from Retry-After first, then x-ratelimit-reset; short waits only", () => {
  assert.equal(B.resetSeconds(H({ "retry-after": "12" })), 12);
  assert.equal(B.resetSeconds(H({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1100" }), 1_000_000), 100);
  assert.equal(B.resetSeconds(H({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "900" }), 1_000_000), 0);
  assert.equal(B.resetSeconds(H({})), null);
  // macrevb-1473-3: a secondary 403 with primary quota left must not be retried early on the primary reset header.
  assert.equal(B.resetSeconds(H({ "x-ratelimit-remaining": "900", "x-ratelimit-reset": "1100" }), 1_000_000), null);
  assert.equal(B.shouldWait(10), true);
  assert.equal(B.shouldWait(B.MAX_WAIT_SECONDS + 1), false);
  assert.equal(B.shouldWait(null), false);
});

test("immutable reads are recognised by full sha only", () => {
  const sha = "a".repeat(40);
  assert.equal(B.isImmutable(`/commits/${sha}`), true);
  assert.equal(B.isImmutable(`/contents/x/y.json?ref=${sha}`), true);
  assert.equal(B.isImmutable(`/commits/${sha}/status`), false);
  assert.equal(B.isImmutable("/commits/main"), false);
  assert.equal(B.isImmutable("/pulls/7"), false);
});

test("2323: sweep keeps distinct live queue heads eligible regardless of status", () => {
  const refs = ["s1", "s2", "s3", "s4", "s5", "s5"].map((sha) => ({ object: { sha } }));
  assert.deepEqual(B.sweepTargets(refs), ["s1", "s2", "s3"]);
  assert.deepEqual(B.sweepTargets(refs, 2, 2), ["s5", "s1"]);
  assert.deepEqual(B.sweepTargets([]), []);
  assert.deepEqual(B.sweepTargets([{}, { object: {} }]), []);
});

test("reuse reads once inside the window and again after it", () => {
  const cache = new Map();
  let n = 0;
  const load = () => ++n;
  assert.equal(B.reuse(cache, 1, 0, load, 1000), 1);
  assert.equal(B.reuse(cache, 1, 999, load, 1000), 1);
  assert.equal(B.reuse(cache, 1, 1001, load, 1000), 2);
  assert.equal(B.reuse(cache, 2, 1001, load, 1000), 3);
});

test("client: a rate limit with a long reset throws RateLimitError naming the reset; immutable GETs are cached", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  const sha = "b".repeat(40);
  globalThis.fetch = async (url) => {
    calls++;
    if (String(url).endsWith("/pulls/1")) return new Response("API rate limit exceeded for installation", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) } });
    return new Response(JSON.stringify({ sha }), { status: 200 });
  };
  try {
    const gh = client({ token: "t", repo: "o/r", api: "http://x" });
    await assert.rejects(gh.get("/pulls/1"), (e) => e instanceof B.RateLimitError && /resets at/.test(e.message) && !!e.resetAt);
    assert.equal(calls, 1, "a long reset is not retried");
    await gh.get(`/commits/${sha}`); await gh.get(`/commits/${sha}`);
    assert.equal(calls, 2);
    assert.equal(gh.stats.cached, 1);
  } finally { globalThis.fetch = real; }
});

test("2323: a targeted PR wake cannot replace a pending scheduled catch-up", () => {
  const y = readFileSync(new URL("../../.github/workflows/merge-gates.yml", import.meta.url), "utf8");
  assert.match(y, /schedule:\s*\n\s*- cron: "\*\/10 \* \* \* \*"/);
  const jobGroup = /^    concurrency:\n      group: merge-gates-publish\n      queue: max\n      cancel-in-progress: false$/m.test(y);
  const runGroup = /^concurrency:\n  group: >-\n    \$\{\{ ([^]+?) \}\}\n  cancel-in-progress: false$/m.exec(y)?.[1];
  assert.ok(jobGroup && runGroup, "GitHub keeps one waiting run per run key; the job slot keeps every admitted job");
  const contains = (a, b) => Array.isArray(a) ? a.includes(b) : String(a ?? "").includes(b);
  const runKey = new Function("github", "format", "contains", "startsWith", "fromJSON", "inputs = {}", `return (${runGroup});`);
  const schedule = { event_name: "schedule", ref: "refs/heads/main", event: { workflow_run: {} } };
  const targeted = { ...schedule, event_name: "workflow_run", event: { action: "completed", workflow_run: { event: "pull_request", conclusion: "success" } } };
  const waiting = new Map();
  const queue = (context, id) => {
    const key = runKey({ ...context, run_id: id }, (text, value) => text.replace("{0}", value), contains, (a, b) => String(a ?? "").startsWith(b), JSON.parse);
    waiting.set(key, id);
  };
  queue(schedule, "catch-up");
  for (let i = 0; i < 30; i++) queue(targeted, i);
  assert.deepEqual([...waiting], [["merge-gates-run-catch-up", "catch-up"], ["merge-gates-drain", 29]]);
});

test("macrevb-1473-4: pending heads past the cap are visited within a bounded number of sweeps", () => {
  const refs = ["a", "b", "c", "d", "e", "f"].map((sha) => ({ object: { sha } }));
  const seen = new Set();
  for (let tick = 0; tick < 2; tick++) for (const s of B.sweepTargets(refs, 3, tick)) seen.add(s);
  assert.deepEqual([...seen].sort(), ["a", "b", "c", "d", "e", "f"]);
  assert.equal(B.sweepTargets(refs, 3, 7).length, 3);
});

test("macrevb-1473-1: event evaluations reserve more than the sweep needs", () => {
  assert.ok(B.EVENT_RESERVE > B.SWEEP_MIN_REMAINING);
  const src = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  assert.match(src, /await admit\(\);/);
  assert.match(src, /request budget unreadable/);
});

test("macrevb-1473-2: the settling re-read of a group never reuses a cached PR reading", () => {
  const cache = new Map();
  let review = "approve";
  const load = () => review;
  assert.equal(B.reuse(cache, 7, 1000, load), "approve");
  review = "block";
  assert.equal(B.reuse(cache, 7, 1001, load), "approve", "first-round reuse inside the window");
  assert.equal(B.readPr(cache, 7, 1002, true, load), "block", "fresh read bypasses the cache");
  // evaluate.mjs now reads through group-pass.mjs: every settling round makes a new read set (merge-gates-group-pass.test.mjs).
  const src = readFileSync(new URL("../merge-gates/group-pass.mjs", import.meta.url), "utf8");
  assert.match(src, /const own = passReads\(\);\n        const again = await evaluate\(sha, view\(own\)\);/, "each settling evaluation reads on its own new set (D569)");
});

test("macrevb-1473-3: evidence readers do not turn a rate limit into a failed read", () => {
  const src = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  const catches = src.split("\n").filter((l) => /catch \(e\) \{.*unreadable/.test(l));
  assert.ok(catches.length >= 5);
  for (const l of catches) assert.match(l, /e instanceof RateLimitError\) throw e/, l.trim().slice(0, 80));
});

test("macrevb-1473-2: a settling read never seeds a cache entry a later group can reuse past the TTL", () => {
  const cache = new Map();
  let verdict = "approve";
  const load = () => verdict;
  B.readPr(cache, 7, 0, false, load);            // first read caches approve
  verdict = "block";
  assert.equal(B.readPr(cache, 7, 10, true, load), "block"); // settling read: fresh, entry dropped
  verdict = "approve-withdrawn";
  assert.equal(B.readPr(cache, 7, 70_000, false, load), "approve-withdrawn", "a later group past the TTL reads anew");
  assert.equal(B.readPr(cache, 7, 10, true, load), "approve-withdrawn");
  assert.equal(cache.has(7), false, "a fresh read leaves nothing behind");
});


test("macrev2-1941-2: every ready head gets the first slot across cacheless budget windows", async () => {
  const { orderPrBatch } = await import("../merge-gates/budget.mjs");
  const pulls = [9, 2, 5, 3].map((number) => ({ number, head: { sha: String(number) } }));
  const hour = 3_600_000;
  const first = (window) => orderPrBatch(pulls, {}, hour * window)[0].number;
  assert.deepEqual(new Set([10, 11, 12, 13].map(first)), new Set([2, 3, 5, 9]));
  assert.equal(orderPrBatch(pulls, { 2: 50, 3: 30, 5: 10, 9: 40 }, hour * 10)[0].number, 5);
});

test("2338: only event evaluations younger than five minutes can coalesce", () => {
  const now = 1_000_000;
  const fiveMinutes = 300_000;
  assert.equal(B.withinEventWindow("workflow_run", now, now), true);
  assert.equal(B.withinEventWindow("issue_comment", now - fiveMinutes + 1, now), true);
  assert.equal(B.withinEventWindow("workflow_run", now - fiveMinutes, now), false);
  assert.equal(B.withinEventWindow("schedule", now, now), false);
  assert.equal(B.withinEventWindow("workflow_dispatch", now, now), false);
  assert.equal(B.withinEventWindow("workflow_run", undefined, now), false);
  assert.equal(B.withinEventWindow("workflow_run", now + 1, now), false);
});

test("#2652: serving the head group is bounded, and only a publication that began in time may go past the read limits", () => {
  const { SERVE_LIMITS, serveBudget } = B;
  assert.deepEqual(SERVE_LIMITS, { requests: 150, ms: 60_000, publishRequests: 30, publishMs: 15_000, writeMs: 3_000, writesMs: 10_000 });
  assert.ok(B.OWN_WORK_RESERVE > 502, "the largest measured batch");
  assert.equal(B.SERVE_MIN_REMAINING, B.EVENT_RESERVE + B.OWN_WORK_RESERVE + 180);
  let now = 0;
  const budget = () => { now = 0; return serveBudget(SERVE_LIMITS, () => now); };
  const reads = (b, n) => { for (let i = 0; i < n; i++) b.before("GET", "/x"); };
  const count = budget();
  reads(count, 149);
  count.publish();
  reads(count, 31);
  assert.throws(() => reads(count, 1), /limit reached/);
  const write = (b, ms) => {
    const signal = b.before("POST", "/statuses/a");
    assert.ok(signal instanceof AbortSignal, "every status write has a time limit");
    now += ms;
    b.after("POST", "/statuses/a");
  };
  for (const ms of [3_000, 3_000, 3_000, 1_000]) write(count, ms);
  assert.throws(() => write(count, 0), /10000 ms of status writes/);
  count.evaluate();
  assert.throws(() => reads(count, 1), /150 requests/);
  const refused = budget();
  reads(refused, 150);
  assert.throws(() => reads(refused, 1), /150 requests/);
  assert.throws(() => refused.publish(), /not published/);
  const time = budget();
  assert.equal(time.mayWait("GET", "/x", 59_000), true);
  now = 59_000;
  time.publish();
  now = 74_000;
  reads(time, 1);
  now = 75_000;
  assert.throws(() => reads(time, 1), /60000 ms/);
  now = 80_000;
  assert.ok(time.before("POST", "/statuses/a"), "a green can be withdrawn after the limits");
  const wait = budget();
  assert.equal(wait.mayWait("GET", "/x", 60_000), false);
  assert.throws(() => wait.publish(), /not published/, "the failed answer is not evidence");
  const closed = budget();
  closed.close();
  assert.throws(() => reads(closed, 1), /closed/);
});

test("#2723: after the deadline a withdrawal may still be published, a success not", () => {
  let now = 0;
  const budget = () => { now = 0; return B.serveBudget(B.SERVE_LIMITS, () => now); };
  const inTime = budget();
  assert.equal(inTime.publish("failure"), false);
  const late = budget();
  now = 60_000;
  assert.throws(() => late.publish("success"), /not published/);
  assert.equal(late.publish("failure"), true);
  assert.equal(late.publish("pending"), true);
  assert.throws(() => late.before("GET", "/x"), /60000 ms/, "a late withdrawal buys no more reads");
  // Its own short limit: the allowance of the status writes.
  for (const ms of [3_000, 3_000, 3_000, 1_000]) {
    assert.ok(late.before("POST", "/statuses/a") instanceof AbortSignal);
    now += ms;
    late.after("POST", "/statuses/a");
  }
  assert.throws(() => late.before("POST", "/statuses/a"), /10000 ms of status writes/);
  const refused = budget();
  refused.mayWait("GET", "/x", 60_000);
  assert.throws(() => refused.publish("success"), /not published/);
  assert.equal(refused.publish("pending"), true);
  // A green whose last checks used up the publication's own time is not written either.
  const slow = budget();
  slow.publish("success");
  now = 75_000;
  assert.throws(() => slow.publish("success"), /not published/);
});

test("#2723: closing cancels outstanding reads and retry waits, and waits for the code behind them", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (url, { signal }) => String(url).endsWith("/retried") ? Promise.resolve(new Response("", { status: 502 }))
    : new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
  try {
    const budget = B.serveBudget({ ...B.SERVE_LIMITS, ms: 30_000 });
    const gh = client({ token: "t", repo: "o/r", api: "http://x", guard: budget });
    const ended = [];
    for (const path of ["/pulls/1", "/retried"]) {
      gh.get(path).catch(async () => { await null; ended.push([path, budget.gitTimeout()]); return gh.get("/pulls/2"); })
        .catch((e) => ended.push([path, /closed/.test(e.message)]));
    }
    await new Promise((ok) => setTimeout(ok, 50)); // the 502 is answered and its 2 s wait has begun
    const started = Date.now();
    await budget.close();
    assert.ok(Date.now() - started < 1_000, "nothing is waited out");
    assert.deepEqual(ended.sort(), [["/pulls/1", 1], ["/pulls/1", true], ["/retried", 1], ["/retried", true]]);
  } finally { globalThis.fetch = real; }
});

test("#2652: a sweep always covers the head group within its cap, and still reaches every other group", () => {
  for (const size of [1, 2, 3, 4, 7, 10]) {
    const shas = Array.from({ length: size }, (_, i) => String(i).repeat(40));
    const refs = shas.map((sha) => ({ object: { sha } }));
    for (const head of shas) {
      const seen = new Set();
      for (let tick = 0; tick < size; tick++) {
        const targets = B.sweepTargets(refs, 3, tick, head);
        assert.equal(targets[0], head);
        assert.equal(targets.length, Math.min(3, size));
        assert.equal(new Set(targets).size, targets.length);
        for (const sha of targets) seen.add(sha);
      }
      assert.equal(seen.size, size);
    }
  }
});

test("#2737: a serving counts as complete only without a refusal and within its time", () => {
  const limits = { ...B.SERVE_LIMITS, ms: 100, requests: 1 };
  let now = 0;
  const budget = B.serveBudget(limits, () => now);
  budget.before("GET", "/x");
  assert.equal(budget.complete, true);
  now = 100;
  assert.equal(budget.complete, false, "git gave up without a refusal");
  now = 0;
  assert.throws(() => budget.before("GET", "/x"), /1 requests/);
  assert.equal(budget.complete, false);
});

test("#2723, #2737: a serving that published a late withdrawal is never complete, also in the last moment before the deadline", () => {
  const limits = { ...B.SERVE_LIMITS, ms: 100 };
  let now = 0;
  const budget = B.serveBudget(limits, () => now);
  assert.equal(budget.publish("pending"), false);
  assert.equal(budget.complete, true, "a withdrawal in time is a complete result");
  budget.evaluate();
  now = 60; // Too late for a success, but the limit itself is not reached.
  assert.equal(budget.publish("failure"), true);
  assert.equal(budget.complete, false);
});

// #2425: what a repeated read costs, and which budget counts.
const served = async (answers, check, options) => {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async (url, { headers }) => {
    const { body, etag, link, status = 200, more } = answers(String(url), asked.length);
    asked.push(headers["if-none-match"] ?? null);
    const matched = etag && headers["if-none-match"] === etag;
    return new Response(matched ? null : JSON.stringify(body), { status: matched ? 304 : status, headers: { ...(etag && { etag }), ...(link && { link }), ...more } });
  };
  const requestCounts = new Map(), unchangedCounts = new Map();
  try { await check({ gh: client({ token: "t", repo: "o/r", api: "http://x", requestCounts, unchangedCounts, etags: new Map(), ...options }), asked, requestCounts, unchangedCounts }); }
  finally { globalThis.fetch = real; }
};

test("#2425: a repeated read asks with the ETag; an unchanged answer is a fresh copy, a changed one is read", async () => {
  let version = 1;
  await served(() => ({ body: { version, labels: [] }, etag: `"v${version}"` }), async ({ gh, asked, requestCounts, unchangedCounts }) => {
    const first = await gh.get("/pulls/7");
    first.labels.push("added by the evaluator");
    assert.deepEqual(await gh.get("/pulls/7"), { version: 1, labels: [] });
    version = 2;
    assert.equal((await gh.get("/pulls/7")).version, 2);
    assert.equal((await gh.get("/pulls/7")).version, 2);
    assert.deepEqual(asked, [null, '"v1"', '"v1"', '"v2"']);
    assert.deepEqual([[...requestCounts.values()], [...unchangedCounts.values()], gh.stats.unchanged], [[4], [2], 2]);
  });
  // Without a shared map nothing is kept, and an answer without an ETag is always read again.
  await served(() => ({ body: {}, etag: '"a"' }), async ({ gh, asked }) => { await gh.get("/pulls/7"); await gh.get("/pulls/7"); assert.deepEqual(asked, [null, null]); }, { etags: undefined });
  await served(() => ({ body: {} }), async ({ gh, asked }) => { await gh.get("/pulls/7"); await gh.get("/pulls/7"); assert.deepEqual(asked, [null, null]); });
});

test("#2425: a kept page still leads to the next one, and a full last page is read again", async () => {
  const runs = (n) => ({ workflow_runs: Array.from({ length: n }, (_, id) => ({ id })) });
  const next = (url) => `<${url.split("&page=")[0]}&page=2>; rel="next"`;
  await served((url) => /page=2/.test(url) ? { body: runs(1), etag: '"two"' } : { body: runs(100), etag: '"one"', link: next(url) }, async ({ gh, asked }) => {
    for (let i = 0; i < 2; i++) assert.equal((await gh.pages("/actions/runs?head_sha=x", "workflow_runs", 500)).items.length, 101);
    assert.deepEqual(asked, [null, null, '"one"', '"two"']);
  });
  await served(() => ({ body: runs(100), etag: '"full"' }), async ({ gh, asked }) => {
    for (let i = 0; i < 2; i++) await gh.pages("/actions/runs?head_sha=x", "workflow_runs", 500);
    assert.deepEqual(asked, [null, null], "a new page after it might not change the ETag");
  });
});

test("#2425: the budget that refuses requests counts, not only the one that GET /rate_limit names", async () => {
  const now = Date.now(), soon = Math.floor(now / 1000) + 900, later = soon + 1650;
  const headers = (remaining, reset, resource = "core") => ({ "x-ratelimit-resource": resource, "x-ratelimit-remaining": String(remaining), "x-ratelimit-reset": String(reset), "x-ratelimit-limit": "5000" });
  const budgets = new Map();
  for (const [remaining, reset, resource] of [[2, soon], [0, soon], [1, soon], [3000, later], [0, later, "graphql"]]) B.noteBudget(budgets, H(headers(remaining, reset, resource)));
  B.noteBudget(budgets, H({}));
  B.noteBudget(budgets, undefined);
  const reported = { remaining: 2876, limit: 5000, reset: later };
  assert.deepEqual(B.lowestBudget(reported, budgets, now), { remaining: 0, limit: 5000, reset: soon });
  assert.deepEqual(B.lowestBudget(reported, budgets, (soon + 1) * 1000), reported, "that hour is over");
  assert.deepEqual(B.lowestBudget(reported, new Map(), now), reported);
  assert.equal(B.lowestBudget(undefined, budgets, now), undefined, "an unreadable budget stays unreadable");
  // Measured on 2026-12-23: 2,876 left by GET /rate_limit, while the list of runs had almost none.
  await served((url) => url.endsWith("/rate_limit") ? { body: { resources: { core: reported } }, more: headers(2876, later) } : { body: {}, more: headers(3, soon) }, async ({ gh }) => {
    assert.equal((await gh.rateLimit()).remaining, 2876);
    await gh.get("/actions/runs/1");
    assert.deepEqual(await gh.rateLimit(), { remaining: 3, limit: 5000, reset: soon });
  });
});
