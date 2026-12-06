// SPDX-License-Identifier: MIT
// D587 WP2: the main train's evidence rules (scripts/train/train.mjs) and the workflows that run them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { POLICY, runnerOk, trainVerdict, hostedWorkflowVerdict, pushFilter, pathMatches, triggers, nextGreen, statusFor,
  latestPerSha, publish, buildCheck, combine, yamlDoc } from "../train/train.mjs";
import { HOSTED_WORKFLOWS } from "../merge-gates/hosted.mjs";

const sha = (c) => c.repeat(40).slice(0, 40);
const A = sha("a"), B = sha("b"), C = sha("c"), D = sha("d"), G0 = sha("0");
const OWNER_GUI = { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac", "modelplan-mac-gui"], runner_name: "modelplan-mac-gui-2", runner_group_name: "modelplan-mac" };
const OWNER_NONGUI = { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"], runner_name: "modelplan-mac-arm64-5", runner_group_name: "modelplan-mac" };
const HOSTED = { labels: ["macos-latest"], runner_name: "GitHub Actions 7", runner_group_name: "GitHub Actions" };
const HOSTED15 = { labels: ["macos-15"], runner_name: "GitHub Actions 9", runner_group_name: "GitHub Actions" };
const placement = { "owner-gui": OWNER_GUI, "owner-nongui": OWNER_NONGUI, any: HOSTED15 };

let nextId = 1000;
function run(head, over = {}) {
  return { id: nextId++, path: ".github/workflows/train.yml", head_sha: head, head_branch: "main", event: "push", status: "completed", conclusion: "success", run_attempt: 1, html_url: "https://x/run", ...over };
}
function jobs(r, over = {}) {
  const out = [{ name: "plan", status: "completed", conclusion: "success", run_attempt: r.run_attempt, head_sha: r.head_sha, ...HOSTED, labels: ["ubuntu-latest"] }];
  for (const leg of POLICY.legs) out.push({ id: nextId++, name: leg.job, status: "completed", conclusion: "success", run_attempt: r.run_attempt, head_sha: r.head_sha, started_at: "t", ...placement[leg.runner], ...(over[leg.key] ?? {}) });
  return out.filter((j) => !(over[j.name === "plan" ? "plan" : POLICY.legs.find((l) => l.job === j.name)?.key]?.absent));
}

test("policy legs are exactly train.yml's trusted-mac calls, by the job names GitHub reports", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  const calls = [...text.matchAll(/\n  ([a-z0-9-]+):\n    name: (train-[a-z0-9-]+)\n    needs: plan\n    uses: modelplan\/modelplan\/\.github\/workflows\/trusted-mac\.yml@([0-9a-f]{40})\n    with:\n      task: ([a-z0-9-]+)\n      os: ([a-z0-9.-]+)\n/g)];
  const named = { native: "native (macos-latest)", "native-headless": "native-headless (macos-latest)", "u11-native": "u11-native (macos-latest)", perf: "perf (macos-latest)", transport: "transport", sequences: "sequences" };
  assert.deepEqual(calls.map((m) => m[2] + " / " + named[m[4]]).sort(), POLICY.legs.map((l) => l.job).sort());
  // Owner legs ask for macos-latest (the train clause's os), hosted ones for macos-15 (D512).
  for (const m of calls) assert.equal(m[5], ["transport", "sequences"].includes(m[4]) ? "macos-15" : "macos-latest", m[1]);
  assert.equal(new Set(calls.map((m) => m[3])).size, 1, "one pin");
  assert.equal(calls.length, (text.match(/\n    uses: /g) || []).length, "no other called workflow");
  assert.match(text, /\n  plan:\n    if: \$\{\{ github\.repository == 'modelplan\/modelplan' && github\.ref == 'refs\/heads\/main' && vars\.MAIN_TRAIN == 'on' \}\}\n/);
  assert.doesNotMatch(text, /pull_request|merge_group|schedule|secrets\./);
  assert.match(text, /\npermissions:\n  contents: read\n/);
  // GUI share is never narrowed for the train.
  assert.match(text, /task: native\n      os: macos-latest\n      gui_classes: full\n/);
});

test("train-ok.yml listens to the train and to every hosted-leg workflow, and runs main's script with only what it writes", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  const listed = /workflows:\n((?:      - .*\n)+)/.exec(text)[1].split("\n").filter(Boolean).map((l) => l.replace(/^      - /, ""));
  const post = fs.readFileSync(new URL("../../.github/workflows/post-merge-hosted.yml", import.meta.url), "utf8");
  const hosted = /workflows:\n((?:      - .*\n)+)/.exec(post)[1].split("\n").filter(Boolean).map((l) => l.replace(/^      - /, ""));
  assert.deepEqual(listed, ["main train", ...hosted]);
  assert.equal(hosted.length, HOSTED_WORKFLOWS.length);
  assert.match(text, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /permissions:\n      contents: write\n      checks: write\n      actions: read\n/);
  assert.match(text, /concurrency:\n  group: train-ok\n  cancel-in-progress: false\n/);
  assert.match(text, /vars\.MAIN_TRAIN == 'on'/);
  assert.doesNotMatch(text, /pull_request|self-hosted/);
  // The publish job holds no secret (WP3's revert job is the only secret holder: trainOkProblems in workflow-policy.mjs).
  assert.doesNotMatch(text.split("\n  publish:\n")[1].split(/\n  [a-z-]+:\n/)[0], /secrets\./);
});

