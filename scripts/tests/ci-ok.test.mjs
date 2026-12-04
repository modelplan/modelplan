// SPDX-License-Identifier: MIT
// WP3 shadow checks linux-ok / mac-ok (scripts/ci-ok): the class table against the workflows, the fail-closed verdicts
// (skipped tail leg blocks, out-of-scope reports green, cancelled blocks, missing blocks at the deadline), and the shadow
// comparison with modelplan-gates.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as R from "../merge-gates/rules.mjs";
import { CHECKS, FAILURE, PENDING, SUCCESS, SELF_WORKFLOW, TABLE, classOf, judgeCommit, judgeGroup, judgePr, parseVerdict, requiredQueue, verdictLine } from "../ci-ok/judge.mjs";
import { ENFORCE_AFTER_GROUPS, compareVerdicts, readiness } from "../ci-ok/compare.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const root = new URL("../..", import.meta.url).pathname;
const wfDir = join(root, ".github/workflows");
const REPO = "modelplan/modelplan";
const G = "1".repeat(40), M = "2".repeat(40), H = "a".repeat(40);
const T0 = Date.parse("2026-12-03T10:00:00Z");
const NOW = T0 + 10 * 60 * 1000;

let nextId = 100;
// A merge_group run of one workflow on commit sha, with its check suite.
const qrun = (path, { conclusion = "success", status = "completed", sha = G } = {}) => {
  const id = nextId++;
  return { id, workflow_id: path, path, name: path.split("/").pop(), status, conclusion, head_sha: sha, check_suite_id: id * 10,
    head_repository: { full_name: REPO }, head_branch: "gh-readonly-queue/main/pr-7-" + M, event: "merge_group", pull_requests: [], created_at: new Date(T0).toISOString() };
};
const check = (run, name, { conclusion = "success", status = "completed" } = {}) => ({ id: nextId++, name, status, conclusion, check_suite: { id: run.check_suite_id }, started_at: new Date(T0).toISOString() });
const queue = (over = {}) => R.QUEUE_WORKFLOWS.map((p) => qrun(p, over[p] ?? {}));
const job = (name, conclusion = "success", steps = []) => ({ id: nextId++, name, status: "completed", conclusion, steps: steps.map((s) => ({ name: s, conclusion: "success" })), started_at: new Date(T0).toISOString() });
const desktopRun = (runs) => runs.find((r) => r.path === R.DESKTOP_WORKFLOW);
const commit = (cls, runs, extra = {}) => judgeCommit({ cls, sha: G, queueRuns: runs, queueCheckRuns: runs.map((r) => check(r, "build")), repo: REPO, now: NOW, ...extra });

