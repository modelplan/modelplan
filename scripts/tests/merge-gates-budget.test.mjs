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
  assert.equal(B.resetSeconds(H({ "x-ratelimit-reset": "1100" }), 1_000_000), 100);
  assert.equal(B.resetSeconds(H({ "x-ratelimit-reset": "900" }), 1_000_000), 0);
  assert.equal(B.resetSeconds(H({})), null);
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

test("sweep picks only queue heads with no status or a pending one, capped", () => {
  const refs = ["s1", "s2", "s3", "s4", "s5", "s5"].map((sha) => ({ object: { sha } }));
  const st = { s1: "success", s2: "pending", s3: undefined, s4: "failure", s5: "pending" };
  assert.deepEqual(B.sweepTargets(refs, (s) => st[s]), ["s2", "s3", "s5"]);
  assert.deepEqual(B.sweepTargets(refs, (s) => st[s], 2), ["s2", "s3"]);
  assert.deepEqual(B.sweepTargets([], () => "pending"), []);
  assert.deepEqual(B.sweepTargets([{}, { object: {} }], () => "pending"), []);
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

test("workflow runs a scheduled sweep (its own run_id group, so it never cancels an event evaluation)", () => {
  const y = readFileSync(new URL("../../.github/workflows/merge-gates.yml", import.meta.url), "utf8");
  assert.match(y, /schedule:\s*\n\s*- cron: "\*\/10 \* \* \* \*"/);
  assert.match(y, /github\.event_name == 'schedule'\) \|\| |github\.event_name == 'schedule' \}\}/);
});
