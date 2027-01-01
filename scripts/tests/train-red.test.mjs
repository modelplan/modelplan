// SPDX-License-Identifier: MIT
// D587 WP3: red train -> rerun once -> attribution -> at most one revert PR (scripts/train/red.mjs, revert.mjs).
// The canaries of merge-pipeline-v3.md WP3 plus the macrevb-1544-1..5 acceptance tests, against the real reducers and
// entry points (runRed, openRevert) with a fake GitHub and real git repositories.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEPENDENCY_INSTALL_STEPS, publicState, publicLeg, attribute, plan, nextState, inert, rangeOf, verifyRange, renderIncident, parseState, REVERT_BRANCH, evidence, notReproduced, failingStep, runRed, assess, LABEL, RED_POLICY } from "../train/red.mjs";
import { validPlan, carriedLines, revertBody, openRevert } from "../train/revert.mjs";
import { judgeIssues } from "../approved-target.mjs";
import { milestoneProblems, readJourneyLog } from "../train/candidate-routes.mjs";
import { runTrainRequeue } from "../train/requeue.mjs";
import { sharedMacMembers } from "../train/shared-mac.mjs";
import { POLICY, evaluateSha, hostedLegs } from "../train/train.mjs";
import http from "node:http";
import { client } from "../merge-gates/github.mjs";
import { NOT_ACQUIRED } from "../merge-gates/hosted-retry.mjs";
import { trainOkProblems, TRAIN_REVERT_RUN } from "../workflow-policy.mjs";

const realFetch = globalThis.fetch;
const sha = (c) => c.repeat(40).slice(0, 40);
const ex = (s) => "$" + "{{ " + s + " }}";
const G = sha("0"), R1 = sha("1"), R2 = sha("2"), R3 = sha("3"), R4 = sha("4");
const STEP = "App integration tests, GUI leg (window-server classes; the rest run in native-headless)";
test.beforeEach((t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
});
const product = [{ key: "native", cls: "product", why: "failure on modelplan-mac-gui-2", step: STEP }];
const docsPr = { sha: sha("d"), pr: 11, verified: true, files: ["docs/mac-ci.md", "README.md"] };
const culpritPr = { sha: sha("c"), pr: 12, verified: true, files: ["desktop/native/ModelPlanDock/Native/A.swift"] };
const otherPr = { sha: sha("e"), pr: 13, verified: true, files: ["cli/internal/rows/r.go"] };
const at2 = (range, failed = product, previous = product) => attribute({ failed, previous, attempt: 2, range });

test("inert paths", () => {
  assert.ok(inert("docs/a/b.md") && inert("README.md"));
  assert.ok(!inert("desktop/native/README.md"), "markdown below the root can be a fixture");
  assert.ok(!inert("scripts/check-source-policy.mjs"));
});

test("canary: a seeded regression next to an unrelated docs PR is attributed to its one culprit, only after the rerun", () => {
  assert.equal(attribute({ failed: product, previous: null, attempt: 1, range: [docsPr, culpritPr] }).kind, "await-rerun");
  const a = at2([docsPr, culpritPr]);
  assert.equal(a.kind, "culprit");
  assert.deepEqual(a.culprit, { sha: culpritPr.sha, pr: 12 });
});

test("canary: no innocent revert: interaction, infrastructure, mixed, direct push, unreadable diff, inert-only, revert of a revert", () => {
  const two = at2([culpritPr, docsPr, otherPr]);
  assert.equal(two.kind, "ambiguous");
  assert.deepEqual(two.suspects.map((s) => s.pr), [12, 13]);
  const infra = [{ key: "native", cls: "infrastructure", step: null }];
  assert.equal(at2([culpritPr], infra, infra).kind, "infrastructure");
  assert.equal(at2([culpritPr], [...product, { key: "perf", cls: "infrastructure" }]).kind, "ambiguous");
  assert.equal(at2([{ ...culpritPr, pr: null, verified: false }]).kind, "ambiguous");
  assert.equal(at2([docsPr, { ...culpritPr, verified: false }]).kind, "ambiguous", "a PR number not verified against GitHub");
  assert.equal(at2([docsPr]).kind, "ambiguous");
  assert.equal(at2([]).kind, "ambiguous");
  // macrevb-1544-2: an unreadable (or empty) diff is no evidence: the range is ambiguous, never a culprit.
  assert.equal(at2([{ ...culpritPr, files: null }, docsPr]).kind, "ambiguous");
  assert.equal(at2([culpritPr, { ...docsPr, files: null }]).kind, "ambiguous", "an unread inert-looking commit beside the culprit");
  assert.equal(at2([culpritPr, { ...docsPr, files: [] }]).kind, "ambiguous");
  assert.equal(at2([{ ...culpritPr, branch: "train-revert/pr-9-abc" }]).kind, "ambiguous");
  assert.equal(attribute({ failed: [], previous: product, attempt: 2, range: [culpritPr] }).kind, "none");
});

test("macrevb-1544-1: only the same product failure on both attempts, in a non-setup step, is reproduced", () => {
  const perf = [{ key: "perf", cls: "product", why: "failure", step: "Measure" }];
  assert.equal(at2([culpritPr], product, perf).kind, "ambiguous", "different legs failed");
  assert.equal(at2([culpritPr], product, [{ ...product[0], step: "Window/input native contracts" }]).kind, "ambiguous", "same leg, different step");
  assert.equal(at2([culpritPr], product, [...product, ...perf]).kind, "ambiguous", "one of two first-attempt failures passed: a partial flake");
  assert.equal(at2([culpritPr], product, [{ key: "native", cls: "infrastructure", step: "Select Xcode (26.6)" }]).kind, "ambiguous", "attempt 1 failed in setup");
  assert.equal(at2([culpritPr], product, null).kind, "ambiguous", "no record of attempt 1");
  assert.equal(at2([culpritPr], product, []).kind, "ambiguous");
  assert.equal(at2([culpritPr]).kind, "culprit", "positive control: the same assertion twice with one proved culprit");
  assert.equal(notReproduced(product, product), null);
  // evidence(): a failure on an admitted Mac in a setup step, or with no failed step, is infrastructure.
  const verdict = { legs: [{ key: "native", id: 7, conclusion: "failure" }], failed: [{ key: "native", cls: "product", why: "failure on m" }] };
  const job = (name) => [{ id: 7, steps: [{ number: 1, name: "Set up job", conclusion: "success" }, { number: 3, name, conclusion: "failure" }, { number: 4, name: "Complete job", conclusion: "success" }] }];
  for (const s of ["Set up job", "Run actions/checkout@v4", "Run actions/setup-node@v4", "Train legs run on the owner Macs only, for main's train.yml only (D587)", "Select Xcode (26.6 17F113 on our Macs, fail loudly; image Xcode on hosted)", "Infrastructure: GUI leg hang (rerun once)"])
    assert.equal(evidence(verdict, job(s))[0].cls, "infrastructure", s);
  assert.equal(evidence(verdict, [{ id: 7 }])[0].cls, "infrastructure", "no steps recorded");
  assert.deepEqual(evidence(verdict, job(STEP)).map((f) => [f.cls, f.step]), [["product", STEP]]);
  assert.equal(failingStep(job(STEP)[0]), STEP);
  // A leg rerun-failed-jobs did not rerun (it passed on the attempt before) is not a failure of this attempt.
  const missing = { legs: [{ key: "native", id: 7 }, { key: "perf", id: null }], failed: [verdict.failed[0], { key: "perf", cls: "missing", why: "no job" }] };
  const earlier = { legs: [{ key: "native", conclusion: "failure" }, { key: "perf", conclusion: "success" }], failed: [verdict.failed[0]] };
  assert.deepEqual(evidence(missing, job(STEP), earlier).map((f) => f.key), ["native"]);
  assert.deepEqual(evidence(missing, job(STEP), null).map((f) => f.key), ["native", "perf"]);
});

// Records as train-ok evaluates them: newest first.
const rec = (s, state, over = {}) => ({ sha: s, train: { state, run: Number.parseInt(s.slice(0, 6), 16) || 1, attempt: 1, failed: state === "fail" ? product : [], ...over } });
const line = [R4, R3, R2, R1, G];
const isAncestor = (x, y) => line.indexOf(x) >= line.indexOf(y);

test("plan: the oldest red after green is rerun once, then attributed; queued trains do not defer investigation", () => {
  let p = plan({ green: G, records: [rec(R3, "fail"), rec(R1, "fail")], open: [], isAncestor });
  assert.equal(p.rerun, rec(R1, "fail").train.run, "the first red, not the newest");
  assert.equal(p.incident, null);
  p = plan({ green: G, records: [rec(R3, "fail"), rec(R1, "fail", { attempt: 2 })], open: [], isAncestor });
  assert.equal(p.rerun, null);
  assert.equal(p.incident.red, R1);
  assert.equal(p.incident.latest, R3);
  assert.equal(p.incident.fingerprint, G + ".." + R1);
  p = plan({ green: G, records: [rec(R3, "fail"), { sha: R1, train: { state: "pending", status: "in_progress" } }], open: [], isAncestor });
  assert.ok(p.rerun);
  assert.equal(p.incident, null);
  p = plan({ green: G, records: [{ sha: R3, train: { state: "pending", status: "pending" } }, rec(R1, "fail")], open: [], isAncestor });
  assert.ok(p.rerun);
  p = plan({ green: G, records: [{ sha: R3, train: { state: "pending", status: "in_progress" } }, rec(R1, "fail")], open: [], isAncestor });
  assert.ok(p.rerun, "a newer train that is only running does not block the rerun");
});

test("canary: a retry-green flake opens nothing", () => {
  const p = plan({ green: R1, records: [], open: [], isAncestor });
  assert.deepEqual([p.rerun, p.incident, p.close], [null, null, []]);
  const p2 = plan({ green: G, records: [rec(R1, "pass", { attempt: 2 })], open: [], isAncestor });
  assert.deepEqual([p2.rerun, p2.incident], [null, null]);
});