test("runnerOk: owner legs need an owner Mac of the right pool; any accepts hosted", () => {
  assert.ok(runnerOk(OWNER_GUI, "owner-gui"));
  assert.ok(!runnerOk(OWNER_GUI, "owner-nongui"));
  assert.ok(runnerOk(OWNER_NONGUI, "owner-nongui"));
  assert.ok(!runnerOk(OWNER_NONGUI, "owner-gui"));
  assert.ok(!runnerOk(HOSTED, "owner-gui"));
  assert.ok(!runnerOk({ ...OWNER_GUI, runner_group_name: "GitHub Actions" }, "owner-gui"), "hosted group with a self-hosted label");
  assert.ok(!runnerOk({ ...OWNER_GUI, runner_name: "" , runner_group_name: null }, "owner-gui"), "never assigned (offline pool)");
  assert.ok(runnerOk(HOSTED15, "any"));
});

test("a complete train on owner hardware passes; it is judged only for its own commit", () => {
  const r = run(A);
  assert.equal(trainVerdict({ run: r, jobs: jobs(r), sha: A }).state, "pass");
  assert.equal(trainVerdict({ run: r, jobs: jobs(r), sha: B }).state, "void", "a neighbouring commit gets nothing from A's run");
  assert.equal(trainVerdict({ run: { ...r, path: ".github/workflows/desktop.yml" }, jobs: jobs(r), sha: A }).state, "void");
  assert.equal(trainVerdict({ run: { ...r, head_branch: "x" }, jobs: jobs(r), sha: A }).state, "void");
  assert.equal(trainVerdict({ run: { ...r, event: "pull_request" }, jobs: jobs(r), sha: A }).state, "void");
});

