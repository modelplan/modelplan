// SPDX-License-Identifier: MIT
// #2779: the connector review of a finished draft is requested by program, once per head, and a cleanly reviewed draft is
// marked ready only when nothing else is open. The fake API keeps state, so a second pass sees what the first one wrote.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { DEADLINE_MS, draftOne, draftPass, draftStep, readDraft, reportLine } from "../pr-review/drafts.mjs";
import { CODEX_BOT, requestBody } from "../merge-gates/codex.mjs";
import { TRUSTED } from "../merge-gates/rules.mjs";
import { codexLoopProblems } from "../workflow-policy.mjs";

const REPO = "modelplan/modelplan", A = "a".repeat(40), B = "b".repeat(40), BRANCH = "claude/tool-fix-2700";
const ME = { login: TRUSTED.login, id: TRUSTED.id, type: "User" }, BOT = { login: CODEX_BOT.login, id: CODEX_BOT.id, type: "Bot" };
const T0 = Date.parse("2026-12-22T10:00:00Z"), MIN = 60_000, iso = (min) => new Date(T0 + min * MIN).toISOString();

// A complete draft: head at minute 0, ci green at 10, the attempt's end record at 12, the clock at 20.
function world(over = {}) {
  const w = { id: 100, now: 20, limit: "5", ready: 1, issueBody: "Fix the tool.", files: [{ filename: "cli/internal/tool.go", patch: "+x" }], statuses: [], comments: [], reviews: [], reviewComments: [], threads: [], writes: [], ...over };
  w.pr = { number: 7, node_id: "PR_7", state: "open", draft: true, mergeable: true, user: ME, labels: [], body: "Summary\n\nVisual-change: none", changed_files: w.files?.length ?? 1, updated_at: iso(12),
    head: { sha: A, ref: BRANCH, repo: { full_name: REPO } }, base: { ref: "main", repo: { full_name: REPO } }, ...over.pr };
  w.say = (body, min, user = ME) => { const c = { id: w.id++, user, body, created_at: iso(min), updated_at: iso(min) }; w.comments.push(c); return c; };
  w.run = (file, sha, min, conclusion = "success", status = "completed") => ({ id: w.id++, workflow_id: file, path: `.github/workflows/${file}`, event: "pull_request", head_sha: sha, head_branch: BRANCH, head_repository: { full_name: REPO }, pull_requests: [{ number: 7 }], status, conclusion, created_at: iso(min), updated_at: iso(min + 10) });
  w.end = (sha, min, state = "DONE", turn = "1.1", branch = BRANCH) => w.ends.push({ id: w.id++, user: ME, created_at: iso(min), body: `CLOUD-END key=2700 turn=${turn} branch=${branch} sha=${sha} state=${state}\nDone.` });
  w.runs = [w.run("ci.yml", A, 0), w.run("desktop.yml", A, 0, "skipped")];
  w.ends = []; w.end(A, 12);
  w.review = (sha = A, min = 15, { status = "completed", unresolved = false } = {}) => w.say("<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 " + JSON.stringify({ code_review: { commit_sha: sha, has_any_findings: unresolved, has_unresolved_findings: unresolved, status } }) + " -->", min, BOT);
  w.finding = (sev, resolved = false) => { const id = w.id++; w.reviewComments.push({ id, user: BOT, in_reply_to_id: null, original_commit_id: A, body: `[${sev}] Something` }); w.threads.push({ id: "T" + id, isOutdated: false, isResolved: resolved, resolvedBy: null, comments: { nodes: [{ databaseId: id }] } }); };
  w.push = (sha, min) => { w.pr.head.sha = sha; w.runs = [w.run("ci.yml", sha, min)]; w.end(sha, min + 11, "DONE", "2.1"); w.now = min + 20; };
  const list = (path) => {
    if (path.startsWith("/pulls?")) return [w.pr, ...Array.from({ length: w.ready }, (_, i) => ({ number: 900 + i, draft: false }))];
    if (path === "/issues/7/comments") return w.comments;
    if (path === "/issues/2700/comments") return w.ends;
    if (path.startsWith("/actions/runs?")) return w.runs.filter((r) => path.includes(r.head_sha));
    if (path === "/pulls/7/reviews") return w.reviews;
    if (path === "/pulls/7/comments") return w.reviewComments;
    if (path === "/pulls/7/files") return w.files;
    throw new Error("unexpected list " + path);
  };
  w.gh = {
    get: async (path) => { w.onGet?.(path); if (path === "/pulls/7") return structuredClone(w.pr); if (path === "/issues/2700") return { body: w.issueBody }; if (path.includes("/status")) return { statuses: w.statuses }; throw new Error("unexpected get " + path); },
    all: async (path) => structuredClone(list(path)),
    post: async (path, { body }, opts) => { assert.equal(path, "/issues/7/comments"); assert.equal(opts?.retry, false, "a write is never retried blindly"); w.writes.push(body); w.say(body, w.now); },
    graphql: async (q, v) => {
      if (q.startsWith("query")) { if (w.threadsFail) throw new Error("no threads"); return { repository: { pullRequest: { reviewThreads: { totalCount: w.threads.length, pageInfo: { hasNextPage: false }, nodes: w.threads } } } }; }
      if (w.refuse) throw new Error("Resource not accessible");
      assert.deepEqual(v, { id: "PR_7" }); w.writes.push("READY"); w.pr.draft = false;
      return { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } };
    },
  };
  w.pass = (mode = "on", opts = {}) => draftPass({ gh: w.gh, repo: REPO, mode, readyLimit: w.limit, now: T0 + w.now * MIN, ...opts });
  w.step = async () => draftStep(await readDraft({ gh: w.gh, repo: REPO, n: 7, readyLimit: w.limit, now: T0 + w.now * MIN }));
  return w;
}
const kept = async (w, what) => { await w.pass(); assert.deepEqual(w.writes, [], what); };