// ---- the class table ----
const workflowFiles = readdirSync(wfDir).filter((f) => f.endsWith(".yml"));
const onBlock = (text) => /^on:\n((?:[ #].*\n|\n)+)/m.exec(text)?.[1] ?? "";
const prOrQueue = workflowFiles.filter((f) => /^ {2}(pull_request|merge_group):/m.test(onBlock(readFileSync(join(wfDir, f), "utf8"))));

test("every pull_request or merge_group workflow is classed once; unknown runs fall to linux-ok", () => {
  const listed = [...Object.keys(TABLE.workflows), ...Object.keys(TABLE.ignore)];
  assert.equal(new Set(listed).size, listed.length, "a workflow is listed twice");
  for (const f of prOrQueue) assert.ok(listed.includes(".github/workflows/" + f), f + " is not in scripts/ci-ok/checks.json");
  for (const p of listed) assert.ok(workflowFiles.includes(p.split("/").pop()), p + " does not exist");
  for (const c of Object.values(TABLE.workflows)) assert.ok(["linux", "mac"].includes(c));
  for (const why of Object.values(TABLE.ignore)) assert.ok(why.length > 10);
  assert.equal(classOf(".github/workflows/brand-new.yml"), "linux");
  assert.equal(classOf(SELF_WORKFLOW), null);
  assert.equal(classOf(".github/workflows/desktop.yml"), "mac");
  assert.equal(classOf(R.ANCHOR_WORKFLOW), "linux");
});

test("every queue workflow is required by exactly one check, and only gate machinery is ignored", () => {
  const both = [...requiredQueue("linux"), ...requiredQueue("mac")].sort();
  assert.deepEqual(both, [...R.QUEUE_WORKFLOWS].sort());
  assert.deepEqual(Object.keys(TABLE.ignore).sort(), [SELF_WORKFLOW, ...R.SELF_WORKFLOWS].sort());
  assert.deepEqual(Object.values(CHECKS).sort(), ["linux", "mac"]);
});

test("ci-ok.yml always reports both checks on pull_request and merge_group, from the default branch's scripts", () => {
  const text = readFileSync(join(wfDir, "ci-ok.yml"), "utf8");
  const on = onBlock(text);
  assert.match(on, /^ {2}pull_request:/m);
  assert.match(on, /^ {2}merge_group:/m);
  assert.match(on, /^ {2}workflow_run:/m);
  assert.doesNotMatch(on, /paths/, "scope is decided inside the workflows, never by paths:");
  assert.doesNotMatch(text, /^\s+if:/m, "neither job may be skipped");
  assert.deepEqual([...text.matchAll(/^ {2}([a-z-]+):\n {4}runs-on:/gm)].map((m) => m[1]), ["linux-ok", "mac-ok"]);
  assert.equal((text.match(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/g) ?? []).length, 2);
  assert.equal((text.match(/persist-credentials: false/g) ?? []).length, 2);
  assert.match(text, /run\.mjs --check linux-ok/);
  assert.match(text, /run\.mjs --check mac-ok/);
  assert.doesNotMatch(text, /secrets\./);
});

test("a job never holds a runner while waiting for other checks: single pass, capped at 3 minutes, no polling", () => {
  const text = readFileSync(join(wfDir, "ci-ok.yml"), "utf8");
  const caps = [...text.matchAll(/timeout-minutes: (\d+)/g)].map((m) => Number(m[1]));
  assert.equal(caps.length, 2);
  for (const c of caps) assert.ok(c <= 3, "timeout-minutes must be at most 3");
  assert.doesNotMatch(text, /\bsleep\b|\bwhile\b|\buntil\b/, "no shell wait loop in the workflow");
  for (const f of readdirSync(join(root, "scripts/ci-ok")).filter((n) => n.endsWith(".mjs"))) {
    const src = readFileSync(join(root, "scripts/ci-ok", f), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    assert.doesNotMatch(src, /setTimeout|setInterval|\bsleep\b|for \(;;\)|while \(true\)/, f + " must not wait or poll");
  }
});

test("the workflow_run list is the merge-gates list without its probe, plus mac-compile (it publishes the status mac-ok needs)", () => {
  const list = (file) => [...(/workflows:\n((?:\s+- .+\n)+)/.exec(readFileSync(join(wfDir, file), "utf8"))?.[1] ?? "").matchAll(/- (.+)/g)].map((m) => m[1]);
  assert.deepEqual(list("ci-ok.yml"), list("merge-gates.yml").filter((n) => n !== "merge-gates probe").concat("mac-compile"));
});

test("the old gate never waits for or reads a ci-ok run", () => {
  const pending = { ...qrun(SELF_WORKFLOW, { status: "in_progress", conclusion: null }) };
  const runs = [...queue(), pending];
  assert.equal(R.ciState(runs, [], { required: R.QUEUE_WORKFLOWS, scope: R.queueRunScope(REPO) }).state, R.SUCCESS);
  const red = check(pending, "linux-ok", { conclusion: "failure" });
  assert.equal(R.queueCheckState(runs, [red], REPO).state, R.SUCCESS);
});

// ---- merge-queue commit ----
const notNeeded = () => [job("queue-scope", "success", ["GUI share not needed"]), job("native (macos-latest) / native (macos-latest)", "skipped")];

test("all green: both checks pass; out-of-scope group (GUI share not needed) is reported green", () => {
  const runs = queue();
  assert.equal(commit("linux", runs).state, SUCCESS);
  const r = commit("mac", runs, { desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id });
  assert.deepEqual([r.state, r.why], [SUCCESS, "GUI share not needed"]);
});

test("a skipped tail GUI leg blocks mac-ok", () => {
  const runs = queue();
  const jobs = [job("queue-scope"), job("gui-scope"), job("gui-defer"), job("gui-pool"),
    // A reusable-workflow job skipped before it expanded keeps its matrix expression in its name (real merge-group runs).
    job("native (${{ matrix.os }})", "skipped"), job("native-hosted (${{ matrix.os }})", "skipped")];
  const r = commit("mac", runs, { desktopJobs: jobs, desktopRunId: desktopRun(runs).id });
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /GUI leg skipped or missing/);
  // linux-ok does not judge desktop.yml
  assert.equal(commit("linux", runs).state, SUCCESS);
});

test("a GUI leg that ran green passes; a deferred one without a verified cover fails", () => {
  const runs = queue();
  const ran = [job("queue-scope"), job("gui-scope"), job("gui-defer"), job("native (macos-latest) / native (macos-latest)")];
  assert.equal(commit("mac", runs, { desktopJobs: ran, desktopRunId: desktopRun(runs).id }).state, SUCCESS);
  const deferred = [job("queue-scope"), job("gui-scope"), job("gui-defer", "success", ["GUI covered by a later group"]), job("native (${{ matrix.os }})", "skipped")];
  const r = commit("mac", runs, { desktopJobs: deferred, guiCover: null, desktopRunId: desktopRun(runs).id });
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /deferred/);
});

test("desktop jobs not read is pending, never green", () => {
  const runs = queue();
  assert.deepEqual(commit("mac", runs).state, PENDING);
});

test("a cancelled run or a cancelled job blocks its check only", () => {
  const runs = queue({ ".github/workflows/u11-cockpit.yml": { conclusion: "cancelled" } });
  const r = commit("linux", runs);
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /cancelled/);
  assert.equal(commit("mac", runs, { desktopJobs: notNeeded(), desktopRunId: desktopRun(runs).id }).state, SUCCESS);
  const green = queue();
  const ci = green.find((x) => x.path === R.ANCHOR_WORKFLOW);
  const checks = [...green.map((x) => check(x, "build")), check(ci, "checks", { conclusion: "cancelled" })];
  const j = judgeCommit({ cls: "linux", sha: G, queueRuns: green, queueCheckRuns: checks, repo: REPO, now: NOW });
  assert.equal(j.state, FAILURE);
  assert.match(j.why, /checks cancelled/);
});

test("a missing required workflow is pending, and a failure past the queued cap", () => {
  const runs = queue().filter((x) => x.path !== ".github/workflows/u11-cockpit.yml");
  const r = commit("linux", runs);
  assert.equal(r.state, PENDING);
  assert.match(r.why, /u11-cockpit/);
  // Past the gate's queued cap it fails without waiting for the deadline.
  const late = judgeCommit({ cls: "linux", sha: G, queueRuns: runs, queueCheckRuns: [], repo: REPO, now: T0 + R.QUEUED_WAIT_MS + 60000 });
  assert.equal(late.state, FAILURE);
  assert.match(late.why, /timed out/);
});

test("stricter than the gate: a required queue run that ran nothing (skipped) fails", () => {
  const runs = queue({ ".github/workflows/repo-checks.yml": { conclusion: "skipped" } });
  assert.equal(R.ciState(runs, [], { required: R.QUEUE_WORKFLOWS, scope: R.queueRunScope(REPO) }).state, R.SUCCESS, "the gate reads it as green");
  const r = commit("linux", runs);
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /required run skipped/);
});

