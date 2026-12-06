// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { holdsOwnerPool, isSeedRun, lastSeed, seedDecision } from "../mac-compile/seed-schedule.mjs";
import { isWorkflowFile, workflowProblems } from "../workflow-policy.mjs";

const SEED_OLD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", MAIN = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const seedRun = (o = {}) => ({ id: 1, event: "workflow_dispatch", display_title: "mac-compile", conclusion: "success", status: "completed", head_sha: SEED_OLD, created_at: "2026-12-06T07:19:46Z", ...o });
const prRun = (o = {}) => ({ id: 2, event: "workflow_run", display_title: "mac-compile cccccccccccccccccccccccccccccccccccccccc", status: "in_progress", conclusion: null, head_sha: "cccccccccccccccccccccccccccccccccccccccc", created_at: "2026-12-06T09:00:00Z", ...o });
const J = (plan, compile) => [{ name: "plan", status: plan }, ...(compile ? [{ name: "compile", status: compile }] : [])];
const decide = (o = {}) => seedDecision({ runs: [seedRun()], jobs: {}, mainSha: MAIN, changed: ["desktop/native/App/Sources/A.swift"], ...o });

test("seed run recognition: only a title-less dispatch is a seed", () => {
  assert.ok(isSeedRun(seedRun()));
  assert.ok(!isSeedRun(seedRun({ display_title: "mac-compile PR #1378" })));
  assert.ok(!isSeedRun(seedRun({ event: "workflow_run" })));
  assert.equal(lastSeed([seedRun({ id: 5, conclusion: "failure" }), seedRun({ id: 4, head_sha: "cccccccccccccccccccccccccccccccccccccccc", created_at: "2026-12-01T00:00:00Z" }), seedRun()]).id, 1, "newest successful seed");
});

test("canary a: a queued or running PR compile makes the scheduled run skip", () => {
  const queued = prRun({ id: 7, status: "queued" });
  const d = decide({ runs: [seedRun(), queued], jobs: { 7: J("completed", "queued") } });
  assert.equal(d.seed, false); assert.equal(d.busy, true); assert.equal(d.inputsChanged, true);
  assert.match(d.why, /^skip: owner compile pool busy/);
  assert.equal(decide({ runs: [seedRun(), prRun({ id: 8 })], jobs: { 8: J("completed", "in_progress") } }).seed, false, "running");
  assert.equal(decide({ runs: [seedRun(), prRun({ id: 9 })], jobs: { 9: J("in_progress") } }).seed, false, "plan still running: the pool is not known free");
  assert.equal(decide({ runs: [seedRun(), prRun({ id: 10 })], jobs: {} }).seed, false, "jobs unread: busy");
  assert.equal(decide({ runs: [seedRun(), prRun({ id: 11, status: "queued" })], jobs: { 11: null } }).seed, false);
});

test("canary b: unchanged inputs skip, whatever the pool does", () => {
  const same = decide({ runs: [seedRun({ head_sha: MAIN })], changed: null });
  assert.equal(same.seed, false); assert.match(same.why, /^skip: last seed .* is at main/);
  const other = decide({ changed: ["data/plans.json", "cli/main.go", "desktop/native-notes.md", "scripts/ci-pool/select.mjs"] });
  assert.equal(other.seed, false); assert.equal(other.inputsChanged, false); assert.match(other.why, /no seed input changed/);
});

test("canary c: changed inputs and an idle pool seed", () => {
  const d = decide();
  assert.equal(d.seed, true); assert.match(d.why, /^seed: 1 seed input file\(s\) changed/); assert.match(d.why, /pool idle/);
  assert.equal(decide({ changed: ["scripts/mac-compile/run.sh"] }).seed, true, "the seed build script is an input");
  const hosted = prRun({ id: 12 });
  assert.equal(decide({ runs: [seedRun(), hosted], jobs: { 12: J("completed", "completed") } }).seed, true, "a hosted-pool run (owner compile job skipped) does not hold the owner pool");
  assert.equal(decide({ runs: [seedRun(), prRun({ id: 13, status: "completed", conclusion: "success" })] }).seed, true, "a finished run is not busy");
});

test("doubt: unknown history or an unreadable diff counts as changed; unknown pool counts as busy", () => {
  assert.equal(decide({ runs: [] }).seed, true, "no seed on record");
  assert.match(decide({ runs: [] }).why, /no successful seed/);
  assert.equal(decide({ changed: null }).seed, true, "compare failed or hit the file cap");
  assert.equal(decide({ runs: [seedRun({ conclusion: "failure" })] }).seed, true, "a failed seed is no seed");
  assert.equal(holdsOwnerPool(prRun({ status: "queued" }), null), true);
});

test("the workflow: scheduled daily at 10:00Z, main only, token only in the decision step, every step has a timeout", () => {
  const path = ".github/workflows/mac-compile-seed-schedule.yml";
  const text = readFileSync(new URL("../../" + path, import.meta.url), "utf8");
  assert.ok(isWorkflowFile(path));
  assert.deepEqual(workflowProblems(path, text), []);
  assert.match(text, /cron: "0 10 \* \* \*"/);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.equal((text.match(/secrets\./g) ?? []).length, 1);
  assert.equal((text.match(/^\s+- (uses|run):/gm) ?? []).length, (text.match(/^\s+timeout-minutes:/gm) ?? []).length - 1, "one timeout per step plus the job's");
  assert.ok(!/pull_request/.test(text.replace(/#.*$/gm, "")));
});