test("nextState: the plan is re-emitted until a revert PR is recorded; a carried revert PR is never repeated", () => {
  const incident = plan({ green: G, records: [rec(R1, "fail", { attempt: 2 })], open: [], isAncestor }).incident;
  const assessed = { failed: product, previous: product, range: [docsPr, culpritPr], attribution: at2([docsPr, culpritPr]) };
  const first = nextState({ incident, assessed, prev: null, carry: null, revertOn: true, now: "t1" });
  assert.equal(first.revert, true);
  assert.equal(first.state.plannedAt, "t1");
  // macrevb-1544-5: interrupted before any PR exists -> the next pass emits the same plan again (the writer dedupes).
  const again = nextState({ incident, assessed, prev: { ...first.state, number: 5 }, carry: null, revertOn: true, now: "t2" });
  assert.deepEqual([again.revert, again.state.plannedAt], [true, "t1"]);
  const done = nextState({ incident, assessed, prev: { ...first.state, revertPr: 77, number: 5 }, carry: null, revertOn: true, now: "t3" });
  assert.equal(done.revert, false);
  const moved = nextState({ incident: { ...incident, green: sha("9"), fingerprint: sha("9") + ".." + R1 }, assessed, prev: null, carry: { ...first.state, revertPr: 99 }, revertOn: true, now: "t3" });
  assert.deepEqual([moved.revert, moved.state.revertPr], [false, 99]);
  const off = nextState({ incident, assessed, prev: null, carry: null, revertOn: false, now: "t4" });
  assert.deepEqual([off.state.attribution.kind, off.revert], ["culprit", false]);
  const s = { ...first.state, failed: [{ key: "native", cls: "product", step: "a | b --> c" }] };
  assert.deepEqual(parseState(renderIncident(s, "modelplan/modelplan")), publicState(s));
  assert.equal(parseState(renderIncident(s, "modelplan/modelplan")).failed[0].step, "a | b --> c");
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

// --- real git -----------------------------------------------------------------------------------------------------------
function repoFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "train-red-"));
  const run = (...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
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
  const direct = (file, subject) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), subject + "\n"); run("add", "-A"); run("commit", "-qm", subject); return run("rev-parse", "HEAD"); };
  return { dir, run, green, merge, direct, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const pullsFor = (map) => ({ get: async (p) => { const m = /^\/commits\/([0-9a-f]{40})\/pulls$/.exec(p); assert.ok(m, p); return map[m[1]] ?? []; } });
const merged = (number, sha, branch, base = "main") => ({ number, merge_commit_sha: sha, merged_at: "2026-12-07T00:00:00Z", base: { ref: base }, head: { ref: branch } });

test("macrevb-1544-2: the range is verified against GitHub's merged-PR record, never commit titles", async () => {
  const f = repoFixture();
  try {
    const m1 = f.merge("docs-x", 21, "docs/x.md");
    const d = f.direct("docs/y.md", "Docs touch-up (#21)");
    const m2 = f.merge("fix-dock", 22, "desktop/native/y.swift");
    const raw = rangeOf(f.green, m2, f.dir);
    assert.deepEqual(raw.map((c) => [c.sha, c.files]), [[m1, ["docs/x.md"]], [d, ["docs/y.md"]], [m2, ["desktop/native/y.swift"]]]);
    const gh = pullsFor({ [m1]: [merged(21, m1, "docs-x")], [d]: [merged(21, m1, "docs-x")], [m2]: [merged(22, m2, "fix-dock")] });
    const r = await verifyRange(gh, raw);
    assert.deepEqual(r.map((c) => [c.pr, c.verified]), [[21, true], [null, false], [22, true]], "the direct commit's PR-style subject earns nothing");
    assert.equal(at2(r).kind, "ambiguous");
    assert.match(at2(r).why, /not a verified pull request merge/);
    // Positive control: verified merges with one non-inert change still qualify.
    const clean = await verifyRange(gh, [raw[0], raw[2]]);
    assert.deepEqual(at2(clean).culprit, { sha: m2, pr: 22 });
    // A PR merged elsewhere (another base) or whose merge commit differs is not verified either.
    const other = await verifyRange(pullsFor({ [m2]: [merged(22, m2, "fix-dock", "release")], [m1]: [merged(21, sha("f"), "docs-x")] }), [raw[0], raw[2]]);
    assert.deepEqual(other.map((c) => c.verified), [false, false]);
    // A merge from a train-revert branch is never the culprit.
    const rv = await verifyRange(pullsFor({ [m1]: [merged(21, m1, "docs-x")], [m2]: [merged(22, m2, "train-revert/pr-9-abc")] }), [raw[0], raw[2]]);
    assert.equal(at2(rv).kind, "ambiguous");
  } finally { f.done(); }
});

// --- a fake GitHub ------------------------------------------------------------------------------------------------------
const WF = "/actions/workflows/" + POLICY.workflow.split("/").pop();
const ownerNonguiLabels = ["self-hosted", "modelplan-mac-nongui"];
const labelsByRunner = {
  "owner-gui": ["self-hosted", "modelplan-mac-gui"],
  "owner-nongui": ownerNonguiLabels,
  "pooled-headless": ownerNonguiLabels,
  any: ["macos-15"],
};
const LEG_JOBS = POLICY.legs.map((leg) => {
  const labels = labelsByRunner[leg.runner];
  assert.ok(labels, `missing fixture labels for ${leg.runner}`);
  return { key: leg.key, name: leg.job, labels };
});
let jobId = 1000;
// fail: {legKey: step name}; a leg in skip has no job in this attempt (rerun-failed-jobs did not rerun it).
function attemptJobs(sha, n, fail = {}, skip = []) {
  const jobs = skip.includes("plan") ? [] : [{ id: ++jobId, name: POLICY.planJob, run_attempt: n, head_sha: sha, status: "completed", conclusion: "success", labels: ["ubuntu-latest"], runner_name: "GitHub Actions 1", runner_group_name: "GitHub Actions" }];
  for (const l of LEG_JOBS) {
    if (skip.includes(l.key)) continue;
    const step = fail[l.key];
    jobs.push({ id: ++jobId, name: l.name, run_attempt: n, head_sha: sha, status: "completed", conclusion: step ? "failure" : "success", labels: l.labels, runner_name: "SECRET-RUNNER-" + l.key, runner_group_name: "SECRET-GROUP-owner",
      steps: [{ number: 1, name: "Set up job", conclusion: "success" }, { number: 2, name: step ?? "Tests", conclusion: step ? "failure" : "success" }] });
  }
  return jobs;
}
function world(over = {}) {
  const w = { green: G, runs: [], jobs: {}, commitPulls: {}, pulls: {}, issues: {}, nextNumber: 500, writes: [], prs: [], failPullCreate: 0, onList: null, listCount: 0, ...over };
  const runsBy = (q) => w.runs.filter((r) => !q.head_sha || r.head_sha === q.head_sha);
  const gh = {
    pages: async (p) => {
      if (/^\/check-runs\/\d+\/annotations$/.test(p)) return { items: [], complete: true };
      if (p === "/milestones?state=open") return { complete: true, items: [
        { title: "Later", number: 1 }, { title: "beta.8", number: 9 }, { title: "beta.7", number: 8 },
      ] };
      if (p === "/pulls?state=open") return { complete: !w.openPullsCut, items: w.openPulls ?? [] };
      throw new Error("unexpected pages " + p);
    },
    get: async (p) => {
      if (/^\/check-runs\/\d+\/annotations$/.test(p)) return [];
      if (p === "/git/ref/heads/green") { if (!w.green) throw new Error("GET: HTTP 404"); return { object: { sha: w.green } }; }
      if (p === "/git/ref/heads/main") return { object: { sha: w.main } };
      let m;
      if ((m = /^\/commits\/(\w+)\/pulls$/.exec(p))) return w.commitPulls[m[1]] ?? [];
      if ((m = /^\/issues\/(\d+)$/.exec(p))) return w.issues[m[1]];
      if ((m = /^\/pulls\/(\d+)$/.exec(p))) return w.pulls[m[1]];
      throw new Error("unexpected GET " + p);
    },
    all: async (p) => {
      let m;
      if (p.startsWith(WF + "/runs?branch=main")) {
        const q = Object.fromEntries(new URLSearchParams(p.split("?")[1]));
        w.listCount++;
        if (w.onList) w.onList(w.listCount);
        return runsBy(q).map((r) => ({ ...r }));
      }
      if ((m = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(p))) return w.jobs[m[1] + "#" + m[2]] ?? [];
      if (p.startsWith("/issues?state=open&labels=" + LABEL)) return Object.values(w.issues).filter((i) => i.state === "open");
      if ((m = /^\/pulls\?state=all&head=[^:]+:(.+)$/.exec(p))) return w.prs.filter((x) => x.head === decodeURIComponent(m[1]));
      throw new Error("unexpected list " + p);
    },
    post: async (p, b) => {
      w.writes.push(["POST", p, b]);
      let m;
      if (p === "/issues") { const n = w.nextNumber++; w.issues[n] = { number: n, state: "open", body: b.body, labels: [{ name: LABEL }], html_url: "https://x/issues/" + n }; return { number: n }; }
      if (p === "/pulls") {
        if (w.failPullCreate > 0) { w.failPullCreate--; throw new Error("POST /pulls: HTTP 502"); }
        const n = w.nextNumber++; w.prs.push({ number: n, head: b.head, body: b.body }); return { number: n };
      }
      if ((m = /^\/actions\/runs\/(\d+)\/rerun-failed-jobs$/.exec(p))) return null;
      return {};
    },
    patch: async (p, b) => { w.writes.push(["PATCH", p, b]); const m = /^\/issues\/(\d+)$/.exec(p); if (m) Object.assign(w.issues[m[1]], b); return {}; },
  };
  w.gh = gh;
  return w;
}
const trainRun = (id, s, attempt, status = "completed", conclusion = "failure") => ({ id, path: POLICY.workflow, head_sha: s, head_branch: "main", event: "push", status, conclusion, run_attempt: attempt });
const tools = (shas) => ({ firstParent: (_ref, n) => shas.slice(0, n), isAncestor, tree: () => "t" });
const posts = (w, re) => w.writes.filter(([m, p]) => m === "POST" && re.test(p));

test("a job-specific acquisition retry preserves the untouched test failure and its ordinary retry", async () => {
  const run = (n, conclusion = "failure") => trainRun(41, R1, n, "completed", conclusion);
  const job = (key, n, failure = {}) => attemptJobs(R1, n, failure).find((j) => j.name === POLICY.legs.find((l) => l.key === key).job);
  const miss = { ...job("transport", 1), conclusion: "cancelled", runner_name: null, runner_group_name: null, labels: ["macos-15"], steps: [] };
  const first = attemptJobs(R1, 1, { native: STEP }).map((j) => j.name === miss.name ? miss : j);
  const native = first.find((j) => j.name === POLICY.legs[0].job);
  const transportRetry = job("transport", 2);
  const withRun = (jobs) => jobs.map((j) => ({ ...j, run_id: 41 }));

  for (const outcome of ["pass", "reproduced", "unconfirmed acquisition"]) {
    const failsAgain = outcome === "reproduced";
    const w = world({ runs: [run(2)], jobs: { "41#1": withRun(first), "41#2": withRun([transportRetry]) },
      commitPulls: { [R1]: [merged(12, R1, "seed-gui-regression")] } });
    const get = w.gh.get;
    if (outcome !== "unconfirmed acquisition") {
      w.gh.get = (url) => url === "/check-runs/" + miss.id + "/annotations" ? [{ message: NOT_ACQUIRED }] : get(url);
    }
    const input = { gh: w.gh, tools: tools([R1, G]), incidentOn: true, revertOn: true,
      readRange: () => [{ sha: R1, files: culpritPr.files }] };

    assert.equal(await runRed(input), null);
    if (outcome === "unconfirmed acquisition") {
      assert.equal(posts(w, /\/rerun-failed-jobs$/).length, 0, "an unconfirmed rerun does not restore the budget");
      const incident = parseState(Object.values(w.issues)[0].body);
      assert.deepEqual(incident.failed.map(({ key, cls }) => [key, cls]), [["native", "product"]]);
      assert.equal(incident.attribution.kind, "ambiguous", "the two attempt listings carry one physical failure");
      continue;
    }
    assert.deepEqual(posts(w, /\/rerun-failed-jobs$/).map(([, url]) => url), ["/actions/runs/41/rerun-failed-jobs"]);
    assert.equal(posts(w, /^\/issues$/).length, 0, "the acquisition rerun did not reproduce the test failure");
    const { train } = await evaluateSha({ gh: w.gh, git: input.tools, sha: R1, run: run(2), policy: RED_POLICY });
    assert.deepEqual(train.failed.map(({ key, cls }) => [key, cls]), [["native", "product"]]);
    assert.equal(train.legs.find((leg) => leg.key === "native").id, native.id);

    w.runs[0] = run(3, failsAgain ? "failure" : "success");
    w.jobs["41#3"] = withRun([job("native", 3, failsAgain ? { native: STEP } : {})]);
    const result = await runRed(input);
    assert.equal(posts(w, /\/rerun-failed-jobs$/).length, 1);
    assert.equal(posts(w, /^\/issues$/).length, failsAgain ? 1 : 0);
    assert.equal(result?.pr ?? null, failsAgain ? 12 : null, "only a reproduced product failure can attribute a revert");
  }
});

test("#4149: a lost owner Mac leaves one ordinary retry for the first hosted test failure", async () => {
  const key = "native-headless";
  const name = POLICY.legs.find((leg) => leg.key === key).job;
  const hosted = (n, failed) => ({
    ...attemptJobs(R1, n, failed ? { [key]: STEP } : {}).find((j) => j.name === name),
    run_id: 41, labels: ["macos-latest"], runner_name: "GitHub Actions 1", runner_group_name: "GitHub Actions",
  });
  for (const first of ["lost", "shutdown", "released", "failed", "failed then cancelled", "another leg failed"]) {
    for (const repeats of [false, true]) {
      const ownerFailed = first.startsWith("failed");
      const otherFailed = first === "another leg failed";
      const firstJobs = attemptJobs(R1, 1, ownerFailed ? { [key]: STEP } : otherFailed ? { native: STEP } : {})
        .map((j) => ({ ...j, run_id: 41 }));
      const owner = firstJobs.find((j) => j.name === name);
      owner.conclusion = first === "shutdown" || first === "failed then cancelled" ? "cancelled" : "failure";
      if (!ownerFailed) owner.steps[1].conclusion = "cancelled";
      if (first === "released") Object.assign(owner, { conclusion: "cancelled", steps: [], runner_id: 0, runner_name: "", runner_group_name: "" });
      const w = world({ runs: [trainRun(41, R1, 2)], jobs: { "41#1": firstJobs, "41#2": [hosted(2, true)] },
        commitPulls: { [R1]: [merged(12, R1, "headless-regression")] } });
      const input = { gh: w.gh, tools: tools([R1, G]), incidentOn: true, revertOn: false,
        readRange: () => [{ sha: R1, files: culpritPr.files }] };
      await runRed(input);
      if (ownerFailed || otherFailed) {
        assert.deepEqual(posts(w, /rerun-failed-jobs/), [], first);
        assert.equal(posts(w, /^\/issues$/).length, 1, first);
        continue;
      }
      assert.deepEqual(posts(w, /rerun-failed-jobs/).map(([, path]) => path), ["/actions/runs/41/rerun-failed-jobs"]);
      assert.equal(posts(w, /^\/issues$/).length, 0);
      w.runs[0] = trainRun(41, R1, 3, "completed", repeats ? "failure" : "success");
      w.jobs["41#3"] = [hosted(3, repeats)];
      await runRed(input);
      assert.equal(posts(w, /rerun-failed-jobs/).length, 1);
      assert.equal(posts(w, /^\/issues$/).length, repeats ? 1 : 0);
      if (repeats) {
        const incident = parseState(Object.values(w.issues)[0].body);
        assert.equal(incident.attempt, 3);
        assert.equal(incident.attribution.kind, "culprit");
        assert.deepEqual(incident.previous, [{ key, cls: "product", step: STEP }]);
      }
    }
  }
});

test("repeated failure-conclusion acquisition misses do not restore the ordinary retry", async () => {
  const miss = (n) => {
    const job = attemptJobs(R1, n).find((j) => j.name === POLICY.legs.find((leg) => leg.key === "transport").job);
    return { ...job, run_id: 41, conclusion: "failure", runner_name: null, runner_group_name: null, labels: ["macos-15"], steps: [] };
  };
  const first = miss(1), second = miss(2);
  const w = world({ runs: [trainRun(41, R1, 2)], jobs: {
    "41#1": [...attemptJobs(R1, 1).filter((j) => j.name !== first.name).map((j) => ({ ...j, run_id: 41 })), first],
    "41#2": [second],
  } });
  const get = w.gh.get;
  w.gh.get = (url) => url === "/check-runs/" + first.id + "/annotations" || url === "/check-runs/" + second.id + "/annotations"
    ? [{ message: NOT_ACQUIRED }] : get(url);
  assert.equal(await runRed({ gh: w.gh, tools: tools([R1, G]), incidentOn: true, revertOn: true, readRange: () => [] }), null);
  assert.deepEqual(posts(w, /\/rerun-failed-jobs$/), []);
});

test("macrevb-1544-4: a train that starts waiting after the first read keeps its slot; the rerun follows later", async () => {
  const w = world();
  w.runs = [trainRun(41, R1, 1), trainRun(42, R2, 1, "in_progress", null)];
  w.jobs["41#1"] = attemptJobs(R1, 1, { native: STEP });
  // The first listing sees only the running train; before the rerun decision a train for R3 starts waiting.
  w.onList = (n) => { if (n === 2) w.runs.push(trainRun(43, R3, 1, "pending", null)); };
  await runRed({ gh: w.gh, incidentOn: true, tools: tools([R3, R2, R1, G]), revertOn: true, readRange: () => [] });
  assert.equal(posts(w, /rerun-failed-jobs/).length, 1, "the waiting train does not delay investigation");
  assert.equal(posts(w, /dispatches/).length, 0);
  // Once nothing waits, the failed legs are rerun once on the original run (same SHA).
  w.onList = null;
  w.writes.length = 0;
  w.runs = [trainRun(41, R1, 1), trainRun(43, R3, 1, "in_progress", null)];
  await runRed({ gh: w.gh, incidentOn: true, tools: tools([R3, R2, R1, G]), revertOn: true, readRange: () => [] });
  assert.deepEqual(posts(w, /rerun-failed-jobs/).map(([, p]) => p), ["/actions/runs/41/rerun-failed-jobs"]);
});

test("AUD-1942: a train that starts waiting during the exact-SHA read keeps its slot", async () => {
  const w = world({ runs: [trainRun(41, R1, 1), trainRun(42, R2, 1, "in_progress", null)] });
  w.jobs["41#1"] = attemptJobs(R1, 1, { native: STEP });
  const list = w.gh.all;
  w.gh.all = async (path) => {
    if (path.includes("&head_sha=")) w.runs.push(trainRun(43, R3, 1, "pending", null));
    return list(path);
  };
  await runRed({ gh: w.gh, incidentOn: true, tools: tools([R3, R2, R1, G]), revertOn: true, readRange: () => [] });
  assert.equal(posts(w, /rerun-failed-jobs/).length, 1);
});

test("cancelled push is no longer automatically restarted", async () => {
  const w = world({ main: R1, runs: [trainRun(41, R1, 1, "completed", "cancelled")] });
  await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: false });
  assert.deepEqual(w.writes, []);
});

