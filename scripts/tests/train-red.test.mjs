// SPDX-License-Identifier: MIT
// D587 WP3: red train -> rerun once -> attribution -> at most one revert PR (scripts/train/red.mjs, revert.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { attribute, plan, nextState, commitPr, inert, rangeOf, renderIncident, parseState, REVERT_BRANCH } from "../train/red.mjs";
import { validPlan, carriedLines, revertBody } from "../train/revert.mjs";
import { trainOkProblems, TRAIN_REVERT_RUN } from "../workflow-policy.mjs";

const sha = (c) => c.repeat(40).slice(0, 40);
const ex = (s) => "$" + "{{ " + s + " }}";
const G = sha("0"), R1 = sha("1"), R2 = sha("2"), R3 = sha("3"), R4 = sha("4");
const product = [{ key: "native", cls: "product", why: "failure on modelplan-mac-gui-2" }];
const docsPr = { sha: sha("d"), pr: 11, files: ["docs/mac-ci.md", "README.md"] };
const culpritPr = { sha: sha("c"), pr: 12, files: ["desktop/native/ModelPlanDock/Native/A.swift"] };
const otherPr = { sha: sha("e"), pr: 13, files: ["cli/internal/rows/r.go"] };

test("commitPr and inert paths", () => {
  assert.equal(commitPr("Merge pull request #1429 from modelplan/fix/ref-c-amp\n\nbody"), 1429);
  assert.equal(commitPr("Fix the dock (#77)"), 77);
  assert.equal(commitPr("Data: ModelPlan 0.24.41"), null);
  assert.ok(inert("docs/a/b.md") && inert("README.md"));
  assert.ok(!inert("desktop/native/README.md"), "markdown below the root can be a fixture");
  assert.ok(!inert("scripts/check-source-policy.mjs"));
});

test("canary: a seeded regression next to an unrelated docs PR is attributed to its one culprit, only after the rerun", () => {
  assert.equal(attribute({ failed: product, attempt: 1, range: [docsPr, culpritPr] }).kind, "await-rerun");
  const a = attribute({ failed: product, attempt: 2, range: [docsPr, culpritPr] });
  assert.equal(a.kind, "culprit");
  assert.deepEqual(a.culprit, { sha: culpritPr.sha, pr: 12 });
});

test("canary: no innocent revert: interaction, infrastructure, mixed, direct push, inert-only, revert of a revert", () => {
  const two = attribute({ failed: product, attempt: 2, range: [culpritPr, docsPr, otherPr] });
  assert.equal(two.kind, "ambiguous");
  assert.deepEqual(two.suspects.map((s) => s.pr), [12, 13]);
  assert.equal(attribute({ failed: [{ key: "native", cls: "infrastructure" }], attempt: 2, range: [culpritPr] }).kind, "infrastructure");
  assert.equal(attribute({ failed: [...product, { key: "perf", cls: "infrastructure" }], attempt: 2, range: [culpritPr] }).kind, "ambiguous");
  assert.equal(attribute({ failed: product, attempt: 2, range: [{ ...culpritPr, pr: null }] }).kind, "ambiguous");
  assert.equal(attribute({ failed: product, attempt: 2, range: [docsPr] }).kind, "ambiguous");
  assert.equal(attribute({ failed: product, attempt: 2, range: [] }).kind, "ambiguous");
  assert.equal(attribute({ failed: product, attempt: 2, range: [{ ...culpritPr, files: null }, docsPr] }).kind, "culprit", "an unreadable diff counts as a suspect");
  assert.equal(attribute({ failed: product, attempt: 2, range: [{ ...culpritPr, files: null }, otherPr] }).kind, "ambiguous");
  assert.equal(attribute({ failed: product, attempt: 2, range: [{ ...culpritPr, branch: "train-revert/pr-9-abc" }] }).kind, "ambiguous");
  assert.equal(attribute({ failed: [], attempt: 2, range: [culpritPr] }).kind, "none");
});

// Records as train-ok evaluates them: newest first.
const rec = (s, state, over = {}) => ({ sha: s, train: { state, run: Number.parseInt(s.slice(0, 6), 16) || 1, attempt: 1, failed: state === "fail" ? product : [], ...over } });
const line = [R4, R3, R2, R1, G];
const isAncestor = (x, y) => line.indexOf(x) >= line.indexOf(y);

