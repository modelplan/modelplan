// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { connectorDecision } from "../pr-review/app.mjs";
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

function world(comments = [summary()]) {
  const reviews = [], writes = [];
  const pr = { state: "open", head: { sha: head, repo: { full_name: repo } }, base: { ref: "main", sha: old, repo: { full_name: repo } } };
  const gh = {
    get: async () => structuredClone(pr),
    pages: async (path) => ({ complete: true, items: path.includes("/issues/") ? comments : path.endsWith("/reviews") ? reviews : [] }),
    graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } } } } }),
    post: async (path, body) => {
      writes.push({ path, body });
      if (path.includes("/issues/")) { const marker = { ...body, user: TRUSTED }; comments.push(marker); return marker; }
      if (path.includes("/actions/")) return { workflow_run_id: 42 };
      const review = { ...body, user: REVIEWER_APP, state: body.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED" };
      reviews.push(review);
      return review;
    },
  };
  return { gh, pr, writes, reviews, run: () => translate({ gh, fallback: gh, repo, number: 1 }) };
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

test("translator credential boundary rejects added permissions and extra token consumers", () => {
  const path = ".github/workflows/review-translator.yml";
  const workflow = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  assert.deepEqual(reviewerCredentialProblems(workflow, path), []);
  assert.ok(reviewerCredentialProblems(workflow.replace("contents: read", "contents: write"), path).length);
  assert.ok(reviewerCredentialProblems(workflow.replace("ref: main", "ref: ${{ github.event.pull_request.head.sha }}"), path).length);
});
