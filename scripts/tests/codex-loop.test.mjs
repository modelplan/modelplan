// SPDX-License-Identifier: MIT
// WP4 review loop (codex-loop.mjs, codex-loop-run.mjs). The replay fixtures are the ten real Codex reviews of
// codex-review-replay-1205 (scripts/testdata/codex-loop/replay-1205.json; synthetic: shapes and ids only, no review text or personal data). Tests named "canary N" are the D571 break-it
// canaries: each injects one fault and reports expected vs observed through a CANARY diagnostic line.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as L from "../pr-review/codex-loop.mjs";
import { act, fileFollowup, loopOne, memoryLock, readSnapshot, reviewerAppClient } from "../pr-review/codex-loop-run.mjs";
import { clearedBody, codexReview, codexState } from "../merge-gates/codex.mjs";
import { TRUSTED } from "../merge-gates/rules.mjs";

const root = new URL("../..", import.meta.url).pathname;
const replayText = readFileSync(root + "scripts/testdata/codex-loop/replay-1205.json", "utf8");
const ME = { login: TRUSTED.login, id: TRUSTED.id, type: "User" };
// The committed fixture carries a synthetic maintainer; the tests run it as the pinned trusted account (same shape, same relationships).
const SYNTH = { login: "maintainer-a", id: 1000001 };
const replayRaw = JSON.parse(replayText);
const replay = JSON.parse(replayText.replaceAll('"login":"' + SYNTH.login + '"', '"login":' + JSON.stringify(ME.login)).replaceAll('"id":' + SYNTH.id + ',', '"id":' + ME.id + ','));
// macrevb-1540-4: real identities that must never appear in a committed fixture or test data.
const REAL_IDENTITIES = Object.freeze({ logins: [TRUSTED.login], ids: [TRUSTED.id] });
const CODEX = { login: "chatgpt-codex-connector[bot]", id: 199175422, type: "Bot" };
const APP = { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" };
const A = "a".repeat(40), F = "f".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const canary = (t, behaviour, fault, expected, observed) => {
  t.diagnostic("CANARY|" + behaviour + "|" + fault + "|" + expected + "|" + observed);
  assert.equal(observed, expected, behaviour + ": " + fault);
};

let clock = 0, ids = 1000;
const at = () => new Date(Date.UTC(2026, 11, 6, 0, 0, clock++)).toISOString();
const pr = (head = A, over = {}) => ({ number: 7, state: "open", draft: false, user: ME, head: { sha: head, ref: "x", repo: { full_name: "modelplan/modelplan" } }, base: { ref: "main", repo: { full_name: "modelplan/modelplan" } }, ...over });
const summary = (sha, unresolved = true, status = "completed") => ({ id: ids++, user: CODEX, created_at: at(), updated_at: at(),
  body: "<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 " + JSON.stringify({ code_review: { commit_sha: sha, has_any_findings: true, has_unresolved_findings: unresolved, status } }) + " -->" });
const say = (body, user = ME) => ({ id: ids++, user, body, created_at: at() });
// A D567 slot record (review-slots-design.md section 2), posted now (so evidence older than it is not its answer).
const slotRec = (n, sha, scope = "full", lane = "codex", data = {}) => say("REVIEW-SLOT: " + n + "/2 @ " + sha + " " + scope + " (" + lane + ")\n\n<!-- review-slot:v1 " + JSON.stringify({ slot: n, sha, scope, lane: "(" + lane + ")", fixes: [], ...data }) + " -->");
const ROUTINE = Object.freeze({ tier: 1, cls: "normal", codexDecided: false });

// A PR with Codex findings: world.add(sev, path) adds one finding (root comment + thread) to the review at reviewed sha.
function world({ head = A, reviewed = A, findings = [["P1", "scripts/tool.mjs"]] } = {}) {
  // Slot 1 is reserved before Codex answers (its answer is fresh); the route is a routine head Codex decides.
  const s1 = slotRec(1, reviewed);
  const w = { pr: pr(head), reviews: [{ id: 1, user: CODEX, state: "COMMENTED", commit_id: reviewed, submitted_at: at() }], reviewComments: [], threads: [], comments: [s1, summary(reviewed)], route: ROUTINE, ciGreen: true, appReviews: [], noSlots: false };
  w.add = (sev, path, sha = reviewed) => {
    const id = ids++;
    let rid = 1;
    if (sha !== reviewed) { rid = ids++; w.reviews.push({ id: rid, user: CODEX, state: "COMMENTED", commit_id: sha, submitted_at: at() }); }
    w.reviewComments.push({ id, user: CODEX, body: "**![" + sev + " Badge](https://img.shields.io/badge/" + sev + "-x)  Something is wrong in " + path + "**\n\ndetail", path, line: 3, commit_id: sha, original_commit_id: sha, in_reply_to_id: null, pull_request_review_id: rid, created_at: at() });
    w.threads.push({ id: "T_" + id, resolved: false, resolvedBy: null, comments: [{ databaseId: id, author: { login: "chatgpt-codex-connector" } }] });
    return id;
  };
  w.reply = (rootId, body, user = ME) => w.reviewComments.push({ id: ids++, user, body, in_reply_to_id: rootId, created_at: at() });
  w.resolve = (rootId, by) => { const t = w.threads.find((x) => x.comments[0].databaseId === rootId); t.resolved = true; t.resolvedBy = by; };
  w.ids = findings.map(([s, p]) => w.add(s, p));
  w.slot = (n, sha, scope = "delta", lane = "codex", data = {}) => w.comments.push(slotRec(n, sha, scope, lane, data));
  w.snap = () => ({ ...w, slots: w.noSlots ? null : L.readSlots(w.comments) });
  w.step = () => L.nextStep(w.snap());
  return w;
}
const kinds = (d) => d.actions.map((a) => a.kind).join(",");

// ---- Replay: the ten real reviews ----
const users = { "chatgpt-codex-connector[bot]": CODEX, [ME.login]: ME };
function atReview(n) {
  const x = replay.prs[n], r1 = x.reviews[0];
  const roots = x.reviewComments.filter((c) => !c.in_reply_to_id && c.pull_request_review_id === r1.id);
  const rootIds = new Set(roots.map((c) => c.id));
  return { pr: { ...pr(r1.commit_id), number: Number(n) }, reviews: [r1], reviewComments: roots, threads: x.threads.filter((t) => rootIds.has(t.comments[0].databaseId)).map((t) => ({ ...t, resolved: false, comments: t.comments.slice(0, 1) })),
    // The summary comment is edited in place by Codex, so its state at review time is not on GitHub any more: it is restated
    // here as "completed at the reviewed commit, findings unresolved", which is what the review itself shows.
    comments: [{ ...slotRec(1, r1.commit_id), created_at: "2026-12-01T00:00:00Z" }, { ...summary(r1.commit_id), created_at: r1.submitted_at, updated_at: r1.submitted_at }], route: ROUTINE, ciGreen: true, appReviews: [] };
}
// As of today, with the dispatcher's "observed" slot-1 record at today's head (it records Codex's own review of the head).
const nowSnap = (n) => { const x = replay.prs[n]; return { pr: { ...pr(x.headNow), number: Number(n) }, reviews: x.reviews, reviewComments: x.reviewComments, threads: x.threads, comments: [...x.comments, { ...slotRec(1, x.headNow, "full", "codex", { by: "observed" }), created_at: "2026-12-06T00:00:00Z" }], route: ROUTINE, ciGreen: true, appReviews: [] }; };
const withSlots = (s) => ({ ...s, slots: L.readSlots(s.comments) });
// macrevb-1540-4: the committed replay is synthetic. Only the pinned Codex bot and the repository's pinned trusted account appear;
// every finding body is the synthetic template, replies are bare follow-up records, summaries keep their two machine lines.
test("replay fixture is synthetic: pinned identities only, no copied review prose", () => {
  const logins = new Set(); const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") { if (o.login) logins.add(o.login); Object.values(o).forEach(walk); } };
  walk(replayRaw);
  assert.deepEqual([...logins].sort(), ["chatgpt-codex-connector", "chatgpt-codex-connector[bot]", SYNTH.login]);
  for (const l of REAL_IDENTITIES.logins) assert.ok(!replayText.toLowerCase().includes(l), "fixture contains a real login");
  for (const i of REAL_IDENTITIES.ids) assert.ok(!new RegExp("(?<!\\d)" + i + "(?!\\d)").test(replayText), "fixture contains a real user id");
  assert.equal(Object.keys(replay.prs).length, 10);
  for (const p of Object.values(replay.prs)) {
    for (const c of p.reviewComments) {
      if (c.in_reply_to_id) assert.match(c.body, /^Tracked as follow-up #\d+ \(https:\/\/github\.com\/modelplan\/modelplan\/issues\/\d+\)\.$/);
      else assert.match(c.body, /^\*\*<sub><sub>!\[P[0-3] Badge\]\(https:\/\/img\.shields\.io\/badge\/P[0-3]-x\?style=flat\)<\/sub><\/sub>  Synthetic P[0-3] finding \d+\*\*\n\nSynthetic detail\.$/);
      if (!c.in_reply_to_id) assert.match(c.path, /^scripts\/synthetic-\d+-\d+\.mjs$/);
    }
    for (const c of p.comments) assert.match(c.body, /^<!-- codex-(pull-request-review-summary|review-receipt:v1) -->\n(<!-- codex-review-state:v1 \{[^\n]*\} -->|\nSynthetic receipt\.)$/);
  }
  assert.ok(!/avatar|html_url|node_id|\bemail\b/i.test(replayText));
});

const EXPECT = { 1492: ["tracking", 1], 1494: ["blocked", 0], 1503: ["tracking", 2], 1506: ["tracking", 1], 1507: ["tracking", 1], 1508: ["blocked", 0], 1509: ["tracking", 1], 1510: ["tracking", 1], 1419: ["tracking", 1], 1515: ["tracking", 2] };

test("replay at review time: the two P1s are assigned, every P2 gets exactly one follow-up, nothing is approved yet", () => {
  assert.equal(Object.keys(replay.prs).length, 10);
  let p1 = 0, p2 = 0;
  for (const [n, [state, followups]] of Object.entries(EXPECT)) {
    const d = L.nextStep(withSlots(atReview(n)));
    assert.equal(d.state, state, "#" + n + ": " + d.why);
    assert.equal(d.actions.filter((a) => a.kind === "followup").length, followups, "#" + n);
    assert.equal(d.approve, null, "#" + n);
    if (state === "blocked") { p1++; assert.deepEqual(d.actions.filter((a) => a.kind === "assign").map((a) => a.findings.length), [1], "#" + n); }
    p2 += followups;
  }
  // The replay's twelve findings: two P1 (#1494, #1508) and ten P2.
  assert.deepEqual([p1, p2], [2, 10]);
});

test("replay at review time: once the P2s are tracked, the advisory PRs are approved at the reviewed head and only there", () => {
  for (const [n, [state]] of Object.entries(EXPECT)) {
    if (state !== "tracking") continue;
    const s = atReview(n);
    for (const c of s.reviewComments.filter((c) => !c.in_reply_to_id)) s.reviewComments.push({ id: ids++, user: ME, body: "Tracked as follow-up #9" + c.id % 1000 + ".", in_reply_to_id: c.id });
    const d = L.nextStep(withSlots(s));
    assert.equal(d.state, "ready", "#" + n + ": " + d.why);
    assert.deepEqual(d.approve, { sha: s.pr.head.sha, lane: "(codex)", slot: 1 }, "#" + n);
    // The same evidence one push later approves nothing.
    assert.equal(L.nextStep(withSlots({ ...s, pr: { ...s.pr, head: { ...s.pr.head, sha: B } } })).approve, null, "#" + n + " after a push");
  }
});

test("replay as of today: existing follow-up replies are reused (no duplicate issue), the P1s stay blocked, approval only at a Codex-reviewed head", () => {
  for (const n of Object.keys(replay.prs)) {
    const s = nowSnap(n), d = L.nextStep(withSlots(s));
    const replied = new Set(s.reviewComments.filter((c) => c.in_reply_to_id && c.user.login === ME.login).map((c) => c.in_reply_to_id));
    for (const a of d.actions.filter((a) => a.kind === "followup")) assert.ok(!replied.has(Number(a.finding.split("-").at(-1))), "#" + n + " re-files " + a.finding);
    if (n === "1494" || n === "1508") assert.equal(d.state, "blocked", "#" + n + " P1 never resolved by a qualified reviewer");
  }
  // #1515: the two P2s of the first review are tracked (#1517, #1518); only the third (second review) needs one.
  assert.deepEqual(L.nextStep(withSlots(nowSnap(1515))).actions.filter((a) => a.kind === "followup").map((a) => a.finding), ["codex-1515-4812003640"]);
  // Each PR's state on the real records (head = today's PR head, as if still open).
  const got = Object.fromEntries(Object.keys(replay.prs).map((n) => { const d = L.nextStep(withSlots(nowSnap(n))); return [n, d.state + (d.approve ? "@" + d.approve.sha.slice(0, 8) : "")]; }));
  assert.deepEqual(got, {
    1419: "pending", 1492: "pending", 1503: "pending", // Codex reviewed an older commit than the head: nothing to approve
    1506: "pending", // Codex's summary still says "running"
    1494: "blocked", 1508: "blocked",
    1507: "pending", // #2575: the summary still says unresolved and the one P2 (tracked as #1525) is from an older head
    1509: "tracking", 1510: "tracking", 1515: "tracking", // a P2 without a follow-up yet
  });
  // #2575: the older head is all that holds #1507; the same records with that P2 raised at the head are approved.
  const at = nowSnap(1507);
  at.reviewComments = at.reviewComments.map((c) => (c.in_reply_to_id ? c : { ...c, original_commit_id: at.pr.head.sha }));
  assert.equal(L.nextStep(withSlots(at)).approve?.sha, at.pr.head.sha);
  // #1494: the P1 was answered with a follow-up reply but its thread is open: the loop still holds it.
  assert.equal(L.nextStep(withSlots(nowSnap(1494))).state, "blocked");
});

// ---- Canaries (merge-pipeline-v2.md WP4 "Canary") ----
test("canary 1: duplicate delivery of the same review event yields one assignment", (t) => {
  const w = world();
  const first = w.step();
  assert.equal(kinds(first), "fixlist,assign");
  const a = first.actions.find((x) => x.kind === "assign");
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)));
  // Fault: the same review event delivered twice more (two workflow runs), and a racing duplicate record already posted.
  const again = [w.step(), w.step()];
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)));
  const recs = L.assignments(w.comments);
  canary(t, "duplicate delivery", "same review event processed 3 times + a duplicate assign record", "assignments=1 newAssign=0", "assignments=" + recs.length + " newAssign=" + again.filter((d) => d.actions.some((x) => x.kind === "assign")).length);
  assert.equal(L.pendingAssignments(w.comments).length, 1);
  w.comments.push(say(L.ackBody(a.key, "(macrev2)")));
  assert.equal(L.pendingAssignments(w.comments).length, 0, "acknowledged: the coordinator stops retrying");
});

