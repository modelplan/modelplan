// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { appReviewSelected, connectorDecision } from "../pr-review/app.mjs";
import { translate } from "../pr-review/translator.mjs";
import { CODEX_BOT, requestBody } from "../merge-gates/codex.mjs";
import { REVIEWER_APP, TRUSTED } from "../merge-gates/rules.mjs";
import { reviewerCredentialProblems } from "../workflow-policy.mjs";
import { readFileSync } from "node:fs";

const head = "a".repeat(40), old = "b".repeat(40), repo = "modelplan/modelplan";
const at = "2026-12-19T17:00:00Z";
const summary = (sha = head, status = "completed", unresolved = false) => ({ user: CODEX_BOT, created_at: at, body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status, has_any_findings: unresolved, has_unresolved_findings: unresolved } })} -->` });
const finding = (severity) => ({ id: 123, user: CODEX_BOT, original_commit_id: head, body: `[${severity}] finding` });
const thread = (resolved = false) => ({ firstCommentId: 123, resolved });
const decide = (overrides = {}) => connectorDecision({ head, comments: [summary()], reviewComments: [], threads: [], ...overrides });

test("translator decision table and connector identity", () => {
  assert.equal(decide().event, "APPROVE");
  for (const severity of ["P0", "P1", "P2", "P3"]) {
    const evidence = { comments: [summary(head, "completed", true)], reviewComments: [finding(severity)], threads: [thread()] };
    assert.equal(decide(evidence).event, ["P0", "P1"].includes(severity) ? "REQUEST_CHANGES" : "APPROVE");
    assert.equal(decide({ ...evidence, threads: [thread(true)] }).event, "APPROVE");
  }
  for (const evidence of [{ comments: [] }, { comments: [summary(old)] }, { comments: [summary(head, "running")], reviewComments: [finding("P1")], threads: [thread()] }, { comments: [{ ...summary(), user: { ...CODEX_BOT, id: 1 } }] }, { comments: [{ ...summary(), body: "<!-- codex-pull-request-review-summary --> invalid" }] }, { threads: null }, { comments: [summary(head, "completed", true)] }, { reviewComments: [finding("P1")] }, { reviewComments: [finding("unknown")], threads: [thread()] }]) {
    assert.equal(decide(evidence), null);
  }
});

test("unresolved summary requires readable current-head findings before approval", () => {
  const comments = [summary(head, "completed", true)];
  const older = { ...finding("P1"), original_commit_id: old };
  assert.equal(decide({ comments, reviewComments: [older], threads: [thread(true)] }), null);
  assert.equal(decide({ comments, reviewComments: [older], threads: [{ ...thread(true), outdated: true }] }), null);
  assert.equal(decide({ comments, reviewComments: [finding("P2")], threads: [thread(), { firstCommentId: 456, resolved: false }] }), null, "a missing root may conceal another finding");
  assert.equal(decide({ comments, reviewComments: [finding("P1")], threads: [thread(true)] }).event, "APPROVE", "current-head finding resolved after the summary");
});

function world(comments = [summary()]) {
  const reviews = [], writes = [], reviewComments = [], threads = [];
  const pr = { state: "open", head: { sha: head, repo: { full_name: repo } }, base: { ref: "main", sha: old, repo: { full_name: repo } } };
  const gh = {
    get: async () => structuredClone(pr),
    pages: async (path) => ({ complete: true, items: path.includes("/issues/") ? comments : path.endsWith("/reviews") ? reviews : reviewComments }),
    graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: threads.length, nodes: threads.map((t) => ({ isResolved: t.resolved, isOutdated: t.outdated, comments: { nodes: [{ databaseId: t.firstCommentId }] } })), pageInfo: { hasNextPage: false } } } } }),
    post: async (path, body) => {
      writes.push({ path, body });
      if (path.includes("/issues/")) { const marker = { ...body, user: TRUSTED }; comments.push(marker); return marker; }
      if (path.includes("/actions/")) return { workflow_run_id: 42 };
      const review = { ...body, user: REVIEWER_APP, state: body.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED" };
      reviews.push(review);
      return review;
    },
  };
  return { gh, pr, writes, reviews, reviewComments, threads, run: () => translate({ gh, fallback: gh, repo, number: 1 }) };
}

test("native review publication is idempotent, even after dismissal, and never reuses a changed head", async () => {
  const w = world();
  assert.equal(await w.run(), "APPROVE");
  assert.equal(await w.run(), "duplicate");
  w.reviews[0].state = "DISMISSED";
  assert.equal(await w.run(), "duplicate");
  w.pr.head.sha = old;
  assert.equal(await w.run(), "wait");
  assert.equal(w.writes.length, 1);
});

test("P1 opened, resolved, reopened at the same head replaces the effective approval", async () => {
  const w = world([summary(head, "completed", true)]);
  w.reviewComments.push(finding("P1"));
  w.threads.push(thread());
  assert.equal(await w.run(), "REQUEST_CHANGES");
  assert.equal(await w.run(), "duplicate");
  w.threads[0].resolved = true;
  assert.equal(await w.run(), "APPROVE");
  assert.equal(await w.run(), "duplicate");
  w.threads[0].resolved = false;
  assert.equal(await w.run(), "REQUEST_CHANGES");
  assert.equal(await w.run(), "duplicate");
  assert.deepEqual(w.reviews.map((r) => r.state), ["CHANGES_REQUESTED", "APPROVED", "CHANGES_REQUESTED"]);
  assert.equal(w.reviews[0].body, w.reviews[2].body, "identical evidence reoccurs after an intervening verdict");
});

test("head movement during reads and unreadable evidence wait", async () => {
  const w = world();
  const get = w.gh.get;
  let reads = 0;
  w.gh.get = async () => { if (++reads === 2) w.pr.head.sha = old; return get(); };
  assert.equal(await w.run(), "wait");
  w.pr.head.sha = head;
  w.gh.graphql = async () => { throw new Error("unreadable"); };
  assert.equal(await w.run(), "wait");
  assert.equal(w.writes.length, 0);
});

test("confirmed quota exhaustion dispatches exactly once at the bound head", async () => {
  const quota = { user: CODEX_BOT, created_at: "2026-12-19T17:01:00Z", body: "You have reached your usage limit." };
  const w = world([{ user: TRUSTED, created_at: at, body: requestBody(head) }, quota]);
  assert.equal(await w.run(), "fallback");
  assert.equal(await w.run(), "wait");
  assert.equal(w.writes.filter((x) => x.path.includes("/dispatches")).length, 1);
  assert.equal(w.writes[1].body.inputs.fallback_head, head);
  assert.equal(await world([quota]).run(), "wait");
  assert.equal(await world([{ user: TRUSTED, created_at: at, body: requestBody(old) }, quota]).run(), "wait");
  assert.equal(await world([{ user: TRUSTED, created_at: at, body: requestBody(head) }, { ...quota, user: TRUSTED }]).run(), "wait");
});

test("automatic quota before a summary uses GitHub's new-head activity across sweeps without a request marker", async () => {
  const quota = (created_at) => ({ user: CODEX_BOT, created_at, body: "You have reached your usage limit." });
  const comments = [quota("2026-12-19T16:59:00Z")];
  const w = world(comments);
  w.pr.created_at = "2026-12-19T16:00:00Z";
  w.pr.head.ref = "feature/new-head";
  const ref = "refs/heads/feature/new-head";
  let activity = [{ ref, before: old, after: head, timestamp: at }];
  const get = w.gh.get;
  w.gh.get = async (path) => {
    if (path === `/activity?ref=${encodeURIComponent(ref)}&direction=desc&per_page=1`) return activity;
    return get(path);
  };
  assert.equal(await w.run(), "wait", "a quota response from the previous head is stale");
  comments.push(quota("2026-12-19T17:01:00Z"));
  activity = [{ ref, after: old, timestamp: at }];
  assert.equal(await w.run(), "wait", "an activity for another head cannot anchor the quota response");
  activity = [{ ref, before: old, after: head, timestamp: at }];
  assert.equal(await w.run(), "fallback");
  for (let sweep = 0; sweep < 3; sweep++) assert.equal(await w.run(), "wait");
  assert.equal(w.reviews.length, 0);
  assert.equal(w.writes.filter((x) => x.path.includes("/dispatches")).length, 1);
  assert.deepEqual(w.writes[1].body.inputs, { pr: "1", fallback_head: head, fallback_reason: "quota" });
  assert.ok(comments.every((c) => !String(c.body).includes("codex-review-request:")));
});

test("translator pilot selection is opt-in independently of the existing App selection", () => {
  for (const value of [undefined, "", "off", "typo"]) assert.equal(appReviewSelected(value, 7), false);
  assert.equal(appReviewSelected("7", 7), true);
  assert.equal(appReviewSelected("7", 8), false);
  assert.equal(appReviewSelected("all", 8), true);
  const workflow = readFileSync(new URL("../../.github/workflows/review-translator.yml", import.meta.url), "utf8");
  assert.match(workflow, /vars\.CODEX_TRANSLATOR_PRS != '' && vars\.CODEX_TRANSLATOR_PRS != 'off'/);
  assert.doesNotMatch(workflow, /vars\.REVIEWER_APP_PRS/);
  const legacy = readFileSync(new URL("../../.github/workflows/codex-review.yml", import.meta.url), "utf8");
  assert.match(legacy, /CODEX_TRANSLATOR_PRS: \$\{\{ vars\.CODEX_TRANSLATOR_PRS \}\}/);
});

test("translator credential boundary rejects added permissions and extra token consumers", () => {
  const path = ".github/workflows/review-translator.yml";
  const workflow = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  assert.deepEqual(reviewerCredentialProblems(workflow, path), []);
  assert.ok(reviewerCredentialProblems(workflow.replace("contents: read", "contents: write"), path).length);
  assert.ok(reviewerCredentialProblems(workflow.replace("ref: main", "ref: ${{ github.event.pull_request.head.sha }}"), path).length);
});