test("plan: the oldest red after green is rerun once, then attributed; an older unfinished run defers everything", () => {
  let p = plan({ green: G, records: [rec(R3, "fail"), rec(R1, "fail")], open: [], isAncestor });
  assert.equal(p.rerun, rec(R1, "fail").train.run, "the first red, not the newest");
  assert.equal(p.incident, null);
  p = plan({ green: G, records: [rec(R3, "fail"), rec(R1, "fail", { attempt: 2 })], open: [], isAncestor });
  assert.equal(p.rerun, null);
  assert.equal(p.incident.red, R1);
  assert.equal(p.incident.latest, R3);
  assert.equal(p.incident.fingerprint, G + ".." + R1);
  p = plan({ green: G, records: [rec(R3, "fail"), { sha: R1, train: { state: "pending", status: "in_progress" } }], open: [], isAncestor });
  assert.deepEqual([p.rerun, p.incident], [null, null]);
  // A newer train waiting in the concurrency group would be replaced by the rerun: wait for it to start.
  p = plan({ green: G, records: [{ sha: R3, train: { state: "pending", status: "pending" } }, rec(R1, "fail")], open: [], isAncestor });
  assert.equal(p.rerun, null);
  assert.match(p.wait, /waiting/);
  p = plan({ green: G, records: [{ sha: R3, train: { state: "pending", status: "in_progress" } }, rec(R1, "fail")], open: [], isAncestor });
  assert.ok(p.rerun, "a newer train that is only running does not block the rerun");
});

test("canary: a retry-green flake opens nothing", () => {
  const p = plan({ green: R1, records: [], open: [], isAncestor });
  assert.deepEqual([p.rerun, p.incident, p.close], [null, null, []]);
  const p2 = plan({ green: G, records: [rec(R1, "pass", { attempt: 2 })], open: [], isAncestor });
  assert.deepEqual([p2.rerun, p2.incident], [null, null]);
});

test("canary: one incident and one revert per first red; a duplicate completion plans nothing", () => {
  const incident = plan({ green: G, records: [rec(R1, "fail", { attempt: 2 })], open: [], isAncestor }).incident;
  const range = [docsPr, culpritPr];
  const first = nextState({ incident, prev: null, carry: null, range, revertOn: true, now: "t1" });
  assert.equal(first.revert, true);
  assert.equal(first.state.plannedAt, "t1");
  const again = nextState({ incident, prev: { ...first.state, number: 5 }, carry: null, range, revertOn: true, now: "t2" });
  assert.equal(again.revert, false);
  assert.equal(again.state.plannedAt, "t1");
  const moved = nextState({ incident: { ...incident, green: sha("9"), fingerprint: sha("9") + ".." + R1 }, prev: null, carry: { ...first.state, revertPr: 99 }, range, revertOn: true, now: "t3" });
  assert.equal(moved.revert, false);
  assert.equal(moved.state.revertPr, 99);
  const off = nextState({ incident, prev: null, carry: null, range, revertOn: false, now: "t4" });
  assert.equal(off.state.attribution.kind, "culprit");
  assert.equal(off.revert, false);
  assert.equal(nextState({ incident, prev: null, carry: null, range: [culpritPr, otherPr], revertOn: true, now: "t5" }).revert, false);
  const s = { ...first.state, failed: [{ key: "native", cls: "product", why: "a --> b | c" }] };
  assert.deepEqual(parseState(renderIncident(s, "modelplan/modelplan")), s);
});

test("canary: after the revert merges, a green recovery train closes the incident", () => {
  const open = [{ number: 5, fingerprint: G + ".." + R1, red: R1 }];
  const p = plan({ green: R3, records: [], open, isAncestor });
  assert.deepEqual(p.close.map((c) => c.number), [5]);
  assert.match(p.close[0].why, /recovered/);
  const q = plan({ green: sha("9"), records: [rec(R1, "fail", { attempt: 2 })], open, isAncestor: () => false });
  assert.match(q.close[0].why, /superseded/);
  assert.equal(q.incident.red, R1);
});

