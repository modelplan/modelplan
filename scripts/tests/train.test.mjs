// SPDX-License-Identifier: MIT
// D587 WP2: the main train's evidence rules (scripts/train/train.mjs) and the workflows that run them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { POLICY, runnerOk, trainVerdict, hostedWorkflowVerdict, nextGreen, statusFor,
  latestPerSha, publish, buildCheck, combine, parseExternal } from "../train/train.mjs";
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
  assert.doesNotMatch(text, /secrets\.|pull_request|self-hosted/);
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

test("hosted legs: only a run at the train commit is evidence; an ancestor's result never stands in (macrevb-1543-2)", async () => {
  const W = ".github/workflows/dock-host-port.yml";
  const legs = [{ workflow: W, key: "contracts", name: /^contracts$/ }];
  const ok = { status: "completed", conclusion: "success", name: "contracts" };
  const hrun = (head, over = {}) => ({ id: nextId++, event: "push", head_branch: "main", head_sha: head, status: "completed", conclusion: "success", run_attempt: 1, ...over });
  const jobsOf = (map) => async (r) => map[r.id] ?? [ok];
  // D changed only desktop/native/ModelPlanSettings/Package.swift (outside the workflow's push paths): its green ancestor
  // B is not evidence for D. Nothing ran at D: absent (reported, not claimed as a pass).
  const rb = hrun(B);
  let v = await hostedWorkflowVerdict({ workflow: W, legs, runs: [rb], sha: D, jobsOf: jobsOf({}) });
  assert.equal(v.state, "absent");
  assert.equal(v.evidence, null);
  // The equivalent control: a run at D itself passes.
  const rd = hrun(D);
  v = await hostedWorkflowVerdict({ workflow: W, legs, runs: [rb, rd], sha: D, jobsOf: jobsOf({}) });
  assert.equal(v.state, "pass"); assert.equal(v.evidence.run, rd.id);
  v = await hostedWorkflowVerdict({ workflow: W, legs, runs: [hrun(D, { status: "in_progress", conclusion: null })], sha: D, jobsOf: jobsOf({}) });
  assert.equal(v.state, "pending");
  const rf = hrun(D);
  v = await hostedWorkflowVerdict({ workflow: W, legs, runs: [rf], sha: D, jobsOf: jobsOf({ [rf.id]: [{ ...ok, conclusion: "failure" }] }) });
  assert.equal(v.state, "fail"); assert.equal(v.failed[0].cls, "product");
  v = await hostedWorkflowVerdict({ workflow: W, legs, runs: [hrun(D, { conclusion: "cancelled" })], sha: D, jobsOf: jobsOf({}) });
  assert.equal(v.state, "absent");
  v = await hostedWorkflowVerdict({ workflow: W, legs, runs: [hrun(D, { event: "pull_request" })], sha: D, jobsOf: jobsOf({}) });
  assert.equal(v.state, "absent");
  assert.equal(combine({ state: "pass" }, [{ state: "pass" }, { state: "absent" }]), "pass");
  assert.equal(combine({ state: "pass" }, [{ state: "pending" }, { state: "fail" }]), "fail");
  assert.equal(combine({ state: "pass" }, [{ state: "pending" }, { state: "absent" }]), "pending");
});

// A fake GitHub for publish/build-check: routes by path, records writes.
// current: run id -> the run as GitHub reports it NOW (a rerun that started after the listing); rules: green's ruleset.
const PROTECTED = [{ type: "deletion" }, { type: "non_fast_forward" }];
function fakeGitHub({ trainRuns, jobsByRun, green, checks = {}, runsById = {}, current = {}, rules = PROTECTED, hostedRuns = [] }) {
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
      if (/^\/actions\/workflows\/[^/]+\.yml\/runs\?branch=main&event=push/.test(path)) return hostedRuns.filter((r) => path.includes("/" + r.file + "/"));
      const j = /^\/actions\/runs\/(\d+)\/(?:attempts\/\d+\/)?jobs/.exec(path);
      if (j) return jobsByRun[j[1]] ?? [];
      throw new Error("unexpected " + path);
    },
    get: async (path) => {
      if (path === "/git/ref/heads/green") { if (!g) throw new Error("GET x: HTTP 404 Not Found"); return { object: { sha: g } }; }
      const s = /^\/commits\/([0-9a-f]{40})\/check-runs\?check_name=train-ok/.exec(path);
      if (s) return { check_runs: checks[s[1]] ?? [] };
      const r = /^\/actions\/runs\/(\d+)$/.exec(path);
      if (r) return current[r[1]] ?? runsById[r[1]] ?? trainRuns.find((x) => String(x.id) === r[1]) ?? hostedRuns.find((x) => String(x.id) === r[1]);
      if (path === "/rules/branches/green") return rules;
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
  assert.equal(parseExternal(posted.external_id), null, "a local run is never a trusted publisher");
  assert.deepEqual(parseExternal("train-ok:5:1:" + rc.id + ":1"), { publisher: 5, publisherAttempt: 1, run: rc.id, attempt: 1 });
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
  // An unchanged check is skipped only when it is bound to a train-ok.yml run on main and to this train run and attempt
  // (macrevb-1543-3); another app, another publisher workflow or another train run is republished.
  const pub = { 9001: { id: 9001, path: ".github/workflows/train-ok.yml", head_branch: "main", event: "workflow_run" },
    9002: { id: 9002, path: ".github/workflows/ci.yml", head_branch: "main", event: "workflow_run" },
    9003: { id: 9003, path: ".github/workflows/train-ok.yml", head_branch: "x", event: "workflow_dispatch" } };
  const same = { name: "train-ok", id: 1, app: { id: 15368 }, status: "completed", conclusion: "success", external_id: "train-ok:9001:1:" + ra.id + ":1", output: { title: "owner Mac train run " + ra.id + " attempt 1: every leg green" } };
  const once = async (check) => {
    const h = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, checks: { [A]: [check] }, runsById: pub });
    await publish({ gh: h, git: lineGit([A, G0]), policy: noHosted });
    return checkWrites(h);
  };
  assert.deepEqual(await once(same), []);
  assert.deepEqual(await once({ ...same, app: { id: 999 } }), [[A, "success"]]);
  assert.deepEqual(await once({ ...same, external_id: "train-ok:9002:1:" + ra.id + ":1" }), [[A, "success"]], "another workflow posted it");
  assert.deepEqual(await once({ ...same, external_id: "train-ok:9003:1:" + ra.id + ":1" }), [[A, "success"]], "a non-main publisher run");
  assert.deepEqual(await once({ ...same, external_id: "train-ok:9001:1:" + (ra.id + 1) + ":1" }), [[A, "success"]], "another train run");
  assert.deepEqual(await once({ ...same, external_id: "forged" }), [[A, "success"]]);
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

