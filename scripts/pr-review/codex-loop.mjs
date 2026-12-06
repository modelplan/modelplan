// SPDX-License-Identifier: MIT
// WP4 (merge pipeline v2, D582(a) draft): close the Codex review loop. Pure functions, no I/O; codex-loop-run.mjs reads
// GitHub and acts, behind vars.CODEX_LOOP_MODE (unset/off = nothing runs; shadow = read and report only; on = act).
//
// One pass over one PR at its current head decides, in this order (fail closed; silence never passes):
//  1. Collect. The official Codex app's inline findings (codex.mjs isCodexBot: login, numeric id, type) at the head they
//     were raised on, joined to their review threads. One fix list per PR, keyed by reviewed SHA and thread ID. Unreadable
//     threads or a finding without a readable severity: pending, nothing else happens.
//  2. Track. Every P2/P3 finding gets ONE linked follow-up issue (an existing trusted "follow-up #N" reply in its thread
//     counts); P2/P3 never block.
//  3. Fix. Open P0/P1 findings are blockers. They go together, as ONE assignment record (CODEX-FIX-ASSIGN, key derived from
//     the reviewed SHA and the finding set), to the PR's author lane through the coordinator's delivery path, which posts
//     CODEX-FIX-ACK once delivered and retries until then. Duplicate events find the same key and add nothing.
//     The fixer links each thread ("CODEX-FIX: <sha>") or disputes it with evidence ("CODEX-DISPUTE: <evidence>").
//     A blocker is cleared only when its thread is resolved by a qualified reviewer (the Codex app or the
//     modelplan-reviewer App, #1478); a thread the author account resolved itself stays a blocker.
//  4. Re-review. All blockers linked and CI green at the head: request review slot 2 (D567), delta-only against slot 1's
//     findings, at this exact head. After slot 2 there is no third request: residual non-risk blockers become follow-ups
//     resolved by the reviewer App (scope cut); an evidenced D520 risk parks the PR for the owner. D569 allows one
//     coordinator-authorized extra delta (a recorded escape) per head.
//  5. Land. No blocker, every advisory finding tracked, and the gate's own Codex reading (codex.mjs codexReview) is a pass
//     at the CURRENT head: the reviewer App approves that exact commit (#1478); #1482 arms auto-merge; GitHub requires the
//     combined-SHA checks. A pass at any other commit approves nothing.
import { codexReview, codexState, findingSeverity, isCodexBot } from "../merge-gates/codex.mjs";
import { isTrusted, sensitiveReview } from "../merge-gates/rules.mjs";