test("rangeOf reads first-parent merges between green and the red commit from git", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "train-red-"));
  const run = (...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const cwd = process.cwd();
  try {
    run("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n"); run("add", "-A"); run("commit", "-qm", "base");
    const green = run("rev-parse", "HEAD");
    const merge = (branch, n, file) => {
      run("checkout", "-q", "-b", branch, "main");
      fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), branch + "\n"); run("add", "-A"); run("commit", "-qm", "work " + branch);
      run("checkout", "-q", "main"); run("merge", "-q", "--no-ff", "-m", "Merge pull request #" + n + " from o/" + branch + "\n\nTitle " + n, branch);
      return run("rev-parse", "HEAD");
    };
    const m1 = merge("docs-x", 21, "docs/x.md");
    const m2 = merge("train-revert/pr-9-abc", 22, "desktop/native/y.swift");
    process.chdir(dir);
    const r = rangeOf(green, m2);
    assert.deepEqual(r.map((c) => [c.sha, c.pr, c.inert, c.branch]), [[m1, 21, true, "docs-x"], [m2, 22, false, "train-revert/pr-9-abc"]]);
    assert.deepEqual(r[1].files, ["desktop/native/y.swift"]);
    assert.equal(attribute({ failed: product, attempt: 2, range: r }).kind, "ambiguous", "the only candidate is a train revert");
  } finally { process.chdir(cwd); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("revert PR: a plan is fully specified; the body carries the gate's metadata lines and the evidence", () => {
  const p = { pr: 12, sha: culpritPr.sha, incident: 5, red: R1, green: G, legs: ["native"] };
  assert.ok(validPlan(p));
  for (const bad of [{ ...p, pr: "12" }, { ...p, sha: "main" }, { ...p, incident: 0 }, { ...p, legs: null }, null]) assert.ok(!validPlan(bad));
  assert.equal(REVERT_BRANCH(12, culpritPr.sha), "train-revert/pr-12-" + culpritPr.sha.slice(0, 12));
  const body = "Intro\n\nReference: CodexBar@0827f30 Sources/A.swift\nPorted from:\n- CodexBar@0827f30 Sources/A.swift:f -> cli/a.go:f\n- x\nScenarios: S1\nmore";
  assert.deepEqual(carriedLines(body, 12), ["Reference: CodexBar@0827f30 Sources/A.swift", "Ported from:", "- CodexBar@0827f30 Sources/A.swift:f -> cli/a.go:f", "- x", "Scenarios: S1"]);
  assert.deepEqual(carriedLines("", 12), ["Reference: none (revert of #12, attributed by the main train; it adds no new code)", "Ported from: none (revert)", "Scenarios: none"]);
  const text = revertBody({ plan: p, pull: { body }, incidentUrl: "https://x/issues/5", why: "only #12 ...", repo: "modelplan/modelplan" });
  assert.match(text, /^Reverts #12 \(merge c{40}\)/);
  assert.match(text, /\nReference: CodexBar@0827f30 Sources\/A\.swift\n/);
  assert.match(text, /\nNEW-PR-REASON: train revert \(D587 WP3, incident https:\/\/x\/issues\/5\)\n/);
  assert.match(text, /no second automatic revert/);
});

test("train-ok.yml: the revert token is named once, in the revert step, behind the environment and the switch", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  assert.deepEqual(trainOkProblems(text), []);
  assert.ok(text.includes(TRAIN_REVERT_RUN));
  assert.ok(text.includes("\n  red:\n    needs: publish\n"));
  assert.ok(text.includes("\n  revert:\n    needs: red\n    if: " + ex("!cancelled() && needs.red.result == 'success' && needs.red.outputs.revert != '' && vars.TRAIN_REVERT == 'on'") + "\n"));
  assert.ok(text.includes("permissions:\n      contents: read\n      actions: write\n      issues: write\n"), "red reruns and keeps the incident, nothing else");
  const bad = [
    text.replace("GH_TOKEN: " + ex("secrets.TRAIN_REVERT_TOKEN"), "GH_TOKEN: " + ex("secrets.PR_REVIEW_COMMENT_TOKEN")),
    text.replace("GITHUB_TOKEN: " + ex("github.token") + "\n          TRAIN_REVERT", "GITHUB_TOKEN: " + ex("secrets.TRAIN_REVERT_TOKEN") + "\n          TRAIN_REVERT"),
    text.replace("    environment: train-revert\n", ""),
    text.replace("persist-credentials: false", "persist-credentials: true"),
    text.replace("run: node scripts/train/revert.mjs", "run: node scripts/train/revert.mjs && curl x"),
    text.replace("  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request:\n"),
  ];
  for (const b of bad) { assert.notEqual(b, text); assert.ok(trainOkProblems(b).length); }
});