test("#4149: a cancelled train retries a lost headless Mac, but respects a person's cancellation and a newer train", async () => {
  const run = trainRun(41, R1, 1, "completed", "cancelled");
  const jobs = attemptJobs(R1, 1);
  const headless = jobs.find((j) => j.name.startsWith("train-native-headless /"));
  headless.conclusion = "cancelled";
  const check = async (message, newer = []) => {
    const w = world({ runs: [run, ...newer], jobs: { "41#1": jobs } });
    const get = w.gh.get;
    w.gh.get = async (path) => path === `/check-runs/${headless.id}/annotations` ? [{ message }] : get(path);
    await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: false });
    return w.writes.map(([, path]) => path);
  };
  const loss = "The self-hosted runner lost communication with the server.";
  assert.deepEqual(await check(loss), ["/actions/runs/41/rerun-failed-jobs"]);
  assert.deepEqual(await check("The runner is shutting down."), ["/actions/runs/41/rerun-failed-jobs"]);
  assert.deepEqual(await check("The operation was canceled."), []);
  assert.deepEqual(await check("The run was canceled by @someone."), []);
  assert.deepEqual(await check(loss, [trainRun(42, R2, 1, "queued", null)]), []);
});

test("a cancelled train with a product failure investigates the real failure", async () => {
  const run = trainRun(41, R1, 1, "completed", "cancelled");
  const mixed = attemptJobs(R1, 1, { native: STEP });
  const cancelled = mixed.find((job) => job.name === POLICY.legs.find((leg) => leg.key === "transport").job);
  cancelled.conclusion = "cancelled";
  const w = world({ runs: [run], jobs: { "41#1": mixed } });
  const input = { gh: w.gh, tools: tools([R1, G]), incidentOn: true, revertOn: true, readRange: () => [] };
  await runRed(input);
  assert.deepEqual(posts(w, /\/rerun-failed-jobs$/).map(([, url]) => url), ["/actions/runs/41/rerun-failed-jobs"]);
  assert.equal(posts(w, /^\/issues$/).length, 0);
  // Mixed failures on the retry must open an incident without authorizing a revert.
  w.runs[0] = { ...run, run_attempt: 2 };
  w.jobs["41#2"] = attemptJobs(R1, 2, { native: STEP }).map((job) =>
    job.name === cancelled.name ? { ...job, conclusion: "cancelled" } : job);
  assert.equal(await runRed(input), null);
  assert.equal(posts(w, /^\/issues$/).length, 1);
  const incident = parseState(Object.values(w.issues)[0].body);
  assert.ok(incident.failed.some(({ key, cls }) => key === "native" && cls === "product"));
  assert.equal(incident.attribution.kind, "ambiguous");
});

// The seeded GUI regression: R1 = the culprit's merge (with an unrelated docs PR before it), failing native twice.
function seeded({ fail1 = { native: STEP }, fail2 = { native: STEP }, skip2 = LEG_JOBS.map((l) => l.key).filter((k) => !fail1[k] && !fail2[k]) } = {}) {
  const w = world();
  w.runs = [trainRun(41, R1, 2)];
  w.jobs["41#1"] = attemptJobs(R1, 1, fail1);
  w.jobs["41#2"] = attemptJobs(R1, 2, fail2, skip2);
  const range = [{ sha: docsPr.sha, files: docsPr.files }, { sha: R1, files: culpritPr.files }];
  w.commitPulls[docsPr.sha] = [merged(11, docsPr.sha, "docs")];
  w.commitPulls[R1] = [merged(12, R1, "seed-gui-regression")];
  w.pulls[12] = { number: 12, merged: true, merge_commit_sha: R1, base: { ref: "main" }, body: "Reference: none\nScenarios: none" };
  return { w, range };
}

test("canary: seeded GUI regression -> one incident naming the culprit and one revert plan; a duplicate completion opens no second incident", async () => {
  const { w, range } = seeded();
  const p1 = await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: true, readRange: () => range, now: () => "t1" });
  assert.deepEqual([p1.pr, p1.sha, p1.red, p1.green, p1.run, p1.attempt, p1.legs], [12, R1, R1, G, 41, 2, ["native"]]);
  assert.ok(validPlan(p1));
  assert.equal(posts(w, /^\/issues$/).length, 1);
  const p2 = await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: true, readRange: () => range, now: () => "t2" });
  assert.deepEqual(p2, p1, "the same plan again until a revert PR is recorded (the writer dedupes)");
  assert.equal(posts(w, /^\/issues$/).length, 1, "one incident per red range");
  const off = seeded();
  assert.equal(await runRed({ gh: off.w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: false, readRange: () => off.range }), null, "TRAIN_REVERT off: attributed and reported, never reverted");
  assert.match(Object.values(off.w.issues)[0].body, /Culprit: #12/);
});

test("macrevb-1544-1 end to end: different legs, a setup failure or a partial flake on the rerun plan no revert", async () => {
  for (const [why, o] of [
    ["different legs", { fail1: { transport: "Measure cold start" }, fail2: { native: STEP } }],
    ["same leg, different step", { fail1: { native: "Window/input native contracts" }, fail2: { native: STEP } }],
    ["setup failure on an admitted owner Mac, twice", { fail1: { native: "Select Xcode (26.6 17F113 on our Macs, fail loudly; image Xcode on hosted)" }, fail2: { native: "Select Xcode (26.6 17F113 on our Macs, fail loudly; image Xcode on hosted)" } }],
    ["partial flake", { fail1: { native: STEP, transport: "Measure cold start" }, fail2: { native: STEP } }],
  ]) {
    const { w, range } = seeded(o);
    const out = await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: true, readRange: () => range });
    assert.equal(out, null, why);
    const st = parseState(Object.values(w.issues)[0].body);
    assert.notEqual(st.attribution.kind, "culprit", why);
  }
});