export const LOOP_LANE = "(codex)";
export const REVIEWER_APP_BOT = Object.freeze({ login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" });
// GraphQL names bots without the "[bot]" suffix; REST with it. Both are compared without it.
const bare = (login) => String(login ?? "").replace(/\[bot\]$/, "").toLowerCase();
export const QUALIFIED_RESOLVERS = Object.freeze(["chatgpt-codex-connector", "modelplan-reviewer"]);
export const isQualifiedResolver = (u) => !!u && QUALIFIED_RESOLVERS.includes(bare(u.login));
export const ACK_WAIT_MS = 15 * 60 * 1000;
const SHA = /^[0-9a-f]{40}$/;

// vars.CODEX_LOOP_MODE: "shadow" or "on"; anything else (unset, empty, "off", a typo) is off.
export function loopMode(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "shadow" || s === "on" ? s : "off";
}

const firstLine = (b) => String(b ?? "").split("\n")[0].replace(/\r$/, "").trim();
const FIX_RE = /^CODEX-FIX: ([0-9a-f]{40})$/;
const DISPUTE_RE = /^CODEX-DISPUTE: (\S.{19,})$/;
const FOLLOWUP_RE = /follow-up(?: in)? (?:#|https:\/\/github\.com\/modelplan\/modelplan\/issues\/)([1-9][0-9]*)\b/i;

// The 32-bit FNV-1a of a string, as 8 hex digits (a stable short key; not a security boundary).
export function fnv(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

// One finding per Codex root comment. threads: [{ id, resolved, resolvedBy: {login}|null, comments: [{ databaseId,
// author: {login}, body, createdAt }] }] (GraphQL), or null when unreadable. reviews: REST /pulls/{n}/reviews (the reviewed
// SHA is the commit of the Codex review the comment belongs to). Returns { readable, why, findings }.
export function collectFindings({ pr, reviews = [], reviewComments = [], threads }) {
  const roots = reviewComments.filter((c) => isCodexBot(c.user) && !c.in_reply_to_id);
  if (!roots.length) return { readable: true, why: "no Codex findings", findings: [] };
  if (!Array.isArray(threads)) return { readable: false, why: "Codex finding threads unreadable", findings: [] };
  const reviewSha = new Map(reviews.filter((r) => isCodexBot(r.user)).map((r) => [r.id, String(r.commit_id ?? "").toLowerCase()]));
  const byFirst = new Map(threads.map((t) => [t?.comments?.[0]?.databaseId ?? t?.firstCommentId, t]));
  const findings = [];
  for (const c of [...roots].sort((a, b) => a.id - b.id)) {
    const t = byFirst.get(c.id);
    if (!t) return { readable: false, why: "a Codex finding has no readable thread", findings: [] };
    const sev = findingSeverity(c.body);
    if (!sev) return { readable: false, why: "a Codex finding has no readable severity", findings: [] };
    const reviewedSha = reviewSha.get(c.pull_request_review_id) || String(c.original_commit_id ?? "").toLowerCase();
    if (!SHA.test(reviewedSha)) return { readable: false, why: "a Codex finding names no reviewed commit", findings: [] };
    // Replies by the trusted (author) account. GraphQL thread comments carry the login only; the REST reply list carries
    // login + id, so a reply counts only when the REST copy proves the author.
    const restReplies = reviewComments.filter((r) => r.in_reply_to_id === c.id && isTrusted(r.user));
    let fix = null, dispute = null, followup = null;
    for (const r of restReplies.sort((a, b) => a.id - b.id)) {
      const l = firstLine(r.body);
      const f = FIX_RE.exec(l), d = DISPUTE_RE.exec(l), u = FOLLOWUP_RE.exec(String(r.body ?? ""));
      if (f) fix = { sha: f[1], replyId: r.id };
      if (d) dispute = { evidence: d[1], replyId: r.id };
      if (u && !followup) followup = Number(u[1]);
    }
    const resolved = t.resolved === true;
    findings.push({
      id: "codex-" + (pr?.number ?? 0) + "-" + c.id, commentId: c.id, threadId: String(t.id ?? ""), reviewedSha, sev,
      blocking: sev === "P0" || sev === "P1", path: String(c.path ?? ""), line: c.line ?? c.original_line ?? null,
      claim: claimOf(c.body), resolved, qualifiedResolved: resolved && isQualifiedResolver(t.resolvedBy), fix, dispute, followup,
    });
  }
  return { readable: true, why: findings.length + " Codex finding(s)", findings };
}

// The finding's title line without badges, links or markup (fixed-length, for the fix list and issue titles).
export function claimOf(body) {
  const l = String(body ?? "").split("\n").map((x) => x.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/<[^>]+>/g, "").replace(/[*_\x60]/g, "").trim()).find(Boolean) ?? "";
  return l.replace(/\s+/g, " ").slice(0, 140);
}

// ---- Records (issue comments by the trusted account; first line is the record, the rest is for humans) ----
export const FIX_LIST_MARK = "<!-- codex-fix-list:v1 -->";
export const fixListFirst = (n) => "CODEX-FIX-LIST: #" + n;
export function fixListBody(pr, findings) {
  const rows = findings.map((f) => "| " + f.id + " | " + f.sev + " | " + f.reviewedSha.slice(0, 8) + " | \x60" + f.path + (f.line ? ":" + f.line : "") + "\x60 | " +
    status(f) + " | " + f.claim.replace(/\|/g, "/") + " |");
  const data = findings.map((f) => ({ key: f.reviewedSha + ":" + f.threadId, id: f.id, sev: f.sev, status: status(f), followup: f.followup, fix: f.fix?.sha ?? null }));
  return [fixListFirst(pr), "", "Codex findings on this PR, one row per review thread (WP4). P0/P1 block until a qualified reviewer resolves the thread; P2/P3 are tracked as follow-ups.", "",
    "| id | sev | reviewed | where | status | claim |", "|---|---|---|---|---|---|", ...rows, "", FIX_LIST_MARK, "<!-- codex-fix-list-data " + JSON.stringify(data) + " -->"].join("\n");
}
export function status(f) {
  if (f.qualifiedResolved) return "resolved";
  if (!f.blocking) return f.followup ? "follow-up #" + f.followup : "needs follow-up";
  if (f.dispute) return "disputed";
  if (f.fix) return "fix " + f.fix.sha.slice(0, 8);
  return "open";
}
// The one fix list: the oldest trusted comment that starts with the record line (later copies are ignored and never edited).
export const fixListComment = (comments, n) => [...comments].filter((c) => isTrusted(c.user) && firstLine(c.body) === fixListFirst(n)).sort((a, b) => a.id - b.id)[0] ?? null;

export const ASSIGN_RE = /^CODEX-FIX-ASSIGN: #([1-9][0-9]*) @ ([0-9a-f]{40}) key=([0-9a-z-]+) findings=([0-9a-z,-]+)$/;
export const ACK_RE = /^CODEX-FIX-ACK: key=([0-9a-z-]+) lane=\(([a-z0-9-]+)\)$/;
export const assignKey = (n, blockers) => n + "-" + fnv(blockers.map((f) => f.reviewedSha + ":" + f.id).sort().join(","));
export const assignBody = (n, head, key, blockers) => ["CODEX-FIX-ASSIGN: #" + n + " @ " + head + " key=" + key + " findings=" + blockers.map((f) => f.id).join(","), "",
  "Codex P0/P1 finding(s) for the author lane, delivered together. Verify the head is " + head + ", fix, test, push once, then reply on each thread with",
  "\x60CODEX-FIX: <fix sha>\x60, or \x60CODEX-DISPUTE: <evidence>\x60 for a false positive. Only the qualified reviewer resolves a thread.",
  ...blockers.map((f) => "- " + f.id + " (" + f.sev + ") \x60" + f.path + "\x60: " + f.claim)].join("\n");
export const ackBody = (key, lane) => "CODEX-FIX-ACK: key=" + key + " lane=" + lane;

export function assignments(comments = []) {
  const out = new Map();
  for (const c of [...comments].filter((x) => isTrusted(x.user)).sort((a, b) => a.id - b.id)) {
    const l = firstLine(c.body), a = ASSIGN_RE.exec(l), k = ACK_RE.exec(l);
    if (a && !out.has(a[3])) out.set(a[3], { key: a[3], pr: Number(a[1]), head: a[2], findings: a[4].split(","), at: String(c.created_at ?? ""), commentId: c.id, ack: null });
    if (k && out.has(k[1]) && !out.get(k[1]).ack) out.get(k[1]).ack = { lane: "(" + k[2] + ")", at: String(c.created_at ?? "") };
  }
  return [...out.values()];
}
// For the coordinator's delivery pass (autofix path): assignments not yet acknowledged; it delivers each with deliver.sh and
// posts ackBody(key, lane) only after deliver.sh exits 0, so an undelivered assignment is retried on every pass.
export const pendingAssignments = (comments) => assignments(comments).filter((a) => !a.ack);

// ---- Review slots (D567) ----
// The dispatcher's record format (review-slots-design.md section 2): "REVIEW-SLOT: <n>/2 @ <sha> full|delta|migrated (<lane>)",
// trusted author, lowest comment id per slot number wins. A slot has a result once its reviewer answered at its sha.
// This reader is the interface WP4 needs from D567's slots.mjs; parseSlots replaces it when that lands.
const SLOT_RE = /^REVIEW-SLOT: ([12])\/2 @ ([0-9a-f]{40}) (full|delta|migrated) \(([a-z0-9-]+)\)$/;
const ESCAPE_RE = /^REVIEW-SLOT-ESCAPE: \+1 @ ([0-9a-f]{40}) finding=(\S+) reason=(\S.*)$/;
export function readSlots(comments = []) {
  const slots = [], escapes = [];
  for (const c of [...comments].filter((x) => isTrusted(x.user)).sort((a, b) => a.id - b.id)) {
    const l = firstLine(c.body), m = SLOT_RE.exec(l), e = ESCAPE_RE.exec(l);
    if (m && !slots.some((s) => s.n === Number(m[1]))) slots.push({ n: Number(m[1]), sha: m[2], scope: m[3], lane: "(" + m[4] + ")", commentId: c.id });
    if (e) escapes.push({ sha: e[1], finding: e[2], reason: e[3], commentId: c.id });
  }
  return { slots: slots.sort((a, b) => a.n - b.n), escapes };
}

// D520 risk: the finding blocks and its file is a credential, privacy/consent or CI-trust path (the gate's own classifier;
// no diff is passed, so a CI file counts as CI-trust: fail closed).
export const isRisk = (f) => f.blocking && sensitiveReview({ files: [{ filename: f.path }] }).sensitive;

// ---- The decision ----
// snap: { pr, reviews, reviewComments, threads, comments, slots: readSlots() shape or null (no dispatcher), ciGreen
// (ci.yml passed at the head: true/false/null unknown), appReviews (REST reviews by the reviewer App), now }.
// Returns { state, why, actions, approve }. state: none|pending|blocked|tracking|rereview|parked|ready.
// actions (the I/O half performs them in order): fixlist | followup{finding} | assign{key, findings} | rereview{slot, sha,
// base, fixes, escape?} | resolve{finding, followup?} | park{reason}. approve: null or { sha, lane, slot } (exact head only).
export function nextStep(snap) {
  const { pr, reviews = [], reviewComments = [], threads, comments = [], slots = null, ciGreen = null, appReviews = [] } = snap;
  const out = (state, why, actions = [], approve = null) => ({ state, why, actions, approve });
  const head = String(pr?.head?.sha ?? "");
  if (!SHA.test(head)) return out("none", "no head");
  if (pr.state !== "open" || pr.draft) return out("none", "not an open ready PR");
  if (!isTrusted(pr.user) || pr.head?.repo?.full_name !== pr.base?.repo?.full_name) return out("none", "not a trusted same-repository PR");
  const col = collectFindings({ pr, reviews, reviewComments, threads });
  if (!col.readable) return out("pending", col.why);
  const fs = col.findings;
  const actions = fs.length ? [{ kind: "fixlist" }] : [];
  // 2. Track: one follow-up per advisory finding that has none and is not already resolved by a qualified reviewer.
  const untracked = fs.filter((f) => !f.blocking && !f.followup && !f.qualifiedResolved);
  for (const f of untracked) actions.push({ kind: "followup", finding: f.id });
  const blockers = fs.filter((f) => f.blocking && !f.qualifiedResolved);
  const sl = slots ?? { slots: [], escapes: [] };
  const s1 = sl.slots.find((s) => s.n === 1), s2 = sl.slots.find((s) => s.n === 2);
  const st = codexState(comments);
  const codexAt = (sha) => !!st && !st.unreadable && st.sha === sha && st.status === "completed";
  // A slot is answered by Codex's completed review at its sha, or by a workflow VERDICT there (the same-slot fallback, D566).
  const verdictAt = (sha) => comments.some((c) => isTrusted(c.user) && String(c.body ?? "").split("\n").some((l) => new RegExp("^VERDICT: (?:merge|block) @ " + sha + "\\b").test(l)));
  const answeredAt = (sha) => codexAt(sha) || verdictAt(sha);
  if (blockers.length) {
    // 4b. After slot 2 answered: no third request. Risk parks; the rest is cut to follow-ups the reviewer App resolves.
    if (s2 && answeredAt(s2.sha)) {
      const esc = sl.escapes.find((e) => e.sha === head && !sl.slots.some((s) => s.n > 2));
      if (esc && blockers.every((f) => f.fix || f.dispute) && head !== s2.sha && ciGreen === true)
        return out("rereview", "coordinator escape (D569): one extra delta", [...actions, { kind: "rereview", slot: 3, sha: head, base: s2.sha, fixes: blockers.map((f) => f.id), escape: esc.commentId }]);
      // Codex's own re-review at slot 2 reports nothing unresolved: it cleared the fixed and disputed findings; the reviewer App
      // resolves those threads (the qualified reviewer's decision, recorded on GitHub), no follow-up.
      if (codexAt(s2.sha) && st.unresolved === false) {
        for (const f of blockers) actions.push({ kind: "resolve", finding: f.id, followup: false, why: "Codex re-review at " + s2.sha.slice(0, 8) + " reports no unresolved findings" });
        return out("tracking", "slot 2 cleared " + blockers.length + " blocker(s); resolving their threads", actions);
      }
      const risk = blockers.filter(isRisk);
      if (risk.length) return out("parked", "evidenced D520 risk after slot 2: " + risk.map((f) => f.id).join(","), [...actions, { kind: "park", reason: "d520-risk", findings: risk.map((f) => f.id) }]);
      for (const f of blockers) actions.push({ kind: "resolve", finding: f.id, followup: !f.followup, why: "cut to a follow-up after slot 2 (D567)" });
      return out("tracking", "slot 2 answered; " + blockers.length + " blocker(s) cut to follow-ups (D567)", actions);
    }
    if (s2) return out("pending", "slot 2 reserved at " + s2.sha.slice(0, 8) + "; waiting for its answer", actions);
    // 3. Fix: one assignment for the current blocker set.
    const key = assignKey(pr.number, blockers);
    const as = assignments(comments);
    const mine = as.find((a) => a.key === key) ?? as.find((a) => blockers.every((f) => a.findings.includes(f.id)));
    if (!mine) return out("blocked", blockers.length + " Codex P0/P1 blocker(s); assigning to the author lane", [...actions, { kind: "assign", key, findings: blockers.map((f) => f.id) }]);
    const unlinked = blockers.filter((f) => !f.fix && !f.dispute);
    if (unlinked.length) return out("blocked", "assignment " + mine.key + (mine.ack ? " delivered to " + mine.ack.lane : " not yet acknowledged") + "; " + unlinked.length + " blocker(s) without a fix or dispute", actions);
    // 4a. Re-review: slot 2, delta-only, at the exact head, once CI is green there.
    if (!slots) return out("pending", "blockers linked; the D567 slot dispatcher is not available, so no re-review is requested", actions);
    if (!s1) return out("pending", "blockers linked but slot 1 has no record; the dispatcher must record it first", actions);
    if (ciGreen !== true) return out("pending", "blockers linked; waiting for green CI at " + head.slice(0, 8), actions);
    return out("rereview", "request slot 2 (delta) at " + head.slice(0, 8), [...actions, { kind: "rereview", slot: 2, sha: head, base: s1.sha, fixes: blockers.map((f) => f.id) }]);
  }
  // 5. Land: every advisory finding tracked, and the gate reads a Codex pass at THIS head.
  if (untracked.length) return out("tracking", untracked.length + " advisory finding(s) need a follow-up first", actions);
  const gate = codexReview({ comments, reviewComments, threads: (threads ?? []).map((t) => ({ resolved: t.resolved === true, firstCommentId: t?.comments?.[0]?.databaseId ?? t?.firstCommentId })), head });
  if (gate.state !== "pass") return out("pending", "no Codex pass at the head: " + gate.why, actions);
  const slot = sl.slots.filter((s) => s.sha === head).at(-1)?.n ?? null;
  const already = appReviews.some((r) => r.state === "APPROVED" && String(r.commit_id) === head && bare(r.user?.login) === "modelplan-reviewer" && r.user?.id === REVIEWER_APP_BOT.id);
  if (already) return out("ready", "the reviewer App already approved " + head.slice(0, 8), actions);
  return out("ready", "Codex pass at the head; " + fs.filter((f) => !f.blocking).length + " advisory finding(s) tracked", actions, { sha: head, lane: LOOP_LANE, slot });
}

// What the I/O half hands #1478's app-review.mjs for the native approval (its appJobProblem shape). The submit step re-reads
// the PR and refuses when the head moved, so a decision made for an older head never approves a newer one (or vice versa).
export function approvalJob(n, approve, recordUrl) {
  if (!approve || !SHA.test(String(approve.sha ?? ""))) return null;
  return { pr: Number(n), head: approve.sha, verdict: "merge", lane: "codex", comment: String(recordUrl ?? "") };
}

// The follow-up issue for one finding (English, linked to the thread; marker makes filing idempotent).
export const followupMark = (n, commentId) => "<!-- codex-followup: " + n + "/" + commentId + " -->";
export function followupIssue(repo, n, f) {
  return {
    title: "Codex " + f.sev + " follow-up from #" + n + ": " + f.claim.slice(0, 90),
    body: ["Codex finding " + f.id + " on #" + n + " (reviewed at " + f.reviewedSha + "), filed by the WP4 review loop.", "",
      "- Thread: https://github.com/" + repo + "/pull/" + n + "#discussion_r" + f.commentId,
      "- Where: \x60" + f.path + (f.line ? ":" + f.line : "") + "\x60", "- Claim: " + f.claim, "",
      f.blocking ? "A P0/P1 finding cut to a follow-up after review slot 2 (D567); the reviewer App resolved its thread." : "P2/P3 findings do not block the PR.", "",
      followupMark(n, f.commentId)].join("\n"),
  };
}
export const followupReply = (num) => "Tracked as follow-up #" + num + ".";
