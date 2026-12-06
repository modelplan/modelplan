// SPDX-License-Identifier: MIT
// WP4 review loop (codex-loop.mjs, codex-loop-run.mjs). The replay fixtures are the ten real Codex reviews of
// codex-review-replay-1205 (scripts/testdata/codex-loop/replay-1205.json). Tests named "canary N" are the D571 break-it
// canaries: each injects one fault and reports expected vs observed through a CANARY diagnostic line.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as L from "../pr-review/codex-loop.mjs";
import { act, fileFollowup, loopOne } from "../pr-review/codex-loop-run.mjs";
import { codexReview } from "../merge-gates/codex.mjs";

const root = new URL("../..", import.meta.url).pathname;
const replay = JSON.parse(readFileSync(root + "scripts/testdata/codex-loop/replay-1205.json", "utf8"));
const ME = { login: "guanbear", id: 11829005, type: "User" };
const CODEX = { login: "chatgpt-codex-connector[bot]", id: 199175422, type: "Bot" };
const APP = { login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" };
const A = "a".repeat(40), F = "f".repeat(40), B = "b".repeat(40);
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

// A PR with Codex findings: world.add(sev, path) adds one finding (root comment + thread) to the review at reviewed sha.
function world({ head = A, reviewed = A, findings = [["P1", "scripts/tool.mjs"]] } = {}) {
  const w = { pr: pr(head), reviews: [{ id: 1, user: CODEX, state: "COMMENTED", commit_id: reviewed, submitted_at: at() }], reviewComments: [], threads: [], comments: [summary(reviewed)], slots: { slots: [], escapes: [] }, ciGreen: true, appReviews: [] };
  w.add = (sev, path) => {
    const id = ids++;
    w.reviewComments.push({ id, user: CODEX, body: "**![" + sev + " Badge](https://img.shields.io/badge/" + sev + "-x)  Something is wrong in " + path + "**\n\ndetail", path, line: 3, commit_id: reviewed, original_commit_id: reviewed, in_reply_to_id: null, pull_request_review_id: 1, created_at: at() });
    w.threads.push({ id: "T_" + id, resolved: false, resolvedBy: null, comments: [{ databaseId: id, author: { login: "chatgpt-codex-connector" } }] });
    return id;
  };
  w.reply = (rootId, body, user = ME) => w.reviewComments.push({ id: ids++, user, body, in_reply_to_id: rootId, created_at: at() });
  w.resolve = (rootId, by) => { const t = w.threads.find((x) => x.comments[0].databaseId === rootId); t.resolved = true; t.resolvedBy = by; };
  w.ids = findings.map(([s, p]) => w.add(s, p));
  w.step = () => L.nextStep(w);
  return w;
}
const kinds = (d) => d.actions.map((a) => a.kind).join(",");

// ---- Replay: the ten real reviews ----
const users = { "chatgpt-codex-connector[bot]": CODEX, guanbear: ME };
function atReview(n) {
  const x = replay.prs[n], r1 = x.reviews[0];
  const roots = x.reviewComments.filter((c) => !c.in_reply_to_id && c.pull_request_review_id === r1.id);
  const rootIds = new Set(roots.map((c) => c.id));
  return { pr: { ...pr(r1.commit_id), number: Number(n) }, reviews: [r1], reviewComments: roots, threads: x.threads.filter((t) => rootIds.has(t.comments[0].databaseId)).map((t) => ({ ...t, resolved: false, comments: t.comments.slice(0, 1) })),
    // The summary comment is edited in place by Codex, so its state at review time is not on GitHub any more: it is restated
    // here as "completed at the reviewed commit, findings unresolved", which is what the review itself shows.
    comments: [{ ...summary(r1.commit_id), created_at: r1.submitted_at, updated_at: r1.submitted_at }], slots: { slots: [], escapes: [] }, ciGreen: true, appReviews: [] };
}
const nowSnap = (n) => { const x = replay.prs[n]; return { pr: { ...pr(x.headNow), number: Number(n) }, reviews: x.reviews, reviewComments: x.reviewComments, threads: x.threads, comments: x.comments, slots: { slots: [], escapes: [] }, ciGreen: true, appReviews: [] }; };
const EXPECT = { 1492: ["tracking", 1], 1494: ["blocked", 0], 1503: ["tracking", 2], 1506: ["tracking", 1], 1507: ["tracking", 1], 1508: ["blocked", 0], 1509: ["tracking", 1], 1510: ["tracking", 1], 1419: ["tracking", 1], 1515: ["tracking", 2] };

test("replay at review time: the two P1s are assigned, every P2 gets exactly one follow-up, nothing is approved yet", () => {
  assert.equal(Object.keys(replay.prs).length, 10);
  let p1 = 0, p2 = 0;
  for (const [n, [state, followups]] of Object.entries(EXPECT)) {
    const d = L.nextStep(atReview(n));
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
    const d = L.nextStep(s);
    assert.equal(d.state, "ready", "#" + n + ": " + d.why);
    assert.deepEqual(d.approve, { sha: s.pr.head.sha, lane: "(codex)", slot: null }, "#" + n);
    // The same evidence one push later approves nothing.
    assert.equal(L.nextStep({ ...s, pr: { ...s.pr, head: { ...s.pr.head, sha: B } } }).approve, null, "#" + n + " after a push");
  }
});

test("replay as of today: existing follow-up replies are reused (no duplicate issue), the P1s stay blocked, approval only at a Codex-reviewed head", () => {
  for (const n of Object.keys(replay.prs)) {
    const s = nowSnap(n), d = L.nextStep(s);
    const replied = new Set(s.reviewComments.filter((c) => c.in_reply_to_id && c.user.login === "guanbear").map((c) => c.in_reply_to_id));
    for (const a of d.actions.filter((a) => a.kind === "followup")) assert.ok(!replied.has(Number(a.finding.split("-").at(-1))), "#" + n + " re-files " + a.finding);
    if (n === "1494" || n === "1508") assert.equal(d.state, "blocked", "#" + n + " P1 never resolved by a qualified reviewer");
  }
  // #1515: the two P2s of the first review are tracked (#1517, #1518); only the third (second review) needs one.
  assert.deepEqual(L.nextStep(nowSnap(1515)).actions.filter((a) => a.kind === "followup").map((a) => a.finding), ["codex-1515-4812003640"]);
  // Each PR's state on the real records (head = today's PR head, as if still open).
  const got = Object.fromEntries(Object.keys(replay.prs).map((n) => { const d = L.nextStep(nowSnap(n)); return [n, d.state + (d.approve ? "@" + d.approve.sha.slice(0, 8) : "")]; }));
  assert.deepEqual(got, {
    1419: "pending", 1492: "pending", 1503: "pending", // Codex reviewed an older commit than the head: nothing to approve
    1506: "pending", // Codex's summary still says "running"
    1494: "blocked", 1508: "blocked",
    1507: "ready@a0e6610d", // Codex reviewed the head; its one P2 is tracked as #1525
    1509: "tracking", 1510: "tracking", 1515: "tracking", // a P2 without a follow-up yet
  });
  // #1494: the P1 was answered with a follow-up reply but its thread is open: the loop still holds it.
  assert.equal(L.nextStep(nowSnap(1494)).state, "blocked");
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
  w.slots.slots.push({ n: 1, sha: A, scope: "full", lane: "(codex)" });
  const a = w.step().actions.find((x) => x.kind === "assign");
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)), say(L.ackBody(a.key, "(author)")));
  assert.equal(w.step().state, "blocked", "no fix yet");
  w.pr = pr(F); w.reply(p1, "CODEX-FIX: " + F);
  w.ciGreen = false;
  assert.equal(w.step().state, "pending", "CI not green at the fix head");
  w.ciGreen = true;
  const rr = w.step();
  assert.deepEqual(rr.actions.at(-1), { kind: "rereview", slot: 2, sha: F, base: A, fixes: ["codex-7-" + p1] });
  w.slots.slots.push({ n: 2, sha: F, scope: "delta", lane: "(codex)" });
  assert.equal(w.step().state, "pending", "slot 2 in flight");
  assert.ok(!w.step().actions.some((x) => x.kind === "rereview"), "no second request while slot 2 is in flight");
  w.comments.push(summary(F, false));
  const clear = w.step();
  assert.deepEqual(clear.actions.filter((x) => x.kind === "resolve").map((x) => [x.finding, x.followup]), [["codex-7-" + p1, false]]);
  w.resolve(p1, { login: "modelplan-reviewer" });
  const done = w.step();
  canary(t, "P1 fix loop", "P1 open at A; fix pushed as F", "approve=F slot=2", "approve=" + (done.approve?.sha === F ? "F" : String(done.approve?.sha)) + " slot=" + done.approve?.slot);
  // Fault: the approval decision for F is replayed after another push (head B): nothing is approved.
  w.pr = pr(B);
  assert.equal(w.step().approve, null);
});

