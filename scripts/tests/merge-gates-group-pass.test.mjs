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
    assert.equal(b.loads, 2 * 2 * d);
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
  for (const s of seen) loadsOf.set(s.reads, [...(loadsOf.get(s.reads) ?? []), ...s.newLoads]);
  const firstSet = seen[0].reads;
  for (const s of seen.filter((x) => x.reads !== firstSet)) {
    const lastWrite = Math.max(...w.writes.filter((x) => x.sha === s.sha && x.at < Math.min(...loadsOf.get(s.reads).map((l) => l.at))).map((x) => x.at));
    for (const l of loadsOf.get(s.reads)) assert.ok(l.at > lastWrite, `${s.sha}: load ${l.key} at ${l.at} after write at ${lastWrite}`);
  }
  assert.deepEqual(finalStates(w), { q0: SUCCESS, q1: SUCCESS, q2: SUCCESS, q3: FAILURE });
});

test("no read crosses passes: each settling round makes its own read set", async () => {
  const w = world(RECORDED[1]);
  const sets = new Set();
  await settleStack(w.shas, async (sha, reads) => { sets.add(reads); return w.evaluate(sha, reads); }, w.write);
  assert.equal(sets.size, 2, "first pass + one settling round when nothing changed");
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

test("evaluate.mjs keys PR readings by number and exact head, and queue evidence by sha, through settleStack", () => {
  const src = readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8");
  assert.match(src, /reads\.once\(prKey\(pulls\[0\]\.number, p\[1\]\)/);
  assert.match(src, /reads\.once\(queueKey\(sha\)/);
  assert.match(src, /settleStack\(shas, \(sha, reads\) => groupResult\(sha, reads\)/);
  assert.doesNotMatch(src, /readQueueCommit\(groupSha\)|readQueueCommit\(s\.sha\)/, "every queue commit read goes through the pass");
  assert.doesNotMatch(src, /groupPrReads|readPr\(/, "no time-based PR reuse across passes");
});
