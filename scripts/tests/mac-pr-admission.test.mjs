// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { jobLines } from "../mac-ci-routing.mjs";
import { admit, WAIT_MS, HANDOFF_MS } from "../mac-compile/admit.mjs";
import { MAC_PR_LANES } from "../mac-compile/lanes.mjs";

const sha = "a".repeat(40);
const repo = "o/r";
const live = { state: "open", head: { sha, repo: { full_name: repo } } };

const group = ids => ({ total_count: ids.length, group_members: ids.map(run_id => ({ run_id })) });

function waiter(snapshots, heads = [live], previous) {
  let clock = 0;
  let poll = -1;
  const reads = [];
  const fetch = async (url) => {
    const key = url.split("/").at(-1);
    if (key === "7") {
      reads.push(key);
      poll++;
      return Response.json(heads[poll] ?? live);
    }
    if (key.startsWith("runs?")) return Response.json({ workflow_runs: previous ? [{ id: 1, run_attempt: 1 }] : [] });
    if (key === "jobs") return Response.json({ jobs: [previous] });
    if (key === "mac-pr-admission") return Response.json(group([2]));
    reads.push(key);
    const count = snapshots[poll][MAC_PR_LANES.indexOf(key)];
    if (count === null) return new Response(null, { status: 503 });
    return count ? Response.json(group(Array.isArray(count) ? count : Array(count).fill(99))) : new Response(null, { status: 404 });
  };
  const run = () => admit({ number: 7, sha, runNumber: 5, runId: 2, repo, token: "test", fetch,
    now: () => clock, pause: async ms => { clock += ms; }, log: () => {} });
  return { run, reads, elapsed: () => clock };
}

test("#4227: the front waits five minutes for the first vacancy", async () => {
  const busy = Array(10).fill([1, 1, 1, 1]);
  const front = waiter([...busy, [0, 1, 1, 1]]);
  assert.equal((await front.run()).lane, MAC_PR_LANES[0]);
  assert.equal(front.elapsed(), 5 * 60_000);
  assert.deepEqual(front.reads, Array(11).fill(["7", ...MAC_PR_LANES]).flat());
});

test("#4227: a replacement or closure stops before another lane read, including on fallback", async () => {
  for (const changed of [{ state: "closed" }, { ...live, head: { ...live.head, sha: "b".repeat(40) } }]) {
    for (const snapshot of [[1, 1, 1, 1], [0, 1, null, 1]]) {
      const front = waiter([snapshot], [live, changed]);
      assert.equal((await front.run()).stale, true);
      assert.deepEqual(front.reads, ["7", ...MAC_PR_LANES, "7"]);
    }
  }
});

test("#4227: the deadline takes a fresh shortest queue, an unreadable retry uses the digit", async () => {
  const full = waiter([...Array(150).fill([1, 2, 1, 1]), [3, 2, 4, 3]]);
  assert.equal((await full.run()).lane, MAC_PR_LANES[1]);
  assert.equal(full.elapsed(), WAIT_MS);
  assert.equal(full.reads.length, 151 * 5);
  const broken = waiter([[0, 1, null, 1], [1, 1, 0, 1]]);
  assert.equal((await broken.run()).lane, MAC_PR_LANES[2]);
  const unreadable = waiter([[0, 1, null, 1], [null, 1, 0, 1]]);
  assert.equal((await unreadable.run()).lane, MAC_PR_LANES[3]);
});

const previous = { name: "Wait for a free Mac lane (Linux)", conclusion: "success", completed_at: new Date(0).toISOString() };
test("#4227: the next waiter sees delayed registration, or proceeds at the handoff bound", async () => {
  const before = [1, 0, 1, 0];
  const next = waiter([before, before, [1, 0, 1, [1]]], [live], previous);
  assert.equal((await next.run()).lane, MAC_PR_LANES[1]);
  assert.equal(next.elapsed(), 6000);
  const late = waiter(Array(6).fill(before), [live], previous);
  assert.equal((await late.run()).lane, MAC_PR_LANES[3]);
  assert.equal(late.elapsed(), HANDOFF_MS);
  const stale = waiter([before], [live, { state: "closed" }], previous);
  assert.equal((await stale.run()).stale, true);
  assert.equal(stale.elapsed(), 3000);
});