test("canary 2: a P1 is fixed, re-reviewed in slot 2 at the fix head, resolved by the qualified reviewer and approved there", (t) => {
  const w = world();
  const [p1] = w.ids;
  const a = w.step().actions.find((x) => x.kind === "assign");
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)), say(L.ackBody(a.key, "(author)")));
  assert.equal(w.step().state, "blocked", "no fix yet");
  w.pr = pr(F); w.reply(p1, "CODEX-FIX: " + F);
  w.ciGreen = false;
  assert.equal(w.step().state, "pending", "CI not green at the fix head");
  w.ciGreen = true;
  const rr = w.step();
  assert.deepEqual(rr.actions.at(-1), { kind: "rereview", slot: 2, sha: F, base: A, fixes: ["codex-7-" + p1] });
  w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + p1] });
  assert.equal(w.step().state, "pending", "slot 2 in flight");
  assert.ok(!w.step().actions.some((x) => x.kind === "rereview"), "no second request while slot 2 is in flight");
  w.comments.push(summary(F, false));
  const clear = w.step();
  assert.deepEqual(clear.actions.filter((x) => x.kind === "resolve").map((x) => [x.finding, x.followup]), [["codex-7-" + p1, false]]);
  // V3-4: a resolver named by login alone is no longer qualified (the gate's rule binds the numeric id); the App's
  // CODEX-CLEARED reply in the thread is the record that clears it.
  w.resolve(p1, { login: "modelplan-reviewer" });
  assert.equal(w.step().approve, null, "login-only resolver: still a blocker");
  w.reply(p1, clearedBody(p1, "slot 2 answer at F cleared it"), APP);
  const done = w.step();
  canary(t, "P1 fix loop", "P1 open at A; fix pushed as F", "approve=F slot=2", "approve=" + (done.approve?.sha === F ? "F" : String(done.approve?.sha)) + " slot=" + done.approve?.slot);
  // Fault: the approval decision for F is replayed after another push (head B): nothing is approved.
  w.pr = pr(B);
  assert.equal(w.step().approve, null);
});