// --- the writer ---------------------------------------------------------------------------------------------------------
function writerFixture() {
  const f = repoFixture();
  const m1 = f.merge("docs-x", 11, "docs/x.md");
  const culprit = f.merge("seed-gui-regression", 12, "desktop/native/y.swift");
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "train-remote-"));
  spawnSync("git", ["init", "-q", "--bare", remote]);
  const { w } = seeded();
  w.runs = [trainRun(41, culprit, 2)];
  w.jobs["41#1"] = attemptJobs(culprit, 1, { native: STEP });
  w.jobs["41#2"] = attemptJobs(culprit, 2, { native: STEP }, LEG_JOBS.map((l) => l.key).filter((k) => k !== "native"));
  w.green = f.green;
  w.commitPulls = { [m1]: [merged(11, m1, "docs-x")], [culprit]: [merged(12, culprit, "seed-gui-regression")] };
  w.pulls[12] = { number: 12, merged: true, merge_commit_sha: culprit, base: { ref: "main" }, body: "Reference: none\nScenarios: none" };
  const plan = { pr: 12, sha: culprit, incident: 0, red: culprit, green: f.green, run: 41, attempt: 2, legs: ["native"] };
  const range = (g, r) => rangeOf(g, r, f.dir);
  const remoteHas = (b) => spawnSync("git", ["rev-parse", "--verify", "-q", "refs/heads/" + b], { cwd: remote }).status === 0;
  const done = () => { f.done(); fs.rmSync(remote, { recursive: true, force: true }); };
  return { f, w, plan, range, remote, remoteHas, done };
}
async function withIncident(x) {
  const out = await runRed({ gh: x.w.gh, incidentOn: true, tools: { ...tools([x.plan.red, x.f.green]), isAncestor: (a, b) => spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: x.f.dir }).status === 0 }, revertOn: true, readRange: x.range, now: () => "t1" });
  assert.ok(out, "the reducer plans a revert");
  return out;
}
const write = (x, plan) => openRevert({ gh: x.w.gh, reader: x.w.gh, plan, repo: "modelplan/modelplan", cwd: x.f.dir, pushUrl: x.remote, readRange: x.range });