test("statuses are split by context: mac-compile goes to mac-ok", () => {
  const runs = queue();
  const statuses = [{ context: "mac-compile", state: "failure" }, { context: "modelplan-gates", state: "failure" }];
  assert.equal(commit("linux", runs, { queueStatuses: statuses }).state, SUCCESS);
  assert.equal(commit("mac", runs, { queueStatuses: statuses, desktopJobs: notNeeded() }).state, FAILURE);
});

test("the group head is green only when every earlier entry is", () => {
  const ok = { state: SUCCESS, why: "x" };
  assert.equal(judgeGroup(ok, [{ sha: M, ...ok }]).state, SUCCESS);
  const r = judgeGroup(ok, [{ sha: M, state: PENDING, why: "running" }, { sha: H, state: FAILURE, why: "failed: a" }]);
  assert.equal(r.state, FAILURE);
  assert.match(r.why, /^group member aaaaaaaa failed/);
  assert.equal(judgeGroup(ok, [{ sha: M, state: PENDING, why: "running" }]).state, PENDING);
  assert.equal(judgeGroup({ state: FAILURE, why: "f" }).state, FAILURE);
});

// ---- pull request head ----
const ME = { login: "guanbear", id: 11829005 };
const pr = { number: 7, user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } };
const prun = (path, conclusion = "success", over = {}) => ({ id: nextId++, workflow_id: path, path, name: path.split("/").pop(), status: "completed", conclusion, head_sha: H,
  head_repository: { full_name: REPO }, head_branch: "feature/x", event: "pull_request", pull_requests: [{ number: 7 }], ...over });