test("canary 3: a disputed finding stays blocking until the qualified reviewer resolves it; a self-resolved thread does not count", (t) => {
  const w = world();
  const [p1] = w.ids;
  const a = w.step().actions.find((x) => x.kind === "assign");
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)));
  w.reply(p1, "CODEX-DISPUTE: the guard on line 3 already rejects this input; see scripts/tests/tool.test.mjs case 4");
  // Fault: the author account resolves its own disputed thread. The gate's Codex reading now passes (a gate hook is listed),
  // the loop must not.
  w.resolve(p1, { login: ME.login });
  w.comments.push(summary(A, false));
  const gateAt = (rule) => codexReview({ comments: w.comments, reviewComments: w.reviewComments, threads: w.threads.map((x) => ({ resolved: x.resolved, resolvedBy: x.resolvedBy, firstCommentId: x.comments[0].databaseId })), head: A, rule }).state;
  const d = w.step();
  canary(t, "disputed finding", "author self-resolves its disputed P1 thread", "loop=rereview approve=none", "loop=" + d.state + " approve=" + (d.approve ? d.approve.sha.slice(0, 8) : "none"));
  assert.equal(gateAt("any"), "pass", "unarmed gate: the legacy rule counts any resolver");
  assert.equal(gateAt("qualified"), "block", "armed gate (H1, one switch with this loop): the author's resolution does not count");
  // A dispute alone (no new commit) re-reviews the same head in slot 2.
  assert.deepEqual(d.actions.at(-1), { kind: "rereview", slot: 2, sha: A, base: A, fixes: ["codex-7-" + p1] });
  // Codex at slot 2 still reports it unresolved: no third request; non-risk, so the reviewer App files a follow-up and resolves.
  w.slot(2, A, "delta", "codex", { fixes: ["codex-7-" + p1] });
  w.comments.push(summary(A, true));
  const after = w.step();
  assert.equal(after.state, "tracking");
  assert.deepEqual(after.actions.filter((x) => x.kind === "resolve").map((x) => x.followup), [true]);
  assert.ok(!after.actions.some((x) => x.kind === "rereview"));
});

test("canary 4: #1515's two P2s become exactly two follow-up issues, then the PR proceeds on slot 1", async (t) => {
  const s = withSlots(atReview(1515));
  const d = L.nextStep(s);
  const fus = d.actions.filter((a) => a.kind === "followup");
  // Run the on-mode actions against a fake API twice (a duplicate event): issues are created once each.
  const api = fakeApi(s);
  await act({ gh: api, repo: "modelplan/modelplan", n: 1515, snap: s, decision: d, mode: "on", deps: {} });
  // The second event arrives before the replies are visible (lost reply): the issue marker is found and reused.
  await act({ gh: api, repo: "modelplan/modelplan", n: 1515, snap: s, decision: d, mode: "on", deps: {} });
  canary(t, "#1515 two P2s", "two P2 findings; the follow-up pass runs twice", "issues=2", "issues=" + api.issues.length);
  assert.equal(fus.length, 2);
  const next = L.nextStep(s);
  assert.equal(next.state, "ready");
  assert.equal(next.approve.sha, s.pr.head.sha);
});

test("canary 5: no obsolete-head approval", async (t) => {
  const w = world({ findings: [] });
  w.comments = [slotRec(1, A), summary(A, false)];
  assert.equal(w.step().approve.sha, A);
  // Fault 1: the Codex pass is for A, the head is now B.
  w.pr = pr(B);
  const d = w.step();
  // Fault 2: the head moves between the read and the approval write (the slot answer is already recorded, so the approval
  // is the only write and its own head check is what stops it).
  w.pr = pr(A);
  w.comments.push(say(L.resultBody(1, A, "clear", "(codex)", [])));
  const api = fakeApi(w, { headAfterRead: B });
  const approved = [];
  const steps = await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: w.step(), mode: "on", deps: { reviewerApp: { approve: (j) => approved.push(j), resolve() {} } } });
  canary(t, "obsolete-head approval", "pass at A, head B; and head moves A->B before the write", "approve=none approvals=0", "approve=" + (d.approve ? d.approve.sha.slice(0, 8) : "none") + " approvals=" + approved.length);
  assert.ok(steps.some((s) => s.startsWith("head moved; stopped before")), steps.join("; "));
  // An App approval of an older commit is not "already approved" for the head.
  w.appReviews = [{ user: APP, state: "APPROVED", commit_id: B }];
  assert.ok(w.step().approve, "approval at B does not cover A");
  w.appReviews = [{ user: APP, state: "APPROVED", commit_id: A }];
  assert.equal(w.step().approve, null, "already approved at A: no duplicate");
});

test("canary 6: no third request after two slots; non-risk blockers are cut to follow-ups, an evidenced D520 risk parks", (t) => {
  const mk = (path) => {
    const w = world({ head: F, findings: [["P1", path]] });
    const [p1] = w.ids;
    w.reply(p1, "CODEX-FIX: " + F);
    w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
    w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + p1] });
    w.comments.push(summary(F, true));
    return w;
  };
  const plain = mk("scripts/tool.mjs").step();
  const risk = mk(".github/workflows/release.yml").step();
  const cred = mk("desktop/native/tools/distribution/fetch_credential_artifact.py").step();
  canary(t, "no third request", "blocker still open after slot 2 answered (fix linked, CI green)", "rereview=0 plain=tracking risk=parked",
    "rereview=" + [plain, risk, cred].filter((d) => d.actions.some((a) => a.kind === "rereview")).length + " plain=" + plain.state + " risk=" + [risk.state, cred.state].join("/").replace("parked/parked", "parked"));
  // D569: one recorded coordinator escape at the head allows one more delta, and only one.
  const w = mk("scripts/tool.mjs");
  w.pr = pr(B); w.reply(w.ids[0], "CODEX-FIX: " + B);
  w.comments.push(say("REVIEW-SLOT-ESCAPE: +1 @ " + B + " finding=codex-7-" + w.ids[0] + " reason=coordinator ruling 12-06 regression fix"));
  assert.equal(w.step().actions.at(-1).slot, 3);
});

