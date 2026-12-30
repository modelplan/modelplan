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
//     A blocker is cleared only by a qualified reviewer: its thread resolved by the Codex app or the modelplan-reviewer App
//     (login and numeric id), or the App's CODEX-CLEARED reply in the thread (codex.mjs appCleared, the gate's own rule, armed
//     with this loop, naming the commit the slot reviewed); a thread the author account resolved itself stays a blocker.
//  4. Re-review. All blockers linked and CI green at the head: request review slot 2 (D567), delta-only against slot 1's
//     findings, at this exact head. After slot 2 there is no third request: residual non-risk blockers become follow-ups
//     resolved by the reviewer App (scope cut); an evidenced D520 risk parks the PR for the owner. D569 allows one
//     coordinator-authorized extra delta (a recorded escape) per head.
//  5. Land. No blocker, every advisory finding tracked, and the gate's own Codex reading (codex.mjs codexReview) is a pass
//     at the CURRENT head: the reviewer App approves that exact commit (#1478); #1482 arms auto-merge; GitHub requires the
//     combined-SHA checks. A pass at any other commit approves nothing.
import { REVIEWER_APP_BOT, appCleared, codexReview, codexState, findingSeverity, isCodexBot, isQualifiedResolver } from "../merge-gates/codex.mjs";
import { isReviewerApp, isTrusted, sensitiveReview } from "../merge-gates/rules.mjs";

export const LOOP_LANE = "(codex)";
// V3-4: one resolver rule for the loop and the gate (codex.mjs, H1): a thread is cleared by a resolver bound to the Codex app's
// or the reviewer App's login AND numeric id, or by the reviewer App's CODEX-CLEARED reply in that thread (appCleared, the
// record this loop's App client writes). The loop never decides with a weaker rule than the gate reads.
export { REVIEWER_APP_BOT, isQualifiedResolver };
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
      claim: claimOf(c.body), resolved, qualifiedResolved: appCleared(c.id, reviewComments) || (resolved && isQualifiedResolver(t.resolvedBy)), fix, dispute, followup,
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
// The dispatcher's record format (review-slots-design.md section 2), trusted author only, lowest comment id per slot wins:
//   REVIEW-SLOT: <n>/2 @ <sha> full|delta|migrated (<lane>)          + optional "<!-- review-slot:v1 {json} -->" (fixes, by,
//                                                                        escape); n = 3 only for a D569 escape round
//   REVIEW-SLOT-FALLBACK: <n> @ <sha> (<from> -> <to>) timeout|quota|no-verdict   (the same slot, another reviewer)
//   REVIEW-SLOT-RESULT: <n> @ <sha> clear|open (<lane>) covered=<ids>|-   (the slot's answer, preserved by this loop)
//   REVIEW-SLOT-ESCAPE: +1 @ <sha> finding=<id> reason=<text>         (D569 coordinator ruling; one per PR)
// This reader is the interface WP4 needs from D567's slots.mjs; parseSlots replaces it when that lands.
const SLOT_RE = /^REVIEW-SLOT: ([123])\/2 @ ([0-9a-f]{40}) (full|delta|migrated) \(([a-z0-9-]+)\)$/;
const SLOT_DATA_RE = /<!-- review-slot:v1 (\{[^\n]*\}) -->/;
const FALLBACK_RE = /^REVIEW-SLOT-FALLBACK: ([123]) @ ([0-9a-f]{40}) \(([a-z0-9-]+) -> ([a-z0-9-]+)\) (timeout|quota|no-verdict)$/;
const RESULT_RE = /^REVIEW-SLOT-RESULT: ([123]) @ ([0-9a-f]{40}) (clear|open) \(([a-z0-9-]+)\) covered=([0-9a-z,-]+)$/;
const ESCAPE_RE = /^REVIEW-SLOT-ESCAPE: \+1 @ ([0-9a-f]{40}) finding=(\S+) reason=(\S.*)$/;
export function readSlots(comments = []) {
  const slots = [], escapes = [], fallbacks = [], results = [];
  for (const c of [...comments].filter((x) => isTrusted(x.user)).sort((a, b) => a.id - b.id)) {
    const l = firstLine(c.body), at = String(c.created_at ?? "");
    const m = SLOT_RE.exec(l), e = ESCAPE_RE.exec(l), f = FALLBACK_RE.exec(l), r = RESULT_RE.exec(l);
    if (m && !slots.some((s) => s.n === Number(m[1]))) {
      let data = {};
      try { data = JSON.parse(SLOT_DATA_RE.exec(String(c.body ?? ""))?.[1] ?? "{}") ?? {}; } catch { data = {}; }
      const s = { n: Number(m[1]), sha: m[2], scope: m[3], lane: "(" + m[4] + ")", at, commentId: c.id,
        fixes: Array.isArray(data.fixes) ? data.fixes.map(String) : [], observed: m[3] === "migrated" || /^observed/.test(String(data.by ?? "")), escape: data.escape ?? null };
      // A third slot exists only as the round a recorded escape bought.
      if (s.n < 3 || s.escape != null) slots.push(s);
    }
    if (f && !fallbacks.some((x) => x.n === Number(f[1]))) fallbacks.push({ n: Number(f[1]), sha: f[2], from: "(" + f[3] + ")", to: "(" + f[4] + ")", reason: f[5], at });
    if (r && !results.some((x) => x.n === Number(r[1]) && x.sha === r[2])) results.push({ n: Number(r[1]), sha: r[2], outcome: r[3], lane: "(" + r[4] + ")", covered: r[5] === "-" ? [] : r[5].split(","), at });
    if (e) escapes.push({ sha: e[1], finding: e[2], reason: e[3], commentId: c.id, at });
  }
  return { slots: slots.sort((a, b) => a.n - b.n), escapes, fallbacks, results };
}
export const resultBody = (n, sha, outcome, lane, covered) => "REVIEW-SLOT-RESULT: " + n + " @ " + sha + " " + outcome + " " + lane + " covered=" + (covered.length ? covered.join(",") : "-");