const docs = [{ filename: "docs/x.md" }];

test("an out-of-scope PR (docs only, no desktop run) gets both checks green", () => {
  const runs = [prun(R.ANCHOR_WORKFLOW), prun(".github/workflows/repo-checks.yml")];
  assert.equal(judgePr({ cls: "linux", pr, runs, files: docs }).state, SUCCESS);
  const mac = judgePr({ cls: "mac", pr, runs, files: docs });
  assert.equal(mac.state, SUCCESS);
});

test("a PR without its ci.yml run is pending for linux-ok; files not read is pending", () => {
  assert.equal(judgePr({ cls: "linux", pr, runs: [prun(".github/workflows/repo-checks.yml")], files: docs }).state, PENDING);
  assert.equal(judgePr({ cls: "linux", pr, runs: [prun(R.ANCHOR_WORKFLOW)], files: null }).state, PENDING);
});

test("a native PR needs a green mac-compile for mac-ok; a failed one or a failed desktop run blocks", () => {
  const native = [{ filename: "desktop/native/App/A.swift" }];
  const runs = [prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW)];
  assert.equal(judgePr({ cls: "mac", pr, runs, files: native }).state, PENDING);
  assert.equal(judgePr({ cls: "mac", pr, runs, files: native, statuses: [{ context: "mac-compile", state: "success" }] }).state, SUCCESS);
  assert.equal(judgePr({ cls: "mac", pr, runs, files: native, statuses: [{ context: "mac-compile", state: "failure" }] }).state, FAILURE);
  const red = [prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW, "cancelled")];
  assert.equal(judgePr({ cls: "mac", pr, runs: red, files: native, statuses: [{ context: "mac-compile", state: "success" }] }).state, FAILURE);
  assert.equal(judgePr({ cls: "linux", pr, runs: red, files: native }).state, SUCCESS, "desktop.yml is mac-ok's");
});

test("a PR GUI dispatch run at the head is not judged as the PR's desktop run (as in the gate)", () => {
  const gui = prun(R.DESKTOP_WORKFLOW, "failure", { event: "workflow_dispatch", display_title: "desktop PR GUI #7 @ " + H, pull_requests: [] });
  const runs = [prun(R.ANCHOR_WORKFLOW), prun(R.DESKTOP_WORKFLOW), gui];
  assert.equal(judgePr({ cls: "mac", pr, runs, files: docs }).state, SUCCESS);
});

// ---- verdict records and the shadow comparison ----
test("verdict lines round-trip", () => {
  const line = verdictLine({ check: "mac-ok", state: "failure", sha: G, mode: "shadow", why: "group failed:\nnative" });
  assert.deepEqual(parseVerdict(line), { check: "mac-ok", state: "failure", sha: G, mode: "shadow", why: "group failed: native" });
  assert.equal(parseVerdict("mac-ok success sha=short mode=shadow: x"), null);
});

test("D558: enforcement follows 10 agreeing queue groups", () => {
  assert.equal(ENFORCE_AFTER_GROUPS, 10);
});

