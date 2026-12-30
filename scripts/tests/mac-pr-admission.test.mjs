// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { admit, WAIT_MS } from "../mac-compile/admit.mjs";
import { MAC_PR_LANES } from "../mac-compile/lanes.mjs";

const sha = "a".repeat(40);
const repo = "o/r";
const live = { state: "open", head: { sha, repo: { full_name: repo } } };

function waiter(snapshots, heads = [live]) {
  let clock = 0;
  let poll = -1;
  const reads = [];
  const fetch = async (url) => {
    const key = url.split("/").at(-1);
    reads.push(key);
    if (key === "7") {
      poll++;
      return Response.json(heads[poll] ?? live);
    }
    const count = snapshots[poll][MAC_PR_LANES.indexOf(key)];
    if (count === null) return new Response(null, { status: 503 });
    return count ? Response.json({ total_count: count }) : new Response(null, { status: 404 });
  };
  const run = () => admit({ number: 7, sha, runNumber: 5, repo, token: "test", fetch,
    now: () => clock, pause: async ms => { clock += ms; }, log: () => {} });
  return { run, reads, elapsed: () => clock };
}

test("#4227: the front waiter takes a newly free lane, then the next sees its reservation", async () => {
  const first = waiter([[1, 1, 2, 1], [1, 0, 2, 1]]);
  assert.equal((await first.run()).lane, MAC_PR_LANES[1]);
  assert.deepEqual(first.reads, ["7", ...MAC_PR_LANES, "7", ...MAC_PR_LANES]);
  assert.equal(first.elapsed(), 10_000);
  const next = waiter([[0, 1, 2, 0]]);
  assert.equal((await next.run()).lane, MAC_PR_LANES[3], "run number breaks the tie");
  assert.equal(next.elapsed(), 0);
});

test("#4227: a replacement or closure ends the wait before another lane read", async () => {
  for (const changed of [{ ...live, state: "closed" }, { ...live, head: { ...live.head, sha: "b".repeat(40) } }]) {
    const front = waiter([[1, 1, 1, 1]], [live, changed]);
    assert.equal((await front.run()).stale, true);
    assert.deepEqual(front.reads, ["7", ...MAC_PR_LANES, "7"]);
  }
});

test("#4227: a full queue reaches the deadline, a partial read cannot claim a lane", async () => {
  const full = waiter(Array(6).fill([1, 2, 1, 1]));
  assert.equal((await full.run()).lane, undefined);
  assert.equal(full.elapsed(), WAIT_MS);
  const broken = waiter([[0, 1, null, 1]]);
  await assert.rejects(broken.run(), /HTTP 503/);
  assert.equal(broken.elapsed(), 0);
});

// Synthetic calibration to the 40-hour window in #4227. Model 315 PR jobs,
// leaving 40 of 355 for other traffic. These counts, the 5–31 minute service
// times and the 12-minute planning lead are assumptions. The lead models
// stale snapshots, including simultaneous choices. No production timestamps.
function arrivals() {
  let seed = 342;
  const draw = size => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * size);
  };
  return Array.from({ length: 315 }, () => ({
    at: draw(2400), duration: 5 + draw(27), runNumber: draw(100),
  })).sort((a, b) => a.at - b.at);
}

function replay(jobs, places, early = false) {
  const lanes = Array.from({ length: places }, () => []);
  const waits = [];
  const waiting = new Set();
  const running = Array(2400).fill(0);
  for (const { at, duration, runNumber } of jobs) {
    let lane;
    if (early) {
      const counts = lanes.map(queue => queue.filter(end => end > at - 12).length);
      const tied = lanes.filter((_, i) => counts[i] === Math.min(...counts));
      lane = tied[runNumber % tied.length];
    } else {
      // Ideal shared places, FIFO with immediate handoff. Admission time is
      // part of the wait. This is a capacity comparison, not a CI forecast.
      lane = lanes.reduce((a, b) => (a.at(-1) ?? 0) <= (b.at(-1) ?? 0) ? a : b);
    }
    const start = Math.max(at, lane.at(-1) ?? 0);
    waits.push(start - at);
    lane.push(start + duration);
    for (let t = at; t < start && t < 2400; t++) waiting.add(t);
    for (let t = start; t < start + duration && t < 2400; t++) running[t]++;
  }
  assert.ok(running.every(n => n <= places));
  const full = running.filter((n, t) => n === places && waiting.has(t)).length;
  return { waiting: waiting.size, full, besideFree: waiting.size - full,
    p90: waits.sort((a, b) => a - b)[Math.ceil(waits.length * 0.9) - 1] };
}

test("#4227: replay the same bursts on three and four shared places", t => {
  const jobs = arrivals();
  const early = replay(jobs, 4, true);
  const three = replay(jobs, 3);
  const four = replay(jobs, 4);
  t.diagnostic(JSON.stringify({ early, three, four }));
  assert.ok(Math.abs(early.besideFree - 600) < 30);
  assert.ok(Math.abs(early.full - 336) < 30);
  assert.equal(three.besideFree, 0);
  assert.equal(four.besideFree, 0);
  assert.ok(four.p90 < three.p90);
  assert.ok(four.p90 < 38);
});
