// SPDX-License-Identifier: MIT
// WP3.2 prep (AUD-03): one shared macOS cover reader and one verdict for both evaluators. The gate entry point passes now;
// the ci-ok entry point is a todo until WP3.2 wires mac-ok to the same reader (judge.mjs judgeCommit "mac").
import test from "node:test";
import assert from "node:assert/strict";
import { macCoversVerdict, readMacCovers } from "../merge-gates/mac-cover.mjs";
import { macCoversState } from "../merge-gates/rules.mjs";
import { G, REPO, cases, depsFor, queueRunsFor } from "./fixtures/mac-cover-cases.mjs";

for (const c of cases()) {
  test("gate entry (macCoversState over the shared reader): " + c.name + " -> " + c.expect, async () => {
    const v = await macCoversVerdict(G, queueRunsFor(c), depsFor(c));
    assert.equal(v.state, c.expect, v.why);
    if (c.why) assert.match(v.why, c.why);
  });
}

test("the reader marks unreadable jobs and leaves a missing cover null (never a pass)", async () => {
  const [missing] = cases().filter((c) => c.name.startsWith("missing"));
  const runs = await readMacCovers(G, queueRunsFor(missing), depsFor(missing));
  assert.equal(runs[0].macCover, null);
  const [unread] = cases().filter((c) => c.name.startsWith("unreadable jobs"));
  const r2 = await readMacCovers(G, queueRunsFor(unread), depsFor(unread));
  assert.equal(r2[0].jobsUnreadable, true);
  assert.equal(macCoversState(r2, { groupSha: G, repo: REPO }).state, "pending");
});

test("one Mac leg set per window: both deferred workflows are covered by the same tail group", async () => {
  const [c] = cases().filter((x) => x.oneLegSet);
  const runs = await readMacCovers(G, queueRunsFor(c), depsFor(c));
  const shas = new Set(runs.map((r) => r.macCover?.run?.head_sha));
  assert.deepEqual([...shas], [c.oneLegSet]);
});

// WP3.2 wires mac-ok (scripts/ci-ok/judge.mjs judgeCommit cls "mac", run.mjs) to readMacCovers + macCoversState; until then
// mac-ok does not read MAC_TAIL_WORKFLOWS covers at all (AUD-03), so this stays a todo and documents the target.
for (const c of cases()) {
  test("ci-ok mac-ok entry: " + c.name + " -> " + c.expect, { todo: "WP3.2: mac-ok must use the shared cover reader" }, async () => {
    const { judgeCommit } = await import("../ci-ok/judge.mjs");
    const queueRuns = await readMacCovers(G, queueRunsFor(c), depsFor(c));
    const v = judgeCommit({ cls: "mac", sha: G, queueRuns, queueCheckRuns: [], desktopJobs: null, repo: REPO, now: Date.parse("2026-12-06T09:10:00Z"), requiredOverride: c.workflows });
    assert.equal(v.state, c.expect, v.why);
  });
}