test("canary: a missing owner class, a hosted measure-only pass, a superseded attempt or an offline runner cannot pass", () => {
  const r = run(A);
  const missing = trainVerdict({ run: r, jobs: jobs(r, { native: { absent: true } }), sha: A });
  assert.equal(missing.state, "fail");
  assert.deepEqual(missing.failed.map((f) => [f.key, f.cls]), [["native", "missing"]]);
  const hostedPerf = trainVerdict({ run: r, jobs: jobs(r, { perf: HOSTED }), sha: A });
  assert.equal(hostedPerf.state, "fail");
  assert.deepEqual(hostedPerf.failed.map((f) => [f.key, f.cls]), [["perf", "infrastructure"]]);
  // The hosted fallback refused the leg (trusted-mac's train guard): infrastructure, never a product failure.
  const refused = trainVerdict({ run: r, jobs: jobs(r, { native: { ...HOSTED, conclusion: "failure" } }), sha: A });
  assert.deepEqual(refused.failed.map((f) => [f.key, f.cls]), [["native", "infrastructure"]]);
  const product = trainVerdict({ run: r, jobs: jobs(r, { native: { conclusion: "failure" } }), sha: A });
  assert.deepEqual(product.failed.map((f) => [f.key, f.cls]), [["native", "product"]]);
  // Attempt 2 is the run's current attempt: attempt 1's green jobs do not count.
  const r2 = run(A, { run_attempt: 2 });
  const old = jobs({ ...r2, run_attempt: 1 });
  assert.notEqual(trainVerdict({ run: r2, jobs: old, sha: A }).state, "pass");
  const superseded = trainVerdict({ run: r2, jobs: [jobs(r2)[0], ...old.slice(1)], sha: A });
  assert.equal(superseded.state, "fail");
  assert.ok(superseded.failed.every((f) => f.cls === "missing" && /superseded/.test(f.why)));
  const mixed = trainVerdict({ run: r2, jobs: [...old, ...jobs(r2, { u11: {} , "u11-native": { conclusion: "failure" } })], sha: A });
  assert.deepEqual(mixed.failed.map((f) => f.key), ["u11-native"]);
  // A rerun in progress, or a leg waiting for an offline owner Mac, keeps the run unfinished: pending, never pass.
  assert.equal(trainVerdict({ run: run(A, { status: "in_progress", conclusion: null }), jobs: [], sha: A }).state, "pending");
  assert.equal(trainVerdict({ run: r, jobs: jobs(r, { native: { status: "queued", conclusion: null, runner_name: "", runner_group_name: null } }), sha: A }).state, "fail");
  // A leg reported at another commit, a plan that did not run (switch off), a duplicate job: fail.
  assert.equal(trainVerdict({ run: r, jobs: jobs(r, { perf: { head_sha: B } }), sha: A }).state, "fail");
  // A green leg next to a plan that did not succeed (impossible through needs:, so a forged or edited run): fail.
  assert.equal(trainVerdict({ run: r, jobs: jobs(r).map((j) => (j.name === "plan" ? { ...j, conclusion: "skipped" } : j)), sha: A }).state, "fail");
  // Switch off (MAIN_TRAIN unset): the plan skipped and so did every leg. No train: void, no status.
  const off = jobs(r).map((j) => (j.name === "plan" ? { ...j, conclusion: "skipped" } : { ...j, conclusion: "skipped", started_at: null, runner_name: "" }));
  assert.equal(trainVerdict({ run: r, jobs: off, sha: A }).state, "void");
  const dup = jobs(r); dup.push({ ...dup[1] });
  assert.equal(trainVerdict({ run: r, jobs: dup, sha: A }).state, "fail");
});

test("canary: a coalesced-away commit acquires no evidence and no status", () => {
  const coalesced = run(B, { conclusion: "cancelled" });
  const v = trainVerdict({ run: coalesced, jobs: [], sha: B });
  assert.equal(v.state, "void");
  assert.equal(statusFor(v.state, "x"), null);
  // A train cancelled after its legs started is not coalesced: it fails (infrastructure), it does not vanish.
  const started = run(B, { conclusion: "cancelled" });
  const cancelled = trainVerdict({ run: started, jobs: jobs(started, { native: { conclusion: "cancelled" } }), sha: B });
  assert.equal(cancelled.state, "fail");
  assert.deepEqual(cancelled.failed.map((f) => [f.key, f.cls]), [["native", "infrastructure"]]);
});

test("latestPerSha keeps the newest main train run per commit and nothing else", () => {
  const old = run(A, { conclusion: "success" }), newer = run(A, { conclusion: "failure" }), pr = run(B, { event: "pull_request" }), other = run(C, { path: ".github/workflows/ci.yml" });
  const m = latestPerSha([old, newer, pr, other]);
  assert.deepEqual([...m.keys()], [A]);
  assert.equal(m.get(A).id, newer.id);
});

