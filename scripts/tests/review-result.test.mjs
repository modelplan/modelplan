// SPDX-License-Identifier: MIT
// #3036: the required result "review" (scripts/pr-review/result.mjs) on real git history and a fake GitHub, plus the shape of its job.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishReview } from "../pr-review/result.mjs";
import { evaluatePr, parseDesignConf } from "../merge-gates/rules.mjs";
import { PR_REVIEW_PATH, reviewResultProblems, workflowProblems } from "../workflow-policy.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = "modelplan/modelplan";
const OWNER = { login: "guanbear", id: 11829005, type: "User" };
const REVIEWER = { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" };
const GATES = { login: "modelplan-gates[bot]", id: 364911924, type: "Bot" };
const OTHER = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
const CODE = "cli/internal/render/sum.go", SENSITIVE = "scripts/merge-gates/rules.mjs", VISUAL = "desktop/cockpit/web/theme.css";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();

// A world of pull requests on one main. `on(path, n)` runs before the n-th read of a path, so a test can change GitHub in between.
function world(t, prs = { 7: [CODE] }) {
  const dir = mkdtempSync(join(tmpdir(), "review-result-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, "origin"), cwd = join(dir, "clone");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  const put = (path, text) => { mkdirSync(dirname(join(origin, path)), { recursive: true }); writeFileSync(join(origin, path), text); };
  const commit = (path, text, message) => { put(path, text); git(origin, "add", "-A"); git(origin, "commit", "-q", "-m", message); return git(origin, "rev-parse", "HEAD"); };
  const base = commit("README.md", "main\n", "base");
  const w = { origin, cwd, base, prs: {}, comments: {}, reviews: {}, files: {}, statuses: {}, refs: [], unsigned: new Set(), publisher: GATES, writes: [], posts: [], reads: new Map(), on: () => {} };
  for (const [n, paths] of Object.entries(prs)) {
    git(origin, "checkout", "-q", "-b", `pr${n}`, base);
    let sha;
    for (const path of paths) sha = commit(path, `change ${n}\n`, `pr ${n}`);
    w.prs[n] = { number: Number(n), state: "open", draft: false, title: `change ${n}`, body: "", labels: [], user: OWNER, changed_files: paths.length, merged_at: null,
      head: { sha, ref: `pr${n}`, repo: { full_name: REPO } }, base: { sha: base, ref: "main", repo: { full_name: REPO } } };
    w.files[n] = paths.map((filename) => ({ filename, status: "added", patch: `@@ -0,0 +1 @@\n+change ${n}` }));
    w.comments[n] = []; w.reviews[n] = [];
  }
  git(origin, "checkout", "-q", "main");
  git(dir, "clone", "-q", origin, cwd);
  let clock = 0;
  const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString();
  w.head = (n) => w.prs[n].head.sha;
  w.comment = (n, body, user = OWNER) => w.comments[n].push({ id: ++clock, user, body, created_at: at() });
  w.verdict = (n, lane = "macrev2", verdict = "merge", sha = w.head(n)) => w.comment(n, `VERDICT: ${verdict} @ ${sha} (${lane})`);
  w.native = (n, state = "APPROVED") => w.reviews[n].push({ id: ++clock, user: REVIEWER, state, commit_id: w.head(n), submitted_at: at(), body: `REVIEWER-APP: ${state === "APPROVED" ? "merge" : "block"} @ ${w.head(n)} (ghsol)` });
  w.design = (n, verdict = "pass", sha = w.head(n)) => w.comment(n, `## Design-conformance review\n\nEVIDENCE: before and after\nDESIGN: ${verdict} @ ${sha}`);
  w.status = (sha, state, creator = GATES, context = "review") => (w.statuses[sha] ??= []).unshift({ id: ++clock, context, state, description: "earlier", creator });
  w.push = (n) => { git(origin, "checkout", "-q", `pr${n}`); w.prs[n].head = { ...w.prs[n].head, sha: commit(CODE, `more ${++clock}\n`, "push") }; git(origin, "checkout", "-q", "main"); };
  // The queue's merge commit of the given pull requests, with its queue branch.
  w.queue = (...ns) => {
    git(origin, "checkout", "-q", "--detach", "main");
    for (const n of ns) git(origin, "merge", "-q", "--no-ff", "-m", `queue ${n}`, `pr${n}`);
    const sha = git(origin, "rev-parse", "HEAD"), ref = `refs/heads/gh-readonly-queue/main/pr-${ns.at(-1)}-${base}`;
    git(origin, "update-ref", ref, sha);
    git(origin, "checkout", "-q", "main");
    w.refs.push({ ref, object: { sha } });
    return sha;
  };
  const answer = (path) => {
    let m;
    if ((m = /^\/pulls\/(\d+)$/.exec(path))) return w.prs[m[1]];
    if ((m = /^\/pulls\/(\d+)\/files$/.exec(path))) return w.files[m[1]];
    if ((m = /^\/pulls\/(\d+)\/reviews$/.exec(path))) return w.reviews[m[1]];
    if ((m = /^\/issues\/(\d+)\/comments$/.exec(path))) return w.comments[m[1]];
    if ((m = /^\/commits\/(\w+)\/statuses$/.exec(path))) return w.statuses[m[1]] ?? [];
    if ((m = /^\/commits\/(\w+)\/pulls$/.exec(path))) return Object.values(w.prs).filter((p) => p.head.sha === m[1]);
    if ((m = /^\/commits\/(\w+)$/.exec(path))) return { commit: { verification: { verified: !w.unsigned.has(m[1]) } } };
    if (path === "/git/matching-refs/heads/gh-readonly-queue/main/") return w.refs;
    throw new Error(`unexpected read ${path}`);
  };
  const get = async (path) => { const n = (w.reads.get(path) ?? 0) + 1; w.reads.set(path, n); w.on(path, n); return structuredClone(answer(path)); };
  w.gh = { get, all: get, pages: async (path) => ({ items: await get(path), complete: true }),
    post: async (path, body) => {
      w.posts.push(path);
      const sha = /^\/statuses\/(\w+)$/.exec(path)?.[1];
      assert.ok(sha, `only commit statuses are written, not ${path}`);
      const status = { id: ++clock, ...body, creator: w.publisher };
      (w.statuses[sha] ??= []).unshift(status);
      w.writes.push({ sha, state: body.state, why: body.description });
      w.wrote?.(body.state);
      return status;
    } };
  w.run = (env) => { w.reads.clear(); return publishReview({ gh: w.gh, repo: REPO, cwd, env: { GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "1", ...env }, log: () => {} }); };
  w.now = (sha) => (w.statuses[sha] ?? []).find((s) => s.context === "review")?.state;
  return w;
}

test("a review at the head passes, an unreviewed head waits, and an identical result is not written twice", async (t) => {
  const w = world(t);
  assert.equal(await w.run({ PR: "7" }), "pending");
  w.native(7);
  assert.equal(await w.run({ PR: "7" }), "success");
  assert.equal(await w.run({ PR: "7" }), "success");
  assert.deepEqual(w.writes.map((x) => [x.sha, x.state]), [[w.head(7), "pending"], [w.head(7), "success"]]);
});

test("stale approval: a review of an older commit says nothing about the new head", async (t) => {
  const w = world(t);
  w.native(7); w.verdict(7);
  const old = w.head(7);
  assert.equal(await w.run({ PR: "7" }), "success");
  w.push(7);
  assert.equal(await w.run({ PR: "7" }), "pending");
  assert.equal(w.now(w.head(7)), "pending");
  assert.equal(w.now(old), "success", "the old commit is not the pull request's head any more");
});

test("withdrawn review: the same commit turns red, stays red, and passes again only on a new review", async (t) => {
  const withdrawals = {
    "dismissed native review": (w) => { w.reviews[7][0].state = "DISMISSED"; },
    "native change request": (w) => w.native(7, "CHANGES_REQUESTED"),
    "block verdict": (w) => w.verdict(7, "macrev2", "block"),
    "return to draft": (w) => { w.prs[7].draft = true; },
  };
  for (const [name, withdraw] of Object.entries(withdrawals)) {
    const w = world(t);
    w.native(7);
    assert.equal(await w.run({ PR: "7" }), "success");
    withdraw(w);
    for (let i = 0; i < 2; i++) { assert.equal(await w.run({ PR: "7" }), "failure", name); assert.equal(w.now(w.head(7)), "failure", name); }
  }
  const w = world(t);
  w.verdict(7);
  assert.equal(await w.run({ PR: "7" }), "success");
  w.comments[7] = [];
  assert.equal(await w.run({ PR: "7" }), "failure", "a deleted verdict comment");
  assert.match(w.writes.at(-1).why, /^withdrawn: /);
  w.verdict(7);
  assert.equal(await w.run({ PR: "7" }), "success");
});

test("a withdrawal also turns every live merge group with the pull request red, and no other", async (t) => {
  const w = world(t, { 7: [CODE], 8: ["cli/internal/render/other.go"], 9: ["cli/internal/render/third.go"] });
  for (const n of [7, 8, 9]) w.verdict(n);
  assert.equal(await w.run({ PR: "7" }), "success");
  const both = w.queue(7, 8), other = w.queue(9);
  for (const sha of [both, other]) assert.equal(await w.run({ GROUP_SHA: sha }), "success");
  w.comments[7] = [];
  assert.equal(await w.run({ PR: "7" }), "failure");
  assert.equal(w.now(both), "failure");
  assert.equal(w.now(other), "success");
});

test("a run that started on older evidence never publishes it", async (t) => {
  // Withdrawn after the decision was read and before it is written.
  let w = world(t);
  w.verdict(7);
  w.on = (path, n) => { if (path === "/pulls/7/files" && n === 1) w.comments[7] = []; };
  assert.equal(await w.run({ PR: "7" }), "pending");
  assert.ok(!w.writes.some((x) => x.state === "success"));
  // Withdrawn while the pass is being written.
  w = world(t);
  w.verdict(7);
  w.wrote = (state) => { if (state === "success") w.comments[7] = []; };
  assert.equal(await w.run({ PR: "7" }), "failure");
  assert.equal(w.now(w.head(7)), "failure");
  // The head moves during the evaluation: the old commit does not pass and the new one gets nothing from this run.
  w = world(t);
  w.verdict(7);
  const old = w.head(7);
  w.on = (path, n) => { if (path === "/pulls/7/files" && n === 1) w.push(7); };
  assert.equal(await w.run({ PR: "7" }), "failure");
  assert.equal(w.now(old), "failure");
  assert.equal(w.now(w.head(7)), undefined);
  // Evidence that never settles ends red, not green.
  w = world(t);
  w.verdict(7);
  w.on = (path) => { if (path === "/pulls/7/files") w.comment(7, "note"); };
  assert.equal(await w.run({ PR: "7" }), "failure");
  assert.ok(!w.writes.some((x) => x.state === "success"));
});

test("out-of-order runs: a late run for an approval reads the withdrawal that came after it", async (t) => {
  const w = world(t);
  w.native(7);
  w.reviews[7][0].state = "DISMISSED";
  w.status(w.head(7), "success");
  assert.equal(await w.run({ PR: "7" }), "failure", "the run of the withdrawal");
  assert.equal(await w.run({ PR: "7" }), "failure", "the late run of the approval");
  assert.equal(w.writes.length, 1);
});

test("wrong App: another publisher's status is no evidence, and a foreign write is an error", async (t) => {
  const w = world(t);
  w.status(w.head(7), "success", OTHER);
  assert.equal(await w.run({ PR: "7" }), "pending", "a foreign success is not an earlier pass");
  w.verdict(7);
  assert.equal(await w.run({ PR: "7" }), "success");
  w.status(w.head(7), "success", OTHER);
  await w.run({ PR: "7" });
  assert.equal(w.statuses[w.head(7)][0].creator.id, GATES.id, "the App's own status is written over a foreign one");
  w.publisher = OTHER;
  w.comments[7] = [];
  await assert.rejects(w.run({ PR: "7" }), /not published by the gates App/);
});

test("sensitive path: only a counting Sol review admits it, in the same job", async (t) => {
  const w = world(t, { 7: [CODE], 8: [SENSITIVE] });
  w.verdict(7, "ghglm"); w.verdict(8, "ghglm");
  assert.equal(await w.run({ PR: "7" }), "success", "an ordinary head passes on this lane");
  assert.equal(await w.run({ PR: "8" }), "pending", "a sensitive one does not");
  w.verdict(8, "macrev2");
  assert.equal(await w.run({ PR: "8" }), "success");
});

test("fork and untrusted author: an approval never admits them", async (t) => {
  const w = world(t, { 7: [CODE], 8: [CODE] });
  w.verdict(7); w.verdict(8);
  w.prs[7].head.repo = { full_name: "someone/modelplan" };
  w.prs[8].user = { login: "someone", id: 1, type: "User" };
  for (const n of ["7", "8"]) {
    assert.equal(await w.run({ PR: n }), "failure");
    assert.match(w.writes.at(-1).why, /not a trusted same-repository PR/);
  }
});

test("visual pull request: the exact-head design receipt decides, and its withdrawal turns the commit red", async (t) => {
  const w = world(t, { 7: [VISUAL] });
  w.verdict(7);
  assert.equal(await w.run({ PR: "7" }), "failure");
  assert.match(w.writes.at(-1).why, /^DESIGN missing/);
  w.design(7, "pass", w.base);
  assert.equal(await w.run({ PR: "7" }), "failure", "a receipt for another commit");
  w.design(7);
  assert.equal(await w.run({ PR: "7" }), "success");
  w.comments[7].pop();
  assert.equal(await w.run({ PR: "7" }), "failure", "a deleted receipt");
  w.design(7); w.design(7, "fail");
  assert.equal(await w.run({ PR: "7" }), "failure", "a failed receipt");
});

test("merge group: every member is judged again at its queued head", async (t) => {
  const w = world(t, { 7: [CODE], 8: ["cli/internal/render/other.go"] });
  w.verdict(7); w.verdict(8);
  const group = w.queue(7, 8);
  assert.equal(await w.run({ GROUP_SHA: group }), "success");
  w.unsigned.add(group);
  assert.equal(await w.run({ GROUP_SHA: group }), "failure", "not signed by GitHub");
  w.unsigned.clear();
  w.prs[8].draft = true;
  assert.equal(await w.run({ GROUP_SHA: group }), "failure", "a held member");
  assert.match(w.writes.at(-1).why, /^#8: /);
  w.prs[8].draft = false;
  w.push(7);
  assert.equal(await w.run({ GROUP_SHA: group }), "failure", "a member with a newer head");
});

test("merge group: a commit whose tree is not the clean merge of its parents fails", async (t) => {
  const w = world(t);
  w.verdict(7);
  const clean = w.queue(7);
  git(w.origin, "checkout", "-q", "--detach", clean);
  writeFileSync(join(w.origin, "extra"), "x");
  git(w.origin, "add", "extra");
  git(w.origin, "commit", "-q", "--amend", "--no-edit");
  const edited = git(w.origin, "rev-parse", "HEAD");
  git(w.origin, "update-ref", "refs/heads/edited", edited);
  assert.equal(await w.run({ GROUP_SHA: edited }), "failure");
});

test("manual removal from the queue: a run writes a commit status and nothing that could queue the pull request again", async (t) => {
  const w = world(t);
  w.verdict(7);
  const group = w.queue(7);
  w.refs = [];
  await w.run({ GROUP_SHA: group });
  await w.run({ PR: "7" });
  assert.ok(w.posts.length && w.posts.every((p) => p.startsWith("/statuses/")));
  const source = readFileSync(join(root, "scripts/pr-review/result.mjs"), "utf8");
  assert.doesNotMatch(source, /graphql|enqueue|AutoMerge|\/merge["'`]/);
});

test("a merged pull request and a commit on main get no result, and an unreadable read publishes nothing", async (t) => {
  const w = world(t);
  assert.equal(await w.run({ GROUP_SHA: w.base }), null);
  w.gh.pages = async () => ({ items: [], complete: false });
  await assert.rejects(w.run({ PR: "7" }), /incomplete/);
  w.prs[7].merged_at = "2026-01-01T00:00:00Z";
  assert.equal(await w.run({ PR: "7" }), null);
  assert.equal(w.writes.length, 0);
});

test("reviewOnly leaves the checks out; without it the same native head still waits for mac-compile", () => {
  const sha = "a".repeat(40);
  const pr = { number: 7, state: "open", draft: false, title: "t", body: "", labels: [], user: OWNER, head: { sha, ref: "b", repo: { full_name: REPO } }, base: { sha, ref: "main", repo: { full_name: REPO } } };
  const input = { pr, items: [{ kind: "comment", user: OWNER, body: `VERDICT: merge @ ${sha} (macrev2)`, at: "1" }], files: [{ filename: "desktop/native/ModelPlanEngineStore/Sources/Store.swift" }], runs: [], statuses: [], conf: parseDesignConf("") };
  assert.equal(evaluatePr({ ...input, reviewOnly: true }).state, "success");
  assert.equal(evaluatePr(input).state, "pending");
});

test("the publish job: off by default, main only, main's code only, and the App key in one pinned step", () => {
  const text = readFileSync(join(root, PR_REVIEW_PATH), "utf8");
  assert.deepEqual(workflowProblems(text, PR_REVIEW_PATH), []);
  // Preparation only: the triggers are the ones the file had before.
  const on = text.slice(text.indexOf("\non:\n"), text.indexOf("\npermissions:"));
  assert.deepEqual([...on.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ["workflow_run", "workflow_dispatch"]);
  assert.match(on, /^ {4}workflows: \[ci\]$/m);
  const at = text.indexOf("  publish:\n"), job = text.slice(at);
  const change = (from, to) => { assert.ok(job.includes(from), from); return text.slice(0, at) + job.replace(from, to); };
  const mutants = {
    "no switch": change("vars.REVIEW_RESULT_MODE == 'on' && ", ""),
    "any branch": change(" && github.ref == 'refs/heads/main'", ""),
    "a switch that is only an alternative": change("vars.REVIEW_RESULT_MODE == 'on' &&", "vars.REVIEW_RESULT_MODE == 'on' ||"),
    "proposed code": change("ref: main", "ref: ${{ github.event.workflow_run.head_sha }}"),
    "another command": change("node scripts/pr-review/result.mjs", "node other.mjs"),
    "a second command": text + "      - run: npm test\n",
    "a moved action": change("create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc", "create-github-app-token@v3"),
    "a fallback identity": change("steps.gates_app.outputs.token }}", "steps.gates_app.outputs.token || github.token }}"),
    "the key in a command": change("          PR: ", "          KEY: ${{ secrets.GATES_APP_PRIVATE_KEY }}\n          PR: "),
    "the key in another job": text.replace("      MODEL: gpt-6.1-terra", "      MODEL: ${{ secrets.GATES_APP_PRIVATE_KEY }}"),
    "no job": text.slice(0, at),
  };
  for (const [name, mutant] of Object.entries(mutants)) assert.ok(reviewResultProblems(mutant).length, name);
});