test("canary 3: a disputed finding stays blocking until the qualified reviewer resolves it; a self-resolved thread does not count", (t) => {
  const w = world();
  const [p1] = w.ids;
  w.slots.slots.push({ n: 1, sha: A, scope: "full", lane: "(codex)" });
  const a = w.step().actions.find((x) => x.kind === "assign");
  w.comments.push(say(L.assignBody(7, A, a.key, L.collectFindings(w).findings)));
  w.reply(p1, "CODEX-DISPUTE: the guard on line 3 already rejects this input; see scripts/tests/tool.test.mjs case 4");
  // Fault: the author account resolves its own disputed thread. The gate's Codex reading now passes (a gate hook is listed),
  // the loop must not.
  w.resolve(p1, { login: "guanbear" });
  w.comments.push(summary(A, false));
  const gate = codexReview({ comments: w.comments, reviewComments: w.reviewComments, threads: w.threads.map((x) => ({ resolved: x.resolved, firstCommentId: x.comments[0].databaseId })), head: A }).state;
  const d = w.step();
  canary(t, "disputed finding", "author self-resolves its disputed P1 thread", "loop=rereview approve=none", "loop=" + d.state + " approve=" + (d.approve ? d.approve.sha.slice(0, 8) : "none"));
  assert.equal(gate, "pass", "documents the gate hook: codex.mjs counts any resolver (WP3-lane change)");
  // A dispute alone (no new commit) re-reviews the same head in slot 2.
  assert.deepEqual(d.actions.at(-1), { kind: "rereview", slot: 2, sha: A, base: A, fixes: ["codex-7-" + p1] });
  // Codex at slot 2 still reports it unresolved: no third request; non-risk, so the reviewer App files a follow-up and resolves.
  w.slots.slots.push({ n: 2, sha: A, scope: "delta", lane: "(codex)" });
  w.comments.push(summary(A, true));
  const after = w.step();
  assert.equal(after.state, "tracking");
  assert.deepEqual(after.actions.filter((x) => x.kind === "resolve").map((x) => x.followup), [true]);
  assert.ok(!after.actions.some((x) => x.kind === "rereview"));
});