test("canary: a hosted leg red at the train commit keeps it off green; one that did not run there is reported, not required", async () => {
  const ra = run(A);
  const hosted = HOSTED_WORKFLOWS.map((w, k) => ({ id: 7100 + k, file: w.split("/").pop(), event: "push", head_branch: "main", head_sha: A, status: "completed", conclusion: "success", run_attempt: 1 }));
  const leg = { status: "completed", conclusion: "failure", name: "claude-code-macos" };
  let gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), 7100: [leg] }, green: G0, hostedRuns: hosted.filter((h) => h.file === "ci.yml") });
  let r = await publish({ gh, git: lineGit([A, G0]) });
  assert.equal(r.records[0].state, "fail");
  assert.equal(r.next, null);
  assert.deepEqual(checkWrites(gh), [[A, "failure"]]);
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, hostedRuns: [] });
  r = await publish({ gh, git: lineGit([A, G0]) });
  assert.equal(r.records[0].state, "pass");
  assert.ok(r.records[0].hosted.every((h) => h.state === "absent"));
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

test("canary: a rerun that starts after the listing withholds success, green and the build (macrevb/macrevc-1543-1)", async () => {
  // Owner train run: listed at attempt 1 completed and green; GitHub now reports attempt 2 in progress.
  const ra = run(A);
  let gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, current: { [ra.id]: { ...ra, status: "in_progress", run_attempt: 2, conclusion: null } } });
  let r = await publish({ gh, git: lineGit([A, G0]), policy: noHosted });
  assert.equal(r.records[0].state, "pending");
  assert.deepEqual(checkWrites(gh), [[A, "in_progress"]]);
  assert.ok(!gh.writes.some((w) => w[1].startsWith("/git/refs")), "green does not move");
  // A completed rerun (attempt 2) that was not the attempt read: still not confirmed.
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, current: { [ra.id]: { ...ra, run_attempt: 2 } } });
  r = await publish({ gh, git: lineGit([A, G0]), policy: noHosted });
  assert.equal(r.next, null);
  // Hosted evidence run at the commit moves to a new attempt after it was read.
  const file = HOSTED_WORKFLOWS[0].split("/").pop();
  const hosted = HOSTED_WORKFLOWS.map((w, i) => ({ id: 7000 + i, file: w.split("/").pop(), event: "push", head_branch: "main", head_sha: A, status: "completed", conclusion: "success", run_attempt: 1 }));
  const hostedJobs = Object.fromEntries(hosted.map((h) => [h.id, []]));
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), ...hostedJobs }, green: G0, hostedRuns: hosted, current: { 7000: { ...hosted[0], status: "queued", run_attempt: 2 } } });
  r = await publish({ gh, git: lineGit([A, G0]) });
  assert.equal(r.records[0].state, "pending", file);
  assert.equal(r.next, null);
  // Control: nothing moved, everything confirmed: success and green.
  gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra), ...hostedJobs }, green: G0, hostedRuns: hosted });
  r = await publish({ gh, git: lineGit([A, G0]) });
  assert.equal(r.next, A);
  // build-check re-reads the same way.
  const walk = { id: 77, path: ".github/workflows/test-build-walkthrough.yml", head_branch: "main", event: "workflow_dispatch", display_title: "Test build walkthrough " + A, status: "completed", conclusion: "success" };
  const { POLICY: P } = await import("../train/train.mjs");
  P.hostedMain = false;
  try {
    gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: A, runsById: { 77: walk }, current: { [ra.id]: { ...ra, status: "in_progress", run_attempt: 2 } } });
    const b = await buildCheck({ gh, git: lineGit([A, G0]), sha: A, walkthroughRun: "77" });
    assert.equal(b.ok, false);
    assert.match(b.problems.join(" "), /no passing train/);
  } finally { P.hostedMain = true; }
});