test("compareVerdicts separates review-only gate failures from lax and strict disagreements", () => {
  const ok = { state: "success" }, bad = { state: "failure" };
  assert.equal(compareVerdicts({ state: "success" }, { "linux-ok": ok, "mac-ok": ok }).direction, "same");
  assert.equal(compareVerdicts({ state: "failure", description: "group failed: ci" }, { "linux-ok": ok, "mac-ok": bad }).direction, "same");
  assert.equal(compareVerdicts({ state: "failure", description: "#12: VERDICT block (macrevb)" }, { "linux-ok": ok, "mac-ok": ok }).direction, "review-only");
  const lax = compareVerdicts({ state: "failure", description: "group member #3 failed: desktop" }, { "linux-ok": ok, "mac-ok": ok });
  assert.deepEqual([lax.direction, lax.agree], ["lax", false]);
  assert.equal(compareVerdicts({ state: "failure", description: "Reference: none in a reader PR needs the reference-none-ok label" }, { "linux-ok": ok, "mac-ok": ok }).direction, "review-only");
  assert.equal(compareVerdicts({ state: "failure", description: "failed: ci cancelled upstream" }, { "linux-ok": ok, "mac-ok": ok }).direction, "lax");
  assert.equal(compareVerdicts({ state: "success" }, { "linux-ok": bad, "mac-ok": ok }).direction, "strict");
  assert.equal(compareVerdicts({ state: "pending" }, { "linux-ok": ok, "mac-ok": ok }).direction, "undecided");
  assert.equal(compareVerdicts({ state: "success" }, { "linux-ok": ok, "mac-ok": null }).direction, "undecided");
});

// macrevb-1476-4
const okV = { state: "success" }, badV = { state: "failure" };
const both = { "linux-ok": okV, "mac-ok": okV };

test("macrevb-1476-4: a constituent PR's CI failure in a group is CI (lax), a review reason stays review-only", () => {
  for (const d of ["#12: failed: ci cancelled upstream (timed out or stopped; re-run it)", "#12: running: desktop", "#12: waiting for mac-compile at this head", "#12: timed out (queued cap)"])
    assert.equal(compareVerdicts({ state: "failure", description: d }, both).direction, "lax", d);
  assert.equal(compareVerdicts({ state: "failure", description: "#12: VERDICT block (macrevb)" }, both).direction, "review-only");
  assert.equal(compareVerdicts({ state: "failure", description: "#12: tier 2: needs VERDICT (macrev2) merge" }, both).direction, "review-only");
});

test("macrevb-1476-4: one verdict alone is never agreement", () => {
  for (const v of [{ "linux-ok": badV, "mac-ok": null }, { "linux-ok": null, "mac-ok": badV }, { "linux-ok": okV }, { "linux-ok": badV, "mac-ok": { state: "pending" } }])
    assert.equal(compareVerdicts({ state: "failure", description: "group failed: x" }, v).direction, "undecided");
  assert.equal(compareVerdicts({ state: "failure", description: "group failed: x" }, { "linux-ok": badV, "mac-ok": okV }).direction, "same");
});

test("macrevb-1476-4: ready only after ten complete, consecutive agreements", () => {
  const same = () => compareVerdicts({ state: "success" }, both);
  const ten = Array.from({ length: 10 }, same);
  assert.deepEqual(readiness(ten), { consecutiveAgree: 10, enforceAfter: 10, ready: true });
  const ciFail = compareVerdicts({ state: "failure", description: "#3: failed: ci failure" }, both);
  const missing = compareVerdicts({ state: "success" }, { "linux-ok": okV, "mac-ok": null });
  const unobserved = compareVerdicts({ state: "success" }, { "linux-ok": null, "mac-ok": null }); // a queue commit ci-ok never judged
  const review = compareVerdicts({ state: "failure", description: "#3: VERDICT block (macrevb)" }, both);
  for (const odd of [ciFail, missing, unobserved, review]) {
    const seq = [...ten.slice(0, 5), odd, ...ten.slice(0, 5)];
    assert.equal(readiness(seq).ready, false, odd.direction);
    assert.equal(readiness(seq).consecutiveAgree, 5);
  }
});