test("canary 4: #1515's two P2s become exactly two follow-up issues, then the PR proceeds on slot 1", async (t) => {
  const s = atReview(1515);
  const d = L.nextStep(s);
  const fus = d.actions.filter((a) => a.kind === "followup");
  // Run the on-mode actions against a fake API twice (a duplicate event): issues are created once each.
  const api = fakeApi(s);
  await act({ gh: api, repo: "modelplan/modelplan", n: 1515, snap: s, decision: d, mode: "on", deps: {} });
  // The second event arrives before the replies are visible (lost reply): the issue marker is found and reused.
  await act({ gh: api, repo: "modelplan/modelplan", n: 1515, snap: s, decision: d, mode: "on", deps: {} });
  canary(t, "#1515 two P2s", "two P2 findings; the follow-up pass runs twice", "issues=2", "issues=" + api.issues.length);
  assert.equal(fus.length, 2);
  for (const r of api.replies.slice(0, 2)) s.reviewComments.push({ id: ids++, user: ME, body: r.body, in_reply_to_id: r.root });
  const next = L.nextStep(s);
  assert.equal(next.state, "ready");
  assert.equal(next.approve.sha, s.pr.head.sha);
});

test("canary 5: no obsolete-head approval", async (t) => {
  const w = world({ findings: [] });
  w.comments = [summary(A, false)];
  assert.equal(w.step().approve.sha, A);
  // Fault 1: the Codex pass is for A, the head is now B.
  w.pr = pr(B);
  const d = w.step();
  // Fault 2: the head moves between the read and the approval write.
  w.pr = pr(A);
  const api = fakeApi(w, { headAfterRead: B });
  const approved = [];
  const steps = await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w, decision: w.step(), mode: "on", deps: { reviewerApp: { approve: (j) => approved.push(j), resolve() {} } } });
  canary(t, "obsolete-head approval", "pass at A, head B; and head moves A->B before the write", "approve=none approvals=0", "approve=" + (d.approve ? d.approve.sha.slice(0, 8) : "none") + " approvals=" + approved.length);
  assert.ok(steps.includes("head moved; nothing approved"));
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
    w.slots.slots.push({ n: 1, sha: A, scope: "full", lane: "(codex)" }, { n: 2, sha: F, scope: "delta", lane: "(codex)" });
    w.reply(p1, "CODEX-FIX: " + F);
    w.comments.push(say(L.assignBody(7, A, L.assignKey(7, L.collectFindings(w).findings), L.collectFindings(w).findings)));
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
  w.slots = L.readSlots([...w.comments, say("REVIEW-SLOT: 1/2 @ " + A + " full (codex)"), say("REVIEW-SLOT: 2/2 @ " + F + " delta (codex)")]);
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
  w3.comments = [summary(A, true)];
  w3.threads = w3.threads.slice(0, 1);
  const d3 = w3.step();
  canary(t, "unreadable evidence", "threads unreadable; finding without severity; one thread missing from the read", "pending/0 pending/0 pending/none",
    d1.state + "/" + d1.actions.length + " " + d2.state + "/" + d2.actions.length + " " + d3.state + "/" + (d3.approve ? d3.approve.sha.slice(0, 8) : "none"));
});