test("green moves forward only: newest passing descendant, never backwards or sideways", () => {
  const line = [D, C, B, A, G0]; // main first-parent, newest first
  const isAncestor = (x, y) => line.indexOf(x) >= line.indexOf(y);
  assert.equal(nextGreen({ current: G0, passing: new Set([A, C]), order: line, isAncestor }), C);
  assert.equal(nextGreen({ current: C, passing: new Set([A, C]), order: line, isAncestor }), null, "already there");
  assert.equal(nextGreen({ current: C, passing: new Set([A]), order: line, isAncestor }), null, "an older pass never moves it back");
  assert.equal(nextGreen({ current: null, passing: new Set([B]), order: line, isAncestor }), B);
  assert.equal(nextGreen({ current: sha("e"), passing: new Set([D]), order: line, isAncestor: () => false }), null, "not a descendant: never sideways");
});

test("path filters: GitHub globs, negation, the PyYAML 'true' key for on:", () => {
  assert.ok(pathMatches("desktop/native/A.swift", ["desktop/**"]));
  assert.ok(pathMatches("desktop/native/verification/bin/pointer_drive.swift", ["desktop/native/verification/bin/pointer_drive*"]));
  assert.ok(!pathMatches("desktop/native/verification/bin/x/pointer_drive.swift", ["desktop/native/verification/bin/pointer_drive*"]));
  assert.ok(!pathMatches("desktop/x.md", ["desktop/**", "!**/*.md"]));
  assert.ok(pathMatches("anything", ["a?b"]), "unmodelled syntax matches everything (fail closed)");
  assert.deepEqual(pushFilter({ true: { push: { branches: ["main"], paths: ["cli/**"] } } }), { paths: ["cli/**"], ignore: null });
  assert.equal(pushFilter({ on: { push: { branches: ["release"] } } }), null);
  assert.equal(pushFilter({ on: { push: { tags: ["v*"] } } }), null);
  assert.equal(pushFilter({ on: { pull_request: null } }), null);
  assert.deepEqual(pushFilter({ on: { push: null } }), { paths: null, ignore: null });
  assert.ok(triggers({ paths: null, ignore: null }, ["README.md"]));
  assert.ok(!triggers({ paths: ["cli/**"], ignore: null }, ["docs/a.md"]));
  assert.ok(!triggers({ paths: null, ignore: ["docs/**"] }, ["docs/a.md"]));
  assert.ok(!triggers({ paths: ["cli/**"], ignore: null }, []));
  const doc = yamlDoc("on:\n  push:\n    branches: [main]\n    paths: ['cli/**']\n");
  if (doc) assert.deepEqual(pushFilter(doc), { paths: ["cli/**"], ignore: null });
});

