// SPDX-License-Identifier: MIT
// WP3.2 (merge-pipeline-v2, AUD-03): one shared macOS/GUI cover reader and one verdict for both evaluators. Every fixture runs
// through both entry points over the same combined SHA: modelplan-gates (rules.mjs queueCommitState, as evaluate.mjs calls it)
// and ci-ok mac-ok (judge.mjs judgeCommit "mac", as run.mjs calls it), each fed by the shared reader (mac-cover.mjs). They must
// give the same state, and the state the case expects.
import test from "node:test";
import assert from "node:assert/strict";
import { readGuiCover, readMacCovers } from "../merge-gates/mac-cover.mjs";
import { queueCommitState } from "../merge-gates/rules.mjs";
import { judgeCommit } from "../ci-ok/judge.mjs";
import { G, REPO, cases, world } from "./fixtures/mac-cover-cases.mjs";

// What each evaluator reads, through the shared reader (fresh copies per evaluator: the reader annotates the runs it is given).
async function evidence(c) {
  const w = world(c);
  const queueRuns = await readMacCovers(G, w.queueRuns.map((r) => ({ ...r })), w.deps);
  const guiCover = await readGuiCover(G, w.desktopJobs, w.deps);
  return { queueRuns, guiCover, desktopJobs: w.desktopJobs, desktopRunId: w.desktopRun.id };
}
const gate = async (c) => { const e = await evidence(c); return queueCommitState({ ...e, queueStatuses: [], queueCheckRuns: [], groupSha: G, repo: REPO, now: c.now }); };
const ciOk = async (c) => { const e = await evidence(c); return judgeCommit({ cls: "mac", sha: G, ...e, queueStatuses: [], queueCheckRuns: [], repo: REPO, now: c.now }); };

for (const c of cases()) {
  test("AUD-03 both entry points: " + c.name + " -> " + c.expect, async () => {
    const [g, m] = await Promise.all([gate(c), ciOk(c)]);
    assert.equal(g.state, c.expect, "modelplan-gates: " + g.why);
    assert.equal(m.state, c.expect, "mac-ok: " + m.why);
    if (c.why) { assert.match(g.why, c.why, "modelplan-gates"); assert.match(m.why, c.why, "mac-ok"); }
  });
}

test("one Mac leg set per window: both deferred workflows are covered by the same tail group", async () => {
  const [c] = cases().filter((x) => x.oneLegSet);
  const { queueRuns } = await evidence(c);
  const covered = queueRuns.filter((r) => r.macCover);
  assert.equal(covered.length, 2);
  assert.deepEqual([...new Set(covered.map((r) => r.macCover.run.head_sha))], [c.oneLegSet]);
});

test("the reader marks unreadable jobs and leaves a missing cover null (never a pass)", async () => {
  const [missing] = cases().filter((c) => c.name.startsWith("missing"));
  const a = await evidence(missing);
  assert.equal(a.queueRuns.find((r) => r.path.endsWith("/ci.yml")).macCover, null);
  const [unread] = cases().filter((c) => c.name.startsWith("unreadable jobs"));
  const b = await evidence(unread);
  assert.equal(b.queueRuns.find((r) => r.path.endsWith("/ci.yml")).jobsUnreadable, true);
});

// The two entry points must share the reader, not copies of it.
test("modelplan-gates and ci-ok both read covers through mac-cover.mjs, and neither keeps its own copy", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  for (const p of ["merge-gates/evaluate.mjs", "ci-ok/run.mjs"]) {
    const s = src(p);
    assert.match(s, /from "(?:\.\.\/merge-gates|\.)\/mac-cover\.mjs"/, p + " imports the shared reader");
    assert.doesNotMatch(s, /parseCoverRecord|macCoverCandidate|GUI_COVER_TITLE/, p + " keeps no reader of its own");
  }
});
