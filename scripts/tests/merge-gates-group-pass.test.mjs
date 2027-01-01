// SPDX-License-Identifier: MIT
// group-pass.mjs: one read set per pass for a stack of merge-queue commits (Astra 2026-12-05, plan B). The reference is the
// old evaluator flow: rules.mjs postSettled per commit, in order, every read made anew.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { passReads, prKey, queueKey, settleStack } from "../merge-gates/group-pass.mjs";
import { FAILURE, PENDING, SUCCESS, postSettled } from "../merge-gates/rules.mjs";

// A queue stack as the evaluator sees it: commit i merges PR prs[i] onto commit i-1. The world holds each PR's verdict and
// each queue commit's CI state; script(n) may change the world before the n-th load (a run finishing mid-evaluation).
function world({ prs, pr, ci, script = () => {} }) {
  const shas = prs.map((_, i) => `q${i}`);
  const state = { pr: { ...pr }, ci: { ...ci } };
  let loads = 0, clock = 0;
  const loadLog = [];
  const load = (key, value) => { loads++; script(loads, state); loadLog.push({ key, at: ++clock }); return value(); };
  const writes = [];
  // Mirrors evaluateGroup's order: a member PR's non-green verdict first, then any failed queue commit, then any pending one.
  async function evaluate(sha, reads) {
    const at = shas.indexOf(sha);
    const steps = [];
    for (let i = 0; i <= at; i++) {
      const n = prs[i];
      const r = reads ? await reads.once(prKey(n, `h${n}`), () => load(`pr${n}`, () => state.pr[n])) : load(`pr${n}`, () => state.pr[n]);
      steps.push({ n, r });
    }
    const commits = [];
    for (let i = 0; i <= at; i++) {
      const s = shas[i];
      commits.push(reads ? await reads.once(queueKey(s), () => load(s, () => state.ci[s])) : load(s, () => state.ci[s]));
    }
    const bad = steps.find((s) => s.r !== SUCCESS);
    if (bad) return { state: bad.r === PENDING ? FAILURE : bad.r, why: `#${bad.n}` };
    if (commits.includes(FAILURE)) return { state: FAILURE, why: "ci" };
    if (commits.includes(PENDING)) return { state: PENDING, why: "ci" };
    return { state: SUCCESS, why: "green" };
  }
  const write = (sha, r) => { writes.push({ sha, state: r.state, at: ++clock }); };
  return { shas, evaluate, write, writes, loadLog, get loads() { return loads; }, state };
}

async function oldFlow(w) {
  for (const sha of w.shas) await postSettled(() => w.evaluate(sha, null), (r) => w.write(sha, r));
}
async function newFlow(w) {
  const passes = [];
  await settleStack(w.shas, w.evaluate, w.write, undefined, (name) => passes.push(name));
  return passes;
}
const finalStates = (w) => Object.fromEntries(w.shas.map((s) => [s, w.writes.filter((x) => x.sha === s).at(-1)?.state]));

// Recorded 2026-12-05 queue (merge-gates logs, 01:08-05:08Z): #1458, #1463, #1471, #1479 stacked; the desktop GUI leg of the
// second commit still running while the others were green; then the same stack with every leg green; then #1458's head
// commit failing (a failed member outranks a running one).
const RECORDED = [
  { name: "GUI leg of #1463 running", prs: [1458, 1463, 1471, 1479], pr: { 1458: SUCCESS, 1463: SUCCESS, 1471: SUCCESS, 1479: SUCCESS }, ci: { q0: SUCCESS, q1: PENDING, q2: SUCCESS, q3: SUCCESS } },
  { name: "all green", prs: [1458, 1463, 1471, 1479], pr: { 1458: SUCCESS, 1463: SUCCESS, 1471: SUCCESS, 1479: SUCCESS }, ci: { q0: SUCCESS, q1: SUCCESS, q2: SUCCESS, q3: SUCCESS } },
  { name: "bottom commit failed, upper still running", prs: [1458, 1463, 1471, 1479], pr: { 1458: SUCCESS, 1463: SUCCESS, 1471: SUCCESS, 1479: SUCCESS }, ci: { q0: FAILURE, q1: PENDING, q2: PENDING, q3: SUCCESS } },
  { name: "Codex review of #1471 missing", prs: [1463, 1471, 1479], pr: { 1463: SUCCESS, 1471: PENDING, 1479: SUCCESS }, ci: { q0: SUCCESS, q1: SUCCESS, q2: SUCCESS } },
];