test("canary 7: unreadable evidence stays pending and acts on nothing", (t) => {
  const w = world();
  w.threads = null;
  const d1 = w.step();
  const w2 = world();
  w2.reviewComments[0].body = "Something is wrong (no badge)";
  const d2 = w2.step();
  // A partial thread read: one P2 finding's thread is missing. The gate alone would pass (an open P2 never blocks); the loop
  // must not approve a head whose finding it cannot track.
  const w3 = world({ findings: [["P2", "a.mjs"], ["P2", "b.mjs"]] });
  w3.comments.push(summary(A, true));
  w3.threads = w3.threads.slice(0, 1);
  const d3 = w3.step();
  canary(t, "unreadable evidence", "threads unreadable; finding without severity; one thread missing from the read", "pending/0 pending/0 pending/none",
    d1.state + "/" + d1.actions.length + " " + d2.state + "/" + d2.actions.length + " " + d3.state + "/" + (d3.approve ? d3.approve.sha.slice(0, 8) : "none"));
});

test("an unreadable advisory thread state cannot supply a pass for an unresolved summary", async () => {
  const w = world({ findings: [["P2", "scripts/tool.mjs"]] });
  w.reply(w.ids[0], "Tracked as follow-up #22.");
  let isResolved;
  const gh = {
    get: async (path) => path === "/pulls/7" ? w.pr : { workflow_runs: [{ status: "completed", conclusion: "success" }] },
    all: async (path) => ({ "/pulls/7/reviews": w.reviews, "/pulls/7/comments": w.reviewComments, "/issues/7/comments": w.comments })[path],
    graphql: async () => ({ repository: { pullRequest: { reviewThreads: { totalCount: 1, nodes: [{
      id: w.threads[0].id, isResolved, comments: { nodes: w.threads[0].comments },
    }] } } } }),
  };
  const read = async () => L.nextStep({ ...await readSnapshot({ gh, repo: "modelplan/modelplan", n: 7 }), route: ROUTINE });
  assert.equal((await read()).state, "pending");
  isResolved = false;
  assert.equal((await read()).state, "ready", "the verified open advisory already has a follow-up");
});

test("look-alike accounts: a Codex impostor finding and an impostor fix link count for nothing", () => {
  const w = world({ findings: [] });
  w.comments.push(summary(A, false));
  w.reviewComments.push({ id: ids++, user: { ...CODEX, id: 1 }, body: "**![P1 Badge](x)** fake", path: "a", in_reply_to_id: null, pull_request_review_id: 1, original_commit_id: A });
  assert.equal(w.step().state, "ready");
  const v = world();
  v.reply(v.ids[0], "CODEX-FIX: " + F, { login: ME.login, id: 2 });
  assert.equal(L.collectFindings(v).findings[0].fix, null);
  v.resolve(v.ids[0], { login: "modelplan-reviewer-fake" });
  assert.equal(L.collectFindings(v).findings[0].qualifiedResolved, false);
});

test("mode: only shadow and on run; anything else is off", () => {
  for (const x of [undefined, "", "off", "ON ", "yes", "shadows"]) assert.equal(L.loopMode(x), x === "ON " ? "on" : "off");
  assert.equal(L.loopMode("shadow"), "shadow");
});

test("shadow mode writes nothing; off does nothing; on without the D567 dispatcher or #1478 App requests and approves nothing", async () => {
  const w = world();
  const api = fakeApi(w);
  const d = w.step();
  const sh = await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: d, mode: "shadow" });
  assert.ok(sh.length && sh.every((s) => s.startsWith("would ")));
  assert.deepEqual(await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: d, mode: "off" }), []);
  assert.equal(api.writes.length, 0);
  await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: d, mode: "on" });
  assert.deepEqual(api.writes.map((x) => x.split(" ")[0]), ["POST", "POST"], "fix list + assignment");
  // Fix linked, CI green: the re-review needs a granted slot.
  w.pr = pr(F); w.reply(w.ids[0], "CODEX-FIX: " + F);
  const rr = w.step();
  assert.equal(rr.state, "rereview");
  const api2 = fakeApi(w);
  const s1 = await act({ gh: api2, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: rr, mode: "on", deps: {} });
  assert.ok(s1.includes("re-review waits for the D567 slot dispatcher"));
  const s2 = await act({ gh: api2, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: rr, mode: "on", deps: { dispatcher: { reserve: () => ({ granted: false, reason: "two slots spent" }) } } });
  assert.ok(s2.includes("slot refused: two slots spent"));
  assert.ok(!api2.posted.some((c) => c.body.startsWith("@codex review")));
  const seen = [];
  await act({ gh: api2, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: rr, mode: "on", deps: { dispatcher: { reserve: (r) => { seen.push(r); return { granted: true, slot: 2 }; } } } });
  assert.deepEqual(seen[0], { key: "pr:modelplan/modelplan#7", sha: F, scope: "delta", lane: "(codex)", base: A, fixes: ["codex-7-" + w.ids[0]], escape: null });
  assert.ok(api2.posted.at(-1).body.startsWith("@codex review\n\n<!-- codex-review-request: " + F + " -->"));
});

test("loopOne reads a PR through the API (threads included) and decides", async () => {
  const w = world();
  const api = fakeApi(w);
  const r = await loopOne({ gh: api, repo: "modelplan/modelplan", n: 7, mode: "shadow", deps: {} });
  assert.equal(r.decision.state, "blocked");
  const bad = fakeApi(w, { graphqlFails: true });
  assert.equal((await loopOne({ gh: bad, repo: "modelplan/modelplan", n: 7, mode: "shadow", deps: {} })).decision.state, "pending");
});

test("follow-up issues: an earlier issue with the finding's marker is reused", async () => {
  const w = world({ findings: [["P2", "a.mjs"]] });
  const f = L.collectFindings(w).findings[0];
  const api = fakeApi(w);
  api.issues.push({ number: 41, user: ME, body: "x\n" + L.followupMark(7, f.commentId) });
  assert.equal(await fileFollowup({ gh: api, repo: "modelplan/modelplan", n: 7, f }), 41);
  assert.equal(api.issues.length, 1);
});

// ---- Astra r1 (CHANGES at 40f6897a): one test per defect, written to fail on that head ----
test("r1-1 canary: approval needs Codex as the eligible decider of the exact head, a reservation and its own answer", (t) => {
  const clean = (over = {}) => { const w = world({ findings: [] }); Object.assign(w, over); w.comments.push(summary(A, false)); return w; };
  const ok = clean().step();
  assert.deepEqual(ok.approve, { sha: A, lane: "(codex)", slot: 1 }, "control: routine head, slot 1, Codex answered");
  const prot = clean({ route: { tier: 2, cls: "important", codexDecided: false } }).step();      // protected Sol-only head
  const noRes = clean(); noRes.comments = noRes.comments.filter((c) => !c.body.startsWith("REVIEW-SLOT:"));
  const fb = clean(); fb.comments.splice(1, 0, say("REVIEW-SLOT-FALLBACK: 1 @ " + A + " (codex -> ghglm) quota"));
  const fbD = fb.step();
  const blind = clean(); blind.threads = null;                                                     // clean summary, threads unreadable
  const unknown = clean({ route: null });
  const obs = [prot, noRes.step(), fbD, blind.step(), unknown.step()].map((d) => d.approve ? "approve" : d.state).join(" ");
  canary(t, "eligible verdict", "protected head; no reservation; same-slot GLM fallback; threads unreadable; routing unknown", "pending pending pending pending pending", obs);
  assert.match(fbD.why, /no answer/, "Codex's clean summary is not the answer of a slot the fallback took");
  // The fallback lane's own verdict at the slot is that slot's answer (recorded as such), never a Codex approval.
  fb.comments.push(say("Review\n\nVERDICT: merge @ " + A + " (ghglm)"));
  const glm = fb.step();
  assert.equal(glm.approve, null);
  assert.match(glm.why, /decided by \(ghglm\)/);
  assert.deepEqual(glm.actions.find((a) => a.kind === "slotresult"), { kind: "slotresult", slot: 1, sha: A, outcome: "clear", lane: "(ghglm)", covered: [] });
});