test("hosted legs: evidence at the commit, or at an ancestor with the same declared inputs; else pending, missing or fail", async () => {
  const W = ".github/workflows/u4-swift-wire.yml";
  const legs = [{ workflow: W, key: "swift-decoder", name: /^swift-decoder$/ }];
  const line = [D, C, B, A];
  const changed = { [B + D]: ["docs/x.md"], [A + D]: ["docs/x.md", "cli/internal/rows/r.go"], [C + D]: [] };
  const git = { isAncestor: (x, y) => line.indexOf(x) >= line.indexOf(y), distance: (x, y) => line.indexOf(x) - line.indexOf(y), diff: (x, y) => changed[x + y] ?? null };
  const filter = { paths: ["cli/internal/rows/**", W], ignore: null };
  const ok = { status: "completed", conclusion: "success", name: "swift-decoder" };
  const hrun = (head, over = {}) => ({ id: nextId++, event: "push", head_branch: "main", head_sha: head, status: "completed", conclusion: "success", run_attempt: 1, ...over });
  const jobsOf = (map) => async (r) => map[r.id] ?? [ok];
  // Ancestor B differs only in docs: its green run is the evidence for D.
  const rb = hrun(B);
  let v = await hostedWorkflowVerdict({ workflow: W, legs, filter, runs: [rb], sha: D, git, jobsOf: jobsOf({}) });
  assert.equal(v.state, "pass"); assert.equal(v.evidence.run, rb.id);
  // Ancestor A differs in a declared path: not evidence; nothing else: missing.
  v = await hostedWorkflowVerdict({ workflow: W, legs, filter, runs: [hrun(A)], sha: D, git, jobsOf: jobsOf({}) });
  assert.equal(v.state, "missing");
  // The workflow file itself changed: not evidence.
  v = await hostedWorkflowVerdict({ workflow: W, legs, filter: { paths: ["cli/**"], ignore: null }, runs: [hrun(B)], sha: D, git: { ...git, diff: () => [W] }, jobsOf: jobsOf({}) });
  assert.equal(v.state, "missing");
  // A run at the commit itself that is still going: pending (even with an older valid run).
  v = await hostedWorkflowVerdict({ workflow: W, legs, filter, runs: [rb, hrun(D, { status: "in_progress", conclusion: null })], sha: D, git, jobsOf: jobsOf({}) });
  assert.equal(v.state, "pending");
  // The nearest valid run failed its leg: fail (product); skipped: missing; cancelled run: look further.
  const rd = hrun(D);
  v = await hostedWorkflowVerdict({ workflow: W, legs, filter, runs: [rb, rd], sha: D, git, jobsOf: jobsOf({ [rd.id]: [{ ...ok, conclusion: "failure" }] }) });
  assert.equal(v.state, "fail"); assert.equal(v.failed[0].cls, "product");
  v = await hostedWorkflowVerdict({ workflow: W, legs, filter, runs: [rd], sha: D, git, jobsOf: jobsOf({ [rd.id]: [{ ...ok, conclusion: "skipped" }] }) });
  assert.equal(v.state, "missing");
  v = await hostedWorkflowVerdict({ workflow: W, legs, filter, runs: [rb, hrun(D, { conclusion: "cancelled" })], sha: D, git, jobsOf: jobsOf({}) });
  assert.equal(v.state, "pass");
  // A newer commit's run (not an ancestor) or a pull request run is never evidence.
  v = await hostedWorkflowVerdict({ workflow: W, legs, filter, runs: [hrun(sha("f")), hrun(D, { event: "pull_request" })], sha: D, git: { ...git, isAncestor: () => false }, jobsOf: jobsOf({}) });
  assert.equal(v.state, "missing");
  // No push trigger at the commit: missing.
  assert.equal((await hostedWorkflowVerdict({ workflow: W, legs, filter: null, runs: [rd], sha: D, git, jobsOf: jobsOf({}) })).state, "missing");
  assert.equal(combine({ state: "pass" }, [{ state: "pass" }, { state: "missing" }]), "missing");
  assert.equal(combine({ state: "pass" }, [{ state: "pending" }, { state: "fail" }]), "fail");
});

// A fake GitHub for publish/build-check: routes by path, records writes.
function fakeGitHub({ trainRuns, jobsByRun, green, checks = {}, runsById = {} }) {
  let checkId = 1;
  const writes = [];
  let g = green;
  const gh = {
    writes,
    all: async (path) => {
      if (/^\/actions\/workflows\/train\.yml\/runs/.test(path)) {
        const m = /head_sha=([0-9a-f]{40})/.exec(path);
        return trainRuns.filter((r) => !m || r.head_sha === m[1]);
      }
      const j = /^\/actions\/runs\/(\d+)\/(?:attempts\/\d+\/)?jobs/.exec(path);
      if (j) return jobsByRun[j[1]] ?? [];
      throw new Error("unexpected " + path);
    },
    get: async (path) => {
      if (path === "/git/ref/heads/green") { if (!g) throw new Error("GET x: HTTP 404 Not Found"); return { object: { sha: g } }; }
      const s = /^\/commits\/([0-9a-f]{40})\/check-runs\?check_name=train-ok/.exec(path);
      if (s) return { check_runs: checks[s[1]] ?? [] };
      const r = /^\/actions\/runs\/(\d+)$/.exec(path);
      if (r) return runsById[r[1]];
      throw new Error("unexpected " + path);
    },
    post: async (path, body) => {
      writes.push(["post", path, body]);
      if (path === "/git/refs") g = body.sha;
      if (path === "/check-runs") (checks[body.head_sha] ??= []).push({ ...body, id: checkId++, app: { id: 15368 } });
    },
    patch: async (path, body) => { writes.push(["patch", path, body]); if (path === "/git/refs/heads/green") g = body.sha; },
  };
  return gh;
}
const checkWrites = (gh) => gh.writes.filter((w) => w[1] === "/check-runs").map((w) => [w[2].head_sha, w[2].conclusion ?? w[2].status]);
const lineGit = (line) => ({
  firstParent: () => line, isAncestor: (x, y) => line.includes(x) && line.includes(y) && line.indexOf(x) >= line.indexOf(y),
  tree: (s) => "t" + s.slice(0, 5), show: () => null, diff: () => [], distance: () => 1,
});
const noHosted = { ...POLICY, hostedMain: false };