// macrevb-1476-6: an API error's free text never reaches shared output.
test("macrevb-1476-6: API error bodies stay out of logs, the verdict annotation and the summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-"));
  const MARK = "SECRET-MARKER-7f3a";
  writeFileSync(join(dir, "mock.mjs"), "globalThis.fetch = async () => new Response(" + JSON.stringify(JSON.stringify({ message: MARK })) + ", { status: 403, headers: { 'content-type': 'application/json' } });\n");
  writeFileSync(join(dir, "event.json"), JSON.stringify({ pull_request: { number: 7, user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } } }));
  writeFileSync(join(dir, "summary.md"), "");
  const r = spawnSync(process.execPath, ["--import", join(dir, "mock.mjs"), join(root, "scripts/ci-ok/run.mjs"), "--check", "linux-ok"], {
    encoding: "utf8", timeout: 30000,
    env: { ...process.env, GITHUB_TOKEN: "x", GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: join(dir, "event.json"),
      GITHUB_STEP_SUMMARY: join(dir, "summary.md"), CI_OK_MODE: "" } });
  const summary = readFileSync(join(dir, "summary.md"), "utf8");
  const out = r.stdout + r.stderr;
  assert.match(out, /::notice title=ci-ok verdict::linux-ok pending sha=a{40} mode=shadow: read error: GET \/actions\/runs: HTTP 403/);
  assert.doesNotMatch(out, new RegExp(MARK));
  assert.doesNotMatch(summary, new RegExp(MARK));
  assert.match(summary, /HTTP 403/);
});

// ---- workflow_run re-evaluation (macrevc-1488-1..3): the real runner against a synthetic Git graph and mocked REST ----
function runCiOk(check, eventName, event, routes, { repoDir } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-wr-"));
  const posts = join(dir, "posts.jsonl");
  writeFileSync(posts, "");
  writeFileSync(join(dir, "routes.json"), JSON.stringify(routes));
  writeFileSync(join(dir, "mock.mjs"), `import { appendFileSync, readFileSync } from "node:fs";
const routes = JSON.parse(readFileSync(${JSON.stringify(join(dir, "routes.json"))}, "utf8"));
globalThis.fetch = async (url, opts = {}) => {
  const key = new URL(url).pathname.replace("/repos/${REPO}", "");
  if (opts.method === "POST") { appendFileSync(${JSON.stringify(posts)}, JSON.stringify({ path: key, body: JSON.parse(opts.body) }) + "\\n"); return new Response("{}", { status: 201 }); }
  const r = routes[key] ?? { status: 200, body: { workflow_runs: [], check_runs: [], statuses: [], jobs: [] } };
  return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
};
`);
  writeFileSync(join(dir, "event.json"), JSON.stringify(event));
  writeFileSync(join(dir, "summary.md"), "");
  const r = spawnSync(process.execPath, ["--import", join(dir, "mock.mjs"), join(root, "scripts/ci-ok/run.mjs"), "--check", check, ...(repoDir ? ["--repo-dir", repoDir] : [])], {
    encoding: "utf8", timeout: 60000, cwd: repoDir ?? root,
    env: { ...process.env, GITHUB_TOKEN: "x", GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: join(dir, "event.json"), GITHUB_STEP_SUMMARY: join(dir, "summary.md"), CI_OK_MODE: "" } });
  const published = readFileSync(posts, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { out: r.stdout + r.stderr, published, heads: published.map((p) => p.body.head_sha) };
}
const git = (cwd, ...args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(args.join(" ") + ": " + r.stderr); return r.stdout.trim(); };

test("macrevc-1488-1: a lower queue entry finishing last refreshes the groups above it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-q-"));
  const origin = join(dir, "origin.git"), work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com"); git(work, "config", "user.name", "t");
  const tree = git(work, "hash-object", "-t", "tree", "-w", "--stdin" ) ;
  const commit = (msg, ...parents) => git(work, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", msg);
  const m0 = commit("main"), p1 = commit("pr1", m0), p2 = commit("pr2", m0);
  const q1 = commit("queue 1", m0, p1), q2 = commit("queue 2", q1, p2);
  git(work, "push", "-q", "origin", m0 + ":refs/heads/main");
  const run = (head) => ({ id: 9, name: "ci", path: ".github/workflows/ci.yml", event: "merge_group", head_sha: head, head_branch: "gh-readonly-queue/main/pr-1-" + head, status: "completed", conclusion: "success" });
  const routes = { "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: q2 } }, { object: { sha: q1 } }] } };
  const lower = runCiOk("linux-ok", "workflow_run", { workflow_run: { ...run(q1), event: "merge_group" } }, routes, { repoDir: work });
  assert.deepEqual([...new Set(lower.heads)].sort(), [q1, q2].sort(), lower.out);
  // The group on top has nothing below to refresh.
  const upper = runCiOk("linux-ok", "workflow_run", { workflow_run: { ...run(q2), event: "merge_group" } }, routes, { repoDir: work });
  assert.deepEqual(upper.heads, [q2], upper.out);
});

