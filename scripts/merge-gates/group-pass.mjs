// SPDX-License-Identifier: MIT
// Shared reads for the merge-queue commits one evaluator process judges for one event (evaluate.mjs refreshGroupAndLater),
// pure and unit-tested in scripts/tests/merge-gates-group-pass.test.mjs.
//
// Why: an event on queue commit k re-evaluates k and every commit stacked on it, and commit j's verdict reads every PR and
// every member queue commit below it. Read separately, one event costs O(d^2) member reads for a stack of d (measured
// 2026-12-05: 583-676 requests for one event on a 4-deep stack, 96 % of the gates App's hourly budget). Read once per pass, it
// costs O(d).
//
// Rules (Astra, 2026-12-05):
// - The first pass of every commit shares one read set. A PR's reading is keyed by its number and the exact head the queue
//   commit merged; a queue commit's evidence is keyed by its sha.
// - Every settling pass after a write reads everything again (rules.mjs postSettled, macrevb-1445-2). A settling round makes one
//   new read set, after every write before it, so each commit's settling verdict comes from reads that started after its own
//   last write. Commits in the same round share that set. No read from one pass is ever used in another pass.
// Our own commit status (modelplan-gates) is never evidence (rules.mjs ciState skips CONTEXT), so a write in this process
// changes no reading that a later commit in the same pass reuses.
import { SETTLE_ROUNDS } from "./rules.mjs";

// One pass's read set. once(key, load) runs load at most once per key and hands every caller the same promise; a failed
// load is forgotten, so a later caller in the pass reads again instead of reusing the failure.
export function passReads() {
  const memo = new Map();
  const stats = { loads: 0, reused: 0 };
  function once(key, load) {
    if (memo.has(key)) { stats.reused++; return memo.get(key); }
    stats.loads++;
    const p = Promise.resolve().then(load);
    memo.set(key, p);
    p.catch(() => { if (memo.get(key) === p) memo.delete(key); });
    return p;
  }
  return { once, stats };
}

export const prKey = (number, head) => `pr:${number}@${head}`;
export const pullsKey = (sha) => `pulls:${sha}`;
export const queueKey = (sha) => `queue:${sha}`;

// The postSettled contract (rules.mjs) for a stack of commits, in order. evaluate(sha, reads) -> { state, ... } or null
// (nothing to post); write(sha, result) posts it. For each commit: evaluate and write; then evaluate again on fresh reads and
// write again while the state changed, at most `rounds` times. Returns Map sha -> last written result.
export async function settleStack(shas, evaluate, write, rounds = SETTLE_ROUNDS, onPass = () => {}) {
  const last = new Map();
  const first = passReads();
  for (const sha of shas) {
    if (last.has(sha)) continue;
    const r = await evaluate(sha, first);
    if (!r) continue;
    await write(sha, r);
    last.set(sha, r);
  }
  onPass("first", first.stats);
  let open = [...last.keys()];
  for (let i = 0; i < rounds && open.length; i++) {
    const reads = passReads(); // made after every write so far
    const changed = [];
    for (const sha of open) {
      const again = await evaluate(sha, reads);
      if (!again || again.state === last.get(sha).state) continue;
      await write(sha, again);
      last.set(sha, again);
      changed.push(sha);
    }
    onPass(`settle ${i + 1}`, reads.stats);
    open = changed;
  }
  return last;
}