test("canary: green moves only while a ruleset protects it (no deletion, no non-fast-forward)", async () => {
  const ra = run(A);
  for (const rules of [[], [{ type: "deletion" }], [{ type: "non_fast_forward" }]]) {
    const gh = fakeGitHub({ trainRuns: [ra], jobsByRun: { [ra.id]: jobs(ra) }, green: G0, rules });
    const r = await publish({ gh, git: lineGit([A, G0]), policy: noHosted });
    assert.equal(r.next, null, JSON.stringify(rules));
    assert.match(r.held, /no ruleset protects green/);
    assert.ok(!gh.writes.some((w) => w[1].startsWith("/git/refs")));
    assert.deepEqual(checkWrites(gh), [[A, "success"]], "the check still reports the train");
  }
});

test("canary: replaced-pending and switch-off trains with timestamped, never-assigned skipped legs get no check (macrevb-1543-4)", async () => {
  const unassigned = { status: "completed", conclusion: "skipped", started_at: "2026-12-06T13:00:00Z", completed_at: "2026-12-06T13:00:00Z", runner_name: "", runner_group_name: null, labels: [] };
  const over = Object.fromEntries(POLICY.legs.map((l) => [l.key, unassigned]));
  const rb = run(B, { conclusion: "cancelled" });
  assert.equal(trainVerdict({ run: rb, jobs: jobs(rb, over), sha: B }).state, "void");
  const off = run(B);
  const offJobs = jobs(off, over).map((j) => (j.name === "plan" ? { ...j, conclusion: "skipped", runner_name: "" } : j));
  assert.equal(trainVerdict({ run: off, jobs: offJobs, sha: B }).state, "void");
  // Control: a leg that actually started (assigned) and failed still publishes a failure.
  const rc = run(C, { conclusion: "cancelled" });
  assert.equal(trainVerdict({ run: rc, jobs: jobs(rc, { ...over, native: { conclusion: "failure" } }), sha: C }).state, "fail");
  const gh = fakeGitHub({ trainRuns: [rb], jobsByRun: { [rb.id]: jobs(rb, over) }, green: G0 });
  await publish({ gh, git: lineGit([B, G0]), policy: noHosted });
  assert.deepEqual(checkWrites(gh), []);
});

test("rechecks behind green are bounded to runs that changed within a day (macrevb-1543-6)", async () => {
  const old = run(A, { updated_at: "2026-12-01T00:00:00Z" });
  const gh = fakeGitHub({ trainRuns: [old], jobsByRun: { [old.id]: jobs(old) }, green: A });
  let reads = 0;
  const all = gh.all; gh.all = async (p) => { reads++; return all(p); };
  const r = await publish({ gh, git: lineGit([A, G0]), policy: noHosted, now: Date.parse("2026-12-06T00:00:00Z") });
  assert.deepEqual(r.records, []);
  assert.equal(reads, 1, "only the run listing");
  const fresh = run(A, { updated_at: "2026-12-05T12:00:00Z" });
  const gh2 = fakeGitHub({ trainRuns: [fresh], jobsByRun: { [fresh.id]: jobs(fresh) }, green: A });
  assert.equal((await publish({ gh: gh2, git: lineGit([A, G0]), policy: noHosted, now: Date.parse("2026-12-06T00:00:00Z") })).records.length, 1);
});

test("train.yml and train-ok.yml run for main only, compared exactly (macrevb-1543-3/-5)", () => {
  const train = fs.readFileSync(new URL("../../.github/workflows/train.yml", import.meta.url), "utf8");
  assert.ok(train.includes("group: ${{ github.ref == 'refs/heads/main' && github.ref_protected && 'main-train' || format('main-train-other-{0}', github.run_id) }}"), "a non-main dispatch has its own group");
  assert.ok(train.includes('[ "$GITHUB_REF" = refs/heads/main ] || { echo'), "plan compares the ref exactly");
  const ok = fs.readFileSync(new URL("../../.github/workflows/train-ok.yml", import.meta.url), "utf8");
  assert.ok(ok.includes("github.ref == 'refs/heads/main' && vars.MAIN_TRAIN == 'on'"));
  const publishJob = ok.split("\n  publish:\n")[1].split(/\n  [a-z-]+:\n/)[0];
  const steps = publishJob.split("\n      - ");
  assert.match(steps[1], /^name: Main only/, "the exact ref check is the first step, before the checkout and the write");
  assert.ok(steps[1].includes('[ "$GITHUB_REF" = refs/heads/main ]'));
});