test("r1-2 canary: a slot is answered only by fresh evidence after its reservation, and clears only the findings it covers", (t) => {
  // (a) Same-SHA dispute: Codex's clean reading of A predates the slot-2 reservation at A; it is not slot 2's answer.
  const w = world();
  const [p1] = w.ids;
  w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
  w.reply(p1, "CODEX-DISPUTE: the guard on line 3 already rejects this input; see scripts/tests/tool.test.mjs case 4");
  w.comments.push(summary(A, false));
  w.slot(2, A, "delta", "codex", { fixes: ["codex-7-" + p1] });
  const da = w.step();
  // (b) A clean slot-2 answer at F covers p1 only; a new CI-trust P1 raised at B is not cleared by it, and parks.
  const v = world({ head: B });
  const [q1] = v.ids;
  v.reply(q1, "CODEX-FIX: " + F);
  v.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(v).findings), L.collectFindings(v).findings)));
  v.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + q1] });
  v.comments.push(summary(F, false));
  const q2 = v.add("P1", ".github/workflows/release.yml", B);
  const db = v.step();
  const resolved = db.actions.filter((a) => a.kind === "resolve").map((a) => a.finding);
  canary(t, "slot answer binding", "(a) stale same-SHA clean summary; (b) clean slot-2 answer at F + new CI-trust P1 at B",
    "a=pending/resolve:0 b=parked/resolve:q1", "a=" + da.state + "/resolve:" + da.actions.filter((x) => x.kind === "resolve").length + " b=" + db.state + "/resolve:" + resolved.map((id) => id === "codex-7-" + q1 ? "q1" : id === "codex-7-" + q2 ? "q2" : id).join(","));
  // The answer is preserved: once recorded, a later edit of Codex's summary (now about B, open) does not change it.
  const rec = db.actions.find((a) => a.kind === "slotresult");
  assert.deepEqual(rec, { kind: "slotresult", slot: 2, sha: F, outcome: "clear", lane: "(codex)", covered: ["codex-7-" + q1] });
  v.comments.push(say(L.resultBody(2, F, "clear", "(codex)", rec.covered)), summary(B, true));
  assert.deepEqual(v.step().actions.filter((a) => a.kind === "resolve").map((a) => a.finding), ["codex-7-" + q1]);
});

test("r1-3 canary: the D569 escape is spent once per PR; a duplicate wake and a later push request nothing more", async (t) => {
  const w = world({ head: B });
  const [p1] = w.ids;
  w.reply(p1, "CODEX-FIX: " + B);
  w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
  w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + p1] });
  w.comments.push(summary(F, true));
  const esc = say("REVIEW-SLOT-ESCAPE: +1 @ " + B + " finding=codex-7-" + p1 + " reason=coordinator ruling 12-06 regression fix");
  w.comments.push(esc);
  const first = w.step();
  assert.deepEqual(first.actions.at(-1), { kind: "rereview", slot: 3, sha: B, base: F, fixes: ["codex-7-" + p1], escape: { commentId: esc.id, finding: "codex-7-" + p1, reason: "coordinator ruling 12-06 regression fix" } });
  // The ruling reaches the dispatcher with the reservation.
  const seen = [];
  await act({ gh: fakeApi(w), repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: first, mode: "on", deps: { dispatcher: { reserve: (r) => { seen.push(r); w.slot(3, B, "delta", "codex", { fixes: r.fixes, escape: r.escape.commentId }); return { granted: true, slot: 3 }; } } } });
  assert.equal(seen[0].escape.commentId, esc.id);
  const wake = w.step();                                                           // duplicate wake: slot 3 in flight
  w.comments.push(summary(B, true));                                               // slot 3 answered, still open
  w.pr = pr(C); w.reply(p1, "CODEX-FIX: " + C);
  w.comments.push(say("REVIEW-SLOT-ESCAPE: +1 @ " + C + " finding=codex-7-" + p1 + " reason=second ruling"));
  const pushed = w.step();
  const n = (d) => d.actions.filter((a) => a.kind === "rereview").length;
  canary(t, "escape once per PR", "duplicate wake after the escape round; push + a second escape", "wake=0 push=0", "wake=" + n(wake) + " push=" + n(pushed));
  assert.equal(L.readSlots([slotRec(3, B, "delta")]).slots.length, 0, "a slot 3 record without an escape is not a slot");
});

test("r1-4 canary: every write rechecks the head; a push between reservation and request, or follow-up and resolution, stops it", async (t) => {
  // (a) push right after the reservation: no request is posted, the reservation is handed back.
  const w = world();
  w.reply(w.ids[0], "CODEX-FIX: " + F);
  w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
  w.pr = pr(F);
  const rr = w.step();
  const released = [];
  const api = fakeApi(w);
  const s1 = await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: rr, mode: "on", deps: { dispatcher: { reserve: () => { w.pr = pr(B); return { granted: true, slot: 2 }; }, release: (r) => released.push(r) } } });
  const requests = api.posted.filter((c) => c.body.startsWith("@codex review")).length;
  // (b) push right after the follow-up issue is filed for a cut blocker: no resolution.
  const v = world({ head: F });
  v.reply(v.ids[0], "CODEX-FIX: " + F);
  v.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(v).findings), L.collectFindings(v).findings)));
  v.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + v.ids[0]] });
  v.comments.push(say(L.resultBody(2, F, "open", "(codex)", ["codex-7-" + v.ids[0]])), summary(F, true));
  const cut = v.step();
  assert.ok(cut.actions.some((a) => a.kind === "resolve" && a.followup));
  const resolvedCalls = [];
  const api2 = fakeApi(v, { onPost: (p) => { if (p === "/issues") v.pr = pr(B); } });
  await act({ gh: api2, repo: "modelplan/modelplan", n: 7, snap: v.snap(), decision: cut, mode: "on", deps: { reviewerApp: { resolve: (id) => resolvedCalls.push(id), approve() {} } } });
  canary(t, "head recheck at each write", "(a) push between reservation and request; (b) push between follow-up and resolution",
    "requests=0 released=1 resolutions=0", "requests=" + requests + " released=" + released.length + " resolutions=" + resolvedCalls.length);
  assert.ok(s1.includes("head moved; stopped before the re-review request"));
  // (c) the head already moved: fix list, follow-up and park write nothing at all.
  for (const [findings, kind] of [[[["P2", "a.mjs"]], "followup"], [[["P1", ".github/workflows/release.yml"]], "park"]]) {
    const x = world({ head: F, findings });
    if (kind === "park") {
      x.reply(x.ids[0], "CODEX-FIX: " + F);
      x.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + x.ids[0]] });
      x.comments.push(say(L.resultBody(2, F, "open", "(codex)", ["codex-7-" + x.ids[0]])));
    }
    const d = x.step();
    assert.ok(d.actions.some((a) => a.kind === kind), kind + ": " + d.why);
    const api3 = fakeApi(x, { headAfterRead: B });
    await act({ gh: api3, repo: "modelplan/modelplan", n: 7, snap: x.snap(), decision: d, mode: "on", deps: {} });
    assert.deepEqual(api3.writes, [], kind);
  }
});

test("r1-5 canary: reconciliation is serialized per PR; two racing workers file one issue and one assignment", async (t) => {
  const race = async (lock) => {
    const w = world({ findings: [["P1", "scripts/tool.mjs"], ["P2", "a.mjs"]] });
    w.noSlots = true;
    const api = fakeApi(w);
    const deps = lock ? { lock } : {};
    await Promise.all([loopOne({ gh: api, repo: "modelplan/modelplan", n: 7, mode: "on", deps }), loopOne({ gh: api, repo: "modelplan/modelplan", n: 7, mode: "on", deps })]);
    return { issues: api.issues.filter((i) => i.state === "open").length, assigns: w.comments.filter((c) => c.body.startsWith("CODEX-FIX-ASSIGN:")).length, keys: L.assignments(w.comments).length };
  };
  const locked = await race(memoryLock());
  canary(t, "per-PR serialization", "two workers (event + sweep) start before either write is visible", "issues=1 assigns=1", "issues=" + locked.issues + " assigns=" + locked.assigns);
  // Without the lock, the filing still converges: the duplicate issue is closed and one assignment key remains.
  const bare = await race(null);
  assert.equal(bare.issues, 1);
  assert.equal(bare.keys, 1);
  // The workflow shares one worker key between the review event and the hourly sweep.
  const yml = readFileSync(root + ".github/workflows/codex-loop.yml", "utf8");
  assert.ok(!/^concurrency:/m.test(yml), "no workflow-level key that differs between event and sweep");
  assert.match(yml, /^ {4}concurrency:\n {6}group: codex-loop-pr-\$\{\{ matrix\.pr \}\}\n {6}cancel-in-progress: false$/m);
  assert.match(yml, /^ {4}needs: plan$/m);
});