for (const fx of RECORDED) {
  test(`recorded stack (${fx.name}): same verdict for every commit as the old per-commit flow, far fewer reads`, async () => {
    const a = world(fx), b = world(fx);
    await oldFlow(a);
    await newFlow(b);
    assert.deepEqual(finalStates(b), finalStates(a));
    const d = fx.prs.length;
    // Old: every commit j (1..d) reads its j PRs and j commits twice (evaluate + settle). New: d PRs + d commits per pass, two passes.
    assert.equal(a.loads, 2 * d * (d + 1));
    // A green result that reused a read is evaluated again on its own reads before it is written (macrevb-1510-1): in the all-green
    // stack commits 1..d-1 pay that once (2(j+1) loads each) in the first pass; the settling pass agrees and writes nothing.
    const green = Object.values(fx.ci).every((s) => s === SUCCESS) && Object.values(fx.pr).every((s) => s === SUCCESS);
    let recheck = 0; for (let j = 1; j < d; j++) recheck += 2 * (j + 1);
    // Settling is private per commit (D569): commit j re-reads its j+1 PRs and commits, d(d+1) loads in all.
    assert.equal(b.loads, 2 * d + (green ? recheck : 0) + d * (d + 1));
    if (!green) assert.ok(b.loads < a.loads);
  });
}

test("evidence that changes between the first pass and the settling pass: the settled verdict is the fresh one", async () => {
  // The GUI leg of q1 finishes green after the first pass has read it (load 9 of 4+4 first-pass loads).
  const fx = { ...RECORDED[0], script: (n, s) => { if (n === 9) s.ci.q1 = SUCCESS; } };
  const a = world({ ...fx, script: (n, s) => { if (n === 3) s.ci.q1 = SUCCESS; } }); // old flow: changes during q1's first read set
  const b = world(fx);
  await oldFlow(a);
  await newFlow(b);
  assert.deepEqual(finalStates(b), { q0: SUCCESS, q1: SUCCESS, q2: SUCCESS, q3: SUCCESS });
  assert.deepEqual(finalStates(a), finalStates(b));
});

test("a PR verdict withdrawn after the first pass reaches every commit above it through the settling pass", async () => {
  const fx = { ...RECORDED[1], script: (n, s) => { if (n === 9) s.pr[1463] = FAILURE; } };
  const b = world(fx);
  await newFlow(b);
  assert.deepEqual(finalStates(b), { q0: SUCCESS, q1: FAILURE, q2: FAILURE, q3: FAILURE });
});

test("every settling verdict comes from reads made after that commit's last write", async () => {
  const fx = { ...RECORDED[0], script: (n, s) => { if (n === 9) s.ci.q1 = SUCCESS; if (n === 13) s.pr[1479] = FAILURE; } };
  const w = world(fx);
  const seen = [];
  const evaluate = async (sha, reads) => {
    const before = w.loadLog.length;
    const r = await w.evaluate(sha, reads);
    seen.push({ sha, reads, newLoads: w.loadLog.slice(before) });
    return r;
  };
  await settleStack(w.shas, evaluate, w.write);
  // A pass's reads are the loads made under that pass's read set; for each settling evaluation of a commit, every load in its
  // read set happened after that commit's write that preceded the evaluation.
  const loadsOf = new Map();
  for (const s of seen) loadsOf.set(s.reads.pass, [...(loadsOf.get(s.reads.pass) ?? []), ...s.newLoads]);
  const firstSet = seen[0].reads.pass;
  for (const s of seen.filter((x) => x.reads.pass !== firstSet && loadsOf.get(x.reads.pass).length)) {
    const lastWrite = Math.max(...w.writes.filter((x) => x.sha === s.sha && x.at < Math.min(...loadsOf.get(s.reads.pass).map((l) => l.at))).map((x) => x.at));
    for (const l of loadsOf.get(s.reads.pass)) assert.ok(l.at > lastWrite, `${s.sha}: load ${l.key} at ${l.at} after write at ${lastWrite}`);
  }
  assert.deepEqual(finalStates(w), { q0: SUCCESS, q1: SUCCESS, q2: SUCCESS, q3: FAILURE });
});

