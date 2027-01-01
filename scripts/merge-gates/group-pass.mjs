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
// - Every settling pass after a write reads everything again (rules.mjs postSettled, macrevb-1445-2). Each commit's settling
//   evaluation has its own private read set, made after every write before it; settling reads are never shared between
//   commits (D569). No read from one pass is ever used in another pass.
// - A success is never written on a reused read (macrevb-1510-1). A reading another commit loaded can be older than a change
//   (a withdrawn approval) that came after it. An evaluation that
//   reused any read and comes out green is done again on a private read set, made right then, and only that result is written,
//   as in the old per-commit flow. A pending or failing result can be written from shared reads: it never lets a merge through,
//   and the settling round corrects it.
// - Every commit that was written is settled, even when a later commit's evaluation fails (macrevb-1510-2: a rate limit on an
//   upper commit). The first error stops the first pass, the settling rounds still run for what was written, then the error is
//   raised again (the run fails, and merge-gates-wake re-dispatches the event).
// A write in this process does not change the policy evidence another commit reads.
import { FAILURE, PENDING, SETTLE_ROUNDS, SUCCESS } from "./rules.mjs";

// One pass's read set. once(key, load) runs load at most once per key and hands every caller the same promise; a failed
// load is forgotten, so a later caller in the pass reads again instead of reusing the failure.
export function passReads() {
  const memo = new Map();
  const stats = { loads: 0, reused: 0 };
  // seen (optional): one evaluation's own counter, so the caller knows whether that evaluation reused a read.
  function once(key, load, seen) {
    if (memo.has(key)) { stats.reused++; if (seen) seen.reused++; return memo.get(key); }
    stats.loads++;
    const p = Promise.resolve().then(load);
    memo.set(key, p);
    p.catch(() => { if (memo.get(key) === p) memo.delete(key); });
    return p;
  }
  return { once, stats };
}

// D576 (Astra 02:24Z): a green result is returned only after confirm() (github.mjs confirmJobAttempts) finds that every run whose
// completed attempt supplied job evidence still names that attempt. If one moved on, evaluate(true) runs again on fresh reads
// (the moved run's kept list is gone, its new attempt is read fresh). #2248: confirm a hosted retry cutoff failure too,
// since publishing it can evict a group whose retry already started. If attempts keep moving, the new attempt's event decides.
export async function greenOnCurrentAttempts(confirm, evaluate, onMoved = () => {}, tries = 2) {
  let r = await evaluate(false);
  for (let i = 0; r?.state === SUCCESS || (r?.state === FAILURE && r.confirmAttempts); i++) {
    // A cached listing can still name the completed attempt after a retry has started.
    const moved = await confirm({ byId: r.state === FAILURE });
    if (!moved.length) return r;
    onMoved(moved);
    if (i >= tries) return { ...r, state: PENDING, why: "job evidence moved to a newer run attempt during evaluation" };
    r = await evaluate(true);
  }
  return r;
}

export const prKey = (number, head, parent) => `pr:${number}@${head}` + (parent ? `:${parent}` : "");
export const pullsKey = (sha) => `pulls:${sha}`;
export const queueKey = (sha) => `queue:${sha}`;

const view = (reads, seen) => ({ once: (key, load) => reads.once(key, load, seen), pass: reads });

// The postSettled contract (rules.mjs) for a stack of commits, in order. evaluate(sha, reads) -> { state, ... } or null
// (nothing to post), where reads.once(key, load) is the pass's shared reader; write(sha, result) posts it. For each commit:
// evaluate and write; then evaluate again on fresh reads and write again while the state changed, at most `rounds` times.
// onStart records a group's first-pass attempt before any evidence is read.
// Returns Map sha -> last written result; throws the first evaluation or write error after settling what was written.
export async function settleStack(shas, evaluate, write, rounds = SETTLE_ROUNDS, onPass = () => {}, onRecheck = () => {}, onStart = () => {}) {
  // A green result that rests on any reused read is evaluated again on a private read set made now, and that result counts
  // (macrevb-1510-1). The private set is never shared.
  async function sure(sha, r, seen) {
    if (r?.state !== SUCCESS || seen.reused === 0) return r;
    onRecheck(sha);
    return evaluate(sha, view(passReads()));
  }
  const last = new Map();
  let error = null;
  const first = passReads();
  for (const sha of shas) {
    if (last.has(sha)) continue;
    try {
      onStart(sha);
      const seen = { reused: 0 };
      const r = await sure(sha, await evaluate(sha, view(first, seen)), seen);
      if (!r) continue;
      await write(sha, r);
      last.set(sha, r);
    } catch (e) { error = e; break; }
  }
  onPass("first", first.stats);
  let open = [...last.keys()];
  for (let i = 0; i < rounds && open.length; i++) {
    // D569 (macrevb-1510-1): every commit's settling evaluation reads its own evidence on a private read set made right then,
    // after every write so far. It never reuses another commit's settling reads, so an approval withdrawn between the lower and
    // the upper commit's settling reads is seen by the upper one, whatever state it had.
    const stats = { loads: 0, reused: 0 };
    const changed = [];
    for (const sha of open) {
      try {
        const own = passReads();
        const again = await evaluate(sha, view(own));
        stats.loads += own.stats.loads; stats.reused += own.stats.reused;
        if (!again || again.state === last.get(sha).state) continue;
        await write(sha, again);
        last.set(sha, again);
        changed.push(sha);
      } catch (e) { error ??= e; }
    }
    onPass(`settle ${i + 1}`, stats);
    open = changed;
  }
  if (error) throw error;
  return last;
}