test("canary: pushes A, B, C during a train: the latest pending (C) runs, B acquires nothing, green moves A -> C", async () => {
  const ra = run(A), rb = run(B, { conclusion: "cancelled" }), rc = run(C);
  const gh = fakeGitHub({ trainRuns: [rc, rb, ra], jobsByRun: { [ra.id]: jobs(ra), [rc.id]: jobs(rc) }, green: G0 });
  const r = await publish({ gh, git: lineGit([C, B, A, G0]), policy: noHosted });
  assert.equal(r.next, C);
  assert.deepEqual(checkWrites(gh), [[C, "success"], [A, "success"]]);
  const posted = gh.writes.find((w) => w[1] === "/check-runs")[2];
  assert.equal(posted.name, "train-ok");
  assert.match(posted.external_id, /^train-ok:local:0:\d+:1$/, "names the publisher run and the judged train run and attempt");
  assert.ok(!gh.writes.some((w) => w[1].includes(B)), "nothing for the coalesced-away commit");
  assert.deepEqual(gh.writes.at(-1), ["patch", "/git/refs/heads/green", { sha: C, force: false }]);
});

test("canary: while C's train is still running green stops at A; a red newest train leaves green on the last pass", async () => {
  const ra = run(A), rc = run(C, { status: "in_progress", conclusion: null });
  let gh = fakeGitHub({ trainRuns: [rc, ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0 });
  let r = await publish({ gh, git: lineGit([C, B, A, G0]), policy: noHosted });
  assert.equal(r.next, A);
  assert.deepEqual(checkWrites(gh).filter((c) => c[0] === C), [[C, "in_progress"]]);
  const rc2 = run(C);
  gh = fakeGitHub({ trainRuns: [rc2, ra], jobsByRun: { [ra.id]: jobs(ra), [rc2.id]: jobs(rc2, { native: { conclusion: "failure" } }) }, green: A });
  r = await publish({ gh, git: lineGit([C, B, A, G0]), policy: noHosted });
  assert.equal(r.next, null);
  assert.deepEqual(checkWrites(gh), [[C, "failure"], [A, "success"]]);
  assert.ok(!gh.writes.some((w) => w[1].startsWith("/git/refs")), "green does not move");
  // First publish ever (no green yet) creates the branch at the newest pass.
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: null });
  r = await publish({ gh, git: lineGit([A, G0]), policy: noHosted });
  assert.deepEqual(gh.writes.at(-1), ["post", "/git/refs", { ref: "refs/heads/green", sha: A }]);
  // An unchanged check is not published again; a check from another app does not count.
  const same = { name: "train-ok", id: 1, app: { id: 15368 }, status: "completed", conclusion: "success", output: { title: "owner Mac train run " + ra.id + " attempt 1: every leg green" } };
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, checks: { [A]: [same] } });
  await publish({ gh, git: lineGit([A, G0]), policy: noHosted });
  assert.deepEqual(checkWrites(gh), []);
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, checks: { [A]: [{ ...same, app: { id: 999 } }] } });
  await publish({ gh, git: lineGit([A, G0]), policy: noHosted });
  assert.deepEqual(checkWrites(gh), [[A, "success"]]);
});