test("no read crosses passes: each settling round makes its own read set", async () => {
  const w = world(RECORDED[1]);
  const sets = new Set();
  await settleStack(w.shas, async (sha, reads) => { sets.add(reads.pass); return w.evaluate(sha, reads); }, w.write);
  // First pass, one private set per green result that reused a read, and one private settling set per commit (D569).
  assert.equal(sets.size, 1 + (w.shas.length - 1) + w.shas.length);
});

test("a commit with nothing to post is neither written nor settled", async () => {
  const writes = [], calls = [];
  await settleStack(["a", "b"], async (sha) => { calls.push(sha); return sha === "a" ? null : { state: SUCCESS }; }, (sha, r) => writes.push(sha));
  assert.deepEqual(writes, ["b"]);
  assert.deepEqual(calls, ["a", "b", "b"]);
});

test("settling stops after the rounds limit while the state keeps changing", async () => {
  let i = 0;
  const states = [PENDING, SUCCESS, PENDING, SUCCESS, PENDING, SUCCESS];
  const writes = [];
  const last = await settleStack(["a"], async () => ({ state: states[i++] }), (sha, r) => writes.push(r.state), 3);
  assert.deepEqual(writes, [PENDING, SUCCESS, PENDING, SUCCESS]);
  assert.equal(last.get("a").state, SUCCESS);
});

test("passReads: one load per key, a failed load is read again", async () => {
  const r = passReads();
  let n = 0;
  const [x, y] = await Promise.all([r.once("k", () => ++n), r.once("k", () => ++n)]);
  assert.equal(x, 1); assert.equal(y, 1); assert.equal(n, 1);
  await assert.rejects(r.once("bad", () => { throw new Error("rate limit"); }));
  await new Promise((ok) => setImmediate(ok));
  assert.equal(await r.once("bad", () => "ok"), "ok");
  assert.deepEqual(r.stats, { loads: 3, reused: 1 });
});