test("#2779 a complete draft gets exactly one request with requestBody(head); a new head gets one more", async () => {
  const w = world();
  await w.pass(); await w.pass();
  assert.deepEqual(w.writes, [requestBody(A)]);
  w.push(B, 30);
  await w.pass(); await w.pass();
  assert.deepEqual(w.writes, [requestBody(A), requestBody(B)]);
});

test("#2779 a request by hand or a review already at the head counts as the request; an older head's does not", async () => {
  const byHand = world(); byHand.say("@codex review", 14);
  await kept(byHand, "by hand");
  const reviewing = world(); reviewing.review(A, 14, { status: "in_progress" });
  await kept(reviewing, "review running");
  const old = world(); old.say("@codex review", -5); old.review(B, -2);
  await old.pass();
  assert.deepEqual(old.writes, [requestBody(A)]);
  const stranger = world(); stranger.say(requestBody(A), 14, { login: "x", id: 1, type: "User" });
  await stranger.pass();
  assert.deepEqual(stranger.writes, [requestBody(A)], "a stranger's comment suppresses nothing");
});

test("#2779 a held or conflicting draft, open checks and foreign pull requests never get a request or a report", async () => {
  for (const name of ["hold", "overlap", "parked", "later"]) await kept(world({ now: 500, pr: { labels: [{ name }] } }), name);
  await kept(world({ now: 500, pr: { mergeable: false } }), "conflict");
  const clash = await readDraft({ gh: world().gh, repo: REPO, n: 7, readyLimit: "5", now: T0 + 500 * MIN });
  assert.equal(draftStep(clash).action, "request");
  assert.equal(draftStep({ ...clash, pr: { ...clash.pr, mergeable: false } }).action, "none", "conflict decided without the reader's early exit");
  await kept(world({ now: 500, pr: { draft: false } }), "ready already");
  await kept(world({ now: 500, pr: { user: { login: "x", id: 1 } } }), "stranger");
  for (const [conclusion, status] of [["failure", "completed"], ["cancelled", "completed"], [null, "in_progress"]]) {
    const w = world({ now: 500 }); w.runs.push(w.run("repo-checks.yml", A, 2, conclusion, status));
    await kept(w, String(conclusion ?? status));
  }
  const noCi = world({ now: 500 }); noCi.runs.shift(); await kept(noCi, "no ci run");
  await kept(world({ now: 500, statuses: [{ context: "mac-compile", state: "failure" }] }), "red status");
  const unknown = world({ pr: { mergeable: null } }); await kept(unknown, "mergeability unknown");
});