// Exact-head eligibility from the gate's own routing (sol.mjs prRoute = rules.mjs prReview with codexDecides): Codex decides
// a routine head (NORMAL, tier 1/2) and, by D566, an IMPORTANT one that is not credential, privacy or CI-trust.
export const codexEligible = (route) => !!route && (route.cls === "normal" || !!route.codexDecided) && (route.tier === 1 || route.tier === 2);

// D520 risk: the finding blocks and its file is a credential, privacy/consent or CI-trust path (the gate's own classifier;
// no diff is passed, so a CI file counts as CI-trust: fail closed).
export const isRisk = (f) => f.blocking && sensitiveReview({ files: [{ filename: f.path }] }).sensitive;

// ---- The decision ----
// snap: { pr, reviews, reviewComments, threads, comments, slots: readSlots() shape or null (no dispatcher), route (sol.mjs
// prRoute at the head; null = unknown), ciGreen (ci.yml at the head: true/false/null), appReviews (reviewer App reviews) }.
// Returns { state, why, actions, approve }. state: none|pending|blocked|tracking|rereview|parked|ready.
// actions (performed in order, each after a fresh head check): fixlist | slotresult{slot, sha, outcome, lane, covered} |
// followup{finding} | assign{key, findings} | rereview{slot, sha, base, fixes, escape?} | resolve{finding, followup, sha, why} |
// park{reason, findings}. approve: null or { sha, lane, slot } (exact head only).
export function nextStep(snap) {
  const { pr, reviews = [], reviewComments = [], threads, comments = [], slots = null, route = null, ciGreen = null, appReviews = [] } = snap;
  const out = (state, why, actions = [], approve = null) => ({ state, why, actions, approve });
  const head = String(pr?.head?.sha ?? "");
  if (!SHA.test(head)) return out("none", "no head");
  if (pr.state !== "open" || pr.draft) return out("none", "not an open ready PR");
  if (!isTrusted(pr.user) || pr.head?.repo?.full_name !== pr.base?.repo?.full_name) return out("none", "not a trusted same-repository PR");
  // Unreadable threads are pending even with no finding in sight: a clean summary never stands in for the thread read.
  if (!Array.isArray(threads)) return out("pending", "review threads unreadable");
  const col = collectFindings({ pr, reviews, reviewComments, threads });
  if (!col.readable) return out("pending", col.why);
  const fs = col.findings;
  const actions = fs.length ? [{ kind: "fixlist" }] : [];
  // Invariant (macrevb-1540-3): every P2/P3 finding has a follow-up before approval, whoever resolved its thread; a resolved
  // advisory finding with no linked issue still needs one (a linked one is reused by the reply the issue filing looks for).
  const untracked = fs.filter((f) => !f.blocking && !f.followup);
  for (const f of untracked) actions.push({ kind: "followup", finding: f.id });
  const blockers = fs.filter((f) => f.blocking && !f.qualifiedResolved);
  const sl = slots ?? { slots: [], escapes: [], fallbacks: [], results: [] };
  const st = codexState(comments);
  // The slot's answer: its preserved REVIEW-SLOT-RESULT, else fresh evidence from the reviewer that decides the slot (the
  // fallback's lane once a fallback took it), given AFTER the reservation (an observed/migrated slot 1 excepted). Codex's
  // summary is edited in place, so the first fresh reading is preserved as a result record (action slotresult).
  // The slot's effective reviewer: the fallback's lane, SHA and time once a REVIEW-SLOT-FALLBACK took the slot, else the
  // reserved lane at the reserved SHA. Only evidence from that lane, at that SHA, posted after that point is the answer
  // (an observed/migrated slot 1 without a handoff excepted); a stored REVIEW-SLOT-RESULT is held to the same rule.
  const effective = (s) => {
    const fb = (sl.fallbacks ?? []).find((x) => x.n === s.n);
    return fb ? { lane: fb.to, sha: fb.sha, since: fb.at, observed: false } : { lane: s.lane, sha: s.sha, since: s.at, observed: s.observed };
  };
  const answer = (s) => {
    const e = effective(s);
    const after = (t) => e.observed || String(t) > e.since;
    const rec = (sl.results ?? []).find((r) => r.n === s.n && r.sha === e.sha && r.lane === e.lane && after(r.at));
    if (rec) return { ...rec, recorded: true };
    const covered = s.n === 1 ? fs.filter((f) => f.reviewedSha === s.sha).map((f) => f.id) : s.fixes;
    if (e.lane === LOOP_LANE) {
      if (!st || st.unreadable || st.sha !== e.sha || st.status !== "completed" || typeof st.unresolved !== "boolean" || !after(st.at)) return null;
      return { n: s.n, sha: e.sha, outcome: st.unresolved ? "open" : "clear", lane: e.lane, covered, recorded: false };
    }
    const re = new RegExp("^VERDICT: (merge|block) @ " + e.sha + " \\" + e.lane.slice(0, -1) + "\\)");
    const v = [...comments].filter((c) => isTrusted(c.user) && after(c.created_at)).sort((a, b) => a.id - b.id)
      .flatMap((c) => String(c.body ?? "").split("\n").map((l) => re.exec(l.replace(/\r$/, "")))).filter(Boolean).at(-1);
    return v ? { n: s.n, sha: e.sha, outcome: v[1] === "merge" ? "clear" : "open", lane: e.lane, covered, recorded: false } : null;
  };
  const keep = (a) => { if (a && !a.recorded) actions.push({ kind: "slotresult", slot: a.n, sha: a.sha, outcome: a.outcome, lane: a.lane, covered: a.covered }); };
  const last = sl.slots.at(-1) ?? null;
  if (blockers.length) {
    if (last && last.n >= 2) {
      const a = answer(last);
      if (!a) return out("pending", "slot " + last.n + " reserved at " + last.sha.slice(0, 8) + "; waiting for its answer", actions);
      keep(a);
      // Only findings the answer covers (the slot's fix list) can be cleared by it; a finding raised later is not.
      const cleared = a.outcome === "clear" ? blockers.filter((f) => a.covered.includes(f.id)) : [];
      for (const f of cleared) actions.push({ kind: "resolve", finding: f.id, followup: false, sha: a.sha, why: "slot " + a.n + " answer at " + a.sha.slice(0, 8) + " (" + a.lane + ") cleared it" });
      const rest = blockers.filter((f) => !cleared.includes(f));
      if (!rest.length) return out("tracking", "slot " + a.n + " cleared " + cleared.length + " blocker(s); resolving their threads", actions);
      // D569: ONE escape per PR, the first recorded, unspent (no slot 3), at this head, naming one of the open blockers.
      const esc = sl.escapes[0];
      const spent = sl.slots.some((s) => s.n >= 3);
      if (!spent && codexEligible(route) && esc && esc.sha === head && rest.some((f) => f.id === esc.finding) && rest.every((f) => f.fix || f.dispute) && head !== last.sha && ciGreen === true)
        return out("rereview", "coordinator escape (D569): one extra delta", [...actions, { kind: "rereview", slot: 3, sha: head, base: last.sha, fixes: rest.map((f) => f.id), escape: { commentId: esc.commentId, finding: esc.finding, reason: esc.reason } }]);
      // r3: a recorded escape for this head whose round Codex may not spend (the head routes to Sol only) is left to the Sol
      // review: no cut, no park, nothing written about the findings it names.
      if (!spent && !codexEligible(route) && esc && esc.sha === head && rest.some((f) => f.id === esc.finding))
        return out("pending", "D569 escape at " + head.slice(0, 8) + " names " + esc.finding + ", but Codex does not decide this head (" + (route ? "tier " + route.tier + ", " + route.cls : "routing unknown") + "); left for the Sol review", actions.filter((a) => a.kind !== "resolve"));
      const risk = rest.filter(isRisk);
      if (risk.length) return out("parked", "evidenced D520 risk after the last slot: " + risk.map((f) => f.id).join(","), [...actions, { kind: "park", reason: "d520-risk", findings: risk.map((f) => f.id) }]);
      // Invariant (macrevb-1540-2): the App clears only what a slot assessed. A blocker outside the answered slot's fix list (raised
      // later, on this SHA or a later head) is never cut or resolved here; it stays a blocker (no third review without a D569 escape).
      const cut = rest.filter((f) => a.covered.includes(f.id));
      const outside = rest.filter((f) => !a.covered.includes(f.id));
      for (const f of cut) actions.push({ kind: "resolve", finding: f.id, followup: !f.followup, sha: a.sha, why: "cut to a follow-up after slot " + last.n + " (D567)" });
      if (outside.length) return out("blocked", outside.length + " Codex blocker(s) outside slot " + last.n + "'s coverage stay open (" + outside.map((f) => f.id).join(",") + "); no third review without a D569 escape", actions);
      return out("tracking", "slot " + last.n + " answered; " + cut.length + " blocker(s) cut to follow-ups (D567)", actions);
    }
    const key = assignKey(pr.number, blockers);
    const as = assignments(comments);
    const mine = as.find((a) => a.key === key) ?? as.find((a) => blockers.every((f) => a.findings.includes(f.id)));
    if (!mine) return out("blocked", blockers.length + " Codex P0/P1 blocker(s); assigning to the author lane", [...actions, { kind: "assign", key, findings: blockers.map((f) => f.id) }]);
    const unlinked = blockers.filter((f) => !f.fix && !f.dispute);
    if (unlinked.length) return out("blocked", "assignment " + mine.key + (mine.ack ? " delivered to " + mine.ack.lane : " not yet acknowledged") + "; " + unlinked.length + " blocker(s) without a fix or dispute", actions);
    if (!slots) return out("pending", "blockers linked; the D567 slot dispatcher is not available, so no re-review is requested", actions);
    const s1 = sl.slots.find((s) => s.n === 1);
    if (!s1) return out("pending", "blockers linked but slot 1 has no record; the dispatcher must record it first", actions);
    if (ciGreen !== true) return out("pending", "blockers linked; waiting for green CI at " + head.slice(0, 8), actions);
    // Spend a slot on a Codex request only where Codex decides this exact head; otherwise the slot stays for the Sol path.
    if (!codexEligible(route)) return out("pending", "blockers linked, but Codex does not decide this head (" + (route ? "tier " + route.tier + ", " + route.cls : "routing unknown") + "); slot 2 is left for the Sol review", actions);
    return out("rereview", "request slot 2 (delta) at " + head.slice(0, 8), [...actions, { kind: "rereview", slot: 2, sha: head, base: s1.sha, fixes: blockers.map((f) => f.id) }]);
  }
  // Land: every advisory finding tracked; Codex is the eligible decider of this exact head (gate routing), the head's slot was
  // answered by Codex itself after its reservation, and the gate's own Codex reading is a pass at the head.
  if (untracked.length) return out("tracking", untracked.length + " advisory finding(s) need a follow-up first", actions);
  if (!codexEligible(route)) return out("pending", route ? "Codex does not decide this head (tier " + route.tier + ", " + route.cls + ")" : "routing unknown", actions);
  const slot = sl.slots.filter((s) => effective(s).sha === head).at(-1);
  if (!slot) return out("pending", "no review slot recorded at the head", actions);
  const a = answer(slot);
  if (!a) return out("pending", "slot " + slot.n + " at the head has no answer after its reservation", actions);
  keep(a);
  if (a.lane !== LOOP_LANE) return out("pending", "slot " + slot.n + " is decided by " + a.lane + " (same-slot fallback); that lane's own approval path applies", actions);
  // The armed gate's rule (the loop acts only when CODEX_LOOP_MODE is "on", which arms it): resolvers are passed through.
  const gate = codexReview({ comments, reviewComments, threads: threads.map((t) => ({ resolved: t.resolved, resolvedBy: t.resolvedBy ?? null, firstCommentId: t?.comments?.[0]?.databaseId ?? t?.firstCommentId })), head, rule: "qualified" });
  if (gate.state !== "pass") return out("pending", "no Codex pass at the head: " + gate.why, actions);
  const already = appReviews.some((r) => r.state === "APPROVED" && String(r.commit_id) === head && isReviewerApp(r.user));
  if (already) return out("ready", "the reviewer App already approved " + head.slice(0, 8), actions);
  return out("ready", "Codex pass at the head in slot " + slot.n + "; " + fs.filter((f) => !f.blocking).length + " advisory finding(s) tracked", actions, { sha: head, lane: LOOP_LANE, slot: slot.n });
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
      "## Done when", "The finding is resolved and the verification is recorded here.", "",
      followupMark(n, f.commentId)].join("\n"),
  };
}
export const followupReply = (num) => "Tracked as follow-up #" + num + ".";