// ---- Astra r2 (CHANGES at 4146521a): written to fail on that head ----
test("r2-1 canary: after a fallback handoff only the fallback lane's answer posted after the handoff counts, stored results too", (t) => {
  // Slot 2 at F covers a CI-trust P1; Codex timed out and GLM took the slot.
  const mk = () => {
    const w = world({ head: F, findings: [["P1", ".github/workflows/release.yml"]] });
    w.reply(w.ids[0], "CODEX-FIX: " + F);
    w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
    w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + w.ids[0]] });
    return w;
  };
  const handoff = () => say("REVIEW-SLOT-FALLBACK: 2 @ " + F + " (codex -> ghglm) timeout");
  // (a) a GLM merge posted BEFORE the handoff is not the slot's answer.
  const a = mk(); a.comments.push(say("Review\n\nVERDICT: merge @ " + F + " (ghglm)"), handoff());
  // (b) Codex's clean summary after the handoff is not the slot's answer (GLM decides it now).
  const b = mk(); b.comments.push(handoff(), summary(F, false));
  // (c) a stored Codex result after the handoff does not count either.
  const c = mk(); c.comments.push(handoff(), say(L.resultBody(2, F, "clear", "(codex)", ["codex-7-" + c.ids[0]])));
  // (d) clean routine head: the same for the approval path (slot 1 handed to GLM, Codex then answers).
  const d = world({ findings: [] }); d.comments.push(say("REVIEW-SLOT-FALLBACK: 1 @ " + A + " (codex -> ghglm) quota"), summary(A, false), say(L.resultBody(1, A, "clear", "(codex)", [])));
  const res = [a, b, c, d].map((w) => w.step());
  const obs = res.map((x) => x.state + "/" + (x.actions.filter((y) => y.kind === "resolve").length + (x.approve ? 1 : 0))).join(" ");
  canary(t, "fallback handoff binding", "GLM merge before handoff; Codex summary after; stored Codex result after; clean head handed to GLM", "pending/0 pending/0 pending/0 pending/0", obs);
  // GLM's own verdict after the handoff is the answer.
  a.comments.push(say("Review\n\nVERDICT: merge @ " + F + " (ghglm)"));
  assert.deepEqual(a.step().actions.filter((y) => y.kind === "resolve").map((y) => y.finding), ["codex-7-" + a.ids[0]]);
});

test("r2-2 canary: a head Codex does not decide never spends slot 2 or the D569 delta on a Codex request", (t) => {
  // A routine PR whose fix touches CI trust: the fix head routes to Sol only.
  const SOL_ONLY = { tier: 2, cls: "important", codexDecided: false };
  const w = world();
  w.reply(w.ids[0], "CODEX-FIX: " + F);
  w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
  w.pr = pr(F);
  assert.equal(w.step().state, "rereview", "control: still routine");
  w.route = SOL_ONLY;
  const d2 = w.step();
  // D569 escape at a Sol-only head.
  const e = world({ head: B });
  e.reply(e.ids[0], "CODEX-FIX: " + B);
  e.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(e).findings), L.collectFindings(e).findings)));
  e.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + e.ids[0]] });
  e.comments.push(summary(F, true), say("REVIEW-SLOT-ESCAPE: +1 @ " + B + " finding=codex-7-" + e.ids[0] + " reason=ruling"));
  assert.equal(e.step().actions.at(-1).slot, 3, "control: routine head takes the escape");
  e.route = SOL_ONLY;
  const d3 = e.step();
  const n = (d) => d.actions.filter((a) => a.kind === "rereview").length;
  const res = (d) => d.actions.filter((a) => a.kind === "resolve" || a.kind === "park").length;
  // r3 (Astra HOLD at 2c4b4a1d): the escape's named finding is Sol's to review on that head, so the loop neither requests nor
  // cuts or parks it: pending, nothing written about that finding.
  canary(t, "routing before a slot", "fix head (slot 2) and escape head (D569) reroute to Sol only", "slot2=0 escape=0 escapeHead=pending/0",
    "slot2=" + n(d2) + " escape=" + n(d3) + " escapeHead=" + d3.state + "/" + res(d3));
  assert.equal(d2.state, "pending");
  assert.match(d2.why, /Sol/);
});

test("r2-3 canary: fileFollowup rechecks the head right before creating the issue and before closing a duplicate", async (t) => {
  const w = world({ findings: [["P2", "a.mjs"]] });
  const d = w.step();
  // A push lands while the issue list is being read.
  const api = fakeApi(w);
  const all = api.all;
  api.all = async (p) => { const r = await all(p); if (p.startsWith("/issues?")) w.pr = pr(B); return r; };
  const steps = await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: d, mode: "on", deps: {} });
  // Duplicate closure: an older marked issue appears only after ours is created, and the head moves before the close.
  const v = world({ findings: [["P2", "a.mjs"]] });
  const f = L.collectFindings(v).findings[0];
  const api2 = fakeApi(v, { onPost: (p) => { if (p === "/issues") { api2.issues.unshift({ number: 5, user: ME, state: "open", body: L.followupMark(7, f.commentId) }); v.pr = pr(B); } } });
  let moved = false;
  const num = await fileFollowup({ gh: api2, repo: "modelplan/modelplan", n: 7, f, fresh: async () => { moved = (await api2.get("/pulls/7")).head.sha !== A; return !moved; } });
  canary(t, "follow-up head recheck", "push during the issue lookup; push before the duplicate close", "issues=0 closes=0", "issues=" + api.issues.length + " closes=" + api2.writes.filter((x) => x.startsWith("PATCH")).length);
  assert.ok(steps.some((s) => s.startsWith("head moved")), steps.join("; "));
  assert.equal(num, null);
});

// A fake GitHub API over a world. Posts land in the world (comments, thread replies), so a later read sees them.
// headAfterRead: the head the PR reports from now on (it moved after the snapshot). onPost(path): a hook run after each write.
// ---- V3-4 acceptance (merge-pipeline-v3.md, review path: WP4 loop + H1 gate rule, one switch) ----
// The reviewer App's API as the loop's App client sees it. as: the account GitHub reports as the author (a forged token
// would be another account); replyFails: the post is lost; mutationFails: resolveReviewThread is refused. A resolved thread
// reads resolvedBy null, the case where GitHub's User-typed field cannot report the bot.
function appApi(w, { as = APP, replyFails = false, mutationFails = false } = {}) {
  const api = { replies: 0, mutations: 0, reviews: [] };
  api.post = async (p, body) => {
    if (p.includes("/replies")) {
      if (replyFails) throw new Error("HTTP 502");
      const r = { id: ids++, user: as, body: body.body, in_reply_to_id: Number(p.split("/").at(-2)), created_at: at() };
      api.replies++; w.reviewComments.push(r); return r;
    }
    if (p.endsWith("/reviews")) { const r = { id: ids++, user: as, state: body.event === "APPROVE" ? "APPROVED" : "COMMENTED", commit_id: body.commit_id, body: body.body }; api.reviews.push(r); return r; }
    throw new Error("unexpected App POST " + p);
  };
  api.graphql = async (q, v) => {
    if (mutationFails) throw new Error("Resource not accessible by integration");
    api.mutations++; const t = w.threads.find((x) => x.id === v.t); t.resolved = true; t.resolvedBy = null; return {};
  };
  return api;
}
const armedGate = (w) => codexReview({ comments: w.comments, reviewComments: w.reviewComments, threads: w.threads.map((x) => ({ resolved: x.resolved, resolvedBy: x.resolvedBy, firstCommentId: x.comments[0].databaseId })), head: w.pr.head.sha, rule: "qualified" }).state;
// A P1 fixed at F, slot 2 answered clear by Codex at F: the loop's next pass resolves it through the App.
function clearedByCodexAtF() {
  const w = world();
  const [p1] = w.ids;
  const a = w.step().actions.find((x) => x.kind === "assign");
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)), say(L.ackBody(a.key, "(author)")));
  w.pr = pr(F); w.reply(p1, "CODEX-FIX: " + F);
  w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + p1] });
  w.comments.push(summary(F, false));
  return { w, p1 };
}