test("#3953: the revert gets an approval check after recording even if the opening check ran first", async (t) => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/repo-checks.yml", import.meta.url), "utf8");
  const events = workflow.match(/\n  pull_request:\n(?:    #.*\n)*    types: \[([^\]]+)\]/)[1].split(", ");
  for (const early of [true, false]) {
    const x = writerFixture();
    t.after(x.done);
    const plan = await withIncident(x);
    const incident = x.w.issues[plan.incident];
    incident.html_url = "https://github.com/modelplan/modelplan/issues/" + plan.incident;
    const checks = [];
    let pr, merge;
    const check = async (action) => {
      if (!events.includes(action)) return;
      const repository = {
        ["p" + pr.number]: pr,
        ["i" + plan.incident]: { ...incident, state: "OPEN", author: { __typename: "Bot", login: "github-actions" },
          milestone: null, issueDependenciesSummary: { blockedBy: 0 }, blockedBy: { nodes: [] } },
      };
      globalThis.fetch = async () => Response.json({ data: { repository } });
      const cwd = process.cwd();
      try {
        process.chdir(x.f.dir);
        const verdicts = await judgeIssues([{ number: pr.number, head: merge, named: [] }], { env: { GITHUB_TOKEN: "test" } });
        checks.push(verdicts.get(pr.number));
      } finally { process.chdir(cwd); }
    };
    const { post, patch } = x.w.gh;
    x.w.gh.post = async (path, body) => {
      if (path.endsWith("/labels")) throw new Error("labels unavailable");
      const result = await post(path, body);
      if (path === "/pulls") {
        const head = x.f.run("rev-parse", "HEAD");
        merge = x.f.run("commit-tree", head + "^{tree}", "-p", plan.red, "-p", head, "-m", "PR merge");
        pr = { ...body, number: result.number, state: "OPEN", headRefName: body.head, headRefOid: head,
          isCrossRepository: false, author: { __typename: "User", login: "author" } };
        if (early) await check("opened");
      }
      return result;
    };
    x.w.gh.patch = async (path, body) => {
      const result = await patch(path, body);
      if (path === "/pulls/" + pr.number) {
        assert.notEqual(body.title, pr.title, "GitHub needs a real title change");
        Object.assign(pr, body);
        await check("edited");
      }
      return result;
    };
    await write(x, plan);
    if (early) assert.match(checks[0].problems[0], /names no issue/);
    else await check("opened");
    assert.equal(checks.length, 2);
    assert.equal(checks.at(-1).exempt, true, "the last check sees the recorded revert");
  }
});

test("canary: one reviewed revert PR; repeated completions find and record it, never a second", async () => {
  const x = writerFixture();
  try {
    const plan = await withIncident(x);
    assert.deepEqual((await write(x, plan)).opened > 0, true);
    assert.ok(x.remoteHas(REVERT_BRANCH(12, x.plan.sha)));
    assert.equal(x.w.prs.length, 1);
    assert.match(x.w.prs[0].body, /^Reverts #12 /);
    const st = parseState(x.w.issues[plan.incident].body);
    assert.equal(st.revertPr, x.w.prs[0].number);
    const head = spawnSync("git", ["rev-parse", REVERT_BRANCH(12, x.plan.sha)], { cwd: x.remote, encoding: "utf8" }).stdout.trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    assert.equal(st.revertHead, head);
    // A duplicate completion: the incident records the PR, so the reducer plans nothing and the writer would skip.
    assert.equal(await withIncident(x).catch(() => null), null);
    assert.deepEqual(await write(x, plan), { skipped: "incident" });
    // Lost record (the incident patch failed): the writer finds the PR by its branch and records it.
    x.w.issues[plan.incident].body = renderIncident({ ...st, revertPr: null }, "modelplan/modelplan");
    assert.deepEqual(await write(x, plan), { recorded: x.w.prs[0].number });
    assert.equal(parseState(x.w.issues[plan.incident].body).revertHead, null, "a pre-existing branch is not proof of authorship");
    assert.equal(x.w.prs.length, 1);
    assert.equal(posts(x.w, /^\/pulls$/).length, 1);
  } finally { x.done(); }
});

test("macrevb-1544-5: interrupted after the branch push (PR create failed) or before it: the next completion opens exactly one PR", async () => {
  const x = writerFixture();
  try {
    const plan = await withIncident(x);
    x.w.failPullCreate = 1;
    await assert.rejects(write(x, plan), /HTTP 502/);
    assert.ok(x.remoteHas(REVERT_BRANCH(12, x.plan.sha)), "the branch was pushed");
    assert.equal(x.w.prs.length, 0);
    // The leftover branch holds something else by now (an older revert on an older main): it is replaced, not trusted.
    const stray = x.f.run("commit-tree", "-p", x.plan.sha, "-m", "stray", x.plan.sha + "^{tree}");
    x.f.run("push", "-q", "--force", x.remote, stray + ":refs/heads/" + REVERT_BRANCH(12, x.plan.sha));
    const again = await withIncident(x);
    assert.deepEqual(again, plan, "the reducer re-emits the same plan");
    assert.ok((await write(x, again)).opened);
    assert.equal(x.w.prs.length, 1);
    const tip = spawnSync("git", ["log", "-1", "--format=%s", "refs/heads/" + REVERT_BRANCH(12, x.plan.sha)], { cwd: x.remote, encoding: "utf8" }).stdout.trim();
    assert.match(tip, /^Revert "Merge pull request #12/);
    assert.deepEqual(await write(x, again), { skipped: "incident" }, "recorded: a third completion writes nothing");
    assert.equal(x.w.prs.length, 1);
  } finally { x.done(); }
});

test("macrevb-1544-3: a delayed or retried writer writes nothing once green moved, the attempt changed or the attribution changed", async () => {
  for (const [why, mutate] of [
    ["green reached the red (recovered)", (x) => { x.w.green = x.plan.red; }],
    ["green moved", (x) => { x.w.green = sha("9"); }],
    ["a newer attempt of the red train", (x) => { x.w.runs = [trainRun(41, x.plan.red, 3)]; }],
    ["a newer run at the red commit", (x) => { x.w.runs.push(trainRun(99, x.plan.red, 1)); }],
    ["the evidence no longer reproduces", (x) => { x.w.jobs["41#1"] = attemptJobs(x.plan.red, 1, { perf: "Measure cold start" }); }],
    ["the range is no longer proved", (x) => { x.w.commitPulls = {}; }],
  ]) {
    const x = writerFixture();
    try {
      const plan = await withIncident(x);
      mutate(x);
      const r = await write(x, plan);
      assert.equal(r.skipped, "stale", why);
      assert.equal(x.remoteHas(REVERT_BRANCH(12, x.plan.sha)), false, why + ": no branch");
      assert.equal(x.w.prs.length, 0, why + ": no PR");
    } finally { x.done(); }
  }
  // Control: the current plan still writes.
  const x = writerFixture();
  try { assert.ok((await write(x, await withIncident(x))).opened); } finally { x.done(); }
});

test("revert PR: a plan is fully specified; the body carries the gate's metadata lines and the evidence", () => {
  const p = { pr: 12, sha: culpritPr.sha, incident: 5, red: R1, green: G, run: 41, attempt: 2, legs: ["native"] };
  assert.ok(validPlan(p));
  for (const bad of [{ ...p, pr: "12" }, { ...p, sha: "main" }, { ...p, incident: 0 }, { ...p, legs: null }, { ...p, run: undefined }, { ...p, attempt: 1 }, null]) assert.ok(!validPlan(bad));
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
  assert.ok(text.includes("\n  red:\n    needs: [publish, requeue]\n"), "D648: red runs after requeue, so its own rerun sees a requeued run as changed and defers");
  assert.match(text, /\n        id: red\n        env:\n/);
  assert.ok(text.includes("\n  revert:\n    needs: red\n    if: " + ex("!cancelled() && needs.red.result == 'success' && needs.red.outputs.revert != '' && vars.TRAIN_RED_INCIDENT == 'on' && vars.TRAIN_REVERT == 'on'") + "\n"));
  assert.ok(text.includes("permissions:\n      contents: read\n      actions: write\n      issues: write\n"), "red reruns and keeps the incident, nothing else");
  assert.ok(text.includes("permissions:\n      contents: read\n      actions: read\n      issues: read\n      pull-requests: read\n"), "the revert job's own token only reads");
  const bad = [
    text.replace("GH_TOKEN: " + ex("secrets.TRAIN_REVERT_TOKEN"), "GH_TOKEN: " + ex("secrets.PR_REVIEW_COMMENT_TOKEN")),
    text.replace("GITHUB_TOKEN: " + ex("github.token") + "\n          TRAIN_RED_INCIDENT", "GITHUB_TOKEN: " + ex("secrets.TRAIN_REVERT_TOKEN") + "\n          TRAIN_RED_INCIDENT"),
    text.replace("    environment: train-revert\n", ""),
    text.replace("persist-credentials: false", "persist-credentials: true"),
    text.replace("run: node scripts/train/revert.mjs", "run: node scripts/train/revert.mjs && curl x"),
    text.replace("  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request:\n"),
  ];
  for (const b of bad) { assert.notEqual(b, text); assert.ok(trainOkProblems(b).length); }
});

// --- CR-1796709538 -------------------------------------------------------------------------------------------------------
const SECRET = /SECRET|owner-mac-|mac-gui-2|runner_name|runner_group/;
const publicWrites = (w) => w.writes.flatMap(([, , b]) => (b ? [b.title, b.body, ...(b.labels ?? []).map((l) => (typeof l === "string" ? l : l.name))] : [])).filter((s) => typeof s === "string");

test("macrevb-1544-6: incident title, body, embedded state, comments and the revert PR never carry runner names or groups", async () => {
  // Product failures (the seeded regression through the writer) and an infrastructure failure (a cancelled leg) and a
  // setup failure, each on distinct synthetic runners and groups.
  const x = writerFixture();
  try {
    const plan = await withIncident(x);
    assert.ok((await write(x, plan)).opened);
    const mixed = seeded({ fail1: { native: STEP, transport: "Select Xcode (26.6)" }, fail2: { native: STEP, transport: "Select Xcode (26.6)" }, skip2: LEG_JOBS.map((l) => l.key).filter((k) => !["native", "transport", "sequences"].includes(k)) });
    for (const j of [...mixed.w.jobs["41#1"], ...mixed.w.jobs["41#2"]]) if (j.name.startsWith("train-sequences")) Object.assign(j, { conclusion: "cancelled", runner_name: "SECRET-RUNNER-hosted-x", runner_group_name: "SECRET-GROUP-hosted" });
    await runRed({ gh: mixed.w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: true, readRange: () => mixed.range });
    for (const w of [x.w, mixed.w]) {
      const texts = [...publicWrites(w), ...Object.values(w.issues).map((i) => i.body), ...w.prs.map((p) => p.body)];
      assert.ok(texts.length > 3);
      for (const s of texts) assert.doesNotMatch(s, SECRET, s.slice(0, 200));
      for (const i of Object.values(w.issues)) {
        const st = parseState(i.body);
        assert.deepEqual(st, publicState(st), "the embedded state is exactly the allow-list");
        for (const f of [...st.failed, ...(st.previous ?? [])]) {
          assert.deepEqual(Object.keys(f).sort(), f.outcome ? ["cls", "key", "outcome", "step"] : ["cls", "key", "step"]);
        }
      }
    }
    const st = parseState(Object.values(mixed.w.issues)[0].body);
    assert.deepEqual(st.failed.map((f) => [f.key, f.cls]).sort(), [["native", "product"], ["sequences", "infrastructure"], ["transport", "infrastructure"]]);
  } finally { x.done(); }
  // A tampered issue state with a runner name is not echoed back by the writer's record.
  assert.doesNotMatch(renderIncident({ green: G, red: R1, latest: R1, run: 1, attempt: 2, failed: [{ key: "native", cls: "product", step: "s", why: "failure on SECRET-RUNNER [SECRET-GROUP]", runner: "SECRET-RUNNER" }], range: [], attribution: { kind: "none", why: "" } }, "modelplan/modelplan"), SECRET);
  assert.deepEqual(publicLeg({ key: "native", cls: "weird", step: 5, runner_name: "SECRET" }), { key: "native", cls: "unknown", step: null });
});

test("CR-1796709538: TRAIN_RED_INCIDENT off (the default) writes nothing: no rerun, no incident, no plan", async () => {
  const { w, range } = seeded();
  w.runs.push(trainRun(42, R2, 1));
  w.jobs["42#1"] = attemptJobs(R2, 1, { native: STEP });
  assert.equal(await runRed({ gh: w.gh, tools: tools([R2, R1, G]), revertOn: true, readRange: () => range }), null);
  assert.deepEqual(w.writes, []);
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  assert.ok(text.includes("if: " + ex("!cancelled() && needs.publish.result == 'success' && vars.TRAIN_RED_INCIDENT == 'on' && (github.event_name != 'workflow_dispatch' || inputs.candidate_sha == '')") + "\n"));
  assert.ok(text.includes("vars.TRAIN_RED_INCIDENT == 'on' && vars.TRAIN_REVERT == 'on'"));
  assert.ok(text.includes("TRAIN_RED_INCIDENT: " + ex("vars.TRAIN_RED_INCIDENT")));
});

test("CR-1796712137: TRAIN_RED_INCIDENT and TRAIN_REVERT unset: zero writes (no issue, comment, branch or PR) even for a provable culprit", async () => {
  const x = writerFixture();
  try {
    const env = {}; // both switches unset, as main() reads them
    const incidentOn = env.TRAIN_RED_INCIDENT === "on", revertOn = incidentOn && env.TRAIN_REVERT === "on";
    const out = await runRed({ gh: x.w.gh, incidentOn, revertOn, tools: tools([x.plan.red, x.f.green]), readRange: x.range });
    assert.equal(out, null, "no revert plan, so the revert job has nothing to run");
    assert.deepEqual(x.w.writes, [], "no POST or PATCH at all");
    assert.deepEqual(Object.keys(x.w.issues), [], "no issue");
    assert.deepEqual(x.w.prs, [], "no PR");
    assert.equal(x.remoteHas(REVERT_BRANCH(12, x.plan.sha)), false, "no branch");
    // Control: with the switches on, the same history does produce an incident, a branch and a PR.
    const plan = await withIncident(x);
    assert.ok((await write(x, plan)).opened);
    assert.ok(x.remoteHas(REVERT_BRANCH(12, x.plan.sha)));
  } finally { x.done(); }
  // And neither job can start in train-ok.yml while the switches are unset.
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  const ifOf = (job) => text.split("\n  " + job + ":\n")[1].split("\n").find((l) => l.startsWith("    if: "));
  assert.match(ifOf("red"), /vars\.TRAIN_RED_INCIDENT == 'on'/);
  assert.match(ifOf("revert"), /vars\.TRAIN_RED_INCIDENT == 'on' && vars\.TRAIN_REVERT == 'on'/);
});

// --- the three follow-ups that had to land before TRAIN_RED_INCIDENT is turned on (wp3-followups-1544) ---------------------

// macrevb-1544-1: the named checkout and the other runner preparation steps of the pinned trusted-mac.yml are not product
// evidence. The names are the pinned file's own (train.yml pins trusted-mac.yml at one commit).
const PINNED = (/trusted-mac\.yml@([0-9a-f]{40})/.exec(fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8")) ?? [])[1];
const SEED_CHECKOUT = "Check out main's build-seed script";
const PREP = [SEED_CHECKOUT, "Fetch main for the trusted exclusions", "One scratch path for both packages", "Refuse the GUI Mac",
  "Require Xcode 26.6 (17F113) on a hosted merge-queue run", "Warm the builds from this runner's seed"];

test("macrevb-1544-1 (pinned workflow): named checkout and runner preparation are infrastructure; the product steps stay product", () => {
  const verdict = { legs: [{ key: "native", id: 7, conclusion: "failure" }], failed: [{ key: "native", cls: "product", why: "failure on m" }] };
  const job = (name) => [{ id: 7, steps: [{ number: 1, name: "Set up job", conclusion: "success" }, { number: 3, name, conclusion: "failure" }] }];
  for (const s of PREP) assert.equal(evidence(verdict, job(s))[0].cls, "infrastructure", s);
  for (const s of [STEP, "Build the neutral app and all native checks", "Window/input native contracts", "Measure cold start"])
    assert.equal(evidence(verdict, job(s))[0].cls, "product", "positive control: " + s);
  // The names are the pinned file's real step names (a rename there must be noticed here).
  const pinned = PINNED ? spawnSync("git", ["show", PINNED + ":.github/workflows/trusted-mac.yml"], { encoding: "utf8", cwd: path.dirname(fileURLToPath(import.meta.url)) }) : null;
  if (pinned?.status === 0) for (const s of PREP) assert.ok(pinned.stdout.includes("name: " + s), "pinned trusted-mac.yml has the step " + s);
});

test("named GUI artifact uploads do not count as product failures", () => {
  const verdict = { legs: [{ key: "native", id: 7 }], failed: [{ key: "native", cls: "product", why: "failed on owner Mac" }] };
  for (const name of ["Keep the GUI leg test log", "Archive offscreen Dock visual probes"]) {
    const upload = { number: 2, name, conclusion: "failure" };
    const appTests = { number: 1, name: "App integration tests, GUI leg (window-server classes; the rest run in native-headless)", conclusion: "success" };
    assert.equal(evidence(verdict, [{ id: 7, steps: [appTests, upload] }])[0].cls, "infrastructure", name);
    appTests.conclusion = "failure";
    assert.equal(evidence(verdict, [{ id: 7, steps: [appTests, upload] }])[0].cls, "product", name);
  }
});

test("macrevb-1544-1 end to end: the named seed checkout failing on both attempts yields no culprit and no revert plan", async () => {
  const { w, range } = seeded({ fail1: { native: SEED_CHECKOUT }, fail2: { native: SEED_CHECKOUT } });
  const out = await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: true, readRange: () => range });
  assert.equal(out, null);
  const st = parseState(Object.values(w.issues)[0].body);
  assert.equal(st.attribution.kind, "infrastructure");
  assert.deepEqual(st.failed.map((f) => [f.key, f.cls, f.step]), [["native", "infrastructure", SEED_CHECKOUT]]);
});

// macrevb-1544-7: rerun-failed-jobs reruns only the failed leg; the legs and the plan job that passed in attempt 1 have no
// job in attempt 2. A successful retry is a pass (publisher and reporter), a leg that never passed keeps the hold.
const evalAt = (w, run) => evaluateSha({ gh: w.gh, git: { tree: () => "t" }, sha: run.head_sha, run, policy: RED_POLICY, cache: new Map() });
function retryWorld({ fail1, fail2 = {}, skip2 }) {
  const w = world();
  w.runs = [trainRun(41, R1, 2, "completed", "success")];
  w.jobs["41#1"] = attemptJobs(R1, 1, fail1);
  w.jobs["41#2"] = attemptJobs(R1, 2, fail2, skip2 ?? ["plan", ...LEG_JOBS.map((l) => l.key).filter((k) => !fail1[k])]);
  return w;
}

test("macrevb-1544-7: a failed-jobs-only retry that succeeds is a pass for the publisher and opens no incident", async () => {
  const w = retryWorld({ fail1: { native: STEP } });
  assert.deepEqual(w.jobs["41#2"].map((j) => j.name), [LEG_JOBS.find((l) => l.key === "native").name], "attempt 2 holds only the rerun leg");
  const e = await evalAt(w, w.runs[0]);
  assert.equal(e.state, "pass", JSON.stringify(e.train.failed) + JSON.stringify(e.train.reasons));
  assert.deepEqual(e.train.legs.map((l) => [l.key, l.conclusion]), RED_POLICY.legs.map((l) => [l.key, "success"]));
  // The reporter: the same SHA is green by the train's own judgement, so there is nothing to attribute or report.
  const out = await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: true, readRange: () => [] });
  assert.equal(out, null);
  assert.equal(Object.keys(w.issues).length, 0, "no incident");
  assert.equal(posts(w, /rerun-failed-jobs|issues/).length, 0);
});

test("macrevb-1544-7 negative controls: a leg that never passed, or failed again, keeps the hold", async () => {
  // perf failed in attempt 1 and was not rerun: it has no success in any attempt.
  const never = retryWorld({ fail1: { native: STEP, perf: "Measure cold start" }, skip2: ["plan", ...LEG_JOBS.map((l) => l.key).filter((k) => k !== "native" && k !== "perf")] });
  never.jobs["41#2"] = never.jobs["41#2"].filter((j) => !/perf/.test(j.name));
  const a = await evalAt(never, never.runs[0]);
  assert.equal(a.state, "fail");
  assert.deepEqual(a.train.failed.map((f) => [f.key, f.cls]), [["perf", "missing"]]);
  // A leg with no job in any attempt.
  const none = retryWorld({ fail1: { native: STEP } });
  none.jobs["41#1"] = none.jobs["41#1"].filter((j) => !/transport/.test(j.name));
  const b = await evalAt(none, none.runs[0]);
  assert.equal(b.state, "fail");
  assert.deepEqual(b.train.failed.map((f) => f.key), ["transport"]);
  // The retry fails again: still red, product.
  const again = retryWorld({ fail1: { native: STEP }, fail2: { native: STEP } });
  const c = await evalAt(again, again.runs[0]);
  assert.deepEqual([c.state, c.train.failed.map((f) => f.cls)], ["fail", ["product"]]);
  // A success from an earlier attempt at ANOTHER commit is never carried.
  const other = retryWorld({ fail1: { native: STEP } });
  other.jobs["41#1"] = other.jobs["41#1"].map((j) => ({ ...j, head_sha: R2 }));
  assert.equal((await evalAt(other, other.runs[0])).state, "fail");
  // assess() on a red attempt 2 does not report the carried legs as failures either.
  const run2 = trainRun(41, R1, 2);
  const w = retryWorld({ fail1: { native: STEP }, fail2: { native: STEP } });
  const as = await assess({ gh: w.gh, green: G, red: R1, run: run2, readRange: () => [] });
  assert.deepEqual(as.failed.map((f) => f.key), ["native"]);
});

// macrevb-1544-8: the rerun is requested only for the newest run at the SHA.
test("macrevb-1544-8: a newer run at the same SHA that appeared after the first read is not superseded by a rerun of the old one", async () => {
  const w = world();
  w.runs = [trainRun(41, R1, 1)];
  w.jobs["41#1"] = attemptJobs(R1, 1, { native: STEP });
  // The first listing judges run 41; before the rerun request a newer run at R1 has completed green.
  w.onList = (n) => { if (n === 2) w.runs.push(trainRun(44, R1, 1, "completed", "success")); };
  await runRed({ gh: w.gh, incidentOn: true, tools: tools([R2, R1, G]), revertOn: true, readRange: () => [] });
  assert.equal(posts(w, /rerun-failed-jobs/).length, 0, "run 41 is superseded by run 44");
  // Positive control: still the newest at its SHA, the rerun is requested once.
  const w2 = world();
  w2.runs = [trainRun(41, R1, 1)];
  w2.jobs["41#1"] = attemptJobs(R1, 1, { native: STEP });
  await runRed({ gh: w2.gh, incidentOn: true, tools: tools([R2, R1, G]), revertOn: true, readRange: () => [] });
  assert.deepEqual(posts(w2, /rerun-failed-jobs/).map(([, p]) => p), ["/actions/runs/41/rerun-failed-jobs"]);
});


for (const scenario of ["Later", "missing", "refused"]) {
  test("#3330: an unrelated red train leaves beta.7 releasable (" + scenario + ")", async () => {
    const { w, range } = seeded();
    const release = { title: "beta.7", number: 8, closed_issues: 1, open_issues: 0 };
    const later = { title: "Later", number: 42 };
    const milestones = scenario === "missing" ? [release] : [release, later];
    const { all, post } = w.gh;
    const attempts = [];
    const pages = w.gh.pages;
    w.gh.pages = async (path) => {
      if (path.startsWith("/check-runs/")) return pages(path);
      assert.equal(path, "/milestones?state=open");
      return { items: milestones, complete: true };
    };
    w.gh.all = async (path, ...args) => {
      if (path === "/milestones?state=all") return milestones;
      if (path === "/issues?state=open&milestone=8") {
        return Object.values(w.issues).filter((issue) => issue.milestone === release.number);
      }
      return all(path, ...args);
    };
    w.gh.post = async (path, body) => {
      if (path !== "/issues") return post(path, body);
      attempts.push(body.milestone);
      if (scenario === "refused" && body.milestone === later.number) {
        throw new Error("POST /issues: HTTP 422 Validation Failed");
      }
      const { number } = await post(path, body);
      w.issues[number].milestone = body.milestone;
      if (body.milestone === release.number) release.open_issues++;
      return { number };
    };
    const gate = () => milestoneProblems({ gh: w.gh, version: "1.2.3-beta.7" });
    assert.deepEqual(await gate(), []);
    await runRed({ gh: w.gh, incidentOn: true, revertOn: false, tools: tools([R1, G]), readRange: () => range });
    assert.equal(posts(w, /^\/issues$/).length, 1);
    assert.deepEqual(await gate(), []);
    assert.deepEqual(attempts, { Later: [42], missing: [undefined], refused: [42, undefined] }[scenario]);
    const issue = posts(w, /^\/issues$/)[0][2];
    assert.deepEqual(issue.labels, [LABEL, "priority:P0"]);
    if (scenario !== "Later") assert.ok(!Object.hasOwn(issue, "milestone"));
  });
}

test("#3765: every hosted leg has a public name and an unresolved failure stays unresolved", () => {
  for (const leg of hostedLegs()) {
    const job = leg.caller + " / " + leg.name.source.slice(1, -1).replace(/\\(.)/g, "$1");
    assert.equal(publicLeg({ key: job }).key, leg.caller.slice("hosted-".length));
  }
  const failed = [{ key: "native", cls: "unknown" }, { key: "transport", cls: "not-acquired" }];
  const report = renderIncident({ green: G, red: R1, latest: R1, attempt: 2, failed: evidence({ failed }, []) }, "modelplan/modelplan");
  assert.match(report, /native .*cause not separated/);
  assert.match(report, /transport .*not acquired/);
  assert.doesNotMatch(report, /runner problem|failed the same way twice/);
});

for (const scenario of ["private descriptions", "annotations unavailable", "untimestamped failure"]) {
  test("#3765: standalone owner logs with " + scenario, async (t) => {
    const { w, range } = seeded();
    const logs = new Map();
    for (const jobs of Object.values(w.jobs)) {
      const job = jobs.find((j) => j.conclusion === "failure");
      const step = job.steps.find((s) => s.conclusion === "failure");
      step.started_at = "2026-12-27T01:00:00Z";
      step.completed_at = "2026-12-27T01:01:00Z";
      const stamp = "2026-12-27T01:00:30Z ";
      const xctest = "Test Case '-[ExampleTests test_visible]' failed";
      const lines = [
        stamp + "not ok 1 - opens /Users/example-private on " + job.runner_name,
        stamp + "✖ reads /tmp/hidden-workspace in " + job.runner_group_name + " (2ms)",
        stamp + "not ok 2 - " + job.runner_name,
        stamp + "✖ prefix/hidden-workspace (3ms)",
        stamp + "--- FAIL: TestCapture (0.2s)",
        stamp + "    --- FAIL: TestCapture//Users/example-private/" + job.runner_name + " (0.1s)",
        stamp + "    --- FAIL: TestCapture/" + job.runner_group_name + " (0.1s)",
        scenario === "untimestamped failure" ? xctest : stamp + xctest,
      ];
      logs.set(job.id, lines.join("\n"));
    }
    if (scenario === "annotations unavailable") {
      const pages = w.gh.pages;
      w.gh.pages = async (path) => {
        if (path.startsWith("/check-runs/")) throw new Error("HTTP 503");
        return pages(path);
      };
    }
    t.mock.method(globalThis, "fetch", async (url) => {
      const id = Number(url.split("/").at(-2));
      return new Response(logs.get(id));
    });
    const plan = await runRed({ gh: w.gh, incidentOn: true, revertOn: true, tools: tools([R1, G]), readRange: () => range });
    assert.equal(plan.pr, 12);
    const body = Object.values(w.issues)[0].body;
    const state = parseState(body);
    for (const text of [...publicWrites(w), JSON.stringify(state)]) {
      assert.doesNotMatch(text, /SECRET|example-private|hidden-workspace/);
    }
    if (scenario === "untimestamped failure") {
      assert.doesNotMatch(body, /test_visible/);
    } else {
      assert.match(body, /ExampleTests.test_visible, TestCapture \(failed the same way twice\)/);
      for (const leg of [...state.failed, ...state.previous]) assert.deepEqual(leg.tests, ["ExampleTests.test_visible", "TestCapture"]);
    }
  });
}

test("#3765: matching owner annotations identify tests without changing product attribution", async () => {
  const { w, range } = seeded();
  w.gh.pages = async () => ({ complete: true, items: [
    { title: "main train test failure", message: STEP + " | Suite.test_a" },
    { title: "main train test failure", message: "other | Suite.test_b" },
  ] });
  const plan = await runRed({ gh: w.gh, incidentOn: true, revertOn: true, tools: tools([R1, G]), readRange: () => range });
  assert.equal(plan.pr, 12);
  const report = Object.values(w.issues)[0].body;
  assert.match(report, /Suite.test_a \(failed the same way twice\)/);
  assert.doesNotMatch(report, /Suite.test_b/);
});

test("#3765: both hosted failures name the same test without authorizing a revert", async (t) => {
  const { run, sha, name, step, attempts } = JSON.parse(fs.readFileSync(
    new URL("./fixtures/train-red-52030012627.json", import.meta.url)));
  const w = world({ runs: [trainRun(run, sha, 2)] });
  w.commitPulls[sha] = [merged(12, sha, "single-candidate")];
  for (const [index, { id, started_at, completed_at }] of attempts.entries()) {
    const n = index + 1;
    const jobs = n === 1 ? attemptJobs(sha, n) : [];
    jobs.push({ id, name, run_attempt: n, head_sha: sha, status: "completed", conclusion: "failure",
      runner_name: "synthetic-hosted", steps: [{ name: step, conclusion: "failure", started_at, completed_at }] });
    w.jobs[run + "#" + n] = jobs;
  }
  const replay = async () => {
    assert.equal(await runRed({ gh: w.gh, incidentOn: true, revertOn: true, tools: tools([sha, G]),
      readRange: () => [{ sha, files: culpritPr.files }] }), null);
    const body = Object.values(w.issues)[0].body;
    const state = parseState(body);
    assert.equal(state.attribution.kind, "infrastructure");
    assert.equal(state.attribution.culprit, null);
    assert.ok([state.failed[0], state.previous[0]].every((f) => f.cls === "infrastructure"));
    return body.split("<!-- train-red-state")[0];
  };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const attempt = attempts.find(({ id }) => url.endsWith("/actions/jobs/" + id + "/logs"));
    requests.push(attempt.id);
    return new Response("2026-12-27T00:00:00Z --- FAIL: TestEarlier (1s)\n" + attempt.completed_at + " " + attempt.log + "\nSECRET-RUNNER");
  });
  const report = await replay();
  assert.deepEqual(requests, [attempts[1].id, attempts[0].id]);
  assert.ok(report.includes("u11-native | test | " + step + " | test failure: CommunityCockpitEntryTests.testD709OwnerPackageOpensTEWithoutASkinPreference (failed the same way twice)"));
  assert.doesNotMatch(report, /unknown|runner|infrastructure|SECRET|TestEarlier/);
  attempts[0].log = "--- FAIL: TestDifferent (0.1s)";
  assert.doesNotMatch(await replay(), /failed the same way twice/);
  attempts[1].log = "Process completed with exit code 1.";
  const unclear = await replay();
  assert.match(unclear, /u11-native .*cause not separated/);
  assert.doesNotMatch(unclear, /runner|failed the same way twice/);
});