// AUD-03: the retry-expiry wake (rerun-once.mjs) dispatches ci-ok with one queue commit or one PR; the verdict is published like a workflow_run's.
test("AUD-03: a workflow_dispatch with group_sha judges and publishes that group and the groups above it; pr judges that PR; no input judges nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-d-"));
  const origin = join(dir, "origin.git"), work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com"); git(work, "config", "user.name", "t");
  const tree = git(work, "hash-object", "-t", "tree", "-w", "--stdin");
  const commit = (msg, ...parents) => git(work, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", msg);
  const m0 = commit("main"), p1 = commit("pr1", m0), p2 = commit("pr2", m0);
  const q1 = commit("queue 1", m0, p1), q2 = commit("queue 2", q1, p2);
  git(work, "push", "-q", "origin", m0 + ":refs/heads/main");
  const routes = { "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: q2 } }, { object: { sha: q1 } }] } };
  const d = runCiOk("linux-ok", "workflow_dispatch", { inputs: { group_sha: q1, pr: "" } }, routes, { repoDir: work });
  assert.deepEqual([...new Set(d.heads)].sort(), [q1, q2].sort(), d.out);
  const none = runCiOk("linux-ok", "workflow_dispatch", { inputs: { group_sha: "", pr: "" } }, routes, { repoDir: work });
  assert.deepEqual(none.published, []);
  assert.match(none.out, /judges nothing/);
  // a malformed input is never used as a path or a sha
  const bad = runCiOk("linux-ok", "workflow_dispatch", { inputs: { group_sha: "../x", pr: "7/../8" } }, routes, { repoDir: work });
  assert.deepEqual(bad.published, []);
});

test("macrevc-1488-2: a mac-compile completion refreshes the exact current PR head; a superseded head is skipped", () => {
  const OLD = "b".repeat(40);
  const pr = (sha, state = "open") => ({ number: 7, state, user: ME, head: { sha, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } });
  const wr = (title) => ({ workflow_run: { name: "mac-compile", event: "workflow_run", display_title: title, head_sha: M, head_branch: "main", pull_requests: [] } });
  const files = { "/pulls/7/files": { body: [] } };
  const bySha = runCiOk("mac-ok", "workflow_run", wr("mac-compile " + H), { ...files, ["/commits/" + H + "/pulls"]: { body: [pr(H)] } });
  assert.deepEqual(bySha.heads, [H], bySha.out);
  const byPr = runCiOk("mac-ok", "workflow_run", wr("mac-compile PR #7 @ " + H), { ...files, "/pulls/7": { body: pr(H) } });
  assert.deepEqual(byPr.heads, [H], byPr.out);
  const stale = runCiOk("mac-ok", "workflow_run", wr("mac-compile PR #7 @ " + OLD), { ...files, "/pulls/7": { body: pr(H) } });
  assert.deepEqual(stale.heads, [], stale.out);
  const none = runCiOk("mac-ok", "workflow_run", wr("mac-compile " + OLD), { ["/commits/" + OLD + "/pulls"]: { body: [pr(H)] } });
  assert.deepEqual(none.heads, [], none.out);
});