test("V3-4 acceptance: the App clears a fixed P1 through the gate's own record; the armed gate then admits only that head", async (t) => {
  const { w, p1 } = clearedByCodexAtF();
  assert.equal(armedGate(w), "block", "before the App acts");
  const app = appApi(w);
  const d = w.step();
  const steps = await act({ gh: fakeApi(w), repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: d, mode: "on", deps: { reviewerApp: reviewerAppClient({ gh: app }) } });
  assert.ok(steps.some((s) => s.startsWith("resolved codex-7-" + p1)), steps.join("; "));
  assert.equal(app.replies, 1); assert.equal(app.mutations, 1);
  const r = w.reviewComments.at(-1);
  assert.equal(r.body.split("\n")[0], "CODEX-CLEARED: " + p1);
  // GitHub reads the App's resolution as resolvedBy null: the reply is what the gate reads.
  assert.equal(w.threads[0].resolvedBy, null);
  const gate = armedGate(w);
  const next = w.step();
  // Duplicate wake: the next pass finds the record and writes nothing more for it.
  assert.ok(!next.actions.some((x) => x.kind === "resolve"));
  canary(t, "V3-4 clearing path", "App clears the slot-2-cleared P1 (resolvedBy reads null)", "gate=pass approve=F", "gate=" + gate + " approve=" + (next.approve?.sha === F ? "F" : String(next.approve?.sha)));
  // A later push: the clearance stays (the finding is fixed), but approval and the Codex pass are for F only.
  w.pr = pr(B);
  assert.equal(w.step().approve, null);
  assert.equal(armedGate(w), "pending", "Codex has not reviewed B");
});

test("V3-4 acceptance: author-resolved P1, forged bot evidence, a lost App post and a refused resolve never clear the wrong thing", async (t) => {
  // Author-resolved P1: the loop stays blocked and the armed gate blocks.
  {
    const w = world();
    w.resolve(w.ids[0], { login: ME.login, databaseId: ME.id });
    assert.equal(w.step().state, "blocked");
    assert.equal(armedGate(w), "block");
    w.reply(w.ids[0], clearedBody(w.ids[0], "self-cleared"));
    assert.equal(w.step().state, "blocked", "the author's copy of the record");
    assert.equal(armedGate(w), "block");
  }
  // Forged bot evidence: a look-alike App (other id), a Codex impostor resolver, and an App client whose token is not the App's.
  const forged = [];
  {
    const w = world();
    w.reply(w.ids[0], clearedBody(w.ids[0], "x"), { ...APP, id: 1 });
    forged.push(armedGate(w));
    w.resolve(w.ids[0], { login: "chatgpt-codex-connector", databaseId: 1 });
    forged.push(armedGate(w));
    const { w: v } = clearedByCodexAtF();
    const app = appApi(v, { as: ME });
    await assert.rejects(act({ gh: fakeApi(v), repo: "modelplan/modelplan", n: 7, snap: v.snap(), decision: v.step(), mode: "on", deps: { reviewerApp: reviewerAppClient({ gh: app }) } }), /not posted as modelplan-reviewer/);
    assert.equal(app.mutations, 0, "no resolution after an unproven reply");
    forged.push(armedGate(v));
  }
  canary(t, "forged bot evidence", "look-alike App reply; Codex impostor resolver; App client on a non-App token", "block,block,block", forged.join(","));
  // Lost post: nothing is cleared and the next pass plans the same resolution again.
  {
    const { w } = clearedByCodexAtF();
    await assert.rejects(act({ gh: fakeApi(w), repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: w.step(), mode: "on", deps: { reviewerApp: reviewerAppClient({ gh: appApi(w, { replyFails: true }) }) } }), /502/);
    assert.equal(armedGate(w), "block");
    assert.ok(w.step().actions.some((x) => x.kind === "resolve"), "retried on the next pass");
  }
  // Resolve mutation refused: the clearance record stands, the thread stays visibly open.
  {
    const { w } = clearedByCodexAtF();
    const logs = [];
    await act({ gh: fakeApi(w), repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: w.step(), mode: "on", deps: { reviewerApp: reviewerAppClient({ gh: appApi(w, { mutationFails: true }), log: (s) => logs.push(s) }) } });
    assert.equal(w.threads[0].resolved, false);
    assert.equal(armedGate(w), "pass");
    assert.ok(logs.some((s) => /not resolved \(the clearance reply stands\)/.test(s)));
  }
});