test("#3957: different Go subtests do not prove repetition", async (t) => {
  const { w, range } = seeded();
  const logs = new Map();
  for (const jobs of Object.values(w.jobs)) {
    const job = jobs.find((j) => j.conclusion === "failure");
    const step = job.steps.find((s) => s.conclusion === "failure");
    step.started_at = "2026-12-27T01:00:00Z";
    step.completed_at = "2026-12-27T01:01:00Z";
    const subtest = job.run_attempt === 1 ? "hit" : "miss";
    logs.set(job.id, [
      "2026-12-27T01:00:30Z --- FAIL: TestPolicy (0.2s)",
      "2026-12-27T01:00:30Z     --- FAIL: TestPolicy/" + subtest + " (0.1s)",
    ].join("\n"));
  }
  t.mock.method(globalThis, "fetch", async (url) => new Response(logs.get(Number(url.split("/").at(-2)))));
  const replay = async () => {
    await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), readRange: () => range });
    return Object.values(w.issues)[0].body;
  };
  const report = await replay();
  assert.match(report, /test failure: TestPolicy/);
  assert.doesNotMatch(report, /failed the same way twice|TestPolicy\/(?:hit|miss)/);
  for (const [id, log] of logs) logs.set(id, log.replace("/hit", "/miss"));
  assert.match(await replay(), /TestPolicy \(failed the same way twice\)/);
});

