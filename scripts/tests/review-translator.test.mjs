// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { appReviewSelected, connectorDecision } from "../pr-review/app.mjs";
import { translate } from "../pr-review/translator.mjs";
import { act, reviewerAppClient } from "../pr-review/codex-loop-run.mjs";
import { nextStep, readSlots } from "../pr-review/codex-loop.mjs";
import { CODEX_BOT, clearedBody, codexNext, codexReview, readCodexForLoop, requestBody } from "../merge-gates/codex.mjs";
import { REVIEWER_APP, TRUSTED } from "../merge-gates/rules.mjs";
import { reviewerCredentialProblems } from "../workflow-policy.mjs";
import { readFileSync } from "node:fs";

const head = "a".repeat(40), old = "b".repeat(40), repo = "modelplan/modelplan";
const at = "2026-12-19T17:00:00Z";
const summary = (sha = head, status = "completed", unresolved = false, any = unresolved) => ({ user: CODEX_BOT, created_at: at, body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status, has_any_findings: any, has_unresolved_findings: unresolved } })} -->` });
const finding = (severity) => ({ id: 123, user: CODEX_BOT, original_commit_id: head, body: `[${severity}] finding` });
const thread = (resolved = false) => ({ firstCommentId: 123, resolved });
const decide = (overrides = {}) => connectorDecision({ head, comments: [summary()], reviewComments: [], threads: [], ...overrides });

test("translator decision table and connector identity", () => {
  assert.equal(decide().event, "APPROVE");
  for (const severity of ["P0", "P1", "P2", "P3"]) {
    const evidence = { comments: [summary(head, "completed", true)], reviewComments: [finding(severity)], threads: [thread()] };
    assert.equal(decide(evidence).event, ["P0", "P1"].includes(severity) ? "REQUEST_CHANGES" : "APPROVE");
    assert.equal(decide({ ...evidence, comments: [summary()], threads: [thread(true)] }).event, "APPROVE");
  }
  for (const evidence of [{ comments: [] }, { comments: [summary(old)] }, { comments: [summary(head, "running")], reviewComments: [finding("P1")], threads: [thread()] }, { comments: [{ ...summary(), user: { ...CODEX_BOT, id: 1 } }] }, { comments: [{ ...summary(), body: "<!-- codex-pull-request-review-summary --> invalid" }] }, { threads: null }, { comments: [summary(head, "completed", true)] }, { reviewComments: [finding("P1")] }, { reviewComments: [finding("unknown")], threads: [thread()] }]) {
    assert.equal(decide(evidence), null);
  }
});

test("an unresolved summary needs findings the gate can account for before approval", () => {
  const comments = [summary(head, "completed", true)];
  const older = { ...finding("P1"), original_commit_id: old };
  assert.equal(decide({ comments, reviewComments: [older], threads: [thread(true)] }), null);
  assert.equal(decide({ comments, reviewComments: [older], threads: [{ ...thread(true), outdated: true }] }), null);
  assert.equal(decide({ comments, reviewComments: [finding("P2")], threads: [thread(), { firstCommentId: 456, resolved: false }] }), null, "a missing root may conceal another finding");
  assert.equal(decide({ comments, reviewComments: [finding("P1")], threads: [thread(true)] }), null, "a blocker resolved while Codex still flags it is the gate's pending");
});

function world(comments = [summary()], loopMode = "off") {
  const reviews = [], writes = [], reviewComments = [], threads = [];
  const pr = { state: "open", head: { sha: head, repo: { full_name: repo } }, base: { ref: "main", sha: old, repo: { full_name: repo } } };
  const gh = {
    get: async () => structuredClone(pr),
    pages: async (path) => ({ complete: true, items: path.includes("/issues/") ? comments : path.endsWith("/reviews") ? reviews : reviewComments }),
    graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: threads.length, nodes: threads.map((t) => ({ isResolved: t.resolved, isOutdated: t.outdated, resolvedBy: t.resolvedBy, comments: { nodes: [{ databaseId: t.firstCommentId }] } })), pageInfo: { hasNextPage: false } } } } }),
    post: async (path, body) => {
      writes.push({ path, body });
      assert.equal(path, "/pulls/1/reviews");
      const review = { ...body, user: REVIEWER_APP, state: body.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED" };
      reviews.push(review);
      return review;
    },
  };
  return { gh, pr, writes, reviews, reviewComments, threads, run: () => translate({ gh, repo, number: 1, loopMode }) };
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
  const flagged = summary(head, "completed", true), comments = [flagged];
  const w = world(comments);
  w.reviewComments.push(finding("P1"));
  w.threads.push(thread());
  assert.equal(await w.run(), "REQUEST_CHANGES");
  assert.equal(await w.run(), "duplicate");
  w.threads[0].resolved = true;
  assert.equal(await w.run(), "wait", "resolved, but Codex still flags it");
  comments[0] = summary(head, "completed", false, true);
  assert.equal(await w.run(), "APPROVE");
  assert.equal(await w.run(), "duplicate");
  w.threads[0].resolved = false;
  comments[0] = flagged;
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

test("translator pilot selection is opt-in independently of the existing App selection", () => {
  for (const value of [undefined, "", "off", "typo"]) assert.equal(appReviewSelected(value, 7), false);
  assert.equal(appReviewSelected("7", 7), true);
  assert.equal(appReviewSelected("7", 8), false);
  assert.equal(appReviewSelected("all", 8), true);
  const workflow = readFileSync(new URL("../../.github/workflows/review-translator.yml", import.meta.url), "utf8");
  assert.match(workflow, /vars\.CODEX_TRANSLATOR_PRS != '' && vars\.CODEX_TRANSLATOR_PRS != 'off'/);
  assert.doesNotMatch(workflow, /vars\.REVIEWER_APP_PRS/);
  assert.match(workflow, /CODEX_LOOP_MODE: \$\{\{ vars\.CODEX_LOOP_MODE \}\}/);
});

test("translator credential boundary rejects added permissions and extra token consumers", () => {
  const path = ".github/workflows/review-translator.yml";
  const workflow = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  assert.deepEqual(reviewerCredentialProblems(workflow, path), []);
  assert.ok(reviewerCredentialProblems(workflow.replace("contents: read", "contents: write"), path).length);
  assert.ok(reviewerCredentialProblems(workflow.replace("vars.CODEX_LOOP_MODE", "vars.CODEX_TRANSLATOR_PRS"), path).length);
  assert.ok(reviewerCredentialProblems(workflow.replace("ref: main", "ref: ${{ github.event.pull_request.head.sha }}"), path).length);
});


test("direct comment and requested review wakes share one serialized reconciliation job", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/review-translator.yml", import.meta.url), "utf8");
  assert.match(workflow, /issue_comment:\n    types: \[created, edited, deleted\]/);
  assert.match(workflow, /workflow_run:\n    workflows: \[merge-gates probe\]\n    types: \[requested, completed\]/);
  assert.match(workflow, /schedule:\n    - cron: '\*\/10 \* \* \* \*'/);
  assert.match(workflow, /jobs:\n  translate:\n    if: .*\n    concurrency:\n      group: review-translator\n      cancel-in-progress: false/);
  assert.doesNotMatch(workflow, /^concurrency:/m, "skipped deliveries must not replace pending reconciliation");
  const condition = /^    if: (.*)$/m.exec(workflow)[1];
  const accepts = new Function("github", "vars", `return Boolean(${condition.replace(/==/g, "===").replace(/!=/g, "!==")});`);
  const enabled = { CODEX_TRANSLATOR_PRS: "all" };
  const dispatch = (event_name, event, overrides = {}, vars = enabled) => accepts({ repository: repo, ref: "refs/heads/main", event_name, event, ...overrides }, vars);
  for (const action of ["created", "edited", "deleted"]) {
    const event = { action, issue: { pull_request: {} }, comment: { user: CODEX_BOT } };
    assert.equal(dispatch("issue_comment", event), true);
    assert.equal(dispatch("issue_comment", { ...event, issue: {} }), false);
    assert.equal(dispatch("issue_comment", { ...event, comment: { user: { ...CODEX_BOT, id: 1 } } }), false);
    assert.equal(dispatch("issue_comment", event, { ref: "refs/heads/candidate" }), false);
    assert.equal(dispatch("issue_comment", event, { repository: "fork/modelplan" }), false);
    assert.equal(dispatch("issue_comment", event, {}, { CODEX_TRANSLATOR_PRS: "off" }), false);
  }
  for (const event of ["pull_request_review", "pull_request_review_comment"]) {
    assert.equal(dispatch("workflow_run", { action: "requested", workflow_run: { event } }), true);
    for (const conclusion of ["success", "failure", "cancelled", "skipped"]) {
      assert.equal(dispatch("workflow_run", { action: "completed", workflow_run: { event, conclusion, run_attempt: 2 } }), true);
    }
  }
  assert.equal(dispatch("workflow_run", { action: "requested", workflow_run: { event: "merge_group" } }), false);
  assert.equal(dispatch("workflow_run", { action: "completed", workflow_run: { event: "pull_request", conclusion: "success" } }), true);
  assert.equal(dispatch("schedule", {}), true, "recover a lost requested and completed delivery or a thread resolution");
});

test("early wake before authoritative evidence arrives is recovered by a later reconciliation", async () => {
  const comments = [];
  const w = world(comments);
  assert.equal(await w.run(), "wait");
  assert.equal(w.writes.length, 0);
  comments.push({ ...summary(), user: { ...CODEX_BOT, id: 1 } });
  assert.equal(await w.run(), "wait", "a spoofed API author cannot create a native review");
  comments[0] = summary();
  assert.equal(await w.run(), "APPROVE");
  assert.equal(await w.run(), "duplicate", "completion or scheduled recovery is safe after the early delivery");
  assert.equal(w.writes.length, 1);
});


test("a dismissed latest approval stays dismissed after an earlier change request", async () => {
  const comments = [summary(head, "completed", true)];
  const w = world(comments);
  w.reviewComments.push(finding("P1"));
  w.threads.push(thread());
  assert.equal(await w.run(), "REQUEST_CHANGES");
  w.threads[0].resolved = true;
  comments[0] = summary(head, "completed", false, true);
  assert.equal(await w.run(), "APPROVE");
  w.reviews[1].state = "DISMISSED";
  assert.equal(await w.run(), "duplicate");
  assert.equal(w.writes.length, 2);
  w.reviewComments[0].body += " changed evidence";
  assert.equal(await w.run(), "APPROVE");
});

test("armed translator rejects unqualified clearance and accepts authenticated clearance", async () => {
  const flagged = summary(head, "completed", true), comments = [flagged];
  const w = world(comments, "on");
  w.reviewComments.push(finding("P1"));
  w.threads.push({ ...thread(true), resolvedBy: { login: "author", databaseId: 123 } });
  assert.equal(await w.run(), "REQUEST_CHANGES");
  w.threads[0].resolvedBy = { login: CODEX_BOT.login, databaseId: 123 };
  assert.equal(await w.run(), "duplicate");
  w.threads[0].resolvedBy.databaseId = CODEX_BOT.id;
  assert.equal(await w.run(), "wait", "a qualified resolver is not the App's clearance of a flagged summary");
  comments[0] = summary(head, "completed", false, true);
  assert.equal(await w.run(), "APPROVE");
  comments[0] = flagged;
  w.threads[0].resolvedBy = null;
  assert.equal(await w.run(), "REQUEST_CHANGES");
  w.reviewComments.push({ user: { ...REVIEWER_APP, id: 1 }, in_reply_to_id: 123, body: clearedBody(123) });
  assert.equal(await w.run(), "duplicate");
  w.reviewComments.push({ user: REVIEWER_APP, in_reply_to_id: 123, body: clearedBody(123) });
  assert.equal(await w.run(), "APPROVE");
});

test("clean current-head review supersedes only verified outdated findings before severity validation", () => {
  const outdated = { ...finding("unknown"), original_commit_id: old };
  const evidence = { reviewComments: [outdated], threads: [{ ...thread(), outdated: true }] };
  assert.equal(decide(evidence)?.event, "APPROVE");
  assert.equal(decide({ ...evidence, reviewComments: [finding("unknown")] }), null);
  assert.equal(decide({ ...evidence, reviewComments: [{ ...outdated, original_commit_id: null }] }), null);
  assert.equal(decide({ ...evidence, threads: [thread()] }), null);
  assert.equal(decide({ ...evidence, comments: [summary(head, "completed", true)] }), null);
});


test("recorded connector review history preserves wait and approval outcomes", () => {
  const { prs } = JSON.parse(readFileSync(new URL("../testdata/codex-loop/replay-1205.json", import.meta.url), "utf8"));
  for (const [number, record] of Object.entries(prs)) {
    const evidence = { head: record.headNow, comments: record.comments, reviewComments: record.reviewComments,
      threads: record.threads.map((t) => ({ ...t, firstCommentId: t.comments[0].databaseId })) };
    for (const loopMode of ["on", "off"]) {
      const event = connectorDecision({ ...evidence, loopMode })?.event ?? "wait";
      // 1507: an older head's open P2 under a set flag, which the gate passes.
      assert.equal(event, ["1507", "1515"].includes(number) ? "APPROVE" : "wait", `PR ${number}, ${loopMode}`);
      if (event === "APPROVE") assert.equal(codexReview({ ...evidence, strictSummary: true }).state, "pass");
    }
  }
});

// #2504: the gate accepts the reviewer App's clearance of an older head's finding, so the translator must end its older
// change request there too. Each row also states the gate's reading of the same records; the two must not drift apart.
const olderFinding = (severity, evidence) => async () => {
  const { loopMode = "on", resolvedBy = null, resolved = true, reply = null } = evidence;
  const w = world([summary(head, "completed", true)], loopMode);
  w.reviews.push({ user: REVIEWER_APP, state: "CHANGES_REQUESTED", commit_id: old, body: "CODEX-TRANSLATOR: earlier head" });
  w.reviewComments.push({ ...finding(severity), original_commit_id: old });
  if (reply) w.reviewComments.push({ id: 124, in_reply_to_id: 123, ...reply });
  w.threads.push({ ...thread(resolved), resolvedBy });
  const gate = codexReview({ head, comments: [summary(head, "completed", true)], reviewComments: w.reviewComments, threads: w.threads,
    rule: loopMode === "on" ? "qualified" : "any", strictSummary: true });
  return { outcome: await w.run(), gate: gate.state, writes: w.writes.length };
};
const author = { login: "author", databaseId: 123 };
const appResolver = { login: "modelplan-reviewer", databaseId: REVIEWER_APP.id };
const codexResolver = { login: "chatgpt-codex-connector", databaseId: CODEX_BOT.id };
const cleared = { user: REVIEWER_APP, body: clearedBody(123, "", head) };

test("authenticated clearance of an older-head finding approves the current head", async () => {
  for (const [name, severity, evidence] of [
    ["App reply, thread resolved", "P1", { resolvedBy: author, reply: cleared }],
    ["App reply, thread still open", "P0", { resolved: false, reply: cleared }],
    ["App reply on an advisory", "P2", { resolvedBy: author, reply: cleared }],
    ["no clearance needed: an open advisory the gate passes", "P2", { resolved: false }],
  ]) {
    assert.deepEqual(await olderFinding(severity, evidence)(), { outcome: "APPROVE", gate: "pass", writes: 1 }, name);
  }
});

test("an unauthenticated clearance of an older-head finding changes nothing", async () => {
  const forged = [
    ["author's copy of the record", { user: { login: "author", id: 123, type: "User" }, body: clearedBody(123) }],
    ["look-alike App", { user: { ...REVIEWER_APP, id: 1 }, body: clearedBody(123) }],
    ["record naming another finding", { user: REVIEWER_APP, body: clearedBody(456) }],
  ];
  for (const [name, reply] of forged) {
    for (const [severity, resolved, expected] of [["P1", false, { outcome: "REQUEST_CHANGES", gate: "block", writes: 1 }],
      ["P2", true, { outcome: "wait", gate: "pending", writes: 0 }]]) {
      assert.deepEqual(await olderFinding(severity, { resolved, resolvedBy: resolved ? author : null, reply })(), expected, `${name}, ${severity}`);
    }
  }
  for (const [name, severity, evidence, expected] of [
    ["author resolved a P1", "P1", { resolvedBy: author }, ["REQUEST_CHANGES", "block", 1]],
    ["App login with another id", "P1", { resolvedBy: { ...appResolver, databaseId: 1 } }, ["REQUEST_CHANGES", "block", 1]],
    ["App resolver, which names no commit (#2695)", "P1", { resolvedBy: appResolver }, ["wait", "pending", 0]],
    ["Codex resolved it: no App clearance", "P1", { resolvedBy: codexResolver }, ["wait", "pending", 0]],
    ["author resolved an advisory", "P2", { resolvedBy: author }, ["wait", "pending", 0]],
    ["App resolver alone on an advisory", "P2", { resolvedBy: appResolver }, ["wait", "pending", 0]],
    ["loop unarmed: the gate accounts no clearance", "P1", { loopMode: "off", resolvedBy: author, reply: cleared }, ["wait", "pending", 0]],
  ]) {
    const [outcome, gate, writes] = expected;
    assert.deepEqual(await olderFinding(severity, evidence)(), { outcome, gate, writes }, name);
  }
});

test("one cleared older finding does not clear another open blocker", async () => {
  const w = world([summary(head, "completed", true)], "on");
  w.reviewComments.push({ ...finding("P1"), original_commit_id: old }, { user: REVIEWER_APP, in_reply_to_id: 123, body: clearedBody(123) },
    { ...finding("P1"), id: 456, original_commit_id: old });
  w.threads.push(thread(true), { firstCommentId: 456, resolved: false });
  assert.equal(await w.run(), "REQUEST_CHANGES");
});

test("a current-head P1 the connector resolved, still flagged by Codex, is not approved", async () => {
  const w = world([summary(head, "completed", true)], "on");
  w.reviewComments.push(finding("P1"));
  w.threads.push({ ...thread(true), resolvedBy: { login: "chatgpt-codex-connector", databaseId: CODEX_BOT.id } });
  assert.equal(codexReview({ head, comments: [summary(head, "completed", true)], reviewComments: w.reviewComments, threads: w.threads, strictSummary: true }).state, "pending");
  assert.equal(await w.run(), "wait");
  assert.equal(w.writes.length, 0);
});

// Holds before and after the gate starts accounting a resolved advisory at the head (#2575): the translator follows.
test("a resolved finding Codex still flags gets the gate's verdict", () => {
  const resolvers = [{ login: "author", databaseId: 123 }, { login: "chatgpt-codex-connector", databaseId: CODEX_BOT.id }];
  for (const severity of ["P0", "P1", "P2", "P3"]) for (const loopMode of ["on", "off"]) for (const resolvedBy of resolvers) {
    const evidence = { head, comments: [summary(head, "completed", true)], reviewComments: [finding(severity)], threads: [{ ...thread(true), resolvedBy }] };
    const gate = codexReview({ ...evidence, rule: loopMode === "on" ? "qualified" : "any", strictSummary: true }).state;
    const expected = { pass: "APPROVE", block: "REQUEST_CHANGES" }[gate];
    assert.equal(connectorDecision({ ...evidence, loopMode })?.event, expected, `${severity}, ${loopMode}, ${resolvedBy.login}`);
    if (["P0", "P1"].includes(severity)) assert.notEqual(gate, "pass");
  }
});

// #2695: a clearance explains the flag only at the commit it was given for. The second push is the known gap #2688 recorded.
const mid = "c".repeat(40);
const clearedWorld = (reply, { severity = "P1", raised = old, resolved = true, resolvedBy = author } = {}) => {
  const comments = [summary(mid, "completed", true)], w = world(comments, "on");
  w.pr.head.sha = mid;
  w.reviewComments.push({ ...finding(severity), original_commit_id: raised });
  if (reply) w.reviewComments.push({ id: 124, in_reply_to_id: 123, user: REVIEWER_APP, body: reply });
  w.threads.push({ ...thread(resolved), resolvedBy });
  w.push = (sha, unresolved = true) => { w.pr.head.sha = sha; comments[0] = summary(sha, "completed", unresolved, true); };
  w.gate = () => codexReview({ head: w.pr.head.sha, comments, reviewComments: w.reviewComments, threads: w.threads, strictSummary: true }).state;
  return w;
};

test("a clearance given before a later push no longer passes the new head, in gate and translator", async () => {
  const w = clearedWorld(clearedBody(123, "cut", mid));
  assert.equal(w.gate(), "pass", "cleared at the current head");
  assert.equal(await w.run(), "APPROVE");
  w.push(head);
  assert.equal(w.gate(), "pending", "the same record, now stale");
  assert.equal(await w.run(), "wait");
  assert.deepEqual(w.writes.map((x) => x.body.commit_id), [mid]);
  w.reviewComments.push({ id: 125, in_reply_to_id: 123, user: REVIEWER_APP, body: clearedBody(123, "looked at again", head) });
  assert.equal(w.gate(), "pass", "cleared again at the new head");
  assert.equal(await w.run(), "APPROVE");
});

test("a stale clearance does not bring the finding back once Codex reports the new head clean", async () => {
  const w = clearedWorld(clearedBody(123, "cut", mid));
  w.push(head, false);
  assert.equal(w.gate(), "pass");
  assert.equal(await w.run(), "APPROVE");
});

test("a clearance that names no commit, and the App's own thread resolution, count only at the head the finding was raised on", async () => {
  for (const [name, reply, resolvedBy] of [["record from before the change", clearedBody(123), author], ["App resolution", null, appResolver]]) {
    const w = clearedWorld(reply, { raised: mid, resolvedBy });
    assert.equal(w.gate(), "pass", `${name}: finding raised at the head`);
    assert.equal(await w.run(), "APPROVE", name);
    w.push(head);
    assert.equal(w.gate(), "pending", `${name}: after a push`);
    assert.equal(await w.run(), "wait", name);
    w.push("d".repeat(40), false);
    assert.equal(w.gate(), "pass", `${name}: Codex found the new head clean`);
  }
});

test("a commit line that is malformed or names another commit clears nothing at this head", () => {
  const first = clearedBody(123).split("\n")[0];
  for (const line of [mid.slice(0, 12), mid.toUpperCase(), `${mid} x`, "", old]) {
    const w = clearedWorld(`${first}\nCODEX-CLEARED-HEAD: ${line}`, { raised: mid });
    assert.equal(w.gate(), "pending", JSON.stringify(line));
    // Nor does it count as the qualified clearance that lets a resolved advisory of the head explain the flag.
    w.reviewComments.push({ ...finding("P2"), id: 456, original_commit_id: mid });
    w.threads.push({ firstCommentId: 456, resolved: true, resolvedBy: author });
    assert.equal(w.gate(), "pending", `${JSON.stringify(line)}, beside a resolved P2`);
  }
  assert.throws(() => clearedBody(123, "x", "not a commit"), /full commit/);
});

// The old format is the finding line, a blank line and the reason. Anything else that names no readable commit is a damaged record.
test("a misspelled commit marker or an edited record does not count as a record from before the change", () => {
  const [first, line, , why] = clearedBody(123, "cut", mid).split("\n");
  const at = (...lines) => clearedWorld(lines.join("\n"), { raised: mid }).gate();
  for (const eol of ["", "\r"]) assert.equal(at(first + eol, eol, why), "pass", "the old format still counts at the head the finding was raised on");
  for (const [name, ...lines] of [
    ["misspelled marker", first, line.replace("HEAD", "HAED"), "", why],
    ["marker in lower case", first, line.toLowerCase(), "", why],
    ["marker without its prefix", first, line.replace("CODEX-", ""), "", why],
    ["commit without a marker", first, mid, "", why],
    ["commit line and blank line removed", first, why],
    ["everything after the first line removed", first],
    ["commit line moved below the blank line", first, "", line, why],
  ]) assert.equal(at(...lines), "pending", name);
});

test("a stale clearance of an advisory leaves it to the rule for advisories without a clearance", () => {
  for (const [resolved, want] of [[false, "pass"], [true, "pending"]]) {
    const at = (reply) => { const w = clearedWorld(reply, { severity: "P2", resolved }); w.push(head); return w.gate(); };
    assert.equal(at(clearedBody(123, "x", mid)), want);
    assert.equal(at(null), want, "same without the record");
  }
});

test("the loop's App client posts only a clearance that names its commit", async () => {
  const posts = [];
  const app = reviewerAppClient({ gh: { post: async (path, { body }) => { posts.push(body); return { user: REVIEWER_APP, in_reply_to_id: 123, body }; } } });
  await assert.rejects(app.resolve({ n: 1, commentId: 123, body: clearedBody(123, "x") }), /bad clearance/);
  assert.equal(posts.length, 0);
  await app.resolve({ n: 1, commentId: 123, body: clearedBody(123, "x", head) });
  assert.deepEqual(posts[0].split("\n").slice(0, 2), ["CODEX-CLEARED: 123", `CODEX-CLEARED-HEAD: ${head}`]);
});

// The head can move between the slot's answer and the clearance: the record names the commit that was reviewed.
test("the loop binds a clearance to the commit the slot reviewed, not to a head pushed since", async () => {
  const user = { login: TRUSTED.login, id: TRUSTED.id, type: "User" };
  const say = (body, created_at, id) => ({ id, user, body, created_at });
  const repoOf = { full_name: repo };
  for (const [current, unresolved] of [[mid, false], [head, false], [head, true]]) {
    const pr = { number: 1, state: "open", draft: false, user, head: { sha: current, repo: repoOf }, base: { ref: "main", repo: repoOf } };
    const comments = [say(`REVIEW-SLOT: 1/2 @ ${old} full (codex)`, "2026-12-19T10:00:00Z", 1),
      say(`REVIEW-SLOT: 2/2 @ ${mid} delta (codex)\n\n<!-- review-slot:v1 {"fixes":["codex-1-123"]} -->`, "2026-12-19T11:00:00Z", 2),
      summary(mid, "completed", unresolved, true)];
    const snap = { pr, comments, reviews: [], reviewComments: [{ ...finding("P1"), path: "scripts/tool.mjs", original_commit_id: old }],
      threads: [{ id: "T1", ...thread() }], slots: readSlots(comments), route: { tier: 1, cls: "normal" }, ciGreen: true };
    const decision = nextStep(snap);
    decision.actions = decision.actions.filter((a) => a.kind === "resolve").map((a) => ({ ...a, followup: false }));
    assert.equal(decision.actions.length, 1);
    const bodies = [];
    await act({ gh: { get: async () => pr }, repo, n: 1, snap, decision, mode: "on", deps: { reviewerApp: { resolve: async ({ body }) => bodies.push(body) } } });
    assert.equal(bodies[0].split("\n")[1], `CODEX-CLEARED-HEAD: ${mid}`, `head ${current[0]}, unresolved ${unresolved}`);
  }
});

// #2253: a quota notice after the only request goes to the fallback at once, whatever the summary and threads say.
test("a quota notice after the request starts the fallback at once, with every thread resolved and the summary still flagged", async () => {
  const user = { login: TRUSTED.login, id: TRUSTED.id, type: "User" }, repoOf = { full_name: repo };
  const pr = { number: 1, state: "open", draft: false, user, head: { sha: head, repo: repoOf }, base: { ref: "main", repo: repoOf } };
  const request = { user, created_at: "2026-12-19T16:30:00Z", body: requestBody(head) };
  const quota = { user: CODEX_BOT, created_at: "2026-12-19T17:05:00Z", body: "You have reached your Codex usage limits for code reviews." };
  const comments = [request, summary(head, "completed", true)];
  const w = world(comments);
  w.reviewComments.push(finding("P1"));
  w.threads.push(thread(true));
  const codex = await readCodexForLoop({ gh: w.gh, repo, number: 1, comments, head, loopMode: "off" });
  assert.deepEqual([codex.state, codex.threadsResolved], ["pending", true]);
  const next = (records, now) => codexNext({ pr, comments: records, routine: true, ciGreen: true, ciSucceededAt: "2026-12-19T16:20:00Z", codex, now: Date.parse(now) });
  assert.deepEqual(next([...comments, quota], "2026-12-19T17:06:00Z"), { action: "fallback", reason: "quota" });
  assert.equal(next(comments, "2026-12-19T16:59:00Z").action, "none", "no quota notice: no second request either");
});