test("#2779 no request while a cloud attempt can be running: only an end record for this exact head counts", async () => {
  const cases = {
    "no record": (w) => { w.ends = []; },
    "record of an older head": (w) => { w.ends = []; w.end(B, 5); },
    "newer blocked turn": (w) => w.end(A, 13, "BLOCKED", "2.1"),
    "newer turn without a push": (w) => w.end("none", 13, "DONE", "2.1"),
    "another branch": (w) => { w.ends = []; w.end(A, 12, "DONE", "1.1", BRANCH + "-r2"); },
    "a stranger's record": (w) => { w.ends[0].user = { login: "x", id: 1 }; },
  };
  for (const [what, change] of Object.entries(cases)) {
    const w = world(); change(w);
    await kept(w, what);
    w.now = 80; await w.pass(); await w.pass();
    assert.equal(w.writes.length, 1, what);
    assert.ok(w.writes[0].startsWith(reportLine("request", A) + "\n"), what);
  }
});

test("#2779 a clean review at the head and no other condition marks the draft ready, within the limit", async () => {
  const w = world(); w.review();
  await w.pass(); await w.pass();
  assert.deepEqual(w.writes, ["READY"]);
  for (const over of [{ ready: 5 }, { ready: 6 }, { limit: "" }, { limit: undefined }, { limit: "many" }, { limit: "0" }]) {
    const x = world(over); x.review();
    if ("limit" in over && over.limit === undefined) x.limit = undefined;
    await kept(x, JSON.stringify(over));
  }
});

test("#2779 a review with open findings, of an older head or with unreadable threads is not ready", async () => {
  for (const sev of ["P0", "P1", "P2", "P3"]) { const w = world({ now: 500 }); w.review(A, 15, { unresolved: true }); w.finding(sev); await kept(w, sev); }
  const old = world(); old.say(requestBody(A), 13); old.review(B); await kept(old, "older head");
  const blind = world({ threadsFail: true }); blind.review(); await kept(blind, "threads unreadable");
  const block = world(); block.review(); block.say(`VERDICT: block @ ${A} (macrev2)`, 16); await kept(block, "blocking verdict");
  const changes = world(); changes.review(); changes.reviews.push({ user: { id: 5 }, state: "CHANGES_REQUESTED", submitted_at: iso(16) }); await kept(changes, "changes requested");
});

test("#2779 designer and architecture passes stay conditions; only a machine-readable pass at this head satisfies them", async () => {
  const design = { files: [{ filename: "desktop/cockpit/src/main.ts", patch: "+x" }] }, gate = { files: [{ filename: "scripts/pr-review/post.mjs", patch: "+x" }] };
  const D = (sha) => `Design-conformance review\n\nDESIGN: pass @ ${sha}`, V = (sha) => `VERDICT: merge @ ${sha} (astra)`;
  for (const [over, pass] of [[design, D], [{ pr: { body: "Visual-change: deck" } }, D], [gate, V], [{ pr: { body: "Process change: yes" } }, V], [{ issueBody: "Process change: yes, one architecture review." }, V]]) {
    const none = world(over); none.review(); await kept(none, "no pass");
    const old = world(over); old.review(); old.say(pass(B), 16); await kept(old, "pass at another head");
    const prose = world(over); prose.review(); prose.say(`Review of head ${A.slice(0, 10)}: approved`, 16); await kept(prose, "prose");
    const ok = world(over); ok.review(); ok.say(pass(A), 16); await ok.pass();
    assert.deepEqual(ok.writes, ["READY"], JSON.stringify(over));
  }
  await kept((() => { const w = world({ pr: { changed_files: 2 } }); w.review(); return w; })(), "incomplete file list");
  for (const body of ["Draft until the owner confirms.", "Do not merge yet.", "Depends on #12."]) { const w = world({ pr: { body } }); w.review(); await kept(w, body); }
});