test("macrevc-1488-3: a read error on a later completion never publishes a pending verdict over the recorded one", () => {
  const prBody = { number: 7, state: "open", user: ME, head: { sha: H, ref: "feature/x", repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } } };
  const event = { workflow_run: { name: "ci", event: "pull_request", head_sha: H, head_branch: "feature/x", pull_requests: [{ number: 7 }] } };
  const routes = { "/pulls/7": { body: prBody }, "/actions/runs": { status: 503, body: {} }, "/pulls/7/files": { body: [] } };
  const failed = runCiOk("linux-ok", "workflow_run", event, routes);
  assert.deepEqual(failed.published, [], failed.out);
  assert.match(failed.out, /::warning title=ci-ok not published::a{40} read error: GET \/actions\/runs: HTTP 503/);
  // Control: a read that succeeds but is undecided is a real evaluation and is published.
  const undecided = runCiOk("linux-ok", "workflow_run", event, { "/pulls/7": { body: prBody }, "/pulls/7/files": { body: [] } });
  assert.equal(undecided.published.length, 1, undecided.out);
});

// macrevb-1500-2: the group dispatch (and every mac-ok pass) must read the newer Jobs record before the timeout rule can fail a stale queued Checks record.
function macJobsReplay(jobOver) {
  const dir = mkdtempSync(join(tmpdir(), "ci-ok-j-"));
  const origin = join(dir, "origin.git"), work = join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.email", "t@example.com"); git(work, "config", "user.name", "t");
  const tree = git(work, "hash-object", "-t", "tree", "-w", "--stdin");
  const commit = (msg, ...parents) => git(work, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", msg);
  const m0 = commit("main"), p1 = commit("pr1", m0), q1 = commit("queue 1", m0, p1);
  git(work, "push", "-q", "origin", m0 + ":refs/heads/main");
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  const desktop = { id: 9, name: "desktop", path: ".github/workflows/desktop.yml", event: "merge_group", head_sha: q1, head_branch: "gh-readonly-queue/main/pr-1-" + q1, head_repository: { full_name: REPO }, status: "in_progress", conclusion: null, run_attempt: 1, check_suite_id: 5, created_at: ago(2), updated_at: ago(1) };
  const routes = {
    "/git/matching-refs/heads/gh-readonly-queue/main/": { body: [{ object: { sha: q1 } }] },
    "/actions/runs": { body: { workflow_runs: [desktop] } },
    ["/commits/" + q1 + "/check-runs"]: { body: { check_runs: [{ id: 55, name: "native", status: "queued", conclusion: null, started_at: ago(172), check_suite: { id: 5 } }] } },
    "/actions/runs/9/jobs": { body: { jobs: [{ id: 55, run_id: 9, name: "native", status: "in_progress", started_at: ago(1), created_at: ago(172), ...jobOver(ago) }] } },
  };
  return runCiOk("mac-ok", "workflow_dispatch", { inputs: { group_sha: q1, pr: "" } }, routes, { repoDir: work });
}
test("macrevb-1500-2: mac-ok reads the desktop Jobs before judging, so a stale queued Checks record is pending, not a timeout failure", () => {
  const r = macJobsReplay(() => ({}));
  assert.ok(r.published.length >= 1, r.out);
  assert.match(r.out, /mac-ok pending/, r.out);
  assert.doesNotMatch(r.out, /timed out|queued cap/, r.out);
});
// The newer Jobs record still decides: a job it shows running past the running cap keeps the failure.
test("macrevb-1500-2: when the newer Jobs record still shows the job past its running cap, mac-ok stays failed", () => {
  const r = macJobsReplay((ago) => ({ started_at: ago(100) }));
  assert.match(r.out, /mac-ok failure/, r.out);
  assert.match(r.out, /running cap: native running 100 min/, r.out);
  // and a job the Jobs record still shows queued past the queued cap fails too
  const q = macJobsReplay((ago) => ({ status: "queued", started_at: ago(172), created_at: ago(172) }));
  assert.match(q.out, /mac-ok failure[\s\S]*queued cap: native queued 172 min/, q.out);
});