test("V3-4 acceptance: an unrelated account's or a stale approval never stands in for the App's; tracked P2 proceeds; the switch stays unarmed", async () => {
  const w = world({ findings: [["P2", "scripts/tool.mjs"]] });
  w.reply(w.ids[0], "Tracked as follow-up #901.");
  w.comments.push(summary(A, false));
  assert.equal(w.step().approve?.sha, A, "tracked P2: the PR proceeds");
  for (const user of [ME, { ...APP, id: 1 }, { ...APP, type: "User" }, CODEX]) {
    w.appReviews = [{ user, state: "APPROVED", commit_id: A }];
    assert.equal(w.step().approve?.sha, A, "not the App: " + user.login + "/" + user.id);
  }
  w.appReviews = [{ user: APP, state: "APPROVED", commit_id: B }];
  assert.equal(w.step().approve?.sha, A, "a stale App approval does not carry to the head");
  // The App client submits the approval bound to the head and checks the API's answer.
  const app = appApi(w);
  const job = L.approvalJob(7, w.step().approve, "https://github.com/modelplan/modelplan/pull/7");
  const r = await reviewerAppClient({ gh: app }).approve(job);
  assert.equal(r.commit_id, A);
  await assert.rejects(reviewerAppClient({ gh: appApi(w, { as: ME }) }).approve(job), /not the App's/);
  // Unarmed by default: no job runs without the variable; shadow and on are separate jobs (the App key lives only in worker-on,
  // see codex-loop-arming.test.mjs); the gate keeps the legacy rule unless "on".
  const wf = readFileSync(root + ".github/workflows/codex-loop.yml", "utf8");
  assert.ok(/vars\.CODEX_LOOP_MODE == 'shadow'/.test(wf) && /vars\.CODEX_LOOP_MODE == 'on'/.test(wf));
  assert.ok(!/CODEX_LOOP_MODE: (?!\$\{\{ vars\.CODEX_LOOP_MODE \}\})/.test(wf), "the variable is only read, never set, by the workflow");
});

function fakeApi(w, { headAfterRead = null, graphqlFails = false, onPost = null, issueVisibleAfter = 0 } = {}) {
  const api = { writes: [], posted: [], issues: [], replies: [], listCalls: 0 };
  api.get = async (p) => {
    if (p.startsWith("/pulls/") && !p.includes("/", 7)) return headAfterRead ? { ...w.pr, head: { ...w.pr.head, sha: headAfterRead } } : w.pr;
    if (p.startsWith("/actions/workflows/ci.yml/runs")) return { workflow_runs: [{ status: "completed", conclusion: "success", created_at: at() }] };
    throw new Error("unexpected GET " + p);
  };
  api.all = async (p) => {
    if (p.endsWith("/reviews")) return w.reviews;
    if (p.endsWith("/files")) return [{ filename: "scripts/tool.mjs", status: "modified", patch: "@@\n+x" }];
    if (p.endsWith("/comments") && p.startsWith("/pulls/")) return w.reviewComments;
    if (p.endsWith("/comments")) return w.comments;
    // issueVisibleAfter: a new issue shows in the list only from the n-th list call after it was created (replication lag).
    if (p.startsWith("/issues?")) { api.listCalls++; return api.issues.filter((i) => api.listCalls >= (i.visibleFrom ?? 0)); }
    throw new Error("unexpected list " + p);
  };
  api.graphql = async () => { if (graphqlFails) throw new Error("boom"); return { repository: { pullRequest: { reviewThreads: { totalCount: w.threads.length, nodes: w.threads.map((t) => ({ id: t.id, isResolved: t.resolved, resolvedBy: t.resolvedBy, comments: { nodes: t.comments } })) } } } }; };
  api.post = async (p, body) => {
    api.writes.push("POST " + p);
    let out;
    if (p === "/issues") { const i = { number: 900 + api.issues.length, user: ME, state: "open", ...body, visibleFrom: api.listCalls + 1 + issueVisibleAfter }; api.issues.push(i); out = i; }
    else if (p.includes("/replies")) { const r = { root: Number(p.split("/").at(-2)), body: body.body }; api.replies.push(r); w.reviewComments.push({ id: ids++, user: ME, body: body.body, in_reply_to_id: r.root }); out = r; }
    else if (p.endsWith("/labels")) out = {};
    else { const c = { id: ids++, user: ME, body: body.body, created_at: at() }; api.posted.push(c); w.comments.push(c); out = c; }
    if (onPost) await onPost(p);
    return out;
  };
  api.patch = async (p, body) => {
    api.writes.push("PATCH " + p);
    const m = /^\/issues\/(\d+)$/.exec(p);
    if (m) Object.assign(api.issues.find((i) => i.number === Number(m[1])), body);
    return {};
  };
  return api;
}


// ---- macrevb-1540 round: scope cut, coverage, advisory tracking ----
// A P1 cut to a follow-up after slot 2 (Codex still reports it unresolved at F): the App's clearance record accounts for it.
function scopeCutAtF() {
  const w = world();
  const [p1] = w.ids;
  const a = w.step().actions.find((x) => x.kind === "assign");
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)), say(L.ackBody(a.key, "(author)")));
  w.pr = pr(F); w.reply(p1, "CODEX-FIX: " + F);
  w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + p1] });
  w.comments.push(summary(F, true));
  return { w, p1 };
}

test("macrevb-1540-1: an authenticated App clearance of the last scoped-out blocker lets the exact head pass, resolve mutation or not; everything unauthenticated still fails closed", async (t) => {
  for (const mutationFails of [false, true]) {
    const { w, p1 } = scopeCutAtF();
    assert.equal(armedGate(w), "block", "before the clearance");
    const d = w.step();
    assert.equal(d.state, "tracking");
    const app = appApi(w, { mutationFails });
    await act({ gh: fakeApi(w), repo: "modelplan/modelplan", n: 7, snap: w.snap(), decision: d, mode: "on", deps: { reviewerApp: reviewerAppClient({ gh: app }) } });
    assert.equal(w.reviewComments.at(-1).body.split("\n")[0], "CODEX-CLEARED: " + p1);
    assert.equal(codexState(w.comments).unresolved, true, "Codex still reports unresolved findings");
    canary(t, "scope-cut clearance", "summary unresolved at F; App cleared the last blocker; resolve " + (mutationFails ? "refused" : "ok"), "gate=pass approve=F", "gate=" + armedGate(w) + " approve=" + (w.step().approve?.sha === F ? "F" : String(w.step().approve?.sha)));
  }
  // Fail closed: no findings at all but an unresolved summary; a forged clearance; a clearance in another finding's thread; an author-resolved P1.
  const bare = world({ findings: [] }); bare.comments = [slotRec(1, A), summary(A, true)];
  assert.equal(armedGate(bare), "pending", "unresolved summary, nothing readable");
  const forged = scopeCutAtF();
  forged.w.reply(forged.p1, clearedBody(forged.p1, "forged"), ME);
  assert.equal(armedGate(forged.w), "block", "the author's CODEX-CLEARED reply clears nothing");
  const other = scopeCutAtF();
  const p2 = other.w.add("P1", "scripts/other.mjs", F);
  other.w.reply(p2, clearedBody(other.p1, "wrong thread"), APP);
  assert.equal(armedGate(other.w), "block", "a clearance names the finding of its own thread only");
  const selfRes = scopeCutAtF();
  selfRes.w.resolve(selfRes.p1, { login: ME.login });
  assert.equal(armedGate(selfRes.w), "block", "author-resolved P1 stays a blocker");
  // An unreadable thread read with an App record still cannot be told apart from a forged read of the replies: replies are REST, so the record stands.
  const ok = scopeCutAtF();
  ok.w.reply(ok.p1, clearedBody(ok.p1, "cut"), APP);
  assert.equal(armedGate(ok.w), "pass");
  assert.equal(codexReview({ comments: ok.w.comments, reviewComments: ok.w.reviewComments, threads: null, head: F, rule: "qualified" }).state, "pass", "the reply record does not depend on the thread read");
});

test("macrevb-1540-2: the App clears only what the answered slot covered; a later blocker outside its fix list is never cut", () => {
  for (const later of ["same-sha", "later-head"]) {
    const w = world({ head: F, findings: [["P1", "scripts/tool.mjs"]] });
    const [p1] = w.ids;
    w.reply(p1, "CODEX-FIX: " + F);
    w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
    w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + p1] });
    w.comments.push(summary(F, true));
    const p2 = later === "same-sha" ? w.add("P1", "scripts/later.mjs", A) : w.add("P1", "scripts/later.mjs", B);
    if (later === "later-head") w.pr = pr(B);
    const d = w.step();
    const resolves = d.actions.filter((x) => x.kind === "resolve").map((x) => x.finding);
    assert.deepEqual(resolves, ["codex-7-" + p1], later + ": only the covered finding is cut");
    assert.ok(!resolves.includes("codex-7-" + p2), later + ": the uncovered finding gets no App resolution");
    assert.equal(d.state, "blocked", later);
    assert.equal(d.approve, null);
  }
  // Proven fixes inside the slot keep the guard: the covered P1 alone is still cut to a follow-up.
  const w = world({ head: F, findings: [["P1", "scripts/tool.mjs"]] });
  const [p1] = w.ids;
  w.reply(p1, "CODEX-FIX: " + F);
  w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
  w.slot(2, F, "delta", "codex", { fixes: ["codex-7-" + p1] });
  w.comments.push(summary(F, true));
  const d = w.step();
  assert.equal(d.state, "tracking");
  assert.deepEqual(d.actions.filter((x) => x.kind === "resolve").map((x) => x.finding), ["codex-7-" + p1]);
});

test("macrevb-1540-3: a P2/P3 resolved by the qualified reviewer without a linked issue is tracked before approval; a linked one is reused", () => {
  const w = world({ findings: [["P2", "scripts/tool.mjs"]] });
  const [p2] = w.ids;
  w.comments.push(summary(A, false));
  w.resolve(p2, { login: "chatgpt-codex-connector", databaseId: CODEX.id });
  const d = w.step();
  assert.equal(d.state, "tracking");
  assert.deepEqual(d.actions.filter((x) => x.kind === "followup").map((x) => x.finding), ["codex-7-" + p2]);
  assert.equal(d.approve, null, "no approval before tracking");
  w.reply(p2, "Tracked as follow-up #901.");
  const e = w.step();
  assert.ok(!e.actions.some((x) => x.kind === "followup"), "the trusted linked issue is reused");
  assert.equal(e.approve?.sha, A);
});