test("canary: a later failed attempt on a commit that passed supersedes its success (newest check wins); green stays", async () => {
  const ra = run(A, { run_attempt: 2 });
  const okCheck = { name: "train-ok", id: 1, app: { id: 15368 }, status: "completed", conclusion: "success", output: { title: "owner Mac train run " + ra.id + " attempt 1: every leg green" } };
  const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra, { native: { conclusion: "failure" } }) }, green: A, checks: { [A]: [okCheck] } });
  const r = await publish({ gh, git: lineGit([A, G0]), policy: noHosted });
  assert.deepEqual(checkWrites(gh), [[A, "failure"]]);
  assert.equal(r.next, null);
  assert.ok(!gh.writes.some((w) => w[1].startsWith("/git/refs")), "green never moves back");
  const { latestCheck } = await import("../train/train.mjs");
  assert.equal(latestCheck([okCheck, { ...okCheck, id: 2, conclusion: "failure" }, { ...okCheck, id: 3, app: { id: 999 } }]).conclusion, "failure");
  // A newer run at the same commit (a dispatch after the push) is the one judged, whatever older runs said.
  const older = run(A), newer = run(A, { conclusion: "failure" });
  const gh2 = fakeGitHub({ trainRuns: [older, newer], jobsByRun: { [older.id]: jobs(older), [newer.id]: jobs(newer, { perf: { conclusion: "failure" } }) }, green: G0 });
  await publish({ gh: gh2, git: lineGit([A, G0]), policy: noHosted });
  assert.deepEqual(checkWrites(gh2), [[A, "failure"]]);
});

test("canary: missing hosted-leg evidence keeps a green train off green (neutral check)", async () => {
  const ra = run(A);
  const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0 });
  gh.all = ((all) => async (path) => (/^\/actions\/workflows\/(?!train)/.test(path) ? [] : all(path)))(gh.all);
  const r = await publish({ gh, git: lineGit([A, G0]) });
  assert.equal(r.records[0].state, "missing");
  assert.equal(r.next, null);
  assert.deepEqual(checkWrites(gh), [[A, "neutral"]]);
});

test("canary: a build needs a passing train at exactly its commit, green at or past it and the D553 walkthrough", async () => {
  const ra = run(A);
  const walk = { id: 77, path: ".github/workflows/test-build-walkthrough.yml", head_branch: "main", event: "workflow_dispatch", display_title: "Test build walkthrough " + A, status: "completed", conclusion: "success" };
  const base = { trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: A, runsById: { 77: walk, 78: { ...walk, display_title: "Test build walkthrough " + B } } };
  const git = lineGit([B, A, G0]);
  const check = async (over, s, w) => {
    const gh = fakeGitHub({ ...base, ...over });
    const { POLICY: P } = await import("../train/train.mjs");
    P.hostedMain = false;
    try { return await buildCheck({ gh, git, sha: s, walkthroughRun: w }); } finally { P.hostedMain = true; }
  };
  assert.equal((await check({}, A, "77")).ok, true);
  const neighbour = await check({}, B, "78");
  assert.equal(neighbour.ok, false, "the neighbouring commit has no train of its own");
  assert.match(neighbour.problems.join(" "), /no passing train at exactly/);
  assert.equal((await check({}, A, "78")).ok, false, "a walkthrough of another commit");
  assert.equal((await check({}, A, undefined)).ok, false, "no walkthrough");
  assert.equal((await check({ green: G0 }, A, "77")).ok, false, "green has not reached it");
  assert.equal((await check({}, "main", "77")).ok, false, "a branch name is not a commit");
});

test("the walkthrough run is titled after its subject, which build-check binds to the commit", () => {
  const text = fs.readFileSync(new URL("../../.github/workflows/test-build-walkthrough.yml", import.meta.url), "utf8");
  assert.match(text, /\nrun-name: "Test build walkthrough \$\{\{ inputs\.ref \}\}"\n/);
});