// Exercise the workflow's actual process watchdog on an unresponsive fetch,
// Deliver the alarm or cancellation only after the fetch starts. A follower
// can enter once the process exits.
// Actions itself supplies the group lock and the outer job timeout.
test("#4227: a hung or cancelled front releases the next job", async () => {
  const job = jobLines("mac-compile-pr.yml", "admit").join("\n");
  const minutes = Number(job.match(/timeout-minutes: (\d+)/)[1]);
  const [, grace, budget] = job.match(/timeout -k (\d+)s (\d+)m node scripts\/mac-compile\/admit.mjs/);
  assert.ok(Number(budget) * 60 + Number(grace) + 35 < minutes * 60);
  for (const cancelled of [false, true]) {
    const script = `import { admit } from "${new URL("../mac-compile/admit.mjs", import.meta.url)}";
      await admit({ number: 7, repo: "o/r", fetch: () => {
        console.log("front"); return new Promise(() => setInterval(() => {}, 1000));
      }});`;
    const front = spawn("timeout", ["-k", grace + "s", budget + "m", process.execPath, "--input-type=module", "-e", script]);
    const exited = once(front, "exit");
    await once(front.stdout, "data");
    assert.ok(front.kill(cancelled ? "SIGTERM" : "SIGALRM"));
    const [code, signal] = await exited;
    if (cancelled) assert.equal(signal, "SIGTERM");
    else assert.equal(code, 124);
    const follower = waiter([[0, 1, 1, 1]], [live], { ...previous, conclusion: cancelled ? "cancelled" : "failure" });
    assert.equal((await follower.run()).lane, MAC_PR_LANES[0]);
    assert.equal(follower.elapsed(), 0);
  }
});

// Same synthetic 315 PR arrivals and 5–31 minute durations as the first
// replay. The other 40 of 355 jobs are outside the PR lane model.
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

// Replay the production admission loop against a clock and a fake Actions
// inventory. For three places, keep the fourth group permanently occupied.
// Simulate 4s of checkout, then 4/7/12/20s to register the Mac job. The
// longest delay can outlast the handoff, so registration order matters.
async function replay(jobs, places) {
  const minute = 60_000;
  const builds = [];
  let clock = 0;
  let linux = 0;
  let fallbacks = 0;
  const waits = [];
  for (const [i, job] of jobs.entries()) {
    const runId = i + 1;
    const arrival = job.at * minute;
    const start = Math.max(arrival, clock);
    clock = start + 4000;
    const fetch = async url => {
      const key = url.split("/").at(-1);
      if (key === "7") return Response.json(live);
      if (key === "mac-pr-admission") return Response.json(group([runId]));
      if (key.startsWith("runs?")) return Response.json({ workflow_runs: builds
        .filter(b => b.end > clock).map(b => ({ id: b.id, run_attempt: 1 })) });
      if (key === "jobs") {
        const id = Number(url.split("/").at(-4));
        const completed_at = new Date(builds.find(b => b.id === id).decision).toISOString();
        return Response.json({ jobs: [{ ...previous, completed_at }] });
      }
      const lane = MAC_PR_LANES.indexOf(key);
      if (lane >= places) return Response.json(group([0]));
      const ids = builds.filter(b => b.lane === lane && b.register <= clock && clock < b.end).map(b => b.id);
      return Response.json(group(ids));
    };
    const choice = await admit({ number: 7, sha, runNumber: job.runNumber, runId, repo, token: "test", fetch,
      now: () => clock, pause: async ms => { clock += ms; }, log: () => {} });
    if (choice.why.includes("fallback")) fallbacks++;
    linux += clock - start;
    const lane = MAC_PR_LANES.indexOf(choice.lane);
    assert.ok(lane >= 0 && lane < places);
    const register = clock + [4, 7, 12, 20][job.runNumber % 4] * 1000;
    const mac = Math.max(register, ...builds.filter(b => b.lane === lane).map(b => b.end));
    builds.push({ id: runId, lane, decision: clock, register, mac, end: mac + job.duration * minute, arrival });
    waits.push((mac - arrival) / minute);
  }
  // Integrate the union of waiting time, counting each second once, even
  // when several jobs are waiting. Clip occupancy to the measurement window.
  let besideFree = 0;
  let waiting = 0;
  const events = builds.flatMap(b => [[b.arrival, 1, 0], [b.mac, -1, 1], [b.end, 0, -1]]);
  let queued = 0, running = 0, last = 0;
  for (const [time, wait, busy] of events.sort((a, b) => a[0] - b[0])) {
    const span = Math.min(time, 2400 * minute) - last;
    if (queued) {
      waiting += span;
      if (running < places) besideFree += span;
    }
    last += span;
    queued += wait;
    running += busy;
    assert.ok(running <= places);
  }
  return { waiting: waiting / minute, besideFree: besideFree / minute, linux: linux / minute,
    p90: waits.sort((a, b) => a - b)[Math.ceil(waits.length * 0.9) - 1], fallbacks };
}

test("#4227: the same 40 hours with serialized polling and delayed registration", async t => {
  const jobs = arrivals();
  const three = await replay(jobs, 3);
  const four = await replay(jobs, 4);
  t.diagnostic(JSON.stringify({ three, four }));
  assert.ok(four.p90 < three.p90);
  assert.ok(four.p90 < 38);
  assert.ok(four.besideFree < 300);
  assert.ok(four.linux > 0 && three.linux > four.linux);
});

test("#4227: sustained saturation reaches the actual timeout in the replay", async () => {
  const jobs = Array.from({ length: 5 }, (_, runNumber) => ({ at: 0, duration: 90, runNumber: runNumber % 3 }));
  const result = await replay(jobs, 4);
  assert.equal(result.fallbacks, 1);
  assert.ok(result.linux >= 75);
});