test("#2779 every step is reported once per head after 60 minutes, not before", async () => {
  const review = world({ now: 14 }); review.say(requestBody(A), 14);
  review.now = 14 + 59; await kept(review, "59 minutes");
  review.now = 14 + 60; await review.pass(); await review.pass();
  assert.equal(review.writes.length, 1); assert.ok(review.writes[0].startsWith(reportLine("review", A) + "\n"));
  const ready = world({ ready: 5 }); ready.review(A, 15);
  ready.now = 15 + 59; await kept(ready, "59 minutes");
  ready.now = 15 + 60; await ready.pass(); await ready.pass();
  assert.equal(ready.writes.length, 1); assert.match(ready.writes[0], /^DRAFT-OVERDUE: ready @ a{40}\n[\s\S]*limit of ready pull requests is reached \(5 of 5\)/);
  ready.ready = 1; await ready.pass();
  assert.equal(ready.writes.at(-1), "READY", "a report does not stop the step once it becomes possible");
  assert.equal(DEADLINE_MS, 60 * MIN);
});

test("#2779 GitHub refusing to mark ready is a failed pass, and is reported when overdue", async () => {
  const w = world({ refuse: true }); w.review();
  assert.equal(await w.pass(), 1); assert.deepEqual(w.writes, []);
  w.now = 80; assert.equal(await w.pass(), 1); assert.equal(await w.pass(), 1);
  assert.equal(w.writes.length, 1); assert.match(w.writes[0], /^DRAFT-OVERDUE: ready @/);
});

test("#2779 state is read again right before the write: a push, hold or request in between stops it", async () => {
  const none = [], other = [requestBody(B)];
  for (const [change, expected] of [[(w) => w.push(B, 1), other], [(w) => w.pr.labels.push({ name: "hold" }), none], [(w) => w.say("@codex review", 19), none], [(w) => { w.pr.mergeable = false; }, none]]) {
    const w = world(); let reads = 0;
    w.onGet = (path) => { if (path === "/pulls/7" && ++reads === 2) change(w); };
    await draftOne({ gh: w.gh, repo: REPO, n: 7, mode: "on", readyLimit: "5", now: T0 + 20 * MIN });
    assert.deepEqual(w.writes, expected, String(change));
  }
});

test("#2779 shadow and off write nothing; an event pass leaves drafts without a recent change to the sweep", async () => {
  const w = world();
  assert.equal((await w.step()).action, "request");
  await w.pass("shadow"); await w.pass("off");
  assert.deepEqual(w.writes, []);
  w.now = 12 + 181; await w.pass("on", { recentOnly: true }); assert.deepEqual(w.writes, []);
  await w.pass("on"); assert.deepEqual(w.writes, [requestBody(A)]);
});

test("#2779 codex-loop.yml: a successful pull request ci run starts one serialized drafts entry, with the same permissions and secrets", () => {
  const root = new URL("../..", import.meta.url).pathname, wf = readFileSync(root + ".github/workflows/codex-loop.yml", "utf8");
  assert.deepEqual(codexLoopProblems(wf), []);
  assert.match(wf, /workflows: \[merge-gates probe, ci\]/);
  assert.match(wf, /workflow_run\.name == 'ci' && github\.event\.workflow_run\.event == 'pull_request' &&\n\s+github\.event\.workflow_run\.conclusion == 'success' &&\n\s+github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.equal(wf.match(/group: codex-loop-pr-\$\{\{ matrix\.pr \}\}\n\s+cancel-in-progress: false/g).length, 2);
  assert.equal(wf.match(/READY_PR_LIMIT: \$\{\{ vars\.READY_PR_LIMIT \}\}/g).length, 2);
  const list = spawnSync(process.execPath, [root + "scripts/pr-review/codex-loop-run.mjs", "--list"], { env: { PATH: process.env.PATH, CODEX_LOOP_MODE: "on", GITHUB_REPOSITORY: REPO, PR_INPUT: "drafts" }, encoding: "utf8" });
  assert.match(list.stdout, /PRs: \["drafts"\]/);
});