test("look-alike accounts: a Codex impostor finding and an impostor fix link count for nothing", () => {
  const w = world({ findings: [] });
  w.comments = [summary(A, false)];
  w.reviewComments.push({ id: ids++, user: { ...CODEX, id: 1 }, body: "**![P1 Badge](x)** fake", path: "a", in_reply_to_id: null, pull_request_review_id: 1, original_commit_id: A });
  assert.equal(w.step().state, "ready");
  const v = world();
  v.reply(v.ids[0], "CODEX-FIX: " + F, { login: "guanbear", id: 2 });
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
  w.slots.slots.push({ n: 1, sha: A, scope: "full", lane: "(codex)" });
  const api = fakeApi(w);
  const d = w.step();
  const sh = await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w, decision: d, mode: "shadow" });
  assert.ok(sh.length && sh.every((s) => s.startsWith("would ")));
  assert.deepEqual(await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w, decision: d, mode: "off" }), []);
  assert.equal(api.writes.length, 0);
  await act({ gh: api, repo: "modelplan/modelplan", n: 7, snap: w, decision: d, mode: "on" });
  assert.deepEqual(api.writes.map((x) => x.split(" ")[0]), ["POST", "POST"], "fix list + assignment");
  // Fix linked, CI green: the re-review needs a granted slot.
  w.comments.push(...api.posted);
  w.pr = pr(F); w.reply(w.ids[0], "CODEX-FIX: " + F);
  const rr = w.step();
  assert.equal(rr.state, "rereview");
  const api2 = fakeApi(w);
  const s1 = await act({ gh: api2, repo: "modelplan/modelplan", n: 7, snap: w, decision: rr, mode: "on", deps: {} });
  assert.ok(s1.includes("re-review waits for the D567 slot dispatcher"));
  const s2 = await act({ gh: api2, repo: "modelplan/modelplan", n: 7, snap: w, decision: rr, mode: "on", deps: { dispatcher: { reserve: () => ({ granted: false, reason: "two slots spent" }) } } });
  assert.ok(s2.includes("slot refused: two slots spent"));
  assert.ok(!api2.posted.some((c) => c.body.startsWith("@codex review")));
  const seen = [];
  await act({ gh: api2, repo: "modelplan/modelplan", n: 7, snap: w, decision: rr, mode: "on", deps: { dispatcher: { reserve: (r) => { seen.push(r); return { granted: true, slot: 2 }; } } } });
  assert.deepEqual(seen[0], { key: "pr:modelplan/modelplan#7", sha: F, scope: "delta", lane: "(codex)", base: A, fixes: ["codex-7-" + w.ids[0]] });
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

// A fake GitHub API over a world/snapshot. headAfterRead: the head the PR reports from now on (it moved after the snapshot).
function fakeApi(w, { headAfterRead = null, graphqlFails = false } = {}) {
  const api = { writes: [], posted: [], issues: [], replies: [] };
  api.get = async (p) => {
    if (p.startsWith("/pulls/") && !p.includes("/", 7)) return headAfterRead ? { ...w.pr, head: { ...w.pr.head, sha: headAfterRead } } : w.pr;
    if (p.startsWith("/actions/workflows/ci.yml/runs")) return { workflow_runs: [{ status: "completed", conclusion: "success", created_at: at() }] };
    throw new Error("unexpected GET " + p);
  };
  api.all = async (p) => {
    if (p.endsWith("/reviews")) return w.reviews;
    if (p.endsWith("/comments") && p.startsWith("/pulls/")) return w.reviewComments;
    if (p.endsWith("/comments")) return w.comments;
    if (p.startsWith("/issues?")) return api.issues;
    throw new Error("unexpected list " + p);
  };
  api.graphql = async () => { if (graphqlFails) throw new Error("boom"); return { repository: { pullRequest: { reviewThreads: { totalCount: w.threads.length, nodes: w.threads.map((t) => ({ id: t.id, isResolved: t.resolved, resolvedBy: t.resolvedBy, comments: { nodes: t.comments } })) } } } }; };
  api.post = async (p, body) => {
    api.writes.push("POST " + p);
    if (p === "/issues") { const i = { number: 900 + api.issues.length, user: ME, ...body }; api.issues.push(i); return i; }
    if (p.includes("/replies")) { const r = { root: Number(p.split("/").at(-2)), body: body.body }; api.replies.push(r); return r; }
    const c = { id: ids++, user: ME, body: body.body, created_at: at() };
    api.posted.push(c);
    return c;
  };
  api.patch = async (p) => { api.writes.push("PATCH " + p); return {}; };
  return api;
}