test("evaluate.mjs keys PR readings by number, exact head and design parent, and earlier visual evidence by sha, through settleStack", () => {
  const src = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  assert.notEqual(prKey(7, "head", "before"), prKey(7, "head", "after"));
  assert.match(src, /reads\.once\(prKey\(pulls\[0\]\.number, p\[1\], parent\)/);
  assert.match(src, /pulls: readOpen, parent/);
  assert.match(src, /reads\.once\(queueKey\(step\.sha\)/);
  assert.match(src, /readQueueVisual\(step\.sha, runs\)/);
  assert.match(src, /readQueueCommit\(groupSha, macExempt, requireProducerJobs\)/, "the queue reader receives the current group's scope requirements");
  assert.match(src, /settleStack\(shas, \(sha, reads\) => groupResult\(sha, reads\)/);
  assert.doesNotMatch(src, /readQueueCommit\((?:s|step)\.sha/, "earlier group members supply visual evidence only");
  assert.doesNotMatch(src, /groupPrReads|readPr\(/, "no time-based PR reuse across passes");
});

// ---- review round 1 (macrevb-1510-1, -2) ----

// A write is "stale green" when it publishes success while the world at that moment already says otherwise because of a change
// made before the evaluation behind the write started reading. Here every change is made at a known point outside the reads.
function guardWrites(w) {
  const bad = [];
  const write = async (sha, r) => {
    w.write(sha, r);
    if (r.state === SUCCESS && (await w.evaluate(sha, null)).state !== SUCCESS) bad.push(sha);
  };
  return { write, bad };
}

test("macrevb-1510-1: an approval withdrawn after the lower commit is written never reaches an upper success (first pass)", async () => {
  const w = world({ prs: [1458, 1463], pr: { 1458: SUCCESS, 1463: SUCCESS }, ci: { q0: SUCCESS, q1: SUCCESS } });
  const g = guardWrites(w);
  await settleStack(w.shas, w.evaluate, async (sha, r) => { await g.write(sha, r); if (sha === "q0" && w.writes.length === 1) w.state.pr[1458] = FAILURE; });
  assert.deepEqual(g.bad, [], "no success published on the withdrawn approval");
  assert.deepEqual(w.writes.filter((x) => x.sha === "q1").map((x) => x.state), [FAILURE], "the upper commit only ever reads failure");
  assert.deepEqual(finalStates(w), { q0: FAILURE, q1: FAILURE });
});

test("macrevb-1510-1: an approval withdrawn inside a settling round never reaches an upper success written in that round", async () => {
  // First pass: the upper commit's own run is still going (pending). Settling round 1: the lower commit reads its PR approved;
  // then, before the upper commit's evaluation reads anything, the approval is withdrawn and the upper run finishes green.
  const w = world({ prs: [1458, 1463], pr: { 1458: SUCCESS, 1463: SUCCESS }, ci: { q0: SUCCESS, q1: PENDING } });
  const g = guardWrites(w);
  let round = 0;
  await settleStack(w.shas, async (sha, reads) => {
    if (sha === "q1" && ++round === 2) { w.state.pr[1458] = FAILURE; w.state.ci.q1 = SUCCESS; }
    return w.evaluate(sha, reads);
  }, g.write);
  assert.deepEqual(g.bad, [], "no success published on the withdrawn approval");
  assert.ok(!w.writes.some((x) => x.sha === "q1" && x.state === SUCCESS));
  assert.equal(finalStates(w).q1, FAILURE);
});

test("macrevb-1510-2: a rate limit on an upper commit still lets the lower written commit settle, then fails the run", async () => {
  class RateLimitError extends Error {}
  const w = world({ prs: [1458, 1463], pr: { 1458: SUCCESS, 1463: SUCCESS }, ci: { q0: SUCCESS, q1: SUCCESS } });
  const evaluate = async (sha, reads) => { if (sha === "q1") throw new RateLimitError("HTTP 403 rate limit exceeded"); return w.evaluate(sha, reads); };
  // The lower commit is written from a snapshot that has just changed: its approval is withdrawn right after its write.
  const write = (sha, r) => { w.write(sha, r); if (sha === "q0" && w.writes.length === 1) w.state.pr[1458] = FAILURE; };
  await assert.rejects(settleStack(w.shas, evaluate, write), RateLimitError, "the run still fails, so the wake retries the upper commit");
  assert.deepEqual(w.writes.map((x) => [x.sha, x.state]), [["q0", SUCCESS], ["q0", FAILURE]], "the lower commit settled on fresh reads");
});

test("macrevb-1510-2: an error in one settling evaluation does not stop the others; the first error is raised at the end", async () => {
  const w = world(RECORDED[0]);
  let n = 0;
  const evaluate = async (sha, reads) => { if (sha === "q1" && ++n === 2) throw new Error("boom"); return w.evaluate(sha, reads); };
  const write = (sha, r) => { w.write(sha, r); if (w.writes.length === 4) w.state.ci.q1 = SUCCESS; };
  await assert.rejects(settleStack(w.shas, evaluate, write), /boom/);
  assert.deepEqual(finalStates(w), { q0: SUCCESS, q1: PENDING, q2: SUCCESS, q3: SUCCESS }, "q2 and q3 settled to green past q1's error");
});

test("D569 macrevb-1510-1: an approval withdrawn between the lower and the upper settling read corrects an upper success already written", async () => {
  // Both entries are green and written in the first pass. The lower entry's settling read still sees its member approved; the
  // approval is withdrawn before the upper entry starts settling. The upper status must be corrected before the evaluator returns.
  const w = world({ prs: [1458, 1463], pr: { 1458: SUCCESS, 1463: SUCCESS }, ci: { q0: SUCCESS, q1: SUCCESS } });
  let lower = 0;
  const evaluate = async (sha, reads) => {
    const r = await w.evaluate(sha, reads);
    if (sha === "q0" && ++lower === 2) w.state.pr[1458] = FAILURE; // right after the lower entry's settling read
    return r;
  };
  await settleStack(w.shas, evaluate, w.write);
  assert.deepEqual(w.writes.filter((x) => x.sha === "q1").map((x) => x.state), [SUCCESS, FAILURE], "the upper success is corrected");
  assert.equal(finalStates(w).q1, FAILURE);
});