for (const fixture of ["51804167431", "synthetic-names", "HTTP 503", "incomplete"]) {
  test((fixture === "HTTP 503" || fixture === "incomplete" ? "#3957" : "#3330") + ": shared Mac incident " + fixture, async () => {
    const unreadable = fixture === "HTTP 503" || fixture === "incomplete";
    const { run, job, annotations, synthetic } = JSON.parse(fs.readFileSync(
      new URL("./fixtures/train-red-" + (unreadable ? "synthetic-names" : fixture) + ".json", import.meta.url)));
    const sha = run.head_sha;
    const w = world({ runs: [{ ...trainRun(run.id, sha, run.run_attempt), ...run }] });
    // Supply the passing checks and an identical first failure to give attribution
    // its strongest case. Only the second attempt's failed job is recorded.
    const shared = (name, attempt) => ({
      ...job, name, id: ++jobId, run_attempt: attempt, head_sha: sha, status: "completed",
      runner_name: job.runner_assigned ? "synthetic-hosted" : null, runner_group_name: "GitHub Actions",
      conclusion: "success", steps: sharedMacMembers(name).map(([, { step }]) =>
        ({ name: step, status: "completed", conclusion: "success" })),
    });
    const failed = (attempt) => {
      const result = shared(job.name, attempt);
      result.conclusion = job.conclusion;
      if (attempt === run.run_attempt) result.id = job.id;
      result.steps[0] = job.steps[0];
      return result;
    };
    w.jobs[run.id + "#1"] = [
      ...attemptJobs(sha, 1).filter((j) => !/train-(transport|sequences)/.test(j.name)),
      failed(1), shared("hosted-mac-evidence-v2", 1),
    ];
    w.jobs[run.id + "#2"] = [failed(2)];
    w.commitPulls[sha] = [merged(12, sha, "seed-gui-regression")];
    const pages = w.gh.pages;
    const firstJob = w.jobs[run.id + "#1"].find((j) => j.name === job.name);
    w.gh.pages = async (path) => {
      if (path === "/check-runs/" + job.id + "/annotations") return { items: annotations, complete: true };
      if (unreadable && path === "/check-runs/" + firstJob.id + "/annotations") {
        if (fixture === "HTTP 503") throw new Error("HTTP 503");
        return { items: annotations, complete: false };
      }
      return pages(path);
    };
    const plan = await runRed({ gh: w.gh, incidentOn: true, revertOn: true, tools: tools([sha, G]),
      readRange: () => [{ sha, files: culpritPr.files }] });
    assert.equal(plan, null);
    const created = posts(w, /^\/issues$/);
    assert.equal(created.length, 1);
    const issue = created[0][2];
    assert.deepEqual(issue.labels, [LABEL, "priority:P0"]);
    assert.equal(issue.milestone, 1);
    const state = parseState(issue.body);
    assert.equal(state.attribution.kind, "infrastructure");
    assert.equal(state.attribution.culprit, null);
    assert.equal(state.previous[0].cls, "infrastructure");
    assert.equal(state.previous[0].step, job.steps[0].name);
    assert.equal(state.failed[0].step, job.steps[0].name);
    assert.equal(state.failed[0].cls, "infrastructure");
    const report = issue.body.split("<!-- train-red-state")[0];
    assert.doesNotMatch(report, /runner, admission or setup problem|no product failure|Cannot open/);
    if (synthetic) {
      assert.match(report, /cockpit-spi-tests \| test failure: ExampleTests\.test_load, ExampleTests\.test_mount/);
      if (unreadable) {
        assert.match(report, /repetition unknown/);
        assert.doesNotMatch(report, /failed the same way twice/);
      }
    } else {
      assert.equal(annotations.length, 30);
      assert.equal(annotations.filter((a) => a.annotation_level === "failure" &&
        a.title === "" && a.message === "Cannot open: File exists").length, 25);
      assert.equal(annotations.filter((a) => a.annotation_level === "warning").length, 5);
      assert.ok(annotations.every((a) => a.title !== "main train test failure"));
      assert.match(report, /cockpit-spi-tests \| one job for several checks, cause not separated/);
      assert.doesNotMatch(report, /test failure/);
    }
  });
}

// Recorded first attempts from the public Jobs API. Runner admission and the
// merge range are synthetic; a second identical failure is a counterfactual
// replay, since the incident switch has never been enabled. No logs are used.
for (const [fixture, kind, keys] of [
  // The recorded step installs dependencies too, so a repeated connection reset would look the same (#2282).
  ["perf-build", "report", ["perf"]],
  ["perf-measure", "report", ["perf"]],
  ["shared-engine-drive", "infrastructure", ["u14-engine-drive:engine-drive"]],
  ["shared-interrupted", "infrastructure", [...sharedMacMembers("hosted-mac-checks"), ...sharedMacMembers("hosted-mac-evidence")].map(([key]) => key)],
]) {
  test(`first unattended red replay: ${fixture}`, async (t) => {
    const measure = fixture === "perf-measure"; // the recorded job, had the measurement failed instead of the build
    const { run, failedJobs } = JSON.parse(fs.readFileSync(new URL(`./fixtures/train-red-${measure ? "perf-build" : fixture}.json`, import.meta.url)));
    if (measure) failedJobs[0].steps[0] = "Measure the cockpit (cold start, attached and detached open/close, idle CPU)";
    const { w, range } = seeded();
    const failures = new Map(failedJobs.map((j) => [j.name, j]));
    const jobs = (attempt, retry = false) => {
      const result = attemptJobs(R1, attempt).filter((j) => !/train-(transport|sequences)/.test(j.name));
      for (const name of ["hosted-mac-checks", "hosted-mac-evidence"]) {
        const f = failures.get(name);
        result.push({ id: ++jobId, name, run_attempt: attempt, head_sha: R1, status: "completed",
          conclusion: f?.conclusion ?? "success", labels: ["macos-15"], runner_name: f?.unstarted ? null : "synthetic-hosted",
          runner_group_name: f?.unstarted ? null : "GitHub Actions", steps: f?.unstarted ? [] : sharedMacMembers(name).map(([, leg]) => leg).map(({ step }) => ({ name: step, status: f?.unfinished ? "queued" : "completed",
              conclusion: f?.unfinished ? null : f?.steps.includes(step) ? "failure" : "success" })) });
      }
      for (const j of result) {
        const f = failures.get(j.name);
        if (f && !j.name.startsWith("hosted-")) {
          j.conclusion = f.conclusion;
          j.steps = f.steps.map((name, number) => ({ name, number, conclusion: "failure" }));
        }
      }
      return retry ? result.filter((j) => failures.has(j.name)) : result;
    };
    w.jobs = { [`${run}#1`]: jobs(1), [`${run}#2`]: jobs(2, true) };
    const sharedRetry = w.jobs[`${run}#2`].find((job) => job.name === "hosted-mac-checks");
    const engineDriveNote = { title: "main train test failure", message: "engine-drive | DriverTests.test_run" };
    if (fixture === "shared-engine-drive") {
      const annotations = `/check-runs/${sharedRetry.id}/annotations`;
      const endpoint = `https://api.github.com/repos/modelplan/modelplan${annotations}`;
      const first = Array.from({ length: 100 }, (_, i) => ({ title: "main train test failure", message: `transport | ClientTests.test_${i}` }));
      const second = `${endpoint}?per_page=100&page=2`;
      const original = w.jobs[`${run}#1`].find((job) => job.name === sharedRetry.name);
      t.mock.method(globalThis, "fetch", async (url) => {
        if (url.endsWith(`/check-runs/${original.id}/annotations?per_page=100`)) return Response.json([engineDriveNote]);
        if (url === endpoint || url === `${endpoint}?per_page=100`) {
          return Response.json(first, { headers: { link: `<${second}>; rel="next"` } });
        }
        assert.equal(url, second);
        return Response.json([engineDriveNote]);
      });
      const api = client({ repo: "modelplan/modelplan" });
      const get = w.gh.get;
      w.gh.get = (path) => path === annotations ? api.get(path) : get(path);
      w.gh.pages = api.pages;
    }
    const messages = [];
    const pass = (revertOn) => runRed({ gh: w.gh, incidentOn: true, revertOn, dryRun: true, tools: tools([R1, G]),
      readRange: () => range, say: (message) => messages.push(message) });
    if (kind === "report") { // #3250: the recorded failure of the measurement is no red train, on either attempt
      for (const attempt of [1, 2]) {
        w.runs = [trainRun(run, R1, attempt)];
        assert.equal(await pass(true), null);
      }
      assert.deepEqual(messages.filter((m) => m.wouldRerun || m.wouldWriteIncident), []);
      assert.deepEqual(messages.map((m) => m.reds).filter(Boolean), [[], []]);
      assert.deepEqual(w.writes, []);
      return;
    }
    w.runs = [trainRun(run, R1, 1)];
    assert.equal(await pass(true), null);
    const reruns = messages.filter((m) => m.wouldRerun);
    assert.equal(reruns.length, 1);
    assert.equal(reruns[0].wouldRerun, run);
    assert.deepEqual(reruns[0].jobs.sort(), [...failures.keys()].sort());
    assert.deepEqual(reruns[0].kept.sort(), w.jobs[`${run}#1`].filter((j) => j.conclusion === "success").map((j) => j.name).sort());
    assert.equal(messages.filter((m) => m.wouldWriteIncident).length, 0);
    for (const revertOn of [false, true]) {
      messages.length = 0;
      w.runs = [trainRun(run, R1, 2)];
      assert.equal(await pass(revertOn), null, "dry-run never hands a plan to the writer");
      assert.equal(messages.filter((m) => m.wouldRerun).length, 0);
      const incidents = messages.filter((m) => m.wouldWriteIncident);
      assert.equal(incidents.length, 1);
      const { state, revert } = incidents[0];
      assert.equal(incidents[0].wouldWriteIncident, "create");
      assert.deepEqual(state.failed.map((f) => f.key).sort(), [...keys].sort());
      if (fixture === "shared-engine-drive") {
        assert.deepEqual(state.failed[0], { key: keys[0], cls: "infrastructure", step: "engine-drive", outcome: "test failure", tests: ["DriverTests.test_run"] });
        assert.match(renderIncident(state, "modelplan/modelplan"), /engine-drive \| test failure: DriverTests\.test_run/);
        assert.match(renderIncident(state, "modelplan/modelplan"), /failed the same way twice/);
      }
      assert.equal(state.attribution.kind, kind);
      assert.deepEqual(state.attribution.culprit, kind === "culprit" ? { sha: R1, pr: 12 } : null);
      assert.equal(Boolean(revert), revertOn && kind === "culprit");
      assert.deepEqual(w.writes, []);
    }
    // Even the product replay must lose its revert plan when any merge-range
    // prerequisite fails. A shared failure remains ineligible in every case.
    for (const invalidRange of [[], [{ sha: R1, files: null }], [{ sha: R1, files: ["README.md"] }],
      [{ sha: R1, files: culpritPr.files }, { sha: otherPr.sha, files: otherPr.files }]]) {
      messages.length = 0;
      await runRed({ gh: w.gh, incidentOn: true, revertOn: true, dryRun: true, tools: tools([R1, G]),
        readRange: () => invalidRange, say: (m) => messages.push(m) });
      assert.equal(messages.find((m) => m.wouldWriteIncident).revert, null);
      assert.deepEqual(w.writes, []);
    }
    if (fixture === "shared-engine-drive") {
      w.gh.pages = async () => ({ items: [engineDriveNote], complete: false });
      messages.length = 0;
      await assert.rejects(pass(true), /incomplete train annotation listing/);
      assert.equal(messages.some((m) => m.wouldWriteIncident), false);
      assert.deepEqual(w.writes, []);
    }
  });
}

test("#2282: a step that also installs the cockpit dependencies never blames a merge; the next product step does", async () => {
  // Every step of the workflows behind the train's own legs that runs npm ci must be listed. The names come from the files,
  // so a renamed or new one cannot silently become product evidence.
  const installs = new Set();
  for (const file of ["trusted-mac.yml", "train.yml", "desktop.yml"]) {
    const text = fs.readFileSync(new URL("../../.github/workflows/" + file, import.meta.url), "utf8");
    for (const step of text.split(/\n\s+- (?=name: |uses: |run: |id: |if: )/)) {
      if (/^\s*(?:if )?npm ci\b/m.test(step)) installs.add(/^\s*name: (.+)$/m.exec(step)?.[1] ?? "unnamed step");
    }
  }
  assert.deepEqual([...installs].sort(), [...DEPENDENCY_INSTALL_STEPS].sort());

  const step = "Build the official cockpit and its pins";
  const replay = async (name) => {
    const { w, range } = seeded({ fail1: { native: name }, fail2: { native: name } });
    const out = await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), revertOn: true, readRange: () => range });
    return { out, state: parseState(Object.values(w.issues)[0].body) };
  };
  const install = await replay(step);
  assert.equal(install.out, null, "no revert plan");
  assert.equal(install.state.attribution.kind, "infrastructure");
  assert.equal(install.state.attribution.culprit, null);
  assert.deepEqual(install.state.failed.map((f) => [f.key, f.cls, f.step]), [["native", "infrastructure", step]], "the incident still names the step");
  const product = await replay("Measure the cockpit (cold start, attached and detached open/close, idle CPU)");
  assert.equal(product.out?.pr, 12, "positive control: a reproduced product step is still attributed");
});

test("#2509: a failed targeted retry leaves the cancelled train alone: no full rerun, no failed-jobs rerun", async () => {
  const run = trainRun(41, R1, 1, "completed", "cancelled");
  const jobs = attemptJobs(R1, 1).map((j) => ({ ...j, run_id: 41 }));
  const miss = jobs.find((j) => j.name === POLICY.legs.find((leg) => leg.key === "transport").job);
  Object.assign(miss, { conclusion: "cancelled", runner_name: null, runner_group_name: null, labels: ["macos-15"], steps: [] });
  const w = world({ main: R1, runs: [run], jobs: { "41#1": jobs } });
  const { get, post } = w.gh;
  w.gh.get = async (p) => {
    if (p === `/check-runs/${miss.id}/annotations`) return [{ message: NOT_ACQUIRED }];
    if (p === "/actions/runs/41/attempts/1/jobs?per_page=1") return { total_count: jobs.length, jobs: jobs.slice(0, 1) };
    return get(p);
  };
  w.gh.runJobs = async () => jobs;
  const requested = [];
  w.gh.post = async (p) => { requested.push(p); throw new Error("POST " + p + ": HTTP 502"); };
  const env = { GITHUB_REPOSITORY: "modelplan/modelplan", GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_WORKFLOW_REF: "modelplan/modelplan/.github/workflows/train-ok.yml@refs/heads/main" };
  await assert.rejects(runTrainRequeue({ gh: w.gh, env }), /HTTP 502/);
  assert.deepEqual(requested, ["/actions/runs/41/rerun-failed-jobs"], "the targeted retry was tried once");
  // The publisher still succeeds after that failure, so the red pass runs without any marker from the retry job.
  w.gh.post = post;
  assert.equal(await runRed({ gh: w.gh, tools: tools([R1, G]), incidentOn: true, revertOn: true, readRange: () => [] }), null);
  assert.deepEqual(w.writes, []);
});

test("first unattended red: off and unset gate every dry-run and write path", async () => {
  for (const value of ["off", undefined]) {
    for (const dryRun of [false, true]) {
      const { w, range } = seeded();
      const messages = [];
      assert.equal(await runRed({ gh: w.gh, incidentOn: value === "on", revertOn: true, dryRun,
        tools: tools([R1, G]), readRange: () => range, say: (m) => messages.push(m) }), null);
      assert.equal(w.listCount, 0);
      assert.deepEqual(w.writes, []);
      assert.equal(messages.length, 1);
      assert.ok(messages[0].off);
    }
  }
});

test("first unattended red: named runner isolation cannot authorize a revert", async () => {
  const setup = "Isolate home, caches and temporary files in this job's runner temp";
  const { w, range } = seeded({ fail1: { native: setup }, fail2: { native: setup } });
  const messages = [];
  await runRed({ gh: w.gh, incidentOn: true, revertOn: true, dryRun: true, tools: tools([R1, G]), readRange: () => range, say: (m) => messages.push(m) });
  const incident = messages.find((m) => m.wouldWriteIncident);
  assert.equal(incident.state.failed[0].cls, "infrastructure");
  assert.equal(incident.revert, null);
  assert.deepEqual(w.writes, []);
  assert.equal(await runRed({ gh: w.gh, incidentOn: true, revertOn: true, tools: tools([R1, G]), readRange: () => range }), null);
});

test("first unattended red: revert has its own switch, environment and author token", () => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  const [red, revert] = workflow.split("\n  red:\n")[1].split("\n  revert:\n");
  assert.match(revert, /vars\.TRAIN_REVERT == 'on'/);
  assert.match(revert, /environment: train-revert/);
  assert.match(revert, /GH_TOKEN: \$\{\{ secrets\.TRAIN_REVERT_TOKEN \}\}/);
  assert.doesNotMatch(red, /TRAIN_REVERT_TOKEN|environment: train-revert|train\/revert\.mjs/);
  for (const mutant of [workflow.replace(" && vars.TRAIN_REVERT == 'on' }}", " }}"),
    workflow.replace("    environment: train-revert\n", ""), workflow.replace("secrets.TRAIN_REVERT_TOKEN }}", "github.token }}")]) {
    assert.ok(trainOkProblems(mutant).length);
  }
});

test("#2613 item 1: old reduced coverage does not hide a later full train failure", async () => {
  const w = world({ runs: [trainRun(41, R1, 1, "completed", "success"), trainRun(42, R2, 1)] });
  w.jobs["41#1"] = [{ ...attemptJobs(R1, 1)[0], steps: [{ name: "Scope selection: inert", conclusion: "success" }] }];
  w.jobs["42#1"] = attemptJobs(R2, 1, { native: STEP });
  await runRed({ gh: w.gh, incidentOn: true, tools: tools([R2, R1, G]), revertOn: false, readRange: () => [] });
  assert.deepEqual(posts(w, /rerun-failed-jobs/).map(([, p]) => p), ["/actions/runs/42/rerun-failed-jobs"]);
  assert.deepEqual(posts(w, /^\/issues$/), []);
});

// --- #4281 -----------------------------------------------------------------------------------------------------------
// One recovered incident (#5, red at R1, green moved to G with no red after it) and the open pull requests beside it.
async function recovered(openPulls, over = {}) {
  const w = world({ openPulls, ...over });
  w.issues[5] = { number: 5, state: "open", body: "<!-- train-red-state " + JSON.stringify({ fingerprint: R2 + ".." + R1, red: R1 }) + " -->", labels: [{ name: LABEL }] };
  const said = [];
  const pass = (options) => runRed({ gh: w.gh, incidentOn: true, tools: tools([G]), say: (m) => said.push(m), ...options });
  return { w, said, pass };
}

test("#4281: the incident closes without an open repair; a mention or another issue is no repair", async () => {
  for (const openPulls of [[], [{ number: 7, body: "Refs #5" }, { number: 8, body: "Closes #55" }, { number: 9, body: null }]]) {
    const { w, pass } = await recovered(openPulls);
    await pass();
    assert.deepEqual(w.writes.map(([m, p]) => m + " " + p), ["POST /issues/5/comments", "PATCH /issues/5"]);
    assert.equal(w.issues[5].state, "closed");
  }
});

// The queue refuses a pull request whose own issue is closed, whether it says "Closes" or, as the repair of #4275 did,
// "Part of" (approved-target.mjs).
test("#4281: an open repair keeps the incident open and adds nothing to it, until it is no longer open", async () => {
  for (const body of ["Closes #5", "Fixes: modelplan/modelplan#5", "The leg asked once.\n\nPart of #5, left: green train"]) {
    const { w, said, pass } = await recovered([{ number: 4276, body }]);
    await pass();
    await pass();
    assert.deepEqual(w.writes, [], body);
    assert.equal(w.issues[5].state, "open");
    assert.deepEqual(said.filter((m) => m.kept), [{ kept: 5, repairs: [4276] }, { kept: 5, repairs: [4276] }]);
    w.openPulls = [];
    await pass();
    assert.equal(w.issues[5].state, "closed", "a repair closed unmerged, or merged without closing, holds nothing");
  }
});

test("#4281: an incomplete list of open pull requests closes nothing", async () => {
  const { w, pass } = await recovered([], { openPullsCut: true });
  await assert.rejects(pass(), /not read completely/);
  assert.deepEqual(w.writes, []);
});

// The waits between tries, taken at once.
function waits(t) {
  const asked = [];
  t.mock.method(globalThis, "setTimeout", (done, ms) => { asked.push(ms); queueMicrotask(done); return 0; });
  return asked;
}
const dropped = () => { throw new TypeError("fetch failed"); };
const cut = () => ({ ok: true, status: 200, headers: new Headers(), text: async () => { throw new TypeError("terminated"); } });

test("#4281: red.mjs reads a job log again after a dropped connection, three tries in all", async (t) => {
  const asked = waits(t);
  const replay = async (drops, drop) => {
    const { w, range } = seeded();
    for (const jobs of Object.values(w.jobs)) {
      const step = jobs.find((j) => j.conclusion === "failure").steps.find((s) => s.conclusion === "failure");
      Object.assign(step, { started_at: "2026-12-30T01:00:00Z", completed_at: "2026-12-30T01:01:00Z" });
    }
    const tries = new Map();
    t.mock.method(globalThis, "fetch", async (url) => {
      tries.set(url, (tries.get(url) ?? 0) + 1);
      return tries.get(url) <= drops ? drop() : new Response("2026-12-30T01:00:30Z --- FAIL: TestPolicy (0.2s)");
    });
    await runRed({ gh: w.gh, incidentOn: true, tools: tools([R1, G]), readRange: () => range });
    return { tries: [...tries.values()], tests: parseState(Object.values(w.issues)[0].body).failed[0].tests };
  };
  for (const drop of [dropped, cut]) {
    asked.length = 0;
    assert.deepEqual(await replay(1, drop), { tries: [2, 2], tests: ["TestPolicy"] });
    assert.deepEqual(asked, [2000, 2000]);
  }
  asked.length = 0;
  // After the last try the current attempt names no test, so the earlier attempt's log is not asked for.
  assert.deepEqual(await replay(3, dropped), { tries: [3], tests: undefined });
  assert.deepEqual(asked, [2000, 6000]);
});

test("#4281: candidate-routes.mjs reads the journey log again after a dropped connection; an HTTP answer is final", async (t) => {
  const asked = waits(t);
  const read = (...answers) => {
    const fetched = t.mock.method(globalThis, "fetch", async () => (answers.shift() ?? dropped)());
    return { log: readJourneyLog(7), tries: () => fetched.mock.callCount() };
  };
  for (const drop of [dropped, cut]) {
    const one = read(drop, () => new Response("journeys"));
    assert.equal(await one.log, "journeys");
    assert.equal(one.tries(), 2);
  }
  asked.length = 0;
  const all = read();
  await assert.rejects(all.log, /fetch failed/);
  assert.equal(all.tries(), 3);
  assert.deepEqual(asked, [2000, 6000]);
  const refused = read(() => new Response("", { status: 502 }));
  await assert.rejects(refused.log, /HTTP 502/);
  assert.equal(refused.tries(), 1);
});

// A real socket, so that the errors are the ones this Node's fetch raises: closed before an answer, or in the body.
test("#4281: the GitHub client asks a read again after a dropped connection, never a write or a refusal", async (t) => {
  globalThis.fetch = realFetch;
  let script = [], seen = 0;
  const server = http.createServer((request, response) => {
    seen++;
    const next = script.shift() ?? "drop";
    if (next === "drop") request.socket.destroy();
    else if (next === "cut") {
      response.writeHead(200, { "content-length": "100" });
      response.write('{"cut":', () => response.socket.destroy());
    } else {
      response.writeHead(next, { "content-type": "application/json" });
      response.end(JSON.stringify(next === 200 ? { data: { ok: true } } : { message: "no" }));
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  const gh = client({ token: "synthetic", repo: "o/r", api: "http://127.0.0.1:" + server.address().port });
  // The pauses are over at once; every other timer, the sockets' included, stays real.
  const real = globalThis.setTimeout, asked = [];
  t.mock.method(globalThis, "setTimeout", (done, ms, ...rest) => (ms === 2000 || ms === 6000 ? (asked.push(ms), real(done, 0)) : real(done, ms, ...rest)));
  const ask = async (answers, call) => {
    script = [...answers];
    seen = 0;
    try { return { got: await call(), seen }; }
    catch (error) { return { failed: error.message, seen }; }
  };
  for (const drop of ["drop", "cut"]) {
    assert.deepEqual(await ask([drop, 200], () => gh.get("/pulls/1")), { got: { data: { ok: true } }, seen: 2 });
    assert.deepEqual(await ask([drop, 200], () => gh.graphql("query { ok }")), { got: { ok: true }, seen: 2 });
  }
  asked.length = 0;
  const last = await ask(["drop", "drop", "drop", 200], () => gh.get("/pulls/1"));
  assert.deepEqual(last, { failed: "fetch failed", seen: 3 });
  assert.deepEqual(asked, [2000, 6000]);
  for (const write of [() => gh.post("/issues", {}), () => gh.patch("/issues/1", {}), () => gh.graphql("mutation { ok }"), () => gh.revalidate("/pulls/1")]) {
    assert.deepEqual(await ask(["drop", 200], write), { failed: "fetch failed", seen: 1 });
  }
  const refused = await ask([404, 200], () => gh.get("/pulls/1"));
  assert.match(refused.failed, /HTTP 404/);
  assert.equal(refused.seen, 1);
});
